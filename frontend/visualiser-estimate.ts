import { intervalAt, type SongAnalysis } from "./song-analysis";
import type { Lyrics } from "./types";

/** As many as the live spectrum has. */
export const ESTIMATED_BARS = 48;

const clamp = (value: number) => Math.max(0, Math.min(1, value));

/** Bars for a song this computer isn't playing, shaped from its analysis.
 *  They depend only on song time, so a seek back replays the same motion. */
export function estimateBars(
  analysis: SongAnalysis | undefined,
  /** Song time and the last sung word's start, in seconds. */
  time: number,
  cue?: number,
  count = ESTIMATED_BARS,
): number[] {
  const segment = analysis && intervalAt(analysis.segments, time);
  const beat = analysis && intervalAt(analysis.beats, time);
  const silent = () => new Array<number>(count).fill(0);
  let level = 0.64,
    attack = 0;
  if (segment) {
    const elapsed = time - segment.start;
    if (elapsed > segment.duration + 0.08) return silent();
    const peak = segment.loudness_max,
      peakAt = segment.loudness_max_time || segment.duration * 0.15;
    const rising = elapsed < peakAt;
    const edge = rising ? segment.loudness_start : segment.loudness_end;
    const distance = rising ? peakAt : segment.duration - peakAt;
    const decibels =
      peak +
      ((edge ?? peak - 6) - peak) *
        clamp(Math.abs(elapsed - peakAt) / Math.max(0.01, distance));
    level = clamp((decibels + 45) / 41);
    attack = Math.exp(-Math.abs(elapsed - peakAt) * 15);
  } else if (analysis?.segments.length) return silent();
  const tempo = analysis?.track.tempo;
  const interval = beat?.duration || (tempo && tempo > 0 ? 60 / tempo : 0.54);
  const phase = ((time - (beat?.start ?? 0)) / interval) % 1;
  const kick = Math.exp(-phase * 7);
  const offbeat = Math.exp(-Math.abs(phase - 0.5) * 15);
  const accent = cue === undefined ? 0 : Math.exp(-Math.max(0, time - cue) * 9);
  const pitches = segment?.pitches;
  return Array.from({ length: count }, (_, index) => {
    const x = index / (count - 1);
    const bass = (1 - x) ** 3;
    const drift = Math.sin(time * 4.1 - index * 0.46);
    const shimmer = Math.sin(time * (7 + x * 6) + index * 2.4);
    let tone = 0.38 + 0.19 * Math.sin(index * 0.32 + time * 1.8);
    if (pitches?.length) {
      const at = clamp(x + drift * 0.016) * (pitches.length - 1);
      const low = Math.floor(at);
      tone =
        pitches[low] + (pitches[Math.ceil(at)] - pitches[low]) * (at - low);
    }
    const body = (0.19 + 0.58 * tone) * (0.89 + 0.17 * drift + 0.11 * shimmer);
    const pulse =
      kick * (0.09 + 0.44 * bass) +
      x * offbeat * 0.26 +
      (attack * 0.2 + accent * 0.14) * (1 - bass);
    return clamp(level * (body + pulse));
  });
}

/** When each word is sung, in seconds and in order. */
export function lyricAccents(lyrics: Lyrics | null | undefined) {
  if (!lyrics?.synced) return [];
  return lyrics.lines
    .filter((line) => !line.background)
    .flatMap((line) =>
      (line.words.length ? line.words : [line]).map(({ start_ms }) => ({
        start: start_ms / 1000,
      })),
    )
    .sort((a, b) => a.start - b.start);
}
