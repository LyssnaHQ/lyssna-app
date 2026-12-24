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
      { name: "Kai West", rgb: "106 184 255", before: "" },
    ]);
    expect(resolved[0].lineRgb).toBe("106 184 255");
    expect(resolved[1].lineRgb).toBe("106 184 255");

    expect(resolved[2].headingVoices).toEqual([
      { name: "Kai West", rgb: "106 184 255", before: "" },
      { name: "Kai West & Dante", rgb: "199 155 255", before: ", " },
      { name: "Dante", rgb: "255 138 92", before: ", " },
    ]);
    expect(resolved[2].lineRgb).toBe("106 184 255");
    expect(resolved[3].lineRgb).toBe("199 155 255");
    expect(resolved[4].lineRgb).toBe("255 138 92");

    expect(resolved[5].headingVoices).toEqual([
      { name: "Dante", rgb: "255 138 92", before: "" },
    ]);
    expect(resolved[5].lineRgb).toBe("255 138 92");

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
      { name: "Kai West", rgb: "106 184 255", before: "" },
      { name: "Dante", rgb: "255 138 92", before: " & " },
    ]);
    expect(resolved[1].lineRgb).toBe("255 138 92");
    expect(resolved[2].headingVoices).toEqual([
      { name: "Kai West", rgb: "106 184 255", before: "" },
      { name: "Dante", rgb: "255 138 92", before: " & " },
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
      "106 184 255",
    );
    expect(wordVoiceRgb({ sung_by: "second" }, resolved[0].voiceRgbs)).toBe(
      "199 155 255",
    );
    expect(wordVoiceRgb({ sung_by: "third" }, resolved[0].voiceRgbs)).toBe(
      "255 138 92",
    );
    expect(wordVoiceRgb({}, resolved[0].voiceRgbs)).toBeUndefined();
  });

  it("leaves a song with one singer white", () => {
    const resolved = resolveSongVoices([
      line({ section: "Verse 1", section_singer: "Kai West" }),
      line({}),
    ]);
    expect(resolved[0].headingVoices?.[0].rgb).toBe("255 255 255");
    expect(resolved.every((entry) => entry.lineRgb === undefined)).toBe(true);
  });

  it("leaves songs without section singers uncoloured", () => {
    const resolved = resolveSongVoices([
      line({ section: "Verse 1" }),
      line({}),
    ]);
    expect(resolved.every((entry) => entry.lineRgb === undefined)).toBe(true);
  });

  it("scales cleanly to 100 distinct artists with unique, contrasting colours", () => {
    const lines = Array.from({ length: 100 }, (_, index) =>
      line({
        section: `Verse ${index + 1}`,
        section_singer: `Artist ${index + 1}`,
      }),
    );
    const resolved = resolveSongVoices(lines);
    const colors = resolved.map((entry) => entry.lineRgb!);

    expect(new Set(colors).size).toBe(100);

    const parse = (rgb: string) => rgb.split(" ").map(Number);
    for (const rgb of colors) {
      const [r, g, b] = parse(rgb);
      expect(r).toBeGreaterThanOrEqual(0);
      expect(r).toBeLessThanOrEqual(255);
      expect(g).toBeGreaterThanOrEqual(0);
      expect(g).toBeLessThanOrEqual(255);
      expect(b).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThanOrEqual(255);
      // Every glow stays luminous enough to read on dark backgrounds.
      expect(Math.max(r, g, b)).toBeGreaterThanOrEqual(150);
    }

    // Back-to-back singers should be clearly distinct from each other.
    for (let index = 1; index < colors.length; index++) {
      const [r1, g1, b1] = parse(colors[index - 1]);
      const [r2, g2, b2] = parse(colors[index]);
      const distance = Math.hypot(r1 - r2, g1 - g2, b1 - b2);
      expect(distance).toBeGreaterThan(60);
    }
  });

  it("supports 4+ voices within a single section", () => {
    const resolved = resolveSongVoices([
      line({
        section: "Cypher",
        section_singer: "Dan Bull, Boyinaband, Roomie, JT Music, DaddyPhatSnaps",
      }),
      line({ sung_by: "voice-4" }),
      line({ sung_by: "voice-5" }),
    ]);

    expect(resolved[0].headingVoices).toHaveLength(5);
    expect(resolved[1].lineRgb).toBe(resolved[0].headingVoices?.[3].rgb);
    expect(resolved[2].lineRgb).toBe(resolved[0].headingVoices?.[4].rgb);
    expect(wordVoiceRgb({ sung_by: "voice-4" }, resolved[0].voiceRgbs)).toBe(
      resolved[0].headingVoices?.[3].rgb,
    );
  });

  it("lists only the voices heard in a section when sung-together is used", () => {
    const mixed = resolveSongVoices([
      line({ section: "Verse", section_singer: "Ian Asher & D A N N Y" }),
      line({ sung_by: "together" }),
    ]);
    const refrain = resolveSongVoices([
      line({
        section: "Refrain",
        section_singer: "Ian Asher & D A N N Y",
        sung_by: "together",
      }),
      line({ sung_by: "together" }),
      line({ sung_by: "second" }),
    ]);
    const allThree = resolveSongVoices([
      line({ section: "Chorus", section_singer: "Ian Asher & D A N N Y" }),
      line({ sung_by: "second" }),
      line({ sung_by: "together" }),
    ]);
    const allTogether = resolveSongVoices([
      line({
        section: "Verse",
        section_singer: "Ian Asher & D A N N Y",
        sung_by: "together",
      }),
      line({ sung_by: "together" }),
    ]);
    const grouped = resolveSongVoices([
      line({
        section: "Verse",
        section_singer: "Ian Asher, D A N N Y, Ian Asher & D A N N Y",
      }),
    ]);
    const purple = grouped[0].headingVoices?.[2].rgb;

    expect(mixed[0].headingVoices).toEqual([
      { name: "Ian Asher", rgb: "106 184 255", before: "" },
      { name: "Ian Asher & D A N N Y", rgb: purple, before: ", " },
    ]);
    expect(mixed[1].lineRgb).toBe(purple);
    expect(wordVoiceRgb({ sung_by: "together" }, mixed[1].voiceRgbs)).toBe(
      purple,
    );

    expect(refrain[0].headingVoices).toEqual([
      { name: "Ian Asher & D A N N Y", rgb: purple, before: "" },
      { name: "D A N N Y", rgb: "255 138 92", before: ", " },
    ]);

    expect(allThree[0].headingVoices).toEqual([
      { name: "Ian Asher", rgb: "106 184 255", before: "" },
      { name: "D A N N Y", rgb: "255 138 92", before: ", " },
      { name: "Ian Asher & D A N N Y", rgb: purple, before: ", " },
    ]);

    expect(allTogether[0].headingVoices).toEqual([
      { name: "Ian Asher & D A N N Y", rgb: purple, before: "" },
    ]);
    expect(allTogether[0].lineRgb).toBe(purple);
    expect(allTogether[1].lineRgb).toBe(purple);

    const trioMixed = resolveSongVoices([
      line({ section: "Chorus", section_singer: "A, B, C" }),
      line({ sung_by: "together" }),
    ]);
    expect(trioMixed[0].headingVoices).toEqual([
      { name: "A", rgb: "106 184 255", before: "" },
      { name: "A & B & C", rgb: purple, before: ", " },
    ]);
  });
});
