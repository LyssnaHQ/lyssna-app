// A stand-in for the desktop backend, so the app's own TTML Creator runs on
// lyssna.org. The visitor brings the song file; it is decoded here and its
// waveform, spectrogram, clips and tempo come from the desktop's own Rust,
// built to WebAssembly (crates/creator-web).
import { GENIUS_SIGN_IN } from "../genius";
import { geniusTitle, otherVersion } from "../genius-title";
import { emptyState } from "../state";
import type { Playback, Profile, Snapshot, Track } from "../types";
import { engine } from "./engine";
import { fetchGuide } from "./guides";
import { romanizeLines } from "./romanize";
import { fill, google, pairLines } from "./translate";

type Handler = { event: string; handler: number };

const callbacks = new Map<number, (message: unknown) => void>();
const handlers = new Map<number, Handler>();
let serial = 0;

const SAMPLE_RATE = 44_100;
export const API = "https://api.lyssna.org";
// lyssna.org's publishable key, the one the rest of the site sends.
export const KEY = "lk_pub_4lmUaCeszGYCb0esYzBWeAOtJfSbKsPZ";
const GENIUS_NOT_FOUND = "Genius has no lyrics for this song";
const NOT_HERE =
  "This needs the Lyssna app. On the website, export the .ttml file instead.";

let track: Track | undefined;
const VOLUME_KEY = "lyssna.creator-volume";
let volume = (() => {
  try {
    const saved = Number(localStorage.getItem(VOLUME_KEY));
    return localStorage.getItem(VOLUME_KEY) !== null &&
      Number.isFinite(saved) &&
      saved >= 0 &&
      saved <= 100
      ? saved
      : 70;
  } catch {
    return 70;
  }
})();

function setVolume(percent: number) {
  volume = Math.max(0, Math.min(100, Math.round(percent)));
  music.volume = gain(volume);
  if (clipLevel) clipLevel.gain.value = gain(volume);
  try {
    localStorage.setItem(VOLUME_KEY, String(volume));
  } catch {}
}
let playing = false;
let position = 0;
let positionAt = performance.now();

type Loaded = { id: number; durationMs: number; url: string };
const files = new Map<number, Loaded>();
let latest: Loaded | undefined;
let first: { bytes: ArrayBuffer; loaded: Promise<Loaded> } | undefined;

// The visitor's file itself, so the Lyrics page can play it once the
// creator, which plays its own decoded copy, has closed.
let song: { uri: string; url: string; bytes: ArrayBuffer } | undefined;

const music = new Audio();
music.preload = "auto";
music.preservesPitch = true;
let context: AudioContext | undefined;
let clip: AudioBufferSourceNode | undefined;
let clipLevel: GainNode | undefined;
let playEpoch = 0;
let endTimer = 0;

const gain = (percent: number) =>
  (Math.max(0, Math.min(100, percent)) / 100) ** 2;

function emit(payload: unknown) {
  handlers.forEach(
    (entry) =>
      entry.event === "lyssna" &&
      callbacks.get(entry.handler)?.({ event: "lyssna", payload }),
  );
}

let speed = 1;
let immersive = false;
const now = () =>
  playing ? position + (performance.now() - positionAt) * speed : position;

function playback(): Playback {
  return {
    item: track ?? null,
    is_playing: playing,
    progress_ms: Math.round(now()),
    shuffle_state: false,
    repeat_state: "off",
    context: null,
    device: {
      id: "web",
      name: "Lyssna",
      is_active: true,
      volume_percent: volume,
      kind: "computer",
    },
  } as Playback;
}

function report(seeked = false) {
  emit({
    type: "playback",
    playback: playback(),
    observed_at: Date.now(),
    changed: false,
  });
  emit({
    type: "native_position",
    seeked,
    uri: track?.uri,
    position_ms: Math.round(now()),
    playing,
    observed_at: Date.now(),
  });
}

async function decode(bytes: ArrayBuffer): Promise<Loaded> {
  const url = URL.createObjectURL(new Blob([bytes.slice(0)]));
  let audio: AudioBuffer;
  try {
    audio = await new OfflineAudioContext(2, 1, SAMPLE_RATE).decodeAudioData(
      bytes,
    );
  } catch {
    URL.revokeObjectURL(url);
    throw new Error("This browser can't decode that file");
  }
  const left = audio.getChannelData(0);
  const right = audio.numberOfChannels > 1 ? audio.getChannelData(1) : left;
  const stereo = new Float32Array(left.length * 2);
  for (let frame = 0; frame < left.length; frame++) {
    stereo[frame * 2] = left[frame];
    stereo[frame * 2 + 1] = right[frame];
  }
  const { id, durationMs } = await engine<{ id: number; durationMs: number }>(
    "load",
    [stereo],
    [stereo.buffer],
  );
  const loaded = { id, durationMs, url };
  files.set(id, loaded);
  latest = loaded;
  return loaded;
}

