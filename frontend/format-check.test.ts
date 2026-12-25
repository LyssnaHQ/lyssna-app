import { describe, expect, it } from "vitest";
import {
  applyFix,
  applyIssueFix,
  autoFix,
  clearFix,
  categoriesOf,
  categoryName,
  disputeEntry,
  disputeKey,
  fixTarget,
  isDisputeEntry,
  orphanedDisputes,
  issueCursor,
  spanEdit,
  type FormatCheck,
  type FormatIssue,
  inSongCase,
  lowercaseTitle,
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
      text: "I said f**k yeah",
      spans: [
        { start: 0, end: 1 },
        { start: 2, end: 6 },
        { start: 7, end: 11 },
        { start: 12, end: 16, background: true },
      ],
      background: [{ start: 12, end: 16 }],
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
      issue({ start: 12, end: 13, spans: [3, 3] }),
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
      end: 16,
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
  it("are written as sung, without added brackets", () => {
    const ttml = toTtml([lead, backing], {
      title: "Song",
      artist: "Artist",
      album: "",
      durationMs: 5000,
    } as never);
    expect(ttml).toMatch(/ttm:role="x-bg"[^>]*><span[^>]*>yeah<\/span>/);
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

  describe("fixes across syllables", () => {
    const split: CreatorLine = {
      units: [
        word('"the', 0),
        word("co", 100),
        word("lor", 200, true),
        word("red", 300),
      ],
      background: false,
      opposite: false,
    };
    const splitCheck: FormatCheck = {
      ...check,
      lines: [
        {
          index: 0,
          begin_ms: 0,
          text: '"the color red',
          spans: [
            { start: 0, end: 4 },
            { start: 5, end: 7 },
            { start: 7, end: 10 },
            { start: 11, end: 14 },
          ],
          background: [],
        },
      ],
    };
    const at = (fields: Partial<FormatIssue>) =>
      issue({ spans: null, ...fields });

    it("keeps a split word's syllables when its spelling changes", () => {
      const fixed = spanEdit(
        [split],
        splitCheck,
        at({ start: 5, end: 10, suggestion: "colour" }),
        "colour",
      )!;
      expect(fixed[0].units.map((unit) => unit.text)).toEqual([
        '"the',
        "co",
        "lour",
        "red",
      ]);
    });

    it("changes case letter by letter across syllables", () => {
      const fixed = spanEdit(
        [split],
        splitCheck,
        at({ start: 0, end: 14 }),
        '"THE COLOR RED',
      )!;
      expect(fixed[0].units.map((unit) => unit.text)).toEqual([
        '"THE',
        "CO",
        "LOR",
        "RED",
      ]);
    });

    it("applies automatic fixes together, leaving the rest", () => {
      const { lines: fixed, fixed: count } = autoFix([split], {
        ...splitCheck,
        issues: [
          at({
            id: "a",
            rule: "line_capital",
            start: 1,
            end: 2,
            suggestion: "T",
          }),
          at({
            id: "b",
            rule: "regional_spelling",
            start: 5,
            end: 10,
            suggestion: "colour",
          }),
          at({
            id: "c",
            rule: "spelling",
            start: 11,
            end: 14,
            suggestion: "rad",
          }),
        ],
      });
      expect(count).toBe(2);
      expect(fixed[0].units.map((unit) => unit.text)).toEqual([
        '"The',
        "co",
        "lour",
        "red",
      ]);
    });

    it("only capitalises a line's real first word", () => {
      const issue = at({
        rule: "line_capital",
        start: 1,
        end: 2,
        suggestion: "T",
      });
      const fix = (line: typeof split) =>
        autoFix([line], { ...splitCheck, issues: [issue] }).fixed;
      expect(fix(split)).toBe(1);
      // The check never saw a word that has no time yet.
      const untimed = { text: "and", joined: false };
      expect(fix({ ...split, units: [untimed, ...split.units] })).toBe(0);
      expect(fix({ ...split, units: [...split.units, untimed] })).toBe(0);
    });

    it("puts every word of a lowercase song's line in lowercase", () => {
      const sorry = {
        units: [
          word("Sor", 0),
          word("ry", 100, true),
          word("I", 200),
          word("ain't", 300),
        ],
        background: false,
        opposite: false,
      };
      const report: FormatCheck = {
        ...check,
        capitalisation: {
          style: "lowercase",
          source: "title",
          title: "meant to be",
        },
        lines: [
          {
            index: 0,
            begin_ms: 0,
            text: "Sorry I ain't",
            spans: [
              { start: 0, end: 3 },
              { start: 3, end: 5 },
              { start: 6, end: 7 },
              { start: 8, end: 13 },
            ],
            background: [],
          },
        ],
        issues: [
          at({
            rule: "line_capital",
            start: 0,
            end: 13,
            suggestion: "sorry i ain't",
          }),
        ],
      };
      const texts = (line: typeof sorry) =>
        autoFix([line], report).lines[0].units.map((unit) => unit.text);
      expect(texts(sorry)).toEqual(["sor", "ry", "i", "ain't"]);
      const untimed = { text: "enough", joined: false };
      expect(texts({ ...sorry, units: [...sorry.units, untimed] })).toEqual([
        "sor",
        "ry",
        "i",
        "ain't",
        "enough",
      ]);
    });

    it("waits for the whole line before changing its dashes", () => {
      const row = (units: CreatorLine["units"]): CreatorLine => ({
        background: false,
        opposite: false,
        units,
      });
      const start = { text: "beau-", joined: false, start: 0, end: 200 };
      const report: FormatCheck = {
        ...splitCheck,
        lines: [
          {
            index: 0,
            begin_ms: 0,
            text: "beau-",
            spans: [{ start: 0, end: 5 }],
            background: [],
          },
        ],
        issues: [at({ rule: "dashes", start: 4, end: 5, suggestion: "—" })],
      };
      const rest = { text: "tiful", joined: true };
      expect(autoFix([row([start, rest])], report).fixed).toBe(0);
      expect(autoFix([row([start])], report).lines[0].units[0].text).toBe(
        "beau—",
      );
    });

    it("fixes every clear suggestion when asked for all of them", () => {
      const spelled = at({
        rule: "spelling",
        start: 1,
        end: 2,
        suggestion: "T",
      });
      const report = (issue: FormatIssue) => ({
        ...splitCheck,
        issues: [issue],
      });
      const all = (issue: FormatIssue) =>
        autoFix([split], report(issue), undefined, clearFix).fixed;
      expect(autoFix([split], report(spelled)).fixed).toBe(0);
      expect(all(spelled)).toBe(1);
      expect(all({ ...spelled, alternatives: ["T", "D"] })).toBe(0);
      expect(all({ ...spelled, disputed: true })).toBe(0);
    });

    it("holds back fixes the caller is not ready for", () => {
      const issue = at({
        rule: "line_capital",
        start: 1,
        end: 2,
        suggestion: "T",
      });
      const { lines, fixed, held } = autoFix(
        [split],
        { ...splitCheck, issues: [issue] },
        () => true,
      );
      expect(lines).toEqual([split]);
      expect([fixed, held]).toEqual([0, 1]);
    });
  });
});

describe("syllable warnings", () => {
  const draft = [{ ...lead, units: [word("wh", 0), word("oa", 100, true)] }];
  const report = {
    ...check,
    lines: [
      {
        index: 0,
        begin_ms: 0,
        text: "whoa",
        spans: [
          { start: 0, end: 2 },
          { start: 2, end: 4 },
        ],
        background: [],
      },
    ],
  };
  const warning = issue({
    rule: "syllable_split",
    category: "syllables",
    severity: "warning",
    text: "whoa",
    start: 0,
    end: 4,
    spans: [0, 1],
    suggestion: null,
    split: { action: "merge", current: ["wh", "oa"], suggested: ["whoa"] },
  });
  it("merges contiguous pieces only", () => {
    expect(applyIssueFix(draft, report, warning, "")?.[0].units).toEqual([
      { ...word("whoa", 0), end: 200 },
    ]);
    for (const change of [
      { text: "oh" },
      { start: 101 },
      { sungBy: "B" },
      { roman: "a" },
      { joined: false },
    ]) {
      const units = [word("wh", 0), { ...word("oa", 100, true), ...change }];
      expect(
        applyIssueFix([{ ...lead, units }], report, warning, ""),
      ).toBeNull();
    }
  });
  it("moves just the break and preserves timings", () => {
    const recut = {
      ...warning,
      split: {
        ...warning.split!,
        action: "recut" as const,
        suggested: ["who", "a"],
      },
    };
    expect(applyIssueFix(draft, report, recut, "")?.[0].units).toEqual([
      word("who", 0),
      word("a", 100, true),
    ]);
  });
});

describe("format disputes", () => {
  const spelling = (id: string, line: number) =>
    issue({
      id,
      rule: "spelling",
      category: "spelling",
      disputable: true,
      line,
      text: "Speedrunning",
      word: "speedrunning",
      suggestion: null,
    });

  it("disputes every flag of a word once, by rule and word", () => {
    const first = spelling("a", 15);
    const again = { ...spelling("b", 40), word: "Speedrunning" };
    expect(disputeKey(first)).toBe(disputeKey(again));
    expect(disputeEntry(first, " a game term ").dispute).toEqual({
      rule: "spelling",
      word: "speedrunning",
      note: "a game term",
    });
  });

  it("disputes a flag without a word by its id", () => {
    const flag = issue({ id: "abc", disputable: true });
    expect(disputeKey(flag)).toBe("id:abc");
    expect(disputeEntry(flag, "").dispute).toEqual({ issue_id: "abc" });
  });

  it("finds id disputes whose line changed", () => {
    const gone = disputeEntry(issue({ id: "old" }), "");
    const kept = disputeEntry(issue({ id: "x" }), "");
    const word = disputeEntry(spelling("w", 3), "");
    const current = { ...check, issues: [issue({})] };
    expect(
      orphanedDisputes(current, { "id:old": gone, "id:x": kept, w: word }),
    ).toEqual([["id:old", gone]]);
  });

  it("accepts only well-formed saved disputes", () => {
    expect(isDisputeEntry(disputeEntry(spelling("a", 1), "n"))).toBe(true);
    expect(
      isDisputeEntry({ dispute: { rule: "spelling" }, line: 1, text: "" }),
    ).toBe(false);
    expect(
      isDisputeEntry({ dispute: { issue_id: "a" }, line: "1", text: "" }),
    ).toBe(false);
    expect(isDisputeEntry(null)).toBe(false);
  });
});

describe("a song's case", () => {
  it("reads lowercase from the title, credits and versions aside", () => {
    for (const title of [
      "meant to be",
      "misery.",
      "good 4 u",
      "stay (feat. Justin Bieber)",
      "drivers license - Radio Edit",
      "sorry ft. Someone",
    ])
      expect(lowercaseTitle(title), title).toBe(true);
    for (const title of ["Misery", "LUNCH", "iPhone", "4:44", "yes (Interlude)"])
      expect(lowercaseTitle(title), title).toBe(false);
  });

  it("changes words with no time yet and leaves the rest alone", () => {
    const untimed = (...texts: string[]) => ({
      units: texts.map((text) => ({ text, joined: false })),
      background: false,
      opposite: false,
    });
    const lines = [
      untimed("'Cause", "I", "know"),
      untimed("i", "know"),
      untimed("NASA"),
    ];
    const lower = inSongCase(lines, "lowercase", (_, index) => index === 2);
    expect(
      lower.map((line) => line.units.map((unit) => unit.text).join(" ")),
    ).toEqual(["'cause i know", "i know", "NASA"]);
    expect(lower[1]).toBe(lines[1]);
    expect(inSongCase(lower, "lowercase", (_, index) => index === 2)).toBe(
      lower,
    );
    expect(inSongCase(lines, "normal")).toBe(lines);
    expect(inSongCase(lines, "uppercase")[1].units[0].text).toBe("I");
  });
});
