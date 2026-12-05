import { formatTime } from "./ttml-creator-model";

export type ReviewQuote = { text: string; startsMs: (number | undefined)[] };
export type ReviewQuoteWord = { text: string; startMs?: number };

const quoteText = (text: string) => text.trim().replace(/\s+/gu, " ");
const comparableText = (text: string) => quoteText(text).normalize("NFC");

/** Every line with the same words, so a repeated line quotes all its times. */
export function matchingReviewLines<T>(
  lines: readonly T[],
  line: T,
  textOf: (line: T) => string,
) {
  const text = comparableText(textOf(line));
  return lines.filter((candidate) => comparableText(textOf(candidate)) === text);
}

export function matchingWordQuote<T>(
  lines: readonly T[],
  words: ReviewQuoteWord[],
  index: number,
  wordsOf: (line: T) => ReviewQuoteWord[],
): ReviewQuote | undefined {
  const word = words[index];
  if (!word) return;
  // The words before it pick the same occurrence of a word a line repeats.
  const prefix = (items: ReviewQuoteWord[]) =>
    comparableText(
      items
        .slice(0, index)
        .map((item) => item.text)
        .join(" "),
    );
  const selected = prefix(words);
  const text = comparableText(word.text);
  const startsMs = lines.map((line) => {
    const other = wordsOf(line);
    const match = other[index];
    return match &&
      comparableText(match.text) === text &&
      prefix(other) === selected
      ? match.startMs
      : undefined;
  });
  return { text: word.text, startsMs };
}

export function formatReviewQuote({ text, startsMs }: ReviewQuote) {
  const times = [
    ...new Set(
      startsMs.filter(
        (time): time is number => time !== undefined && Number.isFinite(time),
      ),
    ),
  ];
  const stamps = times
    .sort((a, b) => a - b)
    .map(formatTime)
    .join(", ");
  return `${stamps ? `${stamps} ` : ""}"${quoteText(text)}"`;
}
