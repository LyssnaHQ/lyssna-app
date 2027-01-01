import type { Line, Lyrics, Word } from "./types";
import {
  correctedSplit,
  correctIng,
  cutAt,
  learnedKey,
  refineBeats,
  repeatedPieces,
  suggestSplit,
  symbolPieces,
  type LearnedSplits,
} from "./ttml-syllables";
import {
  artistNames,
  normalizeSongPart,
  sectionLabel,
  singerList,
  bareSongPart,
  songSection,
  voicesOf,
  type SongSection,
} from "./song-parts";
import { voiceStyleFor, voiceStyleIndex } from "./voice-colors";
import { type TextDirection, textDirection } from "./text-direction";
import { voiceKey, voicePalette, type VoiceColors } from "./voice-palette";

export interface CreatorUnit {
  text: string;
  joined: boolean;
  /** A typed space wins over joining after a word that ends in a hyphen. */
  explicitSpace?: boolean;
  explicitLowercase?: boolean;
  /** The reading, split with "|" into the pieces it's sung in: 命 as "i|no|chi". */
  roman?: string;
  /** The reading came from Auto romanize, so running it again may replace it. */
  romanAuto?: boolean;
  /**
   * Whether the reading starts a new word. Japanese syllables have no
   * spaces between them, so the romanizer or the file says where words
   * break; unknown falls back to the word's own spacing.
   */
  romanSpaced?: boolean;
  /** When each reading piece after the first starts; missing ones are spread evenly. */
  romanStarts?: (number | null)[];
  start?: number;
  end?: number;
  /** Which of the section's voices sings this word, when not the line's. */
  sungBy?: string;
}
export interface CreatorLine {
  units: CreatorUnit[];
  /** Line-synced lyrics keep their line's time until each word is timed. */
  /** Has no end while the line is still being tapped. */
  lineTiming?: { start: number; end?: number };
  background: boolean;
  opposite: boolean;
  translation?: string;
  romanization?: string;
  /** A space typed after the last word, waiting for the next one. */
  spaceAfter?: boolean;
  /** Set by hand when the script gives the wrong reading direction. */
  direction?: TextDirection;
  /** The song section starting at this line, like "Chorus". Optional. */
  part?: string;
  /** Who sings that section, when the song has more than one artist. */
  singer?: string;
  /** Custom colours for that section's voices. */
  voiceColors?: VoiceColors;
  /** Which of the section's voices sings this line; the first when unset. */
  sungBy?: string;
}
export interface Cursor {
  line: number;
  unit: number;
  /** Which piece of a split reading is being timed. */
  part?: number;
}
export interface SongMeta {
  name: string;
  artists: string[];
  album?: string;
  spotifyId?: string;
  durationMs?: number;
  songwriters?: string[];
}
export interface MetaEntry {
  key: string;
  values: string[];
  /** Emptied on purpose, so nothing fills it in again. */
  cleared?: true;
}

// Key names as the AMLL TTML DB stores them. Songwriters go to
// iTunesMetadata instead of an amll:meta tag.
export const META_KEYS = [
  "musicName",
  "artists",
  "isrc",
  "appleMusicId",
  "ncmMusicId",
  "qqMusicId",
  "ttmlAuthorGithub",
  "ttmlAuthorGithubLogin",
] as const;
export const AUTHOR_KEYS = ["ttmlAuthorGithub", "ttmlAuthorGithubLogin"];
/** Always the song's own; not editable. */
export const SONG_KEYS = ["album", "spotifyId"];

export function defaultMetadata(
  meta: SongMeta,
  author: MetaEntry[] = [],
): MetaEntry[] {
  const known: Record<string, string[]> = {
    musicName: meta.name ? [meta.name] : [],
    artists: meta.artists,
  };
  for (const entry of author)
    if (AUTHOR_KEYS.includes(entry.key)) known[entry.key] = entry.values;
  return withSongwriters(
    META_KEYS.map((key) => ({ key, values: [...(known[key] ?? [])] })),
    meta,
  );
}

/** Fills Songwriter from the song's credits unless the entries already
 *  have one, even an emptied one the person cleared on purpose. */
export function withSongwriters(
  entries: MetaEntry[],
  meta: SongMeta,
): MetaEntry[] {
  const names = filled(meta.songwriters ?? []);
  if (!names.length || entries.some((entry) => entry.key === "songwriters"))
    return entries;
  const after = entries.findIndex((entry) => entry.key === "artists") + 1;
  const at = after > 0 ? after : entries.length;
  return [
    ...entries.slice(0, at),
    { key: "songwriters", values: names },
    ...entries.slice(at),
  ];
}

/** Fills release details the entries leave open. */
export function withRelease(
  entries: MetaEntry[],
  release: MetaEntry[],
): MetaEntry[] {
  if (!release.length) return entries;
  const known = new Map(release.map((entry) => [entry.key, entry]));
  const merged = entries.map((entry) => {
    const found = known.get(entry.key);
    known.delete(entry.key);
    return found && !entry.values.length && !entry.cleared ? found : entry;
  });
  return [...merged, ...known.values()];
}

export function metaProblem(key: string, value: string): string | null {
  const text = value.trim();
  if (!text) return null;
  if (key === "isrc" && !/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(text))
    return "An ISRC is 12 characters, like USUM71703861.";
  if (
    (key === "appleMusicId" ||
      key === "ncmMusicId" ||
      key === "ttmlAuthorGithub") &&
    !/^\d+$/.test(text)
  )
    return "Use digits only.";
  if (key === "spotifyId" && !/^[A-Za-z0-9]{22}$/.test(text))
    return "A Spotify ID is 22 letters and digits.";
  if (key === "qqMusicId" && !/^[A-Za-z0-9]+$/.test(text))
    return "Use letters and digits only.";
  if (key === "ttmlAuthorGithubLogin" && !/^[A-Za-z0-9-]{1,39}$/.test(text))
    return "That isn't a GitHub username.";
  return null;
}

const OPPOSITE_PREFIX = "v2:";

/**
 * Plain text to lines. One lyric line per text line; `|` splits a word into
 * syllables; a line wrapped in parentheses is a background vocal; a `v2:`
 * prefix gives the line to the second singer.
 */
/**
 * Genius brackets backing vocals inside the line they echo, with ";"
 * between separate ones. Each bracketed part moves to a background line of
 * its own after the line, so "Who am I? (I'm a star; I'm a star)" becomes
 * the line plus two background lines. Lines with unbalanced brackets stay.
 */
export function geniusBackgrounds(text: string): string {
  return text
    .split(/\r?\n/)
    .flatMap((raw) => {
      let body = raw.trim();
      let prefix = "";
      if (body.toLowerCase().startsWith(OPPOSITE_PREFIX)) {
        prefix = `${OPPOSITE_PREFIX} `;
        body = body.slice(OPPOSITE_PREFIX.length).trim();
      }
      const groups: string[] = [];
      let main = "";
      let depth = 0;
      let group = "";
      for (const character of body) {
        if (character === "(") {
          if (depth++ > 0) group += character;
        } else if (character === ")" && depth > 0) {
          if (--depth > 0) group += character;
          else {
            groups.push(group);
            group = "";
            main += " ";
          }
        } else if (depth > 0) group += character;
        else main += character;
      }
      if (depth > 0 || !groups.length) return [raw];
      const backgrounds = groups.flatMap((inner) =>
        inner
          .split(";")
          .map((part) => part.trim())
          .filter(Boolean)
          .map((part) => `${prefix}(${part})`),
      );
      main = main
        .replace(/\s+/g, " ")
        .replace(/\s+([,.!?])/g, "$1")
        .trim();
      return [...(main ? [`${prefix}${main}`] : []), ...backgrounds];
    })
    .join("\n");
}

/**
 * The Genius section a "[Chorus]" style line names, in any language Genius
 * writes them: "[Verse 2: Someone]" names a Verse, "[Refrão]" a Chorus.
 * Undefined for "[]" and names Genius doesn't use; such lines are still
 * never lyrics.
 */
export function sectionName(text: string): string | undefined {
  return sectionOf(text)?.part;
}
export function sectionOf(text: string): SongSection | undefined {
  const match = /^\[([^\]]*)\]$/.exec(text.trim());
  return match ? songSection(match[1]) : undefined;
}
const sectionFrom = (line: CreatorLine): SongSection | undefined =>
  line.part
    ? { part: line.part, ...(line.singer && { singer: line.singer }) }
    : undefined;
const emptySection = (section: SongSection): CreatorLine => ({
  units: [],
  background: false,
  opposite: false,
  ...section,
});
const withoutSection = ({
  part: _part,
  singer: _singer,
  voiceColors: _colors,
  ...line
}: CreatorLine): CreatorLine => line;
const isSectionLine = (text: string) => /^\[[^\]]*\]$/.test(text.trim());

/** Which half of Genius's help a draft took: sections and who sings
 *  them, or the lyrics' brackets, capitals and missing lines. */
export type GeniusKind = "sections" | "lyrics";

/** A line Genius sings that the draft leaves out. */
export interface MissingLine {
  /** The draft line it goes after; -1 is before the first. */
  after: number;
  text: string;
  background: boolean;
  voice?: string;
  /** The untimed line to put in. */
  line: CreatorLine;
}

export interface GeniusDiffer {
  line: number;
  text: string;
  genius: string;
  fixable: boolean;
  /** The line brought in line with Genius, when it can be. */
  fixed?: CreatorLine;
}

/** What Lyssna's Genius alignment found, as the API reports it but with
 *  lines in the creator's shape. */
export interface GeniusChanges {
  kind: GeniusKind;
  sections: { line: number; part: string; singer?: string }[];
  /** Lines that became background vocals. */
  backgrounds: { line: number; text: string }[];
  /** Lines each voice other than a section's first sings. */
  singers: { voice: string; lines: number[] }[];
  /** Lines with words another voice sings. */
  mixed: number[];
  /** Background lines Genius sings as lead. */
  leads: { line: number; text: string }[];
  /** Lead lines Genius has all in brackets. */
  echoes: { line: number; text: string }[];
  /** What Genius sings that the draft leaves out. */
  missing: MissingLine[];
  /** Lines that lost a comma left at their end. */
  commas: number[];
  /** Draft lines missing some of what Genius has there. */
  differs: GeniusDiffer[];
  /** Sections, backing vocals and singers the draft already had. */
  earlier: { line: number; label: string }[];
}

/** What `POST /v1/genius/align` answers, with lines in the creator's shape. */
export interface GeniusAlignment {
  song: { id: number; url: string; title: string; artist: string } | null;
  genius_text: string;
  unknown_sections: string[];
  mode: GeniusKind | "draft";
  changed: boolean;
  lines: CreatorLine[];
  sources: number[];
  draft_text: string;
  changes: GeniusChanges;
}

/** Renames keys on an object, leaving every other field as it is. */
function renamed<T extends object>(
  value: T,
  names: [from: string, to: string][],
): T {
  const out = { ...value } as Record<string, unknown>;
  for (const [from, to] of names) {
    if (!(from in out)) continue;
    out[to] = out[from];
    delete out[from];
  }
  return out as T;
}

/** Fields the API reads, in its snake_case; every other field goes as it is. */
const UNIT_NAMES: [string, string][] = [
  ["sungBy", "sung_by"],
  ["explicitSpace", "explicit_space"],
];
const LINE_NAMES: [string, string][] = [
  ["sungBy", "sung_by"],
  ["lineTiming", "line_timing"],
];
const back = (names: [string, string][]) =>
  names.map(([ours, theirs]): [string, string] => [theirs, ours]);

/** The creator's lines in the API's shape: `sungBy`, `explicitSpace` and
 *  `lineTiming` go in snake_case; every other field goes as it is. */
export const linesToApi = (lines: CreatorLine[]) =>
  lines.map((line) =>
    renamed(
      {
        ...line,
        units: line.units.map(({ explicitLowercase: _, ...unit }) => renamed(unit, UNIT_NAMES)),
      },
      LINE_NAMES,
    ),
  );

/** The API's lines back in the creator's shape. */
export const linesFromApi = (lines: CreatorLine[]): CreatorLine[] =>
  lines.map((line) =>
    renamed(
      {
        ...line,
        units: line.units.map((unit) => renamed(unit, back(UNIT_NAMES))),
      },
      back(LINE_NAMES),
    ),
  );

/** An align answer with its lines, and the lines in its changes, in the
 *  creator's shape. */
export function alignmentFromApi(answer: GeniusAlignment): GeniusAlignment {
  const one = (line: CreatorLine) => linesFromApi([line])[0];
  return {
    ...answer,
    lines: linesFromApi(answer.lines ?? []),
    changes: {
      ...answer.changes,
      missing: answer.changes.missing.map((each) => ({
        ...each,
        line: one(each.line),
      })),
      differs: answer.changes.differs.map((each) =>
        each.fixed ? { ...each, fixed: one(each.fixed) } : each,
      ),
    },
  };
}

/** The way a line reads: set by hand, or told from its script. */
export const creatorDirection = (line: CreatorLine): TextDirection =>
  line.direction ?? textDirection(textOf(line));

/** Puts in each line Genius sings that the draft leaves out, untimed,
 *  after the line the review names. */
export function addMissing(
  lines: CreatorLine[],
  missing: MissingLine[],
): CreatorLine[] {
  const at = (index: number) =>
    missing.filter((item) => item.after === index).map((item) => item.line);
  return [
    ...at(-1),
    ...lines.flatMap((line, index) => [line, ...at(index)]),
  ].filter((line) => line.units.length || line.part);
}

/** Genius's text without the italic and bold marks the API keeps. */
export const unmarkGenius = (text: string) =>
  text.replace(/[-]/g, "");

export const textOf = (line: CreatorLine) =>
  line.units
    .map((unit, index) => (index && !unit.joined ? " " : "") + unit.text)
    .join("");

/** "[...]" lines that name no Genius section, so add no tag. */
export function unknownSections(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) => isSectionLine(line) && line !== "[]" && !sectionName(line),
    );
}

/** Whether one pair of brackets holds the whole text: "(a) b (c)" is two. */
function enclosed(text: string) {
  if (!text.startsWith("(") || !text.endsWith(")")) return false;
  let depth = 0;
  for (let at = 0; at < text.length; at++) {
    if (text[at] === "(") depth++;
    else if (text[at] === ")" && --depth === 0 && at < text.length - 1)
      return false;
  }
  return true;
}

function textUnits(body: string, whole = false): CreatorUnit[] {
  const units: CreatorUnit[] = [];
  for (const word of body.split(/\s+/)) {
    const written = word.split("|").filter(Boolean);
    const pieces = whole
      ? written
      : written.flatMap(symbolPieces).flatMap(repeatedPieces);
    pieces.forEach((text, index) =>
      units.push({
        text,
        joined:
          units.length > 0 &&
          (index > 0 || (!whole && runsOn(units[units.length - 1].text))),
      }),
    );
  }
  return units;
}

export function parseText(
  text: string,
  {
    bareSections = false,
    previous,
  }: {
    bareSections?: boolean;
    /** The draft this text was written from, whose timings carry over. */
    previous?: CreatorLine[];
  } = {},
): CreatorLine[] {
  const editing = !!previous?.length;
  const lines: CreatorLine[] = [];
  const rows = text.split(/\r?\n/);
  // A name on the last line has nothing below it to head.
  const last = bareSections ? text.trimEnd().split(/\r?\n/).length - 1 : -1;
  let section: SongSection | undefined;
  for (const [index, raw] of rows.entries()) {
    const bare = index < last ? bareSongPart(raw) : undefined;
    if (bare || isSectionLine(raw)) {
      if (section) lines.push(emptySection(section));
      section = bare ? { part: bare } : sectionOf(raw);
      continue;
    }
    let body = raw.trim();
    let opposite = false;
    if (body.toLowerCase().startsWith(OPPOSITE_PREFIX)) {
      opposite = true;
      body = body.slice(OPPOSITE_PREFIX.length).trim();
    }
    let background = false;
    if (body.length > 2 && enclosed(body)) {
      background = true;
      body = body.slice(1, -1).trim();
    }
    // Each "|" stands where a timing already starts, so a timed piece that
    // would normally split further has to come back whole.
    const units = textUnits(body, editing);
    if (units.length) {
      lines.push({ units, background, opposite, ...section });
      section = undefined;
    }
  }
  if (section) lines.push(emptySection(section));
  return previous && editing ? editedLines(previous, lines) : lines;
}

