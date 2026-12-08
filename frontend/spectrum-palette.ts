import * as engine from "./lyric-engine";

export type ColorStop = { position: number; color: string };
export type Palette =
  | "icy"
  | "green"
  | "gray"
  | "inferno"
  | "viridis"
  | "magma"
  | "heat"
  | "custom";
export const PALETTE_KEY = "lyssna.ttml-spectrum-palette";
export const COLOR_STOPS_KEY = "lyssna.ttml-spectrum-color-stops";
export const PALETTES: { id: Palette; name: string }[] = [
  { id: "icy", name: "Icy Blue" },
  { id: "green", name: "Green" },
  { id: "gray", name: "Grayscale" },
  { id: "inferno", name: "Inferno" },
  { id: "viridis", name: "Viridis" },
  { id: "magma", name: "Magma" },
  { id: "heat", name: "Heat" },
  { id: "custom", name: "Custom" },
];

function ramp(colors: string[]): ColorStop[] {
  return colors.map((color, index) => ({
    color,
    position: index / (colors.length - 1),
  }));
}

export const DEFAULT_STOPS: ColorStop[] = [
  { position: 0, color: "#000000" },
  { position: 0.1, color: "#260066" },
  { position: 0.5, color: "#ff0000" },
  { position: 0.975, color: "#ffff00" },
  { position: 1, color: "#ffffff" },
];
export const MAX_STOPS = 24;
export function validPalette(value: unknown): value is Palette {
  return PALETTES.some((palette) => palette.id === value);
}
export function validColorStops(value: unknown): value is ColorStop[] {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    value.length <= MAX_STOPS &&
    value.every(
      (stop) =>
        stop &&
        Number.isFinite(stop.position) &&
        stop.position >= 0 &&
        stop.position <= 1 &&
        typeof stop.color === "string" &&
        /^#[0-9a-f]{6}$/i.test(stop.color),
    )
  );
}

const styles = {
  inferno: ramp([
    "#000004",
    "#320a5e",
    "#781c6d",
    "#bb3654",
    "#ed6825",
    "#fbb41a",
    "#fcffa4",
  ]),
  viridis: ramp([
    "#440154",
    "#443983",
    "#31688e",
    "#21918c",
    "#35b779",
    "#90d743",
    "#fde725",
  ]),
  magma: ramp([
    "#000004",
    "#2d1161",
    "#721f81",
    "#b73779",
    "#f1605d",
    "#feb078",
    "#fcfdbf",
  ]),
  heat: DEFAULT_STOPS,
};

export function paletteTable(palette: Palette, custom = DEFAULT_STOPS) {
  const positions =
    palette === "custom"
      ? Float64Array.from(custom, (stop) => stop.position)
      : new Float64Array(0);
  const colors = palette === "custom" ? custom.map((stop) => stop.color) : [];
  return new Uint8ClampedArray(engine.paletteTable(palette, positions, colors));
}

export function paletteStops(
  palette: Palette,
  custom: ColorStop[],
): ColorStop[] {
  if (palette === "custom") return custom;
  if (palette in styles) return styles[palette as keyof typeof styles];
  const table = paletteTable(palette);
  return [0, 64, 128, 191, 255].map((index) => ({
    position: index / 255,
    color:
      "#" +
      Array.from(table.subarray(index * 4, index * 4 + 3), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join(""),
  }));
}

export function paletteGradient(stops: ColorStop[]) {
  const ordered = [...stops].sort(
    (left, right) => left.position - right.position,
  );
  return (
    "linear-gradient(90deg in srgb, " +
    ordered
      .map((stop) => stop.color + " " + stop.position * 100 + "%")
      .join(", ") +
    ")"
  );
}

export function storedPaletteTable() {
  try {
    const palette: unknown = JSON.parse(
      localStorage.getItem(PALETTE_KEY) ?? "null",
    );
    const stops: unknown = JSON.parse(
      localStorage.getItem(COLOR_STOPS_KEY) ?? "null",
    );
    return paletteTable(
      validPalette(palette) ? palette : "icy",
      validColorStops(stops) ? stops : DEFAULT_STOPS,
    );
  } catch {
    return paletteTable("icy");
  }
}
