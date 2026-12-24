import { expect, test } from "vitest";
import { imagePlan, MAX_IMAGE_WIDTH } from "./spectrogram-image";

test("an image covers the song and stays within a canvas", () => {
  expect(imagePlan(12_500, 5000)).toEqual({
    tiles: 3,
    columns: 512,
    width: 1280,
  });
  const long = imagePlan(3_600_000, 5000);
  expect(long.columns).toBe(22);
  expect(long.width).toBeLessThanOrEqual(MAX_IMAGE_WIDTH);
});