/** "eigh-" runs straight on into the next word, with no space. */
export const runsOn = (text: string) => /[\p{L}\p{N}’']-$/u.test(text);

/**
 * Joins every word that follows one left open with a hyphen, fixing drafts
 * and files written before such words ran on. The same lines come back
 * when nothing needed joining.
 */
export function joinHyphenated(lines: CreatorLine[]): CreatorLine[] {
  let changed = false;
  const fixed = lines.map((line) => {
    if (
      lineTimingOnly(line) ||
      !line.units.some((unit, index) => openBefore(line.units, index))
    )
      return line;
    changed = true;
    return {
      ...line,
      units: line.units.map((unit, index) =>
        openBefore(line.units, index) ? { ...unit, joined: true } : unit,
      ),
    };
  });
  return changed ? fixed : lines;
}
const openBefore = (units: CreatorUnit[], index: number) =>
  index > 0 &&
  !units[index].joined &&
  !units[index].explicitSpace &&
  runsOn(units[index - 1].text);

export function toText(lines: CreatorLine[]): string {
  return lines
    .map((line) => {
      const body = line.units
        .map((unit, index) =>
          index === 0 ? unit.text : `${unit.joined ? "|" : " "}${unit.text}`,
        )
        .join("");
      const wrapped = line.background ? `(${body})` : body;
      const text = line.opposite ? `${OPPOSITE_PREFIX} ${wrapped}` : wrapped;
      const section = sectionFrom(line);
      return section ? `[${sectionLabel(section)}]\n${text}` : text;
    })
    .join("\n");
}

const shape = (line: CreatorLine) =>
  line.units.map((unit) => `${unit.joined ? "|" : " "}${unit.text}`).join("");

const spelling = (units: CreatorUnit[]) =>
  units.map((unit) => unit.text).join("");

/** `line` retyped from `before`: words left alone keep all they had, and a
 *  word respelled in place keeps its time. */
function editedLine(before: CreatorLine, line: CreatorLine): CreatorLine {
  const old = before.units;
  const now = line.units;
  const key = ({ text }: CreatorUnit) => {
    const plain = text.normalize("NFC").toLowerCase();
    return plain.replace(/\p{P}/gu, "") || plain;
  };
  const limit = Math.min(old.length, now.length);
  let head = 0;
  while (head < limit && key(old[head]) === key(now[head])) head++;
  let tail = 0;
  while (
    tail < limit - head &&
    key(old[old.length - 1 - tail]) === key(now[now.length - 1 - tail])
  )
    tail++;
  const was = old.slice(head, old.length - tail);
  const typed = now.slice(head, now.length - tail);
  const respaced = spelling(was) === spelling(typed);
  // Nothing of the line is left, so its times belong to other words.
  if (!head && !tail && !respaced)
    return { ...line, units: textUnits(shape(line).trim()) };
  const kept = (unit: CreatorUnit, { text, joined }: CreatorUnit) => {
    const { explicitSpace, ...rest } = unit;
    return {
      ...rest,
      text,
      joined,
      ...(explicitSpace && !joined && { explicitSpace }),
    };
  };
  const fresh = ({ text, joined }: CreatorUnit) =>
    textUnits(text).map((part, index) => (index ? part : { ...part, joined }));
  let middle: CreatorUnit[];
  if (respaced && was.length === 1)
    middle = divided({ ...was[0], joined: typed[0].joined }, typed);
  else if (respaced && typed.length === 1)
    middle = [
      {
        ...typed[0],
        start: was[0].start,
        end: was[was.length - 1].end,
        ...(was[0].sungBy && { sungBy: was[0].sungBy }),
      },
    ];
  else
    middle = typed.flatMap((unit, index) => {
      if (was.length !== typed.length) return fresh(unit);
      if (key(was[index]) === key(unit)) return [kept(was[index], unit)];
      return divided({ ...was[index], joined: unit.joined }, fresh(unit));
    });
  const units = [
    ...now.slice(0, head).map((unit, index) => kept(old[index], unit)),
    ...middle,
    ...now
      .slice(now.length - tail)
      .map((unit, index) => kept(old[old.length - tail + index], unit)),
  ];
  keepEditedOpening(old, units);
  const { romanization, ...rest } = withoutSection(before);
  const reworded = spelling(old) !== spelling(units);
  return {
    ...rest,
    ...(romanization && !reworded && { romanization }),
    ...line,
    units,
  };
}

/** Carries timings from the draft to its retyped text. */
function editedLines(
  previous: CreatorLine[],
  next: CreatorLine[],
): CreatorLine[] {
  const keys = previous.map(shape);
  const typed = next.map(shape);
  const matches: (number | undefined)[] = next.map(() => undefined);
  const used = new Set<number>();
  const match = (index: number, from: number) => {
    matches[index] = from;
    used.add(from);
  };
  // Lines unchanged from the top and bottom are settled first, so editing
  // one of several repeated lines leaves the others with their own times.
  const limit = Math.min(previous.length, next.length);
  let head = 0;
  while (head < limit && keys[head] === typed[head]) {
    match(head, head);
    head++;
  }
  for (let tail = 1; tail <= limit - head; tail++) {
    if (keys[keys.length - tail] !== typed[typed.length - tail]) break;
    match(next.length - tail, previous.length - tail);
  }
  if (previous.length === next.length)
    typed.forEach((text, index) => {
      if (keys[index] === text) match(index, index);
    });
  const pool = new Map<string, number[]>();
  keys.forEach((text, index) => {
    if (used.has(index)) return;
    const same = pool.get(text);
    if (same) same.push(index);
    else pool.set(text, [index]);
  });
  typed.forEach((text, index) => {
    const from = matches[index] ?? pool.get(text)?.shift();
    if (from !== undefined) match(index, from);
  });
  // A run of retyped lines between two settled ones pairs up in order.
  for (let from = 0; from < next.length; from++) {
    if (matches[from] !== undefined) continue;
    let to = from;
    while (to < next.length && matches[to] === undefined) to++;
    const first = from ? matches[from - 1]! + 1 : 0;
    const end = to < next.length ? matches[to]! : previous.length;
    if (end - first === to - from)
      for (let index = from; index < to; index++) {
        const source = first + index - from;
        if (!used.has(source)) match(index, source);
      }
    from = to;
  }
  return next.map((line, index) => {
    const from = matches[index];
    if (from === undefined)
      return { ...line, units: textUnits(shape(line).trim()) };
    const before = previous[from];
    return keys[from] === typed[index]
      ? { ...withoutSection(before), ...line, units: before.units }
      : editedLine(before, line);
  });
}

export function keepTimings(
  previous: CreatorLine[],
  next: CreatorLine[],
  /** The new text names its own singers, so ones it left out are dropped. */
  newSingers = false,
): CreatorLine[] {
  const pool = new Map<string, CreatorLine[]>();
  for (const line of previous) {
    const key = shape(line);
    pool.set(key, [...(pool.get(key) ?? []), line]);
  }
  let voices: string[] | undefined;
  const kept = (sungBy?: string) =>
    sungBy && voices && !validSectionVoice(voices, sungBy) ? undefined : sungBy;
  return next.map((line) => {
    if (newSingers && line.part)
      voices = line.singer ? voicesOf(line.singer) : undefined;
    const match = pool.get(shape(line))?.shift();
    return match
      ? {
          ...line,
          direction: match.direction,
          translation: match.translation,
          romanization: match.romanization,
          ...(match.lineTiming && { lineTiming: match.lineTiming }),
          ...(kept(match.sungBy) && { sungBy: match.sungBy }),
          // A unit holding a space or "|" reads back as several, so keep it whole.
          units:
            line.units.length !== match.units.length
              ? match.units.map((unit) =>
                  unit.sungBy === kept(unit.sungBy)
                    ? unit
                    : { ...unit, sungBy: undefined },
                )
              : line.units.map((unit, index) => {
                  const before = match.units[index];
                  return {
                    ...unit,
                    start: before.start,
                    end: before.end,
                    ...(before.roman && {
                      roman: before.roman,
                      ...(before.romanAuto && { romanAuto: true }),
                      ...(before.romanSpaced !== undefined && {
                        romanSpaced: before.romanSpaced,
                      }),
                      ...(before.romanStarts && {
                        romanStarts: before.romanStarts,
                      }),
                    }),
                    ...(kept(before.sungBy) && { sungBy: before.sungBy }),
                  };
                }),
        }
      : line;
  });
}

/** Unison and Apple Music lyrics never seed a draft, so the
 * creator is not a way to copy them out. */
export function canSeed(lyrics: Lyrics) {
  // Only Lyssna's API sends a source credit, so Apple Music with one came
  // through Lyssna; Apple Music from any other provider stays blocked.
  if (lyrics.source === "apple_music" && lyrics.source_credit) return true;
  return !["apple_music", "aml", "Unison"].includes(lyrics.source);
}

/** A TTML file's lines in the file's order rather than by time. */
export function inSourceOrder<T extends { ttml_index?: number }>(lines: T[]) {
  if (lines.every((line, index) => (line.ttml_index ?? index) === index))
    return lines;
  return [...lines].sort(
    (a, b) => (a.ttml_index ?? Infinity) - (b.ttml_index ?? Infinity),
  );
}

const TRAILING_PUNCTUATION =
  /^[\p{Pe}\p{Pf},.!?:;…、。，．？！；：؟،؛।॥]+$/u;
/** Punctuation the source timed on its own belongs to the word before it. */
function attachPunctuation(line: CreatorLine): CreatorLine {
  if (!line.units.some((unit, index) => index && TRAILING_PUNCTUATION.test(unit.text)))
    return line;
  const units: CreatorUnit[] = [];
  for (const unit of line.units) {
    const previous = units.at(-1);
    if (previous && TRAILING_PUNCTUATION.test(unit.text))
      units[units.length - 1] = {
        ...previous,
        text: previous.text + unit.text,
        ...(previous.roman && { roman: previous.roman + unit.text }),
      };
    else units.push(unit);
  }
  return { ...line, units };
}

export function fromLyrics(
  lyrics: Lyrics,
  /** Keep word-timed lines exactly as the file wrote them. */
  { preserveSpans = false, estimated = false } = {},
): CreatorLine[] {
  let voices: string[] = [];
  const source = inSourceOrder(lyrics.lines);
  const firstLine = source.findIndex((line) => line.text.trim());
  return source
    .flatMap((line, lineIndex): CreatorLine[] => {
      if (line.section) voices = voicesOf(line.section_singer ?? "");
      const voiceFor = (style?: string) => {
        if (style === "together") return togetherOf(voices);
        const index = voiceStyleIndex(style);
        return index !== undefined && voices.length > 1
          ? voices[index]
          : undefined;
      };
      const authored =
        lyrics.synced &&
        line.words.length > 0 &&
        (estimated ||
          (!lyrics.estimated_words &&
            line.words.every((word) => !word.estimated)));
      const lineTiming =
        !authored &&
        lyrics.synced &&
        !lyrics.estimated_lines &&
        line.end_ms > line.start_ms
          ? { start: line.start_ms, end: line.end_ms }
          : undefined;
      const units: CreatorUnit[] = authored ? [] : untimedUnits(line.text);
      if (authored) {
        let gap = true;
        for (const word of line.words) {
          const text = word.text.trim();
          if (!text) {
            gap ||= /\s/u.test(word.text);
            continue;
          }
          const sungBy = voiceFor(word.sung_by);
          units.push({
            text,
            joined: !gap && !/^\s/u.test(word.text),
            start: word.start_ms,
            end: word.end_ms,
            ...(sungBy && { sungBy }),
          });
          gap = /\s$/u.test(word.text);
        }
      }
      const pieces = authored ? piecesByUnit(units, line.romanization_words) : undefined;
      const readings = line.romanization.trim().split(/\s+/);
      const perWord =
        !!pieces ||
        (authored && units.length > 1 && readings.length === units.length);
      const lead: CreatorLine = {
        units: pieces
          ? units.map((unit, index) => withPieces(unit, pieces[index]))
          : perWord
            ? units.map((unit, index) => ({ ...unit, roman: readings[index] }))
            : units,
        background: line.background,
        opposite: line.opposite,
        ...(line.direction &&
          line.direction !== textDirection(line.text) && {
            direction: line.direction,
          }),
        ...(lineTiming && { lineTiming }),
        ...(line.translation && { translation: line.translation }),
        ...(line.romanization &&
          !perWord && { romanization: line.romanization }),
        ...(line.section && { part: line.section }),
        ...(line.section && line.section_singer && { singer: line.section_singer }),
        ...(line.section &&
          line.voice_colors && { voiceColors: line.voice_colors }),
        ...(voiceFor(line.sung_by) && { sungBy: voiceFor(line.sung_by) }),
      };
      return preserveSpans && authored
        ? [lead]
        : splitBrackets(lead, lineIndex === firstLine).map(attachPunctuation);
    })
    .filter((line) => line.units.length > 0);
}

/**
 * Words in brackets are backing vocals: each bracketed run moves to a
 * background line of its own after the line, keeping its timings and
 * readings, and a line all in brackets becomes a background line. The
 * song's first line stays as it is even then: an intro of ad-libs such as
 * "(Giga, TeddyLoid)" is the lead.
 */
export function splitBrackets(
  line: CreatorLine,
  firstOfSong = false,
): CreatorLine[] {
  if (line.background || !line.units.length) return [line];
  const main: CreatorUnit[] = [];
  const echoes: CreatorUnit[][] = [];
  let open: CreatorUnit[] | undefined;
  for (const [index, unit] of line.units.entries()) {
    if (!open && (index === 0 || !unit.joined) && unit.text.startsWith("("))
      open = [];
    if (!open) {
      main.push(unit);
      continue;
    }
    open.push(unit);
    if (unit.text.endsWith(")")) {
      echoes.push(open);
      open = undefined;
    }
  }
  if (open || !echoes.length) return [line];
  if (!main.length && firstOfSong) return [line];
  const strip = (units: CreatorUnit[]): CreatorUnit[] =>
    units
      .map((unit, index) => {
        let text = unit.text;
        // A backing line starts like any other line, with a capital.
        if (index === 0)
          text = text
            .slice(1)
            .replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
        if (index === units.length - 1) text = text.replace(/\)$/, "");
        return { ...unit, text, joined: index > 0 && unit.joined };
      })
      .filter((unit) => unit.text);
  const backgrounds = echoes.map(
    (units): CreatorLine => ({
      units: strip(units),
      ...(lineTimingOnly(line) && { lineTiming: line.lineTiming }),
      background: true,
      opposite: line.opposite,
      ...(line.direction && { direction: line.direction }),
    }),
  );
  if (!main.length) {
    // The line itself turns background, keeping its section and notes.
    const [first, ...rest] = backgrounds;
    return [{ ...line, ...first }, ...rest].filter((each) => each.units.length);
  }
  // The lead line now starts where a bracket ended: "(Watch it) you're".
  const lead =
    main[0] === line.units[0] ? main : [capitalFirst(main[0]), ...main.slice(1)];
  return [{ ...line, units: lead }, ...backgrounds].filter(
    (each) => each.units.length,
  );
}

const capitalFirst = (unit: CreatorUnit): CreatorUnit => ({
  ...unit,
  text: unit.text.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase()),
});

/** A line's words, with the brackets of a line all in brackets kept on them. */
function untimedUnits(text: string): CreatorUnit[] {
  const [parsed] = parseText(text.replace(/\|/g, ""));
  if (!parsed) return [];
  if (!parsed.background) return parsed.units;
  const units = [...parsed.units];
  const last = units.length - 1;
  units[0] = { ...units[0], text: `(${units[0].text}` };
  units[last] = { ...units[last], text: `${units[last].text})` };
  return units;
}

/** Brackets to background lines over a whole draft; the same lines when none moved. */
export function bracketsToBackground(lines: CreatorLine[]): CreatorLine[] {
  const first = lines.findIndex((line) => line.units.length);
  let changed = false;
  const next = lines.flatMap((line, index) => {
    const split = splitBrackets(line, index === first);
    if (split.length !== 1 || split[0] !== line) changed = true;
    return split;
  });
  return changed ? next : lines;
}

/** Each timed reading piece in the word it starts in; undefined when one fits none. */
function piecesByUnit(units: CreatorUnit[], pieces: Word[] = []) {
  if (!pieces.length) return;
  const owned = units.map((): Word[] => []);
  for (const piece of pieces) {
    const at = units.findIndex(
      (unit) =>
        unit.start !== undefined &&
        piece.start_ms + 1 >= unit.start &&
        piece.start_ms < Math.max(unit.end ?? unit.start, unit.start + 1),
    );
    if (at < 0) return;
    owned[at].push(piece);
  }
  return owned;
}

function withPieces(unit: CreatorUnit, pieces: Word[]): CreatorUnit {
  const texts = pieces.map((piece) => piece.text.trim()).filter(Boolean);
  // A Latin word the transliteration left out comes back as itself.
  if (!texts.length || (texts.length === 1 && texts[0] === unit.text)) return unit;
  return {
    ...unit,
    roman: texts.join("|"),
    romanSpaced: /^\s/.test(pieces[0].text),
    ...(pieces.length > 1 && {
      romanStarts: pieces.slice(1).map((piece) => piece.start_ms),
    }),
  };
}

/**
 * Where a romanized reading splits into syllables, as letter offsets:
 * "inochi" to i|no|chi, "konrinzai" to kon|rin|zai, "chotto" to chot|to.
 */
export function romajiSyllables(reading: string): number[] {
  const chars = Array.from(reading.toLowerCase());
  const vowel = (char?: string) => !!char && "aeiouāēīōū".includes(char);
  const letter = (char?: string) => !!char && /\p{L}/u.test(char);
  const cuts: number[] = [];
  for (let at = 1; at < chars.length; at++) {
    const [before, here, after] = [chars[at - 1], chars[at], chars[at + 1]];
    if (!letter(here) || !letter(before) || vowel(here)) continue;
    // A closing n stays with its syllable: kon|rin.
    const closingN = here === "n" && !vowel(after) && after !== "y";
    // A doubled consonant splits between its two letters: chot|to.
    const doubled = here === after;
    if (
      (vowel(before) && !closingN && !doubled) ||
      (here === before && here !== "n")
    )
      cuts.push(at);
    else if (before === "n" && !vowel(here) && here !== "y") cuts.push(at);
  }
  return cuts;
}

/** The pieces a reading is sung in. */
export const romanParts = (unit: CreatorUnit) =>
  (unit.roman ?? "")
    .split("|")
    .map((part) => part.trim())
    .filter(Boolean);

/**
 * A timed word's reading piece by piece, each with its own timing. Pieces
 * not yet tapped share the time around them evenly.
 */
export function romanPieces(unit: CreatorUnit) {
  if (unit.start === undefined || unit.end === undefined) return [];
  const parts = romanParts(unit);
  const texts = parts.length ? parts : [unit.text];
  const end = Math.max(unit.start, unit.end);
  const starts: number[] = [unit.start];
  for (let index = 1; index < texts.length; index++) {
    const given = unit.romanStarts?.[index - 1];
    starts.push(
      typeof given === "number" && given > starts[index - 1] && given < end
        ? given
        : NaN,
    );
  }
  for (let index = 1; index < starts.length; index++) {
    if (!Number.isNaN(starts[index])) continue;
    let known = index;
    while (known < starts.length && Number.isNaN(starts[known])) known++;
    const to = known < starts.length ? starts[known] : end;
    const step = (to - starts[index - 1]) / (known - index + 1);
    for (let at = index; at < known; at++)
      starts[at] = starts[index - 1] + step * (at - index + 1);
  }
  return texts.map((text, index) => ({
    text,
    start: starts[index],
    end: index + 1 < starts.length ? starts[index + 1] : end,
  }));
}

