import { useEffect, useRef } from "react";
import { frameDue } from "./frame-cap";
import { listenToLevels } from "./level-bars";
import { onWindowShown, windowShown } from "./volume-duck";

const POINTS = 120;
const RADIUS = 26;
const CENTRE = { x: 50, y: 50 };
const FOCUS = -Math.PI / 4;
const ECHO_LAG_MS = [83, 167];
const MAX_HISTORY_MS = 220;

const ANGLES = new Float32Array(POINTS + 1);
const COS = new Float32Array(POINTS + 1);
const SIN = new Float32Array(POINTS + 1);
const REACH = new Float32Array(POINTS + 1);
for (let index = 0; index <= POINTS; index++) {
  const angle = (index / POINTS) * Math.PI * 2;
  ANGLES[index] = angle;
  COS[index] = Math.cos(angle);
  SIN[index] = Math.sin(angle);
  const facing = Math.cos(angle - FOCUS);
  REACH[index] = facing > 0 ? facing ** 2.5 : 0;
}

function buildPath(radii: Float32Array) {
  let path = "";
  for (let index = 0; index <= POINTS; index++) {
    const r = radii[index];
    const x = CENTRE.x + r * COS[index];
    const y = CENTRE.y + r * SIN[index];
    path += `${index ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`;
  }
  return `${path}Z`;
}

function fillRadii(
  out: Float32Array,
  level: number,
  time: number,
  spread: number,
  floor?: Float32Array,
) {
  const pinchAt = FOCUS - 0.3 + Math.sin(time * 0.9) * 0.2;
  const swell = 0.2 + Math.sin(time * 1.7) * 0.04;
  const pinchStrength = swell * 0.7 + 0.04;
  for (let index = 0; index <= POINTS; index++) {
    const reach = REACH[index];
    let r = RADIUS;
    if (reach > 0 && level > 0) {
      let diff = ANGLES[index] - pinchAt;
      if (diff > Math.PI) diff -= Math.PI * 2;
      else if (diff < -Math.PI) diff += Math.PI * 2;
      const pinch = Math.exp(-((diff / 0.28) ** 2));
      r = RADIUS * (1 + level * reach * (swell + spread - pinch * pinchStrength));
    }
    out[index] = floor ? Math.max(r, floor[index]) : r;
  }
}

const ROUND = (() => {
  const flat = new Float32Array(POINTS + 1).fill(RADIUS);
  return buildPath(flat);
})();

/** The DJ ring: a still green circle whose upper right bends with the DJ's
 *  voice, two blue copies trailing behind the bend. */
export function DJVoiceRing({ live }: { live: boolean }) {
  const ring = useRef<SVGPathElement>(null);
  const echoes = useRef<(SVGPathElement | null)[]>([]);
  useEffect(() => {
    const paths = [ring.current, ...echoes.current];
    for (const path of paths) path?.setAttribute("d", ROUND);
    if (!live) return;
    let target = 0;
    let peak = 0.4;
    let level = 0;
    let time = 0;
    let last = performance.now();
    let drawnAt = 0;
    let wasSilent = true;
    const history: { at: number; level: number; time: number }[] = [];
    const currentRadii = new Float32Array(POINTS + 1);
    const echoRadii = new Float32Array(POINTS + 1);
    let stopLevels: (() => void) | undefined;
    let frame = 0;

    const sampleAt = (at: number) => {
      for (let i = history.length - 1; i >= 0; i--) {
        if (history[i].at <= at) return history[i];
      }
      return history[0] ?? { at, level, time };
    };

    const draw = (now: number) => {
      frame = 0;
      if (!windowShown()) return;
      if (!frameDue(drawnAt, now)) {
        frame = requestAnimationFrame(draw);
        return;
      }
      const step = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      drawnAt = now;
      const alpha =
        target > level ? 1 - 0.65 ** (step * 60) : 1 - 0.9 ** (step * 60);
      level += (target - level) * alpha;
      if (level < 0.0005 && target < 0.0005) level = 0;
      time += step * (0.8 + level * 1.6);
      history.push({ at: now, level, time });
      while (history.length > 2 && now - history[1].at > MAX_HISTORY_MS) {
        history.shift();
      }
      const maxLevel = history.reduce((m, h) => Math.max(m, h.level), level);
      if (maxLevel < 0.001) {
        if (!wasSilent) {
          wasSilent = true;
          ring.current?.setAttribute("d", ROUND);
          for (const echo of echoes.current) echo?.setAttribute("d", ROUND);
        }
        frame = requestAnimationFrame(draw);
        return;
      }
      wasSilent = false;
      fillRadii(currentRadii, level, time, 0);
      ring.current?.setAttribute("d", buildPath(currentRadii));
      ECHO_LAG_MS.forEach((lagMs, index) => {
        const past = sampleAt(now - lagMs);
        fillRadii(
          echoRadii,
          past.level,
          past.time,
          0.1 * (index + 1),
          currentRadii,
        );
        echoes.current[index]?.setAttribute("d", buildPath(echoRadii));
      });
      frame = requestAnimationFrame(draw);
    };

    const sync = () => {
      if (windowShown()) {
        if (!stopLevels) {
          stopLevels = listenToLevels(([low, mid, high]) => {
            const voice = low * 0.25 + mid * 0.55 + high * 0.2;
            peak = Math.max(voice, peak * 0.996, 0.4);
            target = Math.min(1, Math.max(0, (voice / peak - 0.3) / 0.7));
          });
        }
        last = performance.now();
        if (!frame) frame = requestAnimationFrame(draw);
      } else {
        stopLevels?.();
        stopLevels = undefined;
        cancelAnimationFrame(frame);
        frame = 0;
      }
    };

    const stopShown = onWindowShown(sync);
    sync();
    return () => {
      stopLevels?.();
      cancelAnimationFrame(frame);
      stopShown();
    };
  }, [live]);
  return (
    <svg className="dj-voice-ring" viewBox="10 10 80 80" aria-hidden="true">
      {ECHO_LAG_MS.map((lag, index) => (
        <path
          key={lag}
          ref={(path) => {
            echoes.current[index] = path;
          }}
          className={`echo echo-${index + 1}`}
        />
      )).reverse()}
      <path ref={ring} className="ring" />
    </svg>
  );
}
