// Syllable splitting adapted from spicylyrics/ttml-tool (AGPL-3.0).
import { syllableGuide } from "./syllable-guide";

const EDGE = /^[\p{P}\p{S}]$/u;

function core(text: string) {
  const chars = Array.from(text);
  let start = 0;
  let end = chars.length;
  while (start < end && EDGE.test(chars[start])) start++;
  while (end > start && EDGE.test(chars[end - 1])) end--;
  return { chars, start, end, word: chars.slice(start, end).join("") };
}

/** Character offsets inside `text` where its syllables meet. */
function boundariesFromParts(parts: string[]): number[] {
  const out: number[] = [];
  let at = 0;
  for (const part of parts.slice(0, -1)) {
    at += Array.from(part).length;
    out.push(at);
  }
  return out;
}

/** The shared dictionary writes every apostrophe straight. */
export const sharedWord = (word: string) =>
  word.toLowerCase().replace(/[‘’]/g, "'");

function dictionarySplit(word: string): string[] | null {
  const key = sharedWord(word);
  const entry = syllableGuide().dictionary.get(key);
  if (entry === undefined) return null;
  const lengths = typeof entry === "number" ? [entry] : entry;
  const chars = Array.from(word);
  const parts: string[] = [];
  let start = 0;
  for (const length of lengths) {
    const end = start + length;
    if (end <= start || end >= chars.length) break;
    parts.push(chars.slice(start, end).join(""));
    start = end;
  }
  parts.push(chars.slice(start).join(""));
  return parts.filter(Boolean);
}

export const dictionaryKey = (text: string) =>
  core(text).word.normalize("NFC").toLowerCase();

export function correctedSplit(
  parts: string[],
): string[] | undefined {
  const text = parts.join("");
  const { word, start, end } = core(text);
  const known = dictionarySplit(word);
  if (!known) return undefined;
  const rule = boundariesFromParts(known);
  if (
    rule.some(
      (at, i) =>
        !Number.isInteger(at) || at <= (rule[i - 1] ?? 0) || at >= end - start,
    )
  )
    return parts;
  return recutSplit(
    parts,
    rule.map((at) => start + at),
  );
}

/** Align an existing performance to suggested cuts without inventing beats. */
export function recutSplit(parts: string[], cuts: number[]): string[] {
  const current = boundariesFromParts(parts);
  if (cuts.length < current.length || current.every((at) => cuts.includes(at)))
    return parts;
  const text = parts.join("");
  if (cuts.length === current.length) return cutAt(text, cuts);

  // A fast word can use a subset of the cuts. Keep valid boundaries and
  // move the others only if each has a unique nearest cut in the same order.
  const result: number[] = [];
  for (const at of current) {
    const distance = Math.min(...cuts.map((cut) => Math.abs(cut - at)));
    const nearest = cuts.filter((cut) => Math.abs(cut - at) === distance);
    if (nearest.length !== 1 || nearest[0] <= (result.at(-1) ?? 0))
      return parts;
    result.push(nearest[0]);
  }
  return cutAt(text, result);
}

type Timing = { start?: number; end?: number };

function pieceLimit(timing?: Timing) {
  if (timing?.start === undefined || timing.end === undefined) return Infinity;
  const duration = timing.end - timing.start;
  return duration < syllableGuide().minSplit
    ? 1
    : Math.floor(duration / syllableGuide().minPiece);
}

/** Choose existing boundaries near evenly spaced positions, ignoring
 * surrounding punctuation and reserving enough cuts for later pieces. */
export function fitSplitToTiming(
  text: string,
  offsets: number[],
  timing: Timing,
) {
  const pieces = pieceLimit(timing);
  if (pieces < 2) return [];
  if (pieces > offsets.length) return offsets;
  const { start, end, chars } = core(text);
  const kept: number[] = [];
  let next = 0;
  for (let i = 1; i < pieces; i++) {
    const target = start + ((end - start) * i) / pieces;
    const limit = offsets.length - (pieces - i);
    let best = next;
    let score = Infinity;
    for (let j = next; j <= limit; j++) {
      const at = offsets[j];
      const distance =
        Math.abs(at - target) -
        (chars[at - 1] === "-" ? syllableGuide().hyphenBonus : 0);
      if (distance < score) {
        best = j;
        score = distance;
      }
    }
    kept.push(offsets[best]);
    next = best + 1;
  }
  return kept;
}

