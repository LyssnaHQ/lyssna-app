import { useEffect, useRef } from "react";
import { fireworkAudio } from "./firework-audio";
import { frameDue } from "./frame-cap";
import { SLIDE_END } from "./layout-transition";
import { onWindowShown, windowShown } from "./volume-duck";
import { LyricAnimator } from "./lyric-animator";

const palettes = [
  ["#ffb84d", "#fff1d0"],
  ["#ff5d7a", "#ffd9df"],
  ["#5cb8ff", "#e0f2ff"],
  ["#b48cff", "#efe5ff"],
  ["#4fe0c0", "#dcfff6"],
];

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const flightMs = 850;

function randomWord(canvas: HTMLCanvasElement) {
  const root = canvas
    .closest(".lyrics-page")
    ?.querySelector(".lyrics-body :is(.lyric-scroll, .gravity-stage)");
  if (!root) return;
  const animator = LyricAnimator.forRoot(root);
  const bounds = canvas.getBoundingClientRect();
  if (!animator || !bounds.width || !bounds.height) return;
  const clip = root.getBoundingClientRect();
  const bottom = Math.min(bounds.bottom, clip.bottom);
  const top = Math.max(bounds.top, clip.top);
  const launchLine = top + ((bottom - top) * 2) / 3;
  const sx = canvas.width / bounds.width;
  const sy = canvas.height / bounds.height;
  const candidates: HTMLElement[] = [];
  const rows = root.querySelectorAll<HTMLElement>(".lyric-line");
  if (rows.length) {
    for (const row of rows) {
      const box = row.getBoundingClientRect();
      if (!box.height || box.bottom < launchLine || box.top > bottom) continue;
      row
        .querySelectorAll<HTMLElement>(
          ".lyric-main :is(.lyric-word, .highlighter-word, .lyric-plain > span)",
        )
        .forEach((el) => candidates.push(el));
    }
  } else {
    root
      .querySelectorAll<HTMLElement>(
        ".gravity-word:not(.exiting) :is(.lyric-word, .highlighter-word)",
      )
      .forEach((el) => candidates.push(el));
  }
  // Sample without replacement until a visible word has enough time to fly.
  while (candidates.length) {
    const pick = Math.floor(Math.random() * candidates.length);
    const word = candidates[pick];
    candidates[pick] = candidates[candidates.length - 1];
    candidates.pop();
    if (word.hasAttribute("data-lyric-launched")) continue;
    const text = word.textContent?.trim();
    if (!text) continue;
    const box = word.getBoundingClientRect();
    if (
      !box.width ||
      !box.height ||
      box.bottom > bottom ||
      box.top < top ||
      box.top + box.height / 2 < launchLine ||
      box.left < bounds.left ||
      box.right > bounds.right
    )
      continue;
    const parts = word.querySelectorAll<HTMLElement>(".lyric-syllable");
    const row = word.closest<HTMLElement>(".lyric-line");
    const start = Number(
      parts[0]?.dataset.start ?? row?.dataset.lineStart ?? 0,
    );
    const end = Number(
      parts[parts.length - 1]?.dataset.end ?? row?.dataset.lineEnd ?? Infinity,
    );
    const style = getComputedStyle(parts[0] ?? word);
    if (
      style.visibility !== "visible" ||
      !animator.launchWord(word, start, end, flightMs)
    )
      continue;
    const x = (box.left + box.width / 2 - bounds.left) * sx;
    const y = (box.top + box.height / 2 - bounds.top) * sy;
    const font = `${style.fontStyle} ${style.fontWeight} ${parseFloat(style.fontSize) * sy}px ${style.fontFamily}`;
    return { text, x, y, font, width: box.width * sx, height: box.height * sy };
  }
}

// Rasterize the moving text and its glow once, before rotating and scaling it in flight.
function renderWord(
  page: Document,
  word: NonNullable<ReturnType<typeof randomWord>>,
  colour: string,
) {
  const image = page.createElement("canvas");
  image.width = Math.ceil(word.width + 64);
  image.height = Math.ceil(word.height + 64);
  const ctx = image.getContext("2d");
  if (!ctx) return;
  ctx.font = word.font;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.shadowBlur = 14;
  ctx.shadowColor = colour;
  ctx.fillStyle = "#ffffff";
  ctx.fillText(word.text, image.width / 2, image.height / 2, word.width);
  return image;
}

