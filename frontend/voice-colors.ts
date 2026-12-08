import { artistNames, voicesOf } from "./song-parts";
import type { Line, Word } from "./types";

const SOLO_SEEDS = [
  "106 184 255",
  "255 138 92",
  "110 231 183",
  "255 138 196",
  "253 211 94",
  "165 180 252",
] as const;

const GROUP_SEEDS = ["199 155 255"] as const;

const GOLDEN_ANGLE = 137.50776405003785;

const SOLO_TIERS: readonly [number, number][] = [
  [0.78, 0.16],
  [0.84, 0.125],
  [0.72, 0.19],
  [0.81, 0.15],
  [0.75, 0.14],
];

const GROUP_TIERS: readonly [number, number][] = [
  [0.8, 0.145],
  [0.74, 0.175],
  [0.85, 0.115],
  [0.77, 0.16],
];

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

function oklchToLinearRgb(l: number, c: number, hueDeg: number): [number, number, number] {
  const rad = (hueDeg * Math.PI) / 180;
  const a = c * Math.cos(rad);
  const b = c * Math.sin(rad);
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.291485548 * b;
  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;
  return [
    +4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
    -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
    -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3,
  ];
}

function inGamut([r, g, b]: [number, number, number]): boolean {
  return r >= 0 && r <= 1 && g >= 0 && g <= 1 && b >= 0 && b <= 1;
}

function linearToSrgbByte(value: number): number {
  const clamped = Math.min(1, Math.max(0, value));
  const encoded =
    clamped <= 0.0031308
      ? 12.92 * clamped
      : 1.055 * clamped ** (1 / 2.4) - 0.055;
  return Math.round(encoded * 255);
}

/** Converts OKLCH to an sRGB triplet, reducing chroma to stay in gamut without shifting hue. */
function oklchToRgbString(l: number, targetC: number, hueDeg: number): string {
  let rgb = oklchToLinearRgb(l, targetC, hueDeg);
  if (!inGamut(rgb)) {
    let low = 0;
    let high = targetC;
    for (let step = 0; step < 10; step++) {
      const mid = (low + high) / 2;
      const candidate = oklchToLinearRgb(l, mid, hueDeg);
      if (inGamut(candidate)) {
        low = mid;
        rgb = candidate;
      } else {
        high = mid;
      }
    }
  }
  return `${linearToSrgbByte(rgb[0])} ${linearToSrgbByte(rgb[1])} ${linearToSrgbByte(rgb[2])}`;
}

function soloColorAt(index: number): string {
  if (index < SOLO_SEEDS.length) return SOLO_SEEDS[index];
  const n = index - SOLO_SEEDS.length;
  const [l, c] = SOLO_TIERS[n % SOLO_TIERS.length];
  const hue = (195 + n * GOLDEN_ANGLE) % 360;
  return oklchToRgbString(l, c, hue);
}

function groupColorAt(index: number): string {
  if (index < GROUP_SEEDS.length) return GROUP_SEEDS[index];
  const n = index - GROUP_SEEDS.length;
  const [l, c] = GROUP_TIERS[n % GROUP_TIERS.length];
  const hue = (295 + (n + 1) * GOLDEN_ANGLE) % 360;
  return oklchToRgbString(l, c, hue);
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

function voiceKey(voice: string): string {
  const names = artistNames(voice)
    .map((name) => name.toLowerCase())
    .sort();
  return names.length ? names.join(" & ") : voice.trim().toLowerCase();
}

export function headingParts(singer: string): { name: string; before: string }[] {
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

/** `together`: every artist the heading lists apart, singing at once. Its
 *  colour follows the heading's voices in `voiceRgbs`. */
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

function togetherName(voices: string[]) {
  const solo = voices.filter((voice) => artistNames(voice).length === 1);
  return solo.length >= 2 ? solo.join(" & ") : undefined;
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
      rgb = isGroup ? groupColorAt(groupIndex++) : soloColorAt(soloIndex++);
      palette.set(key, rgb);
    }
    return rgb;
  };

  for (const line of lines) {
    if (!line.section || !line.section_singer?.trim()) continue;
    const voices = voicesOf(line.section_singer);
    for (const voice of voices) colorOf(voice);
    const together = togetherName(voices);
    if (together) colorOf(together);
  }

  let currentRgbs: readonly string[] | undefined;

  return lines.map((line, lineIndex) => {
    let headingVoices: HeadingVoice[] | undefined;
    if (line.section) {
      const singer = line.section_singer?.trim() ?? "";
      const parts = headingParts(singer);
      if (parts.length) {
        const together = togetherName(parts.map((part) => part.name));
        const togetherRgb = together ? colorOf(together) : undefined;
        const hasExplicitTogether =
          !!together &&
          parts.some((part) => voiceKey(part.name) === voiceKey(together));

        const usedOrder: (number | typeof TOGETHER)[] = [];
        const recordVoice = (sungBy?: string) => {
          const item =
            sungBy === TOGETHER
              ? TOGETHER
              : Math.min(voiceStyleIndex(sungBy) ?? 0, parts.length - 1);
          if (!usedOrder.includes(item)) usedOrder.push(item);
        };
        if (together && !hasExplicitTogether) {
          for (let at = lineIndex; at < lines.length; at++) {
            if (at > lineIndex && lines[at].section) break;
            const entry = lines[at];
            const words = entry.words ?? [];
            if (words.length) {
              for (const word of words) {
                recordVoice(word.sung_by ?? entry.sung_by);
              }
            } else if (entry.text?.trim()) {
              recordVoice(entry.sung_by);
            }
          }
        }

        if (usedOrder.includes(TOGETHER) && together && togetherRgb) {
          headingVoices = usedOrder.map((item, index) => {
            const before = index === 0 ? "" : ", ";
            if (item === TOGETHER) {
              return { name: together, rgb: togetherRgb, before };
            }
            const name = parts[item].name;
            return { name, rgb: colorOf(name), before };
          });
        } else {
          headingVoices = parts.map((part) => ({
            name: part.name,
            rgb: colorOf(part.name),
            before: part.before,
          }));
        }

        currentRgbs = [
          ...parts.map((part) => colorOf(part.name)),
          ...(togetherRgb ? [togetherRgb] : []),
        ];
      } else {
        currentRgbs = undefined;
      }
    }
    const voiceIndex =
      line.sung_by === TOGETHER && currentRgbs
        ? currentRgbs.length - 1
        : (voiceStyleIndex(line.sung_by) ?? 0);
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
