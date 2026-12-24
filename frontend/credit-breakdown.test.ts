import { expect, it } from "vitest";
import { reducedGroups, summaryParts } from "./credit-breakdown";

it("reads the counts as a title with what was done underneath", () => {
  expect(
    summaryParts({
      backgrounds_imported: 3,
      syllables_auto_timed: 0,
      syllables_manual: 576,
      words_imported: 338,
      words_manual: 215,
      something_new: 2,
    }),
  ).toEqual([
    ["Syllables", "576 by hand"],
    ["Words", "215 by hand, 338 imported"],
    ["Background vocals", "3 imported"],
    ["Something new", "2"],
  ]);
});

it("says a shared reason once", () => {
  const row = (label: string, withheld = 1) => ({
    label,
    reason: "Counts a quarter.",
    withheld,
    credited: 1,
    full: 4,
    verified: true,
  });
  const groups = reducedGroups([
    row("Imported from Genius: words"),
    row("Imported from Genius: section headers"),
    row("Typed or timed by hand: words", 0),
    row("Unlabelled"),
  ]);
  expect(groups.map((group) => group.title)).toEqual([
    "Imported from Genius",
    "Counts for less",
  ]);
  expect(groups[0].rows.map((item) => item.title)).toEqual([
    "Words",
    "Section headers",
  ]);
});