export const timed = (unit: CreatorUnit) =>
  unit.start !== undefined && unit.end !== undefined;

/** The line's own time, while some of its words still have none. */
export function lineTimingOnly(line: CreatorLine) {
  const timing = line.lineTiming;
  if (
    timing?.end !== undefined &&
    line.units.length &&
    !line.units.every(timed)
  )
    return { start: timing.start, end: timing.end };
}

export const hasWordTiming = (line: CreatorLine) =>
  line.units.some((unit) => unit.start !== undefined || unit.end !== undefined);

/** Whether a draft times its lines and none of its words. */
export const detectLineSync = (lines: CreatorLine[]) =>
  lines.some((line) => line.units.length && line.lineTiming) &&
  !lines.some(hasWordTiming);

export function adjacentLine(
  lines: CreatorLine[],
  at: Cursor,
  step: 1 | -1,
): Cursor | null {
  for (let line = at.line + step; lines[line]; line += step)
    if (lines[line].units.length) return { line, unit: 0 };
  return null;
}

/** Whether a tap leaves a backing vocal for a lead line timed earlier. */
const reachesTimedLead = (lines: CreatorLine[], at: Cursor, next: Cursor) =>
  !!lines[at.line].background &&
  !lines[next.line].background &&
  !!lineSpan(lines[next.line]);

const setLineTiming = (
  lines: CreatorLine[],
  index: number,
  lineTiming: CreatorLine["lineTiming"],
) =>
  lines.map((line, at) => (at === index ? { ...line, lineTiming } : line));

const startedLine = (line: CreatorLine, start: number) => {
  const end = line.lineTiming?.end;
  return { start, ...(end !== undefined && end > start && { end }) };
};

/** A tap that times whole lines. Lines with word times stay as they are. */
export function markLine(
  lines: CreatorLine[],
  at: Cursor,
  action: "start" | "next" | "end",
  time: number,
): { lines: CreatorLine[]; cursor: Cursor } {
  const line = lines[at.line];
  if (!line?.units.length || hasWordTiming(line)) return { lines, cursor: at };
  const start = line.lineTiming?.start;
  if (action === "start" || (action === "next" && start === undefined))
    return {
      lines: setLineTiming(lines, at.line, startedLine(line, time)),
      cursor: at,
    };
  if (start === undefined || time <= start) return { lines, cursor: at };
  const next = adjacentLine(lines, at, 1);
  const ended = setLineTiming(lines, at.line, { start, end: time });
  return {
    lines:
      action === "next" &&
      next &&
      !hasWordTiming(lines[next.line]) &&
      !reachesTimedLead(lines, at, next)
        ? setLineTiming(ended, next.line, startedLine(lines[next.line], time))
        : ended,
    cursor: next ?? at,
  };
}

export function progress(lines: CreatorLine[]) {
  let done = 0,
    total = 0,
    lineTimed = 0,
    linesDone = 0,
    linesTotal = 0;
  for (const line of lines) {
    if (!line.units.length) continue;
    linesTotal++;
    if (lineTimingOnly(line)) {
      lineTimed++;
      linesDone++;
      continue;
    }
    if (line.units.every(timed)) linesDone++;
    for (const unit of line.units) {
      total++;
      if (timed(unit)) done++;
    }
  }
  return {
    done: done + lineTimed,
    total: total + lineTimed,
    lineTimed,
    linesDone,
    linesTotal,
  };
}

export function nextCursor(
  lines: CreatorLine[],
  at: Cursor,
): Cursor | null {
  const unit = lines[at.line]?.units[at.unit];
  const part = at.part ?? 0;
  if (unit && part + 1 < romanParts(unit).length)
    return { line: at.line, unit: at.unit, part: part + 1 };
  if (at.unit + 1 < (lines[at.line]?.units.length ?? 0))
    return { line: at.line, unit: at.unit + 1 };
  return adjacentLine(lines, at, 1);
}

export function previousCursor(
  lines: CreatorLine[],
  at: Cursor,
): Cursor | null {
  if (at.part) return { ...at, part: at.part - 1 };
  if (at.unit > 0) return { line: at.line, unit: at.unit - 1 };
  for (let line = at.line - 1; line >= 0; line--)
    if (lines[line].units.length)
      return { line, unit: lines[line].units.length - 1 };
  return null;
}

export function clampCursor(lines: CreatorLine[], at: Cursor): Cursor {
  if (!lines.length) return { line: 0, unit: 0 };
  const line = Math.min(Math.max(0, at.line), lines.length - 1);
  const unit = Math.min(
    Math.max(0, at.unit),
    Math.max(0, lines[line].units.length - 1),
  );
  return { line, unit };
}

function patch(
  lines: CreatorLine[],
  at: Cursor,
  change: Partial<CreatorUnit>,
): CreatorLine[] {
  return lines.map((line, index) =>
    index === at.line
      ? {
          ...line,
          units: line.units.map((unit, position) =>
            position === at.unit ? { ...unit, ...change } : unit,
          ),
        }
      : line,
  );
}

/** Sets when piece `part` of a split reading starts. */
function startPiece(unit: CreatorUnit, part: number, time: number) {
  const starts = Array.from(
    { length: romanParts(unit).length - 1 },
    (_, index) => unit.romanStarts?.[index] ?? null,
  );
  starts[part - 1] = time;
  return { romanStarts: starts };
}

/**
 * After a pause, a late tap still starts the word on time: it begins up to
 * 50 ms early, but never before the same voice's previous word ends, and
 * not at all while that voice is still singing.
 */
function predictiveStart(lines: CreatorLine[], at: Cursor, time: number) {
  const line = lines[at.line];
  const unit = line.units[at.unit];
  const firstVoice = (entry?: CreatorLine) =>
    entry?.singer ? voicesOf(entry.singer)[0] : undefined;
  const voice =
    unit.sungBy ??
    line.sungBy ??
    firstVoice(lines[sectionStart(lines, at.line)]) ??
    String(line.opposite);
  let start = Math.max(0, time - 50);
  let latestStart = -Infinity;
  let open = false;
  let sectionVoice: string | undefined;
  for (const [lineIndex, each] of lines.entries()) {
    if (each.part) sectionVoice = firstVoice(each);
    if (each.background !== line.background) continue;
    const lineVoice = each.sungBy ?? sectionVoice ?? String(each.opposite);
    const check = (begin?: number, end?: number) => {
      if (begin === undefined || begin > time) return;
      if (begin >= latestStart) {
        open = end === undefined || (begin === latestStart && open);
        latestStart = begin;
      }
      if (end !== undefined) start = Math.max(start, Math.min(time, end));
    };
    const lineOnly = lineIndex !== at.line ? lineTimingOnly(each) : undefined;
    if (lineOnly) {
      if (lineVoice === voice) check(lineOnly.start, lineOnly.end);
      continue;
    }
    for (const [index, other] of each.units.entries()) {
      if (lineIndex === at.line && index === at.unit) continue;
      if ((other.sungBy ?? lineVoice) !== voice) continue;
      check(other.start, other.end);
    }
  }
  return open ? time : start;
}

export function markStart(
  lines: CreatorLine[],
  at: Cursor,
  time: number,
  predictAfterPause = false,
) {
  const unit = lines[at.line]?.units[at.unit];
  if (!unit) return lines;
  if (at.part) return patch(lines, at, startPiece(unit, at.part, time));
  const start = predictAfterPause ? predictiveStart(lines, at, time) : time;
  return patch(lines, at, {
    start,
    end:
      unit.end !== undefined && unit.end > Math.max(start, time)
        ? unit.end
        : undefined,
  });
}

export function markEnd(
  lines: CreatorLine[],
  at: Cursor,
  time: number,
): { lines: CreatorLine[]; cursor: Cursor } {
  const unit = lines[at.line]?.units[at.unit];
  if (!unit) return { lines, cursor: at };
  const part = at.part ?? 0;
  // Ending a piece before the last starts the next one; the word goes on.
  if (part + 1 < romanParts(unit).length)
    return {
      lines: patch(lines, at, {
        ...(part === 0 && unit.start === undefined && { start: time }),
        ...startPiece(unit, part + 1, time),
      }),
      cursor: nextCursor(lines, at) ?? at,
    };
  const start = Math.min(unit.start ?? time, time);
  return {
    lines: patch(lines, at, { start, end: time }),
    cursor: nextCursor(lines, at) ?? at,
  };
}

/**
 * Where a tap at `time` lands. A tap earlier than anything already timed
 * on the cursor's line belongs to an earlier line still being timed: the
 * word that line is singing, or the first one after its timed words.
 */
export function timingCursor(
  lines: CreatorLine[],
  at: Cursor,
  time: number,
): Cursor {
  const known = (lines[at.line]?.units ?? []).flatMap((unit) =>
    [unit.start, unit.end].filter((value) => value !== undefined),
  );
  if (!known.length || time >= Math.min(...known)) return at;
  for (let line = at.line - 1; line >= 0; line--) {
    if (lines[line].background !== lines[at.line].background) continue;
    const units = lines[line].units;
    let last = -1;
    units.forEach((unit, index) => {
      if (unit.start !== undefined && unit.start <= time) last = index;
    });
    if (last < 0) continue;
    // A word timed to end later than this tap is being retimed.
    const end = units[last].end;
    if (end === undefined || end > time) return { line, unit: last };
    const next = units.findIndex(
      (unit, index) => index > last && unit.start === undefined,
    );
    return next < 0 ? at : { line, unit: next };
  }
  return at;
}

export function markNext(
  lines: CreatorLine[],
  at: Cursor,
  time: number,
): { lines: CreatorLine[]; cursor: Cursor } {
  const ended = markEnd(lines, at, time);
  const next = nextCursor(lines, at);
  if (!next || reachesTimedLead(lines, at, next)) return ended;
  return { lines: markStart(ended.lines, next, time), cursor: next };
}

export function clearTiming(lines: CreatorLine[], at: Cursor) {
  return patch(lines, at, {
    start: undefined,
    end: undefined,
    romanStarts: undefined,
  });
}

export function clearAll(lines: CreatorLine[]): CreatorLine[] {
  return lines.map((line) => ({
    ...line,
    lineTiming: undefined,
    units: line.units.map(({ text, joined }) => ({ text, joined })),
  }));
}

export function toggleLine(
  lines: CreatorLine[],
  index: number,
  key: "background" | "opposite",
): CreatorLine[] {
  return lines.map((line, position) =>
    position === index ? { ...line, [key]: !line[key] } : line,
  );
}

export function setLineFlag(
  lines: CreatorLine[],
  picked: ReadonlySet<number>,
  key: "background" | "opposite",
  on: boolean,
): CreatorLine[] {
  return lines.map((line, index) =>
    picked.has(index) ? { ...line, [key]: on } : line,
  );
}

export function shiftLines(
  lines: CreatorLine[],
  picked: ReadonlySet<number>,
  ms: number,
  clampAtZero = true,
): CreatorLine[] {
  const move = (time: number) =>
    clampAtZero ? Math.max(0, time + ms) : time + ms;
  return lines.map((line, index) =>
    picked.has(index)
      ? {
          ...line,
          ...(line.lineTiming && {
            lineTiming: {
              start: move(line.lineTiming.start),
              ...(line.lineTiming.end !== undefined && {
                end: move(line.lineTiming.end),
              }),
            },
          }),
          units: line.units.map((unit) => ({
            ...unit,
            start: unit.start === undefined ? undefined : move(unit.start),
            end: unit.end === undefined ? undefined : move(unit.end),
            ...(unit.romanStarts && {
              romanStarts: unit.romanStarts.map((start) =>
                start === null ? null : move(start),
              ),
            }),
          })),
        }
      : line,
  );
}

export function clearLines(
  lines: CreatorLine[],
  picked: ReadonlySet<number>,
): CreatorLine[] {
  return lines.map((line, index) =>
    picked.has(index)
      ? {
          ...line,
          lineTiming: undefined,
          units: line.units.map((unit) => ({
            ...unit,
            start: undefined,
            end: undefined,
          })),
        }
      : line,
  );
}

/** Removes lines. A section that loses its first line keeps its heading on
 *  the next one, or on an empty line when none are left; one picked whole
 *  goes with its heading. */
export function removeLines(
  lines: CreatorLine[],
  picked: ReadonlySet<number>,
): CreatorLine[] {
  const whole = wholeSections(lines, picked);
  const remaining: CreatorLine[] = [];
  let heading: CreatorLine | undefined;
  for (const [index, line] of lines.entries()) {
    if (line.part && heading) {
      remaining.push(emptyHeading(heading));
      heading = undefined;
    }
    if (picked.has(index)) {
      // An empty line is only its heading, so deleting it deletes that.
      if (line.part && line.units.length && !whole.has(index)) heading = line;
      continue;
    }
    remaining.push(heading ? withHeading(line, heading) : line);
    heading = undefined;
  }
  if (heading) remaining.push(emptyHeading(heading));
  return remaining;
}

/** `line` under the heading `from` has, or under none. */
function withHeading(line: CreatorLine, from?: CreatorLine): CreatorLine {
  const rest = withoutSection(line);
  return from?.part
    ? {
        ...rest,
        part: from.part,
        ...(from.singer && { singer: from.singer }),
        ...(from.voiceColors && { voiceColors: from.voiceColors }),
      }
    : rest;
}
const emptyHeading = (from: CreatorLine) =>
  withHeading({ units: [], background: false, opposite: false }, from);

export function editUnit(
  lines: CreatorLine[],
  at: Cursor,
  text: string,
): CreatorLine[] {
  const line = lines[at.line];
  const unit = line?.units[at.unit];
  if (!unit) return lines;
  const parts =
    unit.text && text.trimEnd() === unit.text
      ? [unit]
      : (parseText(text.replace(/[()]/g, ""))[0]?.units ?? []);
  const sameText = parts.length === 1 && parts[0].text === unit.text;
  // A space typed after the word splits it from the syllable that follows.
  const spaceAfter = parts.length > 0 && /\s$/u.test(text);
  const following = line.units.at(at.unit + 1);
  const separateNext =
    spaceAfter &&
    !!following &&
    (following.joined ||
      (!following.explicitSpace && runsOn(parts.at(-1)?.text ?? "")));
  const trailingSpace = spaceAfter && !following && !line.spaceAfter;
  if (sameText && !separateNext && !trailingSpace) return lines;
  const letters = (word: string) => word.replace(/\p{P}/gu, "").toLowerCase();
  const punctuationOnly =
    parts.length === 1 && letters(parts[0].text) === letters(unit.text);
  const replaced = sameText
    ? [unit]
    : punctuationOnly
    ? [{ ...unit, text: parts[0].text }]
    : divided(unit, parts);
  const after = line.units.slice(at.unit + 1);
  if (separateNext)
    after[0] = { ...after[0], joined: false, explicitSpace: true };
  // Deleting a word's first syllable makes the next syllable start the word.
  // A hyphen turned into a comma no longer runs on into the next one.
  else if (
    after[0]?.joined &&
    ((!replaced.length && !unit.joined) ||
      (unit.text.endsWith("-") && replaced.at(-1)?.text.endsWith(",")))
  )
    after[0] = { ...after[0], joined: false };
  const units = [...line.units.slice(0, at.unit), ...replaced, ...after];
  if (units[0]?.joined) units[0] = { ...units[0], joined: false };
  if (at.unit === 0 && !replaced.length) keepCapital(line.units, units);
  else keepEditedOpening(line.units, units);
  return units.length
    ? lines.map((each, index) =>
        index === at.line
          ? { ...each, units, ...(trailingSpace && { spaceAfter: true }) }
          : each,
      )
    : removeLine(lines, at.line);
}

const SHORTEST_MS = 10;

/** Moves a line timed as a whole, or one of its edges. */
export function moveLineTiming(
  lines: CreatorLine[],
  index: number,
  edge: "start" | "end" | "word",
  time: number,
  duration: number,
): CreatorLine[] {
  const line = lines[index];
  const span = line && lineTimingOnly(line);
  if (!span || line.units.some(timed)) return lines;
  const length = span.end - span.start;
  const limit = duration > 0 ? duration : Infinity;
  const low = edge === "end" ? span.start + SHORTEST_MS : 0;
  const high =
    edge === "start"
      ? span.end - SHORTEST_MS
      : edge === "word"
        ? limit - length
        : limit;
  if (high < low) return lines;
  const moved = Math.max(low, Math.min(high, Math.round(time)));
  const start = edge === "end" ? span.start : moved;
  const end =
    edge === "word" ? start + length : edge === "end" ? moved : span.end;
  return start === span.start && end === span.end
    ? lines
    : setLineTiming(lines, index, { start, end });
}

/** Moves one edge of a timed syllable, dragging a neighbour that shares it. */
export function moveEdge(
  lines: CreatorLine[],
  at: Cursor,
  edge: "start" | "end",
  time: number,
  detach = false,
): CreatorLine[] {
  const units = lines[at.line]?.units;
  const unit = units?.[at.unit];
  if (!unit || unit.start === undefined || unit.end === undefined) return lines;
  const before = units[at.unit - 1];
  const after = units[at.unit + 1];
  // Detached, a touching neighbour stays where it is and the edge can only
  // pull away from it, leaving a gap.
  const shared =
    !detach &&
    (edge === "start"
      ? before?.end !== undefined && before.end === unit.start
      : after?.start !== undefined && after.start === unit.end);
  const [low, high] =
    edge === "start"
      ? [
          shared
            ? (before.start ?? 0) + SHORTEST_MS
            : (before?.end ?? before?.start ?? 0),
          unit.end - SHORTEST_MS,
        ]
      : [
          unit.start + SHORTEST_MS,
          shared
            ? (after.end ?? Infinity) - SHORTEST_MS
            : (after?.start ?? Infinity),
        ];
  const moved = Math.round(Math.min(high, Math.max(low, Math.max(0, time))));
  if (moved === unit[edge]) return lines;
  const next = units.map((each, index) => {
    if (index === at.unit) return { ...each, [edge]: moved };
    if (shared && index === at.unit + (edge === "start" ? -1 : 1))
      return { ...each, [edge === "start" ? "end" : "start"]: moved };
    return each;
  });
  return lines.map((line, index) =>
    index === at.line ? { ...line, units: next } : line,
  );
}

