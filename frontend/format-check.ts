import {
  paragraphSpans,
  textOf,
  ttmlParagraphs,
  type CreatorLine,
  type CreatorUnit,
  type Cursor,
} from "./ttml-creator-model";

export type ContentVersionName = "explicit" | "clean";

export interface FormatRange {
  start: number;
  end: number;
  background?: boolean;
}

export interface FormatLine {
  index: number;
  key?: string;
  begin_ms: number;
  text: string;
  spans: FormatRange[];
  background: FormatRange[];
}

export type FormatCategory =
  | "spelling"
  | "punctuation"
  | "spacing"
  | "capitalisation"
  | "brackets"
  | "structure"
  | "censoring"
  | "content_version"
  | "timing";

export interface FormatIssue {
  id: string;
  rule: string;
  category: FormatCategory;
  severity: "error" | "warning";
  disputable: boolean;
  line: number | null;
  line_key?: string;
  start: number;
  end: number;
  spans: [number, number] | null;
  background: boolean;
  text: string;
  message: string;
  suggestion: string | null;
  alternatives?: string[];
  word?: string;
  /** Why a content_version word asks for the version. */
  kind?: "explicit" | "censored";
  disputed: boolean;
  /** The flagged word's timing, on timing problems. */
  begin_ms?: number;
  end_ms?: number;
}

export interface Capitalisation {
  style: "normal" | "lowercase" | "uppercase";
  source: "default" | "title" | "song";
  title: string | null;
}

export type SpellingRegionName = "american" | "british" | "canadian";

export interface SpellingRegion {
  region: SpellingRegionName;
  source: "default" | "musicbrainz" | "artist" | "song";
  artist: string | null;
  country: string | null;
}

export interface FormatCheck {
  /** Missing from servers older than artist styles. */
  capitalisation?: Capitalisation;
  spelling?: SpellingRegion;
  passed: boolean;
  enforced: boolean;
  lines: FormatLine[];
  issues: FormatIssue[];
  skipped: { rule: string; reason: string }[];
  needs_version: boolean;
  content_version: {
    used: ContentVersionName | null;
    detected: ContentVersionName | null;
    source: "spotify" | "apple_music" | null;
    override: boolean;
  };
}

export interface FormatChoice {
  contentVersion?: ContentVersionName;
  disputes: { issue_id: string; note?: string }[];
}

export const CATEGORY_NAMES: Record<FormatCategory, string> = {
  spelling: "Spelling",
  punctuation: "Punctuation",
  spacing: "Spacing",
  capitalisation: "Capitalisation",
  brackets: "Brackets",
  structure: "Structure",
  censoring: "Censoring",
  content_version: "Song version",
  timing: "Timing",
};

/** Problem kinds in panel order; ones the app doesn't know yet go last. */
export function categoriesOf(issues: FormatIssue[]): string[] {
  const known = Object.keys(CATEGORY_NAMES);
  const extra = issues
    .map((issue) => issue.category as string)
    .filter((category) => !known.includes(category));
  return [...known, ...new Set(extra)];
}

export const categoryName = (category: string) =>
  CATEGORY_NAMES[category as FormatCategory] ??
  category
    .replace(/_/g, " ")
    .replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());

export const blocks = (issue: FormatIssue) =>
  issue.severity === "error" && !issue.disputed;

export function formatLine(check: FormatCheck, issue: FormatIssue) {
  if (issue.line === null) return undefined;
  return (
    check.lines.find((line) => line.index === issue.line) ??
    check.lines[issue.line]
  );
}

/** The word in the draft a problem sits in, and where in its text. */
export interface FixTarget {
  line: number;
  unit: number;
  from: number;
  to: number;
  /** The fix takes the space before the word: it joins the word before. */
  joinBefore?: boolean;
  /** The fix takes the space after the word: the next word joins it. */
  joinAfter?: boolean;
}

