// Runs the desktop's lyric parser and audio maths (crates/creator-web) off
// the page's thread, as the desktop runs them off its interface thread.
import init, * as engine from "./engine/creator_web.js";
import wasmUrl from "./engine/creator_web_bg.wasm?url";

const ready = init({ module_or_path: wasmUrl });

type Call = { id: number; name: string; args: unknown[] };

const calls: Record<string, (...args: any[]) => unknown> = {
  parse: (filename: string, contents: string, durationMs: number) =>
    JSON.parse(engine.parse_lyric_file(filename, contents, durationMs)),
  load: (stereo: Float32Array) => {
    const id = engine.load_audio(stereo);
    return { id, durationMs: engine.audio_duration(id) };
  },
  release: (id: number) => engine.release_audio(id),
  peaks: (id: number, buckets: number) => Array.from(engine.peaks(id, buckets)),
  spectrogram: (
    id: number,
    fromMs: number,
    toMs: number,
    columns: number,
    rows: number,
    logPitch: boolean,
    logVolume: boolean,
    voice: boolean,
  ) =>
    engine.spectrogram(
      id,
      fromMs,
      toMs,
      columns,
      rows,
      logPitch,
      logVolume,
      voice,
    ).buffer,
  clip: (id: number, fromMs: number, toMs: number) =>
    engine.clip(id, fromMs, toMs).buffer,
  onsets: (id: number) => {
    const flat = Array.from(engine.onsets(id));
    const audioMs = flat.pop() ?? 0;
    return { onsets: flat, audioMs };
  },
};

self.onmessage = async ({ data }: MessageEvent<Call>) => {
  await ready;
  try {
    const value = calls[data.name](...data.args);
    const transfer = value instanceof ArrayBuffer ? [value] : [];
    self.postMessage({ id: data.id, value }, { transfer });
  } catch (error) {
    self.postMessage({
      id: data.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
