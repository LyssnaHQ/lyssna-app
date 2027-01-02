import type { CreatorButton } from "./creator-buttons";
import type { RomanView } from "./creator-readings";
import { spectrogramImage } from "./spectrogram-image";
import { readSpectrumView, saveSpectrumView } from "./spectrum-view";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowRightToLine,
  Crosshair,
  Eye,
  EyeOff,
  ImageDown,
  Music2,
  Plus,
  MicVocal,
  Settings2,
  SlidersHorizontal,
  Trash2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { rpc } from "./bridge";
import { IS_MAC, MODIFIER } from "./platform";
import { frameDue } from "./frame-cap";
import { onWindowActivity, windowActivity } from "./window-activity";
import {
  COLOR_STOPS_KEY,
  DEFAULT_STOPS,
  MAX_STOPS,
  PALETTE_KEY,
  PALETTES,
  paletteGradient,
  paletteStops,
  paletteTable,
  validColorStops,
  validPalette,
  type ColorStop,
  type Palette,
} from "./spectrum-palette";
import {
  type CreatorLine,
  type Cursor,
  formatTime,
  lineSpan,
  moveEdge,
  moveLineTiming,
  panUnit,
} from "./ttml-creator-model";
import { BeatControls } from "./ttml-beat-controls";
import { gridStep, snapTime, type Beat } from "./beat-tempo";
import { useBeatMetronome } from "./beat-metronome";
import {
  assistSpectrumTiming,
  LOG_MIN_HZ,
  type PitchScale,
  voiceHzAt,
  voicePosition,
} from "./spectrum-timing";
import type { TimingAssistance } from "./timing-assistance";

const TILE_MS = 5000;
const FOLLOW_AFTER_MS = 5000;
const DETAIL = [512, 1024, 2048, 4096, 8192];
const ROWS = 256;
const TOP_HZ = 20000;
// The backend sends linear levels as f32 fractions of this.
const LEVEL_SPAN = 4;
const LOG_DB_RANGE = 96;
const LOG_FLOOR_DB = -80;
const LOG_SPAN_DB = 76;
const RULER = 30;
const SNAP_PX = 7;
const SCRUB_EVERY_MS = 200;
const MIN_ZOOM = 50;
const MAX_ZOOM = 10000;
const BUTTON_ZOOM = 1.25;
const MIN_GAIN = 1 / 32;
const MAX_GAIN = 8;
const KEPT_TILES = 80;
const MAX_TILE_BYTES = 96 * 1024 * 1024;
const MAX_PLOT_CANVAS_PX = 8192;
const NOTES = "C C# D D# E F F# G G# A A# B".split(" ");

export type { PitchScale };
export type VolumeScale = "linear" | "log";
const validScale = (value: unknown): value is "linear" | "log" =>
  value === "linear" || value === "log";

export { paletteTable };

export function pitchPosition(
  hz: number,
  scale: PitchScale = "linear",
): number {
  if (scale === "log") {
    if (hz <= LOG_MIN_HZ) return 0;
    return Math.max(
      0,
      Math.min(1, Math.log(hz / LOG_MIN_HZ) / Math.log(TOP_HZ / LOG_MIN_HZ)),
    );
  }
  if (scale === "voice") return Math.max(0, Math.min(1, voicePosition(hz)));
  return Math.max(0, Math.min(1, hz / TOP_HZ));
}

export function pitchHzAt(
  position: number,
  scale: PitchScale = "linear",
): number {
  const clamped = Math.max(0, Math.min(1, position));
  if (scale === "voice") return voiceHzAt(clamped);
  return scale === "log"
    ? LOG_MIN_HZ * (TOP_HZ / LOG_MIN_HZ) ** clamped
    : clamped * TOP_HZ;
}

export function pitchTicks(scale: PitchScale, plotHeight: number): number[] {
  if (scale === "linear") return [20000, 15000, 10000, 5000];
  if (scale === "voice")
    return plotHeight < 160
      ? [4000, 1000, 250]
      : [8000, 4000, 2000, 1000, 500, 250, 100];
  return plotHeight < 160
    ? [10000, 5000, 1000, 500, 100]
    : [20000, 10000, 5000, 2000, 1000, 500, 200, 100];
}

/** Halving the gain keeps darkening the picture below the default too. */
export const gainDb = (gain: number) =>
  gain >= 0.5 ? (gain - 3) * 6 : -15 + 6 * Math.log2(gain / 0.5);

export const colourIndex = (
  level: number,
  gain: number,
  volumeScale: VolumeScale = "linear",
) => {
  if (volumeScale === "log") {
    if (level <= 0) return 0;
    const db = (level - 1) * LOG_DB_RANGE + gainDb(gain);
    const normalized = Math.max(
      0,
      Math.min(1, (db - LOG_FLOOR_DB) / LOG_SPAN_DB),
    );
    return Math.floor(normalized * 255 + 0.5);
  }
  return Math.max(
    0,
    Math.min(255, Math.floor(level * LEVEL_SPAN * gain * 255 + 0.5)),
  );
};

export function paletteTable32(table: Uint8ClampedArray): Uint32Array {
  if (table.byteOffset % 4 === 0 && table.byteLength >= 256 * 4) {
    return new Uint32Array(table.buffer, table.byteOffset, 256);
  }
  const aligned = new Uint8ClampedArray(256 * 4);
  aligned.set(table.subarray(0, 256 * 4));
  return new Uint32Array(aligned.buffer);
}

export function fillSpectrogramPixels(
  data: Float32Array,
  pixels32: Uint32Array,
  palette32: Uint32Array,
  gain: number,
  volumeScale: VolumeScale = "linear",
) {
  const zero = palette32[0];
  const full = palette32[255];
  const count = Math.min(data.length, pixels32.length);
  if (volumeScale === "log") {
    const invSpan = 255 / LOG_SPAN_DB;
    const offset = gainDb(gain) - LOG_DB_RANGE - LOG_FLOOR_DB;
    for (let index = 0; index < count; index++) {
      const level = data[index];
      if (level <= 0) {
        pixels32[index] = zero;
      } else {
        const scaled = (level * LOG_DB_RANGE + offset) * invSpan;
        pixels32[index] =
          scaled <= 0
            ? zero
            : scaled >= 255
              ? full
              : palette32[(scaled + 0.5) | 0];
      }
    }
    return;
  }
  const factor = LEVEL_SPAN * gain * 255;
  for (let index = 0; index < count; index++) {
    const scaled = data[index] * factor;
    pixels32[index] =
      scaled <= 0 ? zero : scaled >= 255 ? full : palette32[(scaled + 0.5) | 0];
  }
}

// Keep a 3x viewport overscan window mounted so smooth scrolling translates
// a static layer instead of re-rendering and churning DOM nodes every frame.
export function renderWindow(
  scroll: number,
  width: number,
  span: number,
  current: number | null,
): number {
  if (width <= 0) return 0;
  const maxLeft = Math.max(0, Math.floor(span - width * 3));
  if (current !== null && current >= 0 && current <= maxLeft) {
    const minSafe = current <= 0 ? 0 : current + width * 0.25;
    const maxSafe =
      current >= maxLeft ? Math.max(0, span - width) : current + width * 1.75;
    if (scroll >= minSafe && scroll <= maxSafe) return current;
  }
  return Math.max(0, Math.min(maxLeft, Math.floor(scroll - width)));
}

