import { expect, test } from "vitest";
import {
  colourIndex,
  fillSpectrogramPixels,
  noteName,
  paletteTable,
  paletteTable32,
  pitchHzAt,
  pitchPosition,
  pitchTicks,
  renderWindow,
  rulerStep,
  gainDb,
  vocalLanes,
} from "./ttml-spectrogram";

test("gain scales a level onto the palette and stops at the top", () => {
  const quarter = 1 / 4;
  expect(colourIndex(0, 3)).toBe(0);
  expect(colourIndex(quarter, 1)).toBe(255);
  expect(colourIndex(quarter / 4, 1)).toBe(64);
  expect(colourIndex(quarter / 4, 2)).toBe(128);
  expect(colourIndex(1, 8)).toBe(255);
});

test("logarithmic volume maps decibel steps evenly and keeps silence at zero", () => {
  expect(colourIndex(0, 8, "log")).toBe(0);
  expect(colourIndex(1, 3, "log")).toBe(255);
  const encMinus24 = (96 - 24) / 96;
  const encMinus36 = (96 - 36) / 96;
  const encMinus48 = (96 - 48) / 96;
  const step1 =
    colourIndex(encMinus24, 3, "log") - colourIndex(encMinus36, 3, "log");
  const step2 =
    colourIndex(encMinus36, 3, "log") - colourIndex(encMinus48, 3, "log");
  expect(Math.abs(step1 - step2)).toBeLessThanOrEqual(1);
  // Each +2× gain step adds +12 dB in log mode.
  expect(colourIndex(encMinus48, 5, "log")).toBe(
    colourIndex(encMinus36, 3, "log"),
  );
});

test("logarithmic pitch scale maps octaves evenly and places 1 kHz at midpoint", () => {
  expect(pitchPosition(50, "log")).toBe(0);
  expect(pitchPosition(1000, "log")).toBeCloseTo(0.5, 6);
  expect(pitchPosition(20000, "log")).toBeCloseTo(1, 6);
  for (const hz of [80, 200, 440, 1000, 5000, 15000]) {
    expect(pitchHzAt(pitchPosition(hz, "log"), "log")).toBeCloseTo(hz, 4);
  }
  expect(pitchTicks("log", 210)).toEqual([
    20000, 10000, 5000, 2000, 1000, 500, 200, 100,
  ]);
  expect(pitchTicks("log", 120)).toEqual([10000, 5000, 1000, 500, 100]);
  expect(pitchTicks("linear", 210)).toEqual([20000, 15000, 10000, 5000]);
});

test("Icy Blue runs from black through blue to white", () => {
  const table = paletteTable("icy");
  const at = (index: number) => [...table.subarray(index * 4, index * 4 + 3)];
  expect(at(0)).toEqual([0, 0, 0]);
  const [r, g, b] = at(40);
  expect(b).toBeGreaterThan(r);
  expect(b).toBeGreaterThan(g);
  expect(at(255).every((part) => part > 240)).toBe(true);
});

test("hover readout names notes and the ruler keeps labels apart", () => {
  expect(noteName(440)).toBe("A4");
  expect(noteName(261.63)).toBe("C4");
  expect(rulerStep(200)).toBe(500);
  expect(rulerStep(2000)).toBe(50);
});

test("vocal headers stack overlapping leads and put backing vocals below", () => {
  const line = (start: number, end: number, background = false) => ({
    background,
    opposite: false,
    units: [{ text: "la", joined: false, start, end }],
  });
  expect(
    vocalLanes([
      line(0, 1000),
      line(500, 1500),
      line(600, 900, true),
      line(1200, 2000, true),
      line(2000, 3000),
      line(2200, 2600, true),
    ]),
  ).toEqual([
    { lane: 0, kind: "main" },
    { lane: 1, kind: "overlap" },
    { lane: 2, kind: "background" },
    { lane: 2, kind: "background" },
    { lane: 0, kind: "main" },
    { lane: 1, kind: "background" },
  ]);
});

test("a line sung in another line's gap stays on the top row", () => {
  const line = (words: [number, number][]) => ({
    background: false,
    opposite: false,
    units: words.map(([start, end]) => ({
      text: "la",
      joined: false,
      start,
      end,
    })),
  });
  const lanes = vocalLanes([
    line([
      [0, 400],
      [2000, 2400],
    ]),
    line([
      [900, 1300],
      [1300, 1600],
    ]),
    line([[2200, 2600]]),
  ]);
  expect(lanes.map((each) => each.lane)).toEqual([0, 0, 1]);
});