const sameBytes = (a: ArrayBuffer, b: ArrayBuffer) => {
  if (a.byteLength !== b.byteLength) return false;
  const [x, y] = [new Uint8Array(a), new Uint8Array(b)];
  for (let at = 0; at < x.length; at += 4093) if (x[at] !== y[at]) return false;
  return true;
};

/** Decodes the visitor's song before the app starts, so the creator opens
 * on it with the right length. */
export async function prepare(file: File, as?: Track) {
  const bytes = await file.arrayBuffer();
  const loaded = decode(bytes.slice(0));
  first = { bytes, loaded };
  const { durationMs } = await loaded;
  const name = file.name.replace(/\.[^.]+$/, "");
  fileName = name;
  const split = name.match(/^(.+?)\s+-\s+(.+)$/);
  track = {
    uri: `spotify:local:::${encodeURIComponent(name)}:${Math.round(durationMs / 1000)}`,
    name: split ? split[2] : name,
    artists: split ? [{ name: split[1] } as Track["artists"][number]] : [],
    album: { name: "" } as Track["album"],
    duration_ms: Math.round(durationMs),
    is_local: true,
  };
  if (as) {
    track = { ...as, duration_ms: Math.round(durationMs) };
    const isrcs = known.get(as.uri) ?? [];
    if (isrcs.length)
      matched = { uri: as.uri, isrcs, spotifyId: spotifyIdOf(as.uri) };
  }
  if (song) URL.revokeObjectURL(song.url);
  song = { uri: track.uri, url: URL.createObjectURL(file), bytes };
  position = 0;
  stop();
  playing = false;
  report();
  return track.name;
}

/** Lyssna's API as the visitor signed in on lyssna.org, by its session cookie. */
async function lyssna(
  path: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
) {
  let response: Response;
  try {
    response = await fetch(API + path, {
      method,
      headers: {
        "Lyssna-Key": KEY,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "include",
    });
  } catch {
    throw new Error("Cannot reach Lyssna");
  }
  if (response.ok) {
    const answer = await response.json().catch(() => null);
    if (answer && path === "/v1/format-check")
      answer.syllable_version = response.headers.get("Lyssna-Syllables");
    return answer;
  }
  const failure = await response.json().catch(() => null);
  return { failed: response.status, failure };
}

/** Same messages as the desktop's Genius calls. */
async function genius(path: string, body?: unknown, method?: string) {
  const answer = await lyssna(path, body, method);
  if (!answer?.failed) return answer;
  const { failed, failure } = answer;
  const later = (busy: string) => `${busy}. Try again in a moment`;
  if (failure?.error === "match_locked")
    throw new Error("Only reviewers can change this Genius link");
  if (failed === 404) throw new Error(GENIUS_NOT_FOUND);
  if (failed === 429) throw new Error(later("Too many Genius requests"));
  if (failed === 503) throw new Error(later("Genius is busy"));
  if (failed === 502)
    throw new Error("Genius could not be reached. Try again later");
  if (failed === 401 && failure?.error !== "invalid_key")
    throw new Error(GENIUS_SIGN_IN);
  throw new Error(failure?.message ?? `Lyssna answered ${failed}`);
}

type CatalogueTrack = {
  spotify_id?: string | null;
  title: string;
  artists: string[];
  album?: string | null;
  duration_ms?: number | null;
  cover_url?: string | null;
  isrcs: string[];
};

// Lyssna files songs under their recording's ISRC; a file on the website
// gets one when its visitor matches it to the song by ISRC or Spotify link.
let matched: { uri: string; isrcs: string[]; spotifyId?: string } | undefined;
let fileName = "";
const known = new Map<string, string[]>();
const LENGTH_SLACK_MS = 2000;

export function isrcOf(value: string) {
  const code = value.replace(/[-\s]/g, "").toUpperCase();
  return /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(code) ? code : undefined;
}

export function spotifyIdOf(value: string) {
  const found =
    /^spotify:track:([A-Za-z0-9]{22})$/.exec(value.trim()) ??
    /open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{22})/.exec(
      value,
    );
  return found?.[1];
}

async function resolveTracks(query: string): Promise<CatalogueTrack[]> {
  const found = await lyssna(
    `/v1/tracks/resolve?${new URLSearchParams({ q: query })}`,
  );
  return found?.failed ? [] : (found?.tracks ?? []);
}

// The file has no tags to compare, so its length has to agree.
const fitsLength = (item: CatalogueTrack, asked: Track) =>
  item.duration_ms != null &&
  Math.abs(item.duration_ms - asked.duration_ms) <= LENGTH_SLACK_MS;

