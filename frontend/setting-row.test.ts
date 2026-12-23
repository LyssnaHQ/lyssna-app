import { expect, it } from "vitest";
import { typedAmount } from "./setting-row";

it("reads typed slider values within range", () => {
  expect(typedAmount("37", 0, 100)).toBe(37);
  expect(typedAmount(" 250 ", 0, 100)).toBe(100);
  expect(typedAmount("\u221212", -100, 100)).toBe(-12);
  expect(typedAmount("1,256", 0, 8, 2)).toBe(1.26);
  expect(typedAmount("12.6", 0, 100)).toBe(13);
  for (const text of ["", "abc", "1e3", "12px", "-"])
    expect(typedAmount(text, 0, 100)).toBeUndefined();
});
