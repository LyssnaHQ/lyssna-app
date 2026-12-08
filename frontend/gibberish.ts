import * as engine from "./lyric-engine";

export const gibberishDictionaryCount = () => engine.gibberishDictionaryCount();

export const gibberishWords = (words: string[]): string[] =>
  engine.gibberishWords(words);

export const gibberishLine = (text: string): string =>
  engine.gibberishLine(text);

export const gibberishSyllables = (syllables: string[]): string[] =>
  engine.gibberishSyllables(syllables);
