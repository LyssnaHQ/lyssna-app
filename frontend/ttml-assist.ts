import type { GeniusPage } from "./genius";
import { ttmlParagraphs, type CreatorLine } from "./ttml-creator-model";

/** Work the creator did for the person, which Lyssna credits less than work
 *  done by hand. Lyssna checks the lyrics itself; this only tells it what it
 *  can't see. */
export type AssistFeature =
  | "genius_lyrics"
  | "genius_sections"
  | "genius_voices"
  | "genius_background"
  | "genius_translation"
  | "auto_format"
  | "auto_split"
  | "auto_romanize";

export interface DraftAssist {
  /** The last Genius page imported from. */
  genius?: GeniusPage;
  features: AssistFeature[];
  formatted?: boolean;
}

export function withAssist(
  before: DraftAssist | undefined,
  features: readonly AssistFeature[],
  page?: GeniusPage,
): DraftAssist {
  const genius =
    page?.id || page?.url ? { id: page.id, url: page.url } : before?.genius;
  return {
    ...(genius && { genius }),
    features: [...new Set([...(before?.features ?? []), ...features])],
    ...((before?.formatted || features.includes("auto_format")) && {
      formatted: true,
    }),
  };
}

/** What lyrics written by Genius bring with them. */
export function importedFeatures(lines: CreatorLine[]): AssistFeature[] {
  return [
    "genius_lyrics",
    ...(lines.some((line) => line.part) ? ["genius_sections" as const] : []),
    ...(lines.some(
      (line) =>
        line.singer || line.sungBy || line.units.some((unit) => unit.sungBy),
    )
      ? ["genius_voices" as const]
      : []),
    ...(lines.some((line) => line.background)
      ? ["genius_background" as const]
      : []),
  ];
}

/** What goes with an upload; nothing for drafts from before this was kept. */
export function assistReport(
  assist: DraftAssist | undefined,
  lines: CreatorLine[],
  ttml: string,
) {
  if (!assist?.features.length) return undefined;
  const automatic: number[] = [];
  if (assist.features.includes("auto_romanize")) {
    const paragraphs = ttmlParagraphs(lines);
    // A submission's own file can group lines another way; no guessing then.
    if (paragraphs.length === (ttml.match(/<p[\s>]/g) ?? []).length)
      paragraphs.forEach(({ lead }, index) => {
        const units = lead === undefined ? [] : lines[lead].units;
        const readings = units.filter((unit) => unit.roman);
        if (readings.length && readings.every((unit) => unit.romanAuto))
          automatic.push(index);
      });
  }
  return { ...assist, version: 1, auto_reading_lines: automatic };
}