export function fixTarget(
  lines: CreatorLine[],
  check: FormatCheck,
  issue: FormatIssue,
): FixTarget | null {
  const checked = formatLine(check, issue);
  const paragraph =
    issue.line === null ? undefined : ttmlParagraphs(lines)[issue.line];
  if (!checked || !paragraph) return null;
  if (checked.spans.length) {
    const words = paragraphSpans(lines, paragraph);
    if (words.length !== checked.spans.length || !issue.spans) return null;
    const [first, last] = issue.spans;
    const span = checked.spans[first];
    const word = words[first];
    // A problem across words, like the space between them, has no single
    // word to change; the person fixes it by hand.
    if (first !== last || !span || !word) return null;
    const unit = lines[word.line].units[word.unit];
    if (checked.text.slice(span.start, span.end) !== unit.text) return null;
    const textStart = span.start;
    const textEnd = textStart + unit.text.length;
    const space = (at: number) => checked.text[at] === " ";
    const next = words[first + 1];
    const joinBefore =
      issue.start === textStart - 1 &&
      first > 0 &&
      words[first - 1].line === word.line &&
      space(issue.start);
    const joinAfter =
      issue.end === textEnd + 1 && next?.line === word.line && space(textEnd);
    if (
      (issue.start < textStart && !joinBefore) ||
      (issue.end > textEnd && !joinAfter)
    )
      return null;
    return {
      line: word.line,
      unit: word.unit,
      from: Math.max(0, issue.start - textStart),
      to: Math.min(unit.text.length, issue.end - textStart),
      ...(joinBefore && { joinBefore }),
      ...(joinAfter && { joinAfter }),
    };
  }
  if (paragraph.lead === undefined || paragraph.backgrounds.length) return null;
  const line = lines[paragraph.lead];
  if (textOf(line) !== checked.text) return null;
  let at = 0;
  for (const [index, unit] of line.units.entries()) {
    if (index && !unit.joined) at++;
    const end = at + unit.text.length;
    if (issue.start >= at && issue.end <= end)
      return {
        line: paragraph.lead,
        unit: index,
        from: issue.start - at,
        to: issue.end - at,
      };
    at = end;
  }
  return null;
}

export function applyFix(
  lines: CreatorLine[],
  target: FixTarget,
  replacement: string,
): CreatorLine[] | null {
  const unit = lines[target.line]?.units[target.unit];
  if (!unit) return null;
  // A replacement that keeps a space it took leaves that word apart.
  const joinBefore = target.joinBefore && !replacement.startsWith(" ");
  const joinAfter = target.joinAfter && !replacement.endsWith(" ");
  if (target.joinBefore) replacement = replacement.replace(/^ /, "");
  if (target.joinAfter) replacement = replacement.replace(/ $/, "");
  const text =
    unit.text.slice(0, target.from) + replacement + unit.text.slice(target.to);
  if (!text.trim()) return null;
  const join = (each: CreatorUnit): CreatorUnit => {
    const { explicitSpace: _, ...rest } = each;
    return { ...rest, joined: true };
  };
  return lines.map((line, index) =>
    index === target.line
      ? {
          ...line,
          units: line.units.map((each, at) =>
            at === target.unit
              ? joinBefore
                ? { ...join(each), text }
                : { ...each, text }
              : at === target.unit + 1 && joinAfter
                ? join(each)
                : each,
          ),
        }
      : line,
  );
}

export function issueCursor(
  lines: CreatorLine[],
  check: FormatCheck,
  issue: FormatIssue,
): Cursor | null {
  const target = fixTarget(lines, check, issue);
  if (target) return { line: target.line, unit: target.unit };
  const paragraph =
    issue.line === null ? undefined : ttmlParagraphs(lines)[issue.line];
  const line =
    (issue.background ? paragraph?.backgrounds[0] : undefined) ??
    paragraph?.lead ??
    paragraph?.backgrounds[0];
  return line === undefined ? null : { line, unit: 0 };
}
