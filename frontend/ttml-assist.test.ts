import { describe, expect, it } from "vitest";
import { assistReport, importedFeatures, withAssist } from "./ttml-assist";
import { parseText, toTtml, type CreatorLine } from "./ttml-creator-model";

const lines = (): CreatorLine[] =>
  parseText("[Chorus]\n命 光\n(oh)\n命").map((line, row) => ({
    ...line,
    units: line.units.map((unit, at) => ({
      ...unit,
      start: row * 1000 + at * 100,
      end: row * 1000 + at * 100 + 100,
      ...(!line.background && { roman: "a", romanAuto: true }),
    })),
  }));
const ttml = (draft: CreatorLine[]) =>
  toTtml(draft, { name: "Song", artists: ["Someone"], durationMs: 9000 });

describe("assisted edits", () => {
  it("adds up features and keeps the newest page", () => {
    const first = withAssist(undefined, ["genius_lyrics"], { id: 1 });
    const second = withAssist(first, ["auto_format", "genius_lyrics"]);
    expect(second).toEqual({
      genius: { id: 1 },
      features: ["genius_lyrics", "auto_format"],
      formatted: true,
    });
    expect(withAssist(second, [], { id: 2 }).genius).toEqual({ id: 2 });
  });

  it("names what an import brought", () => {
    expect(importedFeatures(lines())).toEqual([
      "genius_lyrics",
      "genius_sections",
      "genius_background",
    ]);
  });

  it("reports lines whose readings nobody touched, by paragraph", () => {
    const draft = lines();
    const assist = withAssist(undefined, ["auto_romanize"]);
    expect(assistReport(assist, draft, ttml(draft))?.auto_reading_lines).toEqual(
      [0, 1],
    );
    draft[2].units[0] = { ...draft[2].units[0], romanAuto: undefined };
    expect(assistReport(assist, draft, ttml(draft))?.auto_reading_lines).toEqual(
      [0],
    );
    expect(assistReport(assist, draft, "<tt/>")?.auto_reading_lines).toEqual(
      [],
    );
    expect(assistReport(undefined, draft, "")).toBeUndefined();
  });
});