const isrcsOf = (items: CatalogueTrack[]) =>
  [
    ...new Set(items.flatMap((item) => item.isrcs.map(isrcOf).filter(Boolean))),
  ] as string[];

/** A Lyssna catalogue entry as the app's track. */
function catalogueTrack(item: CatalogueTrack): Track | undefined {
  const isrc = item.isrcs.map(isrcOf).find(Boolean);
  const uri = item.spotify_id
    ? `spotify:track:${item.spotify_id}`
    : isrc && `isrc:${isrc}`;
  if (!uri) return undefined;
  known.set(uri, isrcsOf([item]));
  return {
    uri,
    ...(item.spotify_id ? { id: item.spotify_id } : {}),
    name: item.title,
    artists: item.artists.map((name) => ({ name }) as Track["artists"][number]),
    album: {
      name: item.album ?? "",
      images: item.cover_url ? [{ url: item.cover_url, width: 640 }] : [],
    } as Track["album"],
    duration_ms: item.duration_ms ?? 0,
    ...(isrc ? { isrc } : {}),
    is_local: false,
  } as Track;
}

async function resolveTrack(args: {
  uri?: string;
  isrc?: string;
  durationMs?: number;
}) {
  const id = args.uri && spotifyIdOf(args.uri);
  const query = id ?? (args.isrc && isrcOf(args.isrc));
  if (!query) throw new Error("No song to look up");
  const items = await resolveTracks(query);
  const item =
    items.find((each) => id && each.spotify_id === id) ??
    items.find(
      (each) =>
        !args.durationMs ||
        (each.duration_ms != null &&
          Math.abs(each.duration_ms - args.durationMs) <= LENGTH_SLACK_MS),
    );
  const found = item && catalogueTrack(item);
  if (!found) throw new Error("Lyssna couldn't find that song");
  return found;
}

export const SONG_NEEDED = "lyssna:song-needed";

// The website can't stream songs, so a song the app asks to play, such as a
// submission under review, waits for the visitor's own copy of it.
async function askForSong(uri: string) {
  const song = await resolveTrack({ uri }).catch(() => undefined);
  window.dispatchEvent(
    new CustomEvent(SONG_NEEDED, {
      detail:
        song ?? ({ uri, name: "this song", artists: [] } as unknown as Track),
    }),
  );
}

/** The Spotify copy an upload names: the one the visitor linked, else one
 *  that carries the recording's ISRC. */
function spotifyCopy(
  items: Pick<CatalogueTrack, "spotify_id" | "isrcs">[],
  isrc: string,
  linked?: string,
) {
  const copies = items.filter((item) => item.spotify_id);
  return (
    copies.find((item) => item.spotify_id === linked) ??
    copies.find((item) => item.isrcs.some((code) => isrcOf(code) === isrc))
  )?.spotify_id;
}

function adopt(
  asked: Track,
  song: CatalogueTrack,
  isrcs: string[],
  spotifyId?: string | null,
) {
  matched = { uri: asked.uri, isrcs, spotifyId: spotifyId ?? undefined };
  if (track?.uri !== asked.uri) return;
  track = {
    ...track,
    name: song.title,
    artists: song.artists.map((name) => ({ name }) as Track["artists"][number]),
    album: {
      ...track.album,
      name: song.album ?? "",
      images: song.cover_url ? [{ url: song.cover_url, width: 640 }] : [],
    } as Track["album"],
  };
  report();
}

async function matchFile(asked: Track, value: string) {
  const isrc = isrcOf(value);
  const query = isrc ?? spotifyIdOf(value);
  if (!query) throw new Error("Enter an ISRC or a Spotify song link");
  const tracks = await resolveTracks(query);
  const fitting = tracks.filter(
    (item) =>
      fitsLength(item, asked) &&
      (!isrc || item.isrcs.some((code) => isrcOf(code) === isrc)),
  );
  const isrcs = isrcsOf(fitting);
  if (!fitting.length || !isrcs.length)
    throw new Error(
      tracks.length
        ? "That song's length doesn't match this file"
        : "Lyssna couldn't find that song",
    );
  const primary = isrc ?? isrcs[0];
  adopt(
    asked,
    fitting[0],
    [primary, ...isrcs.filter((code) => code !== primary)],
    spotifyCopy(fitting, primary, spotifyIdOf(value)),
  );
  return primary;
}

const comparable = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "");

/** Like the app's local files: a search by the file's name and length,
 *  taken only when the results agree on one recording. Names like
 *  "Site - Title - Artist" carry extra parts, so each tail is tried too. */
