import * as engine from "./lyric-engine";

export interface SongSection {
  part: string;
  /** Who sings it, when the song has more than one artist. */
  singer?: string;
}

/** The Genius section a header names, like "Verse" for "Verso 2: Ana",
 *  or undefined for anything else. */
export const songPart = (header: string): string | undefined =>
  engine.songPart(header);

/** The section a header names, with who sings it when it says. */
export function songSection(header: string): SongSection | undefined {
  const raw = engine.songSection(header);
  return raw ? (JSON.parse(raw) as SongSection) : undefined;
}

/** How a section reads: "Verse - Nicki Minaj". */
export const sectionLabel = (section: SongSection) =>
  section.singer ? `${section.part} - ${section.singer}` : section.part;

export const SONG_PARTS: string[] = engine.songParts();

const partKey = (text: string) =>
  text.toLowerCase().replace(/[\s\p{Dash_Punctuation}]+/gu, "");
const hyphenated = new Map(
  SONG_PARTS.filter((part) => part.includes("-")).map((part) => [
    partKey(part),
    part,
  ]),
);

/** "PreChorus 2" and "post – drop" as "Pre-Chorus 2" and "Post-Drop"; any
 *  other name stays as typed. */
export function normalizeSongPart(name: string): string {
  const [, text, number] = /^(.*?)\s*(\d*)$/su.exec(name.trim()) ?? [];
  const part = hyphenated.get(partKey(text ?? ""));
  return part ? (number ? `${part} ${number}` : part) : name;
}

const plain = new Map(
  SONG_PARTS.map((part) => [part.toLowerCase().replace(/-/g, " "), part]),
);

/** The section a line without brackets names: "Chorus", "verse 2:". English
 *  names only, as others are more likely to be lyrics. */
export function bareSongPart(line: string): string | undefined {
  const name = line
    .trim()
    .replace(/\s*:$/, "")
    .replace(/\s+\d+$/, "");
  return (
    plain.get(name.toLowerCase().replace(/[\s\p{Dash_Punctuation}]+/gu, " ")) ??
    hyphenated.get(partKey(name))
  );
}

/** "Kanye West, Kanye West & JAY-Z" as each artist once, in order. */
export const artistNames = (singer: string): string[] =>
  engine.artistNames(singer);

/**
 * The voices a section names, in order: Genius styles them plain, italic,
 * bold. Commas separate groups ("Kanye West, Kanye West & JAY-Z, JAY-Z"),
 * but only the last ampersand splits the final part ("A, B & C" is three),
 * and a trailing comma closes a group ("A & B," is one shared voice).
 */
export const voicesOf = (singer: string): string[] => engine.voicesOf(singer);

/** Voices as a heading that reads back the same: "A & B" for two solo voices,
 *  otherwise commas, closed with one when the last voice is a group. */
export const singerList = (voices: readonly string[]): string =>
  engine.singerList([...voices]);

/** What reads before a voice in a heading: "A, B & C", but commas throughout
 *  when a voice is a group so the group stays readable. */
export const singerSeparator = (index: number, voices: readonly string[]) =>
  index === 0
    ? ""
    : index === voices.length - 1 &&
        !voices.some((name) => name.includes(" & "))
      ? " & "
      : ", ";
