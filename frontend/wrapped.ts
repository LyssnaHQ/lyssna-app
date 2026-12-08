import { rpc } from "./bridge";
import * as engine from "./lyric-engine";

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
      .catch(() => null);
    videos.set(id, found);
  }
  return found;
}

const clipStarts = new Map<string, Promise<number | null>>();

/** Where the section's clip sits in its song, so Lyssna plays it from there. */
export function clipStart(song: WrappedSong) {
  if (!song.preview) return Promise.resolve(null);
  const key = `${song.uri} ${song.preview}`;
  let found = clipStarts.get(key);
  if (!found) {
    found = rpc<number | null>("wrapped_clip_start", {
      uri: song.uri,
      preview: song.preview,
    }).catch(() => {
      // A refused or throttled lookup may work next time.
      clipStarts.delete(key);
      return null;
    });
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

export function storyLayout(story: WrappedStory): WrappedStoryLayout {
  return JSON.parse(
    engine.wrappedStoryLayout(JSON.stringify(story)),
  ) as WrappedStoryLayout;
}