function rocket(
  time: number,
  index: number,
  canvas: HTMLCanvasElement,
  finale: boolean,
) {
  const { width, height } = canvas;
  const word = randomWord(canvas);
  // Aim three of each five bursts left, independent of the lyrics column.
  const side = [-1, 1, -1, 1, -1][index % 5];
  const x = width * (0.5 + side * (0.06 + Math.random() * 0.32));
  const band = index % 3;
  const burstY = height * (0.13 + band * 0.15 + Math.random() * 0.11);
  const y = word ? Math.min(burstY, word.y * 0.72) : burstY;
  const leftward = word && word.x - x > width * 0.16;
  const clearance = word ? height - word.y - word.height / 2 - 12 : 0;
  const dip =
    leftward && clearance > height * 0.04 && Math.random() < 0.55
      ? Math.min(clearance, height * (0.07 + Math.random() * 0.07))
      : 0;
  if (index || word) time += flightMs;
  const radius =
    Math.min(width * 0.29, height * 0.39, 290) * (0.68 + Math.random() * 0.32);
  const colours = palettes[index % palettes.length];
  const count = finale ? 170 : 120;
  const sparks = Array.from({ length: count }, (_, i) => {
    const angle = i * 2.39996;
    const inner = i % 3 === 0;
    const speed = radius * (inner ? 0.46 : 1) * (0.8 + Math.random() * 0.35);
    return {
      dx: Math.cos(angle) * speed,
      dy: Math.sin(angle) * speed,
      life: 1.25 + Math.random() * 0.9,
      colour: colours[Number(inner)],
      phase: Math.random() * 6,
    };
  });
  const rotation = Math.random() * Math.PI * 2;
  const letters = word
    ? Array.from(graphemes.segment(word.text), ({ segment }, i) => {
        const angle = rotation + i * 2.39996;
        const speed = radius * (0.8 + Math.random() * 0.8);
        return {
          segment,
          dx: Math.cos(angle) * speed,
          dy: Math.sin(angle) * speed,
          spin: (Math.random() - 0.5) * 9,
          life: 1.1 + Math.random() * 0.85,
        };
      })
    : [];
  const image = word && renderWord(canvas.ownerDocument, word, colours[0]);
  return {
    time,
    x,
    y,
    side,
    dip,
    radius,
    sparks,
    colours,
    word,
    letters,
    image,
  };
}

const GLOW_SPRITE_SIZE = 64;
const glowSprites = new Map<string, HTMLCanvasElement>();

function glowSprite(colour: string) {
  let sprite = glowSprites.get(colour);
  if (sprite) return sprite;
  sprite = document.createElement("canvas");
  sprite.width = GLOW_SPRITE_SIZE;
  sprite.height = GLOW_SPRITE_SIZE;
  const ctx = sprite.getContext("2d");
  if (ctx) {
    const half = GLOW_SPRITE_SIZE / 2;
    const light = ctx.createRadialGradient(half, half, 0, half, half, half);
    light.addColorStop(0, "#ffffff");
    light.addColorStop(0.2, colour);
    light.addColorStop(1, colour + "00");
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, GLOW_SPRITE_SIZE, GLOW_SPRITE_SIZE);
  }
  glowSprites.set(colour, sprite);
  return sprite;
}

function glow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  colour: string,
) {
  ctx.drawImage(glowSprite(colour), x - size, y - size, size * 2, size * 2);
}