/**
 * Slides a timed syllable to start at `time`, keeping its length. A
 * neighbour sharing an edge stretches or shrinks with it; any other
 * neighbour stops it.
 */
export function panUnit(
  lines: CreatorLine[],
  at: Cursor,
  time: number,
  detach = false,
): CreatorLine[] {
  const units = lines[at.line]?.units;
  const unit = units?.[at.unit];
  if (!unit || unit.start === undefined || unit.end === undefined) return lines;
  const length = unit.end - unit.start;
  const before = units[at.unit - 1];
  const after = units[at.unit + 1];
  const sharedBefore =
    !detach && before?.end !== undefined && before.end === unit.start;
  const sharedAfter =
    !detach && after?.start !== undefined && after.start === unit.end;
  const low = sharedBefore
    ? (before.start ?? 0) + SHORTEST_MS
    : (before?.end ?? before?.start ?? 0);
  const high =
    (sharedAfter
      ? (after.end ?? Infinity) - SHORTEST_MS
      : (after?.start ?? Infinity)) - length;
  const start = Math.round(Math.min(high, Math.max(low, Math.max(0, time))));
  if (start === unit.start || high < low) return lines;
  const next = units.map((each, index) => {
    if (index === at.unit) return { ...each, start, end: start + length };
    if (sharedBefore && index === at.unit - 1) return { ...each, end: start };
    if (sharedAfter && index === at.unit + 1)
      return { ...each, start: start + length };
    return each;
  });
  return lines.map((line, index) =>
    index === at.line ? { ...line, units: next } : line,
  );
}

export function replaceMatching(
  lines: CreatorLine[],
  text: string,
  value: string,
  matchCase: boolean,
): CreatorLine[] {
  const same = (other: string) =>
    matchCase ? other === text : other.toLowerCase() === text.toLowerCase();
  let next = lines;
  for (let line = lines.length - 1; line >= 0; line--)
    for (let unit = lines[line].units.length - 1; unit >= 0; unit--)
      if (same(lines[line].units[unit].text))
        next = editUnit(next, { line, unit }, value);
  return next;
}

export function appendWords(
  lines: CreatorLine[],
  lineIndex: number,
  text: string,
): CreatorLine[] {
  const line = lines[lineIndex];
  const clean = text.replace(/[()]/g, "");
  const added = parseText(clean)[0]?.units ?? [];
  const spaceAfter = /\s$/.test(clean);
  if (!line || (!added.length && (!spaceAfter || line.spaceAfter)))
    return lines;
  // A leading | continues the last word as a syllable, as does anything
  // after a word left open with a hyphen.
  const last = line.units[line.units.length - 1];
  // A new line, such as a backing vocal, starts like the lines before it.
  const above = lines
    .slice(0, lineIndex)
    .reverse()
    .find((each) => each.units.length)?.units[0];
  if (added.length && !line.units.length && capitalised(above))
    added[0] = cased(added[0], true);
  if (added.length)
    added[0] = {
      ...added[0],
      joined:
        !!last && !line.spaceAfter && (/^\|/.test(clean) || runsOn(last.text)),
      ...(last &&
        line.spaceAfter &&
        runsOn(last.text) && { explicitSpace: true }),
    };
  const { spaceAfter: _, ...rest } = line;
  const next: CreatorLine = { ...rest, units: [...line.units, ...added] };
  if (spaceAfter || (!added.length && line.spaceAfter)) next.spaceAfter = true;
  return lines.map((each, index) => (index === lineIndex ? next : each));
}

export const dropTrailingSpace = (lines: CreatorLine[], lineIndex: number) =>
  lines.map((line, index): CreatorLine => {
    if (index !== lineIndex) return line;
    const { spaceAfter: _, ...rest } = line;
    return rest;
  });

/** Shares a word's time evenly between `parts`. Plain strings are syllables
 *  of one word; units say for themselves whether they join the one before. */
function divided(
  unit: CreatorUnit,
  parts: (string | CreatorUnit)[],
): CreatorUnit[] {
  const { start, end } = unit;
  const total = parts.length;
  let before = 0;
  return parts.map((part, index) => {
    const { text, joined } =
      typeof part === "string" ? { text: part, joined: true } : part;
    const piece: CreatorUnit = {
      text,
      joined: index ? joined : unit.joined,
      ...(!index && unit.explicitSpace && { explicitSpace: true }),
      ...(!index && unit.explicitLowercase && { explicitLowercase: true }),
      ...(unit.sungBy && { sungBy: unit.sungBy }),
    };
    if (start !== undefined && end !== undefined) {
      piece.start = Math.round(start + ((end - start) * before) / total);
      before += 1;
      piece.end = Math.round(start + ((end - start) * before) / total);
    } else {
      if (index === 0 && start !== undefined) piece.start = start;
      if (index === parts.length - 1 && end !== undefined) piece.end = end;
    }
    return piece;
  });
}

export function splitUnit(
  lines: CreatorLine[],
  at: Cursor,
  parts: string[],
): CreatorLine[] {
  const unit = lines[at.line]?.units[at.unit];
  const kept = parts.filter(Boolean);
  if (!unit || kept.length < 2) return lines;
  return lines.map((line, index) =>
    index === at.line
      ? {
          ...line,
          units: [
            ...line.units.slice(0, at.unit),
            ...divided(unit, kept),
            ...line.units.slice(at.unit + 1),
          ],
        }
      : line,
  );
}

export function splitMatching(
  lines: CreatorLine[],
  text: string,
  cut: (unit: CreatorUnit) => string[],
  ignoreCase: boolean,
): CreatorLine[] {
  const same = (other: string) =>
    ignoreCase ? other.toLowerCase() === text.toLowerCase() : other === text;
  return lines.map((line) => ({
    ...line,
    units: line.units.flatMap((unit) => {
      if (!same(unit.text)) return [unit];
      const parts = cut(unit).filter(Boolean);
      return parts.length > 1 ? divided(unit, parts) : [unit];
    }),
  }));
}

/** Words the source timed as one, each with an even share of the time. */
function separateWords(unit: CreatorUnit, learned: LearnedSplits) {
  const words = unit.text.trim().split(/\s+/u);
  if (
    words.length < 2 ||
    unit.roman ||
    Array.isArray(learned[learnedKey(unit.text)]) ||
    words.some((word) => !/[\p{L}\p{N}]/u.test(word)) ||
    (unit.start !== undefined &&
      unit.end !== undefined &&
      unit.end - unit.start < words.length)
  )
    return [unit];
  return divided(
    unit,
    words.map((text) => ({ text, joined: false })),
  );
}

/**
 * Splits every word into syllables. A word already partly split keeps its
 * beats and only gains cuts inside them; one with a remembered split or a
 * reading stays as it is. Returns `lines` itself when nothing changed.
 */
export function splitAllWords(
  lines: CreatorLine[],
  learned: LearnedSplits,
): CreatorLine[] {
  let changed = false;
  const next = lines.map((line) => {
    const separate = line.units.flatMap((unit) => separateWords(unit, learned));
    let lineChanged = separate.length !== line.units.length;
    const units: CreatorUnit[] = [];
    for (let first = 0, end; first < separate.length; first = end) {
      end = wordBounds(separate, first).end;
      const word = separate.slice(first, end);
      const text = word.map((unit) => unit.text).join("");
      const partial = word.length > 1;
      const saved = partial && Array.isArray(learned[learnedKey(text)]);
      const beats =
        partial &&
        word.every(
          (unit) => unit.text && !unit.roman && unit.sungBy === word[0].sungBy,
        )
          ? refineBeats(
              word.map((unit) => unit.text),
              suggestSplit(text, learned),
              word,
            )
          : undefined;
      word.forEach((unit, index) => {
        const parts =
          beats?.[index] ??
          (partial && (unit.roman || saved)
            ? [unit.text]
            : cutAt(unit.text, suggestSplit(unit.text, learned, unit)).filter(
                Boolean,
              ));
        if (parts.length > 1) units.push(...divided(unit, parts));
        else if (parts.length && parts[0] !== unit.text)
          units.push({ ...unit, text: parts[0] });
        else {
          units.push(unit);
          return;
        }
        lineChanged = true;
      });
    }
    if (!lineChanged) return line;
    changed = true;
    return { ...line, units };
  });
  return changed ? next : lines;
}

/**
 * Corrects a draft's existing splits from saved splits and the syllable
 * dictionary, rejoining single sounds; unknown "-ing" words move their last
 * split before the consonant. Whole words stay as they are.
 */
export function fixSplits(lines: CreatorLine[], learned: LearnedSplits) {
  let count = 0;
  const next = lines.map((line) => {
    let units: CreatorUnit[] | undefined;
    // Work backwards so rejoining a sound cannot shift later edits.
    for (let end = line.units.length, first = end; end > 0; end = first) {
      first = end - 1;
      while (first > 0 && line.units[first].joined) first--;
      if (end === first + 1) continue;
      const word = line.units.slice(first, end);
      if (
        word.some(
          (unit) => !unit.text || unit.roman || unit.sungBy !== word[0].sungBy,
        )
      )
        continue;
      const parts = correctedSplit(
        word.map((unit) => unit.text),
        learned,
      );
      if (parts?.length === 1) {
        // Don't erase pauses or partial timing work.
        const untimed = word.every(
          (unit) => unit.start === undefined && unit.end === undefined,
        );
        const continuous = word.every(
          (unit, i) =>
            unit.start !== undefined &&
            unit.end !== undefined &&
            (i === 0 || unit.start === word[i - 1].end),
        );
        if (!untimed && !continuous) continue;
        units ??= [...line.units];
        units.splice(first, word.length, {
          ...word[0],
          text: parts[0],
          end: word.at(-1)!.end,
        });
        count++;
        continue;
      }
      if (parts) {
        for (const [i, text] of parts.entries()) {
          if (text === word[i].text) continue;
          units ??= [...line.units];
          units[first + i] = { ...word[i], text };
        }
        if (parts.some((text, i) => text !== word[i].text)) count++;
        continue;
      }

      const index = end - 1;
      const suffix = line.units[index];
      const previous = line.units[index - 1];
      const fix = correctIng(previous, suffix);
      if (!fix) continue;
      const { stem, consonant, shift } = fix;
      units ??= [...line.units];
      units[index - 1] = {
        ...previous,
        text: stem,
        end: previous.end === undefined ? undefined : previous.end - shift,
      };
      units[index] = {
        ...suffix,
        text: consonant + suffix.text,
        start: suffix.start === undefined ? undefined : suffix.start - shift,
      };
      count++;
    }
    return units ? { ...line, units } : line;
  });
  return { lines: count ? next : lines, count };
}

const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** Whether any word is Japanese; kana tells it apart from Chinese. */
export const hasJapanese = (lines: CreatorLine[]) =>
  lines.some((line) => line.units.some((unit) => KANA.test(unit.text)));

/**
 * Cuts Japanese words into one piece per symbol, as typed lyrics are:
 * small kana and ー stay with their mora. Words with a reading keep it and
 * stay whole. Returns `lines` itself when nothing changed.
 */
export function splitJapanese(lines: CreatorLine[]): CreatorLine[] {
  let changed = false;
  const next = lines.map((line) => {
    let lineChanged = false;
    const units = line.units.flatMap((unit) => {
      if (
        unit.roman ||
        (!KANA.test(unit.text) && !/\p{Script=Han}/u.test(unit.text))
      )
        return [unit];
      const parts = symbolPieces(unit.text).filter(Boolean);
      if (parts.length < 2) return [unit];
      lineChanged = true;
      return divided(unit, parts);
    });
    if (!lineChanged) return line;
    changed = true;
    return { ...line, units };
  });
  return changed ? next : lines;
}

/** Commas stranded at a line's end go, on the last word or on their own. */
function dropEndComma(units: CreatorUnit[]): CreatorUnit[] {
  let end = units.length;
  while (end > 0 && /^[,，、]+$/u.test(units[end - 1].text)) end--;
  if (!end) return units;
  const last = units[end - 1];
  const text = last.text.replace(/[,，、]+$/u, "");
  if (text !== last.text) return [...units.slice(0, end - 1), { ...last, text }];
  return end === units.length ? units : units.slice(0, end);
}

export function breakLine(
  lines: CreatorLine[],
  at: Cursor,
  onlyThisWord: boolean,
  picked: Cursor[] = [],
): CreatorLine[] {
  const line = lines[at.line];
  if (!line?.units[at.unit]) return lines;
  const chosen =
    picked.length > 1 &&
    picked.some((each) => each.line === at.line && each.unit === at.unit);
  if (chosen && onlyThisWord) return picksToNewLine(lines, picked, at.line);
  if (chosen)
    at = {
      line: at.line,
      unit: Math.min(
        ...picked
          .filter((each) => each.line === at.line)
          .map((each) => each.unit),
      ),
    };
  const moved = onlyThisWord
    ? [line.units[at.unit]]
    : line.units.slice(at.unit);
  const stay = onlyThisWord
    ? line.units.filter((_, index) => index !== at.unit)
    : line.units.slice(0, at.unit);
  if (!stay.length) return lines;
  const capital = capitalised(line.units[0]);
  const fresh = (units: CreatorUnit[]) =>
    units.map((unit, index) =>
      index
        ? unit
        : capital
          ? cased({ ...unit, joined: false }, true)
          : { ...unit, joined: false },
    );
  return [
    ...lines.slice(0, at.line),
    { ...line, units: dropEndComma(fresh(stay)) },
    {
      units: dropEndComma(fresh(moved)),
      ...(line.direction && { direction: line.direction }),
      background: line.background,
      opposite: line.opposite,
    },
    ...lines.slice(at.line + 1),
  ];
}

function picksToNewLine(
  lines: CreatorLine[],
  picked: Cursor[],
  after: number,
): CreatorLine[] {
  const { taken, words, moved } = gather(lines, picked);
  if (!words.length) return lines;
  const fresh: CreatorUnit[] = words.map((unit, index) =>
    index === 0
      ? capitalised(lines[after].units[0])
        ? cased(unit, true)
        : unit
      : moved[index].first
        ? cased(unit, false)
        : unit,
  );
  return lines.flatMap((line, index) => {
    const units = without(line.units, taken);
    if (units[0]?.joined) units[0] = { ...units[0], joined: false };
    recase(line.units, units, -1, moved);
    const kept =
      units.length || !line.units.length
        ? [{ ...line, units: units.length < line.units.length ? dropEndComma(units) : units }]
        : [];
    return index === after
      ? [
          ...kept,
          {
            units: dropEndComma(fresh),
            ...(line.direction && { direction: line.direction }),
            background: line.background,
            opposite: line.opposite,
          },
        ]
      : kept;
  });
}

// Picked words are found by identity, so the copy needs its own words or
// an edit to either line would land on both.
export const insertLineCopies = (
  lines: CreatorLine[],
  after: number,
  copies: readonly CreatorLine[],
  keepSections = true,
) => [
  ...lines.slice(0, after + 1),
  ...copies.map((line) => ({
    ...(keepSections ? line : withoutSection(line)),
    units: line.units.map((unit) => ({ ...unit })),
  })),
  ...lines.slice(after + 1),
];

export const duplicateLine = (lines: CreatorLine[], index: number) =>
  lines[index] ? insertLineCopies(lines, index, [lines[index]], false) : lines;

/**
 * Combines the word or syllable at `at` with the one after it, timed from
 * the first one's start to the second one's end. Separate words keep a space
 * between them.
 */
function mergeUnits(first: CreatorUnit, second: CreatorUnit): CreatorUnit {
  const firstParts = romanParts(first);
  const secondParts = romanParts(second);
  const roman = [...firstParts, ...secondParts].join("|");
  const romanStarts = [
    ...firstParts.slice(1).map((_, index) => first.romanStarts?.[index] ?? null),
    ...(firstParts.length && secondParts.length ? [second.start ?? null] : []),
    ...secondParts
      .slice(1)
      .map((_, index) => second.romanStarts?.[index] ?? null),
  ];
  return {
    text: first.text + (second.joined ? "" : " ") + second.text,
    joined: first.joined,
    ...(first.explicitSpace && { explicitSpace: true }),
    ...(first.explicitLowercase && { explicitLowercase: true }),
    ...(roman && { roman }),
    ...(romanStarts.some((start) => start !== null) && { romanStarts }),
    ...(roman && first.romanAuto && second.romanAuto && { romanAuto: true }),
    ...(first.romanSpaced !== undefined && { romanSpaced: first.romanSpaced }),
    ...((first.start ?? second.start) !== undefined && {
      start: first.start ?? second.start,
    }),
    ...((second.end ?? first.end) !== undefined && {
      end: second.end ?? first.end,
    }),
    ...(first.sungBy && { sungBy: first.sungBy }),
  };
}

export function mergeNext(lines: CreatorLine[], at: Cursor): CreatorLine[] {
  const line = lines[at.line];
  const first = line?.units[at.unit];
  const second = line?.units[at.unit + 1];
  if (!first || !second) return lines;
  const merged = mergeUnits(first, second);
  return lines.map((each, index) =>
    index === at.line
      ? {
          ...each,
          units: [
            ...each.units.slice(0, at.unit),
            merged,
            ...each.units.slice(at.unit + 2),
          ],
        }
      : each,
  );
}

export function toggleJoin(lines: CreatorLine[], at: Cursor): CreatorLine[] {
  if (at.unit === 0) return lines;
  return lines.map((line, index) =>
    index === at.line
      ? {
          ...line,
          units: line.units.map((unit, position) =>
            position === at.unit ? { ...unit, joined: !unit.joined } : unit,
          ),
        }
      : line,
  );
}