async function autoMatch(asked: Track, fileName: string) {
  const whole = comparable(fileName);
  const parts = fileName.split(/\s+-\s+/);
  for (let skip = 0; skip < parts.length; skip++) {
    const query = parts.slice(skip).join(" ");
    if (!query.trim()) continue;
    const fitting = (await resolveTracks(query)).filter(
      (item) =>
        fitsLength(item, asked) &&
        whole.includes(comparable(item.title)) &&
        item.artists.some((name) => whole.includes(comparable(name))),
    );
    const isrcs = isrcsOf(fitting);
    if (isrcs.length === 1) {
      adopt(asked, fitting[0], isrcs, spotifyCopy(fitting, isrcs[0]));
      return isrcs[0];
    }
    if (isrcs.length > 1) return null;
  }
  return null;
}

/** The Review tab's API calls, as the signed-in visitor. */
async function review(method: string, path: string, body?: unknown) {
  if (!/^\/v1\//.test(path)) throw new Error("Not a review request");
  let response: Response;
  try {
    response = await fetch(API + path, {
      method: method.toUpperCase(),
      headers: {
        "Lyssna-Key": KEY,
        ...(method === "post" || method === "put"
          ? { "Content-Type": "application/json" }
          : {}),
      },
      body:
        method === "post" || method === "put"
          ? JSON.stringify(body ?? {})
          : undefined,
      credentials: "include",
    });
  } catch {
    throw new Error("Cannot reach Lyssna");
  }
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    if (failure?.error === "forbidden")
      throw new Error("Your Lyssna account can't review lyrics");
    if (response.status === 401 && failure?.error !== "invalid_key")
      throw new Error("Sign in to Lyssna first");
    throw new Error(failure?.message ?? `Lyssna answered ${response.status}`);
  }
  if (new URL(API + path).pathname.endsWith("/ttml")) return response.text();
  if (response.status === 204) return null;
  return response.json();
}

const SUBMIT_FAILURES: Record<string, string> = {
  unverified: "Confirm your email on lyssna.org before submitting lyrics",
  pending_exists: "This song already has lyrics waiting for review",
  own_open_edit: "You already have an open submission for this song",
  no_changes: "These lyrics match what Lyssna already has",
  has_lyrics: "This song already has lyrics on Lyssna",
  missing_isrc: "Lyssna could not verify the recording's ISRC",
  format_check_failed:
    "Fix the problems the formatting reviewer found before submitting",
};

// The API's open_limit message ("you have 3 open submissions; your tier
// allows 3") carries the numbers only in its wording.
export function openLimitText(message?: string) {
  const numbers = (message ?? "").match(/\d+/g)?.map(Number) ?? [];
  const [open, limit] = numbers;
  const reached =
    numbers.length !== 2
      ? "You have as many submissions waiting for review as your account can have open at a time"
      : limit === 1
        ? "You already have a submission waiting for review, and your account can have 1 open at a time"
        : `You have ${open} submissions waiting for review, and your account can have ${limit} open at a time`;
  return `${reached}. Submit this once a reviewer approves or rejects one of them. The limit goes up as more of your lyrics are approved`;
}

type FormatChoice = { contentVersion?: string; disputes?: unknown[] };

const formatFields = (format?: FormatChoice) => ({
  ...(format?.contentVersion && { content_version: format.contentVersion }),
  ...(format?.disputes?.length && { disputes: format.disputes }),
});

async function formatCheck(asked: Track, ttml: string, format?: FormatChoice) {
  const isrcs = matched?.uri === asked.uri ? matched.isrcs : [];
  const answer = await lyssna("/v1/format-check", {
    ttml,
    ...(asked.name && { title: asked.name }),
    ...(isrcs.length && {
      links: [{ platform: "isrc", external_id: isrcs[0] }],
      extra_isrcs: isrcs,
    }),
    ...(asked.artists?.length && {
      artists: asked.artists.map((artist) => artist.name),
    }),
    ...formatFields(format),
  });
  if (!answer?.failed) return answer;
  if (answer.failed === 503) return null;
  throw new Error(
    answer.failure?.message ?? `Lyssna answered ${answer.failed}`,
  );
}

const withoutSpotifyId = (ttml: string) =>
  ttml.replace(/<(?:[\w-]+:)?meta\b[^>]*\bkey="spotifyId"[^>]*\/>/g, "");

