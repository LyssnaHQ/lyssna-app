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

/** How the API compares artists' names. */
export const artistKey = (name: string) =>
  name.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();

export interface StoredVoiceColor {
  name: string;
  color: string;
  source: "upload" | "reviewer";
}

export interface VoiceSuggestion {
  color: string;
  /** The artists it comes from; more than one is a blend. */
  from: string[];
}

/** Colours to suggest for a song's voices from their artists' stored ones,
 *  picked or not. A group blends its members as this song shows them. */
export function suggestVoiceColors(
  voices: readonly string[],
  picked: ReadonlyMap<string, string>,
  stored: ReadonlyMap<string, StoredVoiceColor>,
  dismissed: ReadonlySet<string>,
) {
  const named = new Map(voices.map((voice) => [voiceKey(voice), voice]));
  named.delete("");
  const suggestions = new Map<string, VoiceSuggestion>();
  for (const [key, voice] of named) {
    const from = artistNames(voice);
    const colors = from.flatMap((name) => {
      const member = voiceKey(name);
      const color =
        from.length > 1
          ? (picked.get(member) ??
            (dismissed.has(member)
              ? undefined
              : stored.get(artistKey(name))?.color))
          : stored.get(artistKey(name))?.color;
      return color ? [color] : [];
    });
    if (colors.length && colors.length === from.length)
      suggestions.set(key, { color: averageVoiceColor(colors), from });
  }
  return suggestions;
}

/** A submission's own colours, without those Lyssna's stored ones replace. */
export function withoutStoredColors(
  voices: readonly string[],
  sent: ReadonlyMap<string, string>,
  stored: ReadonlyMap<string, StoredVoiceColor>,
) {
  const suggested = suggestVoiceColors(voices, new Map(), stored, new Set());
  return new Map([...sent].filter(([key]) => !suggested.has(key)));
}

type Triple = [number, number, number];

function hexToOklab(hex: string): Triple {
  const [r, g, b] = hex
    .slice(1)
    .match(/../g)!
    .map((channel) => {
      const value = parseInt(channel, 16) / 255;
      return value <= 0.04045
        ? value / 12.92
        : ((value + 0.055) / 1.055) ** 2.4;
    });
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToLinear([L, a, b]: Triple): Triple {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

const linearToHex = (linear: Triple) =>
  "#" +
  linear
    .map((value) => {
      const channel =
        value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
      return Math.round(255 * Math.max(0, Math.min(1, channel)))
        .toString(16)
        .padStart(2, "0");
    })
    .join("");

/** The OKLab midpoint, kept as saturated as the colours it blends. */
export function averageVoiceColor(colors: readonly string[]): string {
  if (new Set(colors).size === 1) return colors[0].toLowerCase();
  // Sorted so the order of a group's members can't change the rounding.
  const labs = colors
    .map((color) => color.toLowerCase())
    .sort()
    .map(hexToOklab);
  const mean = (pick: (lab: Triple) => number) =>
    labs.reduce((sum, lab) => sum + pick(lab), 0) / labs.length;
  const L = mean((lab) => lab[0]);
  const a = mean((lab) => lab[1]);
  const b = mean((lab) => lab[2]);
  const chroma = Math.hypot(a, b);
  // Opposite hues meet at grey, where the midpoint has no hue to saturate.
  const scale =
    chroma < 0.02 ? 1 : mean((lab) => Math.hypot(lab[1], lab[2])) / chroma;
  const at = (amount: number) => oklabToLinear([L, a * amount, b * amount]);
  const fits = (linear: Triple) =>
    linear.every((value) => value >= -0.0001 && value <= 1.0001);
  if (fits(at(scale))) return linearToHex(at(scale));
  let low = 0;
  let high = scale;
  for (let step = 0; step < 20; step++) {
    const middle = (low + high) / 2;
    if (fits(at(middle))) low = middle;
    else high = middle;
  }
  return linearToHex(at(low));
}
