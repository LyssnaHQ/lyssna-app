import { rpc } from "./bridge";
// Offline snapshot of GET /v1/capitals/en. Corrections belong on the API.
import bootstrap from "./capital-guide.en.json?raw";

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

function compile(guide: GuideData) {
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

const key = "lyssna.capitals.en";
let active: ReturnType<typeof compile> | undefined;
let etag = "";

export function capitalGuide() {
  if (!active) {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "null");
      if (saved) {
        active = compile(saved.data);
        etag = saved.etag;
      }
    } catch {
      /* Fall back to the snapshot. */
    }
    active ??= compile(JSON.parse(bootstrap));
  }
  return active;
}

let refreshed = false;
/** Fetches a newer guide once per run. */
export async function refreshCapitals() {
  if (refreshed) return;
  refreshed = true;
  capitalGuide();
  try {
    const result = await rpc<[string, string] | null>("lyssna_capitals", {
      etag: etag || null,
    });
    if (!result) return;
    const data = JSON.parse(result[1]);
    active = compile(data);
    etag = result[0];
    localStorage.setItem(key, JSON.stringify({ etag, data }));
  } catch {
    /* Keep the last working guide. */
  }
}