test("background words sung over each other each get a row", () => {
  const word = (start: number, end: number) => ({
    text: "ooh",
    joined: false,
    start,
    end,
  });
  const lines = [
    {
      background: true,
      opposite: false,
      units: [word(0, 1000), word(500, 1500), word(2000, 2500)],
    },
  ];
  expect(vocalLanes(lines)).toEqual([
    { lane: 1, kind: "background", unitLanes: [, 2] },
  ]);
});

test("fillSpectrogramPixels matches colourIndex across linear and log scales", () => {
  const table = paletteTable("icy");
  const palette32 = paletteTable32(table);
  const levels = Float32Array.from([
    -0.05, 0, 0.0001, 0.02, 0.1, 0.25, 0.42, 0.65, 0.88, 1, 1.5,
  ]);
  for (const volumeScale of ["linear", "log"] as const) {
    for (const gain of [0.5, 1, 3, 5.5, 8]) {
      const actual = new Uint8ClampedArray(levels.length * 4);
      fillSpectrogramPixels(
        levels,
        new Uint32Array(actual.buffer),
        palette32,
        gain,
        volumeScale,
      );
      const expected = new Uint8ClampedArray(levels.length * 4);
      for (let index = 0; index < levels.length; index++) {
        const at = colourIndex(levels[index], gain, volumeScale) * 4;
        expected.set(table.subarray(at, at + 4), index * 4);
      }
      expect(actual).toEqual(expected);
    }
  }
});

test("renderWindow holds a 3x viewport window steady during continuous scroll", () => {
  const width = 1000;
  const span = 20000;
  let win = renderWindow(0, width, span, null);
  expect(win).toBe(0);

  let shifts = 0;
  for (let scroll = 0; scroll <= 19000; scroll += 10) {
    const next = renderWindow(scroll, width, span, win);
    if (next !== win) {
      shifts++;
      win = next;
    }
    expect(scroll).toBeGreaterThanOrEqual(win);
    expect(scroll + width).toBeLessThanOrEqual(win + width * 3);
  }
  // Traveling 19 viewports should only shift the 3x window ~23 times (every ~0.75x width),
  // instead of on every single scroll tick (~1900 times).
  expect(shifts).toBeGreaterThan(10);
  expect(shifts).toBeLessThan(30);

  // Short songs that fit inside 3 viewports never shift.
  expect(renderWindow(500, 1000, 2500, 0)).toBe(0);
  // Zooming out clamps an out-of-range previous window back into bounds.
  expect(renderWindow(200, 1000, 5000, 15000)).toBe(0);
});

test("spaces the voice view from 80 Hz to 8 kHz", () => {
  expect(pitchPosition(80, "voice")).toBeCloseTo(0, 6);
  expect(pitchPosition(8000, "voice")).toBeCloseTo(1, 6);
  for (const hz of [100, 440, 3000])
    expect(pitchHzAt(pitchPosition(hz, "voice"), "voice")).toBeCloseTo(hz, 4);
});

test("two singers overlapping in one line get a row each", () => {
  const unit = (text: string, start: number, end: number, sungBy: string) => ({
    text,
    joined: false,
    start,
    end,
    sungBy,
  });
  const line = {
    background: false,
    opposite: false,
    units: [
      unit("ze", 34392, 34632, "B"),
      unit("ro,", 34632, 34864, "B"),
      unit("it's", 34438, 34698, "A"),
      unit("that", 34698, 34935, "A"),
      unit("1-", 34935, 35152, "A"),
    ],
  };
  const [lanes] = vocalLanes([line]);
  expect(line.units.map((_, at) => lanes.unitLanes?.[at] ?? lanes.lane)).toEqual(
    [0, 0, 1, 1, 0],
  );
  const alone = line.units.map((each) => ({ ...each, sungBy: "A" }));
  expect(vocalLanes([{ ...line, units: alone }])[0].unitLanes).toBeUndefined();
});

test("gain keeps darkening below its default", () => {
  expect(gainDb(0.5)).toBe(-15);
  expect(gainDb(3)).toBe(0);
  expect(gainDb(1 / 32)).toBeCloseTo(-39);
  expect(colourIndex(0.6, 1 / 32, "log")).toBeLessThan(
    colourIndex(0.6, 0.5, "log"),
  );
});
