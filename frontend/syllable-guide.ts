import { cachedGuide } from "./cached-guide";

type Entry = number | number[];
type Pattern = { source: string; flags: string };
interface GuideData {
  format: number;
  language: string;
  version: string;
  speech: { engine: string; version: string };
  dictionary: Record<string, Entry>;
  rules: {
    single_sound: Pattern;
    consonant_initials: Pattern;
    not_initials: Pattern;
    ing_suffix: Pattern;
    initials_max_letters: number;
    fallbacks: { suffix: string; replace: string }[];
    min_piece_ms: number;
    min_split_ms: number;
    hyphen_bonus: number;
    ing_shift_ms?: number;
    alignment_tolerance_chars?: number;
  };
  count?: number;
}

// Before the first download, speech and personal splits still work.
const EMPTY = {
  version: "",
  dictionary: new Map<string, Entry>(),
  singleSound: /(?!)/,
  initials: /^[B-DF-HJ-NP-TV-XZ]{2,6}$/,
  notInitials: /(?!)/,
  ingSuffix: /^in(?:gs?|['’])\p{P}*$/iu,
  maxLetters: 8,
  fallbacks: [] as GuideData["rules"]["fallbacks"],
  minPiece: 120,
  minSplit: 240,
  hyphenBonus: 2,
  ingShift: 50,
  alignTolerance: 1,
};

function pattern({ source, flags }: Pattern) {
  if (typeof source !== "string" || !source || !/^[iu]*$/.test(flags))
    throw new Error("Invalid syllable pattern");
  return new RegExp(source, flags);
}

function compile(data: GuideData): typeof EMPTY {
  const { rules, speech, version } = data;
  // Guides from before these limits shipped use the old fixed ones.
  const { ing_shift_ms = 50, alignment_tolerance_chars = 1 } = rules;
  if (
    data.format !== 1 ||
    data.language !== "en" ||
    !version ||
    speech.engine !== "compromise-speech" ||
    speech.version !== "0.2.0" ||
    ![rules.initials_max_letters, rules.min_piece_ms, rules.min_split_ms].every(
      (n) => Number.isInteger(n) && n > 0,
    ) ||
    ![ing_shift_ms, alignment_tolerance_chars].every(
      (n) => Number.isInteger(n) && n >= 0,
    ) ||
    !Number.isFinite(rules.hyphen_bonus) ||
    !rules.fallbacks.every(
      (f) => typeof f.suffix === "string" && typeof f.replace === "string",
    )
  )
    throw new Error("Unsupported syllable guide");
  const dictionary = new Map(Object.entries(data.dictionary));
  if (
    !dictionary.size ||
    (data.count !== undefined && data.count !== dictionary.size)
  )
    throw new Error("Unsupported syllable guide");
  for (const [word, value] of dictionary) {
    if (value === 0) continue;
    const lengths = Array.isArray(value) ? value : [value];
    if (
      !lengths.length ||
      !lengths.every((n) => Number.isInteger(n) && n > 0) ||
      lengths.reduce((sum, n) => sum + n, 0) >= word.length
    )
      throw new Error("Invalid syllable entry");
  }
  return {
    version,
    dictionary,
    singleSound: pattern(rules.single_sound),
    initials: pattern(rules.consonant_initials),
    notInitials: pattern(rules.not_initials),
    ingSuffix: pattern(rules.ing_suffix),
    maxLetters: rules.initials_max_letters,
    fallbacks: rules.fallbacks,
    minPiece: rules.min_piece_ms,
    minSplit: rules.min_split_ms,
    hyphenBonus: rules.hyphen_bonus,
    ingShift: ing_shift_ms,
    alignTolerance: alignment_tolerance_chars,
  };
}

export const {
  get: syllableGuide,
  install: installGuide,
  refresh: refreshGuide,
  subscribe: subscribeGuide,
} = cachedGuide("lyssna_syllables", "lyssna.syllables.en", EMPTY, compile);
