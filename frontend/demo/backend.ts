// A stand-in for the desktop backend, so the real interface runs in a web
// page as the website's live demo. It plays one song's clip and answers the
// interface the way the desktop app would.
import { fetchGuide } from "../creator-web/guides";
import { emptyState } from "../state";
import type { Playback, Snapshot } from "../types";
// The lyrics and display settings the video was recorded with.
import recorded from "./settings.json";
import {
  DEMO,
  SONGS,
  demoAsset,
  initialSongIndex,
  songArtists,
  songCredits,
  songLyrics,
  type DemoSong,
} from "./data";
import { openSheet } from "./sheet";

type Handler = { event: string; handler: number };

const callbacks = new Map<number, (message: unknown) => void>();
const handlers = new Map<number, Handler>();
let serial = 0;

let songIndex = initialSongIndex;
let current: DemoSong = SONGS[songIndex];
const savedByUri = new Map<string, boolean>();
const audio = new Audio(demoAsset(current.audio.file));
audio.preload = "auto";
audio.loop = false;
audio.muted = true;
audio.addEventListener("loadedmetadata", () => {
  const target = clipTime();
  if (Math.abs(audio.currentTime - target) > 0.25) audio.currentTime = target;
});
const VOLUME_KEY = "lyssna.demo.volume";
function loadVolume() {
  try {
    const saved = localStorage.getItem(VOLUME_KEY);
    if (saved !== null) {
      const value = Number(saved);
      if (Number.isFinite(value))
        return Math.max(0, Math.min(100, Math.round(value)));
    }
  } catch {}
  return 13;
}
function saveVolume(percent: number) {
  try {
    localStorage.setItem(VOLUME_KEY, String(percent));
  } catch {}
}

// The clip is mastered loud, so the slider spans a fifth of full volume.
const gain = (percent: number) => (percent / 100) * 0.2;
let volume = loadVolume();
audio.volume = gain(volume);
let output:
  | {
      context: AudioContext;
      level: GainNode;
      analyser: AnalyserNode;
      bins: Float32Array<ArrayBuffer>;
    }
  | undefined;

function setLevel() {
  if (output) output.level.gain.value = gain(volume);
  else audio.volume = gain(volume);
}

// A media element routed into a suspended AudioContext goes silent, so the
// graph is only built once a visitor gesture has let the context run.
async function connectOutput() {
  if (output) return void output.context.resume().catch(() => undefined);
  const context = new AudioContext();
  await context.resume().catch(() => undefined);
  if (context.state !== "running") return void context.close();
  const source = context.createMediaElementSource(audio);
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = 0;
  const level = context.createGain();
  source.connect(analyser);
  source.connect(level).connect(context.destination);
  output = {
    context,
    level,
    analyser,
    bins: new Float32Array(analyser.frequencyBinCount),
  };
  audio.volume = 1;
  setLevel();
}

const SPECTRUM_BARS = 48;

// Same bands and scale as the native meter in src/audio.rs.
function spectrum() {
  const bars = new Array<number>(SPECTRUM_BARS).fill(0);
  if (!output || silenced || audio.paused) return bars;
  const { analyser, bins, context } = output;
  analyser.getFloatFrequencyData(bins);
  const hzPerBin = context.sampleRate / analyser.fftSize;
  const [low, high] = [40, 16_000];
  const edge = (at: number) => low * (high / low) ** (at / SPECTRUM_BARS);
  for (let index = 0; index < SPECTRUM_BARS; index++) {
    const from = Math.max(1, Math.floor(edge(index) / hzPerBin));
    const to = Math.min(
      bins.length,
      Math.max(from + 1, Math.ceil(edge(index + 1) / hzPerBin)),
    );
    let peak = -Infinity;
    for (let bin = from; bin < to; bin++) peak = Math.max(peak, bins[bin]);
    const db = peak + 3 * Math.log2(edge(index) / low);
    bars[index] = Math.round(Math.min(1, Math.max(0, (db + 72) / 80)) * 255);
  }
  return bars;
}
// Browsers start pages silent until the visitor interacts; until then the
// song plays muted and the player shows it muted.
let silenced = true;
let playing = false;
let shuffle = false;
let repeat = "off";
let fullscreen = false;

