import { describe, expect, it, vi } from "vitest";

// The app's Rust core romanizes; here each non-ASCII word reads as a
// placeholder so the creator's handling of readings is what gets tested.
vi.mock("./bridge", () => ({
  rpc: async (
    _command: string,
    { lines }: { lines: { words: { text: string }[] }[] },
  ) =>
    lines.map(({ words }) => {
      const read = words.map((word, index) =>
        /^[ -~]*$/.test(word.text)
          ? word.text
          : `${index ? " " : ""}roman${index}`,
      );
      return read.every((text, index) => text === words[index].text)
        ? null
        : {
            text: read.join(""),
            words: read.map((text, from) => ({
              text,
              start_ms: 0,
              end_ms: 0,
              from,
              estimated: false,
            })),
          };
    }),
}));
import { applyVoicePalette, voiceKey, voicePalette } from "./voice-palette";
import {
  detectLineSync,
  markLine,
  moveLineTiming,
  duetsFromSingers,
  wantsSections,
  onlyTimingDiffers,
  withLatestTimings,
  geniusBackgrounds,
  breakLine,
  splitBrackets,
  timingCursor,
  sameReadings,
  splitReadings,
  setSection,
  setSectionSinger,
  setSectionSingers,
  sectionStart,
  songArtists,
  songCombinedVoices,
  assignLineArtist,
  assignUnitArtist,
  lineVoice,
  unitVoice,
  TOGETHER,
  clearLines,
  clearAll,
  progress,
  lineSpan,
  removeLines,
  setLineFlag,
  shiftLines,
  defaultMetadata,
  withSongwriters,
  withRelease,
  metaProblem,
  duplicateLine,
  editUnit,
  replaceMatching,
  moveEdge,
  panUnit,
  appendWords,
  creatorDirection,
  joinHyphenated,
  dropTrailingSpace,
  formatTime,
  fromLyrics,
  insertLines,
  keepTimings,
  markEnd,
  markNext,
  markStart,
  moveLines,
  moveSectionHeading,
  moveSpace,
  moveWord,
  moveWords,
  removeSpaces,
  insertBlankLine,
  deletePicked,
  singingAt,
  nextCursor,
  parseText,
  problems,
  applyRomanized,
  romanizeRequest,
  setLineText,
  setUnitRoman,
  hasJapanese,
  splitAllWords,
  fillSectionSingers,
  cursorAt,
  type CreatorUnit,
  splitJapanese,
  mergeNext,
  splitMatching,
  splitUnit,
  adjustSplit,
  toLyrics,
  toText,
  toTtml,
  toggleJoin,
  sectionName,
  canSeed,
  romanPieces,
  removeLine,
  setUnitVoice,
  lineSinger,
  unitSinger,
} from "./ttml-creator-model";
import {
  addMissing,
  alignmentFromApi,
  linesFromApi,
  linesToApi,
  unmarkGenius,
} from "./ttml-creator-model";
import type {
  CreatorLine,
  Cursor,
  GeniusAlignment,
} from "./ttml-creator-model";
import { romanizeLyrics } from "./romanization";
import type { Lyrics } from "./types";

const meta = { name: "Song & <Co>", artists: ["A", "B"], spotifyId: "abc" };

function timeAll(text: string) {
  let lines = markStart(parseText(text), { line: 0, unit: 0 }, 1000);
  let cursor = { line: 0, unit: 0 };
  let time = 1400;
  // Every word in reading order, backing vocals included.
  for (let next = nextCursor(lines, cursor); next; time += 400) {
    lines = markStart(markEnd(lines, cursor, time).lines, next, time);
    cursor = next;
    next = nextCursor(lines, cursor);
  }
  return markEnd(lines, cursor, time).lines;
}

