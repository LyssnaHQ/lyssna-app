import * as engine from "./lyric-engine";
import type { CreatorLine } from "./ttml-creator-model";

// Reading and writing these runs in the lyric engine
// (crates/lyric-engine, formats.rs).
export const WORD_FORMATS = ["qrc", "yrc", "lys", "eslrc"] as const;
export type WordFormat = (typeof WORD_FORMATS)[number];
export const EXPORT_FORMATS = ["lrc", ...WORD_FORMATS] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export const formatOf = (filename: string) =>
  filename.toLowerCase().match(/\.([a-z]+)$/)?.[1] ?? "";

export const parseWordFormat = (
  format: WordFormat,
  source: string,
): CreatorLine[] => JSON.parse(engine.parseWordFormat(format, source));

export const exportLyrics = (format: ExportFormat, lines: CreatorLine[]) =>
  engine.exportLyrics(format, JSON.stringify(lines));