/** Removes the Space blocks before each `unit`; past the last word, the
 * trailing space. */
export function removeSpaces(
  lines: CreatorLine[],
  gaps: Cursor[],
): CreatorLine[] {
  return lines.map((line, index): CreatorLine => {
    const here = gaps.filter((gap) => gap.line === index);
    if (!here.length) return line;
    const { spaceAfter, ...rest } = line;
    const next: CreatorLine = {
      ...rest,
      units: line.units.map((unit, position) =>
        position && here.some((gap) => gap.unit === position)
          ? { ...unit, joined: true }
          : unit,
      ),
    };
    if (spaceAfter && !here.some((gap) => gap.unit === line.units.length))
      next.spaceAfter = true;
    return next;
  });
}

export function insertLines(
  lines: CreatorLine[],
  after: number,
  text: string,
): CreatorLine[] {
  const added = parseText(text);
  return [...lines.slice(0, after + 1), ...added, ...lines.slice(after + 1)];
}

/** Deletes the picked words and Space blocks in one go. */
/**
 * `units` less `gone`. A syllable left behind starts its own word when the
 * word it belonged to lost its first syllable; `joins` lose their space.
 */
function without(
  units: CreatorUnit[],
  gone: ReadonlySet<CreatorUnit>,
  joins: ReadonlySet<CreatorUnit> = new Set(),
) {
  const kept: CreatorUnit[] = [];
  let parted = false;
  for (const unit of units) {
    if (gone.has(unit)) {
      if (!unit.joined) parted = true;
      continue;
    }
    const joined =
      kept.length > 0 && ((unit.joined && !parted) || joins.has(unit));
    kept.push(joined === unit.joined ? unit : { ...unit, joined });
    parted = false;
  }
  return kept;
}

export function deletePicked(
  lines: CreatorLine[],
  words: Cursor[],
  gaps: Cursor[],
): CreatorLine[] {
  const gone = new Set(
    words.flatMap((at) => lines[at.line]?.units[at.unit] ?? []),
  );
  const joins = new Set(
    gaps.flatMap((gap) => lines[gap.line]?.units[gap.unit] ?? []),
  );
  const emptied = new Set<number>();
  const edited = lines.map((line, index): CreatorLine => {
    const { spaceAfter, ...rest } = line;
    const units = without(line.units, gone, joins);
    if (!units.length && line.units.length) {
      emptied.add(index);
      return line;
    }
    if (gone.has(line.units[0])) keepCapital(line.units, units);
    const next: CreatorLine = { ...rest, units };
    const trailing = gaps.some(
      (gap) => gap.line === index && gap.unit === line.units.length,
    );
    if (spaceAfter && !trailing) next.spaceAfter = true;
    return next;
  });
  return emptied.size ? removeLines(edited, emptied) : edited;
}

export const insertBlankLine = (lines: CreatorLine[], after: number) => [
  ...lines.slice(0, after + 1),
  { units: [], background: false, opposite: false },
  ...lines.slice(after + 1),
];

export const removeLine = (lines: CreatorLine[], index: number) =>
  removeLines(lines, new Set([index]));

/** Headings whose whole section is picked, so they go wherever its lines do.
 *  A line picked on its own never takes its heading along. */
export function wholeSections(
  lines: CreatorLine[],
  selected: ReadonlySet<number>,
): Set<number> {
  const whole = new Set<number>();
  if (selected.size < 2) return whole;
  for (const index of selected) {
    if (!lines[index]?.part) continue;
    let end = index + 1;
    while (end < lines.length && !lines[end].part && selected.has(end)) end++;
    if (end === lines.length || lines[end].part) whole.add(index);
  }
  return whole;
}

/**
 * Moves the selected lines, in order, to sit before position `before` of the
 * list as it was. Only headings of whole sections go along; any other stays
 * with the rest of its section, or on an empty line. Lines keep who sings
 * them, and a section they join lists those singers. With `joinSection`, they
 * join the section starting at `before`, taking over its heading. `order` has
 * the old index of each line, -1 for a new empty one.
 */
export function moveLines(
  lines: CreatorLine[],
  selected: ReadonlySet<number>,
  before: number,
  joinSection = false,
  sections: ReadonlySet<number> = wholeSections(lines, selected),
) {
  const moving = lines.flatMap((_, index) =>
    selected.has(index) ? [index] : [],
  );
  if (!moving.length) return;
  const target = joinSection ? lines[before] : undefined;
  if (joinSection && (!target?.part || sections.size)) return;
  const destination = joinSection ? before : sectionStart(lines, before - 1);

  // Which original heading each line ends up under, -1 for none; lines not
  // listed keep their own.
  const headings = new Map<number, number>();
  const left = new Set<number>();
  for (const index of moving) {
    if (!lines[index].part || sections.has(index)) continue;
    headings.set(index, -1);
    if (joinSection && index === before) continue;
    const end = sectionEnd(lines, index);
    let next = index + 1;
    while (next < end && selected.has(next)) next++;
    if (destination === index && before <= next && !sections.has(moving[0]))
      headings.set(moving[0], index);
    else if (next < end) headings.set(next, index);
    else if (lines[index].units.length) left.add(index);
  }
  if (target) {
    headings.set(before, -1);
    headings.set(moving[0], before);
  }

  type Row = { index: number; heading: number };
  const row = (index: number): Row => ({
    index,
    heading: headings.get(index) ?? index,
  });
  const remaining: Row[] = [];
  const origins: number[] = [];
  let origin = -1;
  let start = 0;
  lines.forEach((line, index) => {
    if (line.part) origin = index;
    origins.push(origin);
    if (!selected.has(index)) remaining.push(row(index));
    else if (left.has(index)) remaining.push({ index: -1, heading: index });
    if (index < before) start = remaining.length;
  });
  const rows = [
    ...remaining.slice(0, start),
    ...moving.map(row),
    ...remaining.slice(start),
  ];
  const order = rows.map(({ index }) => index);
  let section = -1;
  const sectionOfRow: number[] = [];
  let next = rows.map(({ index, heading }) => {
    if (lines[heading]?.part) section = heading;
    sectionOfRow.push(section);
    if (index < 0) return emptyHeading(lines[heading]);
    return heading === index
      ? lines[index]
      : withHeading(lines[index], lines[heading]);
  });

  // An unsectioned v2 line has a side but no name until it joins a duet.
  const secondSinger = target ? voicesOf(target.singer ?? "")[1] : undefined;
  order.forEach((index, row) => {
    const from = origins[index];
    if (!selected.has(index) || from === sectionOfRow[row]) return;
    const line = lines[index];
    if (!line.units.length) return;
    const own =
      from >= 0
        ? lineSinger(lines, index)
        : (line.sungBy ?? (line.opposite ? secondSinger : undefined));
    const words = line.units.map((unit, unitIndex) =>
      !unit.sungBy
        ? undefined
        : from >= 0
          ? unitSinger(lines, { line: index, unit: unitIndex })
          : unit.sungBy,
    );
    const place = (voice?: string) => {
      if (!voice || sectionOfRow[row] < 0) return voice;
      const ensured = ensureSectionVoice(next, row, voice);
      next = ensured.lines;
      return ensured.voice;
    };
    const lineVoice = place(own);
    const wordVoices = words.map(place);
    const lead = voicesOf(next[sectionStart(next, row)]?.singer ?? "")[0];
    const { sungBy: _, ...rest } = next[row];
    next = next.slice();
    next[row] = {
      ...rest,
      ...(lineVoice && lineVoice !== lead && { sungBy: lineVoice }),
      units: line.units.map((unit, unitIndex) => {
        const { sungBy: _, ...word } = unit;
        const voice = wordVoices[unitIndex];
        return !unit.sungBy
          ? unit
          : voice && voice !== lineVoice
            ? { ...word, sungBy: voice }
            : word;
      }),
    };
  });
  if (
    next.length === lines.length &&
    next.every((line, index) => line === lines[index])
  )
    return;
  return { lines: next, order, start, count: moving.length };
}

/**
 * Moves a section's heading to start at line `before`, leaving every lyric
 * where it is. In front of another heading it gets an empty line of its own.
 * `positions` has each old line's new index.
 */
export function moveSectionHeading(
  lines: CreatorLine[],
  from: number,
  before: number,
) {
  const source = lines[from];
  if (!source?.part || from === before || before < 0 || before > lines.length)
    return;
  // Moving it past its own empty line changes nothing.
  if (!source.units.length && before === from + 1) return;
  const insert = !lines[before] || !!lines[before].part;
  const positions: number[] = [];
  let next: CreatorLine[] = [];
  lines.forEach((line, index) => {
    if (insert && index === before) next.push(emptyHeading(source));
    positions.push(next.length);
    if (index === from) {
      if (source.units.length) next.push(withoutSection(source));
    } else next.push(index === before && !insert ? withHeading(line, source) : line);
  });
  if (before === lines.length) next.push(emptyHeading(source));
  // Lines given a singer by name keep them in whichever section they're now in.
  lines.forEach((line, index) => {
    if (index === from && !line.units.length) return;
    const row = positions[index];
    for (const voice of [
      line.sungBy,
      ...line.units.map((unit) => unit.sungBy),
    ])
      if (voice) next = ensureSectionVoice(next, row, voice).lines;
  });
  return { lines: next, positions };
}

export function wordBounds(units: CreatorUnit[], index: number) {
  let start = index;
  while (start > 0 && units[start].joined) start--;
  let end = index + 1;
  while (end < units.length && units[end].joined) end++;
  return { start, end };
}

/** The whole word `index` belongs to, and where it is cut now. */
export function splitDetails(units: CreatorUnit[], index: number) {
  const { start, end } = wordBounds(units, index);
  const pieces = units.slice(start, end);
  let offset = 0;
  const cuts = pieces
    .slice(0, -1)
    .map((piece) => (offset += Array.from(piece.text).length));
  return { start, end, pieces, cuts, word: pieces.reduce(mergeUnits) };
}

/** Cuts an already split word at `offsets` instead. The same number of pieces
 *  keep their times; one added or removed shares out only the time between
 *  the cuts around it that stayed. */
export function adjustSplit(
  lines: CreatorLine[],
  at: Cursor,
  offsets: number[],
): CreatorLine[] {
  const line = lines[at.line];
  if (!line?.units[at.unit]) return lines;
  const { start, end, pieces, cuts, word } = splitDetails(line.units, at.unit);
  const parts = cutAt(word.text, offsets);
  const adjusted: CreatorUnit[] = [];
  let from = 0;
  let next = 0;
  for (let i = 0; i < pieces.length; i++) {
    const stop =
      parts.length === pieces.length
        ? i
        : i === pieces.length - 1
          ? parts.length - 1
          : offsets.indexOf(cuts[i]);
    if (stop < 0) continue;
    const old = pieces.slice(from, i + 1);
    const texts = parts.slice(next, stop + 1);
    if (old.length === texts.length)
      adjusted.push(...old.map((unit, j) => ({ ...unit, text: texts[j] })));
    else {
      const merged = old.reduce(mergeUnits);
      const readings = romanParts(merged);
      let first = 0;
      for (const [j, piece] of divided(merged, texts).entries()) {
        const limit = Math.round((readings.length * (j + 1)) / texts.length);
        adjusted.push(
          limit > first
            ? {
                ...piece,
                roman: readings.slice(first, limit).join("|"),
                romanAuto: merged.romanAuto,
                romanSpaced: first === 0 ? merged.romanSpaced : false,
                romanStarts: merged.romanStarts?.slice(first, limit - 1),
              }
            : piece,
        );
        first = Math.max(first, limit);
      }
    }
    from = i + 1;
    next = stop + 1;
  }
  return lines.map((each, index) =>
    index === at.line
      ? {
          ...each,
          units: [
            ...each.units.slice(0, start),
            ...adjusted,
            ...each.units.slice(end),
          ],
        }
      : each,
  );
}

const capitalised = (unit?: CreatorUnit) =>
  !!unit && /^\P{L}*\p{Lu}/u.test(unit.text);

function keepEditedOpening(before: CreatorUnit[], units: CreatorUnit[]) {
  const at = units.findIndex((unit) => /\p{L}/u.test(unit.text));
  const unit = units[at];
  if (!unit || before[at] === unit) return;
  if (/^\P{L}*\p{Ll}/u.test(unit.text)) {
    if (capitalised(before.find((old) => /\p{L}/u.test(old.text))))
      units[at] = { ...unit, explicitLowercase: true };
  } else if (unit.explicitLowercase) {
    units[at] = { ...unit, explicitLowercase: undefined };
  }
}

function cased(unit: CreatorUnit, upper: boolean): CreatorUnit {
  if (upper && unit.explicitLowercase) return unit;
  // "I" and acronyms keep their capitals in the middle of a line.
  if (
    !upper &&
    (/^\P{L}*I(?!\p{L})/u.test(unit.text) ||
      (unit.text.match(/\p{Lu}/gu)?.length ?? 0) > 1)
  )
    return unit;
  const text = unit.text.replace(/\p{L}/u, (letter) =>
    upper ? letter.toUpperCase() : letter.toLowerCase(),
  );
  return text === unit.text ? unit : { ...unit, text };
}

/** The word now opening a line takes the capital its first word had. */
function keepCapital(before: CreatorUnit[], units: CreatorUnit[]) {
  if (units.length && capitalised(before[0])) units[0] = cased(units[0], true);
}

/**
 * Keeps sentence case after `moved` words land at `at` in `units`, a line
 * that was `before`. Lines written in lower case stay that way.
 */
function recase(
  before: CreatorUnit[],
  units: CreatorUnit[],
  at: number,
  moved: { unit: CreatorUnit; first: boolean; capital: boolean }[],
) {
  const lost = moved.some((each) => each.unit === before[0]);
  if (at === 0 && moved.length && !before.length) {
    if (moved[0].capital) units[0] = cased(units[0], true);
  } else if (at === 0 && moved.length) {
    const displaced = units[moved.length];
    if (!lost && capitalised(displaced)) {
      units[0] = cased(units[0], true);
      units[moved.length] = cased(displaced, false);
    }
  } else if (lost) keepCapital(before, units);
  if (at >= 0)
    moved.forEach((each, index) => {
      const spot = at + index;
      if (spot > 0 && each.first && units[spot])
        units[spot] = cased(units[spot], false);
    });
}

/** `to.unit` is a word boundary in the target line, counted before the move. */
export function moveWord(
  lines: CreatorLine[],
  from: Cursor,
  to: Cursor,
): CreatorLine[] {
  const source = lines[from.line];
  const target = lines[to.line];
  if (!source?.units[from.unit] || !target) return lines;
  const { start, end } = wordBounds(source.units, from.unit);
  const same = from.line === to.line;
  if (same && to.unit >= start && to.unit <= end) return lines;
  const word = source.units
    .slice(start, end)
    .map((unit, index) => (index ? unit : { ...unit, joined: false }));
  const kept = source.units.filter((_, index) => index < start || index >= end);
  if (kept[0]) kept[0] = { ...kept[0], joined: false };
  const into = same ? kept : target.units;
  const at = same && to.unit > start ? to.unit - word.length : to.unit;
  // Dropped between two syllables, it becomes a syllable of that word.
  if (into[at]?.joined) word[0] = { ...word[0], joined: true };
  const placed = [...into.slice(0, at), ...word, ...into.slice(at)];
  const moved = source.units.slice(start, end).map((unit, index) => ({
    unit,
    first: start === 0 && index === 0,
    capital: capitalised(source.units[0]),
  }));
  if (!same) recase(source.units, kept, -1, moved);
  recase(same ? source.units : target.units, placed, at, moved);
  return lines
    .map((line, index) =>
      index === to.line
        ? {
            ...line,
            units: same ? placed : dropEndComma(placed),
            ...(!target.units.length && source.background
              ? { background: true }
              : {}),
          }
        : index === from.line
          ? { ...line, units: dropEndComma(kept) }
          : line,
    )
    .filter((line) => line.units.length || line.part);
}

function gather(lines: CreatorLine[], from: Cursor[]) {
  const taken = new Set<CreatorUnit>();
  const words: CreatorUnit[] = [];
  const moved: { unit: CreatorUnit; first: boolean; capital: boolean }[] = [];
  let previous: Cursor | null = null;
  for (const at of [...from].sort(
    (a, b) => a.line - b.line || a.unit - b.unit,
  )) {
    const unit = lines[at.line]?.units[at.unit];
    if (!unit || taken.has(unit)) continue;
    // Syllables picked side by side stay one word; anything else moves as
    // its own word.
    const follows = previous?.line === at.line && previous.unit === at.unit - 1;
    taken.add(unit);
    words.push(follows ? unit : { ...unit, joined: false });
    moved.push({
      unit,
      first: at.unit === 0,
      capital: capitalised(lines[at.line].units[0]),
    });
    previous = at;
  }
  return { taken, words, moved };
}

/** Moves several words, kept in reading order, to before `to.unit`. */
export function moveWords(
  lines: CreatorLine[],
  from: Cursor[],
  to: Cursor,
): CreatorLine[] {
  if (!lines[to.line]) return lines;
  const spots = [...new Set(from.map((at) => at.unit))].sort((a, b) => a - b);
  if (
    from.every((at) => at.line === to.line) &&
    spots.at(-1)! - spots[0] === spots.length - 1 &&
    to.unit >= spots[0] &&
    to.unit <= spots.at(-1)! + 1
  )
    return lines;
  const { taken, words, moved } = gather(lines, from);
  const anchor = lines[to.line].units[to.unit];
  if (!words.length || (anchor && taken.has(anchor))) return lines;
  const crossLine = from.some(
    (each) => each.line !== to.line && lines[each.line]?.units[each.unit],
  );
  const at = lines[to.line].units
    .slice(0, to.unit)
    .filter((unit) => !taken.has(unit)).length;
  // A new, empty line filled only from background lines is one too.
  const background =
    !lines[to.line].units.length &&
    from.every((each) => lines[each.line]?.background);
  return lines
    .map((line, index) => {
      let units = without(line.units, taken);
      if (index === to.line)
        units.splice(
          at,
          0,
          ...(units[at]?.joined
            ? [{ ...words[0], joined: true }, ...words.slice(1)]
            : words),
        );
      if (units[0]?.joined) units[0] = { ...units[0], joined: false };
      if (index === to.line) recase(line.units, units, at, moved);
      else recase(line.units, units, -1, moved);
      if (index === to.line ? crossLine : units.length < line.units.length)
        units = dropEndComma(units);
      if (index === to.line && background)
        return { ...line, units, background: true };
      return units.length === line.units.length &&
        units.every((unit, position) => unit === line.units[position])
        ? line
        : { ...line, units };
    })
    .filter((line) => line.units.length || line.part);
}