describe("TTML Creator model", () => {
  it("reads syllables, background vocals and the second singer from text", () => {
    const lines = parseText("beau|ti|ful day\n(oh yeah)\nv2: other  side\n\n");
    expect(lines).toHaveLength(3);
    expect(lines[0].units.map((unit) => [unit.text, unit.joined])).toEqual([
      ["beau", false],
      ["ti", true],
      ["ful", true],
      ["day", false],
    ]);
    expect(lines[1]).toMatchObject({ background: true, opposite: false });
    expect(lines[2]).toMatchObject({ background: false, opposite: true });
    expect(parseText(toText(lines))).toEqual(lines);
  });

  it("taps start, chain and end words in order", () => {
    let lines = parseText("one two\nthree");
    lines = markStart(lines, { line: 0, unit: 0 }, 100);
    let step = markNext(lines, { line: 0, unit: 0 }, 300);
    expect(step.cursor).toEqual({ line: 0, unit: 1 });
    expect(step.lines[0].units[1].start).toBe(300);
    step = markEnd(step.lines, step.cursor, 500);
    expect(step.cursor).toEqual({ line: 1, unit: 0 });
    expect(step.lines[0].units.map((unit) => [unit.start, unit.end])).toEqual([
      [100, 300],
      [300, 500],
    ]);
    expect(step.lines[1].units[0].start).toBeUndefined();
  });

  it("a fresh start drops an end that would come before it", () => {
    let lines = markEnd(parseText("word"), { line: 0, unit: 0 }, 900).lines;
    lines = markStart(lines, { line: 0, unit: 0 }, 1200);
    expect(lines[0].units[0]).toMatchObject({ start: 1200, end: undefined });
  });

  it("reads [Section] lines as optional section names, never lyrics", () => {
    const lines = parseText(
      "[Verse 2: Someone]\none\n[]\ntwo\n[Chorus]\n(oh)\nthree",
    );
    expect(
      lines.map((line) => line.units.map((unit) => unit.text).join(" ")),
    ).toEqual(["one", "two", "oh", "three"]);
    expect(lines.map((line) => line.part)).toEqual([
      "Verse",
      undefined,
      "Chorus",
      undefined,
    ]);
    expect(sectionName("[]")).toBeUndefined();
    expect(toText(lines)).toBe(
      "[Verse - Someone]\none\ntwo\n[Chorus]\n(oh)\nthree",
    );
  });

  it("reads headings without brackets when asked", () => {
    const text = "Chorus\none\nVerse 2:\ntwo\npost – drop\nthree\nHook";
    const lines = parseText(text, { bareSections: true });
    expect(lines.map((line) => line.part)).toEqual([
      "Chorus",
      "Verse",
      "Post-Drop",
      undefined,
    ]);
    expect(toText([lines[3]])).toBe("Hook");
    expect(parseText(text)).toHaveLength(7);
    expect(
      parseText("Chorus of angels\nBridge over", { bareSections: true }).some(
        (line) => line.part,
      ),
    ).toBe(false);
  });

  it("exports each section as its own tagged div, untagged songs as one", () => {
    const tagged = toTtml(timeAll("[Verse]\none\ntwo\n[Chorus]\nthree"), meta);
    expect(tagged.match(/<div [^>]*>/g)).toHaveLength(2);
    expect(tagged).toContain('itunes:songPart="Verse"');
    expect(tagged).toContain('itunes:songPart="Chorus"');
    expect(tagged).not.toContain("[Chorus]");
    const plain = toTtml(timeAll("one\ntwo"), meta);
    expect(plain.match(/<div [^>]*>/g)).toHaveLength(1);
    expect(plain).not.toContain("songPart");
  });

  it("exports custom singer colours once each as TTML metadata", () => {
    let lines = timeAll("[Verse - Aiko & Mira]\none\n[Chorus - Mira]\ntwo");
    lines = applyVoicePalette(
      lines,
      new Map([
        ["mira", "#58c7ff"],
        ["ren", "#ff0000"],
      ]),
    );
    expect(lines[0].voiceColors).toEqual({ Mira: "#58c7ff" });
    expect(lines[1].voiceColors).toEqual({ Mira: "#58c7ff" });
    const ttml = toTtml(lines, meta);
    expect(ttml.match(/lyssna:voiceColor/g)).toHaveLength(1);
    expect(ttml).toContain(
      '<lyssna:voiceColor name="Mira" color="#58c7ff"/>',
    );
    expect(ttml).toContain('xmlns:lyssna="https://lyssna.org/ns/ttml"');
    expect(toLyrics(lines).lines[0].voice_colors).toEqual({ Mira: "#58c7ff" });
    expect(voicePalette(lines).get("mira")).toBe("#58c7ff");
    expect(voiceKey("Mira & Aiko")).toBe(voiceKey("aiko & MIRA"));
  });

  it("marks right-to-left lines with the TTML direction", () => {
    const ttml = toTtml(timeAll("دلم برای تو\nHello there"), meta);
    const paragraphs = ttml.match(/<p [^>]*>/g) ?? [];
    expect(paragraphs[0]).toContain('tts:direction="rtl"');
    expect(paragraphs[1]).not.toContain("tts:direction");
    expect(ttml).toContain('xmlns:tts="http://www.w3.org/ns/ttml#styling"');
    expect(toTtml(timeAll("Hello there"), meta)).not.toContain("xmlns:tts");
  });

  it("keeps who sings a section and writes it so other players ignore it", () => {
    const lines = parseText(
      "[Verse 1: Nicki Minaj]\none\ntwo\n[Chorus - Drake & Nicki]\nthree",
    );
    expect(lines.map((line) => line.singer)).toEqual([
      "Nicki Minaj",
      undefined,
      "Drake & Nicki",
    ]);
    expect(toText(lines)).toBe(
      "[Verse - Nicki Minaj]\none\ntwo\n[Chorus - Drake & Nicki]\nthree",
    );
    const ttml = toTtml(timeAll(toText(lines)), meta);
    expect(ttml).toContain(
      'itunes:songPart="Verse" lyssna:singer="Nicki Minaj"',
    );
    expect(ttml).toContain('lyssna:singer="Drake &amp; Nicki"');
    expect(ttml).toContain('xmlns:lyssna="https://lyssna.org/ns/ttml"');
    expect(toTtml(timeAll("[Chorus]\nthree"), meta)).not.toContain("lyssna");
  });

  it("never marks sung lines Instrumental", () => {
    const ttml = toTtml(timeAll("[Instrumental]\nhum hmm\n[Chorus]\nla"), meta);
    expect(ttml).not.toContain("Instrumental");
    expect(ttml).toContain('itunes:songPart="Chorus"');
    expect(ttml.match(/<p /g)).toHaveLength(2);
  });

  it("goes from a lead line to the backing vocal below it", () => {
    const lines = parseText("one\n(ooh)\ntwo\n(aah)");
    const lead = markNext(lines, { line: 0, unit: 0 }, 500);
    expect(lead.cursor).toEqual({ line: 1, unit: 0 });
    expect(lead.lines[1].units[0].start).toBe(500);
    expect(lead.lines[2].units[0].start).toBeUndefined();
    const last = { line: 3, unit: 0 };
    expect(markNext(lines, last, 900).cursor).toEqual(last);
    const byLine = markLine(lines, { line: 0, unit: 0 }, "start", 500).lines;
    const next = markLine(byLine, { line: 0, unit: 0 }, "next", 700);
    expect(next.cursor).toEqual({ line: 1, unit: 0 });
    expect(next.lines[1].lineTiming?.start).toBe(700);
  });

  it("ends a lead line onto the backing vocal below it", () => {
    const lines = parseText("one two\n(ooh)\nthree");
    const last = { line: 0, unit: 1 };
    const below = { line: 1, unit: 0 };
    expect(markEnd(lines, { line: 0, unit: 0 }, 400).cursor).toEqual(last);
    const ended = markEnd(lines, last, 700);
    expect(ended.cursor).toEqual(below);
    expect(ended.lines[1].units[0].start).toBeUndefined();
    const byLine = markLine(lines, last, "start", 500).lines;
    expect(markLine(byLine, last, "end", 700).cursor).toEqual(below);
  });

  it("goes from a backing vocal to the line below it", () => {
    const lines = parseText("one\n(ooh)\ntwo\nthree\n(aah)\n(hey)");
    const backing = { line: 1, unit: 0 };
    const below = { line: 2, unit: 0 };
    expect(markEnd(lines, backing, 700).cursor).toEqual(below);
    const fresh = markNext(lines, backing, 700);
    expect(fresh.cursor).toEqual(below);
    expect(fresh.lines[2].units[0].start).toBe(700);
    const timed = markEnd(markStart(lines, below, 900), below, 1200).lines;
    const kept = markNext(timed, backing, 700);
    expect(kept.cursor).toEqual(below);
    expect(kept.lines[1].units[0].end).toBe(700);
    expect(kept.lines[2]).toEqual(timed[2]);
    const pair = markNext(lines, { line: 4, unit: 0 }, 1500);
    expect(pair.cursor).toEqual({ line: 5, unit: 0 });
    expect(pair.lines[5].units[0].start).toBe(1500);
    const byLine = markLine(lines, backing, "start", 500).lines;
    expect(markLine(byLine, backing, "end", 700).cursor).toEqual(below);
  });

  it("lands a tap on the earlier line still being timed", () => {
    const lines = parseText("die and live it\nrip the fabric");
    lines[0].units[0] = { ...lines[0].units[0], start: 1000, end: 1200 };
    lines[0].units[2] = { ...lines[0].units[2], start: 1400 };
    lines[1].units[0] = { ...lines[1].units[0], start: 3000 };
    lines[1].units[2] = { ...lines[1].units[2], end: 4000 };
    const away = { line: 1, unit: 2 };
    expect(timingCursor(lines, away, 1600)).toEqual({ line: 0, unit: 2 });
    expect(timingCursor(lines, away, 3500)).toBe(away);
    lines[0].units[2] = { ...lines[0].units[2], end: 1600 };
    expect(timingCursor(lines, away, 1700)).toEqual({ line: 0, unit: 3 });
  });

  it("splits every word with the same reading alike", () => {
    let lines = parseText("命 光\n命");
    lines = setUnitRoman(lines, { line: 0, unit: 0 }, "Inochi");
    lines = setUnitRoman(lines, { line: 1, unit: 0 }, "inochi");
    lines = setUnitRoman(lines, { line: 0, unit: 1 }, "hikari");
    expect(sameReadings(lines, { line: 0, unit: 0 })).toBe(1);
    const split = splitReadings(lines, "i|no|chi");
    expect(
      split.flatMap((line) => line.units.map((unit) => unit.roman)),
    ).toEqual(["I|no|chi", "hikari", "i|no|chi"]);
  });

  it("drops the comma left at the end of a line split in two", () => {
    const lines = parseText("Die and I reboot, everything I do, for you");
    const split = breakLine(lines, { line: 0, unit: 4 }, false);
    expect(split.map((line) => line.units.map((unit) => unit.text))).toEqual([
      ["Die", "and", "I", "reboot"],
      ["Everything", "I", "do,", "for", "you"],
    ]);
  });

  it("ends an earlier line's word that was timed to end too late", () => {
    // "mine" (1400) ran past "closing" (1800); the retiming tap ends it.
    const lines = markEnd(timeAll("of mine\nclosing the"), { line: 0, unit: 1 }, 2400)
      .lines;
    expect(timingCursor(lines, { line: 1, unit: 0 }, 1600)).toEqual({
      line: 0,
      unit: 1,
    });
  });

  it("capitalises what leads a line once its opening bracket moves out", () => {
    const [lead, echo] = splitBrackets(parseText("(Watch it) you're next")[0]);
    expect(lead.units.map((unit) => unit.text)).toEqual(["You're", "next"]);
    expect(echo.units.map((unit) => unit.text)).toEqual(["Watch", "it"]);
  });

  it("starts, renames and removes sections, keeping their singers", () => {
    let lines = timeAll("one\ntwo\nthree\nfour");
    lines = lines.map((line, index) =>
      index === 0
        ? { ...line, part: "Chorus", singer: "Aiko, Mira, Mira & Aiko" }
        : line,
    );
    lines = setSection(lines, 2, "Bridge");
    expect([lines[2].part, lines[2].singer]).toEqual([
      "Bridge",
      "Aiko, Mira, Mira & Aiko",
    ]);
    expect(sectionStart(lines, 3)).toBe(2);
    lines = setSection(lines, 0, "Verse");
    expect([lines[0].part, lines[0].singer]).toEqual([
      "Verse",
      "Aiko, Mira, Mira & Aiko",
    ]);
    lines = setSectionSinger(lines, 2, " Mira ");
    expect(lines[2].singer).toBe("Mira");
    lines = setSection(lines, 2);
    expect([lines[2].part, lines[2].singer]).toEqual([undefined, undefined]);
    expect(sectionStart(lines, 3)).toBe(0);
  });

  it("renames, reorders and removes section singers with their lines", () => {
    let lines = parseText("one two\nthree\nfour\nfive");
    lines = setSection(lines, 0, "Verse");
    lines = setSectionSinger(lines, 0, "Aiko & Mira");
    lines = setSection(lines, 3, "Chorus");
    lines = setSectionSinger(lines, 3, "Aiko");
    lines = lines.map((line, at) =>
      at === 1
        ? { ...line, sungBy: "Mira" }
        : at === 0
          ? {
              ...line,
              units: line.units.map((unit, index) =>
                index === 1 ? { ...unit, sungBy: "Mira" } : unit,
              ),
            }
          : line,
    );
    const renamed = setSectionSingers(lines, 0, [
      { original: "Mira", name: "Ren" },
      { original: "Aiko", name: "Aiko" },
    ]);
    expect(renamed[0].singer).toBe("Ren & Aiko");
    expect(renamed[0].sungBy).toBe("Aiko");
    expect(renamed[0].units[1].sungBy).toBe("Ren");
    expect(renamed[1].sungBy).toBeUndefined();
    expect(renamed[2].sungBy).toBe("Aiko");
    expect(renamed[3]).toBe(lines[3]);

    const removed = setSectionSingers(lines, 0, [
      { original: "Aiko", name: "Aiko" },
    ]);
    expect(removed[0].singer).toBe("Aiko");
    expect(removed[0].units[1].sungBy).toBeUndefined();
    expect(removed[1].sungBy).toBeUndefined();

    const grouped = setSectionSingers(lines, 0, [
      { original: "Aiko", name: "Aiko" },
      { name: "Mira & Ren" },
    ]);
    expect(grouped[0].singer).toBe("Aiko, Mira & Ren,");
    expect(
      setSectionSingers(lines, 0, [
        { original: "Aiko", name: "Aiko" },
        { original: "Mira", name: "Mira" },
      ]),
    ).toBe(lines);
  });

  it("reads a line opening and closing with two bracket pairs as a lead", () => {
    const [line] = parseText("(Ooh) we go (yeah)");
    expect(line.background).toBe(false);
    expect(line.units.map((unit) => unit.text)).toEqual([
      "(Ooh)",
      "we",
      "go",
      "(yeah)",
    ]);
  });

  it("editing text keeps timings of unchanged lines", () => {
    const timedLines = timeAll("keep me\nchange me");
    const edited = keepTimings(timedLines, parseText("keep me\nchanged me"));
    expect(edited[0].units[0].start).toBe(1000);
    expect(edited[1].units[0].start).toBeUndefined();
  });

  describe("retyping lyrics as text", () => {
    const retype = (lines: CreatorLine[], change: (text: string) => string) =>
      parseText(change(toText(lines)), { previous: lines });
    const times = (line: CreatorLine) =>
      line.units.map((each) => [
        `${each.joined ? "|" : ""}${each.text}`,
        each.start,
        each.end,
      ]);

    it("keeps every other word's time when one is added, fixed or removed", () => {
      const lines = timeAll("hello wrold again");
      const [one, two, three] = times(lines[0]);
      const line = (change: (text: string) => string) =>
        times(retype(lines, change)[0]);
      expect(line((text) => text.replace("wrold", "world"))).toEqual([
        one,
        ["world", two[1], two[2]],
        three,
      ]);
      expect(line((text) => text.replace("hello", "Hello,"))).toEqual([
        ["Hello,", one[1], one[2]],
        two,
        three,
      ]);
      expect(line((text) => text.replace("wrold", "big wrold"))).toEqual([
        one,
        ["big", undefined, undefined],
        two,
        three,
      ]);
      expect(line((text) => text.replace("wrold ", ""))).toEqual([one, three]);
    });

    it("shares a word's time when it is split and joins it when merged", () => {
      const lines = timeAll("hello world");
      const split = retype(lines, (text) => text.replace("hello", "hel|lo"));
      expect(times(split[0]).slice(0, 2)).toEqual([
        ["hel", 1000, 1200],
        ["|lo", 1200, 1400],
      ]);
      const merged = retype(split, (text) => text.replace("|", ""));
      expect(times(merged[0])).toEqual(times(lines[0]));
    });

    it("leaves the other repeats of an edited line alone", () => {
      const lines = timeAll("la la\nla la\nla la");
      const edited = retype(lines, (text) => text.replace("la la", "la oh"));
      expect(edited.slice(1).map(times)).toEqual(lines.slice(1).map(times));
      expect(times(edited[0])[0]).toEqual(times(lines[0])[0]);
      const added = retype(lines, (text) => `new line\n${text}`);
      expect(added.slice(1).map(times)).toEqual(lines.map(times));
      expect(added[0].units[0].start).toBeUndefined();
    });

    it("drops the times of a line replaced outright", () => {
      const lines = timeAll("keep me\nold words\nkeep you");
      const edited = retype(lines, (text) =>
        text.replace("old words", "something else"),
      );
      expect(edited[1].units.map((each) => each.start)).toEqual([
        undefined,
        undefined,
      ]);
      expect(times(edited[2])).toEqual(times(lines[2]));
    });

    it("keeps a timed piece whole when it would normally split", () => {
      const lines = timeAll("word again");
      lines[0].units[0] = { ...lines[0].units[0], text: "사랑해" };
      const edited = retype(lines, (text) => text.replace("again", "now"));
      expect(edited[0].units[0]).toMatchObject({ text: "사랑해", start: 1000 });
    });

    it("keeps the singer, translation and line time of an edited line", () => {
      const [line] = parseText("one two three");
      const lines: CreatorLine[] = [
        {
          ...line,
          sungBy: "Ann",
          translation: "uno",
          lineTiming: { start: 5, end: 900 },
        },
      ];
      expect(retype(lines, (text) => text.replace("two", "too"))[0]).toMatchObject({
        sungBy: "Ann",
        translation: "uno",
        lineTiming: { start: 5, end: 900 },
      });
    });
  });

  it.each(["hello world", "a|b"])(
    "keeps a single timed unit holding %j through a text round trip",
    (text) => {
      const lines = timeAll("word again");
      lines[0].units[0].text = text;
      expect(keepTimings(lines, parseText(toText(lines)))[0].units).toEqual(
        lines[0].units,
      );
    },
  );

  it("starts an exported line at its first exported word", () => {
    const lines = timeAll("No clubs" + String.fromCharCode(10) + "No cars");
    lines[1].units.push({ text: "", start: 0, joined: true });
    const ttml = toTtml(lines, meta);
    const second = [
      ...ttml.matchAll(/<p begin="([^"]+)"[^>]*><span begin="([^"]+)"/g),
    ][1];
    expect(second[1]).toBe(second[2]);
  });

  it("exports TTML with escaped text, word spacing and nested background", () => {
    const lines = timeAll("Rock & roll|ing\n(back)");
    expect(problems(lines)).toEqual([]);
    const ttml = toTtml(lines, meta);
    expect(ttml).toContain('itunes:timing="Word"');
    expect(ttml).toContain(
      '<amll:meta key="musicName" value="Song &amp; &lt;Co&gt;"/>',
    );
    expect(ttml).toContain('<amll:meta key="spotifyId" value="abc"/>');
    expect(ttml).toContain(
      '<span begin="00:01.000" end="00:01.400">Rock</span> <span begin="00:01.400" end="00:01.800">&amp;</span> <span begin="00:01.800" end="00:02.200">roll</span><span begin="00:02.200" end="00:02.600">ing</span>',
    );
    expect(ttml).toContain('<span ttm:role="x-bg" begin="00:02.600"');
    expect(ttml.match(/<p /g)).toHaveLength(1);
  });

  it("exports leading background vocals as lyssna:background paragraphs for cross-app compatibility", () => {
    const lines = timeAll("(Fresh)\n(Yeah)\nLet's go\n(back)");
    const ttml = toTtml(lines, meta);
    expect(ttml).toContain('xmlns:lyssna="https://lyssna.org/ns/ttml"');
    expect(ttml).toContain(
      '<p begin="00:01.000" end="00:01.400" ttm:agent="v1" lyssna:background="true" itunes:key="L1"><span begin="00:01.000" end="00:01.400">Fresh</span></p>',
    );
    expect(ttml).toContain(
      '<p begin="00:01.400" end="00:01.800" ttm:agent="v1" lyssna:background="true" itunes:key="L2"><span begin="00:01.400" end="00:01.800">Yeah</span></p>',
    );
    expect(ttml).toContain(
      '<span begin="00:01.800" end="00:02.200">Let\'s</span> <span begin="00:02.200" end="00:02.600">go</span><span ttm:role="x-bg" begin="00:02.600"',
    );
    expect(ttml.match(/<p /g)).toHaveLength(3);
  });

  it("previews only timed words, with spaces between words", () => {
    const lines = timeAll("a b|c");
    const preview = toLyrics(lines);
    expect(preview.lines[0].words.map((word) => word.text)).toEqual([
      "a",
      " b",
      "c",
    ]);
    expect(preview.lines[0].text).toBe("a bc");
    expect(toLyrics(parseText("untimed")).lines).toEqual([]);
  });

  it("previews each section and its voices from its first timed line", () => {
    const [first, second, third] = timeAll("a\nb c\nd");
    const lines = [
      { ...first, units: first.units.map(({ start: _, end: __, ...unit }) => unit), part: "Verse", singer: "X" },
      second,
      {
        ...third,
        part: "Chorus",
        singer: "X, X & Y, Y",
        sungBy: "X & Y",
        units: third.units.map((unit) => ({ ...unit, sungBy: "Y" })),
      },
    ];
    const preview = toLyrics(lines).lines;
    expect(preview.map((line) => [line.text, line.section, line.section_singer])).toEqual([
      ["b c", "Verse", "X"],
      ["d", "Chorus", "X, X & Y, Y"],
    ]);
    expect(preview[1].sung_by).toBe("second");
    expect(preview[1].words[0].sung_by).toBe("third");
  });

  it("starts from shown lyrics, keeping authored word timing only", () => {
    const lyrics: Lyrics = {
      source: "x",
      instrumental: false,
      synced: true,
      lines: [
        {
          start_ms: 0,
          end_ms: 900,
          text: "hello world",
          translation: "",
          romanization: "",
          background: false,
          opposite: true,
          words: [
            { start_ms: 0, end_ms: 400, text: "hel" },
            { start_ms: 400, end_ms: 500, text: "lo" },
            { start_ms: 500, end_ms: 900, text: " world" },
          ],
        },
        {
          start_ms: 900,
          end_ms: 1500,
          text: "guessed words",
          translation: "",
          romanization: "",
          background: false,
          opposite: false,
          words: [
            {
              start_ms: 900,
              end_ms: 1500,
              text: "guessed words",
              estimated: true,
            },
          ],
        },
      ],
    };
    const lines = fromLyrics(lyrics);
    expect(lines[0]).toMatchObject({ opposite: true });
    expect(
      lines[0].units.map((unit) => [unit.text, unit.joined, unit.start]),
    ).toEqual([
      ["hel", false, 0],
      ["lo", true, 400],
      ["world", false, 500],
    ]);
    expect(lines[1].units.map((unit) => [unit.start, unit.end])).toEqual([
      [undefined, undefined],
      [undefined, undefined],
    ]);
    expect(lines[1].lineTiming).toEqual({ start: 900, end: 1500 });
  });

  it("moves bracketed words of a line-timed line to a background line", () => {
    const lyrics: Lyrics = {
      source: "x",
      instrumental: false,
      synced: true,
      lines: [
        {
          start_ms: 0,
          end_ms: 1000,
          text: "One, two, three (hold up)",
          translation: "",
          romanization: "",
          background: false,
          opposite: true,
          words: [],
        },
      ],
    };
    const lines = fromLyrics(lyrics);
    expect(lines.map((line) => line.units.map((unit) => unit.text))).toEqual([
      ["One,", "two,", "three"],
      ["Hold", "up"],
    ]);
    expect(lines.map((line) => [line.background, line.opposite])).toEqual([
      [false, true],
      [true, true],
    ]);
    expect(lines.map((line) => line.lineTiming)).toEqual([
      { start: 0, end: 1000 },
      { start: 0, end: 1000 },
    ]);
  });

  it("keeps a supplied reading per syllable", () => {
    const lyrics: Lyrics = {
      source: "x",
      instrumental: false,
      synced: true,
      lines: [
        {
          start_ms: 0,
          end_ms: 1000,
          text: "未完成 命",
          translation: "",
          romanization: "mikansei inochi",
          romanization_words: [
            { start_ms: 0, end_ms: 200, text: "mi" },
            { start_ms: 200, end_ms: 500, text: "kan" },
            { start_ms: 500, end_ms: 800, text: "sei" },
            { start_ms: 800, end_ms: 850, text: " i" },
            { start_ms: 850, end_ms: 900, text: "no" },
            { start_ms: 900, end_ms: 1000, text: "chi" },
          ],
          background: false,
          opposite: false,
          words: [
            { start_ms: 0, end_ms: 200, text: "未" },
            { start_ms: 200, end_ms: 500, text: "完" },
            { start_ms: 500, end_ms: 800, text: "成" },
            { start_ms: 800, end_ms: 1000, text: " 命" },
          ],
        },
      ],
    };
    const [line] = fromLyrics(lyrics);
    expect(line.units.map((unit) => unit.roman)).toEqual([
      "mi",
      "kan",
      "sei",
      "i|no|chi",
    ]);
    expect(line.units[3].romanStarts).toEqual([850, 900]);
    expect(line.romanization).toBeUndefined();
  });

  it("times a split reading piece by piece inside its word", () => {
    let lines: CreatorLine[] = [
      {
        units: [
          { text: "命", joined: false, roman: "i|no|chi" },
          { text: "の", joined: false, roman: "no" },
        ],
        background: false,
        opposite: false,
      },
    ];
    let cursor: Cursor = { line: 0, unit: 0 };
    lines = markStart(lines, cursor, 1000);
    for (const time of [1200, 1400, 1800]) {
      const result = markNext(lines, cursor, time);
      lines = result.lines;
      cursor = result.cursor;
    }
    expect(cursor).toEqual({ line: 0, unit: 1 });
    lines = markEnd(lines, cursor, 2000).lines;
    const [word] = lines[0].units;
    expect([word.start, word.end]).toEqual([1000, 1800]);
    expect(romanPieces(word)).toEqual([
      { text: "i", start: 1000, end: 1200 },
      { text: "no", start: 1200, end: 1400 },
      { text: "chi", start: 1400, end: 1800 },
    ]);
    const ttml = toTtml(lines, meta);
    expect(ttml).toContain(
      '<span begin="00:01.000" end="00:01.800" lyssna:pieces="i|no|chi" lyssna:starts="00:01.200 00:01.400">inochi</span>',
    );
    expect(ttml).toContain('xmlns:lyssna="https://lyssna.org/ns/ttml"');
    expect(ttml).toContain('<span begin="00:01.000" end="00:01.800">命</span>');
    const shown = toLyrics(lines).lines[0];
    expect(shown.romanization).toBe("inochi no");
    expect(shown.romanization_words?.map((piece) => piece.text)).toEqual([
      "i",
      "no",
      "chi",
      " no",
    ]);
  });

  it("spreads untapped reading pieces evenly over their word", () => {
    expect(
      romanPieces({
        text: "命",
        joined: false,
        roman: "i|no|chi",
        start: 0,
        end: 900,
      }).map((piece) => [piece.start, piece.end]),
    ).toEqual([
      [0, 300],
      [300, 600],
      [600, 900],
    ]);
  });

  it("keeps real line times on the line and leaves static lyrics untimed", () => {
    const line = {
      start_ms: 2000,
      end_ms: 3500,
      text: "line synced words",
      translation: "",
      romanization: "",
      background: false,
      opposite: false,
      words: [],
    };
    const timing = (lyrics: Lyrics) => {
      const [first] = fromLyrics(lyrics);
      expect(first.units.every((unit) => unit.start === undefined)).toBe(true);
      return first.lineTiming;
    };
    const lyrics: Lyrics = {
      source: "x",
      instrumental: false,
      synced: true,
      lines: [line],
    };
    expect(timing(lyrics)).toEqual({ start: 2000, end: 3500 });
    expect(timing({ ...lyrics, synced: false })).toBeUndefined();
    expect(timing({ ...lyrics, estimated_lines: true })).toBeUndefined();
  });

  it("formats times and reports untimed words", () => {
    expect(formatTime(61_234.4)).toBe("01:01.234");
    expect(problems(parseText("a b"))).toEqual([
      "2 of 2 words have no timing yet.",
    ]);
  });
});

