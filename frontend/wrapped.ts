import { rpc } from "./bridge";
import * as engine from "./lyric-engine";
import { vocalGap } from "./lyric-motion";
import type { Lyrics, Track } from "./types";
import { displayLyrics } from "./word-sync";

export type WrappedLine = {
  text: string;
  size: number;
  boxed?: string;
  colour?: string;
  /** Sits right under the line before it, as an artist under its title. */
  byline?: boolean;
};
export type WrappedChoice = {
  text: string;
  detail?: string;
  image?: string;
  uri?: string;
};
export type WrappedQuiz = {
  choices: WrappedChoice[];
  answer?: number;
  right: WrappedLine[];
  wrong: WrappedLine[];
  reveal: WrappedLine[];
  before?: number;
  after?: number;
};
export type WrappedFact = { name: string; value: number };
export type WrappedSong = {
  uri: string;
  title: string;
  artists: string;
  image?: string;
  preview?: string;
};
export type WrappedPicture = { url: string; alt?: string };
export type WrappedStory = {
  id: string;
  label: string;
  background?: string;
  accent?: string;
  number?: number;
  summary?: string;
  texture?: string;
  audio?: WrappedSong;
  audio_group?: string;
  lines: WrappedLine[];
  facts: WrappedFact[];
  songs: WrappedSong[];
  pictures: WrappedPicture[];
  tiers?: WrappedLine[];
  quiz?: WrappedQuiz;
  save?: { uri: string; label: string; done: string };
  /** An artist's video message. */
  video?: { id: string; ms: number };
  /** Artist trading cards. */
  cards?: { name: string; rank: number }[];
};
export type Wrapped = { stories: WrappedStory[] };

let loading: Promise<Wrapped> | null = null;
let loadingFor = "";

/** One fetch per run: Wrapped doesn't change while Lyssna is open. */
export const loadWrapped = (account: string) => {
  if (!loading || loadingFor !== account) {
    loadingFor = account;
    loading = rpc<Wrapped | null>("wrapped").then(
      (wrapped) => ({ stories: wrapped?.stories ?? [] }),
      (error) => {
        loading = null;
        throw error;
      },
    );
  }
  return loading;
};

