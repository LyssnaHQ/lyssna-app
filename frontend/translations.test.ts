import { describe, expect, it } from "vitest";
import {
  missingTranslations,
  translatedWords,
  translationLanguage,
  translationMode,
  withTranslations,
} from "./translations";
import type { Line, Lyrics } from "./types";

const line = (text: string, words: [string, number, number][] = []): Line => ({
  start_ms: 0,
  end_ms: 2000,
  text,
  translation: "",
  romanization: "",
  words: words.map(([text, start_ms, end_ms]) => ({ text, start_ms, end_ms })),
  background: false,
  opposite: false,
});
const lyrics = (lines: Line[], source = "lyssna"): Lyrics => ({
  lines,
  source,
  synced: true,
  instrumental: false,
});

describe("translations", () => {
  it("asks once for lines that have none of their own", () => {
    const own = { ...line("hola"), translation: "hello" };
    const song = [line("te  quiero"), line("te quiero"), own, line("♪ …")];
    expect(missingTranslations(lyrics(song))).toEqual(["te quiero"]);
  });

  it("never sends lyrics the listener made or imported", () => {
    for (const source of ["Local TTML", "Local LRC", "TTML Creator"])
      expect(missingTranslations(lyrics([line("te quiero")], source))).toEqual(
        [],
      );
  });

  it("times each word by the line's own words", () => {
    const sung = line("te quiero", [
      ["te", 100, 300],
      [" quiero", 500, 900],
    ]);
    expect(translatedWords("love you", sung)).toMatchObject([
      { text: "love", start_ms: 100, end_ms: 300 },
      { text: " you", start_ms: 500 },
    ]);
    const three = translatedWords("I love you", sung);
    expect(three.map((word) => word.text).join("")).toBe("I love you");
    for (const [index, word] of three.entries()) {
      expect(word.end_ms).toBeGreaterThanOrEqual(word.start_ms);
      if (index)
        expect(word.start_ms).toBeGreaterThanOrEqual(three[index - 1].start_ms);
    }
  });

  it("shows translations under the line or in its place", () => {
    const reading = line("tay kyeh-ro");
    const song = lyrics([{ ...line("te quiero"), reading }, line("ooh")]);
    const found = new Map([["te quiero", "I love you"]]);
    const inline = withTranslations(song, song, found, "inline");
    expect(inline.lines[0].text).toBe("te quiero");
    expect(inline.lines[0].translatedLine?.text).toBe("I love you");
    expect(inline.lines[1]).toBe(song.lines[1]);
    const replaced = withTranslations(song, song, found, "replace");
    expect(replaced.lines[0].text).toBe("I love you");
    expect(replaced.lines[0].reading).toBe(reading);
    expect(withTranslations(song, song, new Map(), "inline")).toBe(song);
  });

  it("reads the mode and the language", () => {
    expect(translationMode({})).toBe("off");
    expect(translationMode({ lyrics_translations: true })).toBe("inline");
    expect(
      translationMode({
        lyrics_translations: true,
        lyrics_translation_below: false,
      }),
    ).toBe("replace");
    expect(translationLanguage("en-AU")).toBe("en");
    expect(translationLanguage("zh-HK")).toBe("zh-TW");
  });
});
