import { artistNames, voicesOf } from "./song-parts";

export const validVoiceColor = (color: string) => /^#[0-9a-f]{6}$/i.test(color);

/** A voice's identity for colours: its members, ignoring case and order. */
export function voiceKey(voice: string): string {
  const names = artistNames(voice)
    .map((name) => name.toLowerCase())
    .sort();
  return names.length ? names.join(" & ") : voice.trim().toLowerCase();
}

export type VoiceColors = Record<string, string>;
type ColoredSection = { singer?: string; voiceColors?: VoiceColors };

/** Custom colours by voice across a song's section headings. */
export function voicePalette(
  lines: readonly { voiceColors?: VoiceColors; voice_colors?: VoiceColors }[],
) {
  const colors = new Map<string, string>();
  for (const line of lines) {
    const own = line.voiceColors ?? line.voice_colors;
    if (!own) continue;
    for (const [name, color] of Object.entries(own)) {
      if (typeof color === "string" && validVoiceColor(color))
        colors.set(voiceKey(name), color.toLowerCase());
    }
  }
  return colors;
}

export function colorsForSection(
  names: readonly string[],
  palette: ReadonlyMap<string, string>,
): VoiceColors | undefined {
  if (!palette.size) return;
  const entries = names.flatMap((name) => {
    const color = palette.get(voiceKey(name));
    return color ? [[name, color] as const] : [];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

/** Headings move with drafts, undo and drags, so colours are kept by voice
 *  name and reattached to whichever headings name that voice. */
export function applyVoicePalette<T extends ColoredSection>(
  lines: T[],
  palette: ReadonlyMap<string, string>,
): T[] {
  let next = lines;
  lines.forEach((line, index) => {
    if (!line.singer && !line.voiceColors) return;
    const voiceColors = colorsForSection(voicesOf(line.singer ?? ""), palette);
    if (JSON.stringify(voiceColors) === JSON.stringify(line.voiceColors))
      return;
    if (next === lines) next = lines.slice();
    const { voiceColors: _, ...rest } = line;
    next[index] = (voiceColors ? { ...rest, voiceColors } : rest) as T;
  });
  return next;
}

export const hexToRgb = (hex: string) =>
  hex
    .slice(1)
    .match(/../g)!
    .map((channel) => parseInt(channel, 16))
    .join(" ");

export const rgbToHex = (rgb: string) =>
  "#" +
  rgb
    .split(" ")
    .map((channel) => Number(channel).toString(16).padStart(2, "0"))
    .join("");