async function submit(
  asked: Track,
  ttml?: string,
  authoredAt?: string,
  format?: FormatChoice,
  assist?: object,
  preview = false,
) {
  if (matched?.uri !== asked.uri)
    throw new Error("Match this file to an ISRC before submitting lyrics");
  const song = track?.uri === asked.uri ? track : asked;
  const isrcLink = { platform: "isrc", external_id: matched.isrcs[0] };
  const body: Record<string, unknown> = {
    links: matched.spotifyId
      ? [isrcLink, { platform: "spotify", external_id: matched.spotifyId }]
      : [isrcLink],
    extra_isrcs: matched.isrcs,
    title: song.name,
    artists: song.artists.map((artist) => artist.name),
    ...(song.album?.name ? { album: song.album.name } : {}),
    ...(authoredAt ? { authored_at: authoredAt } : {}),
    ...(ttml === undefined
      ? { instrumental: true }
      : { ttml, ...formatFields(format), ...(assist && { assist }) }),
  };
  const path = preview ? "/v1/credit-preview" : "/v1/submissions";
  let sent = await lyssna(path, body);
  // Lyssna can hold the ISRC and the Spotify ID as two songs and refuses an
  // upload naming both; it reads the ID in the TTML too.
  if (sent?.failure?.error === "links_conflict" && matched.spotifyId)
    sent = await lyssna(path, {
      ...body,
      links: [isrcLink],
      ...(ttml !== undefined && { ttml: withoutSpotifyId(ttml) }),
    });
  if (!sent?.failed) return sent;
  const { failed, failure } = sent;
  if (preview && failed === 404) return null;
  if (failed === 401 && failure?.error !== "invalid_key")
    throw new Error("Sign in to Lyssna to submit lyrics");
  if (failure?.error === "open_limit")
    throw new Error(openLimitText(failure.message));
  throw new Error(
    SUBMIT_FAILURES[failure?.error] ??
      failure?.message ??
      `Lyssna answered ${failed}`,
  );
}

function songQuery(asked?: Track) {
  const song = asked ?? track;
  if (!song?.name) throw new Error("Genius needs the song's title");
  const title = geniusTitle(song.name, song.artists.map(artist => artist.name));
  return { title, artist: song.artists[0]?.name ?? "" };
}

type LinkedPage = { id: number } | { url: string };
const recordingOf = (song?: Track) =>
  matched && matched.uri === (song ?? track)?.uri
    ? matched.isrcs[0]
    : undefined;
async function lookupGenius(route: "lyrics" | "translation", asked?: Track, link?: LinkedPage) {
  const search = (params: Record<string, string>) =>
    genius(`/v1/genius/${route}?${new URLSearchParams(params)}`);
  if (link) return search("url" in link ? { url: link.url } : { id: String(link.id) });
  const query = songQuery(asked);
  const isrc = recordingOf(asked);
  const stored = async () => {
    if (!isrc) return;
    const result = await lyssna(`/v1/genius/matches/${encodeURIComponent(isrc)}`);
    if (result?.failed && result.failed !== 404) throw new Error(GENIUS_NOT_FOUND);
    if (result?.match?.genius_id === null) throw new Error("This song is marked as having no Genius page.");
    return result?.match;
  };
  let useIsrc = !!isrc;
  if (isrc && (route === "translation" || query.title !== (asked ?? track)?.name)) {
    const page = await stored();
    useIsrc = page?.source !== "search" || !otherVersion(query.title, page);
  }
  const answer = await search(useIsrc && isrc ? { ...query, isrc } : query);
  if (!otherVersion(query.title, answer?.song)) return answer;
  if (useIsrc) {
    const page = await stored();
    if (page && page.source !== "search") return answer;
    const retry = await search(query);
    if (!otherVersion(query.title, retry?.song)) return retry;
  }
  throw new Error(GENIUS_NOT_FOUND);
}

async function account() {
  const me = await lyssna("/v1/me");
  if (me?.failed) return null;
  return {
    id: me.user.id,
    username: me.user.username,
    role: me.user.role,
    reputation: me.user.reputation,
    tier_name: me.tier?.name ?? "",
    tier: me.tier?.level ?? 0,
    email_verified: me.user.email_verified,
    avatar_url: me.user.avatar_url ?? null,
  };
}

function audioContext() {
  context ??= new AudioContext({ sampleRate: SAMPLE_RATE });
  void context.resume().catch(() => undefined);
  return context;
}

function stop() {
  playEpoch++;
  clearTimeout(endTimer);
  clearTimeout(quieting);
  music.pause();
  music.volume = gain(volume);
  try {
    clip?.stop();
  } catch {}
  clip = undefined;
}

// The creator stops its audio as it closes and the Lyrics page starts the
// same song a moment later, and the other way round. A stop only silences
// the song at once and pauses it shortly after, so a start that follows
// carries on with it instead of pausing and seeking.
let quieting = 0;
function quiet() {
  if (music.paused) return stop();
  playEpoch++;
  clearTimeout(endTimer);
  try {
    clip?.stop();
  } catch {}
  clip = undefined;
  music.volume = 0;
  clearTimeout(quieting);
  quieting = window.setTimeout(() => {
    music.pause();
    music.volume = gain(volume);
  }, 250);
}

