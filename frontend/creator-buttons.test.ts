import { expect, it } from "vitest";
import { CREATOR_BUTTONS, readUnpinned } from "./creator-buttons";

it("keeps only buttons it knows", () => {
  expect([...readUnpinned('["undo","gone",3]')]).toEqual(["undo"]);
  expect(readUnpinned("{bad").size).toBe(0);
  expect(readUnpinned(null).size).toBe(0);
});

it("names each button once", () => {
  const ids = CREATOR_BUTTONS.flatMap(([, , group]) =>
    group.map(([id]) => id as string),
  );
  expect(new Set(ids).size).toBe(ids.length);
});
