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

/** "Kanye West, Kanye West & JAY-Z" as each artist once, in order. */
export const artistNames = (singer: string): string[] =>
  engine.artistNames(singer);

/**
 * The voices a section names, in order, each as it reads: Genius styles them
 * plain, italic, bold. Commas separate voices when one is a group ("Kanye
 * West, Kanye West & JAY-Z, JAY-Z"); otherwise each artist is one ("A & B").
 */
export const voicesOf = (singer: string): string[] => engine.voicesOf(singer);
