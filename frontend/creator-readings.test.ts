import { expect, test } from "vitest";
import {
  canShowReadings,
  parseRomanView,
  readingsOf,
} from "./creator-readings";
import { parseText } from "./ttml-creator-model";

test("the old romanization switch opens as Replace", () => {
  expect(parseRomanView("1")).toBe("replace");
  expect(parseRomanView("inline")).toBe("inline");
  expect(parseRomanView(null)).toBe("off");
});

test("a word's own reading beats the worked-out one", () => {
  const lines = parseText("君 の hey");
  lines[0].units[0].roman = "ki|mi";
  const words = ["kun", " no", " hey"].map((text) => ({ text }));
  expect(readingsOf(lines, [{ words }])).toEqual([["kimi", "no", ""]]);
  expect(readingsOf(lines, [{ words: words.slice(1) }])).toEqual([
    ["kimi", "", ""],
  ]);
});

test("readings are offered only when there is something to read", () => {
  expect(canShowReadings(parseText("plain café words, 123!"))).toBe(false);
  expect(canShowReadings(parseText("plain 言葉"))).toBe(true);
});
