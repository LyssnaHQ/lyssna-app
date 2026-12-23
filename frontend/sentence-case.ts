import type { Line } from "./types";
import { capitalGuide } from "./capital-guide";

// Judge the sync as a whole. A quiet backing vocal or an all-caps hook
// shouldn't cause us to restyle a songwriter's existing capitalization.
export function needsSentenceCase(lines: Line[]) {
  let startsUpper = 0;
  let startsLower = 0;
  let hasLower = false;
  let titleLines = 0;
  const main = lines.filter(
    (line) => !line.background || line.standalone_background,
  );
  for (const line of main.length ? main : lines) {
    const first = line.text.match(/[\p{Lu}\p{Lt}\p{Ll}]/u)?.[0];
    if (!first) continue;
    hasLower ||= /\p{Ll}/u.test(line.text);
    if (/\p{Ll}/u.test(first)) {
      startsLower++;
      continue;
    }
    startsUpper++;
    const words = [...line.text.matchAll(capitalGuide().pattern)];
    if (words.length > 3 && words.every((word) => /^\p{Lu}/u.test(word[0])))
      titleLines++;
  }
  const total = startsUpper + startsLower;
  return (
    total > 0 &&
    (!hasLower || startsLower > startsUpper || titleLines > total / 2)
  );
}

function isTitleCase(words: RegExpMatchArray[]) {
  return (
    words.length > 3 &&
    words.filter((w) => /^\p{Lu}/u.test(w[0])).length > words.length * 0.6
  );
}

function sentenceCase(text: string) {
  const guide = capitalGuide();
  const words = [...text.matchAll(guide.pattern)];
  const keys = words.map((word) => guide.fold(word[0]));
  const shouting = !/\p{Ll}/u.test(text) && /[A-Z]{2}/.test(text);
  const titleCase = isTitleCase(words);
  let result = "";
  let at = 0;
  for (let i = 0; i < words.length; i++) {
    const start = words[i].index;
    const gap = text.slice(at, start);
    const afterTitle =
      gap.startsWith(".") &&
      /^(mr|mrs|ms|dr|prof|st|jr|sr)$/i.test(words[i - 1]?.[0] ?? "");
    // Leading apostrophes in 'til, 'cause, 'em, etc. aren't opening quotes.
    // A matching closing quote must also be outside a word (e.g. "don't").
    const elision =
      /^(?:til|till|cause|cuz|cos|em|bout|round|fore|cept|tis|twas|tween|neath|gainst|nuff|scuse|sup|n)$/u.test(
        keys[i],
      );
    const singleQuote =
      !elision &&
      /[\s:,(\[]['‘]$/u.test(gap) &&
      /['’](?![\p{L}\p{M}\p{N}])/u.test(text.slice(start + words[i][0].length));
    const begins =
      !i ||
      singleQuote ||
      /[!?…“]|[\s:,(\[]"/u.test(gap) ||
      (!afterTitle && /\.(?=\s|["'”’])/u.test(gap));
    const end = start + words[i][0].length;
    let run = 1;
    while (run < guide.maxWords && i + run < words.length) {
      const prev = words[i + run - 1];
      if (
        !/^\s+$/u.test(
          text.slice(prev.index + prev[0].length, words[i + run].index),
        )
      )
        break;
      run++;
    }
    // Longest whitespace-separated phrase wins. Apply casing one token at a
    // time so spacing, apostrophes and timed syllable offsets remain intact.
    let name: string | undefined;
    for (; run > 0; run--) {
      const key = keys.slice(i, i + run).join(" ");
      name = guide.terms[key];
      if (name) break;
      if (guide.ambiguous[key]) {
        if (!begins && !titleCase && !shouting && /^\p{Lu}/u.test(words[i][0]))
          name = guide.ambiguous[key];
        break;
      }
      for (const suffix of guide.possessives) {
        if (!keys[i + run - 1].endsWith(suffix)) continue;
        const stem = guide.terms[key.slice(0, -suffix.length)];
        if (stem) {
          name = stem + suffix;
          break;
        }
      }
      if (name) break;
    }
    if (!begins && elision && /['‘’]$/u.test(gap)) name = undefined;
    const parts = name?.split(" ");
    if (parts?.length === run && run > 0) {
      for (const part of parts) {
        const word = words[i++];
        const original = word[0];
        const styled = part.replace(/./gu, (ch, offset) =>
          ch === "'" && guide.apostrophes.includes(original[offset])
            ? original[offset]
            : ch,
        );
        result +=
          text.slice(at, word.index) +
          (styled.length === original.length ? styled : original);
        at = word.index + original.length;
      }
      i--;
      continue;
    }
    const word = words[i][0];
    let replacement = shouting || titleCase ? word.toLowerCase() : word;
    if (begins)
      replacement = replacement.replace(/^\p{L}/u, (letter) =>
        letter.toUpperCase(),
      );
    result += gap + (replacement.length === word.length ? replacement : word);
    at = end;
  }
  return result + text.slice(at);
}

export function sentenceCaseLine(line: Line): Line {
  if (!line.words.length) return { ...line, text: sentenceCase(line.text) };
  const raw = line.words.map((word) => word.text).join("");
  const styled = sentenceCase(raw);
  let at = 0;
  const words = line.words.map((word) => {
    const text = styled.slice(at, at + word.text.length);
    at += word.text.length;
    return text === word.text ? word : { ...word, text };
  });
  return {
    ...line,
    words,
    text: raw === line.text ? styled : sentenceCase(line.text),
  };
}