function carryOn(url: string, fromMs: number, rate: number) {
  if (music.paused || music.src !== url) return false;
  clearTimeout(quieting);
  playEpoch++;
  clearTimeout(endTimer);
  music.volume = gain(volume);
  music.playbackRate = rate;
  if (Math.abs(music.currentTime * 1000 - fromMs) > 30)
    music.currentTime = fromMs / 1000;
  return true;
}

function fileFor(audioId?: number) {
  const file = audioId === undefined ? latest : files.get(audioId);
  if (!file) throw new Error("Load the song file first");
  return file;
}

async function playSong(fromMs: number) {
  if (!song || song.uri !== track?.uri) return;
  if (carryOn(song.url, fromMs, speed)) {
    position = fromMs;
    positionAt = performance.now();
    return report(true);
  }
  stop();
  const epoch = playEpoch;
  if (music.src !== song.url) {
    music.src = song.url;
    music.load();
  }
  music.volume = gain(volume);
  music.playbackRate = speed;
  if (music.readyState < HTMLMediaElement.HAVE_METADATA)
    await new Promise((done) =>
      music.addEventListener("loadedmetadata", done, { once: true }),
    );
  if (epoch !== playEpoch) return;
  music.currentTime = fromMs / 1000;
  await music.play().catch(() => undefined);
  if (epoch !== playEpoch) return;
  // The clock follows the audio from the moment it actually starts.
  position = fromMs;
  positionAt = performance.now();
  report(true);
}

// The app's clock for this computer moves only about half a second past
// each report, as Lyssna's own player reports several times a second.
const DRIFT_MS = 60;
setInterval(() => {
  if (!playing) return;
  // currentTime moves in uneven steps, so the clock runs on its own and
  // follows the audio only when the two really part.
  if (!files.size && !music.paused && music.src === song?.url) {
    const heard = music.currentTime * 1000;
    if (Math.abs(heard - now()) > DRIFT_MS) {
      position = heard;
      positionAt = performance.now();
    }
  }
  report();
}, 250);

music.addEventListener("ended", () => {
  if (files.size || !playing) return;
  position = track?.duration_ms ?? position;
  playing = false;
  report();
});

async function creatorPlay(args: {
  audioId?: number;
  fromMs: number;
  toMs: number | null;
  speed: number;
  volume: number;
}) {
  const file = fileFor(args.audioId);
  const rate = Math.max(0.25, args.speed / 100);
  if (args.toMs === null && carryOn(file.url, args.fromMs, rate)) return;
  stop();
  const epoch = playEpoch;
  if (music.src !== file.url) {
    music.src = file.url;
    music.load();
  }
  music.volume = gain(args.volume);
  music.playbackRate = Math.max(0.25, args.speed / 100);
  if (music.readyState < HTMLMediaElement.HAVE_METADATA)
    await new Promise((done) =>
      music.addEventListener("loadedmetadata", done, { once: true }),
    );
  if (epoch !== playEpoch) return;
  music.currentTime = args.fromMs / 1000;
  const started = new Promise((done) =>
    music.addEventListener("playing", done, { once: true }),
  );
  await music.play();
  await started;
  if (epoch !== playEpoch) return;
  if (args.toMs !== null)
    endTimer = window.setTimeout(
      () => epoch === playEpoch && music.pause(),
      (args.toMs - args.fromMs) / music.playbackRate,
    );
}

async function playClip(args: {
  audioId?: number;
  fromMs: number;
  toMs: number;
}) {
  stop();
  const epoch = playEpoch;
  const file = fileFor(args.audioId);
  const samples = new Float32Array(
    await engine<ArrayBuffer>("clip", [file.id, args.fromMs, args.toMs]),
  );
  if (epoch !== playEpoch || samples.length < 2) return;
  const output = audioContext();
  const frames = samples.length / 2;
  const buffer = output.createBuffer(2, frames, SAMPLE_RATE);
  const [left, right] = [buffer.getChannelData(0), buffer.getChannelData(1)];
  for (let frame = 0; frame < frames; frame++) {
    left[frame] = samples[frame * 2];
    right[frame] = samples[frame * 2 + 1];
  }
  clipLevel ??= output.createGain();
  clipLevel.connect(output.destination);
  clipLevel.gain.value = gain(volume);
  clip = output.createBufferSource();
  clip.buffer = buffer;
  clip.connect(clipLevel);
  clip.start();
}

