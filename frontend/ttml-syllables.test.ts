import { describe, expect, it } from "vitest";
import {
  cutAt,
  fitSplitToTiming,
  suggestSplit,
  symbolPieces,
} from "./ttml-syllables";

import { installGuide } from "./syllable-guide";
import { syllableFixture as data } from "../tests/frontend/syllable-fixture";
installGuide(data);

const split = (word: string) => cutAt(word, suggestSplit(word));

describe("TTML syllable splitting", () => {
  it("keeps unknown words whole unless the dictionary supplies cuts", () => {
    for (const word of ["Ooh-ooh-ooh,", "twenty-one", "B.I.G.", "MP3", "hamburger"])
      expect(split(word)).toEqual([word]);
    expect(split("TV")).toEqual(["T", "V"]);
    expect(split("everybody")).toEqual(["eve", "ry", "bo", "dy"]);
    expect(split("Whatever")).toEqual(["What", "e", "ver"]);
    expect(split("here")).toEqual(["here"]);
  });

  it("keeps one-sound interjections whole", () => {
    for (const word of ["Woah", "Whoah,", "woaah", "brr", "Hmm", "skrrt"])
      expect(split(word)).toEqual([word]);
  });

  it("keeps punctuation on the edges and leaves non-words alone", () => {
    expect(split("Everybody,")).toEqual(["Eve", "ry", "bo", "dy,"]);
    expect(split("2024")).toEqual(["2024"]);
    expect(split("...")).toEqual(["..."]);
  });

  it("suggests fewer pieces when a word is too quick for each syllable", () => {
    installGuide({ ...data, dictionary: { hamburger: [3, 3] } });
    const at = (end: number) =>
      cutAt("hamburger", suggestSplit("hamburger", { start: 0, end }));
    expect(at(400)).toEqual(["ham", "bur", "ger"]);
    expect(at(300)).toEqual(["ham", "burger"]);
    expect(at(200)).toEqual(["hamburger"]);
    expect(suggestSplit("hamburger")).toEqual([3, 6]);
    installGuide(data);
    expect(
      fitSplitToTiming("twen-ty-one", [5, 8], { start: 0, end: 250 }),
    ).toEqual([5]);
  });
});

describe("symbol splitting", () => {
  it("splits every non-Latin symbol and keeps Latin words whole", () => {
    expect(symbolPieces("「你好」")).toEqual(["「你", "好」"]);
    expect(symbolPieces("ちょっと")).toEqual(["ちょっ", "と"]);
    expect(symbolPieces("ラーメン、")).toEqual(["ラー", "メ", "ン、"]);
    expect(symbolPieces("사랑해!")).toEqual(["사", "랑", "해!"]);
    expect(symbolPieces("AI가")).toEqual(["AI", "가"]);
    expect(symbolPieces("नमस्ते")).toEqual(["न", "म", "स्ते"]);
    expect(symbolPieces("สวัสดี")).toEqual(["ส", "วั", "ส", "ดี"]);
    expect(symbolPieces("привет,")).toEqual(["привет,"]);
    expect(symbolPieces("مرحبا")).toEqual(["مرحبا"]);
    expect(symbolPieces("don't")).toEqual(["don't"]);
    expect(symbolPieces("...")).toEqual(["..."]);
  });
});

it("updates splits from compatible guides", () => {
  installGuide({ ...data, dictionary: { whatever: 2 } });
  expect(split("Whatever")).toEqual(["Wh", "atever"]);
  expect(() => installGuide({ ...data, format: 2 })).toThrow();
  expect(() => installGuide({ ...data, count: 1e6 })).toThrow();
  expect(() => installGuide({ ...data, dictionary: { hey: 3 } })).toThrow();
  expect(split("Whatever")).toEqual(["Wh", "atever"]);
  installGuide(data);
});

it("finds shared words with either kind of apostrophe", () => {
  installGuide({
    ...data,
    version: "apostrophes",
    dictionary: { ...data.dictionary, "something's": 4 },
  });
  expect(suggestSplit("something's", {})).toEqual([4]);
  expect(suggestSplit("Something’s", {})).toEqual([4]);
});
