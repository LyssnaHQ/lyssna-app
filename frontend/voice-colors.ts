import { artistNames, voicesOf } from "./song-parts";
import type { Line, Word } from "./types";

const SOLO_PALETTE = [
  "255 138 92",
  "106 184 255",
  "110 231 183",
  "255 138 196",
  "253 211 94",
  "165 180 252",
] as const;

const GROUP_PALETTE = [
  "199 155 255",
  "244 166 255",
  "134 239 222",
  "255 178 138",
] as const;

const STYLE_INDEX = { first: 0, second: 1, third: 2 } as const;

export interface HeadingVoice {
  name: string;
  rgb: string;
  /** Separator immediately before this voice in the section heading. */
  before: string;
}

export interface LineVoice {
  /** RGB triplet (e.g. "199 155 255") for the voice singing this line. */
  lineRgb?: string;
  /** Ordered RGBs for the section's voices, for per-word voice overrides. */
  voiceRgbs?: readonly string[];
  /** Voices to render in the section heading when this line starts one. */
  headingVoices?: readonly HeadingVoice[];
}

function voiceKey(voice: string): string {
  const names = artistNames(voice)
    .map((name) => name.toLowerCase())
    .sort();
  return names.length ? names.join(" & ") : voice.trim().toLowerCase();
}

function headingParts(singer: string): { name: string; before: string }[] {
  const trimmed = singer.trim();
  if (!trimmed) return [];
  if (trimmed.includes(",")) {
    return voicesOf(trimmed).map((name, index) => ({
      name,
      before: index === 0 ? "" : ", ",
    }));
  }
  const voices = voicesOf(trimmed);
  if (voices.length <= 1) return [{ name: trimmed, before: "" }];
  const separators: string[] = [];
  for (const match of trimmed.matchAll(/\s*(?:&|\band\b)\s*/gi)) {
    separators.push(match[0]);
  }
  return voices.map((name, index) => ({
    name,
    before: index === 0 ? "" : (separators[index - 1] ?? " & "),
  }));
}

export function wordVoiceRgb(
  word: Pick<Word, "sung_by">,
  voiceRgbs?: readonly string[],
): string | undefined {
  if (!word.sung_by || !voiceRgbs?.length) return undefined;
  return voiceRgbs[STYLE_INDEX[word.sung_by]];
}

/** Assigns a consistent RGB colour per distinct singer/group across the song. */
export function resolveSongVoices(lines: readonly Line[]): LineVoice[] {
  const palette = new Map<string, string>();
  let soloIndex = 0;
  let groupIndex = 0;

  const colorOf = (voice: string): string => {
    const key = voiceKey(voice);
    let rgb = palette.get(key);
    if (!rgb) {
      const isGroup = artistNames(voice).length > 1;
      rgb = isGroup
        ? GROUP_PALETTE[groupIndex++ % GROUP_PALETTE.length]
        : SOLO_PALETTE[soloIndex++ % SOLO_PALETTE.length];
      palette.set(key, rgb);
    }
    return rgb;
  };

  for (const line of lines) {
    if (!line.section || !line.section_singer?.trim()) continue;
    for (const voice of voicesOf(line.section_singer)) colorOf(voice);
  }

  let currentRgbs: readonly string[] | undefined;

  return lines.map((line) => {
    let headingVoices: HeadingVoice[] | undefined;
    if (line.section) {
      const singer = line.section_singer?.trim() ?? "";
      const parts = headingParts(singer);
      if (parts.length) {
        headingVoices = parts.map((part) => ({
          name: part.name,
          rgb: colorOf(part.name),
          before: part.before,
        }));
        currentRgbs = headingVoices.map((voice) => voice.rgb);
      } else {
        currentRgbs = undefined;
      }
    }
    const voiceIndex = line.sung_by ? STYLE_INDEX[line.sung_by] : 0;
    const lineRgb = currentRgbs
      ? (currentRgbs[voiceIndex] ?? currentRgbs[0])
      : undefined;
    return {
      ...(lineRgb && { lineRgb }),
      ...(currentRgbs && currentRgbs.length > 1 && { voiceRgbs: currentRgbs }),
      ...(headingVoices && { headingVoices }),
    };
  });
}
