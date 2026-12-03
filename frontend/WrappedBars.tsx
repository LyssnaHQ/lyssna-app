import { useEffect, useRef } from "react";
import { rpc } from "./bridge";
import { shape } from "./level-bars";

const BARS = 5;

/** A few live spectrum bars, for the pick that is playing. */
export function WrappedBars() {
  const bars = useRef<(HTMLElement | null)[]>([]);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let peak = 0.5;
    const shown = Array<number>(BARS).fill(0.15);
    const poll = async () => {
      try {
        const bytes = await rpc<number[]>("audio_spectrum");
        if (Array.isArray(bytes) && bytes.length >= BARS) {
          // Spotify's spectrum is bass-heavy; the low half carries the beat.
          const span = Math.floor(bytes.length / 2 / BARS) || 1;
          for (let bar = 0; bar < BARS; bar++) {
            const band = bytes.slice(bar * span, (bar + 1) * span);
            const level = Math.max(...band) / 255;
            peak = Math.max(level, peak * 0.995, 0.4);
            const target = Math.max(0.15, shape(level / peak, 0.3));
            shown[bar] +=
              (target - shown[bar]) * (target > shown[bar] ? 0.6 : 0.25);
            bars.current[bar]?.style.setProperty(
              "--level",
              shown[bar].toFixed(3),
            );
          }
        }
      } catch {
        // No audio yet; the bars rest low.
      }
      if (!stopped) timer = setTimeout(poll, 40);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);
  return (
    <i className="wrapped-bars" aria-hidden>
      {Array.from({ length: BARS }, (_, at) => (
        <b key={at} ref={(bar) => void (bars.current[at] = bar)} />
      ))}
    </i>
  );
}