// The song runs on a clock of its own so the lyrics keep going while the
// browser holds the audio back; the audio follows the clock when it can.
let anchor = current.audio.from_ms;
let anchoredAt = performance.now();

const clamp = (ms: number) =>
  Math.min(current.audio.to_ms - 250, Math.max(current.audio.from_ms, ms));

const now = () =>
  playing ? anchor + (performance.now() - anchoredAt) : anchor;

function rebase(ms: number) {
  anchor = clamp(ms);
  anchoredAt = performance.now();
}

const clipTime = () => Math.max(0, (now() - current.audio.from_ms) / 1000);

function emit(payload: unknown) {
  handlers.forEach(
    (entry) =>
      entry.event === "lyssna" &&
      callbacks.get(entry.handler)?.({ event: "lyssna", payload }),
  );
}

function playback(): Playback {
  return {
    item: current.track,
    is_playing: playing,
    progress_ms: Math.round(now()),
    shuffle_state: shuffle,
    repeat_state: repeat,
    context: DEMO.context.uri,
    device: {
      id: "demo",
      name: "Lyssna",
      is_active: true,
      volume_percent: silenced ? 0 : volume,
      kind: "computer",
    },
  };
}

function position(seeked = false) {
  emit({
    type: "native_position",
    seeked,
    uri: current.track.uri,
    position_ms: Math.round(now()),
    playing,
    observed_at: Date.now(),
  });
}

function report(seeked = false, changed = false) {
  emit({
    type: "playback",
    playback: playback(),
    observed_at: Date.now(),
    changed,
  });
  position(seeked);
}

function emitSongDetails(song: DemoSong) {
  emit({ type: "lyrics", uri: song.track.uri, lyrics: songLyrics(song) });
  emit({ type: "canvas", uri: song.track.uri, url: song.canvas });
  emit({
    type: "playing_details",
    uri: song.track.uri,
    details: { artists: songArtists(song), queue: [] },
  });
  for (const artist of songArtists(song))
    if (artist.id && song.about[artist.id])
      emit({
        type: "artist_about",
        id: artist.id,
        about: song.about[artist.id],
      });
  emit({
    type: "saved_many",
    items: { [song.track.uri]: savedByUri.get(song.track.uri) ?? false },
  });
}

function nextSongIndex(step: 1 | -1) {
  if (shuffle && SONGS.length > 1) {
    const others = SONGS.map((_, index) => index).filter(
      (index) => index !== songIndex,
    );
    return others[Math.floor(Math.random() * others.length)];
  }
  return (songIndex + step + SONGS.length) % SONGS.length;
}

function switchSong(nextIndex: number) {
  songIndex = ((nextIndex % SONGS.length) + SONGS.length) % SONGS.length;
  current = SONGS[songIndex];
  anchor = current.audio.from_ms;
  anchoredAt = performance.now();
  playing = true;
  audio.src = demoAsset(current.audio.file);
  audio.load();
  report(true, true);
  emitSongDetails(current);
  window.parent.postMessage({ type: "lyssna-demo", song: current.key }, "*");
  void start(!silenced);
}

function seek(ms: number) {
  rebase(ms);
  if (audio.readyState >= 1) audio.currentTime = clipTime();
  if (playing && audio.paused) void audio.play().catch(() => undefined);
  report(true);
}

function setPlaying(on: boolean) {
  rebase(now());
  playing = on;
  if (on) {
    audio.currentTime = clipTime();
    void start(true);
  } else audio.pause();
  report();
}

// Browsers refuse sound until the visitor interacts, and sometimes refuse
// even muted playback; the song then carries on silently and shows muted.
async function start(withSound: boolean) {
  if (withSound && volume > 0) {
    await connectOutput();
    audio.muted = false;
    audio.currentTime = clipTime();
    try {
      await audio.play();
      // Chrome pauses rather than rejects when unmuting a playing element.
      if (!audio.paused) {
        silenced = false;
        return report();
      }
    } catch {}
  }
  if (!playing) return;
  silenced = volume > 0;
  audio.muted = true;
  audio.currentTime = clipTime();
  await audio.play().catch(() => undefined);
  report();
}

