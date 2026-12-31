import { expect, test } from "vitest";
import { pinHeadings } from "./pinned-sections";

const row = (top: number) => ({ top, height: 20 });

test("a heading stays among the lyrics until it nears the top", () => {
  expect(pinHeadings([row(300), row(900)], 1000)).toEqual([
    undefined,
    undefined,
  ]);
});

test("a heading that would scroll off rests at the top", () => {
  expect(pinHeadings([row(-400), row(900)], 1000)[0]).toEqual({
    top: 30,
    opacity: 1,
    ended: false,
  });
});

test("the next heading pushes the pinned one off and takes its place", () => {
  const [before, next] = pinHeadings([row(-400), row(40)], 1000);
  expect(before).toEqual({ top: 15, opacity: 0.7, ended: false });
  expect(next).toEqual({ top: 40, opacity: 1, ended: false });
  const after = pinHeadings([row(-900), row(-300)], 1000);
  expect(after[0]!.opacity).toBe(0);
  expect(after[1]).toEqual({ top: 30, opacity: 1, ended: false });
});

test("an ended section's heading goes once the one being sung is in view", () => {
  const ended = (nextTop: number, current: number) =>
    pinHeadings([row(-400), row(nextTop)], 1000, current)[0]!.ended;
  expect(ended(500, 0)).toBe(false);
  expect(ended(500, 1)).toBe(true);
  // Scrolled back up, past sections still say where the view is.
  expect(ended(1500, 1)).toBe(false);
});
