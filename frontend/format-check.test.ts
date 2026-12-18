import { describe, expect, it } from "vitest";
import {
  applyFix,
  categoriesOf,
  categoryName,
  fixTarget,
  issueCursor,
  type FormatCheck,
  type FormatIssue,
} from "./format-check";
import {
  textOf,
  toTtml,
  type CreatorLine,
  type CreatorUnit,
} from "./ttml-creator-model";

const word = (text: string, start: number, joined = false): CreatorUnit => ({
  text,
  joined,
  start,
  end: start + 100,
});

const lead: CreatorLine = {
  units: [word("I", 0), word("said", 100), word("f**k", 200)],
  background: false,
  opposite: false,
};
const backing: CreatorLine = {
  units: [word("yeah", 250)],
  background: true,
  opposite: false,
};
const lineTimed: CreatorLine = {
  units: [
    { text: "teh", joined: false },
    { text: "end", joined: false },
  ],
  lineTiming: { start: 1000, end: 2000 },
  background: false,
  opposite: false,
};
const lines = [lead, backing, lineTimed];

const check: FormatCheck = {
  passed: false,
  enforced: false,
  lines: [
    {
      index: 0,
      begin_ms: 0,
      text: "I said f**k (yeah)",
      spans: [
        { start: 0, end: 1 },
        { start: 2, end: 6 },
        { start: 7, end: 11 },
        { start: 12, end: 18, background: true },
      ],
      background: [{ start: 12, end: 18 }],
    },
    { index: 1, begin_ms: 1000, text: "teh end", spans: [], background: [] },
  ],
  issues: [],
  skipped: [],
  needs_version: false,
  content_version: {
    used: "explicit",
    detected: "explicit",
    source: "spotify",
    override: false,
  },
};

const issue = (fields: Partial<FormatIssue>): FormatIssue => ({
  id: "x",
  rule: "censored",
  category: "censoring",
  severity: "error",
  disputable: false,
  line: 0,
  start: 7,
  end: 11,
  spans: [2, 2],
  background: false,
  text: "f**k",
  message: "",
  suggestion: "fuck",
  disputed: false,
  ...fields,
});

describe("format check fixes", () => {
  it("replaces the flagged characters in the word span", () => {
    const target = fixTarget(lines, check, issue({}));
    expect(target).toEqual({ line: 0, unit: 2, from: 0, to: 4 });
    const fixed = applyFix(lines, target!, "fuck")!;
    expect(fixed[0].units[2]).toMatchObject({ text: "fuck", start: 200 });
    expect(fixed[1]).toBe(backing);
  });

  it("finds background words after the lead's", () => {
    const target = fixTarget(
      lines,
      check,
      issue({ start: 13, end: 14, spans: [3, 3] }),
    );
    expect(target).toEqual({ line: 1, unit: 0, from: 0, to: 1 });
    expect(applyFix(lines, target!, "Y")![1].units[0].text).toBe("Yeah");
  });

  it("maps line-timed text to its words", () => {
    const target = fixTarget(
      lines,
      check,
      issue({ line: 1, start: 0, end: 3, spans: null }),
    );
    expect(target).toEqual({ line: 2, unit: 0, from: 0, to: 3 });
  });

  it("leaves problems across words to the person", () => {
    const across = issue({ start: 1, end: 2, spans: [0, 1] });
    expect(fixTarget(lines, check, across)).toBeNull();
    expect(issueCursor(lines, check, across)).toEqual({ line: 0, unit: 0 });
  });

  it("points a backing vocal problem at the backing vocal's own row", () => {
    const capital = issue({
      start: 12,
      end: 18,
      spans: [3, 3],
      background: true,
    });
    expect(issueCursor(lines, check, capital)).toEqual({ line: 1, unit: 0 });
    expect(
      issueCursor(lines, check, issue({ line: 1, spans: null }))?.line,
    ).toBe(2);
  });

  it("refuses when the draft changed since the check", () => {
    const edited = [
      { ...lead, units: [lead.units[0], lead.units[1], word("frick", 200)] },
      backing,
      lineTimed,
    ];
    expect(fixTarget(edited, check, issue({}))).toBeNull();
  });

  it("joins the words around a dash that takes their spaces", () => {
    const dashed: CreatorLine = {
      units: [word("Go", 0), word("-", 100), word("now", 200)],
      background: false,
      opposite: false,
    };
    const dashCheck: FormatCheck = {
      ...check,
      lines: [
        {
          index: 0,
          begin_ms: 0,
          text: "Go - now",
          spans: [
            { start: 0, end: 2 },
            { start: 3, end: 4 },
            { start: 5, end: 8 },
          ],
          background: [],
        },
      ],
    };
    const dash = issue({ start: 2, end: 5, spans: [1, 1], suggestion: "—" });
    const target = fixTarget([dashed], dashCheck, dash)!;
    expect(target).toMatchObject({
      unit: 1,
      joinBefore: true,
      joinAfter: true,
    });
    const [fixed] = applyFix([dashed], target, "—")!;
    expect(textOf(fixed)).toBe("Go—now");
    expect(textOf(applyFix([dashed], target, " — ")![0])).toBe("Go — now");
  });

  it("won't empty a word", () => {
    expect(applyFix(lines, { line: 0, unit: 0, from: 0, to: 1 }, "")).toBe(
      null,
    );
  });
});

describe("background vocals in TTML", () => {
  it("are written in round brackets inside the lead line", () => {
    const ttml = toTtml([lead, backing], {
      title: "Song",
      artist: "Artist",
      album: "",
      durationMs: 5000,
    } as never);
    expect(ttml).toMatch(/ttm:role="x-bg"[^>]*><span[^>]*>\(yeah\)<\/span>/);
  });
});

describe("problem kinds", () => {
  it("lists timing and keeps kinds the app doesn't know yet", () => {
    const kinds = categoriesOf([
      issue({ category: "timing" }),
      issue({ category: "regional_spelling" as never }),
    ]);
    expect(kinds).toContain("timing");
    expect(kinds.at(-1)).toBe("regional_spelling");
    expect(categoryName("timing")).toBe("Timing");
    expect(categoryName("regional_spelling")).toBe("Regional spelling");
  });
});