describe("TTML Creator card editing", () => {
  const words = (lines: ReturnType<typeof parseText>) =>
    lines.map((line) => toText([line]));

  it("edits, splits and deletes words, keeping timing on a plain rename", () => {
    let lines = timeAll("one two");
    lines = editUnit(lines, { line: 0, unit: 1 }, "too");
    expect(lines[0].units[1]).toMatchObject({ text: "too", start: 1400 });
    const { start, end } = lines[0].units[1];
    lines = editUnit(lines, { line: 0, unit: 1 }, "t|o o");
    expect(words(lines)).toEqual(["one t|o o"]);
    // The new pieces share the word's own time.
    expect(lines[0].units[1].start).toBe(start);
    expect(lines[0].units[2].start).toBe(lines[0].units[1].end);
    expect(lines[0].units[3].end).toBe(end);
    lines = editUnit(lines, { line: 0, unit: 0 }, "");
    expect(words(lines)).toEqual(["t|o o"]);
    expect(editUnit(parseText("x"), { line: 0, unit: 0 }, " ")).toEqual([]);
  });

  it("drags a syllable edge and the neighbour sharing it", () => {
    const line = (units: [number, number][]): CreatorLine[] => [
      {
        background: false,
        opposite: false,
        units: units.map(([start, end], index) => ({
          text: `w${index}`,
          joined: false,
          start,
          end,
        })),
      },
    ];
    const times = (lines: CreatorLine[]) =>
      lines[0].units.map((unit) => [unit.start, unit.end]);
    const shared = line([
      [0, 500],
      [500, 900],
    ]);
    expect(
      times(moveEdge(shared, { line: 0, unit: 1 }, "start", 620.4)),
    ).toEqual([
      [0, 620],
      [620, 900],
    ]);
    expect(times(moveEdge(shared, { line: 0, unit: 0 }, "end", 2000))).toEqual([
      [0, 890],
      [890, 900],
    ]);
    const apart = line([
      [0, 400],
      [600, 900],
    ]);
    expect(times(moveEdge(apart, { line: 0, unit: 1 }, "start", 100))).toEqual([
      [0, 400],
      [400, 900],
    ]);
    expect(times(moveEdge(apart, { line: 0, unit: 0 }, "start", -50))).toEqual([
      [0, 400],
      [600, 900],
    ]);
    expect(moveEdge(apart, { line: 0, unit: 0 }, "start", -50)).toBe(apart);

    expect(
      times(moveEdge(shared, { line: 0, unit: 1 }, "start", 700, true)),
    ).toEqual([
      [0, 500],
      [700, 900],
    ]);
    expect(
      times(moveEdge(shared, { line: 0, unit: 1 }, "start", 300, true)),
    ).toEqual([
      [0, 500],
      [500, 900],
    ]);
    expect(
      times(moveEdge(shared, { line: 0, unit: 0 }, "end", 350, true)),
    ).toEqual([
      [0, 350],
      [500, 900],
    ]);
    expect(times(panUnit(shared, { line: 0, unit: 1 }, 650, true))).toEqual([
      [0, 500],
      [650, 1050],
    ]);
  });

  it("slides a syllable, stretching neighbours that share its edges", () => {
    const line = (units: [number, number][]): CreatorLine[] => [
      {
        background: false,
        opposite: false,
        units: units.map(([start, end], index) => ({
          text: `w${index}`,
          joined: false,
          start,
          end,
        })),
      },
    ];
    const times = (lines: CreatorLine[]) =>
      lines[0].units.map((unit) => [unit.start, unit.end]);
    const joined = line([
      [0, 500],
      [500, 900],
      [900, 1500],
    ]);
    expect(times(panUnit(joined, { line: 0, unit: 1 }, 650))).toEqual([
      [0, 650],
      [650, 1050],
      [1050, 1500],
    ]);
    expect(times(panUnit(joined, { line: 0, unit: 1 }, 5000))).toEqual([
      [0, 1090],
      [1090, 1490],
      [1490, 1500],
    ]);
    const apart = line([
      [0, 400],
      [600, 900],
      [1200, 1500],
    ]);
    expect(times(panUnit(apart, { line: 0, unit: 1 }, 100))).toEqual([
      [0, 400],
      [400, 700],
      [1200, 1500],
    ]);
    expect(panUnit(apart, { line: 0, unit: 1 }, 600)).toBe(apart);
  });

  it("replaces every identical word, with or without matching case", () => {
    const lines = timeAll("Hey hey you\nhey Hey");
    expect(words(replaceMatching(lines, "Hey", "Oh", true))).toEqual([
      "Oh hey you",
      "hey Oh",
    ]);
    const all = replaceMatching(lines, "Hey", "Oh", false);
    expect(words(all)).toEqual(["Oh Oh you", "Oh Oh"]);
    expect(all[0].units[1].start).toBe(lines[0].units[1].start);
    expect(words(replaceMatching(lines, "hey", "", false))).toEqual(["You"]);
  });

  it("makes a new line a background vocal when background words fill it", () => {
    const lines = insertBlankLine(parseText("Main line\n(oh yeah)"), 1);
    const one = moveWord(lines, { line: 1, unit: 1 }, { line: 2, unit: 0 });
    expect(one.map((line) => line.background)).toEqual([false, true, true]);
    const both = moveWords(
      lines,
      [
        { line: 1, unit: 0 },
        { line: 1, unit: 1 },
      ],
      { line: 2, unit: 0 },
    );
    expect(both.map((line) => line.background)).toEqual([false, true]);
    const mixed = moveWords(
      lines,
      [
        { line: 0, unit: 1 },
        { line: 1, unit: 1 },
      ],
      { line: 2, unit: 0 },
    );
    expect(mixed.at(-1)!.background).toBe(false);
    const onto = moveWord(lines, { line: 1, unit: 1 }, { line: 0, unit: 2 });
    expect(onto[0].background).toBe(false);
  });

  it("recases words moved to or from the start of a line", () => {
    const lines = parseText("Hello there friend\nNext line here");
    expect(
      words(moveWords(lines, [{ line: 0, unit: 2 }], { line: 1, unit: 0 })),
    ).toEqual(["Hello there", "Friend next line here"]);
    expect(
      words(moveWords(lines, [{ line: 1, unit: 0 }], { line: 0, unit: 3 })),
    ).toEqual(["Hello there friend next", "Line here"]);
    expect(
      words(moveWord(lines, { line: 0, unit: 2 }, { line: 1, unit: 0 })),
    ).toEqual(["Hello there", "Friend next line here"]);
    expect(
      words(moveWord(lines, { line: 1, unit: 0 }, { line: 0, unit: 3 })),
    ).toEqual(["Hello there friend next", "Line here"]);
    expect(
      words(moveWord(lines, { line: 0, unit: 0 }, { line: 0, unit: 3 })),
    ).toEqual(["There friend hello", "Next line here"]);
    const mine = parseText("Hold on\nI'm OK now");
    expect(
      words(moveWords(mine, [{ line: 1, unit: 0 }], { line: 0, unit: 2 })),
    ).toEqual(["Hold on I'm", "OK now"]);
    expect(
      words(moveWords(mine, [{ line: 1, unit: 1 }], { line: 0, unit: 0 })),
    ).toEqual(["OK hold on", "I'm now"]);
    const quiet = parseText("hello there\nnext");
    expect(
      words(moveWords(quiet, [{ line: 0, unit: 1 }], { line: 1, unit: 0 })),
    ).toEqual(["hello", "there next"]);
  });

  it("moves several picked words together in reading order", () => {
    const lines = parseText("a b|c d\ne f");
    expect(
      words(
        moveWords(
          lines,
          [
            { line: 0, unit: 2 },
            { line: 0, unit: 0 },
            { line: 0, unit: 1 },
          ],
          {
            line: 1,
            unit: 1,
          },
        ),
      ),
    ).toEqual(["d", "e a b|c f"]);
    expect(
      words(moveWords(lines, [{ line: 0, unit: 2 }], { line: 1, unit: 1 })),
    ).toEqual(["a b d", "e c f"]);
    expect(
      words(moveWords(lines, [{ line: 0, unit: 1 }], { line: 1, unit: 0 })),
    ).toEqual(["a c d", "b e f"]);
    expect(
      words(moveWords(lines, [{ line: 0, unit: 0 }], { line: 0, unit: 4 })),
    ).toEqual(["b|c d a", "e f"]);
    const gone = moveWords(
      lines,
      [
        { line: 1, unit: 0 },
        { line: 1, unit: 1 },
      ],
      {
        line: 0,
        unit: 0,
      },
    );
    expect(words(gone)).toEqual(["e f a b|c d"]);
    expect(moveWords(lines, [{ line: 0, unit: 1 }], { line: 0, unit: 2 })).toBe(
      lines,
    );
  });

  it("removes picked Space blocks, the trailing one included", () => {
    const lines = appendWords(parseText("a b c"), 0, " ");
    const next = removeSpaces(lines, [
      { line: 0, unit: 2 },
      { line: 0, unit: 3 },
    ]);
    expect(words(next)).toEqual(["a b|c"]);
    expect(next[0].spaceAfter).toBeUndefined();
    expect(removeSpaces(lines, [{ line: 0, unit: 1 }])[0].spaceAfter).toBe(
      true,
    );
  });

  it("adds a blank line that takes typed words and stays out of exports", () => {
    const lines = insertBlankLine(timeAll("one\ntwo"), 0);
    expect(lines[1].units).toEqual([]);
    expect(toLyrics(lines).lines).toHaveLength(2);
    expect(words(appendWords(lines, 1, "new"))[1]).toBe("new");
  });

  it("capitalises a new line when the lines above it are", () => {
    const capped = insertBlankLine(parseText("It's been so long"), 0);
    expect(words(appendWords(capped, 1, "live"))[1]).toBe("Live");
    const lower = insertBlankLine(parseText("it's been so long"), 0);
    expect(words(appendWords(lower, 1, "live"))[1]).toBe("live");
    const typed = appendWords(capped, 1, "live");
    expect(words(appendWords(typed, 1, " on"))[1]).toBe("Live on");
  });

  it("lights overlapping lines and words together", () => {
    const lines = parseText("whats my\n(whats my)\nnext");
    const time = (line: number, unit: number, start: number, end: number) =>
      Object.assign(lines[line].units[unit], { start, end });
    time(0, 0, 1000, 1500);
    time(0, 1, 1500, 2000);
    time(1, 0, 1030, 1520);
    time(1, 1, 1520, 2010);
    time(2, 0, 3000, 3500);
    const at = singingAt(lines, 1510);
    expect([...at.singing]).toEqual([0, 1]);
    expect([...at.live]).toEqual(["0:1", "1:0"]);
    expect(singingAt(lines, 2500).singing.size).toBe(0);
    lines[0].opposite = true;
    expect(toLyrics(lines).lines.map((line) => line.opposite)).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("deletes picked words and spaces together", () => {
    const lines = parseText("yo when are\nlast");
    expect(
      words(
        deletePicked(lines, [{ line: 0, unit: 0 }], [{ line: 0, unit: 1 }]),
      ),
    ).toEqual(["when are", "last"]);
    expect(
      words(
        deletePicked(lines, [{ line: 0, unit: 0 }], [{ line: 0, unit: 2 }]),
      ),
    ).toEqual(["when|are", "last"]);
    expect(words(deletePicked(lines, [{ line: 1, unit: 0 }], []))).toEqual([
      "yo when are",
    ]);
  });

  it("adds typed words to the end of a line", () => {
    const lines = timeAll("one");
    const next = appendWords(lines, 0, " two th|ree");
    expect(words(next)).toEqual(["one two th|ree"]);
    expect(next[0].units[0].start).toBe(lines[0].units[0].start);
    expect(words(appendWords(lines, 0, "so"))).toEqual(["one so"]);
    expect(words(appendWords(lines, 0, "|ly"))).toEqual(["one|ly"]);
    const spaced = appendWords(lines, 0, " ");
    expect(spaced[0].spaceAfter).toBe(true);
    expect(appendWords(spaced, 0, " ")).toBe(spaced);
    const word = appendWords(spaced, 0, "two");
    expect(words(word)).toEqual(["one two"]);
    expect(word[0].spaceAfter).toBeUndefined();
    expect(appendWords(lines, 0, "two ")[0].spaceAfter).toBe(true);
    expect(dropTrailingSpace(spaced, 0)[0].spaceAfter).toBeUndefined();
    expect(appendWords(lines, 0, "")).toBe(lines);
  });

  it("joins words, inserts lines and exports translations", () => {
    let lines = toggleJoin(parseText("a b"), { line: 0, unit: 1 });
    expect(words(lines)).toEqual(["a|b"]);
    lines = insertLines(timeAll("first\nlast"), 0, "mid one\n(bg)");
    expect(words(lines)).toEqual(["first", "mid one", "(bg)", "last"]);
    lines = setLineText(timeAll("hola"), 0, "translation", "hello");
    lines = setLineText(lines, 0, "romanization", "");
    expect(lines[0].romanization).toBeUndefined();
    expect(toTtml(lines, meta)).toContain(
      '<span ttm:role="x-translation">hello</span></p>',
    );
    expect(toLyrics(lines).lines[0].translation).toBe("hello");
    expect(keepTimings(lines, parseText("hola"))[0].translation).toBe("hello");
  });

  it("keeps word romanization through export, import and auto fill", () => {
    let lines = timeAll("未完 成");
    expect(lines[0].units.map((unit) => unit.text)).toEqual(["未", "完", "成"]);
    lines = setUnitRoman(lines, { line: 0, unit: 0 }, " mi ");
    lines = setUnitRoman(lines, { line: 0, unit: 1 }, "kan");
    lines = setUnitRoman(lines, { line: 0, unit: 2 }, "sei");
    expect(toLyrics(lines).lines[0].romanization).toBe("mikan sei");
    const ttml = toTtml(lines, meta);
    expect(ttml).toContain('<text for="L1"><span begin=');
    expect(ttml).toContain(">mi</span><span");
    expect(ttml).toContain(">kan</span> <span");
    expect(ttml).not.toContain("x-roman");
    expect(
      fromLyrics(toLyrics(lines))[0].units.map((unit) => unit.roman),
    ).toEqual(["mi", "kan", "sei"]);
    expect(keepTimings(lines, parseText("未完 成"))[0].units[2].roman).toBe(
      "sei",
    );

    const blank = timeAll("мир hi да");
    const request = romanizeRequest(blank);
    const result = romanizeRequest(parseText("mir hi da"));
    const filled = applyRomanized(
      setUnitRoman(blank, { line: 0, unit: 2 }, "mine"),
      request,
      result,
    );
    expect(filled[0].units.map((unit) => unit.roman)).toEqual([
      "mir",
      undefined,
      "mine",
    ]);
    const again = applyRomanized(
      filled,
      request,
      romanizeRequest(parseText("mira hi dar")),
    );
    expect(again[0].units.map((unit) => unit.roman)).toEqual([
      "mira",
      undefined,
      "mine",
    ]);
    const edited = editUnit(blank, { line: 0, unit: 0 }, "мой");
    expect(applyRomanized(edited, request, result)[0].units[0].roman).toBe(
      undefined,
    );
  });

  it("auto romanizes words in any non-Latin script", async () => {
    const lines = parseText(
      "مرحبا สวัสดี नमस्ते שלום გამარჯობა 안녕 привет hi",
    );
    const request = romanizeRequest(lines);
    const filled = applyRomanized(
      lines,
      request,
      await romanizeLyrics(request),
    );
    const readings = filled[0].units.map((unit) => unit.roman);
    expect(readings.at(-1)).toBeUndefined();
    for (const reading of readings.slice(0, -1))
      expect(reading).toMatch(/^[ -~]+$/);
  });

  it("moves lines, whole words and spaces", () => {
    const lines = parseText("a\nb\nc");
    const move = (from: number[], before: number) =>
      moveLines(lines, new Set(from), before)?.lines;
    expect(words(move([0], 3)!)).toEqual(["b", "c", "a"]);
    expect(words(move([2], 0)!)).toEqual(["c", "a", "b"]);
    expect(move([1], 2)).toBeUndefined();
    expect(words(move([0, 2], 2)!)).toEqual(["b", "a", "c"]);
    const song = parseText("one t|wo three\nfour");
    expect(
      words(moveWord(song, { line: 0, unit: 2 }, { line: 0, unit: 4 })),
    ).toEqual(["one three t|wo", "four"]);
    expect(
      words(moveWord(song, { line: 0, unit: 3 }, { line: 0, unit: 0 })),
    ).toEqual(["three one t|wo", "four"]);
    expect(
      words(moveWord(song, { line: 1, unit: 0 }, { line: 0, unit: 1 })),
    ).toEqual(["one four t|wo three"]);
    expect(moveWord(song, { line: 0, unit: 1 }, { line: 0, unit: 3 })).toBe(
      song,
    );
    expect(
      words(moveSpace(song, { line: 0, unit: 1 }, { line: 0, unit: 2 })),
    ).toEqual(["one|t wo three", "four"]);
    expect(moveSpace(song, { line: 0, unit: 1 }, { line: 0, unit: 3 })).toBe(
      song,
    );
  });
});

describe("TTML Creator word menu", () => {
  it("splits a timed word evenly and an untimed one keeps its edges", () => {
    const lines = splitUnit(timeAll("go now"), { line: 0, unit: 0 }, [
      "g",
      "o",
    ]);
    expect(
      lines[0].units.map((unit) => [
        unit.text,
        unit.joined,
        unit.start,
        unit.end,
      ]),
    ).toEqual([
      ["g", false, 1000, 1200],
      ["o", true, 1200, 1400],
      ["now", false, 1400, 1800],
    ]);
    const started = markStart(parseText("abc"), { line: 0, unit: 0 }, 50);
    expect(
      splitUnit(started, { line: 0, unit: 0 }, ["a", "bc"])[0].units.map(
        (unit) => [unit.start, unit.end],
      ),
    ).toEqual([
      [50, undefined],
      [undefined, undefined],
    ]);
  });

  it("moves the cuts of a split word without retiming the rest", () => {
    const at = { line: 0, unit: 1 };
    const lines = timeAll("beau|ti|ful day");
    const pieces = (offsets: number[]) =>
      adjustSplit(lines, at, offsets)[0].units.map((unit) => [
        unit.text,
        unit.joined,
        unit.start,
        unit.end,
      ]);
    const day = ["day", false, 2200, 2600];
    // Moved: every piece keeps its own time.
    expect(pieces([3, 6])).toEqual([
      ["bea", false, 1000, 1400],
      ["uti", true, 1400, 1800],
      ["ful", true, 1800, 2200],
      day,
    ]);
    // Added: only the piece it cuts shares its time out.
    expect(pieces([2, 4, 6])).toEqual([
      ["be", false, 1000, 1200],
      ["au", true, 1200, 1400],
      ["ti", true, 1400, 1800],
      ["ful", true, 1800, 2200],
      day,
    ]);
    // Removed: the two pieces beside it become one.
    expect(pieces([4])).toEqual([
      ["beau", false, 1000, 1400],
      ["tiful", true, 1400, 2200],
      day,
    ]);
    expect(pieces([])).toEqual([["beautiful", false, 1000, 2200], day]);
  });

  it("keeps readings when a split word is cut again", () => {
    const lines = timeAll("ko|ko|ro");
    lines[0].units = lines[0].units.map((unit, index) => ({
      ...unit,
      roman: ["ka", "ki", "ku"][index],
    }));
    const read = (offsets: number[]) =>
      adjustSplit(lines, { line: 0, unit: 0 }, offsets)[0].units.map(
        (unit) => unit.roman,
      );
    expect(read([2, 3])).toEqual(["ka", "ki", "ku"]);
    expect(read([2])).toEqual(["ka", "ki|ku"]);
  });

  it("splits every matching word, optionally ignoring case", () => {
    const lines = parseText("Baby baby BABY");
    const cut = ({ text }: { text: string }) => [text.slice(0, 2), text.slice(2)];
    expect(toText(splitMatching(lines, "baby", cut, false))).toBe(
      "Baby ba|by BABY",
    );
    expect(toText(splitMatching(lines, "baby", cut, true))).toBe(
      "Ba|by ba|by BA|BY",
    );
  });

  it("splits Japanese words per symbol, keeping small kana with their mora", () => {
    // Typed lyrics already split per symbol; imported ones arrive whole.
    const lines: CreatorLine[] = [
      {
        units: [
          { text: "引き抜くカセッ", joined: false, start: 1000, end: 1600 },
          { text: "ト", joined: true },
          { text: "hello", joined: false },
          { text: "迷路", joined: false, roman: "mei|ro" },
        ],
        background: false,
        opposite: false,
      },
    ];
    expect(hasJapanese(lines)).toBe(true);
    const split = splitJapanese(lines);
    expect(split[0].units.map((unit) => unit.text)).toEqual([
      "引", "き", "抜", "く", "カ", "セッ", "ト", "hello", "迷路",
    ]);
    expect(split[0].units[0]).toMatchObject({ start: 1000, end: 1100 });
    expect(split[0].units[6].joined).toBe(true);
    const english = parseText("hello there");
    expect(hasJapanese(english)).toBe(false);
    expect(splitJapanese(english)).toBe(english);
  });

  it("merges a syllable or word with the next one", () => {
    const lines: CreatorLine[] = [
      {
        units: [
          { text: "ba", joined: false, start: 1000, end: 1200, roman: "ba" },
          { text: "by", joined: true, start: 1200, end: 1500, roman: "bi" },
          { text: "go", joined: false, end: 1900 },
        ],
        background: false,
        opposite: false,
      },
    ];
    const syllables = mergeNext(lines, { line: 0, unit: 0 });
    expect(syllables[0].units).toEqual([
      {
        text: "baby",
        joined: false,
        start: 1000,
        end: 1500,
        roman: "ba|bi",
        romanStarts: [1200],
      },
      { text: "go", joined: false, end: 1900 },
    ]);
    const words = mergeNext(syllables, { line: 0, unit: 0 });
    expect(words[0].units).toEqual([
      {
        text: "baby go",
        joined: false,
        start: 1000,
        end: 1900,
        roman: "ba|bi",
        romanStarts: [1200],
      },
    ]);
    expect(mergeNext(words, { line: 0, unit: 0 })).toBe(words);
  });

  it("splits every whole word and leaves split words alone", () => {
    const lines = parseText("hello ba|by go\nwonder");
    const learned = { hello: [2], wonder: [2] };
    expect(toText(splitAllWords(lines, learned))).toBe(
      "he|llo ba|by go\nwo|nder",
    );
    const whole = parseText("go to");
    expect(splitAllWords(whole, learned)).toBe(whole);
  });

  it("moves words to a new line and duplicates lines", () => {
    const lines = parseText("(one two|x three)");
    expect(toText(breakLine(lines, { line: 0, unit: 1 }, false))).toBe(
      "(one)\n(two|x three)",
    );
    expect(toText(breakLine(lines, { line: 0, unit: 3 }, true))).toBe(
      "(one two|x)\n(three)",
    );
    expect(breakLine(lines, { line: 0, unit: 0 }, false)).toBe(lines);
    const song = parseText("Hello there my friend\nNext line");
    expect(toText(breakLine(song, { line: 0, unit: 2 }, false))).toBe(
      "Hello there\nMy friend\nNext line",
    );
    expect(toText(breakLine(song, { line: 0, unit: 0 }, true))).toBe(
      "There my friend\nHello\nNext line",
    );
    const picks = [
      { line: 0, unit: 1 },
      { line: 0, unit: 3 },
    ];
    expect(toText(breakLine(song, { line: 0, unit: 3 }, true, picks))).toBe(
      "Hello my\nThere friend\nNext line",
    );
    expect(toText(breakLine(song, { line: 0, unit: 3 }, false, picks))).toBe(
      "Hello\nThere my friend\nNext line",
    );
    expect(
      toText(
        breakLine(song, { line: 0, unit: 1 }, true, [
          { line: 0, unit: 0 },
          { line: 0, unit: 1 },
          { line: 1, unit: 0 },
        ]),
      ),
    ).toBe("My friend\nHello there next\nLine");
    const blank = insertBlankLine(song, 1);
    expect(
      toText(moveWords(blank, [{ line: 0, unit: 3 }], { line: 2, unit: 0 })),
    ).toBe("Hello there my\nNext line\nFriend");
    expect(
      toText(moveWord(blank, { line: 0, unit: 3 }, { line: 2, unit: 0 })),
    ).toBe("Hello there my\nNext line\nFriend");
    expect(
      toText(breakLine(parseText("hey you"), { line: 0, unit: 1 }, false)),
    ).toBe("hey\nyou");
    expect(toText(duplicateLine(parseText("a\nb"), 0))).toBe("a\na\nb");
  });

  it("splits typed repeated sounds into joined syllables", () => {
    const [line] = parseText("Ooh-ooh-ooh yeah");
    expect(line.units.map((unit) => [unit.text, unit.joined])).toEqual([
      ["Ooh-", false],
      ["ooh-", true],
      ["ooh", true],
      ["yeah", false],
    ]);
    expect(toText([line])).toBe("Ooh-|ooh-|ooh yeah");
  });

  it("drops a word between syllables as a syllable of that word", () => {
    const lines = parseText("Eigh-|eigh-|eighty oh in");
    expect(
      toText(moveWord(lines, { line: 0, unit: 3 }, { line: 0, unit: 1 })),
    ).toBe("Eigh-|oh|eigh-|eighty in");
    expect(
      toText(moveWord(lines, { line: 0, unit: 3 }, { line: 0, unit: 0 })),
    ).toBe("Oh eigh-|eigh-|eighty in");
    expect(
      toText(moveWords(lines, [{ line: 0, unit: 4 }], { line: 0, unit: 2 })),
    ).toBe("Eigh-|eigh-|in|eighty oh");
  });

  it("joins words saved with a space after a hyphen", () => {
    const old: CreatorLine[] = [
      {
        background: false,
        opposite: false,
        units: ["Ooh-", "ooh-", "ooh", "yeah"].map((text) => ({
          text,
          joined: false,
          start: 1,
          end: 2,
        })),
      },
    ];
    const fixed = joinHyphenated(old);
    expect(toText(fixed)).toBe("Ooh-|ooh-|ooh yeah");
    expect(fixed[0].units[1].start).toBe(1);
    expect(joinHyphenated(fixed)).toBe(fixed);
  });

  it("runs a word left open with a hyphen into the next", () => {
    expect(toText(parseText("eigh- eighty, ooh - yeah"))).toBe(
      "eigh-|eighty, ooh - yeah",
    );
    const typed = appendWords(parseText("Eigh-"), 0, "eighty");
    expect(toText(typed)).toBe("Eigh-|eighty");
    expect(toText(appendWords(typed, 0, "now"))).toBe("Eigh-|eighty now");
  });

  it("keeps a duplicated line apart from its original", () => {
    const copied = duplicateLine(parseText("one two three"), 0);
    const words = [
      { line: 1, unit: 0 },
      { line: 1, unit: 1 },
    ];
    expect(toText(deletePicked(copied, words, []))).toBe(
      "one two three\nthree",
    );
    expect(toText(moveWords(copied, words, { line: 0, unit: 0 }))).toBe(
      "one two one two three\nthree",
    );
  });
});

describe("TTML Creator metadata", () => {
  it("starts from the song and the remembered author", () => {
    const entries = defaultMetadata({ ...meta, songwriters: ["W"] }, [
      { key: "ttmlAuthorGithubLogin", values: ["someone"] },
      { key: "isrc", values: ["ignored"] },
    ]);
    const values = (key: string) =>
      entries.find((entry) => entry.key === key)?.values;
    expect(values("musicName")).toEqual(["Song & <Co>"]);
    expect(values("artists")).toEqual(["A", "B"]);
    expect(values("songwriters")).toEqual(["W"]);
    expect(values("ttmlAuthorGithubLogin")).toEqual(["someone"]);
    expect(values("isrc")).toEqual([]);
  });

  it("exports every filled value, custom keys and songwriters", () => {
    const ttml = toTtml(
      timeAll("Hi"),
      { ...meta, songwriters: ["Ann", "Bo"] },
      [
        { key: "musicName", values: ["Song", "曲", " ", "Song"] },
        { key: "isrc", values: ["USUM71703861", "GBUM71703861"] },
        { key: "qqMusicId", values: [""] },
        { key: "songwriters", values: ["Bo", "Cy"] },
        { key: "custom", values: ['x"y'] },
        { key: "spotifyId", values: ["edited"] },
        { key: "album", values: ["edited"] },
      ],
    );
    expect(ttml).not.toContain("edited");
    expect(ttml).toContain('<amll:meta key="spotifyId" value="abc"/>');
    expect(ttml).toContain(
      '<amll:meta key="musicName" value="Song"/><amll:meta key="musicName" value="曲"/><amll:meta key="isrc" value="USUM71703861"/><amll:meta key="isrc" value="GBUM71703861"/><amll:meta key="custom" value="x&quot;y"/>',
    );
    expect(ttml).not.toContain("qqMusicId");
    expect(ttml).not.toContain('key="artists"');
    expect(ttml).toContain(
      "<songwriters><songwriter>Bo</songwriter><songwriter>Cy</songwriter></songwriters>",
    );
  });

  it("fills songwriters from credits once, keeping a cleared row cleared", () => {
    const credited = { ...meta, songwriters: ["Ann"] };
    const filledIn = withSongwriters(
      [
        { key: "musicName", values: [] },
        { key: "artists", values: [] },
        { key: "isrc", values: [] },
      ],
      credited,
    );
    expect(filledIn.map((entry) => entry.key)).toEqual([
      "musicName",
      "artists",
      "songwriters",
      "isrc",
    ]);
    expect(filledIn[2].values).toEqual(["Ann"]);
    const cleared = [{ key: "songwriters", values: [] }];
    expect(withSongwriters(cleared, credited)).toBe(cleared);
    expect(withSongwriters([], meta)).toEqual([]);
  });

  it("fills release details around what the person wrote or cleared", () => {
    const release = [
      { key: "isrc", values: ["USUM71703861"] },
      { key: "label", values: ["Label"] },
      { key: "upc", values: ["1"] },
    ];
    expect(
      withRelease(
        [
          { key: "isrc", values: [] },
          { key: "label", values: ["Mine"] },
          { key: "upc", values: [], cleared: true },
        ],
        release,
      ),
    ).toEqual([
      release[0],
      { key: "label", values: ["Mine"] },
      { key: "upc", values: [], cleared: true },
    ]);
    expect(withRelease([], release)).toEqual(release);
  });

  it("flags values the AMLL TTML DB would reject", () => {
    expect(metaProblem("isrc", "USUM71703861")).toBeNull();
    expect(metaProblem("isrc", "usum7170")).not.toBeNull();
    expect(metaProblem("appleMusicId", "1440841766")).toBeNull();
    expect(metaProblem("appleMusicId", "album/1440841766")).not.toBeNull();
    expect(metaProblem("ttmlAuthorGithubLogin", "bad name")).not.toBeNull();
    expect(metaProblem("anything", "")).toBeNull();
  });
});

describe("TTML Creator line selection", () => {
  it("preserves early timestamps and syllable timings when moving between review clocks", () => {
    const [line] = parseText("word");
    const lines = [{
      ...line,
      units: [{ ...line.units[0], start: 200, end: 1000, romanStarts: [400, null] }],
    }];
    const picked = new Set([0]);
    const shifted = shiftLines(lines, picked, -500, false);
    expect(shifted[0].units[0]).toMatchObject({
      start: -300,
      end: 500,
      romanStarts: [-100, null],
    });
    expect(shiftLines(shifted, picked, 500)).toEqual(lines);
  });

  it("changes only the selected lines", () => {
    const lines = timeAll(["one", "two", "three"].join("\n"));
    const picked = new Set([0, 2]);
    expect(
      setLineFlag(lines, picked, "background", true).map((l) => l.background),
    ).toEqual([true, false, true]);
    const shifted = shiftLines(lines, picked, -1500);
    expect(shifted[0].units[0]).toMatchObject({ start: 0, end: 0 });
    expect(shifted[1].units[0].start).toBe(lines[1].units[0].start);
    expect(shifted[2].units[0].start).toBe(lines[2].units[0].start! - 1500);
    const cleared = clearLines(lines, picked);
    expect(cleared[0].units[0].start).toBeUndefined();
    expect(cleared[1].units[0].start).toBeDefined();
    expect(removeLines(lines, picked)).toEqual([lines[1]]);
  });
});

describe("words the source timed together", () => {
  const timed = (text: string, end: number, extra = {}): CreatorLine[] => [
    {
      units: [{ text, joined: false, start: 0, end, ...extra }],
      background: false,
      opposite: false,
    },
  ];

  it("separates them before splitting syllables", () => {
    const [line] = splitAllWords(timed("so good", 800, { sungBy: "Ann" }), {});
    expect(line.units).toEqual([
      { text: "so", joined: false, start: 0, end: 400, sungBy: "Ann" },
      { text: "good", joined: false, start: 400, end: 800, sungBy: "Ann" },
    ]);
  });

  it("leaves readings, loose symbols and very short times alone", () => {
    for (const lines of [
      timed("so good", 800, { roman: "so gud" }),
      timed("so -", 800),
      timed("so good", 1),
    ])
      expect(splitAllWords(lines, {})).toBe(lines);
  });
});

describe("TTML Creator deleting", () => {
  it("passes a line's capital to the word that opens it next", () => {
    const first = { line: 0, unit: 0 };
    const after = (text: string) => [
      toText(editUnit(parseText(text), first, "")),
      toText(deletePicked(parseText(text), [first], [])),
    ];
    expect(after("And then we go")).toEqual(["Then we go", "Then we go"]);
    expect(after("and then")).toEqual(["then", "then"]);
    const [, middle] = [0, 1].map((unit) =>
      toText(editUnit(parseText("And then we"), { line: 0, unit }, "")),
    );
    expect(middle).toBe("And we");
  });

  it("lets the next syllable start the word when the first one goes", () => {
    const lines = parseText("go ev|er");
    const units = editUnit(lines, { line: 0, unit: 1 }, "")[0].units;
    expect(units.map((unit) => [unit.text, unit.joined])).toEqual([
      ["go", false],
      ["er", false],
    ]);
    const middle = editUnit(parseText("a|b|c"), { line: 0, unit: 1 }, "")[0];
    expect(middle.units.map((unit) => [unit.text, unit.joined])).toEqual([
      ["a", false],
      ["c", true],
    ]);
  });
});

describe("geniusBackgrounds", () => {
  it("moves bracketed backing vocals to background lines, split at ;", () => {
    expect(
      geniusBackgrounds(
        "Who am I? (I'm a star; I'm a star)\n(Oh; oh)\nI (yeah) want it, (now)",
      ),
    ).toBe(
      "Who am I?\n(I'm a star)\n(I'm a star)\n(Oh)\n(oh)\nI want it,\n(yeah)\n(now)",
    );
  });

  it("keeps plain, unbalanced and nested lines intact", () => {
    expect(geniusBackgrounds("Just words\nOpen (bracket")).toBe(
      "Just words\nOpen (bracket",
    );
    expect(geniusBackgrounds("Hey (la (la) la)")).toBe("Hey\n(la (la) la)");
  });

  it("keeps the second singer on both", () => {
    expect(geniusBackgrounds("v2: Go (go)")).toBe("v2: Go\nv2: (go)");
    expect(parseText(geniusBackgrounds("Go (a; b)"))).toMatchObject([
      { background: false },
      { background: true, units: [{ text: "a" }] },
      { background: true, units: [{ text: "b" }] },
    ]);
  });
});

describe("voices in a section that names several singers", () => {
  const unit = (text: string, start: number) => ({
    text,
    joined: false,
    start,
    end: start + 500,
  });
  const lines: CreatorLine[] = [
    {
      units: [unit("Okay", 0), unit("go", 500)],
      background: false,
      opposite: false,
      part: "Chorus",
      singer: "The Kid LAROI & Juice WRLD",
    },
    {
      units: [unit("Go", 1000)],
      background: true,
      opposite: false,
    },
  ];

  it("writes a voice per artist on lines, words and backing vocals", async () => {
    const { setLineVoice, setUnitVoice, toTtml } =
      await import("./ttml-creator-model");
    let next = setLineVoice(lines, [1], "Juice WRLD");
    next = setUnitVoice(next, [{ line: 0, unit: 1 }], "Juice WRLD");
    const ttml = toTtml(next, { name: "GO", artists: [], album: "" } as never);
    // Voices are Lyssna's own detail; other readers see one lead side.
    expect(ttml).toContain(
      '<p begin="00:00.000" end="00:01.500" ttm:agent="v1" lyssna:voice="',
    );
    expect(ttml).toContain('lyssna:voice="Juice WRLD">go</span>');
    expect(ttml).toContain(
      '<span ttm:role="x-bg" begin="00:01.000" end="00:01.500" lyssna:voice="Juice WRLD">',
    );
    expect(ttml).not.toContain('ttm:agent="v2"');
    expect(ttml).not.toContain("ttm:name");
  });

  it("names the first singer's backing vocal under another's line", () => {
    const [lead, backing] = lines;
    const sung = [
      { ...lead, sungBy: "Juice WRLD" },
      {
        ...backing,
        units: [unit("Go", 1000), { ...unit("on", 1500), sungBy: "Juice WRLD" }],
      },
    ];
    const ttml = toTtml(sung, meta);
    expect(ttml).toContain(
      '<span ttm:role="x-bg" begin="00:01.000" end="00:02.000" lyssna:voice="The Kid LAROI">',
    );
    expect(ttml).toContain('lyssna:voice="Juice WRLD">on</span>');
    const both = toTtml([sung[0], { ...backing, sungBy: "Juice WRLD" }], meta);
    expect(both.match(/lyssna:voice=/g)).toHaveLength(1);
  });

  it("sings lines and words together without listing the group", async () => {
    const {
      TOGETHER,
      lineVoice,
      setLineVoice,
      setUnitVoice,
      toLyrics,
      toTtml,
      togetherVoice,
      unitVoice,
    } = await import("./ttml-creator-model");
    const together = togetherVoice(lines, 1)!;
    expect(together).toBe("The Kid LAROI & Juice WRLD");
    let next = setLineVoice(lines, [1], together);
    next = setUnitVoice(next, [{ line: 0, unit: 1 }], together);
    expect(next[0].singer).toBe("The Kid LAROI & Juice WRLD");
    expect(lineVoice(next, 1)).toBe(TOGETHER);
    expect(unitVoice(next, { line: 0, unit: 1 })).toBe(TOGETHER);
    const shown = toLyrics(next);
    expect(shown.lines[1].sung_by).toBe("together");
    expect(shown.lines[0].words[1].sung_by).toBe("together");
    const ttml = toTtml(next, { name: "GO", artists: [], album: "" } as never);
    expect(ttml).toContain(
      'lyssna:voice="The Kid LAROI &amp; Juice WRLD">go</span>',
    );
    expect(
      togetherVoice(
        [{ ...lines[0], singer: "The Kid LAROI, Juice WRLD, The Kid LAROI & Juice WRLD" }],
        0,
      ),
    ).toBeUndefined();
  });

});

describe("canSeed", () => {
  const lyrics = (source: string, credited = false) =>
    ({
      source,
      synced: true,
      instrumental: false,
      lines: [],
      ...(credited
        ? {
            source_credit: {
              text: "Lyrics provided by Apple Music via Lyssna",
              url: "https://lyssna.org",
            },
          }
        : {}),
    }) as unknown as Parameters<typeof canSeed>[0];

  it("lets Apple Music through Lyssna start a draft", () => {
    expect(canSeed(lyrics("apple_music", true))).toBe(true);
  });

  it("keeps other Apple Music and Unison out", () => {
    expect(canSeed(lyrics("apple_music"))).toBe(false);
    expect(canSeed(lyrics("aml"))).toBe(false);
    expect(canSeed(lyrics("Unison"))).toBe(false);
    expect(canSeed(lyrics("Unison", true))).toBe(false);
  });
});

describe("predictive word after pause", () => {
  const timedFirst = () => {
    const lines = parseText("one two\nthree");
    lines[0].units[0] = { ...lines[0].units[0], start: 1000, end: 1400 };
    return lines;
  };

  it("starts a word up to 50 ms before a tap that follows a pause", () => {
    const lines = markStart(timedFirst(), { line: 0, unit: 1 }, 2000, true);
    expect(lines[0].units[1].start).toBe(1950);
  });

  it("never starts before the voice's previous word ends", () => {
    const lines = markStart(timedFirst(), { line: 0, unit: 1 }, 1420, true);
    expect(lines[0].units[1].start).toBe(1400);
  });

  it("keeps the tap while the voice is still singing", () => {
    const lines = timedFirst();
    delete lines[0].units[0].end;
    const started = markStart(lines, { line: 0, unit: 1 }, 2000, true);
    expect(started[0].units[1].start).toBe(2000);
  });

  it("keeps the tap when turned off", () => {
    const lines = markStart(timedFirst(), { line: 0, unit: 1 }, 2000);
    expect(lines[0].units[1].start).toBe(2000);
  });

  it("ignores other voices", () => {
    const lines = timedFirst();
    lines[1].opposite = true;
    lines[1].units[0] = { ...lines[1].units[0], start: 1900, end: 1990 };
    const started = markStart(lines, { line: 0, unit: 1 }, 2000, true);
    expect(started[0].units[1].start).toBe(1950);
  });
});

describe("typed word spacing", () => {
  it("splits a hyphenated word from the syllable after it", () => {
    const lines = joinHyphenated(parseText("eigh- teen"));
    expect(lines[0].units[1].joined).toBe(true);
    const edited = editUnit(lines, { line: 0, unit: 0 }, "eigh- ");
    expect(edited[0].units[1]).toMatchObject({
      joined: false,
      explicitSpace: true,
    });
    expect(joinHyphenated(edited)[0].units[1].joined).toBe(false);
  });

  it("splits joined syllables at a typed space", () => {
    const lines = parseText("hel|lo");
    const edited = editUnit(lines, { line: 0, unit: 0 }, "hel ");
    expect(edited[0].units.map((unit) => unit.joined)).toEqual([false, false]);
  });

  it("keeps a space typed after the last word", () => {
    const edited = editUnit(parseText("hello"), { line: 0, unit: 0 }, "hello ");
    expect(edited[0].spaceAfter).toBe(true);
  });

  it("keeps a space typed before words added after a hyphen", () => {
    const lines = appendWords(parseText("eigh-"), 0, " ");
    const added = appendWords(lines, 0, "teen");
    expect(added[0].units[1]).toMatchObject({
      joined: false,
      explicitSpace: true,
    });
  });

  it("leaves an unchanged word alone", () => {
    const lines = parseText("hello there");
    expect(editUnit(lines, { line: 0, unit: 0 }, "hello")).toBe(lines);
  });
});

describe("dragging lines into sections", () => {
  const song = () => parseText("[Verse]\none\nfour\n[Chorus]\ntwo");
  const summary = (lines: CreatorLine[]) =>
    lines.map((line) => [line.units[0]?.text, line.part]);

  it("joins a section, taking over its heading", () => {
    const moved = moveLines(song(), new Set([1]), 2, true)!;
    expect(summary(moved.lines)).toEqual([
      ["one", "Verse"],
      ["four", "Chorus"],
      ["two", undefined],
    ]);
  });

  it("moves a heading on its own", () => {
    const moved = (from: number, before: number) =>
      summary(moveSectionHeading(song(), from, before)!.lines);
    expect(moved(0, 1)).toEqual([
      ["one", undefined],
      ["four", "Verse"],
      ["two", "Chorus"],
    ]);
    // In front of another heading, or at the end, it waits on an empty line.
    expect(moved(0, 2)).toEqual([
      ["one", undefined],
      ["four", undefined],
      [undefined, "Verse"],
      ["two", "Chorus"],
    ]);
    expect(moved(2, 3).at(-1)).toEqual([undefined, "Chorus"]);
    expect(moveSectionHeading(song(), 0, 0)).toBeUndefined();
    expect(moveSectionHeading(song(), 1, 0)).toBeUndefined();
  });

  it("takes back a heading from its empty line", () => {
    const waiting = moveSectionHeading(song(), 0, 2)!;
    const back = moveSectionHeading(waiting.lines, 2, 0)!;
    expect(back.lines).toEqual(song());
    expect(back.positions[3]).toBe(2);
  });

  it("keeps named singers when a heading moves off their line", () => {
    const lines = parseText("[Verse: A]\none\n[Chorus: B & C]\ntwo\nfour");
    lines[1].sungBy = "C";
    const { lines: next } = moveSectionHeading(lines, 1, 2)!;
    expect(next[0].singer).toContain("C");
    expect(next[1].sungBy).toBe("C");
    expect(next[2].singer).toBe(lines[1].singer);
  });

  it("moves a one-line section whole", () => {
    const moved = moveLines(song(), new Set([2]), 0, false, new Set([2]))!;
    expect(summary(moved.lines)).toEqual([
      ["two", "Chorus"],
      ["one", "Verse"],
      ["four", undefined],
    ]);
  });

  it("drops above a heading without joining", () => {
    const lines = parseText("[Verse]\none\n[Chorus]\ntwo\nfour");
    const moved = moveLines(lines, new Set([2]), 1)!;
    expect(summary(moved.lines)).toEqual([
      ["one", "Verse"],
      ["four", undefined],
      ["two", "Chorus"],
    ]);
  });

  it("won't join when a whole section moves", () => {
    expect(moveLines(song(), new Set([0, 1]), 2, true)).toBeUndefined();
  });

  it("leaves a heading behind when its first line moves alone", () => {
    const joined = moveLines(song(), new Set([0]), 2, true)!;
    expect(summary(joined.lines)).toEqual([
      ["four", "Verse"],
      ["one", "Chorus"],
      ["two", undefined],
    ]);
    const alone = moveLines(song(), new Set([2]), 0)!;
    expect(summary(alone.lines)).toEqual([
      ["two", undefined],
      ["one", "Verse"],
      ["four", undefined],
      [undefined, "Chorus"],
    ]);
    expect(alone.order).toEqual([2, 0, 1, -1]);
    expect(alone.start).toBe(0);
  });

  it("counts an empty heading left above where the lines land", () => {
    const lines = parseText("[Verse]\none\n[Chorus]\ntwo\nfour");
    const moved = moveLines(lines, new Set([0]), 3)!;
    expect(summary(moved.lines)).toEqual([
      [undefined, "Verse"],
      ["two", "Chorus"],
      ["four", undefined],
      ["one", undefined],
    ]);
    expect(moved.start).toBe(3);
  });

  it("moves whole sections with their headings", () => {
    const moved = moveLines(song(), new Set([0, 1]), 3)!;
    expect(summary(moved.lines)).toEqual([
      ["two", "Chorus"],
      ["one", "Verse"],
      ["four", undefined],
    ]);
  });

  it("keeps who sings a line that changes section", () => {
    const lines = parseText("[Verse: Ann]\none\nfour\n[Chorus: Bob]\ntwo");
    const moved = moveLines(lines, new Set([1]), 3)!;
    const at = moved.lines.findIndex((line) => line.units[0]?.text === "four");
    expect(lineSinger(moved.lines, at)).toBe("Ann");
    expect(
      lineSinger(
        moved.lines,
        moved.lines.findIndex((line) => line.units[0]?.text === "two"),
      ),
    ).toBe("Bob");
    expect(moved.lines.find((line) => line.part === "Chorus")?.singer).toBe(
      "Bob & Ann",
    );
  });

  it("keeps a word's own singer across sections", () => {
    const lines = setUnitVoice(
      parseText("[Verse: Ann & Bob]\none two\n[Chorus: Cat]\nfour"),
      [{ line: 0, unit: 1 }],
      "Bob",
    );
    const moved = moveLines(lines, new Set([0]), 2)!;
    const at = moved.lines.findIndex((line) => line.units.length === 2);
    expect(lineSinger(moved.lines, at)).toBe("Ann");
    expect(unitSinger(moved.lines, { line: at, unit: 1 })).toBe("Bob");
  });
});

describe("section headings survive edits", () => {
  const song = () => parseText("[Verse: Ann]\none\nfour\n[Chorus]\ntwo");
  const heads = (lines: CreatorLine[]) =>
    lines.map((line) => [line.units[0]?.text, line.part, line.singer]);

  it("moves to the next line when the first is deleted", () => {
    expect(heads(removeLine(song(), 0))).toEqual([
      ["four", "Verse", "Ann"],
      ["two", "Chorus", undefined],
    ]);
    expect(
      heads(deletePicked(song(), [{ line: 0, unit: 0 }], [])),
    ).toEqual(heads(removeLine(song(), 0)));
    expect(heads(editUnit(song(), { line: 0, unit: 0 }, ""))).toEqual(
      heads(removeLine(song(), 0)),
    );
  });

  it("stays on an empty line when its only line goes, and can go too", () => {
    const emptied = removeLine(song(), 2);
    expect(heads(emptied).at(-1)).toEqual([undefined, "Chorus", undefined]);
    expect(heads(removeLine(emptied, 2))).toEqual([
      ["one", "Verse", "Ann"],
      ["four", undefined, undefined],
    ]);
  });

  it("goes with a section deleted whole", () => {
    expect(heads(removeLines(song(), new Set([0, 1])))).toEqual([
      ["two", "Chorus", undefined],
    ]);
    expect(removeLines(song(), new Set([0, 1, 2]))).toEqual([]);
  });

  it("stays when words are dragged out of its only line", () => {
    const moved = moveWord(song(), { line: 2, unit: 0 }, { line: 0, unit: 1 });
    expect(heads(moved).at(-1)).toEqual([undefined, "Chorus", undefined]);
  });

  it("isn't copied with a duplicated line", () => {
    expect(heads(duplicateLine(song(), 0)).slice(0, 2)).toEqual([
      ["one", "Verse", "Ann"],
      ["one", undefined, undefined],
    ]);
  });

  it("survives editing as text", () => {
    const text = toText(removeLine(song(), 2));
    expect(heads(parseText(text)).at(-1)).toEqual([
      undefined,
      "Chorus",
      undefined,
    ]);
  });
});

describe("word edits keep what belongs to the word", () => {
  const unit = {
    text: "hello",
    joined: false,
    explicitSpace: true,
    start: 0,
    end: 100,
    roman: "he|llo",
    romanStarts: [50],
    sungBy: "Ann",
  };
  const lines = (): CreatorLine[] => [
    { units: [{ ...unit }], background: false, opposite: false },
  ];

  it("keeps the reading and singer through a punctuation edit", () => {
    expect(editUnit(lines(), { line: 0, unit: 0 }, "hello,")[0].units).toEqual([
      { ...unit, text: "hello," },
    ]);
    expect(
      editUnit(lines(), { line: 0, unit: 0 }, "hallo")[0].units[0].roman,
    ).toBeUndefined();
  });

  it("keeps the singer and typed space through a split", () => {
    const [first, second] = splitUnit(lines(), { line: 0, unit: 0 }, [
      "hel",
      "lo",
    ])[0].units;
    expect(first).toMatchObject({ sungBy: "Ann", explicitSpace: true });
    expect(second).toMatchObject({ sungBy: "Ann", joined: true });
    expect(second.explicitSpace).toBeUndefined();
  });
});

describe("spaces between timed words", () => {
  const joined = (...texts: string[]) =>
    fromLyrics({
      source: "x",
      synced: true,
      instrumental: false,
      lines: [
        {
          text: texts.join("").trim(),
          start_ms: 0,
          end_ms: 1000,
          words: texts.map((text, index) => ({
            text,
            start_ms: index * 100,
            end_ms: index * 100 + 100,
          })),
          background: false,
          opposite: false,
          translation: "",
          romanization: "",
        },
      ],
    } as Lyrics)[0].units.map((each) => `${each.joined ? "|" : " "}${each.text}`);

  it("reads one before, after or between the words", () => {
    expect(joined("Hello", " world")).toEqual([" Hello", " world"]);
    expect(joined("Hello ", "world")).toEqual([" Hello", " world"]);
    expect(joined("Hello", " ", "world")).toEqual([" Hello", " world"]);
    expect(joined("Hel", "lo ", "world")).toEqual([" Hel", "|lo", " world"]);
  });
});

describe("line-synced drafts", () => {
  const lineSynced = (): Lyrics => ({
    source: "x",
    instrumental: false,
    synced: true,
    lines: [
      {
        start_ms: 2000,
        end_ms: 3500,
        text: "line synced words",
        translation: "",
        romanization: "",
        background: false,
        opposite: false,
        words: [],
      },
    ],
  });

  it("counts and exports a line-synced line as timed", () => {
    const lines = fromLyrics(lineSynced());
    expect(progress(lines)).toEqual({
      done: 1,
      total: 1,
      lineTimed: 1,
      linesDone: 1,
      linesTotal: 1,
    });
    expect(problems(lines)).toEqual([]);
    const shown = toLyrics(lines).lines[0];
    expect(shown).toMatchObject({
      start_ms: 2000,
      end_ms: 3500,
      text: "line synced words",
      words: [],
    });
    const ttml = toTtml(lines, { name: "Song", artists: ["Someone"] });
    expect(ttml).toContain('itunes:timing="Line"');
    expect(ttml).toContain(
      '<p begin="00:02.000" end="00:03.500" ttm:agent="v1" itunes:key="L1">line synced words</p>',
    );
  });

  it("times whole lines by tapping", () => {
    let lines = parseText("one two\n\nthree four\nfive");
    let at = { line: 0, unit: 0 };
    const tap = (action: "start" | "next" | "end", time: number) => {
      const result = markLine(lines, at, action, time);
      lines = result.lines;
      at = result.cursor;
    };
    const times = () =>
      lines
        .filter((line) => line.units.length)
        .map((line) => line.lineTiming);
    const untouched = lines;
    tap("end", 500);
    expect(lines).toBe(untouched);
    tap("start", 1000);
    expect(times()[0]).toEqual({ start: 1000 });
    expect(lineSpan(lines[0])).toEqual({ start: 1000, end: 1000 });
    expect(shiftLines(lines, new Set([0]), 500)[0].lineTiming).toEqual({
      start: 1500,
    });
    expect(detectLineSync(lines)).toBe(true);
    tap("next", 2000);
    tap("end", 3000);
    expect(times()).toEqual([
      { start: 1000, end: 2000 },
      { start: 2000, end: 3000 },
      undefined,
    ]);
    expect(lines[at.line].units[0].text).toBe("five");
    expect(problems(lines, true)).toContain("1 of 3 lines has no timing yet.");
    const worded = lines.map((line) => ({
      ...line,
      units: line.units.map((unit) => ({ ...unit, start: 100, end: 200 })),
    }));
    expect(detectLineSync(worded)).toBe(false);
    expect(markLine(worded, at, "start", 4000).lines).toBe(worded);
  });

  it("drags a whole line and its edges within the song", () => {
    const lines = fromLyrics(lineSynced());
    const drag = (edge: "start" | "end" | "word", time: number) =>
      moveLineTiming(lines, 0, edge, time, 5000)[0].lineTiming;
    expect(drag("start", 1200)).toEqual({ start: 1200, end: 3500 });
    expect(drag("end", 9000)).toEqual({ start: 2000, end: 5000 });
    expect(drag("word", 4800)).toEqual({ start: 3500, end: 5000 });
    expect(drag("start", 4000)!.start).toBeLessThan(3500);
  });

  it("moves and clears a line's own time", () => {
    const lines = fromLyrics(lineSynced());
    expect(shiftLines(lines, new Set([0]), 500)[0].lineTiming).toEqual({
      start: 2500,
      end: 4000,
    });
    expect(clearLines(lines, new Set([0]))[0].lineTiming).toBeUndefined();
    expect(clearAll(lines)[0].lineTiming).toBeUndefined();
  });

  it("switches to word timing once every word is timed", () => {
    let lines = fromLyrics(lineSynced());
    lines = lines.map((line) => ({
      ...line,
      units: line.units.map((unit, index) => ({
        ...unit,
        start: 2000 + index * 500,
        end: 2500 + index * 500,
      })),
    }));
    expect(lineSpan(lines[0])).toEqual({ start: 2000, end: 3500 });
    expect(progress(lines)).toMatchObject({ done: 3, total: 3, lineTimed: 0 });
    expect(toTtml(lines, { name: "Song", artists: [] })).toContain(
      'itunes:timing="Word"',
    );
  });
});

describe("TTML line order", () => {
  it("starts a draft in the file's order, not time order", () => {
    const line = (text: string, start_ms: number, ttml_index: number) => ({
      start_ms,
      end_ms: start_ms + 500,
      text,
      translation: "",
      romanization: "",
      background: false,
      opposite: false,
      words: [{ start_ms, end_ms: start_ms + 500, text }],
      ttml_index,
    });
    const lines = fromLyrics({
      source: "Local TTML",
      instrumental: false,
      synced: true,
      lines: [line("second", 1000, 1), line("first", 2000, 0)],
    });
    expect(lines.map((each) => each.units[0].text)).toEqual([
      "first",
      "second",
    ]);
  });
});

describe("assigning artists from lines and words", () => {
  it("adds an artist to a single-singer section and updates the line voice", () => {
    let lines = parseText("Chasing highs\nI'm out my mind\nAt a rave");
    lines = setSection(lines, 0, "Verse");
    lines = setSectionSinger(lines, 0, "Ian Asher");

    const solo = assignLineArtist(lines, [0], "D A N N Y", false);
    expect(solo[0].singer).toBe("Ian Asher & D A N N Y");
    expect(solo[0].sungBy).toBe("D A N N Y");
    expect(solo[1].sungBy).toBeUndefined();
    expect(lineVoice(solo, 0)).toBe(1);
    expect(lineVoice(solo, 1)).toBe(0);

    const together = assignLineArtist(lines, [0], "D A N N Y", true);
    expect(together[0].singer).toBe("Ian Asher & D A N N Y");
    expect(together[0].sungBy).toBe("Ian Asher & D A N N Y");
    expect(lineVoice(together, 0)).toBe(TOGETHER);
    expect(lineVoice(together, 1)).toBe(0);
  });

  it("preserves existing together lines when adding a third artist", () => {
    let lines = parseText("You took my breath\nFell in love\nI lost my sight");
    lines = setSection(lines, 0, "Refrain");
    lines = setSectionSinger(lines, 0, "Ian Asher & D A N N Y");
    lines = assignLineArtist(lines, [0, 1], "Ian Asher & D A N N Y", false);
    expect(lineVoice(lines, 0)).toBe(TOGETHER);

    const withThird = assignLineArtist(lines, [2], "ZVC", false);
    expect(withThird[0].singer).toBe(
      "Ian Asher, D A N N Y, ZVC, Ian Asher & D A N N Y,",
    );
    expect(withThird[0].sungBy).toBe("Ian Asher & D A N N Y");
    expect(lineVoice(withThird, 0)).toBe(3);
    expect(withThird[2].sungBy).toBe("ZVC");
    expect(lineVoice(withThird, 2)).toBe(2);
  });

  it("assigns a new artist to a single word and collects song artists", () => {
    let lines = parseText("Chasing highs\nYou took it");
    lines = setSection(lines, 0, "Verse");
    lines = setSectionSinger(lines, 0, "Ian Asher");
    const updated = assignUnitArtist(
      lines,
      [{ line: 0, unit: 1 }],
      "D A N N Y",
      false,
    );
    expect(updated[0].singer).toBe("Ian Asher & D A N N Y");
    expect(unitVoice(updated, { line: 0, unit: 0 })).toBe(-1);
    expect(unitVoice(updated, { line: 0, unit: 1 })).toBe(1);
    expect(songArtists(updated, ["Ian Asher", "ZVC"])).toEqual([
      "Ian Asher",
      "ZVC",
      "D A N N Y",
    ]);
  });

  it("assigns a combined voice on an empty section and remembers combos across sections", () => {
    let lines = parseText("Line one\nLine two\nLine three\nLine four");
    lines = setSection(lines, 0, "Verse");
    lines = setSection(lines, 2, "Chorus");
    lines = assignLineArtist(lines, [0], "Hatsune Miku & Kasane Teto", false);
    expect(lines[0].singer).toBe("Hatsune Miku & Kasane Teto");
    expect(lines[0].sungBy).toBe("Hatsune Miku & Kasane Teto");
    expect(lineVoice(lines, 0)).toBe(TOGETHER);
    expect(songCombinedVoices(lines)).toEqual(["Hatsune Miku & Kasane Teto"]);

    // Order-insensitive deduplication and explicit group voices in comma headings.
    lines = setSectionSinger(lines, 2, "TAK, Kasane Teto & Hatsune Miku,");
    expect(songCombinedVoices(lines)).toEqual(["Hatsune Miku & Kasane Teto"]);

    // Stale overrides after clearing a section's singers are ignored.
    lines = setSectionSinger(lines, 0, "TAK");
    lines = setSectionSinger(lines, 2, "TAK, Hatsune Miku, Kasane Teto");
    expect(songCombinedVoices(lines)).toEqual([]);

    // Active together override in a 3-singer section is remembered.
    lines = assignUnitArtist(
      lines,
      [{ line: 2, unit: 0 }],
      "Hatsune Miku & Kasane Teto",
      false,
    );
    expect(songCombinedVoices(lines)).toEqual(["Hatsune Miku & Kasane Teto"]);
  });
});

describe("TTML Creator and Lyssna's Genius alignment", () => {
  const line: CreatorLine = {
    units: [
      { text: "Hold", joined: false, start: 4000, end: 4300, sungBy: "B" },
      { text: "on", joined: false, roman: "o|n", explicitSpace: true },
    ],
    lineTiming: { start: 4000, end: 5000 },
    background: false,
    opposite: true,
    translation: "Vydrž",
    part: "Chorus",
    singer: "A & B",
    sungBy: "B",
  };

  it("renames only the fields the API reads, on the way there and back", () => {
    const sent = linesToApi([line]);
    expect(sent).toEqual([
      {
        units: [
          { text: "Hold", joined: false, start: 4000, end: 4300, sung_by: "B" },
          { text: "on", joined: false, roman: "o|n", explicit_space: true },
        ],
        line_timing: { start: 4000, end: 5000 },
        background: false,
        opposite: true,
        translation: "Vydrž",
        part: "Chorus",
        singer: "A & B",
        sung_by: "B",
      },
    ]);
    expect(linesFromApi(sent as unknown as CreatorLine[])).toEqual([line]);
  });

  it("reads the lines inside the review's changes in the creator's shape", () => {
    const [api] = linesToApi([line]) as unknown as CreatorLine[];
    const missing = { ...api, background: true };
    const answer = {
      song: null,
      genius_text: "",
      unknown_sections: [],
      mode: "lyrics",
      changed: false,
      lines: [api],
      sources: [0],
      draft_text: "",
      changes: {
        kind: "lyrics",
        sections: [],
        backgrounds: [],
        singers: [],
        mixed: [],
        leads: [],
        echoes: [],
        missing: [{ after: 0, text: "(Hold on)", background: true, line: missing }],
        commas: [],
        differs: [
          { line: 0, text: "Hold on", genius: "Hold on tight", fixable: false },
          { line: 0, text: "Hold on", genius: "Hold on", fixable: true, fixed: api },
        ],
        earlier: [],
      },
    } as GeniusAlignment;
    const read = alignmentFromApi(answer);
    expect(read.lines).toEqual([line]);
    expect(read.changes.missing[0].line.sungBy).toBe("B");
    expect(read.changes.differs[0].fixed).toBeUndefined();
    expect(read.changes.differs[1].fixed).toEqual(line);
  });

  it("adds missing lines after the line the review names", () => {
    const blank = (text: string): CreatorLine => ({
      units: [{ text, joined: false }],
      background: true,
      opposite: false,
    });
    const lines = [blank("one"), blank("two")];
    const added = addMissing(lines, [
      { after: -1, text: "zero", background: true, line: blank("zero") },
      { after: 0, text: "half", background: true, line: blank("half") },
      { after: 1, text: "", background: true, line: { ...blank(""), units: [] } },
    ]);
    expect(added.map((each) => each.units[0].text)).toEqual([
      "zero",
      "one",
      "half",
      "two",
    ]);
  });

  it("strips the API's italic and bold marks", () => {
    expect(unmarkGenius("\uE000soft\uE001 and \uE002loud\uE003")).toBe(
      "soft and loud",
    );
  });
});

describe("new draft automation", () => {
  const credits = [{ name: "Neuro-sama" }, { name: "Bao The Whale" }];
  const sung = (text: string) => timeAll(text);

  it("credits short singer names in full and alternates duet sides", () => {
    const next = duetsFromSingers(
      sung("[Verse - Neuro]\none\n[Verse - Bao]\ntwo\n[Chorus - Neuro]\nthree"),
      credits,
      true,
      40,
    );
    expect(next.filter((line) => line.part).map((line) => line.singer)).toEqual(
      ["Neuro-sama", "Bao The Whale", "Neuro-sama"],
    );
    expect(next.map((line) => line.opposite)).toEqual([false, true, false]);
  });

  it("only credits names when duet sides are off", () => {
    const next = duetsFromSingers(
      sung("[Verse - Neuro]\none\n[Verse - Bao]\ntwo"),
      credits,
      false,
      40,
    );
    expect(next[1].singer).toBe("Bao The Whale");
    expect(next.some((line) => line.opposite)).toBe(false);
  });

  it("puts whoever leads most on the main side when the first artist barely sings", () => {
    const next = duetsFromSingers(
      sung("[Verse - Bao]\none\ntwo\nthree\n[Outro - Neuro]\nfour"),
      credits,
      true,
      40,
    );
    expect(next.map((line) => line.opposite)).toEqual([
      false,
      false,
      false,
      true,
    ]);
  });

  it("keeps timing done while Genius was answering, but not other edits", () => {
    const before = sung("one two");
    const placed = before.map((line) => ({ ...line, part: "Verse" }));
    const moved = before.map((line) => ({
      ...line,
      units: line.units.map((unit) => ({ ...unit, start: 77, end: 99 })),
    }));
    expect(onlyTimingDiffers(before, moved)).toBe(true);
    const next = withLatestTimings(placed, moved)!;
    expect(next[0].part).toBe("Verse");
    expect(next[0].units.map((unit) => unit.start)).toEqual([77, 77]);
    const edited = moved.map((line) => ({
      ...line,
      units: line.units.map((unit) => ({ ...unit, text: "no" })),
    }));
    expect(onlyTimingDiffers(before, edited)).toBe(false);
    expect(withLatestTimings(placed, edited)).toBeUndefined();
  });
});

it("a new draft wants sections until its headings can't be bettered", () => {
  const line = (extra: Partial<CreatorLine> = {}, start?: number) =>
    ({
      units: [{ text: "la", joined: false, ...(start !== undefined && { start }) }],
      background: false,
      opposite: false,
      ...extra,
    }) as CreatorLine;
  expect(wantsSections([line()], 1)).toBe(true);
  expect(wantsSections([line({ part: "Verse" })], 2)).toBe(true);
  expect(wantsSections([line({ part: "Verse" })], 1)).toBe(false);
  expect(wantsSections([line({ part: "Verse", singer: "Miku" })], 2)).toBe(false);
  // Timed headings without singers still get their singers from Genius.
  expect(wantsSections([line({ part: "Verse" }, 0)], 2)).toBe(true);
});

describe("group 3 creator fixes", () => {
  const unit = (text: string, start?: number, end?: number, extra = {}) => ({
    text,
    joined: false,
    ...(start !== undefined && { start, end }),
    ...extra,
  });
  const row = (units: CreatorUnit[], extra: Partial<CreatorLine> = {}) =>
    ({ units, background: false, opposite: false, ...extra }) as CreatorLine;
  const texts = (lines: CreatorLine[]) =>
    lines.map((line) => line.units.map((each) => each.text));

  it("gives timed headings their singers and keeps the headings", () => {
    const own = [
      row([unit("one", 0, 500)], { part: "Hook" }),
      row([unit("two", 600, 900)]),
      row([unit("three", 1000, 1500)], { part: "Verse" }),
    ];
    const aligned = [
      row([unit("one")], { part: "Chorus", singer: "Ann & Bo" }),
      row([unit("two")], { sungBy: "Bo" }),
      row([unit("three")]),
    ];
    const filled = fillSectionSingers(own, aligned);
    expect(filled[0].part).toBe("Hook");
    expect(filled[0].singer).toContain("Bo");
    expect(filled[1].units[0].start).toBe(600);
    expect(filled[2]).toBe(own[2]);
    expect(fillSectionSingers(own, aligned.slice(1))).toBe(own);
  });

  it("puts the cursor on the word sung now when lines overlap", () => {
    const lines = [
      row([unit("long", 0, 5000)]),
      row([unit("ooh", 1000, 1500)], { background: true }),
      row([unit("next", 6000, 7000)]),
    ];
    expect(cursorAt(lines, 1200)).toEqual({ line: 1, unit: 0 });
    expect(cursorAt(lines, 3000)).toEqual({ line: 0, unit: 0 });
    expect(cursorAt(lines, 5500)).toEqual({ line: 1, unit: 0 });
    expect(cursorAt(lines, 6500)).toEqual({ line: 2, unit: 0 });
  });

  it("keeps how a reading was made when the text is edited", () => {
    const before = [
      row([
        unit("baby", 0, 900, {
          roman: "ba|bi",
          romanAuto: true,
          romanStarts: [400],
        }),
      ]),
    ];
    expect(keepTimings(before, [row([unit("baby")])])[0].units[0]).toEqual(
      before[0].units[0],
    );
  });

  it("drops singers a new section list left out", () => {
    const before = [
      row([unit("la", 0, 500)], {
        part: "Verse",
        singer: "Ann, Bo",
        sungBy: "Bo",
      }),
    ];
    const next = [row([unit("la")], { part: "Verse", singer: "Ann, Cy" })];
    expect(keepTimings(before, next)[0].sungBy).toBe("Bo");
    expect(keepTimings(before, next, true)[0].sungBy).toBeUndefined();
  });

  it("drops a comma a moved word leaves at a line's end", () => {
    const lines = [
      row([unit("one,"), unit("two")]),
      row([unit("three")]),
    ];
    expect(
      texts(moveWord(lines, { line: 0, unit: 1 }, { line: 1, unit: 1 })),
    ).toEqual([["one"], ["three", "two"]]);
    expect(
      texts(moveWords(lines, [{ line: 0, unit: 1 }], { line: 1, unit: 1 })),
    ).toEqual([["one"], ["three", "two"]]);
  });

  it("starts a new word after a hyphen is changed to a comma", () => {
    const lines = parseText("ooh-ooh");
    expect(lines[0].units[1].joined).toBe(true);
    const next = editUnit(lines, { line: 0, unit: 0 }, "ooh,");
    expect(next[0].units[1].joined).toBe(false);
  });

  it("splits inside the beats a word already has", () => {
    const timed = row([
      unit("ev", 0, 500),
      unit("erybody", 500, 2500, { joined: true }),
    ]);
    const [line] = splitAllWords([timed], {});
    expect(line.units.length).toBeGreaterThan(2);
    expect(line.units.map((each) => each.text).join("")).toBe("everybody");
    expect(line.units[1].start).toBe(500);
    expect(line.units.at(-1)!.end).toBe(2500);
  });

  it("names typed sections the way Genius does", () => {
    const lines = parseText("la");
    expect(setSection(lines, 0, "prechorus 2")[0].part).toBe("Pre-Chorus 2");
    expect(setSection(lines, 0, "My Part")[0].part).toBe("My Part");
  });

  it("attaches loose punctuation, unless the file is kept as written", () => {
    const words = [
      { text: "hey", start_ms: 0, end_ms: 500 },
      { text: " !", start_ms: 500, end_ms: 600 },
    ];
    const lyrics = {
      source: "Lyssna",
      synced: true,
      instrumental: false,
      lines: [
        {
          text: "hey !",
          start_ms: 0,
          end_ms: 600,
          translation: "",
          romanization: "",
          background: false,
          opposite: false,
          words,
        },
      ],
    } as Parameters<typeof fromLyrics>[0];
    expect(texts(fromLyrics(lyrics))).toEqual([["hey!"]]);
    expect(texts(fromLyrics(lyrics, { preserveSpans: true }))).toEqual([
      ["hey", "!"],
    ]);
  });

  it("never starts from Unison lyrics", () => {
    expect(
      canSeed({ source: "Unison", lines: [], synced: true, instrumental: false }),
    ).toBe(false);
  });
});

describe("line direction", () => {
  const line = (text: string, direction?: "ltr" | "rtl"): CreatorLine => ({
    units: [{ text, joined: false, start: 0, end: 500 }],
    background: false,
    opposite: false,
    ...(direction && { direction }),
  });

  it("follows the script until it is set by hand", () => {
    expect(creatorDirection(line("سلام"))).toBe("rtl");
    expect(creatorDirection(line("hello"))).toBe("ltr");
    expect(creatorDirection(line("hello", "rtl"))).toBe("rtl");
  });

  it("writes a direction the script doesn't give, and keeps it through text edits", () => {
    const meta = { name: "Song", artists: [] };
    expect(toTtml([line("سلام", "ltr")], meta)).toContain('tts:direction="ltr"');
    expect(toTtml([line("hello")], meta)).not.toContain("tts:direction=");
    expect(toLyrics([line("hello", "rtl")]).lines[0].direction).toBe("rtl");
    expect(
      keepTimings([line("hello", "rtl")], parseText("hello"))[0].direction,
    ).toBe("rtl");
  });
});
