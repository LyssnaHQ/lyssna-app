import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CREATOR_PREFERENCES } from "./settings-reset";

// Work and one-time marks that Reset all settings leaves alone.
const KEPT = [
  "draft.",
  "author",
  "beats",
  "format-disputes",
  "song-versions",
  "splits",
  "tour-done",
].map((name) => `lyssna.ttml-${name}`);

it("sorts every stored Creator key into reset or kept", () => {
  const stored = new Set<string>();
  for (const name of readdirSync("frontend")) {
    if (!/\.tsx?$/.test(name) || /\.test\./.test(name)) continue;
    const source = readFileSync(`frontend/${name}`, "utf8");
    for (const [key] of source.matchAll(/lyssna\.ttml-[a-z-]+\.?/g))
      if (key !== "lyssna.ttml-") stored.add(key);
  }
  expect([...stored].sort()).toEqual([...CREATOR_PREFERENCES, ...KEPT].sort());
});
