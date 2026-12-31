import init, { initSync } from "./lyric_engine.js";
import wasmUrl from "./lyric_engine_bg.wasm?url";

let instance: Awaited<ReturnType<typeof init>>;
if (import.meta.env?.VITEST) {
  const { readFileSync } = await import("node:fs");
  const bytes = readFileSync(
    new URL("./lyric_engine_bg.wasm", import.meta.url),
  );
  instance = initSync({ module: bytes });
} else {
  instance = await init({ module_or_path: wasmUrl });
}

export const wasmMemory = () => instance.memory;

export * from "./lyric_engine.js";
