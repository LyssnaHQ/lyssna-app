import { expect, test } from "vitest";
import { versionChanges, type VersionLine } from "./version-changes";

const lines = (...all: string[]): VersionLine[] =>
  all.map((each) => {
    const [text, timing = "1"] = each.split("@");
    return { text, timing, begin: timing };
  });
const steps = (earlier: VersionLine[], current: VersionLine[]) =>
  versionChanges(earlier, current).map(({ kind, restore }) => [kind, restore]);

test("the same lyrics have nothing to restore", () => {
  expect(steps(lines("a", "b"), lines("a", "b"))).toEqual([]);
});

test("changed and retimed lines are replaced where they stand now", () => {
  expect(steps(lines("a", "b", "c@2"), lines("a", "x", "c@3"))).toEqual([
    ["changed", { op: "replace", line: 1, from: 1 }],
    ["retimed", { op: "replace", line: 2, from: 2 }],
  ]);
});

test("a line taken out goes back after the line before it", () => {
  expect(steps(lines("a", "b", "c"), lines("a", "c"))).toEqual([
    ["missing", { op: "insert", after: 0, from: 1 }],
  ]);
  expect(steps(lines("a", "b"), lines("b"))).toEqual([
    ["missing", { op: "insert", after: -1, from: 0 }],
  ]);
  expect(steps(lines("a", "b"), lines("a"))).toEqual([
    ["missing", { op: "insert", after: 0, from: 1 }],
  ]);
});

test("a line put in can be taken out", () => {
  expect(steps(lines("a"), lines("a", "b"))).toEqual([
    ["added", { op: "remove", line: 1 }],
  ]);
});

test("a repeated line keeps its place", () => {
  expect(steps(lines("la", "la", "end"), lines("la", "end"))).toHaveLength(1);
});
