// Lyssna's romanization (crates/lyric-romanize) for the website. Japanese's
// dictionary makes it large, so it is fetched gzipped and only on first use.
import init, { romanize } from "./romanize/romanize_web.js";
import packedUrl from "./romanize/romanize_web_bg.wasm.gz?url";

let ready: Promise<unknown> | undefined;

async function load() {
  const response = await fetch(packedUrl);
  if (!response.ok) throw new Error("Couldn't download romanization");
  const packed = await response.arrayBuffer();
  const head = new Uint8Array(packed, 0, 2);
  // A server may already have unpacked it for a gzip Content-Encoding.
  const bytes =
    head[0] === 0x1f && head[1] === 0x8b
      ? await new Response(
          new Blob([packed])
            .stream()
            .pipeThrough(new DecompressionStream("gzip")),
        ).arrayBuffer()
      : packed;
  return init({ module_or_path: bytes });
}

self.onmessage = async ({
  data,
}: MessageEvent<{ id: number; lines: unknown; options: unknown }>) => {
  try {
    ready ??= load().catch((error) => {
      ready = undefined;
      throw error;
    });
    await ready;
    const value = JSON.parse(
      romanize(JSON.stringify(data.lines), JSON.stringify(data.options)),
    );
    self.postMessage({ id: data.id, value });
  } catch (error) {
    self.postMessage({
      id: data.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
