import type { Line, Lyrics } from "./types";
import { capitalGuide } from "./capital-guide";
import { needsSentenceCase, sentenceCaseLine } from "./sentence-case";
import { gibberishLine, gibberishSyllables } from "./gibberish";

/** Unique word filters: lyrics in sentence case, every word in lower or
 *  upper case, or respelled as gibberish (see gibberish.ts).
 *  Translations and readings are left alone. */
export const WORD_FILTERS = [
  ["off", "Off"],
  ["sentence", "Sentence case"],
  ["gibberish", "Gibberish"],
  ["lower", "all lowercase"],
  ["upper", "ALL UPPERCASE"],
] as const;
export type WordFilter = (typeof WORD_FILTERS)[number][0];

const filtered = {
  sentence: new WeakMap<Lyrics, Lyrics>(),
  gibberish: new WeakMap<Lyrics, Lyrics>(),
  lower: new WeakMap<Lyrics, Lyrics>(),
  upper: new WeakMap<Lyrics, Lyrics>(),
};

let capitals = "";

/** A line respelled as gibberish: timed words are respelled together so
 *  phrases join, and the line text follows them. */
function gibberish(line: Line): Line {
  if (!line.words.length) return { ...line, text: gibberishLine(line.text) };
  const texts = gibberishSyllables(line.words.map((word) => word.text));
  return {
    ...line,
    text: texts.join("").trim(),
    words: line.words.map((word, index) => ({ ...word, text: texts[index] })),
  };
}

/** The lyrics with the filter applied. The same lyrics give the same
 *  object back, so animators keyed on them are not rebuilt each frame. */
export function filterWords<T extends Lyrics | null | undefined>(
  lyrics: T,
  filter: WordFilter = "off",
): T {
  if (!lyrics || filter === "off" || !(filter in filtered)) return lyrics;
  if (filter === "sentence" && capitals !== capitalGuide().version) {
    capitals = capitalGuide().version;
    filtered.sentence = new WeakMap();
  }
  const cache = filtered[filter];
  let result = cache.get(lyrics);
  if (!result) {
    if (filter === "sentence" && !needsSentenceCase(lyrics.lines)) {
      cache.set(lyrics, lyrics);
      return lyrics;
    }
    const change = (text: string) =>
      filter === "lower" ? text.toLocaleLowerCase() : text.toLocaleUpperCase();
    result = {
      ...lyrics,
      lines: lyrics.lines.map((line) =>
        filter === "sentence"
          ? sentenceCaseLine(line)
          : filter === "gibberish"
            ? gibberish(line)
            : {
                ...line,
                text: change(line.text),
                words: line.words.map((word) => ({
                  ...word,
                  text: change(word.text),
                })),
              },
      ),
    };
    cache.set(lyrics, result);
  }
  return result as T;
}
