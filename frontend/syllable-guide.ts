import { rpc } from "./bridge";
// Offline snapshot from Lyssna Lyrics (lyssna-lyrics-api guide d81d7b77fc6177da).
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
  };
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
};

function pattern({ source, flags }: Pattern) {
  if (typeof source !== "string" || !source || !/^[iu]*$/.test(flags))
    throw new Error("Invalid syllable pattern");
  return new RegExp(source, flags);
}

export function installGuide(data: GuideData) {
  const { rules, speech, version } = data;
  if (
    data.format !== 1 ||
    data.language !== "en" ||
    !version ||
    speech.engine !== "compromise-speech" ||
    speech.version !== "0.2.0" ||
    ![rules.initials_max_letters, rules.min_piece_ms, rules.min_split_ms].every(
      (n) => Number.isInteger(n) && n > 0,
    ) ||
    !Number.isFinite(rules.hyphen_bonus) ||
    !rules.fallbacks.every(
      (f) => typeof f.suffix === "string" && typeof f.replace === "string",
    )
  )
    return false;
  const dictionary = new Map(Object.entries(data.dictionary));
  if (!dictionary.size) return false;
  for (const value of dictionary.values()) {
    if (
      value !== 0 &&
      !(Array.isArray(value) ? value : [value]).every(
        (n) => Number.isInteger(n) && n > 0,
      )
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
