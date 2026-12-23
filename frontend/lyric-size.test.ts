import { expect, it } from "vitest";
import { displayScale } from "./lyric-size";

it("scales lyrics with the display's short side", () => {
  expect(displayScale(2560, 1440)).toBe(1);
  expect(displayScale(3840, 2160)).toBe(1);
  expect(displayScale(1440, 900)).toBe(0.75);
  expect(displayScale(1080, 1920)).toBeCloseTo(0.8333, 3);
  expect(displayScale(800, 600)).toBe(0.75);
  expect(displayScale(0, 0)).toBe(1);
});
