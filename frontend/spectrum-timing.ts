import type { TimingAssistance } from "./timing-assistance";

export type TimingSpectrumTile = {
  index: number;
  data: Float32Array;
  columns: number;
  rows: number;
};

/** Voice is mel-spaced over the range voices sing in. */
export type PitchScale = "linear" | "log" | "voice";

const STEP_MS = 8;
const RADIUS_MS = 120;
const WINDOW = 3;
const BANDS = 16;
const SAMPLES_PER_BAND = 3;

// Tiles run from 20 kHz at the top row; the bands read 200 Hz to 5 kHz,
// where voices are.
const TOP_HZ = 20_000;
export const LOG_MIN_HZ = 50;
const VOICE_HZ = [80, 8000] as const;
const mel = (hz: number) => Math.log(hz + 700);
const VOICE_SPAN = mel(VOICE_HZ[1]) - mel(VOICE_HZ[0]);
export const voicePosition = (hz: number) =>
  (mel(hz) - mel(VOICE_HZ[0])) / VOICE_SPAN;
export const voiceHzAt = (position: number) =>
  Math.exp(mel(VOICE_HZ[0]) + position * VOICE_SPAN) - 700;
const vocalHz = Array.from(
  { length: BANDS * SAMPLES_PER_BAND },
  (_, index) => 200 * 25 ** ((index + 0.5) / (BANDS * SAMPLES_PER_BAND)),
);
const linearPositions = vocalHz.map((hz) => 1 - hz / TOP_HZ);
const logPositions = vocalHz.map(
  (hz) => 1 - Math.log(hz / LOG_MIN_HZ) / Math.log(TOP_HZ / LOG_MIN_HZ),
);
const voicePositions = vocalHz.map((hz) => 1 - voicePosition(hz));

/** Find a nearby rise or fall in vocal-band energy in the loaded audio. */
export function assistSpectrumTiming(
  tiles: readonly TimingSpectrumTile[],
  tileMs: number,
  target: number,
  ending: boolean,
  { softness, accuracy }: TimingAssistance,
  pitchScale: PitchScale = "linear",
): number | undefined {
  if (!tiles.length || softness === 100) return;
  const rowPositions = {
    linear: linearPositions,
    log: logPositions,
    voice: voicePositions,
  }[pitchScale];
  const first = Math.ceil((target - RADIUS_MS) / STEP_MS);
  const last = Math.floor((target + RADIUS_MS) / STEP_MS);
  const count = last - first + 1;
  const flank = WINDOW + 1;
  const bands = new Float32Array((count + flank * 2) * BANDS);
  const available = new Uint8Array(count + flank * 2);
  let tile: TimingSpectrumTile | undefined;
  let tileIndex = -1;
  for (let index = 0; index < available.length; index++) {
    const ms = (first - flank + index) * STEP_MS;
    const next = Math.floor(ms / tileMs);
    if (tileIndex !== next) {
      tileIndex = next;
      tile = tiles.find((each) => each.index === next);
    }
    if (!tile) continue;
    const column = Math.floor(
      ((ms - tileIndex * tileMs) * tile.columns) / tileMs,
    );
    available[index] = 1;
    for (let sample = 0; sample < rowPositions.length; sample++) {
      const row = Math.min(
        tile.rows - 1,
        Math.max(0, Math.floor(rowPositions[sample] * tile.rows)),
      );
      bands[index * BANDS + Math.floor(sample / SAMPLES_PER_BAND)] +=
        Math.min(1, tile.data[row * tile.columns + column]) / SAMPLES_PER_BAND;
    }
  }

  const scores = new Float32Array(count + 2);
  for (let index = WINDOW; index < available.length - WINDOW; index++) {
    // A missing slice has no reliable edge on either side.
    if (available.subarray(index - WINDOW, index + WINDOW + 1).includes(0))
      continue;
    let change = 0;
    let opposite = 0;
    for (let band = 0; band < BANDS; band++) {
      let delta = 0;
      for (let step = 1; step <= WINDOW; step++) {
        delta +=
          bands[(index + step) * BANDS + band] -
          bands[(index - step) * BANDS + band];
      }
      const directional = ending ? -delta : delta;
      change += Math.max(0, directional);
      opposite += Math.max(0, -directional);
    }
    scores[index - WINDOW] = (change - 0.5 * opposite) / (WINDOW * BANDS);
  }

  const threshold = 0.008 + (0.035 * accuracy) / 100;
  let bestScore = 0;
  let bestTime: number | undefined;
  for (let index = 1; index <= count; index++) {
    const score = scores[index];
    if (
      score < threshold ||
      score < scores[index - 1] ||
      score < scores[index + 1]
    )
      continue;
    const time = (first + index - 1) * STEP_MS;
    const weighted = score / (1 + Math.abs(time - target) / 64);
    if (weighted > bestScore) {
      bestScore = weighted;
      bestTime = time;
    }
  }
  return bestTime === undefined
    ? undefined
    : target + (bestTime - target) * (1 - softness / 100);
}
