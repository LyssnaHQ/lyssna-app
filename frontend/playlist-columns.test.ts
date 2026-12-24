import { describe, expect, it } from "vitest";
import { moveColumn, readColumns } from "./playlist-columns";

describe("playlist columns", () => {
  it("keeps a saved order and repairs a damaged one", () => {
    expect(readColumns(["plays", "album", "added"])).toEqual([
      "plays",
      "album",
      "added",
    ]);
    expect(readColumns(["added", "added", "size"])).toEqual([
      "added",
      "album",
      "plays",
    ]);
    expect(readColumns("album")).toEqual(["album", "added", "plays"]);
  });
  it("moves a column before or after another", () => {
    const order = ["album", "added", "plays"] as const;
    expect(moveColumn(order, "album", "added", true)).toEqual([
      "added",
      "album",
      "plays",
    ]);
    expect(moveColumn(order, "plays", "album", false)).toEqual([
      "plays",
      "album",
      "added",
    ]);
    expect(moveColumn(order, "album", "album", true)).toEqual(order);
  });
});
