import { memo, type CSSProperties } from "react";
import { isEmphasis, type AnimatedWord } from "./lyric-motion";
import { wordVoiceRgb } from "./voice-colors";
import { joinsLetters } from "./text-direction";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** When a word is sung, and whether Apple Music Style moves its letters. */
export function appleWordTiming(group: readonly AnimatedWord[]) {
  const start = Math.min(...group.map((word) => word.start_ms));
  const end = Math.max(...group.map((word) => word.end_ms));
  const ripple =
    end - start >= 1000 &&
    group.every((word) => !word.estimated) &&
    // Scripts whose letters change shape together stay in one run of text.
    /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{M}\p{N}\p{P}]{3,32}$/u.test(
      group
        .map((word) => word.text)
        .join("")
        .trim(),
    );
  return { start, end, ripple };
}

/** The letters of a held word that move one by one; none for other words. */
export function animatedLetters(
  word: AnimatedWord,
  text: string,
  apple?: ReturnType<typeof appleWordTiming>,
) {
  if (apple) {
    if (!apple.ripple) return [];
    const letters = Array.from(
      graphemes.segment(text.trimEnd()),
      ({ segment }) => segment,
    );
    letters[letters.length - 1] += text.slice(text.trimEnd().length);
    return letters;
  }
  return !joinsLetters(text) && isEmphasis(word, text)
    ? Array.from(graphemes.segment(text), ({ segment }) => segment)
    : [];
}

/** Letters past which one timed piece, such as a whole phrase, may wrap. */
const LONG_CHUNK = 20;

/** Shared static text; LyricAnimator drives its syllables and held letters. */
export const LyricWord = memo(function LyricWord({
  words,
  offset = 0,
  total = words.length,
  voiceRgbs,
  appleTiming,
}: {
  words: AnimatedWord[];
  /** Where these syllables sit in a word split over several boxes. */
  offset?: number;
  total?: number;
  voiceRgbs?: readonly string[];
  appleTiming?: ReturnType<typeof appleWordTiming>;
}) {
  const whitespace = words[0]?.text.match(/^\s+/u)?.[0] ?? "";
  // Cursive letters only join inside one run of text, so the whole word
  // moves as one box while each syllable still paints its own fill.
  const cursive = words.some((word) => joinsLetters(word.text));
  const glowRgb = words[0] && wordVoiceRgb(words[0], voiceRgbs);
  return (
    <span
      className="lyric-word-group"
      style={
        glowRgb ? ({ "--word-glow-rgb": glowRgb } as CSSProperties) : undefined
      }
    >
      {whitespace}
      <span
        className="lyric-word"
        data-joined-script={cursive || undefined}
        data-word-start={appleTiming?.ripple ? appleTiming.start : undefined}
        data-word-end={appleTiming?.ripple ? appleTiming.end : undefined}
      >
        {words.map((word, part) => {
          const text =
            part === 0 ? word.text.slice(whitespace.length) : word.text;
          const letters = cursive
            ? []
            : animatedLetters(word, text, appleTiming);
          // Split syllables scale away from their joints so no seam opens.
          const at = offset + part;
          const joined =
            total === 1
              ? ""
              : at === 0
                ? "joined-start"
                : at === total - 1
                  ? "joined-end"
                  : "joined-middle";
          const voiceRgb = wordVoiceRgb(word, voiceRgbs);
          return (
            <span
              key={part}
              className={`lyric-syllable ${letters.length ? "emphasis" : ""} ${joined}${text.length > LONG_CHUNK ? " long-chunk" : ""}${word.sung_by ? ` sung-${word.sung_by}` : ""}`}
              style={
                voiceRgb ? ({ "--voice-rgb": voiceRgb } as CSSProperties) : undefined
              }
              data-start={word.start_ms}
              data-end={word.end_ms}
              data-letter-offset={word.letterOffset}
              data-letter-count={word.letterCount}
            >
              {letters.length ? (
                letters.map((letter, index) => (
                  <span key={index} className="lyric-letter">
                    <span className="lyric-paint">{letter}</span>
                  </span>
                ))
              ) : (
                <span className="lyric-paint">{text}</span>
              )}
            </span>
          );
        })}
      </span>
    </span>
  );
});
