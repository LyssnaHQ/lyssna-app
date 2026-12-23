import { describe, expect, it } from "vitest";
import { analyseOnsets, findTempos } from "./beat-analysis";
import { addTap, fitTaps, snapTime, type BeatTap } from "./beat-tempo";
import { readTimingAssistance } from "./timing-assistance";
import { assistSpectrumTiming } from "./spectrum-timing";

describe("beat grid", () => {
  const beat = { bpm: 120, offsetMs: 100 };

  it("snaps to the nearest grid line inside the song", () => {
    expect(snapTime(beat, 1, 830, 0, 10_000)).toBe(600);
    expect(snapTime(beat, 2, 830, 0, 10_000)).toBe(850);
    expect(snapTime(beat, 1, 20_000, 0, 10_000)).toBe(9600);
    expect(snapTime(beat, 1, -400, 0, 10_000)).toBe(100);
  });

  it("follows the lyrics offset", () => {
    expect(snapTime(beat, 1, 830, 50, 10_000)).toBe(650);
  });
});

describe("tap tempo", () => {
  const tap = (at: number): BeatTap => ({ at, wall: at, playing: true });

  it("fits steady taps", () => {
    let taps: BeatTap[] = [];
    for (const at of [1000, 1500, 2000, 2500, 3000])
      taps = addTap(taps, tap(at));
    const fit = fitTaps(taps)!;
    expect(fit.bpm).toBeCloseTo(120, 0);
    expect(fit.anchorMs).toBe(2000);
  });

  it("starts over when the song seeks between taps", () => {
    const at = (at: number, wall: number, rate = 1): BeatTap => ({
      at,
      wall,
      playing: true,
      rate,
    });
    const two = addTap(addTap([], at(1000, 0)), at(1500, 500));
    expect(two).toHaveLength(2);
    expect(addTap(two, at(2500, 1000))).toHaveLength(1);
    const slow = addTap(addTap([], at(1000, 0, 0.5)), at(1250, 500, 0.5));
    expect(slow).toHaveLength(2);
  });

  it("starts over after a long pause", () => {
    let taps: BeatTap[] = [];
    for (const at of [1000, 1500, 2000, 9000]) taps = addTap(taps, tap(at));
    expect(taps).toHaveLength(1);
    expect(fitTaps(taps)).toBeNull();
  });
});

describe("tempo search", () => {
  it("finds the tempo of steady onsets", () => {
    const onsets = Array.from({ length: 40 }, (_, index) => ({
      at: 250 + index * 500,
      strength: 1,
    }));
    const [best] = findTempos(onsets);
    expect(best.bpm).toBeCloseTo(120, 0);
    expect(Math.abs((((best.offsetMs - 250) % 500) + 500) % 500)).toBeLessThan(
      10,
    );
  });

  it("reads onsets as time and strength pairs", () => {
    const flat = Array.from({ length: 40 }, (_, index) => [
      250 + index * 500,
      1,
    ]).flat();
    const analysis = analyseOnsets(flat, 20_000);
    expect(analysis.audioMs).toBe(20_000);
    expect(analysis.candidates[0].bpm).toBeCloseTo(120, 0);
  });

  it("needs a few seconds of onsets", () => {
    expect(findTempos([{ at: 0, strength: 1 }])).toEqual([]);
  });
});

describe("timing assistance", () => {
  it("reads saved settings and falls back", () => {
    expect(readTimingAssistance(null).mode).toBe("off");
    expect(
      readTimingAssistance('{"mode":"beat","softness":150,"accuracy":-3}'),
    ).toEqual({ mode: "beat", softness: 100, accuracy: 0 });
    expect(readTimingAssistance("not json").mode).toBe("off");
  });
});

describe("spectrogram assistant", () => {
  const columns = 625;
  const rows = 256;
  const tile = () => {
    const data = new Float32Array(columns * rows);
    // Voice comes in at 1 s and stops at 2 s.
    for (let row = 0; row < rows; row++)
      for (let column = 125; column < 250; column++)
        data[row * columns + column] = 40_000 / 65535;
    return { index: 0, data, columns, rows };
  };
  const exact = { mode: "spectrum" as const, softness: 0, accuracy: 60 };

  it("moves a start to where the voice comes in", () => {
    const moved = assistSpectrumTiming([tile()], 5000, 1060, false, exact)!;
    expect(Math.abs(moved - 1000)).toBeLessThanOrEqual(8);
  });

  it("moves an end to where the voice stops", () => {
    const moved = assistSpectrumTiming([tile()], 5000, 1950, true, exact)!;
    expect(Math.abs(moved - 2000)).toBeLessThanOrEqual(8);
  });

  it("softness moves only part of the way", () => {
    const moved = assistSpectrumTiming([tile()], 5000, 1060, false, {
      ...exact,
      softness: 50,
    })!;
    expect(moved).toBeGreaterThan(1010);
    expect(moved).toBeLessThan(1050);
  });

  it("leaves a time with no change near it", () => {
    expect(
      assistSpectrumTiming([tile()], 5000, 3500, false, exact),
    ).toBeUndefined();
  });

  it("samples log-mapped vocal rows when pitchScale is log", () => {
    const logTile = () => {
      const data = new Float32Array(columns * rows);
      // 200 Hz–5 kHz sits around rows 59..196 in log pitch (above linear's 192..253).
      for (let row = 60; row <= 190; row++)
        for (let column = 125; column < 250; column++)
          data[row * columns + column] = 40_000 / 65535;
      return { index: 0, data, columns, rows };
    };
    const start = assistSpectrumTiming(
      [logTile()],
      5000,
      1060,
      false,
      exact,
      "log",
    )!;
    expect(Math.abs(start - 1000)).toBeLessThanOrEqual(8);
    const end = assistSpectrumTiming(
      [logTile()],
      5000,
      1950,
      true,
      exact,
      "log",
    )!;
    expect(Math.abs(end - 2000)).toBeLessThanOrEqual(8);
  });
});
