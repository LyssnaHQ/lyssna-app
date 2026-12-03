import { rpc } from "./bridge";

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

/** Songs a story can play when tapped: its picks' first songs and its
 * years' songs. */
export function storyChoices(story: WrappedStory) {
  return [
    ...(storyPicks(story)?.picks.map((pick) => pick.songs[0]) ?? []),
    ...(storyYears(story)?.years.map((year) => year.song) ?? []),
  ].filter((song): song is WrappedSong => !!song);
}

/** What the section plays: its own song, else the first it shows. */
export const storySong = (story: WrappedStory) =>
  story.audio ?? story.songs.find((song) => song.preview) ?? story.songs[0];

/** Long enough to read: Spotify gives wordier cards more time. */
export function storyDuration(story: WrappedStory) {
  // The video's own end moves the story on; this is only a backstop.
  if (story.video) return story.video.ms + 3000;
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

/** Pictures named in the text, each with the lines around its name. */
function storyEntries(story: WrappedStory) {
  const lines = story.lines;
  const alts = new Set(story.pictures.map((picture) => picture.alt));
  const named = new Set(lines.map((line) => line.text));
  const used = new Set<number>();
  const small = (at: number) =>
    at > 0 &&
    at < lines.length &&
    !used.has(at) &&
    !alts.has(lines[at].text) &&
    ["body", "detail"].includes(lineKind(lines[at].size));
  const items: WrappedEntry[] = [];
  const pictures = story.pictures;
  for (let index = 0; index < pictures.length; index++) {
    const picture = pictures[index];
    if (!picture.alt) continue;
    const at = lines.findIndex(
      (line, place) => !used.has(place) && line.text === picture.alt,
    );
    if (at < 0) continue;
    used.add(at);
    const item: WrappedEntry = { image: picture.url, title: picture.alt };
    if (small(at - 1) && lines[at - 1].size !== lines[at].size) {
      item.eyebrow = lines[at - 1].text;
      used.add(at - 1);
    }
    for (const next of [at + 1, at + 2]) {
      if (!small(next) || lines[next].size === lines[at].size) break;
      const short = [7, 10].includes(lines[next].size);
      if (short && !item.sub) item.sub = lines[next].text;
      else if (!short && !item.note) item.note = lines[next].text;
      else break;
      used.add(next);
    }
    const companion = pictures[index + 1];
    if (companion?.alt && !named.has(companion.alt)) {
      item.extra = {
        image: companion.url,
        title: companion.alt,
        uri: story.songs.find((song) => song.title === companion.alt)?.uri,
      };
      index++;
    }
    items.push(item);
  }
  if (items.length >= 2)
    return { items, rest: lines.filter((_, place) => !used.has(place)) };
  // Titles and artists listed in pairs after the words, one pair a picture.
  const size = lines.at(-1)?.size;
  let start = lines.length;
  while (start > 0 && lines[start - 1].size === size) start--;
  const pairs = lines.length - start;
  if (pictures.length >= 2 && pairs === pictures.length * 2)
    return {
      items: pictures.map((picture, at): WrappedEntry => ({
        image: picture.url,
        title: lines[start + at * 2].text,
        sub: lines[start + at * 2 + 1].text,
      })),
      rest: lines.slice(0, start),
    };
  return null;
}

/** A reveal about one artist: their picture comes first, then their songs'. */
function leadPicture(story: WrappedStory) {
  if (story.pictures.length < 2) return null;
  const named = new Set(story.lines.map((line) => line.text));
  if (story.pictures.some((picture) => picture.alt && named.has(picture.alt)))
    return null;
  const songs = new Set(story.songs.map((song) => song.title));
  const first = story.pictures[0];
  if (!first.alt || songs.has(first.alt) || songs.size === 0) return null;
  return first;
}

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

const YEAR = /^(19|20)\d\d$/;
const HEADING_BOX = "#232323";

/** "2018", what happened that year, "2019"...: one picture a year. */
function storyYears(story: WrappedStory) {
  const lines = story.lines;
  const first = lines.findIndex((line) => YEAR.test(line.text));
  if (first < 0 || lines.filter((line) => YEAR.test(line.text)).length < 3)
    return null;
  const years: WrappedYear[] = [];
  for (const line of lines.slice(first)) {
    if (YEAR.test(line.text)) years.push({ year: line.text });
    else {
      const last = years[years.length - 1];
      last.text = last.text ? `${last.text} ${line.text}` : line.text;
    }
  }
  const covers = story.pictures.length
    ? story.pictures.map((picture) => picture.url)
    : story.songs.map((song) => song.image);
  years.forEach((year, at) => {
    year.image = covers[at];
    const song = story.songs[at];
    if (song && story.songs.length >= years.length) year.song = song;
  });
  return { years, rest: lines.slice(0, first) };
}

const RANK = /^\d{1,2}$/;

/** Top songs and playlists: each title-sized line starts the next place. */
function storyRanked(story: WrappedStory) {
  const lines = story.lines.filter((line) => !RANK.test(line.text.trim()));
  const starts = lines.flatMap((line, at) => (line.size === 17 ? [at] : []));
  if (starts.length < 3) return null;
  const songs = new Map(story.songs.map((song) => [song.title, song]));
  const named = new Map(
    story.pictures.flatMap((picture) =>
      picture.alt ? [[picture.alt, picture.url] as const] : [],
    ),
  );
  const items = starts.map((start, place) => {
    const title = lines[start].text;
    const song = songs.get(title);
    const item: WrappedEntry = {
      title,
      uri: song?.uri,
      image:
        song?.image ??
        named.get(title) ??
        (story.pictures.length === starts.length
          ? story.pictures[place].url
          : undefined),
    };
    for (const line of lines.slice(start + 1, starts[place + 1])) {
      if (
        !item.sub &&
        (line.text === song?.artists || line.text.split(/\s+/).length <= 6)
      )
        item.sub = line.text;
      else item.note = item.note ? `${item.note} ${line.text}` : line.text;
    }
    if (!item.sub && song) item.sub = song.artists;
    return item;
  });
  return { items, rest: lines.slice(0, starts[0]) };
}

const titleCase = (text: string) =>
  text.split(/\s+/).every((word) => !/^\p{Ll}/u.test(word));

/** The year's summary: a card per "Your ..." heading, each a set of labelled
 * values, the way Spotify lays out its shareable summary. */
function storyCards(story: WrappedStory) {
  if (!story.id.startsWith("summary")) return null;
  const cards: WrappedCard[] = [];
  for (const line of story.lines) {
    const text = line.text.trim();
    if (text.startsWith("Your ") || !cards.length) {
      cards.push({ title: text, sections: [] });
      continue;
    }
    const card = cards[cards.length - 1];
    if (line.size === 6 && titleCase(text)) {
      card.sections.push({ label: text, values: [] });
      continue;
    }
    const section = card.sections[card.sections.length - 1];
    if (section)
      section.values.push({ text, big: line.size >= 1 && line.size <= 3 });
  }
  // "Top Artist: Top 0.05% fan" leaves the name to the "Top Artists" list.
  const lists = cards.flatMap((card) =>
    card.sections.filter((section) => section.values.length > 2),
  );
  for (const card of cards)
    for (const section of card.sections) {
      if (section.values.length > 2) continue;
      const list = lists.find((item) => item.label === `${section.label}s`);
      const name = list?.values[0]?.text;
      if (name && !section.values.some((value) => value.text === name))
        section.values.unshift({ text: name, big: true });
      section.values.forEach((value, at) => (value.big = at === 0));
    }
  const kept = cards.filter((card) => card.sections.length);
  if (!kept.length) return null;
  kept.forEach((card, at) => (card.image = story.pictures[at]?.url));
  return kept;
}

const ordinal = (place: number) => {
  const tens = place % 100;
  const suffix =
    tens >= 11 && tens <= 13
      ? "th"
      : (["th", "st", "nd", "rd"][place % 10] ?? "th");
  return `${place}${suffix} place`;
};

/** The countdown to the top song: each song's story gets its place above
 * the title, counting down to the top one. */
export function countdownPlaces(stories: WrappedStory[]) {
  const places = new Map<string, string>();
  const groups = new Map<string, WrappedStory[]>();
  for (const story of stories) {
    const group = story.id.replace(/-\d+$/, "");
    if (!/song/.test(group)) continue;
    const named = story.audio && story.lines[0]?.text === story.audio.title;
    if (named) groups.set(group, [...(groups.get(group) ?? []), story]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.forEach((story, at) => {
      const place = group.length - at;
      const own = story.lines.find((line) =>
        /^your top song$/i.test(line.text.trim()),
      );
      places.set(
        story.id,
        place === 1 ? (own?.text ?? "Your top song") : ordinal(place),
      );
    });
  }
  return places;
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

export type WrappedPick = { label: string; songs: WrappedSong[] };

/** A heading over a few same-sized names, such as genres, with their songs
 * sent in order, an even share each. */
function storyPicks(story: WrappedStory) {
  const [heading, ...names] = story.lines;
  if (
    !heading ||
    names.length < 3 ||
    names.some(
      (line) =>
        line.size !== names[0].size ||
        lineKind(line.size) === "body" ||
        line.text.split(/\s+/).length > 4,
    )
  )
    return null;
  const share = story.songs.length / names.length;
  if (share < 1 || !Number.isInteger(share)) return null;
  return {
    heading,
    picks: names.map((line, at) => ({
      label: line.text,
      songs: story.songs.slice(at * share, (at + 1) * share),
    })),
  };
}

/** Stories the listener works through themselves, so the timer waits. */
export function storyWaits(story: WrappedStory) {
  return (
    !!story.quiz ||
    !!storyYears(story) ||
    !!storyCards(story) ||
    !!storyPicks(story)
  );
}

/** Short label and value lines after the heading, such as "Age" and "28". */
function storyFacts(lines: WrappedLine[]) {
  const heading = lines.findIndex(
    (line) => !["body", "detail"].includes(lineKind(line.size)),
  );
  if (heading < 0) return null;
  const tail = lines.slice(heading + 1);
  if (
    tail.length < 4 ||
    tail.length % 2 !== 0 ||
    tail.some(
      (line) =>
        !["body", "detail"].includes(lineKind(line.size)) ||
        line.text.split(/\s+/).length > 3,
    )
  )
    return null;
  const facts: WrappedPair[] = [];
  for (let at = 0; at < tail.length; at += 2)
    facts.push({ label: tail[at].text, value: tail[at + 1].text });
  return { facts, rest: lines.slice(0, heading + 1) };
}

export function storyLayout(story: WrappedStory) {
  const cards = storyCards(story);
  if (cards) return { ...emptyLayout, cards };
  const years = storyYears(story);
  if (years)
    return finish(story, {
      ...emptyLayout,
      lines: years.rest,
      years: years.years,
    });
  const picks = storyPicks(story);
  if (picks)
    return finish(story, {
      ...emptyLayout,
      lines: [picks.heading],
      picks: picks.picks,
    });
  const ranked = storyRanked(story);
  if (ranked)
    return finish(story, {
      ...emptyLayout,
      lines: ranked.rest,
      entries: ranked.items,
    });
  const layout = { ...emptyLayout, ...baseLayout(story) };
  const facts = layout.entries.length ? null : storyFacts(layout.lines);
  if (facts) {
    layout.lines = facts.rest;
    layout.facts = facts.facts;
    layout.dense = false;
  }
  return finish(story, layout);
}

const emptyLayout = {
  lines: [] as WrappedLine[],
  pictures: [] as WrappedPicture[],
  songs: [] as WrappedSong[],
  entries: [] as WrappedEntry[],
  facts: [] as WrappedPair[],
  years: [] as WrappedYear[],
  cards: [] as WrappedCard[],
  picks: [] as WrappedPick[],
  feature: null as WrappedFeature | null,
  dense: false,
  spotlight: false,
};

function finish(story: WrappedStory, layout: typeof emptyLayout) {
  const audio = story.audio;
  // Lines without a size are mostly the answer a card builds up to.
  const sized = layout.lines.map((line) =>
    line.size === 0 && line.text.split(/\s+/).length <= 4
      ? { ...line, size: 4 }
      : line,
  );
  // Spotify's heading is sometimes set small beside its graphics; with the
  // graphics gone it should still read as the heading.
  if (
    sized.length &&
    !sized.some((line) => !["body", "detail"].includes(lineKind(line.size)))
  )
    sized[0] = { ...sized[0], size: 4 };
  const lines: WrappedLine[] = [];
  for (let at = 0; at < sized.length; at++) {
    const line = sized[at];
    const next = sized[at + 1];
    // A song named on one line and its artists on the next read as one.
    if (audio && line.text === audio.title && next?.text === audio.artists) {
      lines.push({ ...line, text: `${audio.title} by ${audio.artists}` });
      at++;
      continue;
    }
    const heading = ["headline", "title"].includes(lineKind(line.size));
    const before = lines[lines.length - 1];
    if (
      before &&
      ["headline", "title"].includes(lineKind(before.size)) &&
      [7, 10].includes(line.size) &&
      line.text.split(/\s+/).length <= 5
    ) {
      lines.push({ ...line, byline: true });
      continue;
    }
    lines.push(heading && !line.boxed ? { ...line, boxed: HEADING_BOX } : line);
  }
  return { ...layout, lines };
}

function baseLayout(story: WrappedStory) {
  // Each picture's own lines belong with it; the songs are only the
  // clips the story plays.
  const grouped = storyEntries(story);
  if (grouped)
    return {
      lines: grouped.rest,
      pictures: [],
      songs: [],
      entries: grouped.items,
      feature: null as WrappedFeature | null,
      dense: false,
      spotlight: false,
    };
  const lead = leadPicture(story);
  if (lead)
    return {
      lines: story.lines,
      pictures: [],
      songs: [],
      entries: [] as WrappedEntry[],
      feature: { image: lead.url, caption: lead.alt } as WrappedFeature | null,
      dense: false,
      spotlight: false,
    };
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
  const lines = story.lines.filter(
    (line) => !named.has(line.text) && !named.has(line.text.split(" by ")[0]),
  );
  const words = lines.reduce(
    (total, line) => total + line.text.split(/\s+/).length,
    0,
  );
  return {
    lines,
    pictures: pictures.slice(0, 6),
    songs,
    entries: [] as WrappedEntry[],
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
