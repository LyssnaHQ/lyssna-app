import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// The build target rewrites :dir() into a :lang() list that never matches
// lyrics, so right-to-left rules must key off the dir attribute.
it("styles never rely on :dir()", () => {
  const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  expect(css).not.toMatch(/:dir\(/);
});
