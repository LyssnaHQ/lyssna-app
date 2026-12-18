import * as engine from "./lyric-engine";
import type { Line, Word } from "./types";

export type VoiceStyle = "first" | "second" | "third" | `voice-${number}`;

export function voiceStyleFor(index: number): VoiceStyle {
  if (index === 0) return "first";
  if (index === 1) return "second";
  if (index === 2) return "third";
  return `voice-${index + 1}`;
}

export function voiceStyleIndex(sungBy?: string): number | undefined {
  if (!sungBy) return undefined;
  if (sungBy === "first") return 0;
  if (sungBy === "second") return 1;
  if (sungBy === "third") return 2;
  const match = /^voice-(\d+)$/.exec(sungBy);
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return parsed >= 1 ? parsed - 1 : undefined;
}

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

export function headingParts(
  singer: string,
): { name: string; before: string }[] {
  return JSON.parse(engine.headingParts(singer)) as {
    name: string;
    before: string;
  }[];
}

const TOGETHER = "together";

export function wordVoiceRgb(
  word: Pick<Word, "sung_by">,
  voiceRgbs?: readonly string[],
): string | undefined {
  if (!voiceRgbs?.length) return undefined;
  if (word.sung_by === TOGETHER) return voiceRgbs.at(-1);
  const index = voiceStyleIndex(word.sung_by);
  return index === undefined ? undefined : voiceRgbs[index];
}

/** Assigns a consistent RGB colour per distinct singer/group across the song. */
export function resolveSongVoices(lines: readonly Line[]): LineVoice[] {
  if (!lines.length) return [];
  const compact = lines.map((line) => ({
    ...(line.section && { section: line.section }),
    ...(line.section_singer && { section_singer: line.section_singer }),
    ...(line.voice_colors && { voice_colors: line.voice_colors }),
    ...(line.sung_by && { sung_by: line.sung_by }),
    ...(line.text && { text: line.text }),
    ...(line.words?.length && {
      words: line.words.map((word) =>
        word.sung_by ? { sung_by: word.sung_by } : {},
      ),
    }),
  }));
  return JSON.parse(engine.resolveSongVoices(JSON.stringify(compact))) as LineVoice[];
}
