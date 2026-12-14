import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRightToLine,
  Crosshair,
  Eye,
  EyeOff,
  Music2,
  Plus,
  Settings2,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { rpc } from "./bridge";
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
  panUnit,
} from "./ttml-creator-model";
import { BeatControls } from "./ttml-beat-controls";
import { gridStep, snapTime, type Beat } from "./beat-tempo";
import { useBeatMetronome } from "./beat-metronome";
import {
  assistSpectrumTiming,
  LOG_MIN_HZ,
  type PitchScale,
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
const MIN_ZOOM = 50;
const MAX_ZOOM = 10000;
const KEPT_TILES = 80;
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
  return Math.max(0, Math.min(1, hz / TOP_HZ));
}

export function pitchHzAt(
  position: number,
  scale: PitchScale = "linear",
): number {
  const clamped = Math.max(0, Math.min(1, position));
  return scale === "log"
    ? LOG_MIN_HZ * (TOP_HZ / LOG_MIN_HZ) ** clamped
    : clamped * TOP_HZ;
}

export function pitchTicks(scale: PitchScale, plotHeight: number): number[] {
  if (scale === "linear") return [20000, 15000, 10000, 5000];
  return plotHeight < 160
    ? [10000, 5000, 1000, 500, 100]
    : [20000, 10000, 5000, 2000, 1000, 500, 200, 100];
}

export const colourIndex = (
  level: number,
  gain: number,
  volumeScale: VolumeScale = "linear",
) => {
  if (volumeScale === "log") {
    if (level <= 0) return 0;
    const db = (level - 1) * LOG_DB_RANGE + (gain - 3) * 6;
    const normalized = Math.max(
      0,
      Math.min(1, (db - LOG_FLOOR_DB) / LOG_SPAN_DB),
    );
    return Math.floor(normalized * 255 + 0.5);
  }
  return Math.min(255, Math.floor(level * LEVEL_SPAN * gain * 255 + 0.5));
};