function draw(
  ctx: CanvasRenderingContext2D,
  shell: ReturnType<typeof rocket>,
  time: number,
  height: number,
) {
  const { x, y, radius, side, dip, colours, sparks } = shell;
  const age = (time - shell.time) / 1000;
  if (age < 0 && shell.word) {
    const word = shell.word;
    const progress = Math.max(0, 1 + (time - shell.time) / flightMs);
    ctx.save();
    ctx.lineCap = "round";
    ctx.strokeStyle = colours[0];
    ctx.beginPath();
    let px = word.x,
      py = word.y;
    for (let i = 16; i >= 0; i--) {
      const t = Math.max(0, progress - i * 0.021);
      const travel = t * (2 - t);
      if (dip) {
        // Carry the word left through the low point, then sweep upward.
        // Both curves have zero vertical speed where they meet.
        const turn = 0.28;
        const rise = Math.max(0, (t - turn) / (1 - turn));
        px = word.x + (x - word.x) * travel;
        py =
          t < turn
            ? word.y + dip * (1 - (1 - t / turn) ** 2)
            : word.y + dip + (y - word.y - dip) * rise * rise * (3 - 2 * rise);
      } else {
        px = word.x + (x - word.x) * t * t * (3 - 2 * t);
        py = word.y + (y - word.y) * travel;
      }
      ctx.globalAlpha = (1 - i / 16) ** 2;
      ctx.lineWidth = 1 + 3 * ctx.globalAlpha;
      if (i < 16) {
        ctx.lineTo(px, py);
        ctx.stroke();
        ctx.beginPath();
      }
      ctx.moveTo(px, py);
    }
    ctx.translate(px, py);
    ctx.rotate(
      dip
        ? -Math.sin(progress * 2 * Math.PI) * 0.32
        : Math.sign(x - word.x) * Math.sin(progress * Math.PI) * 0.26,
    );
    const scale = 1 - 0.65 * progress ** 2;
    ctx.scale(scale, scale);
    const image = shell.image;
    if (image) ctx.drawImage(image, -image.width / 2, -image.height / 2);
    else {
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#ffffff";
      ctx.fillText(word.text, 0, 0, word.width);
    }
    ctx.restore();
    return;
  }
  if (age < 0) {
    const rise = (shell.time - time) / flightMs;
    for (let i = 0; i < 14; i++) {
      const t = rise + i * 0.013;
      ctx.globalAlpha = (1 - i / 14) ** 2;
      glow(
        ctx,
        x - side * radius * t * 0.6,
        y + (height - y) * t * t,
        i ? 4 : 10,
        colours[1],
      );
    }
    return;
  }
  if (age < 0.48) {
    ctx.globalAlpha = 0.68 * (1 - age / 0.48) ** 2;
    glow(ctx, x, y, radius * (0.32 + age), colours[0]);
  }
  // Air resistance shortens trails as gravity bends the falling embers.
  const tail = Math.max(0, age - 0.13);
  const distance = 1 - Math.exp(-age * 2.25);
  const previous = 1 - Math.exp(-tail * 2.25);
  const gravity = radius * 0.18;
  const BUCKETS = 5;
  const groups = new Map<string, number[][]>();
  const tips: number[][] = Array.from({ length: BUCKETS }, () => []);
  for (const spark of sparks) {
    if (age >= spark.life) continue;
    const px = x + spark.dx * distance;
    const py = y + spark.dy * distance + gravity * age * age;
    const tx = x + spark.dx * previous;
    const ty = y + spark.dy * previous + gravity * tail * tail;
    const alpha =
      (1 - age / spark.life) ** 0.8 *
      (0.8 + 0.2 * Math.sin(age * 19 + spark.phase));
    const bucket = Math.min(BUCKETS - 1, Math.max(0, Math.floor(alpha * BUCKETS)));
    let byBucket = groups.get(spark.colour);
    if (!byBucket) {
      byBucket = Array.from({ length: BUCKETS }, () => []);
      groups.set(spark.colour, byBucket);
    }
    byBucket[bucket].push(tx, ty, px, py);
    tips[bucket].push(px, py);
  }
  for (const [colour, byBucket] of groups) {
    ctx.strokeStyle = colour;
    for (let bucket = 0; bucket < BUCKETS; bucket++) {
      const segs = byBucket[bucket];
      if (!segs.length) continue;
      ctx.globalAlpha = (bucket + 0.5) / BUCKETS;
      ctx.beginPath();
      for (let i = 0; i < segs.length; i += 4) {
        ctx.moveTo(segs[i], segs[i + 1]);
        ctx.lineTo(segs[i + 2], segs[i + 3]);
      }
      ctx.stroke();
    }
  }
  ctx.fillStyle = "#ffffff";
  for (let bucket = 0; bucket < BUCKETS; bucket++) {
    const pts = tips[bucket];
    if (!pts.length) continue;
    ctx.globalAlpha = (bucket + 0.5) / BUCKETS;
    for (let i = 0; i < pts.length; i += 2) {
      ctx.fillRect(pts[i] - 1, pts[i + 1] - 1, 2, 2);
    }
  }
  if (!shell.word) return;
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = colours[1];
  for (const letter of shell.letters) {
    if (age >= letter.life) continue;
    const progress = age / letter.life;
    ctx.save();
    ctx.translate(
      x + letter.dx * distance,
      y + letter.dy * distance + gravity * age * age * 1.8,
    );
    ctx.rotate(letter.spin * age);
    const size = 0.35 * (1 - progress) + 0.5 * Math.sin(Math.PI * progress);
    ctx.scale(size, size);
    ctx.globalAlpha = 1 - progress ** 2;
    ctx.fillText(letter.segment, 0, 0);
    ctx.restore();
  }
  ctx.restore();
}

