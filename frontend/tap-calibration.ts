export const BEAT_MS = 600; // 100 BPM
export const TEST_MS = 10_000;
export const BEATS = Math.ceil(TEST_MS / BEAT_MS);
const WARMUP_BEATS = 2;
export const MINIMUM_TAPS = 6;
const EARLY_MS = 150;
const LATE_MS = 400;
const SPREAD_MS = BEAT_MS / 8;

/** Keeps the tap nearest each click, `elapsed` ms after the first one. */
export function addTap(taps: Map<number, number>, elapsed: number) {
  const beat = Math.floor((elapsed + EARLY_MS) / BEAT_MS);
  const late = elapsed - beat * BEAT_MS;
  if (beat < WARMUP_BEATS || beat >= BEATS || late > LATE_MS) return false;
  const before = taps.get(beat);
  if (before === undefined || Math.abs(late) < Math.abs(before))
    taps.set(beat, late);
  return true;
}

const middle = (sorted: number[]) =>
  (sorted[Math.floor(sorted.length / 2)] +
    sorted[Math.floor((sorted.length - 1) / 2)]) /
  2;

/** The offset that cancels how late the taps land, or why there is none. */
export function tapOffset(
  taps: ReadonlyMap<number, number>,
): { offset: number } | { problem: "few" | "uneven" } {
  if (taps.size < MINIMUM_TAPS) return { problem: "few" };
  const delays = [...taps.values()].sort((a, b) => a - b);
  const usual = middle(delays);
  const steady = delays.filter((delay) => Math.abs(delay - usual) <= SPREAD_MS);
  if (steady.length < MINIMUM_TAPS || steady.length <= delays.length / 2)
    return { problem: "uneven" };
  // Adding 0 turns -0 into 0.
  return { offset: Math.round(-middle(steady)) + 0 };
}

/** A soft click on every beat, higher on each fourth. */
export function clickSamples(rate: number) {
  const samples = new Float32Array(
    Math.ceil(((BEATS * BEAT_MS) / 1000) * rate),
  );
  for (let beat = 0; beat < BEATS; beat++) {
    const start = Math.round(((beat * BEAT_MS) / 1000) * rate);
    const down = beat % 4 === 0;
    for (let frame = 0; frame < 0.035 * rate; frame++) {
      const seconds = frame / rate;
      samples[start + frame] =
        (down ? 0.24 : 0.16) *
        Math.min(1, seconds / 0.002) *
        Math.exp(-seconds / 0.008) *
        Math.sin(2 * Math.PI * (down ? 1250 : 900) * seconds);
    }
  }
  return samples;
}
