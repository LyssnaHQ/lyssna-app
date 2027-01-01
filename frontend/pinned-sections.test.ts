import { expect, test } from "vitest";
import { pinHeadings } from "./pinned-sections";

const row = (top: number) => ({ top, height: 20 });

test("a heading stays among the lyrics until it nears the top", () => {
  expect(pinHeadings([row(300), row(900)], 1000)).toEqual([
    undefined,
    undefined,
  ]);
});

test("only the active heading can pin, including during a push", () => {
  const rows = [row(-400), row(40)];
  expect(pinHeadings(rows, 1000)).toEqual([undefined, undefined]);
  expect(pinHeadings(rows, 1000, 0)).toEqual([
    { top: 15, opacity: 0.7 },
    undefined,
  ]);
  expect(pinHeadings([row(-900), row(-300)], 1000, 1)).toEqual([
    undefined,
    { top: 30, opacity: 1 },
  ]);
});
