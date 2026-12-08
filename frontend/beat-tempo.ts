export const MIN_BPM = 30;
export const MAX_BPM = 400;

export type Beat = { bpm: number; offsetMs: number };
export type TempoCandidate = Beat & { fitness: number };
export type BeatTap = { at: number; wall: number; playing: boolean };
export type TapFit = { bpm: number; anchorMs: number | null; errorBpm: number };

export const gridStep = (beat: Beat, divide: number) =>
  60_000 / beat.bpm / divide;

export function snapTime(
  beat: Beat,
  divide: number,
  ms: number,
  offset: number,
  duration: number,
) {
  const step = gridStep(beat, divide);
  const anchor = beat.offsetMs + offset;
  const first = Math.ceil(-anchor / step);
  const last = Math.floor((duration - anchor) / step);
  if (first > last) return;
  const index = Math.max(
    first,
    Math.min(last, Math.round((ms - anchor) / step)),
  );
  return Math.round(anchor + index * step);
}

const tapTime = (tap: BeatTap) => (tap.playing ? tap.at : tap.wall);

export function addTap(
  taps: BeatTap[],
  tap: BeatTap,
  pauseMs = 2_500,
): BeatTap[] {
  if (!Number.isFinite(tap.wall) || !Number.isFinite(tapTime(tap))) return taps;
  const last = taps.at(-1);
  const advance = last ? tapTime(tap) - tapTime(last) : 0;
  return last &&
    tap.playing === last.playing &&
    tap.wall > last.wall &&
    tap.wall - last.wall <= pauseMs &&
    advance > 0 &&
    advance <= 2 * pauseMs
    ? [...taps.slice(-23), tap]
    : [tap];
}

type NumberedTap = { beat: number; at: number };

function fitLine(taps: NumberedTap[]) {
  const meanBeat = taps.reduce((sum, tap) => sum + tap.beat, 0) / taps.length;
  const meanTime = taps.reduce((sum, tap) => sum + tap.at, 0) / taps.length;
  let spread = 0;
  let along = 0;
  for (const { beat, at } of taps) {
    spread += (beat - meanBeat) ** 2;
    along += (beat - meanBeat) * (at - meanTime);
  }
  if (spread === 0 || along <= 0) return;
  const period = along / spread;
  const errorAt = ({ at, beat }: NumberedTap) =>
    at - meanTime - (beat - meanBeat) * period;
  return { period, meanBeat, meanTime, spread, errorAt };
}

export function fitTaps(taps: BeatTap[]): TapFit | null {
  if (taps.length < 3) return null;
  const times = taps.map(tapTime);
  const gaps = times
    .slice(1)
    .map((at, index) => at - times[index])
    .filter((gap) => gap >= 75 && gap <= 4_000)
    .sort((a, b) => a - b);
  if (!gaps.length) return null;
  const middle = Math.floor(gaps.length / 2);
  const usual =
    gaps.length % 2 ? gaps[middle] : (gaps[middle - 1] + gaps[middle]) / 2;

  // Number taps from the most recent on-beat tap. A skipped beat advances the index more than once.
  let from = { beat: 0, at: times[0] };
  const numbered = [from];
  for (const at of times.slice(1)) {
    const distance = (at - from.at) / usual;
    const step = Math.round(distance);
    if (step < 1) continue;
    const next = { beat: from.beat + step, at };
    if (next.beat > numbered.at(-1)!.beat) numbered.push(next);
    if (Math.abs(distance - step) < 0.3) from = next;
  }
  if (numbered.length < 3) return null;
  const rough = fitLine(numbered);
  if (!rough) return null;
  const inTime = numbered.filter(
    (tap) => Math.abs(rough.errorAt(tap)) < rough.period / 4,
  );
  const used = inTime.length >= 3 ? inTime : numbered;
  const fit = fitLine(used);
  if (!fit) return null;
  const { period, meanBeat, meanTime, spread, errorAt } = fit;
  const bpm = 60_000 / period;
  if (!Number.isFinite(bpm) || bpm < MIN_BPM || bpm > MAX_BPM) return null;
  const error = used.reduce((sum, tap) => sum + errorAt(tap) ** 2, 0);
  return {
    bpm: Math.round(bpm * 100) / 100,
    anchorMs: taps[0].playing
      ? Math.round(meanTime + (Math.round(meanBeat) - meanBeat) * period)
      : null,
    errorBpm: (bpm / period) * Math.sqrt(error / ((used.length - 2) * spread)),
  };
}