function player(request: {
  command: string;
  uri?: string;
  positionMs?: number;
  volume?: number;
}) {
  switch (request.command) {
    case "play":
      if (request.uri && request.uri !== track?.uri) {
        void askForSong(request.uri);
        return report();
      }
      position = now();
      if (track && position >= track.duration_ms - 250) position = 0;
      positionAt = performance.now();
      playing = true;
      if (!files.size) void playSong(position);
      return report();
    case "pause":
      position = now();
      playing = false;
      if (!files.size) quiet();
      return report();
    case "seek":
      position = request.positionMs ?? 0;
      positionAt = performance.now();
      if (!files.size && playing) void playSong(position);
      return report(true);
    case "volume":
      setVolume(request.volume ?? 0);
      return report();
  }
}

function snapshot(): Snapshot {
  return {
    ...(emptyState as unknown as Snapshot),
    booted: true,
    restoring_session: false,
    login_pending: false,
    settings: {
      ...emptyState.settings,
      ttml_creator: true,
      volume_percent: volume,
      now_playing_open: false,
    },
    profile: {
      id: "web",
      display_name: "Lyssna",
      images: [],
    } as unknown as Profile,
    native_ready: true,
    local_device_name: "Lyssna",
    lyrics: undefined,
    lyrics_uri: track?.uri,
    playback: playback(),
    observed_at: Date.now(),
  } as Snapshot;
}

