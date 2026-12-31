import * as engine from "./lyric-engine";
import type { TapFit, TempoCandidate } from "./beat-tempo";

// The tempo search runs in the lyric engine (crates/lyric-engine, tempo.rs).
export const minimumTempoMs = 5_000;

export type Onset = { at: number; strength: number };
export type TempoAnalysis = { candidates: TempoCandidate[]; audioMs: number };

const search = (flat: Float64Array, hint?: TapFit): TempoCandidate[] => {
  const found = engine.findTempos(
    flat,
    Float64Array.from(
      hint ? [hint.bpm, hint.anchorMs ?? Number.NaN, hint.errorBpm] : [],
    ),
  );
  const candidates: TempoCandidate[] = [];
  for (let index = 0; index + 2 < found.length; index += 3)
    candidates.push({
      bpm: found[index],
      offsetMs: found[index + 1],
      fitness: found[index + 2],
    });
  return candidates;
};

/** Tempos that fit the onsets the backend found, given as time, strength pairs. */
export const analyseOnsets = (
  flat: readonly number[],
  audioMs: number,
  hint?: TapFit,
): TempoAnalysis => ({
  candidates: search(Float64Array.from(flat.slice(0, flat.length & ~1)), hint),
  audioMs,
});

type PendingJob = {
  resolve: (value: TempoAnalysis) => void;
  reject: (reason?: unknown) => void;
};

let tempoWorker: Worker | null = null;
let workerUnavailable = false;
let nextJobId = 1;
const pendingJobs = new Map<number, PendingJob>();

function getTempoWorker(): Worker | null {
  if (workerUnavailable || typeof Worker === "undefined") return null;
  if (tempoWorker) return tempoWorker;
  try {
    const worker = new Worker(new URL("./tempo-worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (
      event: MessageEvent<{
        id: number;
        result?: TempoAnalysis;
        error?: string;
      }>,
    ) => {
      const job = pendingJobs.get(event.data.id);
      if (!job) return;
      pendingJobs.delete(event.data.id);
      if (event.data.error !== undefined)
        job.reject(new Error(event.data.error));
      else if (event.data.result) job.resolve(event.data.result);
    };
    worker.onerror = () => {
      workerUnavailable = true;
      tempoWorker = null;
      worker.terminate();
      for (const [, job] of pendingJobs)
        job.reject(new Error("Tempo worker failed"));
      pendingJobs.clear();
    };
    tempoWorker = worker;
    return worker;
  } catch {
    workerUnavailable = true;
    return null;
  }
}

export async function analyseOnsetsAsync(
  flat: readonly number[],
  audioMs: number,
  hint?: TapFit,
): Promise<TempoAnalysis> {
  const worker = getTempoWorker();
  if (!worker) return analyseOnsets(flat, audioMs, hint);
  const id = nextJobId++;
  try {
    return await new Promise<TempoAnalysis>((resolve, reject) => {
      pendingJobs.set(id, { resolve, reject });
      worker.postMessage({ id, onsets: flat, audioMs, hint });
    });
  } catch {
    return analyseOnsets(flat, audioMs, hint);
  }
}

export const findTempos = (onsets: Onset[], hint?: TapFit) =>
  search(
    Float64Array.from(onsets.flatMap(({ at, strength }) => [at, strength])),
    hint,
  );
