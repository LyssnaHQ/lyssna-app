import { useEffect, useRef } from "react";
import { frameDue } from "./frame-cap";
import { SLIDE_END } from "./layout-transition";
import { onWindowShown, windowShown } from "./volume-duck";

type Ember = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  born: number;
  life: number;
  sway: number;
  image: HTMLCanvasElement;
};

/** A bright core in a soft halo, drawn once per colour. */
function sprite(colour: string) {
  const image = document.createElement("canvas");
  image.width = image.height = 64;
  const ctx = image.getContext("2d");
  if (!ctx) return image;
  const light = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  light.addColorStop(0, "#000");
  light.addColorStop(0.16, "#000c");
  light.addColorStop(0.34, "#0003");
  light.addColorStop(1, "#0000");
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, 64, 64);
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = colour;
  ctx.fillRect(0, 0, 64, 64);
  return image;
}

/** Embers rise around the last ten numbers, thicker every second, then
 *  scatter outwards at midnight. */
export function NewYearEmbers({ at }: { at: number }) {
  const surface = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = surface.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const images = ["#ffffff", "#ffe2a8", getComputedStyle(canvas).color].map(
      sprite,
    );
    const embers: Ember[] = [];
    let frame = 0,
      last = -Infinity,
      owed = 0,
      burst = Date.now() > at;
    const pick = () => images[Math.floor(Math.random() * images.length)];
    const tick = (time: number) => {
      frame = 0;
      if (!windowShown()) return;
      frame = requestAnimationFrame(tick);
      if (!frameDue(last, time)) return;
      const step = Math.min(0.05, Math.max(0, (time - last) / 1000));
      last = time;
      const { width, height } = canvas;
      if (!width || !height) return;
      const scale = height / 900;
      const middle = width / 2;
      const wide = Math.max(1, width / height);
      const left = (at - Date.now()) / 1000;
      if (left > 0) {
        owed += step * wide * (14 + 10 * Math.max(0, 10 - left));
        for (; owed >= 1; owed--)
          embers.push({
            x: Math.random() * width,
            y: height + 8,
            vx: 0,
            vy: -(90 + Math.random() * 150) * scale,
            size: (0.8 + Math.random() * 2) * scale,
            born: time,
            life: 3 + Math.random() * 3,
            sway: Math.random() * 6.28,
            image: pick(),
          });
      } else if (!burst) {
        burst = true;
        for (let i = 0; i < 220 * wide; i++) {
          const angle = Math.random() * 6.28;
          const speed = (120 + Math.random() ** 0.5 * 760) * scale;
          embers.push({
            x: middle,
            y: height * 0.5,
            vx: Math.cos(angle) * speed * wide * 1.2,
            vy: Math.sin(angle) * speed,
            size: (1 + Math.random() * 2.6) * scale,
            born: time,
            life: 1.6 + Math.random() * 2.8,
            sway: Math.random() * 6.28,
            image: pick(),
          });
        }
      }
      ctx.clearRect(0, 0, width, height);
      ctx.globalCompositeOperation = "lighter";
      for (let i = embers.length - 1; i >= 0; i--) {
        if (time - embers[i].born >= embers[i].life * 1000) {
          embers[i] = embers[embers.length - 1];
          embers.pop();
        }
      }
      for (const ember of embers) {
        const age = (time - ember.born) / 1000;
        if (burst) {
          const drag = Math.exp(-1.7 * step);
          ember.vx *= drag;
          ember.vy = ember.vy * drag + 70 * scale * step;
        }
        ember.x +=
          (ember.vx + Math.sin(age * 1.6 + ember.sway) * 16 * scale) * step;
        ember.y += ember.vy * step;
        const fade = 1 - age / ember.life;
        ctx.globalAlpha =
          fade * (0.7 + 0.3 * Math.sin(age * 11 + ember.sway * 3));
        const reach = ember.size * 5;
        ctx.drawImage(
          ember.image,
          ember.x - reach,
          ember.y - reach,
          reach * 2,
          reach * 2,
        );
      }
    };
    const applySize = () => {
      if (canvas.closest(".workspace[data-sliding]")) return;
      const nextWidth = Math.max(1, Math.round(canvas.clientWidth));
      const nextHeight = Math.max(1, Math.round(canvas.clientHeight));
      if (canvas.width !== nextWidth || canvas.height !== nextHeight) {
        canvas.width = nextWidth;
        canvas.height = nextHeight;
      }
    };
    const resize = new ResizeObserver(applySize);
    resize.observe(canvas);
    window.addEventListener(SLIDE_END, applySize);
    applySize();
    const sync = () => {
      if (windowShown()) {
        last = performance.now();
        if (!frame) frame = requestAnimationFrame(tick);
      } else {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    };
    const stopShown = onWindowShown(sync);
    sync();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      window.removeEventListener(SLIDE_END, applySize);
      stopShown();
    };
  }, [at]);
  return (
    <canvas ref={surface} className="new-year-embers" aria-hidden="true" />
  );
}