async function invoke(command: string, args: any = {}) {
  switch (command) {
    case "plugin:event|listen":
      handlers.set(++serial, { event: args.event, handler: args.handler });
      return serial;
    case "plugin:event|unlisten":
      handlers.delete(args.eventId);
      return;
    // Full screen here is the app's immersive Lyrics page inside the tab.
    case "plugin:window|is_fullscreen":
      return immersive;
    case "window_fullscreen":
      immersive = !!args.enabled;
      return;
    case "bootstrap":
      return snapshot();
    case "player":
      return player(args.request ?? {});
    case "playback_speed": {
      position = now();
      positionAt = performance.now();
      speed = Math.max(25, Math.min(200, Number(args.percent) || 100)) / 100;
      if (!files.size && music.src === song?.url) music.playbackRate = speed;
      report(true);
      return Math.round(speed * 100);
    }
    case "open_link":
      window.open(args.url, "_blank", "noopener");
      return;
    case "creator_load_audio": {
      const bytes = args as ArrayBuffer;
      const ready = first;
      first = undefined;
      // Checked before decoding, which empties the buffer it reads.
      const ours = !!song && sameBytes(song.bytes, bytes);
      const loaded =
        ready && sameBytes(ready.bytes, bytes)
          ? await ready.loaded
          : await decode(bytes);
      // The song's own address, so the creator and the Lyrics page play
      // one audio stream and can hand it over without a gap.
      if (song && ours && loaded.url !== song.url) {
        URL.revokeObjectURL(loaded.url);
        loaded.url = song.url;
      }
      return { audioId: loaded.id, durationMs: loaded.durationMs };
    }
    case "creator_release_audio": {
      const file = files.get(args.audioId);
      if (!file) return;
      files.delete(args.audioId);
      if (latest === file) latest = undefined;
      if (file.url !== song?.url) URL.revokeObjectURL(file.url);
      return engine("release", [file.id]);
    }
    case "creator_play":
      return creatorPlay(args);
    case "play_clip":
      return playClip(args);
    case "stop_clip":
      return quiet();
    case "creator_volume":
      setVolume(args.volume);
      return;
    case "hold_crossfade":
    case "creator_prepare":
      return;
    case "track_waveform":
      return engine("peaks", [fileFor(args.audioId).id, args.buckets]);
    case "track_spectrogram":
      return engine("spectrogram", [
        fileFor(args.audioId).id,
        args.fromMs,
        args.toMs,
        args.columns,
        args.rows,
        args.pitchScale === "log",
        args.volumeScale === "log",
        args.pitchScale === "voice",
      ]);
    case "track_onsets":
      return engine("onsets", [fileFor(args.audioId).id]);
    case "parse_lyric_file":
      return engine("parse", [args.filename, args.contents, args.durationMs]);
    case "lyssna_account":
      return account();
    case "romanize_lyrics":
      return romanizeLines(args.lines, args.options);
    case "translate_english": {
      // Genius's translation goes through Lyssna, so only when signed in.
      const song = args.track ?? track;
      const found = song?.name
        ? await lookupGenius("translation", song, args.link).catch(() => null)
        : null;
      const known =
        typeof found?.original === "string" &&
        typeof found?.english === "string"
          ? pairLines(found.original, found.english)
          : new Map<string, string>();
      return fill(args.lines ?? [], known, google);
    }
    case "resolve_track":
      return resolveTrack(args);
    case "lyssna_review":
      return review(args.method, args.path, args.body);
    case "lyssna_review_watch":
    case "lyssna_review_unwatch":
    case "lyssna_published":
    case "resolve_review_youtube_music":
      return null;
    case "lyssna_link_policy":
      return fetch(`${API}/v1/link-policy`).then((response) =>
        response.ok ? response.json() : null,
      );
    case "open_review_link":
      if (/^https?:\/\//.test(String(args.url)))
        window.open(args.url, "_blank", "noopener");
      return;
    case "open_profile_page":
      window.open(
        `/${encodeURIComponent(String(args.user))}`,
        "_blank",
        "noopener",
      );
      return;
    case "release_fields":
      return [];
    case "stand_ins":
      return {};
    case "track_isrc":
      return args.track?.isrc ?? null;
    case "local_track_isrc":
      if (matched?.uri === args.track?.uri) return matched?.isrcs[0] ?? null;
      return args.track?.is_local
        ? autoMatch(args.track, fileName).catch(() => null)
        : null;
    case "local_match_isrc":
      return matchFile(args.track, String(args.value ?? ""));
    case "lyssna_submit":
    case "lyssna_credit_preview":
      return submit(
        args.track,
        args.ttml ?? undefined,
        args.authoredAt,
        args.format,
        args.assist,
        command === "lyssna_credit_preview",
      );
    case "lyssna_syllables":
      return fetchGuide("syllables", args.etag);
    case "lyssna_capitals":
      return fetchGuide("capitals", args.etag);
    case "lyssna_format_check":
      return formatCheck(args.track, String(args.ttml ?? ""), args.format);
    case "lyssna_sign_out":
      await lyssna("/v1/auth/logout", {});
      // The site's header reads this to show who is signed in.
      try {
        localStorage.setItem("lyssna.seen-user", "out");
      } catch {}
      emit({ type: "lyssna_account" });
      return null;
    case "lyssna_voice_colors": {
      const names = (args.names as string[]).map((name) => ["name", name]);
      const answer = await lyssna(
        `/v1/voice-colors?${new URLSearchParams(names)}`,
      );
      if (answer?.failed) throw new Error(`Lyssna answered ${answer.failed}`);
      return answer;
    }
    case "genius_lyrics":
      return lookupGenius("lyrics", args.track, args.link);
    case "genius_match": {
      const isrc = recordingOf(args.track) ?? null;
      const found = isrc && (await lyssna(`/v1/genius/matches/${isrc}`));
      return {
        isrc,
        page: found && !found.failed ? (found.match ?? null) : null,
        acting: false,
      };
    }
    case "set_genius_match":
      await genius(
        `/v1/genius/matches/${encodeURIComponent(args.isrc)}`,
        args.none ? { none: true } : args.link,
        args.none || args.link ? "PUT" : "DELETE",
      );
      return null;
    case "genius_romanized": {
      const found = await genius(
        `/v1/genius/lyrics?${new URLSearchParams({ ...songQuery(args.track), romanized: "1" })}`,
      );
      if (!found?.text?.trim()) throw new Error(GENIUS_NOT_FOUND);
      return found.text;
    }
    case "genius_align": {
      const request = { ...(args.request ?? {}) };
      if ("genius_text" in request) return genius("/v1/genius/align", request);
      const found = await lookupGenius("lyrics", args.track, args.link);
      const answer = await genius("/v1/genius/align", {
        ...request,
        genius_text: found.text,
      });
      return { ...answer, genius_song: found.song };
    }
    case "import_lyrics":
    case "source_lyrics":
    case "creator_record_soloist":
      throw NOT_HERE;
    case "audio_outputs":
      return ["Speakers"];
    case "whats_new":
      return { items: [] };
    case "whats_new_seen":
      return null;
    case "saved_lyrics":
    case "offline_songs":
    case "library_items":
      return [];
  }
  if (/^(lyssna_|genius_|local_|ttml_presence)/.test(command)) throw NOT_HERE;
  return null;
}

const host = window as any;
host.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  unregisterListener: (_: string, id: number) => handlers.delete(id),
};
host.__TAURI_INTERNALS__ = {
  metadata: {
    currentWindow: { label: "main" },
    currentWebview: { label: "main" },
  },
  transformCallback: (callback: (message: unknown) => void) => {
    callbacks.set(++serial, callback);
    return serial;
  },
  unregisterCallback: (id: number) => callbacks.delete(id),
  invoke: (command: string, args: unknown) =>
    invoke(command, args).catch((error) => {
      throw error instanceof Error ? error.message : error;
    }),
  convertFileSrc: (path: string) => path,
};

export const accountChanged = () => emit({ type: "lyssna_account" });

/** Opens the creator the way the app's menu does. */
export function openCreator() {
  handlers.forEach(
    (entry) =>
      entry.event === "cinema-request" &&
      callbacks.get(entry.handler)?.({
        event: "cinema-request",
        payload: { kind: "create" },
      }),
  );
}
