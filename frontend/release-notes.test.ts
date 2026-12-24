import { describe, expect, it } from "vitest";
import {
  compareVersions,
  parseNotes,
  RELEASES,
  releasesBetween,
} from "./release-notes";

describe("release notes", () => {
  it("groups changes under their headings and drops the title", () => {
    expect(
      parseNotes(
        "Lyssna 0.9.0\n\nHighlights\n- One: a `b`.\n- Two.\n\nFixes\n- Three.",
      ),
    ).toEqual([
      { heading: "Highlights", items: ["One: a `b`.", "Two."] },
      { heading: "Fixes", items: ["Three."] },
    ]);
    expect(parseNotes("- First.\nSecond.\n\n• Third.")).toEqual([
      { items: ["First.", "Second.", "Third."] },
    ]);
  });
  it("orders versions by number", () => {
    expect(compareVersions("0.11.0", "0.3.1")).toBeGreaterThan(0);
    const versions = RELEASES.map(({ version }) => version);
    expect(versions).toEqual([...versions].sort(compareVersions).reverse());
    expect(versions).toContain("0.11.0");
  });
  it("covers every skipped release once", () => {
    expect(
      releasesBetween("0.3.0", "0.11.0", "Signed.").map(
        ({ version }) => version,
      ),
    ).toEqual([
      "0.11.0",
      ...RELEASES.map(({ version }) => version).filter(
        (version) =>
          version !== "0.11.0" &&
          compareVersions(version, "0.3.0") > 0 &&
          compareVersions(version, "0.11.0") < 0,
      ),
    ]);
    expect(releasesBetween("0.11.0", "0.11.0")).toEqual([]);
  });
});
