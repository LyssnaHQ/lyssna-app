import { describe, expect, it } from "vitest";
import type { Line } from "./types";
import { resolveSongVoices, wordVoiceRgb } from "./voice-colors";

const line = (extra: Partial<Line> = {}): Line => ({
  start_ms: 0,
  end_ms: 1000,
  text: "word",
  translation: "",
  romanization: "",
  words: [],
  background: false,
  opposite: false,
  ...extra,
});

describe("resolveSongVoices", () => {
  it("assigns consistent colours across sections and groups", () => {
    const resolved = resolveSongVoices([
      line({ section: "Verse 1", section_singer: "Kai West" }),
      line({}),
      line({
        section: "Chorus",
        section_singer: "Kai West, Kai West & Dante, Dante",
      }),
      line({ sung_by: "second" }),
      line({ sung_by: "third" }),
      line({ section: "Verse 2", section_singer: "Dante" }),
      line({ section: "Bridge" }),
    ]);

    expect(resolved[0].headingVoices).toEqual([
      { name: "Kai West", rgb: "255 138 92", before: "" },
    ]);
    expect(resolved[0].lineRgb).toBe("255 138 92");
    expect(resolved[1].lineRgb).toBe("255 138 92");

    expect(resolved[2].headingVoices).toEqual([
      { name: "Kai West", rgb: "255 138 92", before: "" },
      { name: "Kai West & Dante", rgb: "199 155 255", before: ", " },
      { name: "Dante", rgb: "106 184 255", before: ", " },
    ]);
    expect(resolved[2].lineRgb).toBe("255 138 92");
    expect(resolved[3].lineRgb).toBe("199 155 255");
    expect(resolved[4].lineRgb).toBe("106 184 255");

    expect(resolved[5].headingVoices).toEqual([
      { name: "Dante", rgb: "106 184 255", before: "" },
    ]);
    expect(resolved[5].lineRgb).toBe("106 184 255");

    expect(resolved[6].headingVoices).toBeUndefined();
    expect(resolved[6].lineRgb).toBeUndefined();
  });

  it("matches group voices regardless of artist order or casing", () => {
    const resolved = resolveSongVoices([
      line({
        section: "Chorus",
        section_singer: "Kai West, Kai West & Dante, Dante",
      }),
      line({
        section: "Outro",
        section_singer: "dante & kai west, DANTE",
      }),
    ]);

    expect(resolved[1].headingVoices?.[0].rgb).toBe(
      resolved[0].headingVoices?.[1].rgb,
    );
    expect(resolved[1].headingVoices?.[1].rgb).toBe(
      resolved[0].headingVoices?.[2].rgb,
    );
  });

  it("preserves ampersand and word separators in two-artist headings", () => {
    const resolved = resolveSongVoices([
      line({ section: "Chorus", section_singer: "Kai West & Dante" }),
      line({ sung_by: "second" }),
      line({ section: "Outro", section_singer: "Kai West and Dante" }),
    ]);

    expect(resolved[0].headingVoices).toEqual([
      { name: "Kai West", rgb: "255 138 92", before: "" },
      { name: "Dante", rgb: "106 184 255", before: " & " },
    ]);
    expect(resolved[1].lineRgb).toBe("106 184 255");
    expect(resolved[2].headingVoices).toEqual([
      { name: "Kai West", rgb: "255 138 92", before: "" },
      { name: "Dante", rgb: "106 184 255", before: " and " },
    ]);
  });

  it("resolves per-word voice overrides from the section's voices", () => {
    const resolved = resolveSongVoices([
      line({
        section: "Chorus",
        section_singer: "Kai West, Kai West & Dante, Dante",
      }),
    ]);

    expect(wordVoiceRgb({ sung_by: "first" }, resolved[0].voiceRgbs)).toBe(
      "255 138 92",
    );
    expect(wordVoiceRgb({ sung_by: "second" }, resolved[0].voiceRgbs)).toBe(
      "199 155 255",
    );
    expect(wordVoiceRgb({ sung_by: "third" }, resolved[0].voiceRgbs)).toBe(
      "106 184 255",
    );
    expect(wordVoiceRgb({}, resolved[0].voiceRgbs)).toBeUndefined();
  });

  it("leaves songs without section singers uncoloured", () => {
    const resolved = resolveSongVoices([
      line({ section: "Verse 1" }),
      line({}),
    ]);
    expect(resolved.every((entry) => entry.lineRgb === undefined)).toBe(true);
  });
});