/** Moves the gap before `from.unit` to before `to.unit`, a syllable joint. */
export function moveSpace(
  lines: CreatorLine[],
  from: Cursor,
  to: Cursor,
): CreatorLine[] {
  const units = lines[from.line]?.units;
  if (
    !units ||
    from.line !== to.line ||
    from.unit === 0 ||
    units[from.unit]?.joined !== false ||
    !units[to.unit]?.joined
  )
    return lines;
  return lines.map((line, index) =>
    index === from.line
      ? {
          ...line,
          units: units.map((unit, position) =>
            position === from.unit
              ? { ...unit, joined: true }
              : position === to.unit
                ? { ...unit, joined: false }
                : unit,
          ),
        }
      : line,
  );
}

const bareReading = (roman?: string) =>
  roman?.replace(/\|/g, "").toLowerCase();

/** Other words with this reading, however it is split. */
export function sameReadings(lines: CreatorLine[], at: Cursor): number {
  const bare = bareReading(lines[at.line]?.units[at.unit]?.roman);
  if (!bare) return 0;
  return lines.reduce(
    (count, line, index) =>
      count +
      line.units.filter(
        (unit, position) =>
          (index !== at.line || position !== at.unit) &&
          bareReading(unit.roman) === bare,
      ).length,
    0,
  );
}

/**
 * Splits every reading the same as `reading` ("i|no|chi") at the same
 * letters, each keeping its own letter case.
 */
export function splitReadings(
  lines: CreatorLine[],
  reading: string,
): CreatorLine[] {
  const bare = bareReading(reading);
  if (!bare) return lines;
  const cuts = new Set<number>();
  let letters = 0;
  for (const char of reading) {
    if (char === "|") cuts.add(letters);
    else letters++;
  }
  return lines.map((line) => {
    if (!line.units.some((unit) => bareReading(unit.roman) === bare))
      return line;
    return {
      ...line,
      units: line.units.map((unit) => {
        if (bareReading(unit.roman) !== bare) return unit;
        const roman = Array.from(unit.roman!.replace(/\|/g, ""))
          .map((char, index) => (cuts.has(index) ? `|${char}` : char))
          .join("");
        if (roman === unit.roman) return unit;
        return {
          ...unit,
          roman,
          romanAuto: undefined,
          romanStarts:
            roman.split("|").length === unit.roman!.split("|").length
              ? unit.romanStarts
              : undefined,
        };
      }),
    };
  });
}

export function setUnitRoman(
  lines: CreatorLine[],
  at: Cursor,
  value: string,
): CreatorLine[] {
  const unit = lines[at.line]?.units[at.unit];
  const roman = value.trim() || undefined;
  if (!unit || unit.roman === roman) return lines;
  return lines.map((line, index) =>
    index === at.line
      ? {
          ...line,
          units: line.units.map((each, position) =>
            position === at.unit
              ? {
                  ...each,
                  roman,
                  romanAuto: undefined,
                  // Taps for pieces that changed no longer fit.
                  romanStarts:
                    roman?.split("|").length === unit.roman?.split("|").length
                      ? each.romanStarts
                      : undefined,
                }
              : each,
          ),
        }
      : line,
  );
}

export const hasWordRoman = (line: CreatorLine) =>
  line.units.some((unit) => unit.roman);

export function setLineText(
  lines: CreatorLine[],
  index: number,
  key: "translation" | "romanization",
  value: string,
): CreatorLine[] {
  return lines.map((line, position) =>
    position === index ? { ...line, [key]: value || undefined } : line,
  );
}

export function cursorAt(lines: CreatorLine[], ms: number): Cursor {
  // Overlapping lines sing together; the word that started last wins, one
  // still being sung before one already over.
  let best: Cursor = { line: 0, unit: 0 };
  let bestStart = -Infinity;
  let bestLive = false;
  const offer = (at: Cursor, start: number, live: boolean) => {
    if (live === bestLive ? start < bestStart : bestLive) return;
    best = at;
    bestStart = start;
    bestLive = live;
  };
  lines.forEach((each, line) => {
    const span = lineTimingOnly(each);
    if (span && span.start <= ms)
      offer({ line, unit: 0 }, span.start, ms < span.end);
    each.units.forEach((unit, index) => {
      if (unit.start !== undefined && unit.start <= ms)
        offer({ line, unit: index }, unit.start, ms < (unit.end ?? unit.start));
    });
  });
  return best;
}

export function lineSpan(line: CreatorLine, onlyTimed = false) {
  const lineTiming = lineTimingOnly(line);
  if (lineTiming) return lineTiming;
  if (!onlyTimed && line.lineTiming && !hasWordTiming(line))
    return { start: line.lineTiming.start, end: line.lineTiming.start };
  let start = Infinity;
  let end = -Infinity;
  let hasStart = false;
  let hasEnd = false;
  for (let i = 0; i < line.units.length; i++) {
    const unit = line.units[i];
    if (onlyTimed && !timed(unit)) continue;
    if (unit.start !== undefined) {
      hasStart = true;
      if (unit.start < start) start = unit.start;
      if (!hasEnd && unit.start > end) end = unit.start;
    }
    if (unit.end !== undefined) {
      if (!hasEnd) {
        hasEnd = true;
        end = unit.end;
      } else if (unit.end > end) {
        end = unit.end;
      }
    }
  }
  if (!hasStart) return null;
  return { start, end };
}

/** Lines and words sung at `position`; overlapping lines sing together. */
export function singingAt(lines: CreatorLine[], position: number) {
  const live = new Set<string>();
  const singing = new Set<number>();
  lines.forEach((line, lineIndex) => {
    const span = lineSpan(line);
    if (span && position >= span.start && position < span.end)
      singing.add(lineIndex);
    line.units.forEach((unit, unitIndex) => {
      if (
        unit.start !== undefined &&
        unit.end !== undefined &&
        position >= unit.start &&
        position < unit.end
      )
        live.add(`${lineIndex}:${unitIndex}`);
    });
  });
  return { live, singing };
}

export function problems(lines: CreatorLine[], byLine = false): string[] {
  const found: string[] = [];
  if (!lines.length) return ["Add some lyrics first."];
  const { done, total, lineTimed, linesDone, linesTotal } = progress(lines);
  const words = total - lineTimed;
  if (byLine && linesDone < linesTotal)
    found.push(
      `${linesTotal - linesDone} of ${linesTotal} ${linesTotal === 1 ? "line" : "lines"} ${linesTotal - linesDone === 1 ? "has" : "have"} no timing yet.`,
    );
  else if (done < total)
    found.push(
      `${total - done} of ${words} ${words === 1 ? "word has" : "words have"} no timing yet.`,
    );
  let backwards = 0;
  for (const line of lines)
    for (const unit of line.units)
      if (timed(unit) && unit.end! < unit.start!) backwards++;
  if (backwards)
    found.push(
      `${backwards} ${backwards === 1 ? "word ends" : "words end"} before ${backwards === 1 ? "it starts" : "they start"}.`,
    );
  return found;
}

export function toLyrics(lines: CreatorLine[]): Lyrics {
  const shown: Line[] = [];
  // Background vocals sit with the singer before them, as in the TTML file.
  let leadOpposite = false;
  let voices: string[] = [];
  // A section whose first line isn't timed yet starts at its next timed one.
  let section: {
    part: string;
    singer?: string;
    voiceColors?: VoiceColors;
  } | null = null;
  const styleOf = (voice?: string) => {
    if (voice && voice === togetherOf(voices)) return "together";
    const at = voice && voices.length > 1 ? voices.indexOf(voice) : -1;
    return at > 0 ? (voiceStyleFor(at) as Line["sung_by"]) : undefined;
  };
  for (const line of lines) {
    if (!line.background && line.units.length) leadOpposite = line.opposite;
    if (line.part) {
      section = {
        part: line.part,
        ...(line.singer && { singer: line.singer }),
        ...(line.voiceColors && { voiceColors: line.voiceColors }),
      };
      voices = line.singer ? voicesOf(line.singer) : [];
    }
    const lineStyle = styleOf(line.sungBy);
    const lineTiming = lineTimingOnly(line);
    const words: Word[] = [];
    line.units.forEach((unit, index) => {
      if (lineTiming || unit.start === undefined) return;
      const own = unit.sungBy && unit.sungBy !== line.sungBy ? voices.indexOf(unit.sungBy) : -1;
      const together =
        unit.sungBy !== line.sungBy && unit.sungBy === togetherOf(voices);
      words.push({
        start_ms: unit.start,
        end_ms: Math.max(unit.start, unit.end ?? unit.start),
        text: index > 0 && !unit.joined ? ` ${unit.text}` : unit.text,
        ...(together
          ? { sung_by: "together" as const }
          : voices.length > 1 && own >= 0 && { sung_by: voiceStyleFor(own) }),
      });
    });
    const span = lineSpan(line);
    if (!span || (!words.length && !lineTiming)) continue;
    const starts = section;
    section = null;
    shown.push({
      start_ms: span.start,
      end_ms: span.end,
      text: lineTiming
        ? textOf(line)
        : words.map((word) => word.text).join(""),
      translation: line.translation ?? "",
      // One reading per word lets the lyrics page sing them word by word.
      romanization: lineTiming
        ? lineReading(line)
        : hasWordRoman(line)
        ? line.units
            .filter((unit) => unit.start !== undefined)
            .map(
              (unit, index) =>
                (readingSpaced(unit, index) ? " " : "") +
                (romanParts(unit).join("") || unit.text),
            )
            .join("")
        : (line.romanization ?? ""),
      ...(!lineTiming &&
        hasWordRoman(line) && {
        romanization_words: line.units.filter(timed).flatMap((unit, index) =>
          romanPieces(unit).map((piece, part) => ({
            start_ms: piece.start,
            end_ms: piece.end,
            text:
              part === 0 && readingSpaced(unit, index)
                ? ` ${piece.text}`
                : piece.text,
          })),
        ),
      }),
      words,
      background: line.background,
      opposite: line.background ? leadOpposite : line.opposite,
      ...(line.direction && { direction: line.direction }),
      ...(lineStyle && { sung_by: lineStyle }),
      ...(starts && { section: starts.part }),
      ...(starts?.singer && { section_singer: starts.singer }),
      ...(starts?.voiceColors && { voice_colors: starts.voiceColors }),
    });
  }
  return {
    lines: shown,
    source: "TTML Creator",
    instrumental: false,
    synced: true,
  };
}

