import { expect, it } from "vitest";
import { addTap, BEAT_MS, clickSamples, tapOffset } from "./tap-calibration";

const tapped = (late: (beat: number) => number, beats = 15) => {
  const taps = new Map<number, number>();
  for (let beat = 0; beat < beats; beat++)
    addTap(taps, beat * BEAT_MS + late(beat));
  return taps;
};

it("cancels how late steady taps land", () => {
  expect(tapOffset(tapped(() => 180))).toEqual({ offset: -180 });
  expect(tapOffset(tapped((beat) => 170 + (beat % 3) * 10))).toEqual({
    offset: -180,
  });
  expect(tapOffset(tapped(() => -40))).toEqual({ offset: 40 });
  expect(tapOffset(tapped(() => 0))).toEqual({ offset: 0 });
});

it("leaves out the warm-up, strays and doubles", () => {
  const taps = tapped((beat) => (beat < 2 ? 390 : beat === 6 ? 380 : 100));
  addTap(taps, 4 * BEAT_MS + 300);
  expect(taps.size).toBe(13);
  expect(tapOffset(taps)).toEqual({ offset: -100 });
});

it("asks again after too few or uneven taps", () => {
  expect(tapOffset(tapped(() => 100, 7))).toEqual({ problem: "few" });
  expect(tapOffset(tapped((beat) => (beat % 4) * 120 - 60))).toEqual({
    problem: "uneven",
  });
});

it("clicks on every beat", () => {
  const samples = clickSamples(1000);
  expect(samples).toHaveLength(17 * BEAT_MS);
  const loud = (at: number) =>
    Math.max(...samples.subarray(at, at + 40).map(Math.abs));
  expect(loud(BEAT_MS)).toBeGreaterThan(0.03);
  expect(loud(BEAT_MS / 2)).toBe(0);
});