export function NewYearFireworks({
  finale,
  ends,
  volume,
  playerVolume,
}: {
  finale: boolean;
  ends: number;
  volume: number;
  /** The player's volume, 0 to 1. */
  playerVolume: () => number;
}) {
  const surface = useRef<HTMLCanvasElement>(null);
  const sound = useRef<ReturnType<typeof fireworkAudio>>(undefined);
  const level = useRef(volume);
  const player = useRef(playerVolume);
  player.current = playerVolume;
  useEffect(() => {
    level.current = volume;
    sound.current?.setVolume(volume);
  }, [volume]);
  useEffect(() => {
    const canvas = surface.current;
    const view = canvas?.ownerDocument.defaultView;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !view || !ctx) return;
    const reduced = view.matchMedia("(prefers-reduced-motion: reduce)");
    let shells: ReturnType<typeof rocket>[] = [];
    let activeFont = "";
    let frame = 0,
      next = 0,
      last = -Infinity,
      index = 0;
    const tick = (time: number) => {
      if (!windowShown() || reduced.matches) return;
      frame = view.requestAnimationFrame(tick);
      if (!frameDue(last, time)) return;
      last = time;
      const { width, height } = canvas;
      ctx.clearRect(0, 0, width, height);
      const remaining = ends - Date.now();
      if (remaining < 900)
        canvas.style.opacity = String(Math.max(0, remaining / 900));
      if (time >= next && remaining > 1700) {
        const shell = rocket(time, index++, canvas, finale);
        shells.push(shell);
        if (level.current > 0) {
          if (!sound.current) {
            sound.current = fireworkAudio(() => player.current());
            sound.current?.setVolume(level.current);
          }
          sound.current?.rocket(shell.time - time, shell.x / width);
        }
        // Launch in pairs at midnight, then build to a faster closing volley.
        const interval = remaining < 4300 ? 320 : index % 2 ? 230 : 840;
        next = time + (finale ? interval : 950);
      }
      shells = shells.filter((shell) => time - shell.time < 2150);
      ctx.globalCompositeOperation = "lighter";
      ctx.lineWidth = 2.1;
      ctx.lineCap = "round";
      for (const shell of shells) {
        // Set the font outside draw's save/restore so it survives across frames.
        if (shell.word && shell.word.font !== activeFont) {
          activeFont = shell.word.font;
          ctx.font = activeFont;
        }
        draw(ctx, shell, time, height);
      }
    };
    const restart = () => {
      view.cancelAnimationFrame(frame);
      sound.current?.close();
      sound.current = undefined;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      shells = [];
      activeFont = "";
      canvas.style.opacity = "";
      next = index = 0;
      if (windowShown() && !reduced.matches && canvas.width && canvas.height)
        frame = view.requestAnimationFrame(tick);
    };
    const applySize = (width: number, height: number) => {
      const scale = Math.min(
        view.devicePixelRatio || 1,
        1600 / Math.max(1, width, height),
      );
      const nextWidth = Math.max(1, Math.round(width * scale));
      const nextHeight = Math.max(1, Math.round(height * scale));
      if (canvas.width === nextWidth && canvas.height === nextHeight) return;
      canvas.width = nextWidth;
      canvas.height = nextHeight;
      restart();
    };
    const size = new ResizeObserver(([entry]) => {
      if (canvas.closest(".workspace[data-sliding]")) return;
      applySize(entry.contentRect.width, entry.contentRect.height);
    });
    const onSlideEnd = () =>
      applySize(canvas.clientWidth, canvas.clientHeight);
    size.observe(canvas);
    view.addEventListener(SLIDE_END, onSlideEnd);
    let shown = windowShown();
    const stopWatching = onWindowShown(() => {
      if (shown === windowShown()) return;
      shown = !shown;
      restart();
    });
    reduced.addEventListener("change", restart);
    return () => {
      sound.current?.close();
      sound.current = undefined;
      size.disconnect();
      view.removeEventListener(SLIDE_END, onSlideEnd);
      stopWatching();
      reduced.removeEventListener("change", restart);
      view.cancelAnimationFrame(frame);
    };
  }, [finale, ends]);
  return (
    <canvas
      ref={surface}
      className="lyrics-new-year-fireworks"
      aria-hidden="true"
    />
  );
}
