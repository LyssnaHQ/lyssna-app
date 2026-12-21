import { describe, expect, it } from "vitest";
import {
  joinsLetters,
  lineDirection,
  rightToLeftSong,
  textDirection,
} from "./text-direction";
import type { Line } from "./types";

describe("textDirection", () => {
  it("reads right-to-left scripts right to left", () => {
    expect(textDirection("دلم برای تو تنگ شده")).toBe("rtl");
    expect(textDirection("قلبي معك")).toBe("rtl");
    expect(textDirection("دل میرا ٹوٹ گیا")).toBe("rtl");
    expect(textDirection("אני אוהב אותך")).toBe("rtl");
  });
  it("keeps a Persian line right to left when it opens on English", () => {
    expect(textDirection("Baby دلم برات تنگ شده")).toBe("rtl");
  });
  it("keeps other scripts and empty text left to right", () => {
    expect(textDirection("Hello there")).toBe("ltr");
    expect(textDirection("こんにちは")).toBe("ltr");
    expect(textDirection("I said سلام to everyone here")).toBe("ltr");
    expect(textDirection("")).toBe("ltr");
    expect(textDirection("123 !")).toBe("ltr");
  });
  it("follows a TTML's declared direction over the script", () => {
    const line = (text: string, direction?: Line["direction"]) =>
      ({ text, words: [], direction }) as unknown as Line;
    expect(lineDirection(line("I said سلام to everyone", "rtl"))).toBe("rtl");
    expect(lineDirection(line("دلم برای تو تنگ شده", "ltr"))).toBe("ltr");
    expect(lineDirection(line("دلم برای تو تنگ شده"))).toBe("rtl");
  });
  it("reads romanized text left to right under a right-to-left declaration", () => {
    const line = { text: "Ben haafel lanistar", words: [], direction: "rtl" };
    expect(lineDirection(line as unknown as Line)).toBe("ltr");
  });
  it("keeps cursive scripts joined", () => {
    expect(joinsLetters("دلتنگم")).toBe(true);
    expect(joinsLetters("ܫܠܡܐ")).toBe(true);
    expect(joinsLetters("אני")).toBe(false);
    expect(joinsLetters("hello")).toBe(false);
  });
});

describe("rightToLeftSong", () => {
  const line = (text: string, background = false) =>
    ({ text, words: [], background }) as unknown as Line;
  it("puts Persian and Arabic songs on the right", () => {
    expect(
      rightToLeftSong([
        line("دلم برای تو تنگ شده"),
        line("Baby"),
        line("قلبي معك"),
      ]),
    ).toBe(true);
  });
  it("leaves mostly left-to-right songs alone", () => {
    expect(rightToLeftSong([line("Hello"), line("Again"), line("سلام")])).toBe(
      false,
    );
    expect(
      rightToLeftSong([line("Hello"), line("سلام", true), line("سلام", true)]),
    ).toBe(false);
    expect(rightToLeftSong([])).toBe(false);
  });
});