// The page starts the song once everything it shows has loaded, so the
// website's still frame hands over to a song starting at the same moment.
export function begin() {
  if (!playing) setPlaying(true);
}

function unsilence() {
  if (silenced && playing) void start(true);
}

function setVolume(percent: number) {
  volume = Math.max(0, Math.min(100, Math.round(percent)));
  saveVolume(volume);
  silenced = false;
  setLevel();
  audio.muted = volume === 0;
  if (playing && audio.paused) void start(true);
  report();
}

// Like the native player, report the position several times a second: the
// app reads two equal positions as a stalled player.
setInterval(() => {
  if (!playing) return;
  if (now() >= current.audio.to_ms - 120) {
    if (repeat === "track") {
      seek(current.audio.from_ms);
      void start(!silenced);
    } else {
      switchSong(nextSongIndex(1));
    }
    return;
  }
  if (!audio.paused && !audio.seeking && audio.readyState >= 2) {
    const heard = current.audio.from_ms + audio.currentTime * 1000;
    if (Math.abs(heard - now()) > 250) rebase(heard);
  }
  position();
}, 250);

function player(request: {
  command: string;
  positionMs?: number;
  volume?: number;
  enabled?: boolean;
  repeat?: string;
}) {
  switch (request.command) {
    case "play":
    case "play_context":
    case "play_uris":
    case "play_home":
      return setPlaying(true);
    case "pause":
      return setPlaying(false);
    case "seek":
      return seek(request.positionMs ?? current.audio.from_ms);
    case "volume":
      return setVolume(request.volume ?? 0);
    case "previous":
      return switchSong(nextSongIndex(-1));
    case "next":
    case "skip_to":
      return switchSong(nextSongIndex(1));
    case "shuffle":
      shuffle = !!request.enabled;
      return report();
    case "repeat":
      // Toggle straight to single-track repeat so one click repeats the song.
      repeat = request.repeat === "off" ? "off" : "track";
      return report();
  }
}

function snapshot(): Snapshot {
  return {
    ...(emptyState as unknown as Snapshot),
    booted: true,
    restoring_session: false,
    login_pending: false,
    route: DEMO.context.route,
    settings: {
      ...emptyState.settings,
      ...(recorded as Partial<Snapshot["settings"]>),
      compact_library: true,
      ttml_creator: true,
      // Local Files pinned under Liked Songs, as in the video.
      library_order: {
        [DEMO.profile.id]: { pinned: ["local"], recent: [], items: [] },
      },
    },
    profile: DEMO.profile,
    playlists: DEMO.playlists,
    native_ready: true,
    local_device_name: "Lyssna",
    provider_configured: true,
    provider_builtin: true,
    provider_kind: "legacy",
    can_follow: true,
    canvas_url: current.canvas,
    // Both services signed in, so the top bar shows its service switch.
    connected_providers: [
      { id: "spotify", state: "connected", profile: DEMO.profile },
      { id: "youtube_music", state: "connected", profile: DEMO.profile },
    ],
    preferred_provider: "spotify",
    lyrics: songLyrics(current),
    lyrics_uri: current.track.uri,
    details: { artists: songArtists(current), queue: [] },
    playback: playback(),
    observed_at: Date.now(),
  } as Snapshot;
}

// The app plays these itself; here they go through the page.
let effectAudio: AudioContext | undefined;
const effectGroups = new Map<number, GainNode>();
function effectGroup(id: number) {
  effectAudio ??= new AudioContext();
  let group = effectGroups.get(id);
  if (!group) {
    group = effectAudio.createGain();
    group.connect(effectAudio.destination);
    effectGroups.set(id, group);
  }
  return group;
}
function playEffect(bytes: Uint8Array, headers: Record<string, string>) {
  const group = effectGroup(Number(headers["effect-id"]));
  const audio = effectAudio!;
  void audio.resume();
  const samples = new Float32Array(bytes.buffer);
  const buffer = audio.createBuffer(2, samples.length / 2, 44_100);
  for (const channel of [0, 1])
    buffer
      .getChannelData(channel)
      .forEach((_, i, data) => (data[i] = samples[i * 2 + channel]));
  const source = audio.createBufferSource();
  source.buffer = buffer;
  source.connect(group);
  const wait = (Number(headers["effect-at"]) - Date.now()) / 1000;
  source.start(audio.currentTime + Math.max(0, wait), Math.max(0, -wait));
}

