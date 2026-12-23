import { useEffect, useMemo, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { vocalEnd, wordGroups } from "./lyric-motion";
import type { Line, Lyrics, Settings, Word } from "./types";

export const translationModes = [
  ["off", "Off"],
  ["inline", "Inline"],
  ["replace", "Replace"],
] as const;
export type TranslationMode = (typeof translationModes)[number][0];

type TranslationSettings = Pick<
  Settings,
  "lyrics_translations" | "lyrics_translation_below" | "lyrics_translate"
>;

export function translationMode(
  settings: TranslationSettings,
): TranslationMode {
  if (!settings.lyrics_translations) return "off";
  return settings.lyrics_translation_below === false ? "replace" : "inline";
}

export const translationPatch = (mode: TranslationMode): Partial<Settings> =>
  mode === "off"
    ? { lyrics_translations: false }
    : {
        lyrics_translations: true,
        lyrics_translation_below: mode === "inline",
      };

const MAX_LINES = 250;
const MAX_LINE = 500;
const RETRY_MS = 60_000;

const plain = (text: string) => text.replace(/\s+/gu, " ").trim();

export function translationLanguage(locale = navigator.language) {
  const [language, region] = locale.toLowerCase().split("-");
  if (language === "zh")
    return region === "tw" || region === "hk" || region === "hant"
      ? "zh-TW"
      : "zh-CN";
  return /^[a-z]{2,3}$/.test(language) ? language : "en";
}

/** The lines with no translation of their own. Lyrics the user made or
 *  imported stay on this computer. */
export function missingTranslations(lyrics: Lyrics) {
  if (
    lyrics.instrumental ||
    lyrics.source.startsWith("Local ") ||
    lyrics.source === "TTML Creator"
  )
    return [];
  return [
    ...new Set(
      lyrics.lines
        .filter((line) => !line.translation?.trim())
        .map((line) => plain(line.text)),
    ),
  ]
    .filter((text) => text.length <= MAX_LINE && /\p{L}/u.test(text))
    .slice(0, MAX_LINES);
}

type Entry = { found: ReadonlyMap<string, string>; retryAt: number };
const none: ReadonlyMap<string, string> = new Map();
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let version = 0;

function request(key: string, lines: string[], language: string) {
  const saved = entries.get(key);
  if (saved && saved.retryAt > Date.now()) return;
  const entry: Entry = { found: saved?.found ?? none, retryAt: Infinity };
  entries.delete(key);
  entries.set(key, entry);
  if (entries.size > 32) entries.delete(entries.keys().next().value!);
  void invoke<string[] | null>("translate_lyrics", { lines, language })
    .then((translated) => {
      if (translated?.length !== lines.length) throw new Error("Incomplete");
      entry.found = new Map(
        lines.flatMap((line, index) =>
          translated[index] ? [[line, translated[index]] as const] : [],
        ),
      );
      version += 1;
      listeners.forEach((listener) => listener());
    })
    .catch(() => {
      entry.retryAt = Date.now() + RETRY_MS;
    });
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

/** Spreads a translation over the times its line's own words are sung. */
export function translatedWords(text: string, original: Line): Word[] {
  const source = original.words.filter((word) => word.end_ms > word.start_ms);
  if (!source.length) return [];
  const tokens: string[] = [];
  let prefix = "";
  for (const { segment, isWordLike } of segmenter.segment(text)) {
    if (isWordLike) {
      tokens.push(prefix + segment);
      prefix = "";
    } else if (prefix || !tokens.length || /^\s/u.test(segment))
      prefix += segment;
    else tokens[tokens.length - 1] += segment;
  }
  if (!tokens.length) return [];
  tokens[tokens.length - 1] += prefix;
  const groups = wordGroups(source);
  const timeline = [
    ...(groups.length === tokens.length
      ? groups.map((group) => ({
          start_ms: group[0].start_ms,
          end_ms: Math.max(...group.map((word) => word.end_ms)),
        }))
      : source),
  ].sort((a, b) => a.start_ms - b.start_ms);
  const end = vocalEnd(original);
  const timeAt = (index: number, ending: boolean) => {
    const point = (index * timeline.length) / tokens.length;
    const slot = ending ? Math.ceil(point) - 1 : Math.floor(point);
    const word = timeline[slot];
    const limit = Math.min(word.end_ms, timeline[slot + 1]?.start_ms ?? end);
    return Math.round(
      word.start_ms + Math.max(0, limit - word.start_ms) * (point - slot),
    );
  };
  return tokens.map((text, index) => ({
    text,
    start_ms: timeAt(index, false),
    end_ms: index + 1 === tokens.length ? end : timeAt(index + 1, true),
    estimated: true,
  }));
}

/** Puts translations under the shown lines, or in their place. */
export function withTranslations(
  shown: Lyrics,
  original: Lyrics,
  found: ReadonlyMap<string, string>,
  mode: "inline" | "replace",
): Lyrics {
  const paired = shown.lines.length === original.lines.length;
  let changed = false;
  const lines = shown.lines.map((line, index) => {
    const text =
      line.translation?.trim() ||
      found.get(plain((paired ? original.lines[index] : line).text));
    if (!text) return line;
    changed = true;
    const translated: Line = {
      ...line,
      text,
      words: shown.synced ? translatedWords(text, line) : [],
      translation: "",
      romanization: "",
      romanization_words: undefined,
      reading: undefined,
      direction: undefined,
    };
    return mode === "inline"
      ? { ...line, translatedLine: translated }
      : { ...translated, reading: line.reading };
  });
  return changed ? { ...shown, lines } : shown;
}

/** `shown` with its translations, asking for missing ones when allowed. */
export function useTranslations<T extends Lyrics | null | undefined>(
  shown: T,
  original: Lyrics | null | undefined,
  settings: TranslationSettings,
  /** Small views only have room for translations that replace the line. */
  below = true,
): T {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
  );
  const mode = translationMode(settings);
  const active = mode === "replace" || (mode === "inline" && below);
  const fetches = active && settings.lyrics_translate !== false;
  const language = translationLanguage();
  const missing = useMemo(
    () => (fetches && original ? missingTranslations(original) : []),
    [fetches, original],
  );
  const key = missing.length ? JSON.stringify([language, missing]) : "";
  useEffect(() => {
    if (key) request(key, missing, language);
  }, [key, missing, language]);
  const found = entries.get(key)?.found ?? none;
  return useMemo(
    () =>
      active && shown && original
        ? (withTranslations(shown, original, found, mode) as T)
        : shown,
    [active, shown, original, found, mode],
  );
}
