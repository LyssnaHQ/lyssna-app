import { useEffect, useRef } from "react";
import { rpc } from "./bridge";
import { frameDue } from "./frame-cap";
import { shape } from "./level-bars";

/** The song's spectrum as bars around a ring, in the story's colour. */
export function WrappedRing({
  playing,
  still,
}: {
  playing: boolean;
  still: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef(playing);
  live.current = playing;
  const spectrum = useRef<() => void>(undefined);
  useEffect(() => {
    if (playing) spectrum.current?.();
  }, [playing]);
  useEffect(() => {
    let targets: number[] = [];
    let shown: number[] = [];
    let peaks: number[] = [];
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polling = false;
    const poll = async () => {
      if (!live.current || still) {
        polling = false;
        targets = targets.map(() => 0);
        return;
      }
      polling = true;
      try {
        const bytes = await rpc<number[]>("audio_spectrum");
        if (Array.isArray(bytes)) {
          if (peaks.length !== bytes.length) {
            peaks = bytes.map(() => 0.6);
            shown = bytes.map(() => 0);
          }
          targets = bytes.map((byte, index) => {
            const level = byte / 255;
            peaks[index] = Math.max(level, peaks[index] * 0.997, 0.5);
            return shape(level / peaks[index], 0.3);
          });
        }
      } catch {
        targets = targets.map(() => 0);
      }
      if (!stopped) timer = setTimeout(poll, 33);
    };
    spectrum.current = () => {
      if (!polling) void poll();
    };
    spectrum.current();
    let turn = 0;
    let last = 0;
    let frame = requestAnimationFrame(function draw(time) {
      if (!frameDue(last, time) || (still && last && time - last < 500)) {
        frame = requestAnimationFrame(draw);
        return;
      }
      const element = canvas.current;
      const context = element?.getContext("2d");
      if (element && context && element.clientWidth > 16) {
        const ratio = window.devicePixelRatio || 1;
        const size = Math.round(element.clientWidth * ratio);
        if (element.width !== size) {
          element.width = size;
          element.height = size;
        }
        const step = last ? Math.min(time - last, 50) : 16;
        last = time;
        if (!still) turn += step * 0.00008;
        const frames = (step * 60) / 1000;
        shown = shown.map((value, index) => {
          const target = targets[index] ?? 0;
          const kept = target > value ? 0.5 : 0.86;
          return target + (value - target) * kept ** frames;
        });
        const colour =
          getComputedStyle(element).getPropertyValue("--wrapped-accent") ||
          "#cded74";
        const centre = size / 2;
        const inner = size * 0.3;
        const reach = size * 0.15;
        const bars = Math.max(shown.length, 24) * 2;
        const width = ((Math.PI * 2 * inner) / bars) * 0.42;
        context.clearRect(0, 0, size, size);
        context.lineCap = "round";
        context.lineWidth = width;
        context.strokeStyle = colour.trim();
        context.globalAlpha = 0.85;
        context.beginPath();
        context.arc(centre, centre, inner - width, 0, Math.PI * 2);
        context.lineWidth = Math.max(2, size * 0.012);
        context.stroke();
        context.lineWidth = width;
        for (let bar = 0; bar < bars; bar++) {
          // Mirrored, so low notes meet at the top and bottom.
          const index = bar < bars / 2 ? bar : bars - 1 - bar;
          const level = shown[index] ?? 0;
          const angle = turn + (bar / bars) * Math.PI * 2;
          const length = width * 0.6 + level * reach;
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          context.globalAlpha = 0.35 + level * 0.55;
          context.beginPath();
          context.moveTo(centre + cos * inner, centre + sin * inner);
          context.lineTo(
            centre + cos * (inner + length),
            centre + sin * (inner + length),
          );
          context.stroke();
        }
      }
      frame = requestAnimationFrame(draw);
    });
    return () => {
      stopped = true;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, [still]);
  return <canvas ref={canvas} className="wrapped-ring" aria-hidden />;
}