async function invoke(
  command: string,
  args: any = {},
  options?: { headers: Record<string, string> },
) {
  switch (command) {
    case "lyssna_syllables":
      return fetchGuide("syllables", args.etag);
    case "lyssna_capitals":
      return fetchGuide("capitals", args.etag);
    case "plugin:window|is_fullscreen":
      return fullscreen;
    case "window_fullscreen":
      fullscreen = !!args.enabled;
      return;
    case "open_song_page":
    case "open_link": {
      const path =
        command === "open_song_page"
          ? `/song/${encodeURIComponent(args.songId)}`
          : new URL(args.url).pathname;
      if (!/^\/(song|u)\//.test(path)) return;
      emit({ type: "creator_profile", open: true });
      openSheet(path, () => emit({ type: "creator_profile", open: false }));
      return;
    }
    case "plugin:event|listen":
      handlers.set(++serial, { event: args.event, handler: args.handler });
      return serial;
    case "plugin:event|unlisten":
      handlers.delete(args.eventId);
      return;
    case "bootstrap":
      setTimeout(() => {
        for (const song of SONGS) {
          emit({ type: "canvas", uri: song.track.uri, url: song.canvas });
          for (const artist of songArtists(song))
            if (artist.id && song.about[artist.id])
              emit({
                type: "artist_about",
                id: artist.id,
                about: song.about[artist.id],
              });
        }
        emit({
          type: "saved_many",
          items: {
            [current.track.uri]: savedByUri.get(current.track.uri) ?? false,
          },
        });
      }, 0);
      return snapshot();
    case "play_effect":
      return playEffect(args, options!.headers);
    case "effect_level":
      effectGroup(args.id).gain.setTargetAtTime(
        args.level,
        effectAudio!.currentTime,
        0.015,
      );
      return;
    case "stop_effect":
      effectGroups.get(args.id)?.disconnect();
      effectGroups.delete(args.id);
      return;
    case "player":
      return player(args.request ?? {});
    case "save_track":
    case "set_saved": {
      const next = !(savedByUri.get(current.track.uri) ?? false);
      savedByUri.set(current.track.uri, next);
      emit({ type: "saved", uri: current.track.uri, saved: next });
      return next;
    }
    case "saved_status":
      return {
        [current.track.uri]: savedByUri.get(current.track.uri) ?? false,
      };
    case "track_credits":
      return songCredits(current);
    case "audio_spectrum":
      return spectrum();
    case "audio_levels": {
      const bars = spectrum();
      const third = SPECTRUM_BARS / 3;
      return [0, 1, 2].map((band) =>
        Math.max(...bars.slice(band * third, (band + 1) * third)),
      );
    }
    case "audio_outputs":
      return ["Speakers"];
    case "whats_new":
      return { items: [] };
    case "whats_new_seen":
      return null;
    case "saved_lyrics":
    case "offline_songs":
      return [];
    case "library_items":
      return DEMO.library_items;
    case "liked_songs_count":
      return DEMO.liked_count;
    case "motion_cover":
      return current.motion_cover ? { avc: current.motion_cover } : null;
    case "list_duration":
      return [SONGS.length, current.track.duration_ms];
  }
  return null;
}

// The website pauses the demo while it is scrolled away or behind another
// tab, and carries on afterwards unless the visitor paused it.
let heldPlaying = false;
window.addEventListener("message", (event) => {
  if (event.source !== window.parent || event.data?.type !== "lyssna-demo")
    return;
  if (event.data.gesture) unsilence();
  if (event.data.visible === false && playing) {
    heldPlaying = true;
    setPlaying(false);
  } else if (event.data.visible === true && heldPlaying) {
    heldPlaying = false;
    setPlaying(true);
  }
});

for (const type of ["pointerdown", "keydown"])
  window.addEventListener(type, unsilence, { capture: true });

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
  invoke,
  convertFileSrc: (path: string) => path,
};