const humanise = (name: string) => {
  const words = name
    .replace(/([A-Z])/g, " $1")
    .toLowerCase()
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** The big number a story is built around, with what it counts. */
export function storyHero(story: WrappedStory) {
  if (story.quiz) return null;
  if (story.number != null) return { value: story.number, label: "" };
  const fact = story.facts.find(
    (fact) => Number.isInteger(fact.value) && !/input$/i.test(fact.name),
  );
  return fact ? { value: fact.value, label: humanise(fact.name) } : null;
}

const videos = new Map<
  string,
  Promise<{ video: string; audio: string } | null>
>();

/** An artist's video and its voice, fetched once per run. */
export function artistVideo(id: string) {
  let found = videos.get(id);
  if (!found) {
    // Media may only come from blobs (see the CSP), never data URLs.
    const blob = (data: string) => {
      const [head, body] = data.split(",", 2);
      const bytes = Uint8Array.from(atob(body), (char) => char.charCodeAt(0));
      return URL.createObjectURL(
        new Blob([bytes], { type: head.slice(5).split(";")[0] }),
      );
    };
    found = rpc<{ video: string; audio: string }>("wrapped_video", { id })
      .then((files) => ({
        video: blob(files.video),
        audio: blob(files.audio),
      }))
      .catch(() => {
        videos.delete(id);
        return null;
      });
    videos.set(id, found);
  }
  return found;
}

/** Somewhere in the middle of a song whose clip can't be found, the same
 * place each time. */
export function middleStart(uri: string, durationMs = 0) {
  if (!(durationMs > 0)) return null;
  let hash = 2166136261;
  for (let at = 0; at < uri.length; at++)
    hash = Math.imul(hash ^ uri.charCodeAt(at), 16777619);
  return Math.round(durationMs * (0.35 + ((hash >>> 0) / 2 ** 32) * 0.3));
}

/** The next sung line when `start` falls in an instrumental stretch. */
export function sungStart(
  lyrics: Lyrics | undefined,
  start: number,
  durationMs?: number,
) {
  if (!lyrics?.synced) return start;
  // Line-synced lyrics hold a line through the break after it until its
  // sung end is estimated.
  const { lines } = displayLyrics(lyrics, true, false, durationMs);
  const gap = vocalGap(lines, start);
  if (!gap) return start;
  return (
    lines.find((line) => !line.background && line.start_ms >= gap.end)
      ?.start_ms ?? start
  );
}

const LYRICS_WAIT_MS = 450;
const clipStarts = new Map<string, Promise<number | null>>();

/** Where the section's clip sits in its song, so Lyssna plays it from there. */
export function clipStart(song: WrappedSong) {
  if (!song.preview) return Promise.resolve(null);
  const key = `${song.uri} ${song.preview}`;
  let found = clipStarts.get(key);
  if (!found) {
    found = (async () => {
      const track = rpc<Track>("resolve_track", { uri: song.uri }).catch(
        () => undefined,
      );
      const lyrics = track
        .then((item) => item && rpc<Lyrics>("source_lyrics", { track: item }))
        .catch(() => undefined);
      const aligned = await rpc<number | null>("wrapped_clip_start", {
        uri: song.uri,
        preview: song.preview,
      }).catch(() => {
        // A refused or throttled lookup may work next time.
        clipStarts.delete(key);
        return null;
      });
      const start =
        aligned ?? middleStart(song.uri, (await track)?.duration_ms);
      if (start == null) return null;
      const words = await Promise.race([
        lyrics,
        new Promise<undefined>((resolve) =>
          setTimeout(resolve, LYRICS_WAIT_MS),
        ),
      ]);
      return sungStart(words, start, words && (await track)?.duration_ms);
    })();
    clipStarts.set(key, found);
  }
  return found;
}

const CLIP_WAIT_MS = 2000;

/** Plays a story's song from its clip. Lining the clip up downloads the
 * whole song, so if that is slow the song starts from the top and moves to
 * the clip once it is known. Returns a cancel for when the story moves on. */
export function playClip(
  song: WrappedSong,
  onPlay: (uris: string[], offset: number) => void,
  onPlayAt: (uri: string, positionMs: number) => void,
) {
  let live = true;
  let started = false;
  const fallback = window.setTimeout(() => {
    if (!live) return;
    started = true;
    onPlay([song.uri], 0);
  }, CLIP_WAIT_MS);
  void clipStart(song).then((start) => {
    window.clearTimeout(fallback);
    if (!live) return;
    if (start != null) onPlayAt(song.uri, start);
    else if (!started) onPlay([song.uri], 0);
  });
  return () => {
    live = false;
    window.clearTimeout(fallback);
  };
}

const warming: WrappedSong[] = [];
let warmers = 0;

/** Lines up clips in the background one at a time, so each is ready (and
 * its song in the audio cache) before the listener reaches it. Each needs
 * the whole song, and Spotify throttles audio keys when asked for many at
 * once, which stalls the song actually playing. */
export function warmClips(songs: WrappedSong[]) {
  const queued = new Set(warming.map((song) => song.uri));
  warming.push(
    ...songs.filter((song) => song.preview && !queued.has(song.uri)),
  );
  while (warmers < 1 && warming.length) {
    warmers++;
    void (async () => {
      for (let song = warming.shift(); song; song = warming.shift())
        await clipStart(song);
      warmers--;
    })();
  }
}

/** Drops songs not yet lined up, as when Wrapped closes. */
export function stopWarming() {
  warming.length = 0;
}

export type WrappedFeature = { image?: string; uri?: string; caption?: string };
export type WrappedEntry = {
  rank?: number;
  image?: string;
  title: string;
  eyebrow?: string;
  sub?: string;
  /** The song, when the entry is one, so it can be played. */
  uri?: string;
  note?: string;
  /** A second picture that goes with this one, such as an artist's top song. */
  extra?: { image: string; title: string; uri?: string };
};
export type WrappedYear = {
  year: string;
  text?: string;
  image?: string;
  song?: WrappedSong;
};
export type WrappedCard = {
  title: string;
  image?: string;
  sections: { label: string; values: { text: string; big: boolean }[] }[];
};
export type WrappedPair = { label: string; value: string };
export type WrappedPick = { label: string; songs: WrappedSong[] };
export type WrappedStoryLayout = {
  lines: WrappedLine[];
  pictures: WrappedPicture[];
  songs: WrappedSong[];
  entries: WrappedEntry[];
  facts: WrappedPair[];
  years: WrappedYear[];
  cards: WrappedCard[];
  picks: WrappedPick[];
  feature: WrappedFeature | null;
  dense: boolean;
  spotlight: boolean;
  /** The entries are the listener's playlists. */
  playlists: boolean;
};

/** Songs a story can play when tapped: its picks' first songs and its
 * years' songs. */
export function storyChoices(story: WrappedStory): WrappedSong[] {
  return JSON.parse(
    engine.wrappedStoryChoices(JSON.stringify(story)),
  ) as WrappedSong[];
}

/** What the section plays: its own song, else the first it shows. */
export const storySong = (story: WrappedStory) =>
  story.audio ?? story.songs.find((song) => song.preview) ?? story.songs[0];

const MILESTONES = [500, 2_000, 10_000, 50_000, 100_000];
const CLIMB_MS = 720;
const REST_MS = 500;

export const milestonesPassed = (minutes: number) =>
  MILESTONES.filter((milestone) => milestone <= minutes).length;

/** How far a minutes count has climbed: it slows into each milestone it
 * passes and rests there before the next. */
export function milestoneCount(value: number, elapsed: number) {
  const stops = [...MILESTONES.filter((milestone) => milestone < value), value];
  const step = Math.min(
    Math.floor(elapsed / (CLIMB_MS + REST_MS)),
    stops.length - 1,
  );
  const part = Math.min((elapsed - step * (CLIMB_MS + REST_MS)) / CLIMB_MS, 1);
  const from = stops[step - 1] ?? 0;
  return {
    shown: Math.floor(from + (stops[step] - from) * part ** 2 * (3 - 2 * part)),
    done: step === stops.length - 1 && part === 1,
  };
}

/** Long enough to read: Spotify gives wordier cards more time. */
export function storyDuration(story: WrappedStory) {
  return engine.wrappedStoryDuration(JSON.stringify(story));
}

export function lineKind(size: number) {
  if (size >= 1 && size <= 3) return "headline";
  if (size === 4 || size === 17) return "title";
  if (size === 5 || size === 7 || size === 10) return "detail";
  return "body";
}

/** The countdown to the top song: each song's story gets its place above
 * the title, counting down to the top one. */
export function countdownPlaces(stories: WrappedStory[]) {
  const entries = JSON.parse(
    engine.wrappedCountdownPlaces(JSON.stringify(stories)),
  ) as Record<string, string>;
  return new Map(Object.entries(entries));
}

/** The story with its countdown place set above its title. */
export function withPlace(story: WrappedStory, place?: string) {
  if (!place) return story;
  return {
    ...story,
    lines: [
      { text: place, size: 6 },
      ...story.lines.filter((line) => line.text !== place),
    ],
  };
}

/** Stories the listener works through themselves, so the timer waits. */
export function storyWaits(story: WrappedStory) {
  return engine.wrappedStoryWaits(JSON.stringify(story));
}

/** The end of a section, where the listener moves on when ready. */
export function storyHolds(stories: WrappedStory[], index: number) {
  const story = stories[index];
  const next = stories[index + 1];
  if (!story) return false;
  if (!next || /^(?:summary|outro)(?:-|$)/i.test(story.id)) return true;
  const section = (id?: string) => id?.replace(/-\d+$/, "");
  const own = section(story.id);
  return (
    own !== section(next.id) &&
    !/^intro(?:-|$)/i.test(story.id) &&
    (own === section(stories[index - 1]?.id) || story.songs.length > 1)
  );
}

/** The year's top artists in order, from the longest run of artist cards. */
export function rankedArtists(stories: WrappedStory[]) {
  let best: string[] = [];
  for (const { cards = [] } of stories) {
    const names: string[] = [];
    for (let rank = 1; rank <= 5; rank++) {
      const card = cards.find((item) => item.rank === rank);
      if (!card) break;
      names.push(card.name);
    }
    if (names.length > best.length) best = names;
  }
  return best;
}

const ORDINALS = [
  "first",
  "second",
  "third",
  "fourth",
  "fifth",
  "sixth",
  "seventh",
  "eighth",
  "ninth",
  "tenth",
];

/** "your first year on Spotify", counting on with the year shown. */
export function yearHeading(text: string, year: number) {
  const ordinal = ORDINALS[year];
  if (!ordinal) return text;
  return text.replace(/\bfirst(?=\s+year\b)/i, (first) =>
    first[0] === "F" ? ordinal[0].toUpperCase() + ordinal.slice(1) : ordinal,
  );
}

export function storyLayout(
  story: WrappedStory,
  ranked_artists?: string[],
): WrappedStoryLayout {
  return JSON.parse(
    engine.wrappedStoryLayout(JSON.stringify({ ...story, ranked_artists })),
  ) as WrappedStoryLayout;
}