export function formatTime(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  const minutes = Math.floor(total / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  const millis = total % 1000;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

const filled = (values: string[]) => [
  ...new Set(values.map((value) => value.trim()).filter(Boolean)),
];
const escape = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** Whether a word's reading stands apart from the reading before it. */
const readingSpaced = (unit: CreatorUnit, index: number) =>
  index > 0 && (unit.roman ? (unit.romanSpaced ?? !unit.joined) : !unit.joined);

function lineReading(line: CreatorLine) {
  if (!hasWordRoman(line)) return line.romanization ?? "";
  return line.units
    .map(
      (unit, index) =>
        (readingSpaced(unit, index) ? " " : "") +
        (romanParts(unit).join("") || unit.text),
    )
    .join("");
}

function spans(
  line: CreatorLine,
  roman = false,
  voiceOf: (unit: CreatorUnit) => string | undefined = () => undefined,
): string {
  return line.units
    .filter(timed)
    .map((unit, index) => {
      const voice = voiceOf(unit);
      const pieces = roman
        ? romanPieces(unit)
        : [{ text: unit.text, start: unit.start!, end: unit.end! }];
      // A reading split into syllables stays one span timed like its word,
      // which is how readers match a reading to its word; the split rides
      // along in Lyssna attributes.
      const split =
        pieces.length > 1
          ? ` lyssna:pieces="${escape(pieces.map((piece) => piece.text).join("|"))}" lyssna:starts="${pieces
              .slice(1)
              .map((piece) => formatTime(piece.start))
              .join(" ")}"`
          : "";
      const whole = split
        ? [
            {
              text: pieces.map((piece) => piece.text).join(""),
              start: unit.start!,
              end: unit.end!,
            },
          ]
        : pieces;
      const span = whole
        .map(
          (piece) =>
            `<span begin="${formatTime(piece.start)}" end="${formatTime(Math.max(piece.start, piece.end))}"${voice ? ` lyssna:voice="${escape(voice)}"` : ""}${split}>${escape(piece.text)}</span>`,
        )
        .join("");
      const spaced = roman ? readingSpaced(unit, index) : index > 0 && !unit.joined;
      return spaced ? ` ${span}` : span;
    })
    .join("");
}

function extras(line: CreatorLine): string {
  const romanization = lineTimingOnly(line)
    ? lineReading(line)
    : !hasWordRoman(line)
      ? line.romanization
      : undefined;
  return [
    line.translation &&
      `<span ttm:role="x-translation">${escape(line.translation)}</span>`,
    romanization && `<span ttm:role="x-roman">${escape(romanization)}</span>`,
  ]
    .filter(Boolean)
    .join("");
}

/** Lyssna's own TTML attributes, such as who sings a section. */
export const LYSSNA_NS = "https://lyssna.org/ns/ttml";

/**
 * Apple Music style TTML, timed by word or, for lines still line-synced, by
 * line. Background lines nest inside the lead line sung before them.
 */
/** The `<p>`s `toTtml` writes, as indexes of the lines in each. */
export interface TtmlParagraph {
  lead?: number;
  backgrounds: number[];
  section?: SongSection;
}

const ttmlParagraphsCache = new WeakMap<CreatorLine[], TtmlParagraph[]>();

export function ttmlParagraphs(lines: CreatorLine[]): TtmlParagraph[] {
  const cached = ttmlParagraphsCache.get(lines);
  if (cached) return cached;
  const paragraphs: TtmlParagraph[] = [];
  let section: SongSection | undefined;
  lines.forEach((line, index) => {
    section = sectionFrom(line) ?? section;
    const span = lineSpan(line, true);
    if (!span) return;
    const last = paragraphs.at(-1);
    const lead = last?.lead === undefined ? undefined : lines[last.lead];
    const leadTiming = lead && lineTimingOnly(lead);
    const fitsLead =
      !leadTiming ||
      (span.start >= leadTiming.start && span.end <= leadTiming.end);
    if (line.background && lead && !section && fitsLead)
      last!.backgrounds.push(index);
    else if (line.background)
      paragraphs.push({ backgrounds: [index], section });
    else paragraphs.push({ lead: index, backgrounds: [], section });
    section = undefined;
  });
  ttmlParagraphsCache.set(lines, paragraphs);
  return paragraphs;
}

/**
 * Where each word span of a `<p>` comes from, in document order: the lead
 * line's timed words, then each background line's.
 */
export function paragraphSpans(lines: CreatorLine[], paragraph: TtmlParagraph) {
  return [paragraph.lead, ...paragraph.backgrounds].flatMap((index) => {
    const line = index === undefined ? undefined : lines[index];
    if (!line || lineTimingOnly(line)) return [];
    return line.units.flatMap((unit, unitIndex) =>
      timed(unit) ? [{ line: index!, unit: unitIndex }] : [],
    );
  });
}

export function toTtml(
  lines: CreatorLine[],
  meta: SongMeta,
  entries: MetaEntry[] = defaultMetadata(meta),
): string {
  const paragraphs = ttmlParagraphs(lines).map((paragraph) => ({
    lead: paragraph.lead === undefined ? undefined : lines[paragraph.lead],
    backgrounds: paragraph.backgrounds.map((index) => lines[index]),
    section: paragraph.section,
  }));
  const wordTimed = paragraphs.some(
    (paragraph) =>
      (paragraph.lead && !lineTimingOnly(paragraph.lead)) ||
      paragraph.backgrounds.some((line) => !lineTimingOnly(line)),
  );
  // Each artist the sections name gets a voice of their own, in order;
  // voices that are groups ("A & B") share v1000, Apple's group voice.
  const used = new Set<string>(["v1"]);
  let voices: string[] = [];
  const opposite = lines.some((line) => line.opposite);
  let end = 0;
  const readings: string[] = [];
  const sections: {
    section?: SongSection;
    begin: number;
    end: number;
    ps: string[];
  }[] = [];
  paragraphs.forEach((paragraph, index) => {
    const all = [paragraph.lead, ...paragraph.backgrounds].filter(
      (line): line is CreatorLine => !!line,
    );
    const spansOf = all.map((line) => lineSpan(line, true)!);
    const begin = Math.min(...spansOf.map((span) => span.start));
    const finish = Math.max(...spansOf.map((span) => span.end));
    end = Math.max(end, finish);
    if (paragraph.section)
      voices = paragraph.section.singer ? voicesOf(paragraph.section.singer) : [];
    const first = paragraph.lead ?? paragraph.backgrounds[0];
    // Who sings is Lyssna's own detail, so other readers see only the
    // lead and second-singer sides the draft marks.
    const agent = first.opposite ? "v2" : "v1";
    used.add(agent);
    const together = togetherOf(voices);
    const known = (sungBy?: string) =>
      !!sungBy && (voices.includes(sungBy) || sungBy === together);
    // A line naming no voice is the section's first singer's. In the file a
    // backing vocal naming none is its lead line's, and a word is its line's.
    const voiceOf = (line: CreatorLine) =>
      voices.length > 1
        ? known(line.sungBy)
          ? line.sungBy
          : voices[0]
        : undefined;
    const lineVoice = voiceOf(first);
    const wordVoice =
      (voice?: string) =>
      ({ sungBy }: CreatorUnit) =>
        voice && known(sungBy) && sungBy !== voice ? sungBy : undefined;
    const standaloneBackground = !paragraph.lead;
    if (!lineTimingOnly(first) && hasWordRoman(first))
      readings.push(
        `<text for="L${index + 1}">${spans(first, true)}</text>`,
      );
    const lead =
      (lineTimingOnly(first)
        ? escape(textOf(first))
        : spans(first, false, wordVoice(lineVoice))) + extras(first);
    // Readers that follow TTML styling get each line's direction. Lyssna's
    // own players tell it from the script unless it was set by hand.
    const direction = creatorDirection(first);
    const declared =
      direction === "rtl" || direction !== textDirection(textOf(first));
    const backgrounds = paragraph.lead
      ? paragraph.backgrounds
          .map((line) => {
            const span = lineSpan(line, true)!;
            const voice = voiceOf(line);
            const ownDirection = creatorDirection(line);
            const text = lineTimingOnly(line)
              ? escape(textOf(line))
              : spans(line, false, wordVoice(voice));
            return `<span ttm:role="x-bg" begin="${formatTime(span.start)}" end="${formatTime(span.end)}"${voice && voice !== lineVoice ? ` lyssna:voice="${escape(voice)}"` : ""}${ownDirection !== direction ? ` tts:direction="${ownDirection}"` : ""}>${text}</span>`;
          })
          .join("")
      : "";
    const p = `<p begin="${formatTime(begin)}" end="${formatTime(finish)}" ttm:agent="${agent}"${lineVoice ? ` lyssna:voice="${escape(lineVoice)}"` : ""}${standaloneBackground ? ' lyssna:background="true"' : ""}${declared ? ` tts:direction="${direction}"` : ""} itunes:key="L${index + 1}">${lead}${backgrounds}</p>`;
    const last = sections.at(-1);
    if (!last || paragraph.section)
      sections.push({
        section: paragraph.section,
        begin,
        end: finish,
        ps: [p],
      });
    else {
      last.end = Math.max(last.end, finish);
      last.ps.push(p);
    }
  });
  // Apple's attribute is itunes:songPart. Spicy Lyrics drops every line of
  // a section marked Instrumental, so sung lines never carry that mark.
  const body = sections.length
    ? sections
        .map(
          ({ section, begin, end, ps }) =>
            `<div begin="${formatTime(begin)}" end="${formatTime(end)}"${section && section.part !== "Instrumental" ? ` itunes:songPart="${escape(section.part)}"` : ""}${section?.singer ? ` lyssna:singer="${escape(section.singer)}"` : ""}>${ps.join("")}</div>`,
        )
        .join("")
    : `<div begin="${formatTime(0)}" end="${formatTime(0)}"></div>`;
  const songwriters = filled(
    entries
      .filter((entry) => entry.key.trim() === "songwriters")
      .flatMap((entry) => entry.values),
  );
  const palette = voicePalette(lines);
  const colorEntries: string[] = [];
  for (const { section } of sections) {
    if (!palette.size) break;
    if (!section?.singer) continue;
    for (const voice of voicesOf(section.singer)) {
      const key = voiceKey(voice);
      const color = palette.get(key);
      if (!color) continue;
      colorEntries.push(
        `<lyssna:voiceColor name="${escape(voice)}" color="${color}"/>`,
      );
      palette.delete(key);
    }
  }
  const metadata = [
    ...[...used, ...(opposite ? ["v2"] : [])]
      .filter((agent, index, all) => all.indexOf(agent) === index)
      .sort()
      .map(
        (agent) =>
          `<ttm:agent type="${agent === "v1" ? "person" : "other"}" xml:id="${agent}"></ttm:agent>`,
      ),
    ...colorEntries,
    ...[
      ...entries.filter((entry) => !SONG_KEYS.includes(entry.key.trim())),
      { key: "album", values: meta.album ? [meta.album] : [] },
      { key: "spotifyId", values: meta.spotifyId ? [meta.spotifyId] : [] },
    ]
      .filter((entry) => entry.key.trim() && entry.key !== "songwriters")
      .flatMap((entry) =>
        filled(entry.values).map(
          (value) =>
            `<amll:meta key="${escape(entry.key.trim())}" value="${escape(value)}"/>`,
        ),
      ),
    songwriters.length || readings.length
      ? `<iTunesMetadata xmlns="http://music.apple.com/lyric-ttml-internal">${
          songwriters.length
            ? `<songwriters>${songwriters.map((name) => `<songwriter>${escape(name)}</songwriter>`).join("")}</songwriters>`
            : ""
        }${
          readings.length
            ? `<transliterations><transliteration>${readings.join("")}</transliteration></transliterations>`
            : ""
        }</iTunesMetadata>`
      : "",
  ].join("");
  const duration = Math.max(end, meta.durationMs ?? 0);
  return `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:amll="http://www.example.com/ns/amll" xmlns:itunes="http://music.apple.com/lyric-ttml-internal"${body.includes("tts:direction") ? ' xmlns:tts="http://www.w3.org/ns/ttml#styling"' : ""}${lines.some((line) => line.part && line.singer) || readings.some((reading) => reading.includes("lyssna:pieces")) || body.includes("lyssna:voice") || body.includes("lyssna:background") ? ` xmlns:lyssna="${LYSSNA_NS}"` : ""} itunes:timing="${wordTimed ? "Word" : paragraphs.length ? "Line" : "None"}"><head><metadata>${metadata}</metadata></head><body dur="${formatTime(duration)}">${body}</body></tt>`;
}

export function fileName(meta: SongMeta): string {
  const base = [meta.name, meta.artists.join(", ")]
    .filter(Boolean)
    .join(" - ")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
    .trim()
    .slice(0, 120);
  return `${base || "lyrics"}.ttml`;
}

/** Every word, timed or not, so the romanizer sees the whole song. */
export function romanizeRequest(lines: CreatorLine[]): Lyrics {
  return {
    lines: lines.map((line) => {
      const words = line.units.map((unit, index) => ({
        start_ms: 0,
        end_ms: 0,
        text: index > 0 && !unit.joined ? ` ${unit.text}` : unit.text,
      }));
      return {
        start_ms: 0,
        end_ms: 0,
        text: words.map((word) => word.text).join(""),
        translation: "",
        romanization: "",
        words,
        background: line.background,
        opposite: line.opposite,
      };
    }),
    source: "TTML Creator",
    instrumental: false,
    synced: true,
  };
}

/** The letters of a text, with where each sits in it. */
function lettersOf(text: string) {
  const chars = Array.from(text);
  const letters: string[] = [];
  const at: number[] = [];
  chars.forEach((char, index) => {
    if (/[\p{L}\p{N}]/u.test(char)) {
      letters.push(char.toLowerCase());
      at.push(index);
    }
  });
  return { chars, letters, at };
}

/**
 * Lines `ours` up inside `theirs`, which may run longer at either end.
 * For each position in `ours`, the position in `theirs` it falls at.
 */
function fitLetters(ours: string[], theirs: string[]) {
  const width = theirs.length + 1;
  const cost = new Uint16Array((ours.length + 1) * width);
  for (let i = 1; i <= ours.length; i++) {
    cost[i * width] = i;
    for (let j = 1; j <= theirs.length; j++)
      cost[i * width + j] = Math.min(
        cost[(i - 1) * width + j - 1] + (ours[i - 1] === theirs[j - 1] ? 0 : 1),
        cost[(i - 1) * width + j] + 1,
        cost[i * width + j - 1] + 1,
      );
  }
  const last = ours.length * width;
  let end = 0;
  for (let j = 1; j <= theirs.length; j++)
    if (cost[last + j] < cost[last + end]) end = j;
  const at = new Array<number>(ours.length + 1);
  let i = ours.length;
  let j = end;
  at[i] = j;
  while (i > 0) {
    const here = cost[i * width + j];
    if (
      j > 0 &&
      here ===
        cost[(i - 1) * width + j - 1] + (ours[i - 1] === theirs[j - 1] ? 0 : 1)
    )
      j--;
    else if (here !== cost[(i - 1) * width + j] + 1) {
      j--;
      continue;
    }
    i--;
    at[i] = j;
  }
  return { cost: cost[last + end], at };
}

/**
 * Swaps Lyssna's readings for the ones in a romanized copy of the lyrics
 * (Genius Romanizations), where a line of it matches. Each syllable takes
 * the stretch of that line its own reading lines up with; words that were
 * already in Latin letters stay as they are.
 */
export function readingsFrom(
  request: Lyrics,
  romanized: Lyrics,
  text: string,
): { lyrics: Lyrics; matched: number } {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !isSectionLine(line));
  const candidates = [
    ...lines,
    ...lines.slice(1).map((line, index) => `${lines[index]} ${line}`),
  ].map(lettersOf);
  let matched = 0;
  const out = romanized.lines.map((line, lineIndex) => {
    const asked = request.lines[lineIndex]?.words;
    const read = (index: number) =>
      line.words[index].text.trim() !== asked?.[index]?.text.trim();
    if (asked?.length !== line.words.length || !line.words.some((_, index) => read(index)))
      return line;
    const ours: string[] = [];
    const starts = line.words.map((word) => {
      const start = ours.length;
      ours.push(...lettersOf(word.text).letters);
      return start;
    });
    if (ours.length < 2) return line;
    let best: { theirs: ReturnType<typeof lettersOf>; at: number[] } | undefined;
    let bestCost = Math.floor(ours.length * 0.3) + 1;
    for (const theirs of candidates) {
      if (theirs.letters.length < ours.length / 2) continue;
      const fit = fitLetters(ours, theirs.letters);
      if (fit.cost < bestCost) {
        bestCost = fit.cost;
        best = { theirs, at: fit.at };
      }
    }
    if (!best) return line;
    const { theirs, at } = best;
    matched++;
    const words = line.words.map((word, index) => {
      if (!read(index)) return word;
      const from = at[starts[index]];
      const to = index + 1 < starts.length ? at[starts[index + 1]] : at[ours.length];
      if (from >= to) return word;
      // The line's edges take in the whole word they land in: Lyssna
      // reads 零 as "rei" where Genius writes "Zero".
      const edge = (at: number) => at >= 0 && !/[\s()]/.test(theirs.chars[at]);
      let begin = theirs.at[from];
      if (starts[index] === 0) while (edge(begin - 1)) begin--;
      let stop: number;
      if (index + 1 === starts.length || starts[index + 1] === ours.length) {
        stop = theirs.at[to - 1] + 1;
        while (stop < theirs.chars.length && edge(stop)) stop++;
      } else stop = theirs.at[to];
      const reading = theirs.chars
        .slice(begin, stop)
        .join("")
        .replace(/[()]/g, "")
        .trim();
      if (!reading) return word;
      return { ...word, text: /^\s/.test(word.text) ? ` ${reading}` : reading };
    });
    return { ...line, words, text: words.map((word) => word.text).join("") };
  });
  return { lyrics: { ...romanized, lines: out }, matched };
}

/** Fills empty readings and ones it filled before; hand-typed ones survive. */
export function applyRomanized(
  lines: CreatorLine[],
  request: Lyrics,
  romanized: Lyrics,
): CreatorLine[] {
  let changed = false;
  const next = lines.map((line, lineIndex) => {
    const words = romanized.lines[lineIndex]?.words;
    const asked = request.lines[lineIndex]?.words;
    if (
      words?.length !== line.units.length ||
      asked?.length !== line.units.length
    )
      return line;
    const units = line.units.map((unit, index) => {
      const reading = words[index].text.trim();
      const spaced = index > 0 && /^\s/.test(words[index].text);
      // A typed reading stays, but learns where its word starts.
      if (
        unit.roman &&
        !unit.romanAuto &&
        unit.romanSpaced === undefined &&
        asked[index].text.trim() === unit.text
      ) {
        changed = true;
        return { ...unit, romanSpaced: spaced };
      }
      if (
        (unit.roman && !unit.romanAuto) ||
        !reading ||
        reading === unit.text ||
        (reading === unit.roman && unit.romanSpaced === spaced) ||
        asked[index].text.trim() !== unit.text
      )
        return unit;
      changed = true;
      return {
        ...unit,
        roman: reading,
        romanAuto: true,
        romanSpaced: spaced,
        ...(reading !== unit.roman && { romanStarts: undefined }),
      };
    });
    return units.some((unit, index) => unit !== line.units[index])
      ? { ...line, units }
      : line;
  });
  return changed ? next : lines;
}

/** The section a line sits in: the nearest section start at or above it. */
export function sectionStart(lines: CreatorLine[], index: number) {
  for (let at = index; at >= 0; at--) if (lines[at]?.part) return at;
  return -1;
}

/**
 * Names the section starting at a line, or starts one there that keeps the
 * singers of the section it splits off from. No name removes the section,
 * so its lines join the one above.
 */
export function setSection(
  lines: CreatorLine[],
  index: number,
  part?: string,
): CreatorLine[] {
  const line = lines[index];
  if (!line) return lines;
  const name = normalizeSongPart(part?.trim() ?? "");
  if (!name) {
    if (!line.part) return lines;
    const { part: _part, singer: _singer, ...rest } = line;
    return lines.map((each, at) => (at === index ? rest : each));
  }
  const from = sectionStart(lines, index);
  const singer = line.part ? line.singer : lines[from]?.singer;
  return lines.map((each, at) =>
    at === index
      ? { ...each, part: name, ...(singer ? { singer } : {}) }
      : each,
  );
}

/** Sets who sings the section starting at a line; blank clears it. */
export function setSectionSinger(
  lines: CreatorLine[],
  index: number,
  singer: string,
): CreatorLine[] {
  const line = lines[index];
  if (!line?.part) return lines;
  const name = singer.trim();
  if ((line.singer ?? "") === name) return lines;
  const { singer: _singer, ...rest } = line;
  return lines.map((each, at) =>
    at === index ? (name ? { ...rest, singer: name } : rest) : each,
  );
}

/** One past the last line of the section starting at a line. */
export function sectionEnd(lines: CreatorLine[], index: number) {
  let end = index + 1;
  while (end < lines.length && !lines[end].part) end++;
  return end;
}

/**
 * Sets a section's singers from the boxes of the section dialog. A renamed
 * box carries its lines and words with it; lines of a removed singer go back
 * to the first, and the first singer's lines stay implicit.
 */
export function setSectionSingers(
  lines: CreatorLine[],
  index: number,
  entries: readonly { original?: string; name: string }[],
): CreatorLine[] {
  const line = lines[index];
  if (!line?.part) return lines;
  const previous = voicesOf(line.singer ?? "");
  const renamed = new Map<string, string>();
  const names: string[] = [];
  for (const entry of entries) {
    const name = artistNames(entry.name).join(" & ");
    if (!name) continue;
    if (entry.original) renamed.set(entry.original, name);
    if (!names.includes(name)) names.push(name);
  }
  if (
    names.length === previous.length &&
    previous.every((name, at) => name === names[at] && renamed.get(name) === name)
  )
    return lines;
  const singer = singerList(names) || undefined;
  const together = togetherOf(previous);
  const resolve = (name: string) =>
    renamed.get(name) ??
    (names.includes(name)
      ? name
      : name === together
        ? togetherOf(names)
        : undefined);
  const next = lines.slice();
  const end = sectionEnd(lines, index);
  for (let at = index; at < end; at++) {
    const current = lines[at];
    const voice = resolve(current.sungBy ?? previous[0] ?? "") ?? names[0];
    const units = current.units.map((unit) => {
      if (!unit.sungBy) return unit;
      const own = resolve(unit.sungBy);
      const { sungBy: _, ...rest } = unit;
      return own && own !== voice ? { ...rest, sungBy: own } : rest;
    });
    const { sungBy: _sung, singer: _singer, ...rest } = current;
    next[at] = {
      ...rest,
      ...(at === index && singer ? { singer } : {}),
      ...(at !== index && current.singer ? { singer: current.singer } : {}),
      ...(voice && voice !== names[0] ? { sungBy: voice } : {}),
      units,
    };
  }
  return next;
}

/** The voices the section around a line names; empty when it names fewer than two. */
export function sectionVoices(lines: CreatorLine[], index: number): string[] {
  for (let at = index; at >= 0; at--) {
    const line = lines[at];
    if (line?.part) {
      const voices = line.singer ? voicesOf(line.singer) : [];
      return voices.length > 1 ? voices : [];
    }
  }
  return [];
}

/** Which voice sings a line, by its place in the section's list (0 is the first). */
export function lineVoice(lines: CreatorLine[], index: number) {
  const voices = sectionVoices(lines, index);
  const sungBy = lines[index]?.sungBy;
  if (sungBy && sungBy === togetherOf(voices)) return TOGETHER;
  const at = voices.indexOf(sungBy ?? "");
  return voices.length ? Math.max(0, at) : -1;
}

/** Which voice sings a word, or -1 when it follows its line. */
export function unitVoice(lines: CreatorLine[], at: Cursor) {
  const voices = sectionVoices(lines, at.line);
  const sungBy = lines[at.line]?.units[at.unit]?.sungBy;
  if (sungBy && sungBy === togetherOf(voices)) return TOGETHER;
  return sungBy ? voices.indexOf(sungBy) : -1;
}

/** Every artist a section lists on their own, singing at once ("A & B"),
 *  when the section names no voice that joins them all. Lines and words can
 *  take it without the heading listing it. */
export function togetherOf(voices: string[]) {
  const solo = voices.filter((voice) => artistNames(voice).length === 1);
  if (solo.length < 2) return;
  const all = new Set(solo.map((voice) => voice.toLowerCase()));
  const listed = voices.some((voice) => {
    const names = artistNames(voice).map((name) => name.toLowerCase());
    return names.length === all.size && names.every((name) => all.has(name));
  });
  return listed ? undefined : solo.join(" & ");
}

export const togetherVoice = (lines: CreatorLine[], index: number) =>
  togetherOf(sectionVoices(lines, index));

/** `lineVoice` and `unitVoice` for the section's artists sung together. */
export const TOGETHER = -2;

/** Sets who sings each of these lines; the first voice clears it. */
export function setLineVoice(
  lines: CreatorLine[],
  indexes: Iterable<number>,
  voice: string,
): CreatorLine[] {
  const chosen = new Set(indexes);
  return lines.map((line, index) => {
    if (!chosen.has(index)) return line;
    const voices = sectionVoices(lines, index);
    const { sungBy: _, ...rest } = line;
    return voice === voices[0] ? rest : { ...rest, sungBy: voice };
  });
}

/** Sets who sings these words; their line's own voice clears it. */
export function setUnitVoice(
  lines: CreatorLine[],
  cursors: Cursor[],
  voice: string,
): CreatorLine[] {
  return lines.map((line, index) => {
    const here = cursors.filter((at) => at.line === index);
    if (!here.length) return line;
    const lineVoice = line.sungBy ?? sectionVoices(lines, index)[0];
    return {
      ...line,
      units: line.units.map((unit, at) => {
        if (!here.some((cursor) => cursor.unit === at)) return unit;
        const { sungBy: _, ...rest } = unit;
        return voice === lineVoice ? rest : { ...rest, sungBy: voice };
      }),
    };
  });
}

/** Unique solo artist names known for this song (track artists + any named in sections). */
export function songArtists(
  lines: CreatorLine[],
  trackArtists: readonly string[] = [],
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  const add = (raw: string) => {
    const name = raw.trim();
    if (!name) return;
    const key = name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(name);
  };
  for (const artist of trackArtists) add(artist);
  for (const line of lines) {
    if (!line.part || !line.singer) continue;
    for (const voice of voicesOf(line.singer)) {
      for (const name of artistNames(voice)) add(name);
    }
  }
  return result;
}

export const sameVoiceSet = (a: string, b: string) => {
  const left = artistNames(a)
    .map((name) => name.toLowerCase())
    .sort();
  const right = artistNames(b)
    .map((name) => name.toLowerCase())
    .sort();
  return (
    left.length === right.length &&
    left.every((name, index) => name === right[index])
  );
};

/** Multi-artist combinations already used anywhere in the song (sections, lines or words). */
export function songCombinedVoices(lines: CreatorLine[]): string[] {
  const result: string[] = [];
  const add = (raw?: string) => {
    const clean = raw?.trim();
    if (!clean) return;
    const names = artistNames(clean);
    if (names.length < 2) return;
    const label = names.join(" & ");
    if (result.some((existing) => sameVoiceSet(existing, label))) return;
    result.push(label);
  };
  let secVoices: string[] = [];
  for (const line of lines) {
    if (line.part) {
      secVoices = line.singer ? voicesOf(line.singer) : [];
      for (const voice of secVoices) {
        if (artistNames(voice).length > 1) add(voice);
      }
      if (line.singer && !line.singer.includes(",") && secVoices.length >= 2) {
        add(togetherOf(secVoices));
      }
    }
    const activeLine = validSectionVoice(secVoices, line.sungBy);
    if (activeLine) add(activeLine);
    for (const unit of line.units) {
      const activeUnit = validSectionVoice(secVoices, unit.sungBy);
      if (activeUnit) add(activeUnit);
    }
  }
  return result;
}


function sectionUsesVoice(
  lines: CreatorLine[],
  secIdx: number,
  voice: string,
): boolean {
  for (let at = secIdx; at < lines.length; at++) {
    if (at > secIdx && lines[at].part) break;
    const entry = lines[at];
    if (entry.sungBy === voice) return true;
    if (entry.units.some((unit) => unit.sungBy === voice)) return true;
  }
  return false;
}

function ensureSectionVoice(
  lines: CreatorLine[],
  index: number,
  voice: string,
): { lines: CreatorLine[]; voice: string } {
  const secIdx = sectionStart(lines, index);
  const clean = voice.trim();
  if (secIdx < 0 || !clean) return { lines, voice: clean };
  const secLine = lines[secIdx];
  const existing = secLine.singer ? voicesOf(secLine.singer) : [];
  const exact = existing.find((each) => sameVoiceSet(each, clean));
  if (exact) return { lines, voice: exact };
  const existingTogether = togetherOf(existing);
  if (existingTogether && sameVoiceSet(existingTogether, clean)) {
    return { lines, voice: existingTogether };
  }

  const members = artistNames(clean);
  if (!members.length) return { lines, voice: clean };

  let nextVoices: string[];
  let resolved = clean;
  if (members.length === 1) {
    nextVoices = [...existing, members[0]];
    resolved = members[0];
  } else {
    const missing = members.filter(
      (name) =>
        !existing.some((each) => each.toLowerCase() === name.toLowerCase()),
    );
    const expanded = [...existing, ...missing];
    const expandedTogether = togetherOf(expanded);
    if (expandedTogether && sameVoiceSet(expandedTogether, clean)) {
      nextVoices = expanded;
      resolved = expandedTogether;
    } else {
      const groupName = members.join(" & ");
      nextVoices = [...existing, groupName];
      resolved = groupName;
    }
  }

  // Keep an implicit together voice explicit if adding a singer changes togetherOf.
  if (
    existingTogether &&
    sectionUsesVoice(lines, secIdx, existingTogether) &&
    togetherOf(nextVoices) !== existingTogether &&
    !nextVoices.some((each) => sameVoiceSet(each, existingTogether))
  ) {
    nextVoices = [...nextVoices, existingTogether];
  }

  return {
    lines: setSectionSinger(lines, secIdx, singerList(nextVoices)),
    voice: resolved,
  };
}

function combineVoice(current: string | undefined, added: string): string {
  const base = current ? artistNames(current) : [];
  const extras = artistNames(added).filter(
    (name) => !base.some((each) => each.toLowerCase() === name.toLowerCase()),
  );
  return [...base, ...extras].join(" & ");
}

function validSectionVoice(
  voices: string[],
  sungBy?: string,
): string | undefined {
  if (!sungBy || voices.length <= 1) return undefined;
  if (voices.includes(sungBy) || sungBy === togetherOf(voices)) return sungBy;
  return undefined;
}

/** The active singer name for a line, ignoring stale overrides from earlier edits. */
export function lineSinger(
  lines: CreatorLine[],
  index: number,
): string | undefined {
  const secIdx = sectionStart(lines, index);
  if (secIdx < 0) return undefined;
  const secVoices = lines[secIdx].singer ? voicesOf(lines[secIdx].singer!) : [];
  return validSectionVoice(secVoices, lines[index]?.sungBy) ?? secVoices[0];
}

/** The active singer name for a word, falling back to its line. */
export function unitSinger(
  lines: CreatorLine[],
  at: Cursor,
): string | undefined {
  const secIdx = sectionStart(lines, at.line);
  if (secIdx < 0) return undefined;
  const secVoices = lines[secIdx].singer ? voicesOf(lines[secIdx].singer!) : [];
  return (
    validSectionVoice(secVoices, lines[at.line]?.units[at.unit]?.sungBy) ??
    lineSinger(lines, at.line)
  );
}

/** Assigns an artist to one or more lines, adding them to each line's section if needed. */
export function assignLineArtist(
  lines: CreatorLine[],
  indexes: Iterable<number>,
  artist: string,
  together = false,
): CreatorLine[] {
  const clean = artist.trim();
  if (!clean) return lines;
  const targets = [...new Set(indexes)].sort((a, b) => a - b);
  let next = lines;
  for (const index of targets) {
    const secIdx = sectionStart(next, index);
    if (secIdx < 0) continue;
    const currentSinger = lineSinger(next, index);
    const targetVoice = together ? combineVoice(currentSinger, clean) : clean;
    const ensured = ensureSectionVoice(next, index, targetVoice);
    next = ensured.lines;
    if (sectionVoices(next, index).length > 1) {
      next = setLineVoice(next, [index], ensured.voice);
    } else if (next[index].sungBy) {
      const { sungBy: _, ...rest } = next[index];
      next = next.map((line, at) => (at === index ? rest : line));
    }
  }
  return next;
}

/** Assigns an artist to one or more words, adding them to the section if needed. */
export function assignUnitArtist(
  lines: CreatorLine[],
  cursors: Cursor[],
  artist: string,
  together = false,
): CreatorLine[] {
  const clean = artist.trim();
  if (!clean) return lines;
  let next = lines;
  for (const at of cursors) {
    const secIdx = sectionStart(next, at.line);
    if (secIdx < 0) continue;
    const line = next[at.line];
    const unit = line?.units[at.unit];
    if (!unit) continue;
    const currentSinger = unitSinger(next, at);
    const targetVoice = together ? combineVoice(currentSinger, clean) : clean;
    const ensured = ensureSectionVoice(next, at.line, targetVoice);
    next = ensured.lines;
    if (sectionVoices(next, at.line).length > 1) {
      next = setUnitVoice(next, [at], ensured.voice);
    }
  }
  return next;
}

export const DEFAULT_PRIMARY_SHARE = 40;

/** The draft's songwriters; undefined when its details name no such field. */
export function songwriterNames(entries: MetaEntry[]) {
  const writers = entries.filter((entry) => entry.key === "songwriters");
  return writers.length
    ? writers
        .flatMap((entry) => entry.values)
        .map((name) => name.trim())
        .filter(Boolean)
    : undefined;
}

/** Whether a new draft still needs Genius's sections. Line-synced sources
 *  often name the sections but not who sings them. */
export function wantsSections(lines: CreatorLine[], artists: number) {
  if (!lines.some((line) => line.part)) return true;
  return artists > 1 && !lines.some((line) => line.singer);
}

/**
 * Who sings each section of a draft that already has its headings and
 * timings, taken from `aligned`, the same lines with Genius's sections. The
 * draft's own headings stay; one Genius doesn't confirm gets no singer.
 */
export function fillSectionSingers(
  lines: CreatorLine[],
  aligned: CreatorLine[],
): CreatorLine[] {
  if (aligned.length !== lines.length) return lines;
  const next = [...lines];
  let changed = false;
  for (let start = 0, end; start < lines.length; start = end) {
    end = sectionEnd(lines, start);
    if (!lines[start].part || lines[start].singer || !aligned[start].part)
      continue;
    const names = new Set<string>();
    for (let line = start; line < end; line++)
      aligned[line].units.forEach((_, unit) => {
        const name = unitSinger(aligned, { line, unit });
        if (name) names.add(name);
      });
    if (!names.size) continue;
    changed = true;
    const [first] = names;
    for (let at = start; at < end; at++) {
      const line = lines[at];
      if (line.sungBy || !line.units.length) continue;
      const voice = lineSinger(aligned, at);
      if (!voice) continue;
      next[at] = {
        ...line,
        ...(voice !== first && { sungBy: voice }),
        units: line.units.map((unit, index) => {
          const own = unitSinger(aligned, { line: at, unit: index });
          return own && own !== voice && !unit.sungBy
            ? { ...unit, sungBy: own }
            : unit;
        }),
      };
    }
    next[start] = { ...next[start], singer: singerList([...names]) };
  }
  return changed ? next : lines;
}

const singerKey = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
// Nicknames that can't be recovered from spelling alone. Only match credited artists.
const singerAliases = new Map([["numi", "nihmune"]]);

/** Genius's short singer names as the song credits them, with lines changing
 *  sides when the lead singer does. */
export function duetsFromSingers(lines: CreatorLine[], artists: readonly { name: string }[], suggest: boolean, primaryShare: number): CreatorLine[] {
  if (!artists.length) return lines;
  const credits = artists.map(({ name }, rank) => ({
    name, rank, key: singerKey(name), parts: name.split(/[^\p{L}\p{N}]+/u).map(singerKey),
  }));
  const match = (name: string) => {
    const key = singerKey(name);
    if (!key) return;
    const exact = credits.find(artist => artist.name.toLowerCase() === name.toLowerCase());
    if (exact) return exact;
    const normalized = credits.filter(artist => artist.key === key);
    if (normalized.length) return normalized.length === 1 ? normalized[0] : undefined;
    const alias = singerAliases.get(key);
    if (alias) {
      const credited = credits.find(artist => artist.key === alias);
      if (credited) return credited;
    }
    // Require a unique complete name fragment, e.g. Bao or Neuro, never "Ann" in "Joanne".
    if (key.length < 3 || ["the", "all", "both", "and"].includes(key)) return;
    const candidates = credits.filter(artist => artist.parts.includes(key));
    return candidates.length === 1 ? candidates[0] : undefined;
  };
  type Voice = { name: string; rank: number };
  const resolved = new Map<string, Voice>();
  const resolve = (raw: string) => {
    const cached = resolved.get(raw);
    if (cached) return cached;
    const members = artistNames(raw).map(name => match(name) ?? { name, rank: Infinity });
    if (suggest) members.sort((a, b) => a.rank - b.rank);
    const voice = {
      name: [...new Set(members.map(member => member.name))].join(" & ") || raw,
      rank: members[0]?.rank ?? Infinity,
    };
    resolved.set(raw, voice);
    return voice;
  };
  let originalLead: Voice | undefined;
  let lead: Voice | undefined;
  const leads: { index: number; name: string; primary: boolean; opposite: boolean }[] = [];
  const tagged = lines.map((line, index) => {
    let singer = line.singer;
    if (line.part) {
      const voices = voicesOf(singer ?? "").map(resolve);
      originalLead = voices[0];
      if (suggest) voices.sort((a, b) => a.rank - b.rank);
      lead = voices[0];
      const names = [...new Set(voices.map(voice => voice.name))];
      if (names.length) singer = singerList(names);
    }
    // Genius styling refers to the original order. Keep implicit vocals attached
    // to their singer even if Spotify orders the voices differently.
    const voice = line.sungBy ? resolve(line.sungBy) : originalLead;
    const sungBy = !line.sungBy && voice?.name === lead?.name ? undefined : voice?.name;
    if (suggest && voice && !line.background && line.units.length) {
      leads.push({ index, name: voice.name.toLowerCase(), primary: voice.rank === 0, opposite: false });
    }
    const units = line.units.some(unit => unit.sungBy) ? line.units.map(unit => {
      if (!unit.sungBy) return unit;
      const name = resolve(unit.sungBy).name;
      return name === unit.sungBy ? unit : { ...unit, sungBy: name };
    }) : line.units;
    return singer === line.singer && sungBy === line.sungBy && units === line.units
      ? line
      : {
          ...line,
          ...(singer !== line.singer && { singer }),
          ...(sungBy !== line.sungBy && { sungBy }),
          units,
        };
  });
  if (!leads.length) return tagged;

  // Count named lead lines only. When the first credit has a small part,
  // anchor the most frequent singer instead. Ties follow first appearance.
  const primaryLines = leads.filter(lead => lead.primary).length;
  if (primaryLines * 100 < primaryShare * leads.length) {
    const counts = new Map<string, number>();
    for (const { name } of leads) counts.set(name, (counts.get(name) ?? 0) + 1);
    let main = leads[0].name;
    for (const [name, count] of counts) if (count > counts.get(main)!) main = name;
    for (const lead of leads) lead.primary = lead.name === main;
  }
  // Work outward from the main singer so guest intros alternate into it.
  const anchor = Math.max(0, leads.findIndex(lead => lead.primary));
  for (const step of [-1, 1]) {
    for (let i = anchor + step; i >= 0 && i < leads.length; i += step) {
      const previous = leads[i - step];
      const current = leads[i];
      current.opposite = !current.primary &&
        (current.name === previous.name ? previous.opposite : !previous.opposite);
    }
  }
  for (const { index, opposite } of leads) {
    if (tagged[index].opposite !== opposite) tagged[index] = { ...tagged[index], opposite };
  }

  // Match the preview's lead/background pairing without changing who sings each part.
  let side = tagged.find(line => !line.background && line.units.length)?.opposite ?? false;
  return tagged.map(line => {
    if (!line.background && line.units.length) side = line.opposite;
    return line.background && line.opposite !== side ? { ...line, opposite: side } : line;
  });
}

const sameRoles = (a: CreatorLine, b: CreatorLine) =>
  a.part === b.part &&
  a.singer === b.singer &&
  a.sungBy === b.sungBy &&
  a.background === b.background &&
  a.opposite === b.opposite &&
  a.translation === b.translation &&
  a.romanization === b.romanization;

/** The same words sung by the same voices, whatever their timing. */
export const onlyTimingDiffers = (before: CreatorLine[], after: CreatorLine[]) =>
  before === after ||
  (before.length === after.length &&
    before.every((line, index) => {
      const other = after[index];
      return (
        line === other ||
        (sameRoles(line, other) &&
          line.units.length === other.units.length &&
          line.units.every(
            (unit, at) =>
              unit.text === other.units[at].text &&
              unit.joined === other.units[at].joined &&
              unit.sungBy === other.units[at].sungBy &&
              unit.roman === other.units[at].roman,
          ))
      );
    }));

/** `placed`, worked out on older timings, with the timings `latest` has now.
 *  Undefined when its words no longer pair up one to one. */
export function withLatestTimings(
  placed: CreatorLine[],
  latest: CreatorLine[],
): CreatorLine[] | undefined {
  const units = latest.flatMap((line) => line.units);
  if (
    latest.some((line) => line.lineTiming) ||
    placed.some((line) => line.lineTiming)
  )
    return;
  let at = 0;
  const next = placed.map((line) => ({
    ...line,
    units: line.units.map((unit) => {
      const timed = units[at++];
      if (timed?.text !== unit.text) at = Infinity;
      const { sungBy: _, ...rest } = timed ?? unit;
      return unit.sungBy ? { ...rest, sungBy: unit.sungBy } : rest;
    }),
  }));
  return at === units.length ? next : undefined;
}
