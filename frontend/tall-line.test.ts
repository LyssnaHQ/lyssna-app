import { expect, test } from "vitest";
import { followSung } from "./tall-line";

const rows = [0, 1, 2, 3, 4, 5].map((row) => ({
  start: 10_000 + row * 2000,
  top: row * 30,
  bottom: (row + 1) * 30,
}));

test("a tall line scrolls each row into view before it is sung", () => {
  const at = (time: number) => followSung(rows, time, 180, 100).offset;
  expect(at(9000)).toBe(0);
  expect(at(14_000)).toBe(0);
  expect(at(15_099)).toBe(0);
  expect(at(15_100)).toBe(20);
  expect(at(17_100)).toBe(50);
  expect(at(19_100)).toBe(80);
  expect(at(60_000)).toBe(80);
});

test("it asks to be checked again at the next row", () => {
  expect(followSung(rows, 14_000, 180, 100).next).toBe(15_100);
  expect(followSung(rows, 15_100, 180, 100).next).toBe(16_000);
  expect(followSung(rows, 60_000, 180, 100).next).toBe(Infinity);
});

test("a tall translation never pushes the row being sung off the top", () => {
  const view = followSung(rows, 19_100, 360, 100);
  expect(view.offset).toBe(rows[4].top);
  expect(followSung(rows, 20_000, 360, 100).offset).toBe(rows[5].top);
});

test("a line that fits stays still", () => {
  expect(followSung(rows, 60_000, 180, 180).offset).toBe(0);
});