export function noteName(hz: number) {
  if (hz < 8) return "";
  const midi = Math.round(69 + 12 * Math.log2(hz / 440));
  return `${NOTES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

export type VocalKind = "main" | "overlap" | "background";

/**
 * Header rows for each line's words: lead vocals share the top row, a lead
 * line whose words are sung over another's drops to the next free row, and
 * background vocals sit in rows under the lead lines they overlap. Overlap
 * counts timed words only; a line's span can reach past its last word.
 */
export function vocalLanes(
  lines: CreatorLine[],
): { lane: number; kind: VocalKind }[] {
  const words = lines.map((line) => {
    const timed = line.units.flatMap((unit) =>
      unit.start !== undefined &&
      unit.end !== undefined &&
      unit.end > unit.start
        ? [{ start: unit.start, end: unit.end }]
        : [],
    );
    const span = timed.length ? null : lineSpan(line);
    return span && span.end > span.start ? [span] : timed;
  });
  const clash = (a: number, b: number) =>
    words[a].some((one) =>
      words[b].some((two) => one.start < two.end && two.start < one.end),
    );
  const lanes = lines.map(() => ({ lane: 0, kind: "main" as VocalKind }));
  const order = (background: boolean) =>
    lines
      .map((line, index) => index)
      .filter(
        (index) =>
          lines[index].background === background && words[index].length,
      )
      .sort((a, b) => words[a][0].start - words[b][0].start);
  const place = (rows: number[][], index: number, from: number) => {
    let lane = from;
    while (rows[lane]?.some((other) => clash(index, other))) lane++;
    (rows[lane] ??= []).push(index);
    return lane;
  };
  const leads = order(false);
  const leadRows: number[][] = [];
  for (const index of leads) {
    const lane = place(leadRows, index, 0);
    lanes[index] = { lane, kind: lane ? "overlap" : "main" };
  }
  const backingRows: number[][] = [];
  for (const index of order(true)) {
    const under = leads
      .filter((other) => clash(index, other))
      .reduce((deepest, other) => Math.max(deepest, lanes[other].lane), 0);
    lanes[index] = {
      lane: place(backingRows, index, under + 1),
      kind: "background",
    };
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
// A recording's newest tile at each place, shown while the next one loads.
const latest = new Map<string, { data: Float32Array; columns: number }>();
const asked = new Set<string>();
function keep(key: string, data: Float32Array, place?: string, columns = 0) {
  tiles.delete(key);
  tiles.set(key, data);
  while (tiles.size > KEPT_TILES) tiles.delete(tiles.keys().next().value!);
  if (place === undefined) return;
  latest.delete(place);
  latest.set(place, { data, columns });
  while (latest.size > KEPT_TILES) latest.delete(latest.keys().next().value!);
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
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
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
function useStored<T>(
  key: string,
  fallback: T,
  valid: (value: unknown) => boolean,
) {
  const [value, setValue] = useState<T>(() => stored(key, fallback, valid));
  const set = (next: T) => {
    setValue(next);
    store(key, next);
  };
  return [value, set] as const;
}
const isNumber = (value: unknown) => typeof value === "number";
const isBoolean = (value: unknown) => typeof value === "boolean";

function Tile({
  data,
  columns,
  left,
  width,
  table,
  gain,
  volumeScale,
}: {
  data: Float32Array;
  columns: number;
  left: number;
  width: number;
  table: Uint8ClampedArray;
  gain: number;
  volumeScale: VolumeScale;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const image = context.createImageData(columns, ROWS);
    for (let index = 0; index < columns * ROWS; index++) {
      const at = colourIndex(data[index], gain, volumeScale) * 4;
      image.data.set(table.subarray(at, at + 4), index * 4);
    }
    context.putImageData(image, 0, 0);
  }, [data, columns, table, gain, volumeScale]);
  return (
    <canvas
      ref={canvas}
      className="ttml-spectrum-tile"
      width={columns}
      height={ROWS}
      style={{ left, width }}
    />
  );
}

interface Drag {
  at: Cursor;
  edge: "start" | "end" | "word";
  from: number;
  x: number;
}

export function TtmlSpectrogram({
  uri,
  audioId,
  covered,
  duration,
  position,
  playing,
  lines,
  cursor,
  picked,
  onSeek,
  onLines,
  onCursor,
  onPlayUnit,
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
  onSeek: (ms: number) => void;
  onLines: (lines: CreatorLine[]) => void;
  onCursor: (at: Cursor) => void;
  onPlayUnit: (at: Cursor) => void;
  beat?: Beat;
  onBeat: (beat: Beat | undefined) => void;
  divide: number;
  onDivide: (divide: number) => void;
  assistance: TimingAssistance;
  /** Missing while the spectrogram assistant is chosen instead. */
  onSnap?: (on: boolean) => void;
  /** The listener's lyric offset; the beat grid sits in song time. */
  heard: number;
  read: () => number;
  rate: number;
  volume: number;
}) {
  const source = audioId === undefined ? uri : `file:${audioId}`;
  const [height, setHeight] = useStored(
    "lyssna.ttml-spectrum-height",
    240,
    isNumber,
  );
  const [gain, setGain] = useStored("lyssna.ttml-spectrum-gain", 3, isNumber);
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
  const [pitchScale, setPitchScale] = useStored<PitchScale>(
    "lyssna.ttml-spectrum-pitch-scale",
    "log",
    validScale,
  );
  const [volumeScale, setVolumeScale] = useStored<VolumeScale>(
    "lyssna.ttml-spectrum-volume-scale",
    "log",
    validScale,
  );
  const [zoom, setZoom] = useState(() =>
    stored("lyssna.ttml-spectrum-zoom", 200, isNumber),
  );
  const [scroll, setScroll] = useState(0);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const [settings, setSettings] = useState(false);
  const [beatPreview, setBeatPreview] = useState<Beat>();
  const [ticking, setTicking] = useStored(
    "lyssna.ttml-metronome",
    false,
    isBoolean,
  );
  const snap = assistance.mode === "beat";
  const readGrid = () => read() - heard;
  useBeatMetronome({
    enabled: ticking,
    beat,
    read,
    playing,
    rate,
    offset: heard,
    volume,
  });
  const scrubbing = useRef(false);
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
  const [preview, setPreview] = useState<CreatorLine[] | null>(null);
  const [, setLoaded] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLCanvasElement>(null);
  const rulerDrawn = useRef<{
    left: number;
    zoom: number;
    width: number;
    duration: number;
    scale: number;
  } | null>(null);
  const target = useRef({ zoom, scroll });
  const live = useRef({ zoom, scroll, width, duration });
  live.current = { zoom, scroll, width, duration };
  const frame = useRef<number | null>(null);

  const span = (atZoom: number) => (live.current.duration / 1000) * atZoom;
  const clampScroll = (value: number, atZoom: number) =>
    Math.max(0, Math.min(value, span(atZoom) - live.current.width));
  const glide = () => {
    if (frame.current !== null) return;
    const step = () => {
      const { zoom: nowZoom, scroll: nowScroll } = live.current;
      const goal = target.current;
      const nextZoom = nowZoom + (goal.zoom - nowZoom) * 0.35;
      const nextScroll = nowScroll + (goal.scroll - nowScroll) * 0.35;
      const done =
        Math.abs(nextZoom - goal.zoom) < 1 &&
        Math.abs(nextScroll - goal.scroll) < 1;
      setZoom(done ? goal.zoom : nextZoom);
      setScroll(done ? goal.scroll : nextScroll);
      live.current = {
        ...live.current,
        zoom: done ? goal.zoom : nextZoom,
        scroll: done ? goal.scroll : nextScroll,
      };
      if (done) {
        frame.current = null;
        store("lyssna.ttml-spectrum-zoom", goal.zoom);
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

  useEffect(() => {
    const element = area.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(entry.contentRect.width),
    );
    observer.observe(element);
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const locked = centred.current.center && centred.current.playing;
      const box = element.getBoundingClientRect();
      // Centred and playing, the view belongs to the playhead: zoom keeps it
      // in the middle and scrolling does nothing.
      const x = locked ? box.width / 2 : event.clientX - box.left;
      const goal = target.current;
      if (event.ctrlKey) {
        const at = (goal.scroll + x) / goal.zoom;
        const zoomTo = Math.min(
          MAX_ZOOM,
          Math.max(MIN_ZOOM, goal.zoom * (event.deltaY < 0 ? 1.15 : 0.85)),
        );
        target.current = {
          zoom: zoomTo,
          scroll: clampScroll(at * zoomTo - x, zoomTo),
        };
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

  const placed = useRef(false);
  useEffect(() => {
    target.current = { zoom: target.current.zoom, scroll: 0 };
    setScroll(0);
    setFailed(null);
    placed.current = false;
  }, [uri]);

  const shown = position;
  const last = useRef(position);
  // Scrolling away while the song plays holds the view for a while before
  // following the playhead again.
  const browsed = useRef(-Infinity);
  const centred = useRef({ center, playing });
  centred.current = { center, playing };
  const pausedAt = useRef(-Infinity);
  useEffect(() => {
    if (!playing) pausedAt.current = performance.now();
  }, [playing]);
  useEffect(() => {
    const jumped = Math.abs(shown - last.current) > 1000;
    last.current = shown;
    if (!width || drag || scrubbing.current) return;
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
      // Centred, the song slides under a still playhead, so no glide.
      const goal = clampScroll(x - width / 2, target.current.zoom);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      target.current = { ...target.current, scroll: goal };
      live.current = { ...live.current, scroll: goal };
      setScroll(goal);
    } else if (outside && ((follow && playing && resting) || jumped || opening))
      jump(x - width * 0.1);
  }, [shown, width, follow, center, playing]);

  const tilePx = (TILE_MS / 1000) * zoom;
  const detail = DETAIL.find((columns) => columns >= tilePx) ?? DETAIL.at(-1)!;
  const tileCount = Math.ceil(duration / TILE_MS);
  const firstTile = Math.max(0, Math.floor(scroll / tilePx) - 1);
  const lastTile = Math.min(
    tileCount - 1,
    Math.ceil((scroll + width) / tilePx) + 1,
  );
  const visible: { index: number; data: Float32Array; columns: number }[] = [];
  const shownTiles = useRef(visible);
  const heardIn = (index: number) =>
    covered ? `|${coveredIn(covered, index)}` : "";
  const scaleTag =
    pitchScale === "linear" && volumeScale === "linear"
      ? ""
      : `|${pitchScale}:${volumeScale}`;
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
    if (data) visible.push({ index, data, columns });
  }
  shownTiles.current = visible;
  useEffect(() => {
    if (!width || failed === source) return;
    for (let index = firstTile; index <= lastTile; index++) {
      const key = `${source}|${index}|${detail}${scaleTag}${heardIn(index)}`;
      if (tiles.has(key) || asked.has(key)) continue;
      asked.add(key);
      rpc<ArrayBuffer | number[]>("track_spectrogram", {
        uri,
        audioId,
        fromMs: index * TILE_MS,
        toMs: (index + 1) * TILE_MS,
        columns: detail,
        rows: ROWS,
        ...(pitchScale !== "linear" ? { pitchScale } : {}),
        ...(volumeScale !== "linear" ? { volumeScale } : {}),
      })
        .then((result) => {
          const data = Array.isArray(result)
            ? Float32Array.from(result)
            : new Float32Array(result);
          if (data.length === detail * ROWS) {
            keep(
              key,
              data,
              covered ? `${source}|${index}${scaleTag}` : undefined,
              detail,
            );
            setLoaded((count) => count + 1);
          }
        })
        .catch(() => setFailed(source))
        .finally(() => asked.delete(key));
    }
    // Rebuilt from `covered` each render; its text is what matters.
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
    pitchScale,
    volumeScale,
    scaleTag,
    covered && JSON.stringify(covered),
  ]);

  const table = useMemo(
    () => paletteTable(palette, customStops),
    [palette, customStops],
  );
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

  useLayoutEffect(() => {
    const element = ruler.current;
    const context = element?.getContext("2d");
    if (!element || !context || !width) return;
    const scale = devicePixelRatio;
    const slide = (left: number) => {
      const shift = Math.round((scroll - left) * scale) / scale;
      element.style.transform = `translate3d(${-shift}px, 0, 0)`;
    };
    // Redrawing costs ~2ms a frame while following playback, so the canvas
    // spans three views and slides until the view nears its edge.
    const last = rulerDrawn.current;
    if (
      last &&
      last.zoom === zoom &&
      last.width === width &&
      last.duration === duration &&
      last.scale === scale &&
      scroll >= last.left &&
      scroll <= last.left + width * 2
    ) {
      slide(last.left);
      return;
    }
    const left = Math.max(0, Math.floor(scroll - width));
    const span = width * 3;
    rulerDrawn.current = { left, zoom, width, duration, scale };
    element.width = Math.round(span * scale);
    element.height = Math.round(RULER * scale);
    element.style.width = `${span}px`;
    slide(left);
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, span, RULER);
    const step = rulerStep(zoom);
    const minor = step / 5;
    const from = Math.floor(((left / zoom) * 1000) / minor) * minor;
    const to = ((left + span) / zoom) * 1000;
    context.font = "10px system-ui, sans-serif";
    context.textBaseline = "top";
    for (let ms = from; ms <= Math.min(to, duration); ms += minor) {
      const x = Math.round((ms / 1000) * zoom - left) + 0.5;
      const major = Math.abs(ms / step - Math.round(ms / step)) < 1e-6;
      context.fillStyle = major ? "#ffffff8c" : "#ffffff40";
      context.fillRect(x, major ? RULER - 12 : RULER - 5, 1, major ? 12 : 5);
      if (major) {
        context.fillStyle = "#ffffffb3";
        context.fillText(formatTime(Math.round(ms)), x + 3, 8);
      }
    }
  }, [zoom, scroll, width, duration]);

  const timeAt = (clientX: number) => {
    const box = area.current!.getBoundingClientRect();
    const x = Math.max(0, Math.min(box.width, clientX - box.left));
    const { scroll, zoom, duration } = live.current;
    return Math.max(0, Math.min(duration, ((scroll + x) / zoom) * 1000));
  };
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  // Pressing on the ruler, the plot or the playhead and dragging moves the
  // playhead with the pointer, seeking as it goes and once more on release.
  const scrub = (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    let lastSeek = 0;
    scrubbing.current = true;
    // A glide still under way would slide the song out from under the pointer.
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    target.current = { zoom: live.current.zoom, scroll: live.current.scroll };
    const follow = (moved: PointerEvent) => {
      const time = timeAt(moved.clientX);
      setScrubMs(time);
      if (moved.timeStamp - lastSeek > 120) {
        lastSeek = moved.timeStamp;
        onSeek(time);
      }
    };
    const up = (done: PointerEvent) => {
      window.removeEventListener("pointermove", follow);
      window.removeEventListener("pointerup", up);
      onSeek(timeAt(done.clientX));
      setScrubMs(null);
      scrubbing.current = false;
    };
    setScrubMs(timeAt(event.clientX));
    window.addEventListener("pointermove", follow);
    window.addEventListener("pointerup", up);
  };

  const grab = (event: React.PointerEvent, at: Cursor, edge: Drag["edge"]) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const from =
      lines[at.line]?.units[at.unit]?.[edge === "end" ? "end" : "start"];
    if (from === undefined) return;
    setDrag({ at, edge, from, x: event.clientX });
  };
  // Playback moves the playhead every frame; reading it through refs keeps
  // the drag listeners, and the edit in progress, alive while it plays.
  const dragging = useRef({
    lines,
    zoom,
    position,
    onLines,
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
    beat,
    divide,
    snap,
    assistance,
    heard,
    duration,
    pitchScale,
  };
  useEffect(() => {
    if (!drag) return;
    let latest: CreatorLine[] | null = null;
    let moved = false;
    const move = (event: PointerEvent) => {
      const {
        lines,
        zoom,
        position,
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
      let time = drag.from + (shift / zoom) * 1000;
      if (event.shiftKey) {
        // Shift places the edge freely.
      } else if (snap && beat)
        time = snapTime(beat, divide, time, heard, duration) ?? time;
      else if (Math.abs(((time - position) / 1000) * zoom) < SNAP_PX)
        time = position;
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
      latest =
        drag.edge === "word"
          ? panUnit(lines, drag.at, time, event.altKey)
          : moveEdge(lines, drag.at, drag.edge, time, event.altKey);
      setPreview(latest);
    };
    const up = () => {
      const { lines, onLines } = dragging.current;
      if (latest && latest !== lines) onLines(latest);
      setDrag(null);
      setPreview(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [drag]);

  const shownLines = preview ?? lines;
  const ms = (time: number) => (time / 1000) * zoom;
  const fromMs = (scroll / zoom) * 1000;
  const toMs = ((scroll + width) / zoom) * 1000;
  const lanes = useMemo(() => vocalLanes(shownLines), [shownLines]);
  const bands = shownLines.flatMap((line, lineIndex) => {
    const chosen = lineIndex === cursor.line || picked.has(lineIndex);
    const span = everyLine || chosen ? lineSpan(line) : null;
    return span && span.end >= fromMs && span.start <= toMs
      ? [{ key: lineIndex, ...span, chosen, background: line.background }]
      : [];
  });
  const segments = shownLines.flatMap((line, lineIndex) => {
    const chosen = lineIndex === cursor.line || picked.has(lineIndex);
    if (!everyLine && !chosen) return [];
    const timed = line.units.some(
      (unit) => unit.start !== undefined && unit.end !== undefined,
    );
    const span = timed ? null : lineSpan(line);
    // Line-synced lyrics only time the line, so it shows as one block.
    if (span)
      return span.end > span.start && span.end >= fromMs && span.start <= toMs
        ? [
            {
              key: `${lineIndex}:line`,
              ...lanes[lineIndex],
              at: { line: lineIndex, unit: 0 },
              text: line.units
                .map((unit, index) =>
                  index && !unit.joined ? ` ${unit.text}` : unit.text,
                )
                .join(""),
              start: span.start,
              end: span.end,
              roman: line.romanization,
              chosen,
              current: false,
              whole: true,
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
              ...lanes[lineIndex],
              at: { line: lineIndex, unit: unitIndex },
              text: unit.text,
              start: unit.start,
              end: unit.end,
              roman: unit.roman,
              chosen,
              current: lineIndex === cursor.line && unitIndex === cursor.unit,
              whole: false,
            },
          ],
    );
  });

  const gridBeat = beatPreview ?? beat;
  const beatLines: { key: number; x: number; kind: string }[] = [];
  if (gridBeat && width) {
    const step = gridStep(gridBeat, divide);
    let stride = 1;
    while (ms(step * stride) < 6 && stride < 1 << 16) stride *= 2;
    const anchor = gridBeat.offsetMs + heard;
    const first =
      Math.ceil((Math.max(fromMs, 0) - anchor) / (step * stride)) * stride;
    const end = Math.min(toMs, duration);
    for (let index = first; anchor + index * step <= end; index += stride)
      beatLines.push({
        key: index,
        x: ms(anchor + index * step),
        kind:
          index % (divide * 4) === 0
            ? "bar"
            : index % divide === 0
              ? "beat"
              : "sub",
      });
  }

  const resize = (event: React.PointerEvent) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = height;
    let next = startHeight;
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
      setHeight(next);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      setHeight(next);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
  };

  const hoverMs = hover ? ((scroll + hover.x) / zoom) * 1000 : 0;
  const plotHeight = height - RULER;
  const hoverHz =
    hover && hover.y > RULER
      ? pitchHzAt(1 - (hover.y - RULER) / plotHeight, pitchScale)
      : null;
  const hoverFreqText =
    hoverHz === null
      ? null
      : pitchScale === "log" && Math.round(hoverHz) < 1000
        ? `${Math.round(hoverHz)} Hz`
        : `${(hoverHz / 1000).toFixed(2)} kHz`;
  const gainFill = ((gain - 0.5) / 7.5) * 100;
  const gainDb = (gain - 3) * 6;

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
                ? `Gain ${gain}× (${gainDb >= 0 ? "+" : ""}${gainDb} dB)`
                : `Gain ${gain}×`
            }
          >
            <input
              type="range"
              aria-label="Spectrogram gain"
              min={0.5}
              max={8}
              step={0.5}
              value={gain}
              style={{ ["--fill" as string]: `${gainFill}%` }}
              onChange={(event) => setGain(Number(event.target.value))}
            />
            <output>{gain}×</output>
          </label>
        </div>
        <div
          ref={area}
          className="ttml-spectrum-main"
          onPointerMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            setHover({
              x: event.clientX - box.left,
              y: event.clientY - box.top,
            });
          }}
          onPointerLeave={() => setHover(null)}
          onContextMenu={(event) => event.preventDefault()}
        >
          <div
            className="ttml-spectrum-ruler"
            role="slider"
            aria-label="Spectrogram position"
            aria-valuemin={0}
            aria-valuemax={duration}
            aria-valuenow={Math.round(position)}
            onPointerDown={scrub}
          >
            <canvas ref={ruler} />
          </div>
          <div className="ttml-spectrum-plot" onPointerDown={scrub}>
            <div
              className="ttml-spectrum-content"
              style={{
                width: Math.ceil(span(zoom)),
                transform: `translate3d(${-scroll}px, 0, 0)`,
              }}
            >
              {visible.map((tile) => (
                <Tile
                  key={tile.index}
                  data={tile.data}
                  columns={tile.columns}
                  left={tile.index * tilePx}
                  width={tilePx}
                  table={table}
                  gain={gain}
                  volumeScale={volumeScale}
                />
              ))}
              {beatLines.map((line) => (
                <div
                  key={line.key}
                  className={`ttml-spectrum-beat ${line.kind}${beatPreview ? " preview" : ""}`}
                  style={{ left: line.x }}
                />
              ))}
              {bands.map((band) => (
                <div
                  key={band.key}
                  className={`ttml-spectrum-line${band.chosen ? " chosen" : ""}${band.background ? " background" : ""}`}
                  style={{
                    left: ms(band.start),
                    width: Math.max(1, ms(band.end) - ms(band.start)),
                  }}
                />
              ))}
              {segments.map((segment) => (
                <div
                  key={segment.key}
                  className={`ttml-spectrum-word ${segment.kind}${segment.whole ? " whole" : ""}${segment.chosen ? " chosen" : ""}${segment.current ? " current" : ""}`}
                  style={
                    {
                      left: ms(segment.start),
                      width: Math.max(1, ms(segment.end) - ms(segment.start)),
                      "--lane": segment.lane,
                    } as React.CSSProperties
                  }
                  title={`${segment.text} ${formatTime(segment.start)} – ${formatTime(segment.end)}`}
                  onPointerDown={(event) => {
                    event.stopPropagation();
                    onCursor(segment.at);
                    if (!segment.whole) grab(event, segment.at, "word");
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onPlayUnit(segment.at);
                  }}
                >
                  <div className="ttml-spectrum-head">
                    {segment.roman && <small>{segment.roman}</small>}
                    <span>{segment.text}</span>
                  </div>
                  {!segment.whole && (
                    <>
                      <i
                        className="ttml-spectrum-edge start"
                        aria-label={`Move the start of ${segment.text}`}
                        onPointerDown={(event) =>
                          grab(event, segment.at, "start")
                        }
                      />
                      <i
                        className="ttml-spectrum-edge end"
                        aria-label={`Move the end of ${segment.text}`}
                        onPointerDown={(event) =>
                          grab(event, segment.at, "end")
                        }
                      />
                    </>
                  )}
                </div>
              ))}
              <div
                className={`ttml-spectrum-playhead${scrubMs !== null ? " dragging" : ""}`}
                style={{ left: ms(scrubMs ?? position) }}
              >
                <span
                  className="ttml-spectrum-playhead-grip"
                  aria-hidden="true"
                  onPointerDown={scrub}
                />
              </div>
              {hover && !drag && (
                <div
                  className="ttml-spectrum-hover"
                  style={{ left: scroll + hover.x }}
                />
              )}
            </div>
            {!visible.length && (
              <p className="ttml-spectrum-empty">
                {failed === source
                  ? "No spectrogram for this song."
                  : "Drawing the spectrogram…"}
              </p>
            )}
          </div>
          {hover && !drag && (
            <div className="ttml-spectrum-tip" style={{ left: hover.x }}>
              {formatTime(Math.round(hoverMs))}
              {hoverFreqText !== null &&
                ` (${hoverFreqText} / ${noteName(hoverHz!)})`}
            </div>
          )}
        </div>
      </div>
      <div className="ttml-spectrum-tools">
        <button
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
          className={`ttml-spectrum-tool${pitchScale === "log" ? " on" : ""}`}
          aria-pressed={pitchScale === "log"}
          aria-label="Logarithmic pitch scale"
          title="Use a logarithmic frequency scale (50 Hz – 20 kHz)"
          onClick={() => setPitchScale(pitchScale === "log" ? "linear" : "log")}
        >
          <Music2 size={15} />
          <span className="ttml-label">Log pitch</span>
        </button>
        <button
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
        <BeatControls
          uri={uri}
          audioId={audioId}
          beat={beat}
          onBeat={onBeat}
          onPreview={setBeatPreview}
          read={readGrid}
          playing={playing}
          snap={snap}
          onSnap={onSnap}
          divide={divide}
          onDivide={onDivide}
          ticking={ticking}
          onTick={setTicking}
        />
        <div className="ttml-spectrum-settings">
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
                      background: paletteGradient(
                        paletteStops(each.id, customStops),
                      ),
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
}
