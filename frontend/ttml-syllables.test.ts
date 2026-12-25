import { describe, expect, it } from "vitest";
import {
  cutAt,
  fitSplitToTiming,
  learnFrom,
  repeatedPieces,
  suggestSplit,
  symbolPieces,
} from "./ttml-syllables";

import { installGuide } from "./syllable-guide";
const data = {
  format: 1,
  language: "en",
  version: "fixture",
  speech: { engine: "compromise-speech", version: "0.2.0" },
  rules: {
    single_sound: { source: "^(?:wh*o+a+h*|brr|hmm|skrrt|ooh)$", flags: "i" },
    consonant_initials: { source: "^[B-DF-HJ-NP-TV-XZ]{2,6}$", flags: "" },
    not_initials: { source: "^(?:SH+|HM+|MM+|PS+T|ZZ+)$", flags: "" },
    initials_max_letters: 8,
    fallbacks: [
      { suffix: "ings", replace: "ing" },
      { suffix: "in", replace: "ing" },
    ],
    ing_suffix: { source: "^in(?:gs?|['’])\\p{P}*$", flags: "iu" },
    min_piece_ms: 120,
    min_split_ms: 240,
    hyphen_bonus: 2,
  },
  dictionary: { everybody: [3, 2, 2], whatever: [4, 1], here: 0, tv: 1, mp: 1 },
};
installGuide(data);

const split = (word: string, learned = {}) =>
  cutAt(word, suggestSplit(word, learned));

describe("TTML syllable splitting", () => {
  it("splits hyphenated words at their hyphens", () => {
    expect(split("Ooh-ooh-ooh,")).toEqual(["Ooh-", "ooh-", "ooh,"]);
    expect(split("twenty-one")).toEqual(["twen", "ty-", "one"]);
  });

  it("splits only repeated sounds by themselves", () => {
    expect(repeatedPieces("Ooh-ooh-ooh-ooh-ooh-ooh")).toEqual([
      "Ooh-",
      "ooh-",
      "ooh-",
      "ooh-",
      "ooh-",
      "ooh",
    ]);
    expect(repeatedPieces("(na-na-na!")).toEqual(["(na-", "na-", "na!"]);
    expect(repeatedPieces("twenty-one")).toEqual(["twenty-one"]);
    expect(repeatedPieces("ooh")).toEqual(["ooh"]);
  });

  it("splits English words by dictionary or speech rules", () => {
    expect(split("everybody")).toEqual(["eve", "ry", "bo", "dy"]);
    expect(split("Whatever")).toEqual(["What", "e", "ver"]);
    expect(split("here")).toEqual(["here"]);
    expect(split("hamburger").length).toBeGreaterThan(1);
    expect(split("hamburger").join("")).toBe("hamburger");
  });

  it("keeps one-sound interjections whole", () => {
    for (const word of ["Woah", "Whoah,", "woaah", "brr", "Hmm", "skrrt"])
      expect(split(word)).toEqual([word]);
  });

  it("splits initials and numbered abbreviations per letter", () => {
    expect(split("B.I.G.")).toEqual(["B.", "I.", "G."]);
    expect(split("MP3")).toEqual(["M", "P", "3"]);
    expect(split("TV")).toEqual(["T", "V"]);
  });

  it("splits a sound repeated after its first syllable", () => {
    expect(repeatedPieces("Woah-oh-oh")).toEqual(["Woah-", "oh-", "oh"]);
  });

  it("keeps punctuation on the edges and leaves non-words alone", () => {
    expect(split("Everybody,")).toEqual(["Eve", "ry", "bo", "dy,"]);
    expect(split("2024")).toEqual(["2024"]);
    expect(split("...")).toEqual(["..."]);
  });

  it("prefers a remembered split, matched without case or punctuation", () => {
    const rule = learnFrom("Ham|burger".replace("|", ""), [3, 6]);
    expect(rule).toEqual({ key: "hamburger", offsets: [3, 6] });
    const learned = { [rule.key]: rule.offsets };
    expect(split('"HAMBURGER!"', learned)).toEqual(['"HAM', "BUR", 'GER!"']);
  });

  it("suggests fewer pieces when a word is too quick for each syllable", () => {
    const learned = { hamburger: [3, 6] };
    const at = (end: number) =>
      cutAt("hamburger", suggestSplit("hamburger", learned, { start: 0, end }));
    expect(at(400)).toEqual(["ham", "bur", "ger"]);
    expect(at(300)).toEqual(["ham", "burger"]);
    expect(at(200)).toEqual(["hamburger"]);
    expect(suggestSplit("hamburger", learned)).toEqual([3, 6]);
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

it("updates splits from compatible guides without replacing personal choices", () => {
  expect(installGuide({ ...data, dictionary: { whatever: 2 } })).toBe(true);
  expect(split("Whatever")).toEqual(["Wh", "atever"]);
  expect(split("Whatever", { whatever: [3] })).toEqual(["Wha", "tever"]);
  expect(installGuide({ ...data, format: 2 })).toBe(false);
  expect(installGuide({ ...data, count: 1e6 })).toBe(false);
  expect(installGuide({ ...data, dictionary: { hey: 3 } })).toBe(false);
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
