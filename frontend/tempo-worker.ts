import init, { findTempos } from "./lyric-engine/lyric_engine";
import wasmUrl from "./lyric-engine/lyric_engine_bg.wasm?url";
import type { TapFit, TempoCandidate } from "./beat-tempo";

type Request = {
  id: number;
  onsets: number[];
  audioMs: number;
  hint?: TapFit;
};

let ready: Promise<unknown> | null = null;
const ensureReady = () => (ready ??= init({ module_or_path: wasmUrl }));

self.onmessage = async (event: MessageEvent<Request>) => {
  const { id, onsets, audioMs, hint } = event.data;
  try {
    await ensureReady();
    const flat = Float64Array.from(onsets.slice(0, onsets.length & ~1));
    const found = findTempos(
      flat,
      Float64Array.from(
        hint ? [hint.bpm, hint.anchorMs ?? Number.NaN, hint.errorBpm] : [],
      ),
    );
    const candidates: TempoCandidate[] = [];
    for (let index = 0; index + 2 < found.length; index += 3) {
      candidates.push({
        bpm: found[index],
        offsetMs: found[index + 1],
        fitness: found[index + 2],
      });
    }
    self.postMessage({ id, result: { candidates, audioMs } });
  } catch (error) {
    self.postMessage({
      id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
