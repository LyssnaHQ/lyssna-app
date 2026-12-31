import { useEffect, useState } from "react";
import * as engine from "./lyric-engine";

type Rgb = [number, number, number];

/**
 * Picks a header colour from RGBA pixels the way Spotify does: the most
 * common vivid hue, darkened enough for white text to stay readable.
 */
export function headerColor(pixels: Uint8ClampedArray): Rgb {
  const bytes = new Uint8Array(
    pixels.buffer,
    pixels.byteOffset,
    pixels.byteLength,
  );
  const rgb = engine.headerColor(bytes);
  return [rgb[0], rgb[1], rgb[2]];
}

const cache = new Map<string, string>();
const MAX_CACHE = 256;

function rememberColor(url: string, value: string) {
  if (cache.size >= MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(url, value);
}

/** Header colour for an artwork URL, or undefined until it is known. */
export function useArtworkColor(url?: string) {
  const [color, setColor] = useState(() => (url ? cache.get(url) : undefined));
  useEffect(() => {
    if (!url) return setColor(undefined);
    const known = cache.get(url);
    if (known) return setColor(known);
    setColor(undefined);
    let live = true;
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.decoding = "async";
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 24;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) return;
        context.drawImage(image, 0, 0, 24, 24);
        const rgb = headerColor(context.getImageData(0, 0, 24, 24).data);
        const value = `rgb(${rgb.join(" ")})`;
        rememberColor(url, value);
        if (live) setColor(value);
      } catch {
        // Artwork without CORS headers cannot be sampled; keep the default.
      }
    };
    image.src = url;
    return () => {
      live = false;
    };
  }, [url]);
  return color;
}
