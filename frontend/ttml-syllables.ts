// English syllable splitting reimplemented from spicylyrics/ttml-tool
// (AGPL-3.0): its dictionary, a speech-based fallback, and remembered splits.
import nlp from "compromise/tokenize";
import nlpSpeech from "compromise-speech";
import { syllableGuide } from "./syllable-guide";

const speech = nlp.extend(nlpSpeech as never);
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

function speechSplit(word: string): string[] {
  const syllables = (speech(word).syllables() as string[][]).flat();
  if (syllables.length <= 1) return [word];
  let offset = 0;
  const spans = syllables.map((syllable) => {
    const match = word
      .slice(offset)
      .toLowerCase()
      .indexOf(syllable.toLowerCase());
    const begin = offset;
    offset = offset + Math.max(0, match) + syllable.length;
    return { begin, end: offset };
  });
  spans.forEach((span, index) => {
    const next = spans[index + 1];
    if (!next) {
      span.end = word.length;
      return;
    }
    span.end = next.begin;
    // Keep an apostrophe with the syllable after it: "don|'t" not "don'|t".
    if (/[’']/.test(word.charAt(span.end - 1))) {
      span.end--;
      next.begin--;
    }
  });
  const parts = spans
    .map(({ begin, end }) => word.slice(begin, end))
    .filter(Boolean);
  const merged: string[] = [];
  for (const part of parts) {
    if (/^[’'](?:s|re|ve|ll|d|m|t)$/i.test(part) && merged.length)
      merged[merged.length - 1] += part;
    else merged.push(part);
  }
  return merged;
}

/** The shared dictionary writes every apostrophe straight. */
export const sharedWord = (word: string) =>
  word.toLowerCase().replace(/[‘’]/g, "'");

function dictionarySplit(word: string): string[] | null {
  const key = sharedWord(word);
  if (syllableGuide().singleSound.test(key)) return [word];
  const dictionary = syllableGuide().dictionary;
  let entry = dictionary.get(key);
  for (const { suffix, replace } of syllableGuide().fallbacks) {
    if (entry !== undefined) break;
    if (key.endsWith(suffix))
      entry = dictionary.get(key.slice(0, -suffix.length) + replace);
  }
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

export type LearnedSplits = Record<string, number[]>;
export const SPLITS_KEY = "lyssna.ttml-splits";

export function readLearnedSplits(): LearnedSplits {
  try {
    return JSON.parse(localStorage.getItem(SPLITS_KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

export const learnedKey = (text: string) =>
  core(text).word.normalize("NFC").toLowerCase();

// Speech guesses are weaker than saved or dictionary splits. Only take
// consonants back onto a vowel-led syllable when the suggested beats agree.
function speechCorrection(
  text: string,
  word: string,
  start: number,
  parts: string[],
) {
  if (!/^[a-z]+$/i.test(word)) return;
  const current = boundariesFromParts(parts);
  const vowel = (at: number) => /^[aeiou]$/i.test(word.charAt(at - start));
  if (!current.some(vowel)) return;
  const suggested = syllableSplit(word).map((at) => start + at);
  if (suggested.length !== current.length) return;
  let improved = false;
  for (const [i, at] of current.entries()) {
    const next = suggested[i];
    if (next === at) continue;
    if (
      !vowel(at) ||
      next >= at ||
      !/^[b-df-hj-np-tv-xz]+$/i.test(word.slice(next - start, at - start))
    )
      return;
    improved = true;
  }
  if (improved) return cutAt(text, suggested);
}

/** Keep existing beats except for single-sound ad-libs. A missing rule
 * permits the editor's legacy -ing fix. */
export function correctedSplit(
  parts: string[],
  learned: LearnedSplits,
): string[] | undefined {
  const text = parts.join("");
  const { word, start, end } = core(text);
  const saved = learned[learnedKey(text)];
  if (!Array.isArray(saved) && syllableGuide().singleSound.test(word))
    return [text];
  const known = Array.isArray(saved) ? undefined : dictionarySplit(word);
  const rule = known ? boundariesFromParts(known) : saved;
  if (!Array.isArray(rule)) return speechCorrection(text, word, start, parts);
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

/** "mak|ing" as "ma|king", moving both edges the same small amount. */
export function correctIng(
  previous: Timing & { text: string },
  suffix: Timing & { text: string },
) {
  if (!syllableGuide().ingSuffix.test(suffix.text)) return;
  // Y at the end of an English stem usually carries the vowel sound.
  const consonant = /[b-df-hj-np-tv-xz]$/i.exec(previous.text)?.[0];
  const stem = previous.text.slice(0, -1);
  if (!consonant || !/[\p{L}\p{N}]/u.test(stem)) return;
  // The syllable before keeps some time of its own.
  const earliest = Math.max(0, (previous.start ?? -1) + 1);
  const firstEdge = Math.min(
    previous.end ?? Infinity,
    suffix.start ?? Infinity,
  );
  const shift = Math.max(
    0,
    Math.min(syllableGuide().ingShift, firstEdge - earliest),
  );
  return { stem, consonant, shift };
}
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
  learned: LearnedSplits,
  timing?: Timing,
): number[] {
  if (pieceLimit(timing) < 2) return [];
  const { start, end, word } = core(text);
  if (!word) return [];
  const remembered = learned[learnedKey(text)];
  const inner = Array.isArray(remembered)
    ? remembered.filter((at) => at > 0 && at < end - start)
    : HYPHENATED.test(word)
      ? hyphenSplit(word)
      : syllableSplit(word);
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

const HYPHENATED = /^[\p{L}\d’']+(?:-[\p{L}\d’']+)+$/u;

// Keep punctuation and plural endings with the preceding letter (O./G.'s).
// Capitals alone are ambiguous in lyrics, so only infer undotted initials
// for consonant clusters. Use the dictionary for OG, VIP, DNA, etc.
function initialCuts(word: string): number[] | undefined {
  const base = word.replace(/(?:\.?['’][sS]|(?<=[A-Z\d])s)$/, "");
  if (/^[a-z](?:\.[a-z])+$/i.test(base))
    return Array.from({ length: (base.length - 1) / 2 }, (_, i) => 2 * (i + 1));

  if (!/^[a-z\d]+$/i.test(base)) return;
  const letters = base.replace(/\d+/g, "");
  if (!letters.length || letters.length > syllableGuide().maxLetters) return;
  if (letters.length > 1) {
    const known = dictionarySplit(letters);
    if (known) {
      if (known.length !== letters.length) return;
    } else if (
      !syllableGuide().initials.test(letters) ||
      syllableGuide().notInitials.test(letters)
    ) {
      return;
    }
  }
  // One number group per beat, e.g. 24/K, M/P/3 and B/2/B.
  return boundariesFromParts(base.match(/\d+|[a-z]/gi) ?? []);
}

function syllableSplit(word: string) {
  if (!/[a-z]/i.test(word)) return [];
  const known = dictionarySplit(word);
  if (known) return boundariesFromParts(known);
  if (/[A-Z\d.]/.test(word)) {
    const initials = initialCuts(word);
    if (initials) return initials;
  }
  return /^[\p{L}’']+$/u.test(word)
    ? boundariesFromParts(speechSplit(word))
    : [];
}

/** After each hyphen, then within each part, so "twen-ty-one" falls out. */
function hyphenSplit(word: string) {
  const out: number[] = [];
  let at = 0;
  for (const part of word.split("-")) {
    if (at) out.push(at);
    out.push(...syllableSplit(part).map((inside) => inside + at));
    at += Array.from(part).length + 1;
  }
  return out;
}

/**
 * Split repeated sounds such as "Ooh-ooh-ooh" and "Woah-oh-oh" at their
 * hyphens, keeping each hyphen on the preceding syllable.
 */
export function repeatedPieces(text: string): string[] {
  const { chars, start, end, word } = core(text);
  if (!HYPHENATED.test(word)) return [text];
  const parts = word.split("-");
  const sound = parts[1].toLowerCase();
  const repeated =
    parts[0].toLowerCase() === sound ? parts.slice(1) : parts.slice(2);
  if (
    !repeated.length ||
    !repeated.every((part) => part.toLowerCase() === sound)
  )
    return [text];
  const pieces = parts.map((part, index) =>
    index < parts.length - 1 ? `${part}-` : part,
  );
  pieces[0] = chars.slice(0, start).join("") + pieces[0];
  pieces[pieces.length - 1] += chars.slice(end).join("");
  return pieces;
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
export function learnFrom(text: string, offsets: number[]) {
  const { start, end } = core(text);
  return {
    key: learnedKey(text),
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
