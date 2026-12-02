import { rpc } from "./bridge";

export type WrappedLine = {
  text: string;
  size: number;
  boxed?: string;
  colour?: string;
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
};
export type Wrapped = { stories: WrappedStory[] };

export function exportWrapped(wrapped: Wrapped) {
  const text = JSON.stringify({ format: "lyssna-wrapped", version: 1, stories: wrapped.stories });
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "lyssna-wrapped.json";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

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
  const words = name.replace(/([A-Z])/g, " $1").toLowerCase().trim();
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
    }).catch(() => null);
    clipStarts.set(key, found);
  }
  return found;
}

/** What the section plays: its own song, else the first it shows. */
export const storySong = (story: WrappedStory) =>
  story.audio ??
  story.songs.find((song) => song.preview) ??
  story.songs[0];

/** Long enough to read: Spotify gives wordier cards more time. */
export function storyDuration(story: WrappedStory) {
  const words = [...story.lines, ...(story.quiz?.reveal ?? [])].reduce(
    (total, line) => total + line.text.split(/\s+/).length,
    0,
  );
  return Math.min(Math.max(5500 + words * 160, 7000), 16000);
}

export function lineKind(size: number) {
  if (size >= 1 && size <= 3) return "headline";
  if (size === 4 || size === 17) return "title";
  if (size === 5 || size === 7 || size === 10) return "detail";
  return "body";
}

/** What the card shows: songs and pictures once, not also as text. */
export function storyLayout(story: WrappedStory) {
  const songs = story.songs.slice(0, 12);
  const audio = story.audio;
  // A story about one song or one picture shows it big, beside the words.
  const aboutSong =
    !!audio &&
    songs.length === 0 &&
    (story.pictures.some((picture) => picture.alt === audio.title) ||
      story.lines.some((line) => line.text.includes(audio.title)));
  const lone =
    story.pictures.length === 1 && songs.length === 0
      ? story.pictures[0]
      : null;
  const feature = aboutSong
    ? { image: audio?.image ?? lone?.url, uri: audio?.uri }
    : lone
      ? { image: lone.url, uri: undefined }
      : null;
  const named = new Set(
    songs.flatMap((song) => [song.title, song.artists]).filter(Boolean),
  );
  // Song covers sent again as pictures: the songs already show them.
  const pictures =
    feature || story.pictures.length <= songs.length
      ? []
      : story.pictures.filter(
          (picture) => !picture.alt || !named.has(picture.alt),
        );
  for (const picture of pictures) if (picture.alt) named.add(picture.alt);
  // Lines without a size are mostly the answer a card builds up to.
  const lines = story.lines
    .filter(
      (line) =>
        !named.has(line.text) && !named.has(line.text.split(" by ")[0]),
    )
    .map((line) =>
      line.size === 0 && line.text.split(/\s+/).length <= 4
        ? { ...line, size: 4 }
        : line,
    );
  // Spotify's heading is sometimes set small beside its graphics; with the
  // graphics gone it should still read as the heading.
  if (
    lines.length &&
    !lines.some((line) => !["body", "detail"].includes(lineKind(line.size)))
  )
    lines[0] = { ...lines[0], size: 4 };
  const words = lines.reduce(
    (total, line) => total + line.text.split(/\s+/).length,
    0,
  );
  return {
    lines,
    pictures: pictures.slice(0, 6),
    songs,
    feature,
    dense: words > 55 || lines.length > 9,
    spotlight:
      !feature &&
      pictures.length === 0 &&
      songs.length === 0 &&
      !story.quiz &&
      story.number == null &&
      lines.length <= 3,
  };
}
