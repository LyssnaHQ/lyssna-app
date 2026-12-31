import { fillSpectrogramPixels, type VolumeScale } from "./ttml-spectrogram";

export const MAX_IMAGE_WIDTH = 16384;
const IMAGE_ROWS = 512;

/** Tiles across the song, and how wide each may be for one image. */
export function imagePlan(durationMs: number, tileMs: number) {
  const tiles = Math.max(1, Math.ceil(durationMs / tileMs));
  const columns = Math.max(
    1,
    Math.min(512, Math.floor(MAX_IMAGE_WIDTH / tiles)),
  );
  const width = Math.max(1, Math.round((durationMs / tileMs) * columns));
  return { tiles, columns, width };
}

/** The whole song's spectrogram, in the colours on screen, as a PNG. */
export async function spectrogramImage({
  durationMs,
  tileMs,
  load,
  palette,
  gain,
  volumeScale,
}: {
  durationMs: number;
  tileMs: number;
  load: (index: number, columns: number, rows: number) => Promise<Float32Array>;
  palette: Uint32Array;
  gain: number;
  volumeScale: VolumeScale;
}): Promise<Blob> {
  const { tiles, columns, width } = imagePlan(durationMs, tileMs);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = IMAGE_ROWS;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("the image couldn't be created");
  const tile = context.createImageData(columns, IMAGE_ROWS);
  const pixels = new Uint32Array(tile.data.buffer);
  const CONCURRENCY = 4;
  const inflight = new Map<number, Promise<Float32Array>>();
  const queue = (index: number) => {
    if (index < tiles && !inflight.has(index))
      inflight.set(index, load(index, columns, IMAGE_ROWS));
  };
  for (let i = 0; i < Math.min(CONCURRENCY, tiles); i++) queue(i);
  for (let index = 0; index < tiles; index++) {
    queue(index + CONCURRENCY);
    const levels = await inflight.get(index)!;
    inflight.delete(index);
    if (levels.length !== pixels.length)
      throw new Error("part of the song is missing");
    fillSpectrogramPixels(levels, pixels, palette, gain, volumeScale);
    context.putImageData(tile, index * columns, 0);
  }
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error("the image couldn't be saved")),
      "image/png",
    ),
  );
}
