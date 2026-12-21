import type { Line } from "./types";

export type TextDirection = "rtl" | "ltr";

const RTL_LETTER =
  /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Adlam}\p{Script=Hanifi_Rohingya}\p{Script=Yezidi}]/gu;
const LETTER = /\p{L}/gu;
const JOINING_SCRIPT =
  /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Nko}\p{Script=Mandaic}\p{Script=Adlam}\p{Script=Hanifi_Rohingya}\p{Script=Mongolian}]/u;

/** Reading direction from the text's script. Counted rather than taken from
 *  the first letter, so a Persian line opening on an English word still
 *  reads right to left. */
export function textDirection(text: string): TextDirection {
  const rtl = text.match(RTL_LETTER)?.length ?? 0;
  if (!rtl) return "ltr";
  const letters = text.match(LETTER)?.length ?? 0;
  return rtl * 2 >= letters ? "rtl" : "ltr";
}

export const lineText = (line: Line) =>
  line.words.length ? line.words.map((word) => word.text).join("") : line.text;

/** A TTML's own tts:direction wins over the guess from the script, except on
 *  text with no right-to-left letters: a romanized line keeps the original's
 *  direction, which would lay its syllables out backwards. */
export function lineDirection(line: Line): TextDirection {
  const text = lineText(line);
  if (line.direction === "rtl" && /\p{L}/u.test(text) && !text.match(RTL_LETTER))
    return "ltr";
  return line.direction ?? textDirection(text);
}

/** Most sung lines read right to left, as in Persian or Arabic songs: the
 *  main singer then takes the right side and the others the left. */
export function rightToLeftSong(lines: Line[]): boolean {
  const sung = lines.filter(
    (line) => !line.background && lineText(line).trim(),
  );
  const rtl = sung.filter((line) => lineDirection(line) === "rtl").length;
  return rtl > 0 && rtl * 2 >= sung.length;
}

/** Cursive scripts whose letters change shape across a syllable split, so
 *  the word must stay one run of text. */
export const joinsLetters = (text: string) => JOINING_SCRIPT.test(text);
