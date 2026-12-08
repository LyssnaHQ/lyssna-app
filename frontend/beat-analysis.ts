import {
  MAX_BPM,
  MIN_BPM,
  type TapFit,
  type TempoCandidate,
} from "./beat-tempo";

export const minimumTempoMs = 5_000;
const maximumOnsets = 4_096;
const tempoWindowMs = 12_000;
const coarseStep = 0.1;
const fineStep = 0.01;

export type Onset = { at: number; strength: number };
type Fit = { bpm: number; offsetMs: number; strength: number; score: number };
type WeightedHit = { at: number; weight: number };

export type TempoAnalysis = { candidates: TempoCandidate[]; audioMs: number };

/** Tempos that fit the onsets the backend found, given as time, strength pairs. */
export function analyseOnsets(
  flat: readonly number[],
  audioMs: number,
  hint?: TapFit,
): TempoAnalysis {
  const onsets: Onset[] = [];
  for (let index = 0; index + 1 < flat.length; index += 2)
    onsets.push({ at: flat[index], strength: flat[index + 1] });
  return { candidates: findTempos(onsets, hint), audioMs };
}

const wrap = (at: number, period: number) =>
  at - Math.floor(at / period) * period;

function tempoWindows(hits: WeightedHit[]) {
  const groups = new Map<number, WeightedHit[]>();
  for (const hit of hits) {
    const index = Math.floor(hit.at / tempoWindowMs);
    const group = groups.get(index);
    if (group) group.push(hit);
    else groups.set(index, [hit]);
  }
  const steady = [...groups.values()].filter(
    (group) => group.length >= 6 && group.at(-1)!.at - group[0].at >= 4_000,
  );
  return (steady.length ? steady : [hits]).map((hits) => ({
    hits,
    weight: hits.reduce((sum, hit) => sum + hit.weight, 0),
    noise: hits.reduce((sum, hit) => sum + hit.weight ** 2, 0),
  }));
}

export function findTempos(onsets: Onset[], hint?: TapFit): TempoCandidate[] {
  if (onsets.length < 8 || onsets.at(-1)!.at - onsets[0].at < minimumTempoMs)
    return [];
  const weighted = (
    onsets.length > maximumOnsets
      ? [...onsets]
          .sort((a, b) => b.strength - a.strength)
          .slice(0, maximumOnsets)
          .sort((a, b) => a.at - b.at)
      : onsets
  ).map(({ at, strength }) => ({
    at: at - onsets[0].at,
    weight: Math.sqrt(strength),
  }));
  const windows = tempoWindows(weighted);
  const weight = windows.reduce((sum, window) => sum + window.weight, 0);
  const noise = windows.reduce((sum, window) => sum + window.noise, 0);
  const maxPower =
    windows.reduce((sum, window) => sum + window.weight ** 2, 0) - noise;
  const randomVariation = Math.hypot(...windows.map((window) => window.noise));

  // A song can keep the same tempo across edits, recording gaps or a change of phase.
  // Sum the coherence of short windows and remove the energy expected from unrelated onsets.
  function measure(bpm: number): Fit {
    const period = 60_000 / bpm;
    const turn = (2 * Math.PI) / period;
    let real = 0;
    let imaginary = 0;
    let power = 0;
    let harmonicPower = 0;
    let bestPower = 0;
    let bestPhase = 0;
    for (const window of windows) {
      let xSum = 0;
      let ySum = 0;
      let harmonicX = 0;
      let harmonicY = 0;
      for (const hit of window.hits) {
        const x = Math.cos(hit.at * turn);
        const y = Math.sin(hit.at * turn);
        xSum += hit.weight * x;
        ySum += hit.weight * y;
        harmonicX += hit.weight * (x * x - y * y);
        harmonicY += hit.weight * (2 * x * y);
      }
      const windowPower = xSum ** 2 + ySum ** 2;
      if (windowPower - window.noise > bestPower) {
        bestPower = windowPower - window.noise;
        bestPhase = Math.atan2(ySum, xSum);
      }
      power += windowPower;
      harmonicPower += harmonicX ** 2 + harmonicY ** 2;
      real += xSum;
      imaginary += ySum;
    }
    const global = Math.hypot(real, imaginary) / weight;
    const strength = Math.sqrt(Math.max(0, power - noise) / maxPower);
    const harmony = Math.sqrt(Math.max(0, harmonicPower - noise) / maxPower);
    // Prefer common beat rates slightly when half and double tempos fit equally well.
    const prior = hint ? 1 : 1 / (1 + 0.45 * Math.log2(bpm / 120) ** 2);
    const phase =
      global >= strength * 0.8 ? Math.atan2(imaginary, real) : bestPhase;
    return {
      bpm,
      offsetMs: wrap(onsets[0].at + phase / turn, period),
      strength,
      score: (0.75 * strength + 0.25 * global + 0.35 * harmony) * prior,
    };
  }

  const tolerance = hint
    ? Math.min(hint.bpm * 0.02, Math.max(0.5, 3 * hint.errorBpm))
    : 0;
  const minimum = hint ? Math.max(MIN_BPM, hint.bpm - tolerance) : MIN_BPM;
  const maximum = hint ? Math.min(MAX_BPM, hint.bpm + tolerance) : MAX_BPM;
  if (
    !Number.isFinite(minimum) ||
    !Number.isFinite(maximum) ||
    maximum < minimum
  )
    return [];

  const coarse: Fit[] = [];
  for (let bpm = minimum; bpm < maximum; bpm += coarseStep)
    coarse.push(measure(bpm));
  coarse.push(measure(maximum));
  const peaks = coarse
    .filter(
      (point, index) =>
        point.score >= (coarse[index - 1]?.score ?? 0) &&
        point.score >= (coarse[index + 1]?.score ?? 0),
    )
    .sort((a, b) => b.score - a.score);
  // Short clips with few hits need a stronger signal to rule out a chance match.
  const minimumStrength = Math.max(
    hint ? 0.1 : 0.16,
    Math.sqrt(((hint ? 2 : 3) * randomVariation) / maxPower),
  );
  const refined = peaks
    .slice(0, 16)
    .map((point) => {
      let best = point;
      for (let delta = -coarseStep; delta <= coarseStep; delta += fineStep) {
        const bpm = Math.round((point.bpm + delta) * 100) / 100;
        if (bpm < minimum || bpm > maximum) continue;
        const candidate = measure(bpm);
        if (candidate.score > best.score) best = candidate;
      }
      return best;
    })
    .sort((a, b) => b.score - a.score);

  const best = refined.find((fit) => fit.strength >= minimumStrength)?.score;
  if (!best) return [];
  const result: TempoCandidate[] = [];
  for (const fit of refined) {
    if (fit.strength < minimumStrength || fit.score < best * 0.55) continue;
    const bpm = Math.round(fit.bpm * 100) / 100;
    if (result.some((candidate) => Math.abs(candidate.bpm - bpm) < 0.5))
      continue;
    let offsetMs = fit.offsetMs;
    if (hint?.anchorMs != null) {
      const period = 60_000 / bpm;
      const nudge = offsetMs - hint.anchorMs;
      const near = nudge - Math.round(nudge / period) * period;
      offsetMs = hint.anchorMs + (Math.abs(near) < period / 4 ? near : 0);
    }
    result.push({
      bpm,
      offsetMs: Math.round(offsetMs),
      fitness: fit.score / best,
    });
    if (result.length >= (hint ? 1 : 5)) break;
  }
  return result;
}