/** Split offsets for `text`, counted in characters of the whole token. */
export function suggestSplit(
  text: string,
  timing?: Timing,
): number[] {
  if (pieceLimit(timing) < 2) return [];
  const { start, word } = core(text);
  const parts = word && dictionarySplit(word);
  if (!parts) return [];
  const inner = boundariesFromParts(parts);
  const offsets = inner.map((at) => at + start);
  return timing ? fitSplitToTiming(text, offsets, timing) : offsets;
}

/**
 * Lines a word's syllables up with the beats it already has, then splits
 * inside each beat. A letter may move over an edge; its timing stays.
 * Undefined when the beats don't fit the syllables or nothing was added.
 */
export function refineBeats(
  parts: string[],
  cuts: number[],
  timing: Timing[],
): string[][] | undefined {
  if (cuts.length < parts.length - 1) return;
  const current = boundariesFromParts(parts);
  if (cuts.length === current.length)
    return current.every((edge, index) => edge === cuts[index])
      ? parts.map((part) => [part])
      : undefined;
  // Each later beat keeps at least one syllable for itself.
  const edges: number[] = [];
  let next = 0;
  for (const [index, edge] of current.entries()) {
    const limit = cuts.length - (current.length - index);
    while (
      next < limit &&
      Math.abs(cuts[next + 1] - edge) < Math.abs(cuts[next] - edge)
    )
      next++;
    if (Math.abs(cuts[next] - edge) > syllableGuide().alignTolerance) return;
    edges.push(cuts[next++]);
  }
  const result = cutAt(parts.join(""), edges).map((text, index) => {
    const start = edges[index - 1] ?? 0;
    const end = edges[index] ?? Infinity;
    const inner = cuts
      .filter((at) => at > start && at < end)
      .map((at) => at - start);
    return cutAt(text, fitSplitToTiming(text, inner, timing[index]));
  });
  return result.some((group) => group.length > 1) ? result : undefined;
}

/** `text` cut at the given character offsets. */
export function cutAt(text: string, offsets: number[]): string[] {
  const chars = Array.from(text);
  const sorted = [...new Set(offsets)]
    .filter((at) => at > 0 && at < chars.length)
    .sort((a, b) => a - b);
  const parts: string[] = [];
  let start = 0;
  for (const end of [...sorted, chars.length]) {
    parts.push(chars.slice(start, end).join(""));
    start = end;
  }
  return parts;
}

/** Offsets relative to the word core, so "Hello?" and "hello" share a rule. */
export function dictionaryCuts(text: string, offsets: number[]) {
  const { start, end } = core(text);
  return {
    key: dictionaryKey(text),
    offsets: offsets
      .map((at) => at - start)
      .filter((at) => at > 0 && at < end - start)
      .sort((a, b) => a - b),
  };
}

// As in amll-ttml-tool's segmentation (GPL-3.0): Latin, Cyrillic and Greek
// stay whole words; Han, kana and Hangul split per character, and so does
// every other script. Lyssna splits by grapheme so Thai and Indic marks stay
// on their letter, keeps small kana and ー with their mora, and leans
// punctuation on its neighbour. Cursive scripts stay whole: split letters
// would render in their isolated forms.
const WORDLIKE =
  /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Nko}\p{Script=Mongolian}\d]/u;
const LETTER = /[\p{L}\p{N}]/u;
const MORA_TAIL =
  /^[ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶㇰ-ㇿーｧ-ｯｰ]$/u;
const OPENING = /^[([{<「『（【《〈〔｢“‘«‹¿¡]$/u;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function symbolPieces(text: string): string[] {
  const pieces: string[] = [];
  let run = "";
  let carry = "";
  const flush = () => {
    if (run) pieces.push(carry + run);
    else if (carry) pieces.push(carry);
    run = "";
    carry = "";
  };
  for (const { segment } of graphemes.segment(text)) {
    if (!LETTER.test(segment)) {
      if (OPENING.test(segment) && !run) carry += segment;
      else if (OPENING.test(segment)) {
        flush();
        carry = segment;
      } else if (run) run += segment;
      else if (pieces.length) pieces[pieces.length - 1] += segment;
      else carry += segment;
    } else if (WORDLIKE.test(segment)) {
      run += segment;
    } else if (MORA_TAIL.test(segment) && (run || pieces.length)) {
      if (run) run += segment;
      else pieces[pieces.length - 1] += segment;
    } else {
      if (run) flush();
      run = segment;
      flush();
    }
  }
  flush();
  return pieces.length ? pieces : [text];
}
