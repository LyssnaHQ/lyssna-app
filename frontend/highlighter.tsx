import {
  Fragment,
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { frameDue } from "./frame-cap";
import type { AnimatedWord } from "./lyric-motion";
import { animatedLetters, appleWordTiming } from "./lyric-word";
import { joinsLetters } from "./text-direction";
import type { Line } from "./types";
import { onWindowShown, windowShown } from "./volume-duck";

/* Highlighter: a lyrics player where a marker pen highlights each line as
 * it is sung, after a screen recording of a highlighter-style lyrics
 * view. Each row gets one band of ink behind the text, a slanted rounded
 * stroke, with a brighter rounded pen tip at its end. Like a felt tip, the
 * band drifts a little across the row, its edges waver and carry a darker
 * line, the ink has a fine grain, and it starts a touch heavier. The live
 * end of the stroke follows the word's spring. Ink darkens where the pen lingers: a slow
 * word deepens while it is drawn, and where the singing pauses mid-line
 * the resting tip soaks in a darker mark. The pen glides after the song instead of snapping, and
 * sung lines keep their ink. Timed syllables set the pace; a line without
 * them is shared out over its words by letter count. */

/** Marker colours to pick from. The ink is laid see-through over the
 *  background, so these are bright; on dark backgrounds they read as a
 *  deeper shade, like the olive of yellow ink on black. */
export const MARKER_COLOURS = [
  ["#d4b80f", "Yellow"],
  ["#e07a1f", "Orange"],
  ["#e0479a", "Pink"],
  ["#a066e8", "Purple"],
  ["#3f8ee8", "Blue"],
  ["#3fbf5f", "Green"],
] as const;
export const DEFAULT_MARKER: string = MARKER_COLOURS[0][0];

/** The CSS colour for a saved marker choice. */
export const markerColour = (choice: string = DEFAULT_MARKER) =>
  choice === "cover"
    ? `var(--lyrics-cover-color, ${DEFAULT_MARKER})`
    : /^#[0-9a-f]{6}$/i.test(choice)
      ? choice
      : DEFAULT_MARKER;

export interface Piece {
  text: string;
  start_ms: number;
  end_ms: number;
  sungEnd?: number;
}

function finishBeforeNext(piece: Piece, next?: number) {
  if (next === undefined || next <= piece.start_ms || piece.end_ms - next > 85 || next - piece.end_ms > 45) return piece;
  const end = Math.min(piece.end_ms, next);
  const handoff = end - Math.min(42, (end - piece.start_ms) * 0.2);
  return handoff < piece.end_ms ? { ...piece, end_ms: handoff, sungEnd: piece.end_ms } : piece;
}

export function nextMarkerStarts(lines: readonly Line[]) {
  let lead: number | undefined;
  let backing: number | undefined;
  return [...lines].reverse().map((line) => {
    const start = line.words[0]?.start_ms ?? line.start_ms;
    const next = line.background ? backing : lead;
    if (line.background) backing = start;
    else lead = start;
    return next;
  }).reverse();
}

/** The stretches of a line the marker covers one after another. */
export function highlighterPieces(line: Line, followingStart?: number): Piece[] {
  if (line.words.length) {
    // Store spaces after words so they mark where a word group can wrap.
    const pieces = line.words.map(({ text, start_ms, end_ms }) => ({
      text,
      start_ms,
      end_ms,
    }));
    pieces.forEach((piece, index) => {
      const space = piece.text.match(/^\s+/)?.[0];
      if (!space) return;
      if (index) pieces[index - 1].text += space;
      piece.text = piece.text.slice(space.length);
    });
    return pieces.map((piece, index) => finishBeforeNext(piece, pieces[index + 1]?.start_ms ?? followingStart));
  }
  const words = line.text.match(/\S+\s*/g) ?? [];
  const weights = words.map(
    (word) => word.replace(/[^\p{L}\p{N}]/gu, "").length || 1,
  );
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const span = Math.max(0, line.end_ms - line.start_ms);
  let at = line.start_ms;
  return words.map((text, index) => {
    const start_ms = at;
    at += (span * weights[index]) / total;
    return finishBeforeNext({ text, start_ms, end_ms: at }, index < words.length - 1 ? at : followingStart);
  });
}

/** How much of a piece the marker covers at `time`, 0 to 1. */
export function inkAt(piece: Piece, time: number, end = piece.end_ms) {
  if (time <= piece.start_ms) return 0;
  if (time >= end) return 1;
  return (time - piece.start_ms) / Math.max(1, end - piece.start_ms);
}

/** Ink strength (its opacity) for a stretch drawn `widthEm` wide in
 *  `durationMs`: a slow pen leaves more ink, a quick one less. */
export function inkAlpha(widthEm: number, durationMs: number) {
  const speed = widthEm / Math.max(0.05, durationMs / 1000);
  return Math.min(0.8, Math.max(0.66, 0.8 - 0.016 * speed));
}

/** How much darker the ink turns over a stretch drawn `widthEm` wide in
 *  `durationMs`, 0 to 0.42: a pen that lingers soaks in and deepens the
 *  colour, a quick one leaves it light. */
export function inkDepth(widthEm: number, durationMs: number) {
  const speed = widthEm / Math.max(0.05, durationMs / 1000);
  return Math.min(0.42, Math.max(0, 0.42 - 0.05 * speed));
}

/** How strong a mark the pen leaves resting between two stretches when the
 *  singing pauses, 0 to 1: it grows the longer the pen rests. */
export function restMark(before: Piece, after: Piece, time: number) {
  const rest = Math.min(time, after.start_ms) - before.end_ms;
  return after.start_ms - before.end_ms < 150 || rest <= 0
    ? 0
    : Math.min(1, rest / 700);
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** One piece's place, in the line's own pixels, and its ink strength. */
interface Stretch extends Box {
  index: number;
  alpha: number;
  width: number;
}

/** A row's stroke: where it sits and where along the pen's path (all rows
 *  end to end) it begins. */
interface Lane extends Box {
  start: number;
  stretches: Stretch[];
}

interface Layout {
  lanes: Lane[];
  length: number;
  em: number;
  spans: HTMLElement[];
  inkOrigin?: { x: number; y: number };
  rtl: boolean;
  rowWidth: number;
}

/** Measures the unanimated rows and pieces once per layout. The ink can
 *  follow syllable transforms without measuring the text again. */
function measure(root: HTMLElement, pieces: Piece[], floating: boolean): Layout {
  const spans = [...root.querySelectorAll<HTMLElement>(".highlighter-piece")];
  const style = getComputedStyle(root);
  const em = parseFloat(style.fontSize) || 16;
  const rtl = style.direction === "rtl";
  const rowWidth = rtl ? root.clientWidth : 0;
  const stretches: Stretch[] = spans.map((span, index) => {
    const width = span.offsetWidth;
    const left = rtl ? rowWidth - span.offsetLeft - width : span.offsetLeft;
    const right = left + width;
    return {
      index,
      left,
      right,
      top: span.offsetTop,
      bottom: span.offsetTop + span.offsetHeight,
      alpha: inkAlpha(
        (right - left) / em,
        pieces[index].end_ms - pieces[index].start_ms,
      ),
      width: (right - left) / em,
    };
  });
  const lanes: Lane[] = [];
  for (const stretch of stretches) {
    if (stretch.right - stretch.left < 0.5) continue;
    const lane = lanes.find(
      (lane) =>
        Math.abs(lane.top - stretch.top) < (stretch.bottom - stretch.top) / 2,
    );
    if (lane) {
      lane.left = Math.min(lane.left, stretch.left);
      lane.right = Math.max(lane.right, stretch.right);
      lane.bottom = Math.max(lane.bottom, stretch.bottom);
      lane.stretches.push(stretch);
    } else lanes.push({ ...stretch, start: 0, stretches: [stretch] });
  }
  lanes.sort((a, b) => a.top - b.top);
  let length = 0;
  for (const lane of lanes) {
    lane.start = length;
    length += lane.right - lane.left;
  }
  const inkOrigin = floating ? { x: root.offsetLeft, y: root.offsetTop } : undefined;
  return { lanes, length, em, spans, inkOrigin, rtl, rowWidth };
}

/** How far along the pen's path the tip is at `time`. */
function pathAt(layout: Layout, pieces: Piece[], time: number) {
  if (time === -Infinity) return 0;
  let reached = 0;
  for (const lane of layout.lanes) {
    let previous: Stretch | undefined;
    for (const piece of lane.stretches) {
      const timing = pieces[piece.index];
      const start = lane.start + piece.left - lane.left;
      if (time < timing.start_ms) {
        if (!previous || start <= reached) return reached;
        const gap = start - reached;
        const depart = Math.max(pieces[previous.index].end_ms, timing.start_ms - Math.min(110, 20 + gap * 2));
        const progress = Math.max(0, (time - depart) / Math.max(1, timing.start_ms - depart));
        return reached + gap * progress * progress * (3 - 2 * progress);
      }
      if (time < timing.end_ms) {
        return start + (piece.right - piece.left) * inkAt(timing, time);
      }
      reached = lane.start + piece.right - lane.left;
      previous = piece;
    }
  }
  return layout.length;
}

/** The ink along one row, as a mask in that row's own pixels: each
 *  stretch's strength by its pen speed, stronger where the pen rested. */
function laneMask(
  lane: Lane,
  offset: number,
  pieces: Piece[],
  em: number,
  time: number,
) {
  const stops: [number, number][] = [];
  for (const stretch of lane.stretches) {
    stops.push([(stretch.left + stretch.right) / 2 - offset, stretch.alpha]);
    const next = pieces[stretch.index + 1];
    const rest = next ? restMark(pieces[stretch.index], next, time) : 0;
    if (rest) {
      const at = stretch.right - offset,
        peak = Math.min(0.92, stretch.alpha + 0.2 * rest);
      stops.push(
        [at - 0.3 * em, stretch.alpha],
        [at - 0.1 * em, peak],
        [at + 0.05 * em, peak],
      );
    }
  }
  // A little extra ink where the pen first touches down.
  const first = lane.stretches[0];
  if (first)
    stops.push([
      first.left - offset + 0.06 * em,
      Math.min(0.92, first.alpha + 0.08),
    ]);
  stops.sort((a, b) => a[0] - b[0]);
  if (stops.length === 1) stops.push([stops[0][0] + 1, stops[0][1]]);
  return `linear-gradient(90deg, ${stops
    .map(([x, alpha]) => `rgb(0 0 0 / ${alpha.toFixed(3)}) ${x.toFixed(1)}px`)
    .join(", ")})`;
}

/** How dark the ink has turned along one row, as a shading gradient in
 *  the row's own pixels. Slow stretches turn darker than quick ones, ink
 *  soaks in darker the longer it has been down, so a held word darkens as
 *  it is drawn, and a rest between words soaks in darker still. */
function laneShade(
  lane: Lane,
  offset: number,
  pieces: Piece[],
  em: number,
  time: number,
) {
  const stops: [number, number][] = [];
  for (const stretch of lane.stretches) {
    const piece = pieces[stretch.index];
    if (time <= piece.start_ms) continue;
    const age = time - piece.start_ms;
    const soaked = age >= 3500 ? 1 : 1 - Math.exp(-age / 700);
    const depth =
      inkDepth(stretch.width, piece.end_ms - piece.start_ms) * soaked;
    stops.push([(stretch.left + stretch.right) / 2 - offset, depth]);
    const next = pieces[stretch.index + 1];
    const rest = next ? restMark(piece, next, time) : 0;
    if (rest) {
      const at = stretch.right - offset;
      stops.push(
        [at - 0.3 * em, depth],
        [at - 0.08 * em, Math.min(0.55, depth + 0.25 * rest)],
        [at + 0.04 * em, Math.min(0.55, depth + 0.25 * rest)],
      );
    }
  }
  if (!stops.length) return "none";
  stops.sort((a, b) => a[0] - b[0]);
  if (stops.length === 1) stops.push([stops[0][0] + 1, stops[0][1]]);
  return `linear-gradient(90deg, ${stops
    .map(([x, depth]) => `rgb(0 0 0 / ${depth.toFixed(3)}) ${x.toFixed(1)}px`)
    .join(", ")})`;
}

/** The felt tip's edges never run quite straight: a gently wavering band
 *  shape, tiled along the row at a fixed size so it never stretches. */
const WAVER = `url("data:image/svg+xml,${encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100' preserveAspectRatio='none'><path d='M0 2C14 1 32 3 50 1.5S86 1 100 2L100 98C86 99 66 97 50 98.5S14 99 0 98Z'/></svg>",
)}")`;

/** Small steady variations per row, so strokes look drawn by hand. */
function wobble(seed: number) {
  const value = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return value - Math.floor(value) - 0.5;
}

export type InkAnchor = { x: number; y: number };
export const highlighterAnchors = new WeakMap<HTMLElement, { entry: InkAnchor; exit: InkAnchor }>();
const INK_SKEW = -8;
const INK_SKEW_TANGENT = Math.tan(INK_SKEW * Math.PI / 180);
const INK_LEAD_EM = 0.16;
const INK_TAIL_EM = 0.1;

const laneTilt = (seed: number) => (wobble(seed) * 0.6).toFixed(2);

function stretchMotion(layout: Layout, stretch: Stretch) {
  const { style } = layout.spans[stretch.index];
  const scale = Number(style.scale) || 1;
  const lift = (parseFloat(style.translate.split(" ").at(-1) ?? "") || 0) * layout.em;
  if (Math.abs(lift) <= 0.2 && Math.abs(scale - 1) <= 0.004) return;
  const pivotX = (stretch.left + stretch.right) / 2;
  const pivotY = stretch.top * 0.25 + stretch.bottom * 0.75;
  return { scale, x: pivotX * (1 - scale), y: lift + pivotY * (1 - scale) };
}

/** Links attach to the full word, so the sync highlight can sweep over it
 *  without pulling either end of the trail across the text. */
function fullInkAnchor(layout: Layout, lane: Lane, seed: number, entry: boolean): InkAnchor {
  const { em, inkOrigin } = layout;
  const left = lane.left - INK_LEAD_EM * em;
  const width = lane.right - left + INK_TAIL_EM * em;
  const overlap = Math.min(0.24 * em, width / 2);
  const height = (lane.bottom - lane.top) * 0.84;
  const y = height / 2;
  const x = (entry ? overlap : width - overlap) + INK_SKEW_TANGENT * y;
  const angle = Number(laneTilt(seed)) * Math.PI / 180;
  const motion = stretchMotion(layout, entry ? lane.stretches[0] : lane.stretches.at(-1)!);
  const scale = motion?.scale ?? 1;
  const localX = (left + Math.cos(angle) * x - Math.sin(angle) * y) * scale + (motion?.x ?? 0);
  return {
    x: (inkOrigin?.x ?? 0) + (layout.rtl ? layout.rowWidth - localX : localX),
    y: (inkOrigin?.y ?? 0) + (lane.top + (lane.bottom - lane.top) * 0.09 + Math.sin(angle) * x + Math.cos(angle) * y) * scale + (motion?.y ?? 0),
  };
}

function setFloatingAnchors(word: HTMLElement, layout: Layout, seed: number) {
  const last = layout.lanes.length - 1;
  if (last < 0) highlighterAnchors.delete(word);
  else highlighterAnchors.set(word, {
    entry: fullInkAnchor(layout, layout.lanes[0], seed, true),
    exit: fullInkAnchor(layout, layout.lanes[last], seed + last, false),
  });
}

type InkSection = {
  from: number;
  to: number;
  motion: ReturnType<typeof stretchMotion>;
};

type InkEdge = { x: number; top: number; bottom: number };

/** Draw one outline through the painted sections. At a join the band bends
 *  from one syllable's height to the next without drawing overlapping caps. */
function movingOutline(sections: InkSection[], left: number, top: number, tall: number,
  full: number, end: number, angle: number, em: number) {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const bands = sections.map(({ from, to, motion }) => {
    const scale = motion?.scale ?? 1;
    // Express the syllable's transform in the rotated and skewed row's space.
    const x = (motion?.x ?? 0) + left * (scale - 1);
    const y = (motion?.y ?? 0) + top * (scale - 1);
    const dy = -sin * x + cos * y;
    const dx = cos * x + sin * y - INK_SKEW_TANGENT * dy;
    return { from, to, dx, scale, top: dy, bottom: dy + tall * scale };
  });
  const edge = ({ dx, scale, top, bottom }: typeof bands[number], at: number): InkEdge =>
    ({ x: at * scale + dx, top, bottom });
  const first = edge(bands[0], bands[0].from);
  const edges = [first];
  const add = (edge: InkEdge) => {
    const last = edges.at(-1)!;
    const x = Math.max(last.x, edge.x);
    if (x > last.x || edge.top !== last.top || edge.bottom !== last.bottom) {
      edges.push({ ...edge, x });
    }
  };
  let tipInJoin = false;
  for (let index = 1; index < bands.length; index++) {
    const before = bands[index - 1], after = bands[index];
    if (before.top === after.top && before.bottom === after.bottom && before.dx === after.dx) continue;
    const cut = after.from;
    const spread = Math.min(0.32 * em, (cut - before.from) * 0.4, (after.to - cut) * 0.4);
    if (end <= cut - spread) break;
    const a = edge(before, cut - spread);
    const b = edge(after, cut + spread);
    add(a);
    const blend = (t: number) => {
      const eased = t * t * (3 - 2 * t);
      add({
        x: a.x + (Math.max(a.x, b.x) - a.x) * t,
        top: a.top + (b.top - a.top) * eased,
        bottom: a.bottom + (b.bottom - a.bottom) * eased,
      });
    };
    const progress = Math.min(1, (end - cut + spread) / (2 * spread));
    for (let step = 0.25; step < progress; step += 0.25) blend(step);
    blend(progress);
    if (progress < 1) {
      tipInJoin = true;
      break;
    }
  }
  if (!tipInJoin) add(edge([...bands].reverse().find((band) => band.from < end)!, end));
  const tip = edges.at(-1)!;

  const x = Math.min(0, first.x);
  const y = Math.min(0, ...edges.map((edge) => edge.top));
  const width = Math.max(full, tip.x) - x;
  const height = Math.max(tall, ...edges.map((edge) => edge.bottom)) - y;
  const point = (px: number, py: number) => `${(px - x).toFixed(2)} ${(py - y).toFixed(2)}`;
  const startRadius = Math.min(0.14 * em, ((edges[1] ?? tip).x - first.x) / 2, (first.bottom - first.top) / 2);
  const endRadius = Math.min(0.14 * em, (tip.x - (edges.at(-2) ?? first).x) / 2, (tip.bottom - tip.top) / 2);
  const middle = edges.slice(1, -1);
  const upper = middle.map(({ x, top }) => `L${point(x, top)}`).join("");
  const lower = middle.reverse().map(({ x, bottom }) => `L${point(x, bottom)}`).join("");
  const open = `M${point(first.x + startRadius, first.top)}`;
  const turn = `L${point(tip.x - endRadius, tip.top)}Q${point(tip.x, tip.top)} ${point(tip.x, tip.top + endRadius)}`
    + `L${point(tip.x, tip.bottom - endRadius)}Q${point(tip.x, tip.bottom)} ${point(tip.x - endRadius, tip.bottom)}`;
  const close = `L${point(first.x + startRadius, first.bottom)}Q${point(first.x, first.bottom)} ${point(first.x, first.bottom - startRadius)}`
    + `L${point(first.x, first.top + startRadius)}Q${point(first.x, first.top)} ${point(first.x + startRadius, first.top)}Z`;
  return { x, y, width, height, tip, clip: `path("${open}${upper}${turn}${lower}${close}")` };
}

const styleCache = new WeakMap<HTMLElement, Record<string, string>>();
let grainInstalled = false;

function ensureGrainTexture() {
  if (grainInstalled || typeof document === "undefined") return;
  grainInstalled = true;
  try {
    const size = 140;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const image = ctx.createImageData(size, size);
    const data = image.data;
    let state = 0x9e3779b9;
    for (let i = 0; i < data.length; i += 4) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      data[i] = 0;
      data[i + 1] = 0;
      data[i + 2] = 0;
      data[i + 3] = ((state >>> 24) * 26) >>> 8;
    }
    ctx.putImageData(image, 0, 0);
    document.documentElement.style.setProperty(
      "--highlighter-grain",
      `url("${canvas.toDataURL("image/png")}")`,
    );
  } catch {
    // Headless/jsdom environment without 2D canvas.
  }
}

function setStyle(el: HTMLElement, key: string, value: string, custom = false) {
  let map = styleCache.get(el);
  if (!map) {
    map = Object.create(null) as Record<string, string>;
    styleCache.set(el, map);
  }
  if (map[key] === value) return;
  map[key] = value;
  if (custom) el.style.setProperty(key, value);
  else (el.style as unknown as Record<string, string>)[key] = value;
}

/** Shows the ink revealed up to `path`, bending the band under moving words. */
function paint(
  ink: HTMLElement,
  layout: Layout,
  pieces: Piece[],
  path: number,
  time: number,
  seed: number,
) {
  ensureGrainTexture();
  const { em } = layout;
  const lead = INK_LEAD_EM * em,
    tail = INK_TAIL_EM * em,
    nib = 0.42 * em;
  const shown = layout.lanes.filter((lane) => path > lane.start + 0.5);
  while (ink.children.length > shown.length) ink.lastChild!.remove();
  shown.forEach((lane, index) => {
    const row =
      (ink.children[index] as HTMLElement | undefined) ??
      ink.appendChild(document.createElement("span"));
    const tip =
      (row.firstElementChild as HTMLElement | null) ??
      row.appendChild(document.createElement("span"));
    if (tip.className !== "highlighter-tip" && !tip.classList.contains("highlighter-tip"))
      tip.className = "highlighter-tip";
    const band = (row.children[1] as HTMLElement | undefined) ?? row.appendChild(document.createElement("span"));
    if (band.className !== "highlighter-stroke")
      band.className = "highlighter-stroke";
    const width = lane.right - lane.left,
      height = lane.bottom - lane.top;
    const reveal = Math.max(0, Math.min(width, path - lane.start));
    const left = lane.left - lead,
      full = width + lead + tail,
      top = lane.top + height * 0.09,
      tall = height * 0.84;
    const ramp = 0.5 * em;
    const opening = lead * Math.min(1, reveal / ramp),
      closing = tail * Math.max(0, Math.min(1, (reveal - width + ramp) / ramp));
    const end = lead + reveal + closing;
    const tilt = laneTilt(seed + index),
      angle = Number(tilt) * Math.PI / 180;
    const stroke = `translate(${left.toFixed(2)}px, ${top.toFixed(2)}px) rotate(${tilt}deg) skewX(${INK_SKEW}deg)`;
    const start = lead - opening;
    const sections: InkSection[] = [];
    for (const [slot, stretch] of lane.stretches.entries()) {
      const previous = lane.stretches[slot - 1], next = lane.stretches[slot + 1];
      const from = previous ? (previous.right + stretch.left) / 2 - left : start;
      if (from >= end + 0.32 * em) break;
      const to = next ? (stretch.right + next.left) / 2 - left : full;
      if (to > from) sections.push({ from, to, motion: stretchMotion(layout, stretch) });
    }
    const outline = sections.some((section) => section.motion)
      ? movingOutline(sections, left, top, tall, full, end, angle, em)
      : undefined;
    const origin = left + (outline?.x ?? 0);
    const shade = laneShade(lane, origin, pieces, em, time);
    const mask = `${laneMask(lane, origin, pieces, em, time)}, ${WAVER}`;
    const size = `100% 100%, ${(2.8 * em).toFixed(1)}px 100%`;
    const place = `0 0, ${((wobble(seed - index) + 0.5) * 2.8 * em).toFixed(1)}px 0`;
    setStyle(
      band,
      "transform",
      outline
        ? `${stroke} translate(${outline.x.toFixed(2)}px, ${outline.y.toFixed(2)}px)`
        : stroke,
    );
    setStyle(band, "width", `${(outline?.width ?? full).toFixed(2)}px`);
    setStyle(band, "height", `${(outline?.height ?? tall).toFixed(2)}px`);
    setStyle(
      band,
      "clipPath",
      outline?.clip ??
        `inset(0 ${Math.max(0, full - end).toFixed(1)}px 0 ${start.toFixed(1)}px round ${(0.14 * em).toFixed(1)}px)`,
    );
    setStyle(band, "--shade", shade, true);
    setStyle(band, "maskImage", mask);
    setStyle(band, "webkitMaskImage", mask);
    setStyle(band, "maskSize", size);
    setStyle(band, "webkitMaskSize", size);
    setStyle(band, "maskPosition", place);
    setStyle(band, "webkitMaskPosition", place);
    const tipHeight = outline ? outline.tip.bottom - outline.tip.top : tall;
    const nibWidth = nib * (tipHeight / tall);
    const along = (outline?.tip.x ?? end) - nibWidth * (0.12 / 0.42);
    setStyle(
      tip,
      "transform",
      `${stroke} translate(${along.toFixed(2)}px, ${(outline?.tip.top ?? 0).toFixed(2)}px)`,
    );
    setStyle(tip, "width", `${nibWidth.toFixed(2)}px`);
    setStyle(tip, "height", `${tipHeight.toFixed(2)}px`);
    setStyle(
      tip,
      "--tip-opacity",
      Math.min(1, (opening + reveal) / nibWidth).toFixed(3),
      true,
    );
    tip.classList.toggle("lifted", index !== shown.length - 1);
  });
}

/** Read every line before drawing any ink, including animation and resize
 *  frames. Interleaving those reads and writes forces a layout per line
 *  when the Highlighter is enabled midway through a song. */
const queued = new Map<object, () => () => void>();
let flushing = 0;
let lastFlush = 0;
let stopBatchWatch: (() => void) | undefined;

function scheduleFlush() {
  if (flushing || !queued.size || !windowShown()) return;
  flushing = requestAnimationFrame((now) => {
    flushing = 0;
    if (!windowShown()) return;
    if (!frameDue(lastFlush, now)) {
      scheduleFlush();
      return;
    }
    lastFlush = now;
    const jobs = [...queued.values()];
    queued.clear();
    jobs.map((read) => read()).forEach((write) => write());
    if (!queued.size) {
      stopBatchWatch?.();
      stopBatchWatch = undefined;
    }
  });
}

function batched(key: object, read: () => () => void) {
  queued.set(key, read);
  if (!stopBatchWatch) stopBatchWatch = onWindowShown(scheduleFlush);
  scheduleFlush();
}

function cancelBatched(key: object) {
  queued.delete(key);
  if (!queued.size) {
    if (flushing) {
      cancelAnimationFrame(flushing);
      flushing = 0;
    }
    stopBatchWatch?.();
    stopBatchWatch = undefined;
  }
}

/** One line's words with the marker drawn up to `time`. Lines that are not
 *  being sung pass `-Infinity` (not yet sung) or `Infinity` (sung), so
 *  they skip redrawing each frame. */
export const HighlighterWords = memo(function HighlighterWords({
  line,
  time,
  readTime,
  followingStart,
  appleStyle = false,
}: {
  line: Line;
  time: number;
  /** Song time on every frame while the line is sung, for the pen to move
   *  without rendering again. */
  readTime?: () => number;
  followingStart?: number;
  appleStyle?: boolean;
}) {
  const pieces = useMemo(() => highlighterPieces(line, followingStart), [line, followingStart]);
  // Syllables of one word stay together, so rows break only between
  // words.
  const words = useMemo(() => {
    const groups: number[][] = [[]];
    pieces.forEach((piece, index) => {
      groups.at(-1)!.push(index);
      if (/\s$/.test(piece.text)) groups.push([]);
    });
    return groups.filter((group) => group.length);
  }, [pieces]);
  const root = useRef<HTMLSpanElement>(null),
    ink = useRef<HTMLSpanElement>(null),
    layout = useRef<Layout>(undefined),
    // The pen glides after the song's position instead of snapping to it.
    pen = useRef({ path: 0, at: 0, drawn: false }),
    redraw = useRef<() => void>(() => {}),
    fill = useRef<(time: number) => void>(() => {}),
    clock = useRef<(() => number) | undefined>(undefined),
    resetInk = useRef<() => void>(() => {}),
    latest = useRef(time);
  const seed = line.start_ms % 997;
  useLayoutEffect(() => {
    const element = root.current,
      sheet = ink.current;
    if (!element || !sheet) return;
    const floating = element.closest<HTMLElement>(".gravity-word");
    const state = pen.current;
    const read = () => {
      const now = performance.now();
      if (clock.current) latest.current = clock.current();
      const resized = !layout.current;
      const current = (layout.current ??= measure(element, pieces, !!floating));
      if (latest.current === -Infinity && floating) {
        return () => setFloatingAnchors(floating, current, seed);
      }
      const target = pathAt(current, pieces, latest.current);
      const elapsed = state.at ? Math.min(100, now - state.at) : 1000 / 60;
      state.at = now;
      // A small easing window bridges consecutive words without delaying
      // held words. Seeking or replacing a layout still lands immediately.
      const finishing = latest.current === Infinity;
      const jump = target - state.path;
      state.path =
        !state.drawn || resized || jump < -1 || jump > current.em * 9
          ? target
          : state.path +
            jump * (1 - Math.exp(-elapsed / (finishing ? 32 : 18)));
      state.drawn = true;
      const moving = Math.abs(target - state.path) > 0.3;
      if (!moving) {
        state.path = target;
        state.at = 0;
      }
      return () => {
        if (floating) setFloatingAnchors(floating, current, seed);
        if (clock.current) fill.current(latest.current);
        paint(sheet, current, pieces, state.path, latest.current, seed);
        if (moving || clock.current) step();
      };
    };
    const step = () => batched(element, read);
    redraw.current = step;
    resetInk.current = () => {
      cancelBatched(element);
      if (floating) highlighterAnchors.delete(floating);
      if (sheet.hasChildNodes()) sheet.replaceChildren();
      state.path = 0;
      state.at = 0;
      state.drawn = false;
      if (floating) step();
    };
    // Rows move when the window or text size changes.
    const observer = new ResizeObserver(() => {
      layout.current = undefined;
      if (floating || latest.current !== -Infinity) step();
    });
    observer.observe(element);
    let writingInk = false;
    const moving = new MutationObserver(() => {
      if (!writingInk && latest.current !== -Infinity) step();
    });
    const spans = element.querySelectorAll<HTMLElement>(".highlighter-piece");
    const fills = new Float64Array(spans.length).fill(-1);
    fill.current = (position) => {
      writingInk = true;
      try {
        spans.forEach((span, index) => {
          const piece = pieces[index];
          const value = inkAt(piece, position, piece.sungEnd ?? piece.end_ms);
          if (fills[index] === value) return;
          fills[index] = value;
          span.style.setProperty("--ink", `${value}`);
          span.toggleAttribute("data-inked", value >= 1);
          if (span.hasAttribute("data-sync-layer"))
            span.style.setProperty("--sync-ink", `${(value * 100).toFixed(2)}%`);
        });
      } finally {
        writingInk = false;
      }
    };
    for (const piece of spans) {
      moving.observe(piece, { attributes: true, attributeFilter: ["style"] });
    }
    return () => {
      observer.disconnect();
      moving.disconnect();
      fill.current = () => {};
      if (floating) highlighterAnchors.delete(floating);
      cancelBatched(element);
      layout.current = undefined;
    };
  }, [pieces, seed, appleStyle]);
  const follows = Number.isFinite(time) ? readTime : undefined;
  useLayoutEffect(() => {
    clock.current = follows;
    latest.current = follows?.() ?? time;
    fill.current(latest.current);
    // Upcoming floating words need an anchor before the pen arrives.
    if (time === -Infinity) resetInk.current();
    else redraw.current();
  }, [pieces, time, seed, follows, appleStyle]);
  const content = useMemo(() => words.map((word) => {
    const last = word.at(-1)!;
    const trailing = /\s$/u.test(pieces[last].text);
    const early = word.some((index) => pieces[index].sungEnd !== undefined);
    const timing =
      appleStyle && line.words.length
        ? appleWordTiming(word.map((index) => line.words[index]))
        : undefined;
    // Cursive letters only join inside one run of text.
    const cursive = word.some((index) => joinsLetters(pieces[index].text));
    return (
      <Fragment key={word[0]}>
        <span
          className="highlighter-word"
          data-word-start={timing?.ripple ? timing.start : undefined}
          data-word-end={timing?.ripple ? timing.end : undefined}
        >
          {word.map((index) => {
            const piece = pieces[index];
            const source = line.words[index] as AnimatedWord | undefined;
            const text = index === last ? piece.text.trimEnd() : piece.text;
            const letters =
              source && !cursive ? animatedLetters(source, text, timing) : [];
            return (
              <span
                key={index}
                className={`highlighter-piece lyric-syllable${letters.length ? " emphasis" : ""}`}
                data-start={piece.start_ms}
                data-end={piece.sungEnd ?? piece.end_ms}
                data-letter-offset={source?.letterOffset}
                data-letter-count={source?.letterCount}
                data-sync-layer={early || undefined}
              >
                {letters.length
                  ? letters.map((letter, part) => (
                      <span key={part} className="lyric-letter">
                        {letter}
                      </span>
                    ))
                  : text}
              </span>
            );
          })}
        </span>
        {trailing ? " " : null}
      </Fragment>
    );
  }), [words, pieces, line, appleStyle]);
  return (
    <span className="highlighter-words" ref={root}>
      <span className="highlighter-ink" aria-hidden="true" ref={ink} />
      {content}
    </span>
  );
});
