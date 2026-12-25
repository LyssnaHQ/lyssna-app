import { cachedGuide } from "./cached-guide";

interface GuideData {
  format: number;
  language: string;
  version: string;
  count: number;
  terms: Record<string, string>;
  ambiguous: Record<string, string>;
  rules: {
    token: { source: string; flags: string };
    normalize: string;
    apostrophes: string;
    possessives: string[];
    max_words: number;
  };
}

// Before the first download, sentences still get their capitals; names don't.
const EMPTY = {
  version: "",
  terms: {} as Record<string, string>,
  ambiguous: {} as Record<string, string>,
  pattern: /[\p{L}\p{N}][\p{L}\p{M}\p{N}'’]*/gu,
  fold: (text: string) => text.toLowerCase().replace(/[‘’]/g, "'"),
  apostrophes: "'’",
  possessives: [] as string[],
  maxWords: 1,
};
Object.setPrototypeOf(EMPTY.terms, null);
Object.setPrototypeOf(EMPTY.ambiguous, null);

function compile(guide: GuideData): typeof EMPTY {
  const { version, terms, ambiguous, rules } = guide;
  const { token, normalize, apostrophes, possessives, max_words } = rules;
  if (
    guide.format !== 1 ||
    guide.language !== "en" ||
    typeof version !== "string" ||
    !version ||
    normalize !== "NFC" ||
    typeof token.source !== "string" ||
    !token.source ||
    token.source.length > 2048 ||
    token.flags !== "u" ||
    typeof apostrophes !== "string" ||
    !Number.isInteger(max_words) ||
    max_words < 1 ||
    max_words > 32 ||
    !Array.isArray(possessives) ||
    !possessives.every((text) => typeof text === "string" && text) ||
    !guide.count ||
    Object.keys(terms).length + Object.keys(ambiguous).length !== guide.count
  )
    throw new Error("Unsupported capitalization guide");
  for (const map of [terms, ambiguous]) {
    if (!Object.values(map).every((text) => typeof text === "string" && text))
      throw new Error("Invalid capitalization entries");
    // Lyrics can hold words such as "constructor".
    Object.setPrototypeOf(map, null);
  }
  return {
    version,
    terms,
    ambiguous,
    pattern: new RegExp(token.source, "gu"),
    fold: (text: string) =>
      text
        .normalize("NFC")
        .toLowerCase()
        .replace(/./gu, (ch) => (apostrophes.includes(ch) ? "'" : ch)),
    apostrophes,
    possessives,
    maxWords: max_words,
  };
}

export const {
  get: capitalGuide,
  install: installCapitals,
  refresh: refreshCapitals,
  subscribe: subscribeCapitals,
} = cachedGuide("lyssna_capitals", "lyssna.capitals.en", EMPTY, compile);
