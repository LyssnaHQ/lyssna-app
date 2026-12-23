import { rpc } from "./bridge";
// Offline snapshot from Lyssna Lyrics (lyssna-lyrics-api guide 8584aa1e64bbe160).
// Dictionary derived from amll-dev/amll-editor via spicylyrics/ttml-tool (AGPL-3.0).
import bootstrap from "./syllable-guide.en.json?raw";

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
export let guide = {
  version: "",
  dictionary: new Map<string, Entry>(),
  singleSound: /(?!)/,
  initials: /(?!)/,
  notInitials: /(?!)/,
  ingSuffix: /(?!)/,
  maxLetters: 0,
  fallbacks: [] as GuideData["rules"]["fallbacks"],
  minPiece: 120,
  minSplit: 240,
  hyphenBonus: 0,
  ingShift: 50,
  alignTolerance: 1,
};

function pattern({ source, flags }: Pattern) {
  if (typeof source !== "string" || !source || !/^[iu]*$/.test(flags))
    throw new Error("Invalid syllable pattern");
  return new RegExp(source, flags);
}

export function installGuide(data: GuideData) {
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
    return false;
  const dictionary = new Map(Object.entries(data.dictionary));
  if (
    !dictionary.size ||
    (data.count !== undefined && data.count !== dictionary.size)
  )
    return false;
  for (const [word, value] of dictionary) {
    if (value === 0) continue;
    const lengths = Array.isArray(value) ? value : [value];
    if (
      !lengths.length ||
      !lengths.every((n) => Number.isInteger(n) && n > 0) ||
      lengths.reduce((sum, n) => sum + n, 0) >= word.length
    )
      return false;
  }
  guide = {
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
  return true;
}

installGuide(JSON.parse(bootstrap));

const key = "lyssna.syllables.en";
let etag = "";
let refreshing = false;
let cacheRead = false;
export async function refreshGuide(version?: string) {
  if (refreshing || (version && version === guide.version)) return;
  refreshing = true;
  if (!cacheRead) {
    cacheRead = true;
    try {
      const cached = JSON.parse(localStorage.getItem(key) ?? "null");
      if (cached && installGuide(cached.data)) etag = cached.etag;
    } catch {
      /* Ignore an unreadable cache. */
    }
  }
  try {
    const result = await rpc<[string, string] | null>("lyssna_syllables", {
      etag: etag || null,
    });
    if (!result) return;
    const data = JSON.parse(result[1]);
    if (!installGuide(data)) return;
    etag = result[0];
    localStorage.setItem(key, JSON.stringify({ etag, data }));
  } catch {
    // Offline, unsupported guide or storage full. Keep the last working guide.
  } finally {
    refreshing = false;
  }
}