export function noteName(hz: number) {
  if (hz < 8) return "";
  const midi = Math.round(69 + 12 * Math.log2(hz / 440));
  return `${NOTES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

export type VocalKind = "main" | "overlap" | "background";
export interface VocalLane {
  lane: number;
  kind: VocalKind;
  /** Rows of a line's words, when they aren't all on its own. */
  unitLanes?: number[];
}

/**
 * Header rows for each line's words: lead vocals share the top row, a lead
 * line whose words are sung over another's drops to the next free row, and
 * background vocals sit in rows under the lead lines they overlap. Overlap
 * counts timed words only; a line's span can reach past its last word.
 * Two singers overlapping within one lead line get a row each meanwhile.
 * Background words sung over each other each take the next free row, one of
 * the first `rowCount` while there is one.
 */
export function vocalLanes(
  lines: CreatorLine[],
  rowCount = Infinity,
): VocalLane[] {
  const words: { start: number; end: number }[][] = new Array(lines.length);
  const minStart = new Float64Array(lines.length);
  const maxEnd = new Float64Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const timed: { start: number; end: number }[] = [];
    let lo = Infinity;
    let hi = -Infinity;
    for (let u = 0; u < line.units.length; u++) {
      const unit = line.units[u];
      if (
        unit.start !== undefined &&
        unit.end !== undefined &&
        unit.end > unit.start
      ) {
        timed.push({ start: unit.start, end: unit.end });
        if (unit.start < lo) lo = unit.start;
        if (unit.end > hi) hi = unit.end;
      }
    }
    if (!timed.length) {
      const span = lineSpan(line);
      if (span && span.end > span.start) {
        timed.push(span);
        lo = span.start;
        hi = span.end;
      }
    }
    words[i] = timed;
    minStart[i] = lo;
    maxEnd[i] = hi;
  }
  const clash = (a: number, b: number) => {
    if (maxEnd[a] <= minStart[b] || maxEnd[b] <= minStart[a]) return false;
    const wa = words[a];
    const wb = words[b];
    for (let i = 0; i < wa.length; i++) {
      const one = wa[i];
      for (let j = 0; j < wb.length; j++) {
        const two = wb[j];
        if (one.start < two.end && two.start < one.end) return true;
      }
    }
    return false;
  };
  const lanes = lines.map((): VocalLane => ({ lane: 0, kind: "main" }));
  const order = (background: boolean) => {
    const indices: number[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].background === background && words[i].length)
        indices.push(i);
    }
    indices.sort((a, b) => minStart[a] - minStart[b]);
    return indices;
  };
  const place = (
    rows: number[][],
    rowEnd: number[],
    index: number,
    from: number,
  ) => {
    let lane = from;
    const start = minStart[index];
    while (true) {
      const members = rows[lane];
      if (!members || start >= rowEnd[lane]) break;
      let hit = false;
      for (let i = members.length - 1; i >= 0; i--) {
        if (clash(index, members[i])) {
          hit = true;
          break;
        }
      }
      if (!hit) break;
      lane++;
    }
    (rows[lane] ??= []).push(index);
    if (maxEnd[index] > (rowEnd[lane] ?? -Infinity))
      rowEnd[lane] = maxEnd[index];
    return lane;
  };
  const leads = order(false);
  const leadRows: number[][] = [];
  const leadRowEnd: number[] = [];
  /** The lowest row any of a lead line's words uses. */
  const deepest = new Array<number>(lines.length).fill(0);
  for (const index of leads) {
    const lane = place(leadRows, leadRowEnd, index, 0);
    lanes[index] = { lane, kind: lane ? "overlap" : "main" };
    deepest[index] = lane;
  }
  for (const index of leads) {
    const row = lanes[index];
    const { units, sungBy } = lines[index];
    const sung = units
      .flatMap(({ start, end, sungBy: own }, unit) =>
        start !== undefined && end !== undefined && end > start
          ? [{ unit, start, end, voice: own ?? sungBy, lane: row.lane }]
          : [],
      )
      .sort((a, b) => a.start - b.start || a.unit - b.unit);
    if (sung.every((word) => word.voice === sung[0].voice)) continue;
    const others = leads.filter(
      (other) =>
        other !== index &&
        minStart[other] < maxEnd[index] &&
        maxEnd[other] > minStart[index],
    );
    sung.forEach((word, at) => {
      const over = sung
        .slice(0, at)
        .filter((before) => before.end > word.start);
      if (!over.some((before) => before.voice !== word.voice)) return;
      const taken = new Set(over.map((before) => before.lane));
      for (const other of others)
        if (
          words[other].some(
            (theirs) => theirs.start < word.end && theirs.end > word.start,
          )
        )
          taken.add(lanes[other].lane);
      let lane = row.lane;
      while (taken.has(lane)) lane++;
      if (lane === row.lane || lane >= rowCount) return;
      word.lane = lane;
      (row.unitLanes ??= [])[word.unit] = lane;
      deepest[index] = Math.max(deepest[index], lane);
    });
  }
  const backingRows: number[][] = [];
  const backingRowEnd: number[] = [];
  const backing = order(true);
  const under = new Map<number, number>();
  for (const index of backing) {
    let below = 0;
    const end = maxEnd[index];
    for (let i = 0; i < leads.length; i++) {
      const other = leads[i];
      if (minStart[other] >= end) break;
      if (clash(index, other) && deepest[other] > below)
        below = deepest[other];
    }
    under.set(index, below + 1);
    lanes[index] = {
      lane: place(backingRows, backingRowEnd, index, below + 1),
      kind: "background",
    };
  }
  const singing: { lane: number; end: number }[] = [];
  for (const { line, unit, start, end } of backing
    .flatMap((line) =>
      lines[line].units.flatMap(({ start, end }, unit) =>
        start !== undefined && end !== undefined && end > start
          ? [{ line, unit, start, end }]
          : [],
      ),
    )
    .sort((a, b) => a.start - b.start || a.line - b.line || a.unit - b.unit)) {
    for (let at = singing.length - 1; at >= 0; at--)
      if (singing[at].end <= start) singing.splice(at, 1);
    const free = (from: number) => {
      let lane = from;
      while (singing.some((word) => word.lane === lane)) lane++;
      return lane;
    };
    const row = lanes[line];
    let lane = free(row.lane);
    if (lane >= rowCount) lane = Math.min(lane, free(under.get(line)!));
    singing.push({ lane, end });
    if (lane !== row.lane) (row.unitLanes ??= [])[unit] = lane;
  }
  return lanes;
}

export function rulerStep(zoom: number) {
  return (
    [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 15000, 30000].find(
      (ms) => (ms / 1000) * zoom >= 90,
    ) ?? 60000
  );
}

const tiles = new Map<string, Float32Array>();
let tileBytes = 0;
// A recording's newest tile at each place, shown while the next one loads.
const latest = new Map<string, { data: Float32Array; columns: number }>();
let latestBytes = 0;
const asked = new Set<string>();
function keep(key: string, data: Float32Array, place?: string, columns = 0) {
  const old = tiles.get(key);
  if (old) {
    tileBytes -= old.byteLength;
    tiles.delete(key);
  }
  tiles.set(key, data);
  tileBytes += data.byteLength;
  while (
    tiles.size > 1 &&
    (tiles.size > KEPT_TILES || tileBytes > MAX_TILE_BYTES)
  ) {
    const firstKey = tiles.keys().next().value!;
    tileBytes -= tiles.get(firstKey)!.byteLength;
    tiles.delete(firstKey);
  }
  if (place === undefined) return;
  const oldLatest = latest.get(place);
  if (oldLatest) {
    latestBytes -= oldLatest.data.byteLength;
    latest.delete(place);
  }
  latest.set(place, { data, columns });
  latestBytes += data.byteLength;
  while (
    latest.size > 1 &&
    (latest.size > KEPT_TILES || latestBytes > MAX_TILE_BYTES)
  ) {
    const firstKey = latest.keys().next().value!;
    latestBytes -= latest.get(firstKey)!.data.byteLength;
    latest.delete(firstKey);
  }
}

function coveredIn(covered: [number, number][], index: number) {
  const from = index * TILE_MS;
  const to = from + TILE_MS;
  return covered
    .filter(([start, end]) => end > from && start < to)
    .map(
      ([start, end]) =>
        `${Math.round(Math.max(start, from) / 100)}-${Math.round(Math.min(end, to) / 100)}`,
    )
    .join(",");
}

function stored<T>(
  key: string,
  fallback: T,
  valid: (value: unknown) => boolean,
) {
  try {
    const value =
      pendingStores.get(key)?.value ??
      JSON.parse(localStorage.getItem(key) ?? "null");
    return valid(value) ? (value as T) : fallback;
  } catch {
    return fallback;
  }
}
function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Settings still apply for this session.
  }
}
const pendingStores = new Map<string, { value: unknown; timer: number }>();
function storeDebounced(key: string, value: unknown, delayMs = 200) {
  const existing = pendingStores.get(key);
  if (existing) window.clearTimeout(existing.timer);
  const timer = window.setTimeout(() => {
    pendingStores.delete(key);
    store(key, value);
  }, delayMs);
  pendingStores.set(key, { value, timer });
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    for (const [key, entry] of pendingStores) {
      window.clearTimeout(entry.timer);
      store(key, entry.value);
    }
    pendingStores.clear();
  });
}

function useStored<T>(
  key: string,
  fallback: T,
  valid: (value: unknown) => boolean,
  dragged = false,
) {
  const [value, setValue] = useState<T>(() => stored(key, fallback, valid));
  const set = (next: T) => {
    setValue(next);
    if (dragged) storeDebounced(key, next);
    else store(key, next);
  };
  return [value, set] as const;
}
const isNumber = (value: unknown) => typeof value === "number";
const isBoolean = (value: unknown) => typeof value === "boolean";

interface PaintedTile {
  canvas: HTMLCanvasElement;
  columns: number;
  palette32: Uint32Array;
  gain: number;
  volumeScale: VolumeScale;
}

const paintedTiles = new WeakMap<Float32Array, PaintedTile>();
let scratchImage: ImageData | null = null;
let scratchPixels32: Uint32Array | null = null;

function tileCanvasFor(
  data: Float32Array,
  columns: number,
  palette32: Uint32Array,
  gain: number,
  volumeScale: VolumeScale,
): HTMLCanvasElement | null {
  let entry = paintedTiles.get(data);
  if (
    entry &&
    entry.columns === columns &&
    entry.palette32 === palette32 &&
    entry.gain === gain &&
    entry.volumeScale === volumeScale
  ) {
    return entry.canvas;
  }
  const canvas = entry?.canvas ?? document.createElement("canvas");
  if (canvas.width !== columns) canvas.width = columns;
  if (canvas.height !== ROWS) canvas.height = ROWS;
  const context = canvas.getContext("2d");
  if (!context) return null;
  if (!scratchImage || !scratchPixels32 || scratchImage.width !== columns || scratchImage.height !== ROWS) {
    scratchImage = context.createImageData(columns, ROWS);
    scratchPixels32 = new Uint32Array(scratchImage.data.buffer);
  }
  fillSpectrogramPixels(data, scratchPixels32, palette32, gain, volumeScale);
  context.putImageData(scratchImage, 0, 0);
  entry = { canvas, columns, palette32, gain, volumeScale };
  paintedTiles.set(data, entry);
  return canvas;
}

const BUILTIN_PALETTE_GRADIENTS = new Map(
  PALETTES.filter((p) => p.id !== "custom").map((p) => [
    p.id,
    paletteGradient(paletteStops(p.id, DEFAULT_STOPS)),
  ]),
);

interface BandItem {
  key: number;
  start: number;
  end: number;
  chosen: boolean;
  background: boolean;
}

interface SegmentItem {
  key: string;
  lane: number;
  kind: VocalKind;
  at: Cursor;
  text: string;
  start: number;
  end: number;
  roman?: string;
  chosen: boolean;
  current: boolean;
  whole: boolean;
  rgb?: string;
}

interface VisibleTile {
  index: number;
  data: Float32Array;
  columns: number;
}

const SpectrogramStage = memo(function SpectrogramStage({
  windowLeft,
  zoom,
  bands,
  segments,
  selected,
  onSelectWord,
  onGrab,
  onWord,
}: {
  windowLeft: number;
  zoom: number;
  bands: BandItem[];
  segments: SegmentItem[];
  selected: ReadonlySet<string>;
  onSelectWord: (event: React.PointerEvent, at: Cursor, whole: boolean) => void;
  onGrab: (
    event: React.PointerEvent,
    at: Cursor,
    edge: Drag["edge"],
    whole: boolean,
  ) => void;
  onWord: (
    kind: "click" | "double" | "menu",
    event: React.MouseEvent,
    at: Cursor,
    whole: boolean,
  ) => void;
}) {
  const ms = (time: number) => (time / 1000) * zoom;
  return (
    <>
      {bands.map((band) => (
        <div
          key={`line:${band.key}`}
          className={`ttml-spectrum-line${band.chosen ? " chosen" : ""}${band.background ? " background" : ""}`}
          style={{
            left: ms(band.start) - windowLeft,
            width: Math.max(1, ms(band.end) - ms(band.start)),
          }}
        />
      ))}
      {segments.map((segment) => (
        <div
          key={segment.key}
          className={`ttml-spectrum-word ${segment.kind}${segment.whole ? " whole" : ""}${segment.chosen ? " chosen" : ""}${selected.has(segment.key) ? " selected" : ""}${segment.current ? " current" : ""}${segment.roman ? " has-roman" : ""}${segment.rgb ? " voiced" : ""}`}
          style={
            {
              left: ms(segment.start) - windowLeft,
              width: Math.max(1, ms(segment.end) - ms(segment.start)),
              "--lane": segment.lane,
              ...(segment.rgb && { "--voice-rgb": segment.rgb }),
            } as React.CSSProperties
          }
          title={`${segment.text} ${formatTime(segment.start)} – ${formatTime(segment.end)}`}
          onPointerDown={(event) =>
            onSelectWord(event, segment.at, segment.whole)
          }
          onClick={(event) => onWord("click", event, segment.at, segment.whole)}
          onDoubleClick={(event) =>
            onWord("double", event, segment.at, segment.whole)
          }
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onWord("menu", event, segment.at, segment.whole);
          }}
        >
          <div className="ttml-spectrum-head">
            {segment.roman && <small>{segment.roman}</small>}
            <span>{segment.text}</span>
          </div>
          {(["start", "end"] as const).map((edge) => (
            <i
              key={edge}
              className={`ttml-spectrum-edge ${edge}`}
              aria-label={`Move the ${edge} of ${segment.text}`}
              onPointerDown={(event) =>
                onGrab(event, segment.at, edge, segment.whole)
              }
            />
          ))}
        </div>
      ))}
    </>
  );
});

const RETRIES = 4;

interface Drag {
  at: Cursor;
  /** A line timed as a whole. */
  whole: boolean;
  edge: "start" | "end" | "word";
  from: number;
  x: number;
  pointer: number;
}

export const TtmlSpectrogram = memo(function TtmlSpectrogram({
  off,
  uri,
  audioId,
  covered,
  duration,
  position,
  playing,
  lines,
  cursor,
  picked,
  group,
  romanView,
  readings,
  wordRgb,
  onSeek,
  onLines,
  onCursor,
  onWord,
  onPlayFrom,
  onScrub,
  imageName,
  notify,
  beat,
  onBeat,
  divide,
  onDivide,
  assistance,
  onSnap,
  heard,
  read,
  rate,
  volume,
}: {
  /** Buttons the listener left out of the toolbar. */
  off: (id: CreatorButton) => boolean;
  uri: string;
  audioId?: number;
  /** A recording's heard stretches; its tiles reload as these grow. */
  covered?: [number, number][];
  duration: number;
  position: number;
  playing: boolean;
  lines: CreatorLine[];
  cursor: Cursor;
  picked: ReadonlySet<number>;
  /** Words picked with Ctrl or Shift. */
  group: Cursor[];
  romanView: RomanView;
  readings?: string[][];
  /** A word's singer colour; the line's own for unit -1. */
  wordRgb: (at: Cursor) => string | undefined;
  onSeek: (ms: number) => void;
  onLines: (lines: CreatorLine[]) => void;
  onCursor: (at: Cursor) => void;
  onWord: (
    kind: "click" | "double" | "menu",
    event: React.MouseEvent,
    at: Cursor,
  ) => void;
  onPlayFrom: (ms: number) => void;
  /** Called now and then while the playhead is dragged. */
  onScrub: (ms: number) => void;
  imageName: string;
  notify: (message: string, error?: boolean) => void;
  beat?: Beat;
  onBeat: (beat: Beat | undefined) => void;
  divide: number;
  onDivide: (divide: number) => void;
  assistance: TimingAssistance;
  /** Missing while the spectrogram assistant is chosen instead. */
  onSnap?: (on: boolean) => void;
  /** How far a music video runs from the song; the beat grid sits in song time. */
  heard: number;
  read: (at?: number) => number;
  rate: number;
  volume: number;
}) {
  const source = audioId === undefined ? uri : `file:${audioId}`;
  const [height, setHeight] = useStored(
    "lyssna.ttml-spectrum-height",
    240,
    isNumber,
    true,
  );
  const [gain, setGain] = useStored(
    "lyssna.ttml-spectrum-gain",
    0.5,
    isNumber,
    true,
  );
  const [palette, setPalette] = useStored<Palette>(
    PALETTE_KEY,
    "icy",
    validPalette,
  );
  const [customStops, setCustomStops] = useStored<ColorStop[]>(
    COLOR_STOPS_KEY,
    DEFAULT_STOPS,
    validColorStops,
  );
  const [follow, setFollow] = useStored(
    "lyssna.ttml-spectrum-follow",
    true,
    isBoolean,
  );
  const [center, setCenter] = useStored(
    "lyssna.ttml-spectrum-center",
    false,
    isBoolean,
  );
  const [everyLine, setEveryLine] = useStored(
    "lyssna.ttml-spectrum-every-line",
    true,
    isBoolean,
  );
  const [voiceView, setVoiceView] = useStored(
    "lyssna.ttml-spectrum-voice",
    false,
    isBoolean,
  );
  const [plainScale, setPitchScale] = useStored<"linear" | "log">(
    "lyssna.ttml-spectrum-pitch-scale",
    "log",
    validScale,
  );
  const pitchScale: PitchScale = voiceView ? "voice" : plainScale;
  const [volumeScale, setVolumeScale] = useStored<VolumeScale>(
    "lyssna.ttml-spectrum-volume-scale",
    "log",
    validScale,
  );
  const [zoom, setZoom] = useState(
    () =>
      readSpectrumView(uri)?.zoom ??
      stored("lyssna.ttml-spectrum-zoom", 200, isNumber),
  );
  const [windowLeft, setWindowLeft] = useState(0);
  const [width, setWidth] = useState(0);
  const [settings, setSettings] = useState(false);
  const [beatPreview, setBeatPreview] = useState<Beat>();
  const [ticking, setTicking] = useStored(
    "lyssna.ttml-metronome",
    false,
    isBoolean,
  );
  const snap = assistance.mode === "beat";
  const readGrid = useCallback(
    (at?: number) => read(at) - heard,
    [read, heard],
  );
  useBeatMetronome({
    enabled: ticking,
    beat: beatPreview ?? beat,
    read,
    playing,
    rate,
    offset: heard,
    volume,
  });
  const scrubbing = useRef(false);
  const placed = useRef(false);
  const scrubMsRef = useRef<number | null>(null);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const settingsMenu = useRef<HTMLDivElement>(null);
  // In the top layer, so the lyric cells above can't cover the taller menu.
  useLayoutEffect(() => {
    const menu = settingsMenu.current;
    const button = settingsButton.current;
    if (!settings || !menu || !button) return;
    const place = () => {
      const at = button.getBoundingClientRect();
      menu.style.right = `${Math.max(8, innerWidth - at.right)}px`;
      menu.style.bottom = `${innerHeight - at.top + 8}px`;
    };
    place();
    menu.showPopover?.();
    addEventListener("resize", place);
    return () => removeEventListener("resize", place);
  }, [settings]);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  dragRef.current = drag;
  const [preview, setPreview] = useState<CreatorLine[] | null>(null);
  const [loaded, setLoaded] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const failures = useRef(0);
  const retry = useRef<number | undefined>(undefined);
  const sourceRef = useRef(source);
  sourceRef.current = source;
  useEffect(
    () => () => {
      window.clearTimeout(retry.current);
      retry.current = undefined;
      failures.current = 0;
    },
    [source],
  );
  const area = useRef<HTMLDivElement>(null);
  const areaRectRef = useRef<DOMRect | null>(null);
  const plotCanvasRef = useRef<HTMLCanvasElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const hoverLineRef = useRef<HTMLDivElement>(null);
  const hoverTipRef = useRef<HTMLDivElement>(null);
  const hoverRef = useRef<{ x: number; y: number } | null>(null);
  const hoverTextRef = useRef("");
  const hoverEnvRef = useRef({ height, pitchScale });
  hoverEnvRef.current = { height, pitchScale };
  const readRef = useRef(read);
  readRef.current = read;
  const followRef = useRef(follow);
  followRef.current = follow;
  const plotEnvRef = useRef<{
    visible: VisibleTile[];
    gridBeat: Beat | undefined;
    beatPreview: boolean;
    divide: number;
    heard: number;
    palette32: Uint32Array | null;
    gain: number;
    volumeScale: VolumeScale;
    plotHeight: number;
  }>({
    visible: [],
    gridBeat: undefined,
    beatPreview: false,
    divide,
    heard,
    palette32: null,
    gain,
    volumeScale,
    plotHeight: height - RULER,
  });
  const plotDrawn = useRef<{
    left: number;
    span: number;
    zoom: number;
    width: number;
    height: number;
    duration: number;
    scale: number;
    visible: VisibleTile[];
    gridBeat: Beat | undefined;
    beatPreview: boolean;
    divide: number;
    heard: number;
    palette32: Uint32Array | null;
    gain: number;
    volumeScale: VolumeScale;
  } | null>(null);
  const lastPlotTransformRef = useRef("");
  const lastContentTransformRef = useRef("");
  const lastRulerTransformRef = useRef("");
  const lastPlayheadTransformRef = useRef("");
  const ruler = useRef<HTMLCanvasElement>(null);
  const rulerDrawn = useRef<{
    left: number;
    span: number;
    zoom: number;
    width: number;
    duration: number;
    scale: number;
  } | null>(null);
  const scrollRef = useRef(0);
  const windowLeftRef = useRef(windowLeft);
  windowLeftRef.current = windowLeft;
  const livePosition = playing ? read() : position;
  const positionRef = useRef(livePosition);
  positionRef.current = livePosition;
  const target = useRef({ zoom, scroll: 0 });
  const live = useRef({ zoom, scroll: 0, width, duration });
  live.current = { zoom, scroll: scrollRef.current, width, duration };
  const frame = useRef<number | null>(null);

  const span = (atZoom: number) => (live.current.duration / 1000) * atZoom;
  // Centred, the song's very start and end reach the middle too.
  const clampScroll = (value: number, atZoom: number) => {
    const { width: view } = live.current;
    const past = centred.current.center ? view / 2 : 0;
    return Math.max(-past, Math.min(value, span(atZoom) - view + past));
  };

  const syncRuler = (nextScroll: number, nextZoom: number) => {
    const element = ruler.current;
    const context = element?.getContext("2d");
    const { width: viewWidth, duration: viewDuration } = live.current;
    if (!element || !context || !viewWidth) return;
    const scale = devicePixelRatio || 1;
    const slide = (left: number) => {
      const shift = Math.round((nextScroll - left) * scale) / scale;
      const nextTransform = `translate3d(${-shift}px, 0, 0)`;
      if (lastRulerTransformRef.current !== nextTransform) {
        lastRulerTransformRef.current = nextTransform;
        element.style.transform = nextTransform;
      }
    };
    const zooming = Math.abs(target.current.zoom - nextZoom) >= 1;
    const last = rulerDrawn.current;
    if (
      last &&
      last.zoom === nextZoom &&
      last.width === viewWidth &&
      last.duration === viewDuration &&
      last.scale === scale &&
      (!zooming ? last.span >= viewWidth * 3 || viewWidth === 0 : true) &&
      Math.max(0, nextScroll) >= last.left &&
      nextScroll + viewWidth <= last.left + last.span
    ) {
      slide(last.left);
      return;
    }
    const left = zooming
      ? Math.max(0, Math.floor(nextScroll))
      : Math.max(0, Math.floor(nextScroll - viewWidth));
    const rulerSpan = zooming ? viewWidth : viewWidth * 3;
    rulerDrawn.current = {
      left,
      span: rulerSpan,
      zoom: nextZoom,
      width: viewWidth,
      duration: viewDuration,
      scale,
    };
    const rulerPixelW = Math.round(rulerSpan * scale);
    const rulerPixelH = Math.round(RULER * scale);
    if (element.width !== rulerPixelW) element.width = rulerPixelW;
    if (element.height !== rulerPixelH) element.height = rulerPixelH;
    element.style.width = `${rulerSpan}px`;
    slide(left);
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, rulerSpan, RULER);
    const step = rulerStep(nextZoom);
    const minor = step / 5;
    const from = Math.floor(((left / nextZoom) * 1000) / minor) * minor;
    const to = ((left + rulerSpan) / nextZoom) * 1000;
    context.font = "10px system-ui, sans-serif";
    context.textBaseline = "top";
    for (let ms = from; ms <= Math.min(to, viewDuration); ms += minor) {
      const x = Math.round((ms / 1000) * nextZoom - left) + 0.5;
      const major = Math.abs(ms / step - Math.round(ms / step)) < 1e-6;
      context.fillStyle = major ? "#ffffff8c" : "#ffffff40";
      context.fillRect(x, major ? RULER - 12 : RULER - 5, 1, major ? 12 : 5);
      if (major) {
        context.fillStyle = "#ffffffb3";
        context.fillText(formatTime(Math.round(ms)), x + 3, 8);
      }
    }
  };

  const syncHover = (nextScroll: number, nextZoom: number) => {
    const hover = hoverRef.current;
    const line = hoverLineRef.current;
    const tip = hoverTipRef.current;
    if (!hover || dragRef.current) {
      if (line && line.style.display !== "none") line.style.display = "none";
      if (tip && tip.style.display !== "none") tip.style.display = "none";
      return;
    }
    if (line) {
      if (line.style.display !== "") line.style.display = "";
      const nextTransform = `translate3d(${hover.x}px, 0, 0)`;
      if (line.style.transform !== nextTransform)
        line.style.transform = nextTransform;
    }
    if (tip) {
      if (tip.style.display !== "") tip.style.display = "";
      const nextTipTransform = `translate3d(${hover.x}px, 0, 0) translateX(-50%)`;
      if (tip.style.transform !== nextTipTransform)
        tip.style.transform = nextTipTransform;
      const hoverMs = ((nextScroll + hover.x) / nextZoom) * 1000;
      const { height: h, pitchScale: ps } = hoverEnvRef.current;
      const pHeight = h - RULER;
      const hoverHz =
        hover.y > RULER ? pitchHzAt(1 - (hover.y - RULER) / pHeight, ps) : null;
      const hoverFreqText =
        hoverHz === null
          ? null
          : ps !== "linear" && Math.round(hoverHz) < 1000
            ? `${Math.round(hoverHz)} Hz`
            : `${(hoverHz / 1000).toFixed(2)} kHz`;
      const text =
        hoverFreqText !== null
          ? `${formatTime(Math.round(hoverMs))} (${hoverFreqText} / ${noteName(hoverHz!)})`
          : formatTime(Math.round(hoverMs));
      if (text !== hoverTextRef.current) {
        hoverTextRef.current = text;
        if (tip.firstChild?.nodeType === Node.TEXT_NODE)
          tip.firstChild.nodeValue = text;
        else tip.textContent = text;
      }
    }
  };

  const drawPlot = (nextScroll: number, nextZoom: number) => {
    const element = plotCanvasRef.current;
    const context = element?.getContext("2d", { alpha: false });
    const { width: viewWidth, duration: viewDuration } = live.current;
    const env = plotEnvRef.current;
    if (!element || !context || viewWidth <= 0 || env.plotHeight <= 0) return;
    const scale = devicePixelRatio || 1;
    const slide = (left: number) => {
      const shift = Math.round((nextScroll - left) * scale) / scale;
      const nextTransform = `translate3d(${-shift}px, 0, 0)`;
      if (lastPlotTransformRef.current !== nextTransform) {
        lastPlotTransformRef.current = nextTransform;
        element.style.transform = nextTransform;
      }
    };
    const last = plotDrawn.current;
    if (
      last &&
      last.zoom === nextZoom &&
      last.width === viewWidth &&
      last.height === env.plotHeight &&
      last.duration === viewDuration &&
      last.scale === scale &&
      last.visible === env.visible &&
      last.gridBeat === env.gridBeat &&
      last.beatPreview === env.beatPreview &&
      last.divide === env.divide &&
      last.heard === env.heard &&
      last.palette32 === env.palette32 &&
      last.gain === env.gain &&
      last.volumeScale === env.volumeScale &&
      Math.max(0, nextScroll) >= last.left &&
      nextScroll + viewWidth <= last.left + last.span
    ) {
      slide(last.left);
      return;
    }

    // Paint only the visible viewport mid-zoom; once zoom settles, paint a
    // multi-viewport buffer so centered playback translates on the GPU with
    // zero per-frame canvas redraws.
    const zooming = Math.abs(target.current.zoom - nextZoom) >= 1;
    const maxSpan = Math.max(viewWidth, Math.floor(MAX_PLOT_CANVAS_PX / scale));
    const desiredSpan = zooming ? viewWidth : Math.min(viewWidth * 3, maxSpan);
    const winLeft = windowLeftRef.current;
    const winSpan = viewWidth * 3;
    let left: number;
    let plotSpan: number;
    if (zooming) {
      left = Math.max(0, nextScroll);
      plotSpan = viewWidth;
    } else if (
      desiredSpan >= winSpan &&
      Math.max(0, nextScroll) >= winLeft &&
      nextScroll + viewWidth <= winLeft + winSpan
    ) {
      left = winLeft;
      plotSpan = winSpan;
    } else {
      plotSpan = desiredSpan;
      const pad = Math.floor((plotSpan - viewWidth) / 2);
      left = Math.max(0, Math.floor(nextScroll - pad));
    }

    const pixelWidth = Math.max(1, Math.round(plotSpan * scale));
    const pixelHeight = Math.max(1, Math.round(env.plotHeight * scale));
    if (element.width !== pixelWidth) element.width = pixelWidth;
    if (element.height !== pixelHeight) element.height = pixelHeight;
    element.style.width = `${plotSpan}px`;
    plotDrawn.current = {
      left,
      span: plotSpan,
      zoom: nextZoom,
      width: viewWidth,
      height: env.plotHeight,
      duration: viewDuration,
      scale,
      visible: env.visible,
      gridBeat: env.gridBeat,
      beatPreview: env.beatPreview,
      divide: env.divide,
      heard: env.heard,
      palette32: env.palette32,
      gain: env.gain,
      volumeScale: env.volumeScale,
    };
    slide(left);

    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.fillStyle = "#05060f";
    context.fillRect(0, 0, plotSpan, env.plotHeight);
    const currentTilePx = (TILE_MS / 1000) * nextZoom;
    if (env.palette32 && currentTilePx > 0) {
      context.imageSmoothingEnabled = true;
      for (let i = 0; i < env.visible.length; i++) {
        const tile = env.visible[i];
        const tileLeft = tile.index * currentTilePx - left;
        if (tileLeft + currentTilePx <= 0 || tileLeft >= plotSpan) continue;
        const bitmap = tileCanvasFor(
          tile.data,
          tile.columns,
          env.palette32,
          env.gain,
          env.volumeScale,
        );
        if (bitmap) {
          context.drawImage(bitmap, tileLeft, 0, currentTilePx, env.plotHeight);
        }
      }
    }
    const gridBeat = env.gridBeat;
    if (gridBeat && nextZoom > 0) {
      const step = gridStep(gridBeat, env.divide);
      let stride = 1;
      while ((step * stride * nextZoom) / 1000 < 6 && stride < 1 << 16)
        stride *= 2;
      const fromMs = (left / nextZoom) * 1000;
      const toMs = ((left + plotSpan) / nextZoom) * 1000;
      const anchor = gridBeat.offsetMs + env.heard;
      const first =
        Math.ceil((Math.max(fromMs, 0) - anchor) / (step * stride)) * stride;
      const end = Math.min(toMs, viewDuration);
      const lineWidth = 1 / scale;
      for (let index = first; anchor + index * step <= end; index += stride) {
        const x =
          Math.round(
            (((anchor + index * step) / 1000) * nextZoom - left) * scale,
          ) / scale;
        if (x < 0 || x >= plotSpan) continue;
        context.fillStyle = env.beatPreview
          ? "#7fd3ff66"
          : index % (env.divide * 4) === 0
            ? "#ffe4a780"
            : index % env.divide === 0
              ? "#ffe4a74a"
              : "#ffe4a725";
        context.fillRect(x, 0, lineWidth, env.plotHeight);
      }
    }
  };

  const syncVisuals = (
    nextScroll: number,
    nextZoom: number,
    nowMs?: number,
  ) => {
    const scale = devicePixelRatio || 1;
    const snapPx = (value: number) => Math.round(value * scale) / scale;
    drawPlot(nextScroll, nextZoom);
    const content = contentRef.current;
    if (content) {
      const shift = snapPx(nextScroll - windowLeftRef.current);
      const nextTransform = `translate3d(${-shift}px, 0, 0)`;
      if (lastContentTransformRef.current !== nextTransform) {
        lastContentTransformRef.current = nextTransform;
        content.style.transform = nextTransform;
      }
    }
    syncRuler(nextScroll, nextZoom);
    const playhead = playheadRef.current;
    if (playhead) {
      const playMs = scrubMsRef.current ?? nowMs ?? positionRef.current;
      const playX = snapPx((playMs / 1000) * nextZoom - nextScroll);
      const nextTransform = `translate3d(${playX}px, 0, 0)`;
      if (lastPlayheadTransformRef.current !== nextTransform) {
        lastPlayheadTransformRef.current = nextTransform;
        playhead.style.transform = nextTransform;
      }
    }
    syncHover(nextScroll, nextZoom);
  };

  const maybeShiftWindow = (nextScroll: number, nextZoom: number) => {
    const next = renderWindow(
      nextScroll,
      live.current.width,
      span(nextZoom),
      windowLeftRef.current,
    );
    if (next !== windowLeftRef.current) setWindowLeft(next);
  };

  const shownUri = useRef(uri);
  const rememberView = () => {
    window.clearTimeout(viewTimer.current);
    if (!placed.current) return;
    const { zoom, scroll } = target.current;
    saveSpectrumView(shownUri.current, {
      zoom,
      leftMs: Math.round((scroll / zoom) * 1000),
    });
  };
  const viewTimer = useRef<number>(undefined);
  const keepView = () => {
    window.clearTimeout(viewTimer.current);
    viewTimer.current = window.setTimeout(rememberView, 600);
  };

  const glide = () => {
    if (frame.current !== null) return;
    const step = () => {
      const { zoom: nowZoom } = live.current;
      const nowScroll = scrollRef.current;
      const goal = target.current;
      const nextZoom = nowZoom + (goal.zoom - nowZoom) * 0.35;
      const zoomDone = Math.abs(nextZoom - goal.zoom) < 1;
      const appliedZoom = zoomDone ? goal.zoom : nextZoom;
      const lockedCenter =
        centred.current.center &&
        centred.current.playing &&
        !scrubbing.current &&
        !dragRef.current;
      const nextScroll = lockedCenter
        ? clampScroll(
            (positionRef.current / 1000) * appliedZoom - live.current.width / 2,
            appliedZoom,
          )
        : nowScroll + (goal.scroll - nowScroll) * 0.35;
      const scrollDone = lockedCenter || Math.abs(nextScroll - goal.scroll) < 1;
      const appliedScroll = scrollDone
        ? lockedCenter
          ? nextScroll
          : goal.scroll
        : nextScroll;
      const done = zoomDone && scrollDone;
      scrollRef.current = appliedScroll;
      live.current = {
        ...live.current,
        zoom: appliedZoom,
        scroll: appliedScroll,
      };
      if (appliedZoom !== nowZoom) setZoom(appliedZoom);
      syncVisuals(appliedScroll, appliedZoom);
      maybeShiftWindow(appliedScroll, appliedZoom);
      if (done) {
        frame.current = null;
        store("lyssna.ttml-spectrum-zoom", goal.zoom);
        keepView();
      } else frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
  };
  const jump = (value: number) => {
    target.current = {
      ...target.current,
      scroll: clampScroll(value, target.current.zoom),
    };
    glide();
  };
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  const zoomBy = (scale: number, x: number) => {
    const goal = target.current;
    const at = (goal.scroll + x) / goal.zoom;
    const zoomTo = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, goal.zoom * scale));
    target.current = {
      zoom: zoomTo,
      scroll: clampScroll(at * zoomTo - x, zoomTo),
    };
    glide();
  };
  // The buttons zoom around the playhead, or the middle while it's off screen.
  const zoomButton = (scale: number) => {
    const { width: view } = live.current;
    const x =
      (positionRef.current / 1000) * target.current.zoom -
      target.current.scroll;
    zoomBy(scale, x >= 0 && x <= view ? x : view / 2);
  };
  useEffect(() => {
    const element = area.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      areaRectRef.current = null;
      setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const locked = centred.current.center && centred.current.playing;
      const box = element.getBoundingClientRect();
      // Centred and playing, the view belongs to the playhead: zoom keeps it
      // in the middle and scrolling does nothing.
      const x = locked ? box.width / 2 : event.clientX - box.left;
      const goal = target.current;
      if (event.ctrlKey || (IS_MAC && event.metaKey)) {
        if (!event.deltaY) return;
        // A trackpad pinch sends many small steps.
        const scale =
          IS_MAC && event.deltaMode === 0
            ? Math.min(1.15, Math.max(0.85, Math.exp(-event.deltaY / 100)))
            : event.deltaY < 0
              ? 1.15
              : 0.85;
        zoomBy(scale, x);
        return;
      } else {
        if (locked) return;
        browsed.current = performance.now();
        target.current = {
          ...goal,
          scroll: clampScroll(
            goal.scroll + event.deltaY + event.deltaX,
            goal.zoom,
          ),
        };
      }
      glide();
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => {
      observer.disconnect();
      element.removeEventListener("wheel", wheel);
    };
  }, []);

  useEffect(() => {
    shownUri.current = uri;
    const view = readSpectrumView(uri);
    const nextZoom = Math.min(
      MAX_ZOOM,
      Math.max(MIN_ZOOM, view?.zoom ?? target.current.zoom),
    );
    const scroll = view ? (view.leftMs / 1000) * nextZoom : 0;
    target.current = { zoom: nextZoom, scroll };
    scrollRef.current = scroll;
    live.current = { ...live.current, zoom: nextZoom, scroll };
    setZoom(nextZoom);
    setWindowLeft(
      renderWindow(scroll, live.current.width, span(nextZoom), null),
    );
    setFailed(null);
    placed.current = false;
    return rememberView;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uri]);

  const shown = livePosition;
  const last = useRef(livePosition);
  // Scrolling away while the song plays holds the view for a while before
  // following the playhead again.
  const browsed = useRef(-Infinity);
  const centred = useRef({ center, playing });
  centred.current = { center, playing };
  const pausedAt = useRef(-Infinity);
  useEffect(() => {
    if (!playing) pausedAt.current = performance.now();
  }, [playing]);
  useLayoutEffect(() => {
    const jumped = Math.abs(shown - last.current) > 1000;
    last.current = shown;
    if (!width) return;
    if (dragRef.current || scrubbing.current) {
      syncVisuals(scrollRef.current, live.current.zoom);
      return;
    }
    const currentZoom = live.current.zoom;
    const x = (shown / 1000) * target.current.zoom;
    const view = target.current.scroll;
    const outside = x < view || x > view + width - 24;
    const resting = performance.now() - browsed.current >= FOLLOW_AFTER_MS;
    // Reopening the creator while paused starts the view at the playhead.
    const opening = !placed.current;
    placed.current = true;
    // Paused, the view stays on the playhead until the listener scrolls away.
    const browsedSincePause = !playing && browsed.current > pausedAt.current;
    if (center && (playing || !browsedSincePause || jumped || opening)) {
      // Centred, the song slides under a still playhead, so no glide unless zooming.
      const goal = clampScroll(
        (shown / 1000) * currentZoom - width / 2,
        currentZoom,
      );
      const targetGoal = clampScroll(x - width / 2, target.current.zoom);
      const zooming = Math.abs(target.current.zoom - currentZoom) >= 1;
      if (!zooming && frame.current !== null) {
        cancelAnimationFrame(frame.current);
        frame.current = null;
      }
      target.current = { ...target.current, scroll: targetGoal };
      scrollRef.current = goal;
      live.current = { ...live.current, scroll: goal };
      syncVisuals(goal, currentZoom);
      maybeShiftWindow(goal, currentZoom);
    } else {
      syncVisuals(scrollRef.current, currentZoom);
      if (outside && ((follow && playing && resting) || jumped || opening))
        jump(x - width * 0.1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, width, follow, center, playing]);

  useLayoutEffect(() => {
    if (!width) return;
    const clamped = clampScroll(scrollRef.current, zoom);
    scrollRef.current = clamped;
    live.current = { ...live.current, scroll: clamped };
    syncVisuals(clamped, zoom);
    maybeShiftWindow(clamped, zoom);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowLeft, zoom, width, duration]);

  // Drive continuous playhead / Center-playhead scrolling on its own rAF loop
  // so TtmlCreator doesn't re-render every frame during playback.
  useEffect(() => {
    if (!playing || !width) return;
    let playFrame = 0;
    let lastFrame = 0;
    const step = (now: number) => {
      playFrame = 0;
      if (document.hidden || windowActivity().minimized) return;
      if (frameDue(lastFrame, now)) {
        lastFrame = now;
        const nowMs = readRef.current();
        positionRef.current = nowMs;
        const currentZoom = live.current.zoom;
        const viewWidth = live.current.width;
        if (dragRef.current || scrubbing.current) {
          syncVisuals(scrollRef.current, currentZoom, nowMs);
        } else if (centred.current.center) {
          const goal = clampScroll(
            (nowMs / 1000) * currentZoom - viewWidth / 2,
            currentZoom,
          );
          const targetGoal = clampScroll(
            (nowMs / 1000) * target.current.zoom - viewWidth / 2,
            target.current.zoom,
          );
          const zooming = Math.abs(target.current.zoom - currentZoom) >= 1;
          target.current = { ...target.current, scroll: targetGoal };
          if (!zooming) {
            scrollRef.current = goal;
            live.current = { ...live.current, scroll: goal };
            syncVisuals(goal, currentZoom, nowMs);
            maybeShiftWindow(goal, currentZoom);
          }
        } else {
          syncVisuals(scrollRef.current, currentZoom, nowMs);
          const x = (nowMs / 1000) * target.current.zoom;
          const view = target.current.scroll;
          const outside = x < view || x > view + viewWidth - 24;
          const resting = now - browsed.current >= FOLLOW_AFTER_MS;
          if (outside && followRef.current && resting) {
            jump(x - viewWidth * 0.1);
          }
        }
      }
      playFrame = window.requestAnimationFrame(step);
    };
    const sync = () => {
      if (document.hidden || windowActivity().minimized) {
        if (playFrame) {
          window.cancelAnimationFrame(playFrame);
          playFrame = 0;
        }
      } else if (!playFrame) {
        playFrame = window.requestAnimationFrame(step);
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    const stopActivity = onWindowActivity(sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      stopActivity();
      if (playFrame) window.cancelAnimationFrame(playFrame);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, width]);

  useLayoutEffect(() => {
    syncHover(scrollRef.current, zoom);
  }, [drag, height, pitchScale, zoom]);

  const tilePx = (TILE_MS / 1000) * zoom;
  const detail = DETAIL.find((columns) => columns >= tilePx) ?? DETAIL.at(-1)!;
  const tileCount = Math.ceil(duration / TILE_MS);
  const windowSpan = width > 0 ? width * 3 : 0;
  const firstTile = Math.max(0, Math.floor(windowLeft / tilePx));
  const lastTile = Math.min(
    tileCount - 1,
    Math.ceil((windowLeft + windowSpan) / tilePx),
  );
  const coveredKey = useMemo(
    () => (covered && covered.length ? JSON.stringify(covered) : ""),
    [covered],
  );
  const scaleTag =
    pitchScale === "linear" && volumeScale === "linear"
      ? ""
      : `|${pitchScale}:${volumeScale}`;
  const visible = useMemo(() => {
    const out: VisibleTile[] = [];
    const heardIn = (index: number) =>
      covered ? `|${coveredIn(covered, index)}` : "";
    for (let index = firstTile; width && index <= lastTile; index++) {
      const heard = heardIn(index);
      const key = `${source}|${index}|${detail}${scaleTag}${heard}`;
      let data = tiles.get(key);
      let columns = detail;
      if (!data)
        for (const other of DETAIL) {
          const fallback = tiles.get(
            `${source}|${index}|${other}${scaleTag}${heard}`,
          );
          if (fallback) {
            data = fallback;
            columns = other;
            break;
          }
        }
      if (!data && covered) {
        const last = latest.get(`${source}|${index}${scaleTag}`);
        if (last) ({ data, columns } = last);
      }
      if (data) out.push({ index, data, columns });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    source,
    width,
    firstTile,
    lastTile,
    detail,
    scaleTag,
    Boolean(covered),
    coveredKey,
    loaded,
  ]);
  const shownTiles = useRef(visible);
  shownTiles.current = visible;
  useEffect(() => {
    if (!width || failed === source) return;
    const fetchTiles = () => {
      const heardIn = (index: number) =>
        covered ? `|${coveredIn(covered, index)}` : "";
      for (let index = firstTile; index <= lastTile; index++) {
        const key = `${source}|${index}|${detail}${scaleTag}${heardIn(index)}`;
        if (tiles.has(key) || asked.has(key)) continue;
        asked.add(key);
        loadTile(index, detail, ROWS)
          .then((data) => {
            if (data.length === detail * ROWS) {
              keep(
                key,
                data,
                covered ? `${source}|${index}${scaleTag}` : undefined,
                detail,
              );
              failures.current = 0;
              setLoaded((count) => count + 1);
            }
          })
          .catch(() => {
            // Spotify can drop the connection as a song starts, failing every
            // part asked for at once.
            if (sourceRef.current !== source || retry.current !== undefined)
              return;
            if (failures.current >= RETRIES) return setFailed(source);
            retry.current = window.setTimeout(
              () => {
                retry.current = undefined;
                setAttempt((count) => count + 1);
              },
              1500 * 2 ** failures.current++,
            );
          })
          .finally(() => asked.delete(key));
      }
    };
    const zooming = Math.abs(target.current.zoom - zoom) >= 1;
    if (zooming) {
      const timer = window.setTimeout(fetchTiles, 120);
      return () => window.clearTimeout(timer);
    }
    fetchTiles();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    uri,
    audioId,
    source,
    firstTile,
    lastTile,
    detail,
    width,
    failed,
    attempt,
    pitchScale,
    volumeScale,
    scaleTag,
    Boolean(covered),
    coveredKey,
  ]);

  const loadTile = async (index: number, columns: number, rows: number) => {
    const result = await rpc<ArrayBuffer | number[]>("track_spectrogram", {
      uri,
      audioId,
      fromMs: index * TILE_MS,
      toMs: (index + 1) * TILE_MS,
      columns,
      rows,
      ...(pitchScale !== "linear" ? { pitchScale } : {}),
      ...(volumeScale !== "linear" ? { volumeScale } : {}),
    });
    return Array.isArray(result)
      ? Float32Array.from(result)
      : new Float32Array(result);
  };
  const table = useMemo(
    () => paletteTable(palette, customStops),
    [palette, customStops],
  );
  const palette32 = useMemo(() => paletteTable32(table), [table]);
  const [exporting, setExporting] = useState(false);
  const exportImage = async () => {
    setExporting(true);
    try {
      const blob = await spectrogramImage({
        durationMs: duration,
        tileMs: TILE_MS,
        load: loadTile,
        palette: palette32,
        gain,
        volumeScale,
      });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = imageName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    } catch (error) {
      notify(
        `Couldn't export the spectrogram: ${error instanceof Error ? error.message : error}`,
        true,
      );
    } finally {
      setExporting(false);
    }
  };
  const updateColorStop = (index: number, patch: Partial<ColorStop>) =>
    setCustomStops(
      customStops.map((stop, at) =>
        at === index ? { ...stop, ...patch } : stop,
      ),
    );
  const addColorStop = () => {
    if (customStops.length >= MAX_STOPS) return;
    const sorted = [...customStops].sort((a, b) => a.position - b.position);
    const positions = [0, ...sorted.map((stop) => stop.position), 1];
    // The new stop goes in the middle of the widest gap, in the colour
    // the palette already has there.
    let position = 0.5;
    let gap = 0;
    for (let index = 1; index < positions.length; index++) {
      const span = positions[index] - positions[index - 1];
      if (span <= gap) continue;
      gap = span;
      position = (positions[index] + positions[index - 1]) / 2;
    }
    const at = Math.round(position * 255) * 4;
    const color =
      "#" +
      Array.from(table.subarray(at, at + 3), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
    setCustomStops([
      ...customStops,
      { position: Math.round(position * 1000) / 1000, color },
    ]);
  };

  const timeAt = (clientX: number) => {
    const box = area.current!.getBoundingClientRect();
    const x = Math.max(0, Math.min(box.width, clientX - box.left));
    const { zoom, duration } = live.current;
    return Math.max(
      0,
      Math.min(duration, ((scrollRef.current + x) / zoom) * 1000),
    );
  };
  // Pressing on the ruler, the plot or the playhead and dragging moves the
  // playhead with the pointer, seeking as it goes and once more on release.
  const scrub = (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    let lastSeek = 0;
    let lastHeard = 0;
    const from = event.clientX;
    scrubbing.current = true;
    setIsScrubbing(true);
    // A glide still under way would slide the song out from under the pointer.
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    target.current = { zoom: live.current.zoom, scroll: scrollRef.current };
    const pointer = event.pointerId;
    const follow = (moved: PointerEvent) => {
      if (moved.pointerId !== pointer) return;
      const time = timeAt(moved.clientX);
      scrubMsRef.current = time;
      syncVisuals(scrollRef.current, live.current.zoom);
      if (moved.timeStamp - lastSeek > 120) {
        lastSeek = moved.timeStamp;
        onSeek(time);
      }
      if (
        moved.timeStamp - lastHeard > SCRUB_EVERY_MS &&
        (lastHeard || Math.abs(moved.clientX - from) >= 3)
      ) {
        lastHeard = moved.timeStamp;
        onScrub(time);
      }
    };
    const up = (done: PointerEvent) => {
      if (done.pointerId !== pointer) return;
      window.removeEventListener("pointermove", follow);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (done.type === "pointerup") onSeek(timeAt(done.clientX));
      scrubMsRef.current = null;
      scrubbing.current = false;
      setIsScrubbing(false);
      syncVisuals(scrollRef.current, live.current.zoom);
    };
    scrubMsRef.current = timeAt(event.clientX);
    syncVisuals(scrollRef.current, live.current.zoom);
    window.addEventListener("pointermove", follow);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  // Playback moves the playhead every frame; reading it through refs keeps
  // the drag listeners, and the edit in progress, alive while it plays.
  const dragging = useRef({
    lines,
    zoom,
    position,
    onLines,
    onCursor,
    onWord,
    beat,
    divide,
    snap,
    assistance,
    heard,
    duration,
    pitchScale,
  });
  dragging.current = {
    lines,
    zoom,
    position,
    onLines,
    onCursor,
    onWord,
    beat,
    divide,
    snap,
    assistance,
    heard,
    duration,
    pitchScale,
  };
  // A drag ends with a click of its own, which mustn't pick the word.
  const dragMoved = useRef(false);
  const grab = useCallback(
    (
      event: React.PointerEvent,
      at: Cursor,
      edge: Drag["edge"],
      whole: boolean,
    ) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      dragMoved.current = false;
      const line = dragging.current.lines[at.line];
      const from = (whole ? line && lineSpan(line) : line?.units[at.unit])?.[
        edge === "end" ? "end" : "start"
      ];
      if (from === undefined) return;
      setDrag({
        at,
        whole,
        edge,
        from,
        x: event.clientX,
        pointer: event.pointerId,
      });
    },
    [],
  );
  const selectWord = useCallback(
    (event: React.PointerEvent, at: Cursor, whole: boolean) => {
      event.stopPropagation();
      if (whole || !(event.shiftKey || event.ctrlKey || event.metaKey))
        dragging.current.onCursor(at);
      grab(event, at, "word", whole);
    },
    [grab],
  );
  const wordAction = useCallback(
    (
      kind: "click" | "double" | "menu",
      event: React.MouseEvent,
      at: Cursor,
      whole: boolean,
    ) => {
      if (kind !== "menu" && (whole || dragMoved.current)) return;
      dragging.current.onWord(kind, event, at);
    },
    [],
  );
  const selected = useMemo(
    () => new Set(group.map(({ line, unit }) => `${line}:${unit}`)),
    [group],
  );
  useEffect(() => {
    if (!drag) return;
    let latest: CreatorLine[] | null = null;
    let moved = false;
    type Place = Pick<PointerEvent, "clientX" | "shiftKey" | "altKey">;
    let pending: Place | null = null;
    let lastX = drag.x;
    let dragFrame = 0;
    const apply = (event: Place) => {
      const {
        lines,
        zoom,
        beat,
        divide,
        snap,
        assistance,
        heard,
        duration,
        pitchScale,
      } = dragging.current;
      const shift = event.clientX - drag.x;
      if (!moved && Math.abs(shift) < 3) return;
      moved = true;
      dragMoved.current = true;
      let time = drag.from + (shift / zoom) * 1000;
      if (event.shiftKey) {
        // Shift places the edge freely.
      } else if (snap && beat)
        time = snapTime(beat, divide, time, heard, duration) ?? time;
      else if (Math.abs(((time - positionRef.current) / 1000) * zoom) < SNAP_PX)
        time = positionRef.current;
      else if (assistance.mode === "spectrum" && drag.edge !== "word") {
        const found = assistSpectrumTiming(
          shownTiles.current.map((tile) => ({ ...tile, rows: ROWS })),
          TILE_MS,
          time - heard,
          drag.edge === "end",
          assistance,
          pitchScale,
        );
        if (found !== undefined) time = found + heard;
      }
      // Alt drags the word or edge free of the syllable touching it.
      latest = drag.whole
        ? moveLineTiming(lines, drag.at.line, drag.edge, time, duration)
        : drag.edge === "word"
          ? panUnit(lines, drag.at, time, event.altKey)
          : moveEdge(lines, drag.at, drag.edge, time, event.altKey);
      setPreview(latest);
    };
    const show = (place: Place) => {
      pending = place;
      if (dragFrame) return;
      dragFrame = requestAnimationFrame(() => {
        dragFrame = 0;
        const nextEvent = pending;
        pending = null;
        if (nextEvent) apply(nextEvent);
      });
    };
    const move = (event: PointerEvent) => {
      if (event.pointerId !== drag.pointer) return;
      lastX = event.clientX;
      show(event);
    };
    // Shift or Alt pressed with the pointer still takes effect at once.
    const modifier = (event: KeyboardEvent) => {
      if ((event.key === "Shift" || event.key === "Alt") && !event.repeat)
        show({
          clientX: lastX,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
        });
    };
    const up = (event: PointerEvent) => {
      if (event.pointerId !== drag.pointer) return;
      if (dragFrame) {
        cancelAnimationFrame(dragFrame);
        dragFrame = 0;
      }
      if (event.type === "pointerup") {
        if (pending) apply(pending);
        const { lines, onLines } = dragging.current;
        if (latest && latest !== lines) onLines(latest);
      }
      pending = null;
      setDrag(null);
      setPreview(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("keydown", modifier, true);
    window.addEventListener("keyup", modifier, true);
    return () => {
      if (dragFrame) cancelAnimationFrame(dragFrame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("keydown", modifier, true);
      window.removeEventListener("keyup", modifier, true);
    };
  }, [drag]);

  const shownLines = preview ?? lines;
  const fromMs = (windowLeft / zoom) * 1000;
  const toMs = ((windowLeft + windowSpan) / zoom) * 1000;
  const lanes = useMemo(() => {
    const roman = lines.some(
      (line) => line.romanization || line.units.some((unit) => unit.roman),
    );
    return vocalLanes(
      lines,
      Math.floor((height - RULER) / (roman ? 38 : 26)),
    );
  }, [lines, height]);
  const bands = useMemo<BandItem[]>(
    () =>
      shownLines.flatMap((line, lineIndex) => {
        const chosen = lineIndex === cursor.line || picked.has(lineIndex);
        const span = everyLine || chosen ? lineSpan(line) : null;
        return span && span.end >= fromMs && span.start <= toMs
          ? [{ key: lineIndex, ...span, chosen, background: line.background }]
          : [];
      }),
    [shownLines, everyLine, cursor.line, picked, fromMs, toMs],
  );
  const segments = useMemo<SegmentItem[]>(
    () =>
      shownLines.flatMap<SegmentItem>((line, lineIndex) => {
        const chosen = lineIndex === cursor.line || picked.has(lineIndex);
        if (!everyLine && !chosen) return [];
        const timed = line.units.some(
          (unit) => unit.start !== undefined && unit.end !== undefined,
        );
        const span = timed ? null : lineSpan(line);
        // Line-synced lyrics only time the line, so it shows as one block.
        if (span)
          return span.end > span.start &&
            span.end >= fromMs &&
            span.start <= toMs
            ? [
                {
                  key: `${lineIndex}:line`,
                  lane: lanes[lineIndex].lane,
                  kind: lanes[lineIndex].kind,
                  at: { line: lineIndex, unit: 0 },
                  text: line.units
                    .map((unit, index) => {
                      const text =
                        (romanView === "replace" &&
                          readings?.[lineIndex]?.[index]) ||
                        unit.text;
                      return index && !unit.joined ? ` ${text}` : text;
                    })
                    .join(""),
                  start: span.start,
                  end: span.end,
                  roman:
                    romanView === "replace" ? undefined : line.romanization,
                  chosen,
                  current: lineIndex === cursor.line,
                  whole: true,
                  rgb: wordRgb({ line: lineIndex, unit: -1 }),
                },
              ]
            : [];
        return line.units.flatMap((unit, unitIndex) =>
          unit.start === undefined ||
          unit.end === undefined ||
          unit.end < fromMs ||
          unit.start > toMs
            ? []
            : [
                {
                  key: `${lineIndex}:${unitIndex}`,
                  lane:
                    lanes[lineIndex].unitLanes?.[unitIndex] ??
                    lanes[lineIndex].lane,
                  kind: lanes[lineIndex].kind,
                  at: { line: lineIndex, unit: unitIndex },
                  text:
                    (romanView === "replace" &&
                      readings?.[lineIndex]?.[unitIndex]) ||
                    unit.text,
                  start: unit.start,
                  end: unit.end,
                  roman:
                    romanView === "off"
                      ? unit.roman
                      : romanView === "inline"
                        ? readings?.[lineIndex]?.[unitIndex]
                        : undefined,
                  chosen,
                  current:
                    lineIndex === cursor.line && unitIndex === cursor.unit,
                  whole: false,
                  rgb: wordRgb({ line: lineIndex, unit: unitIndex }),
                },
              ],
        );
      }),
    [
      shownLines,
      lanes,
      everyLine,
      cursor.line,
      cursor.unit,
      picked,
      romanView,
      readings,
      wordRgb,
      fromMs,
      toMs,
    ],
  );

  const gridBeat = beatPreview ?? beat;
  const plotHeight = height - RULER;
  plotEnvRef.current = {
    visible,
    gridBeat,
    beatPreview: Boolean(beatPreview),
    divide,
    heard,
    palette32,
    gain,
    volumeScale,
    plotHeight,
  };
  useLayoutEffect(() => {
    drawPlot(scrollRef.current, live.current.zoom);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    visible,
    gridBeat,
    beatPreview,
    divide,
    heard,
    palette32,
    gain,
    volumeScale,
    plotHeight,
    width,
    duration,
  ]);

  const resize = (event: React.PointerEvent) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = height;
    let next = startHeight;
    let resizeFrame = 0;
    const move = (moved: PointerEvent) => {
      next = Math.round(
        Math.max(
          120,
          Math.min(
            Math.max(560, window.innerHeight * 0.8),
            startHeight + startY - moved.clientY,
          ),
        ),
      );
      if (resizeFrame) return;
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        setHeight(next);
      });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      if (resizeFrame) {
        cancelAnimationFrame(resizeFrame);
        resizeFrame = 0;
      }
      setHeight(next);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
  };

  const gainStep = Math.log2(Math.max(MIN_GAIN, Math.min(MAX_GAIN, gain)));
  const gainFill =
    ((gainStep - Math.log2(MIN_GAIN)) / Math.log2(MAX_GAIN / MIN_GAIN)) * 100;
  const gainText = `${Number(gain.toPrecision(2))}×`;
  const boost = Math.round(gainDb(gain));
  const totalSpan = Math.ceil(span(zoom));
  const contentWidth =
    windowSpan > 0
      ? Math.max(width, Math.min(totalSpan, windowSpan))
      : totalSpan;
  const ariaPosition = playing
    ? Math.round(position / 1000) * 1000
    : Math.round(position);

  return (
    <section className="ttml-spectrum" aria-label="Spectrogram">
      <div
        className="ttml-spectrum-resize"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the spectrogram"
        onPointerDown={resize}
      />
      <div className="ttml-spectrum-body" style={{ height }}>
        <div className="ttml-spectrum-side">
          <div className="ttml-spectrum-scale" style={{ top: RULER }}>
            {pitchTicks(pitchScale, plotHeight).map((hz) => (
              <span
                key={hz}
                style={{ bottom: `${pitchPosition(hz, pitchScale) * 100}%` }}
              >
                {hz >= 1000 ? `${hz / 1000}k` : hz}
              </span>
            ))}
          </div>
          <label
            className="ttml-spectrum-gain"
            title={
              volumeScale === "log"
                ? `Gain ${gainText} (${boost >= 0 ? "+" : ""}${boost} dB)`
                : `Gain ${gainText}`
            }
          >
            <input
              type="range"
              aria-label="Spectrogram gain"
              aria-valuetext={gainText}
              min={Math.log2(MIN_GAIN)}
              max={Math.log2(MAX_GAIN)}
              step={0.25}
              value={gainStep}
              style={{ ["--fill" as string]: `${gainFill}%` }}
              onChange={(event) => setGain(2 ** Number(event.target.value))}
            />
            <output>{gainText}</output>
          </label>
        </div>
        <div
          ref={area}
          className="ttml-spectrum-main"
          onPointerEnter={(event) => {
            areaRectRef.current = event.currentTarget.getBoundingClientRect();
          }}
          onPointerMove={(event) => {
            const box =
              areaRectRef.current ??
              (areaRectRef.current =
                event.currentTarget.getBoundingClientRect());
            hoverRef.current = {
              x: event.clientX - box.left,
              y: event.clientY - box.top,
            };
            syncHover(scrollRef.current, live.current.zoom);
          }}
          onPointerLeave={() => {
            areaRectRef.current = null;
            hoverRef.current = null;
            syncHover(scrollRef.current, live.current.zoom);
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            onPlayFrom(timeAt(event.clientX));
          }}
        >
          <div
            className="ttml-spectrum-ruler"
            role="slider"
            aria-label="Spectrogram position"
            aria-valuemin={0}
            aria-valuemax={duration}
            aria-valuenow={ariaPosition}
            onPointerDown={scrub}
          >
            <canvas ref={ruler} />
          </div>
          <div className="ttml-spectrum-plot" onPointerDown={scrub}>
            <canvas ref={plotCanvasRef} className="ttml-spectrum-canvas" />
            <div
              ref={contentRef}
              className="ttml-spectrum-content"
              style={{ width: contentWidth }}
            >
              <SpectrogramStage
                windowLeft={windowLeft}
                zoom={zoom}
                bands={bands}
                segments={segments}
                selected={selected}
                onSelectWord={selectWord}
                onGrab={grab}
                onWord={wordAction}
              />
            </div>
            <div
              ref={hoverLineRef}
              className="ttml-spectrum-hover"
              style={{ display: "none" }}
            />
            <div
              ref={playheadRef}
              className={`ttml-spectrum-playhead${isScrubbing ? " dragging" : ""}`}
            >
              <span
                className="ttml-spectrum-playhead-grip"
                aria-hidden="true"
                onPointerDown={scrub}
              />
            </div>
            {!visible.length && (
              <p className="ttml-spectrum-empty">
                {failed === source
                  ? "No spectrogram for this song."
                  : "Drawing the spectrogram…"}
              </p>
            )}
          </div>
          <div
            ref={hoverTipRef}
            className="ttml-spectrum-tip"
            style={{ display: "none" }}
          />
        </div>
      </div>
      <div className="ttml-spectrum-tools">
        {(
          [
            ["zoomOut", "Zoom out", 1 / BUTTON_ZOOM, ZoomOut],
            ["zoomIn", "Zoom in", BUTTON_ZOOM, ZoomIn],
          ] as const
        ).map(([id, label, scale, Icon]) => (
          <button
            key={id}
            hidden={off(id)}
            className="ttml-spectrum-tool"
            aria-label={label}
            title={`${label} (${MODIFIER}+scroll)`}
            disabled={scale > 1 ? zoom >= MAX_ZOOM : zoom <= MIN_ZOOM}
            onClick={() => zoomButton(scale)}
          >
            <Icon size={15} />
          </button>
        ))}
        <button
          hidden={off("everyLine")}
          className={`ttml-spectrum-tool${everyLine ? " on" : ""}`}
          aria-pressed={everyLine}
          aria-label="Show every line"
          title={everyLine ? "Showing every line" : "Showing the chosen lines"}
          onClick={() => setEveryLine(!everyLine)}
        >
          {everyLine ? <Eye size={15} /> : <EyeOff size={15} />}
          <span className="ttml-label">Show every line</span>
        </button>
        <button
          hidden={off("follow")}
          className={`ttml-spectrum-tool${follow ? " on" : ""}`}
          aria-pressed={follow}
          aria-label="Follow playback"
          title="Keep the playhead in view while playing"
          onClick={() => setFollow(!follow)}
        >
          <ArrowRightToLine size={15} />
          <span className="ttml-label">Follow playback</span>
        </button>
        <button
          hidden={off("center")}
          className={`ttml-spectrum-tool${center ? " on" : ""}`}
          aria-pressed={center}
          aria-label="Center playhead"
          title="Keep the playhead in the middle while playing"
          onClick={() => setCenter(!center)}
        >
          <Crosshair size={15} />
          <span className="ttml-label">Center playhead</span>
        </button>
        <button
          hidden={off("voice")}
          className={`ttml-spectrum-tool${voiceView ? " on" : ""}`}
          aria-pressed={voiceView}
          aria-label="Voice view"
          title="Bring out voices and hold back the music behind them"
          onClick={() => setVoiceView(!voiceView)}
        >
          <MicVocal size={15} />
          <span className="ttml-label">Voice view</span>
        </button>
        <button
          hidden={off("logPitch")}
          className={`ttml-spectrum-tool${pitchScale === "log" ? " on" : ""}`}
          aria-pressed={pitchScale === "log"}
          disabled={voiceView}
          aria-label="Logarithmic pitch scale"
          title={
            voiceView
              ? "Voice view has its own scale (80 Hz – 8 kHz)"
              : "Use a logarithmic frequency scale (50 Hz – 20 kHz)"
          }
          onClick={() => setPitchScale(plainScale === "log" ? "linear" : "log")}
        >
          <Music2 size={15} />
          <span className="ttml-label">Log pitch</span>
        </button>
        <button
          hidden={off("logVolume")}
          className={`ttml-spectrum-tool${volumeScale === "log" ? " on" : ""}`}
          aria-pressed={volumeScale === "log"}
          aria-label="Logarithmic volume"
          title="Show intensity on a decibel scale"
          onClick={() =>
            setVolumeScale(volumeScale === "log" ? "linear" : "log")
          }
        >
          <SlidersHorizontal size={15} />
          <span className="ttml-label">Log volume</span>
        </button>
        <button
          hidden={off("exportImage")}
          className="ttml-spectrum-tool"
          aria-label="Export spectrogram"
          title="Save the whole song's spectrogram as a PNG"
          disabled={exporting || duration <= 0}
          onClick={() => void exportImage()}
        >
          <ImageDown size={15} />
          <span className="ttml-label">
            {exporting ? "Exporting…" : "Export"}
          </span>
        </button>
        <span className="ttml-pin" hidden={off("beat")}>
        <BeatControls
          uri={uri}
          audioId={audioId}
          beat={beat}
          onBeat={onBeat}
          onPreview={setBeatPreview}
          read={readGrid}
          playing={playing}
          rate={rate}
          snap={snap}
          onSnap={onSnap}
          divide={divide}
          onDivide={onDivide}
          ticking={ticking}
          onTick={setTicking}
        />
        </span>
        <div className="ttml-spectrum-settings" hidden={off("colors")}>
          <button
            ref={settingsButton}
            className={`ttml-spectrum-tool${settings ? " on" : ""}`}
            aria-expanded={settings}
            aria-label="Spectrogram colours"
            title="Spectrogram colours"
            onClick={() => setSettings(!settings)}
          >
            <Settings2 size={15} />
            <span className="ttml-label">Colors</span>
          </button>
          {settings && (
            <div
              ref={settingsMenu}
              className="ttml-spectrum-menu"
              role="menu"
              aria-label="Colours"
              popover="manual"
            >
              {PALETTES.map((each) => (
                <button
                  key={each.id}
                  role="menuitemradio"
                  aria-checked={palette === each.id}
                  onClick={() => {
                    setPalette(each.id);
                    if (each.id !== "custom") setSettings(false);
                  }}
                >
                  <i
                    style={{
                      background:
                        BUILTIN_PALETTE_GRADIENTS.get(each.id) ??
                        paletteGradient(paletteStops(each.id, customStops)),
                    }}
                  />
                  {each.name}
                </button>
              ))}
              {palette === "custom" ? (
                <div className="ttml-palette-custom">
                  <p>0 is the quietest, 1 the loudest.</p>
                  {customStops.map((stop, index) => (
                    <div key={index} className="ttml-palette-stop">
                      <input
                        type="color"
                        aria-label={`Colour stop ${index + 1}`}
                        value={stop.color}
                        onChange={(event) =>
                          updateColorStop(index, {
                            color: event.currentTarget.value,
                          })
                        }
                      />
                      <input
                        type="range"
                        min="0"
                        max="1"
                        step="0.005"
                        aria-label={`Position of colour stop ${index + 1}`}
                        value={stop.position}
                        onChange={(event) =>
                          updateColorStop(index, {
                            position: event.currentTarget.valueAsNumber,
                          })
                        }
                      />
                      <span>{stop.position.toFixed(2)}</span>
                      <button
                        className="ttml-palette-remove"
                        disabled={customStops.length <= 2}
                        aria-label={`Remove colour stop ${index + 1}`}
                        title="Remove"
                        onClick={() =>
                          setCustomStops(
                            customStops.filter((_, at) => at !== index),
                          )
                        }
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                  <div className="ttml-palette-actions">
                    <button
                      disabled={customStops.length >= MAX_STOPS}
                      onClick={addColorStop}
                    >
                      <Plus size={13} /> Add colour
                    </button>
                    <button onClick={() => setCustomStops(DEFAULT_STOPS)}>
                      Reset
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  className="ttml-palette-customize"
                  onClick={() => {
                    setCustomStops(paletteStops(palette, customStops));
                    setPalette("custom");
                  }}
                >
                  Customize this palette
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
});
