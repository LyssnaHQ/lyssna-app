import { useEffect, useState } from "react";

/** Lyrics are full size on a display whose short side is 1440 px or more and
 *  shrink to 75% on one of 900 px. The window's own size never matters. */
export function displayScale(width: number, height: number) {
  const short = Math.min(width, height);
  if (!(short > 0)) return 1;
  return 0.75 + 0.25 * Math.max(0, Math.min(1, (short - 900) / 540));
}

const measure = () => displayScale(screen.width, screen.height);

/** Follows the display the window is on. */
export function useDisplayScale() {
  const [scale, setScale] = useState(measure);
  useEffect(() => {
    const update = () => setScale(measure());
    update();
    addEventListener("resize", update);
    addEventListener("focus", update);
    return () => {
      removeEventListener("resize", update);
      removeEventListener("focus", update);
    };
  }, []);
  return scale;
}

export function useLyricSizeStyle(size: number) {
  const scale = useDisplayScale();
  return {
    "--lyric-size": `${Math.round(size * 1.6 * scale)}px`,
    "--lyrics-display-scale": scale,
  };
}
