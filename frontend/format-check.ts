import {
  paragraphSpans,
  textOf,
  ttmlParagraphs,
  type CreatorLine,
  type CreatorUnit,
  type Cursor,
  lineTimingOnly,
  timed,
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
  | "syllables"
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
  split?: {
    action: "recut" | "merge";
    current: string[];
    suggested: string[];
  };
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
  source: "default" | "title" | "album" | "song";
  title: string | null;
  spotify_album_id?: string | null;
}

export type SpellingRegionName = "american" | "british" | "canadian";

export interface SpellingRegion {
  region: SpellingRegionName;
  source: "default" | "musicbrainz" | "artist" | "song";
  artist: string | null;
  country: string | null;
}

export interface FormatCheck {
  syllable_version?: string;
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

export type FormatDispute =
  | { issue_id: string; note?: string }
  | { rule: string; word: string; note?: string };

export interface FormatChoice {
  contentVersion?: ContentVersionName;
  disputes: FormatDispute[];
}

/** A dispute the person made, with what it was about for when it no longer
 *  matches anything. */
export interface DisputeEntry {
  dispute: FormatDispute;
  line: number | null;
  text: string;
}

// The server's NormalizeWord, so one key per dispute it would match.
const normalWord = (word: string) =>
  word
    .trim()
    .toLowerCase()
    .replace(/[\u2019\u2018\u02bc]/g, "'");

/** Word rules dispute every flag of the word in the song at once. */
export const disputeKey = (issue: Pick<FormatIssue, "id" | "rule" | "word">) =>
  issue.word?.trim()
    ? `word:${issue.rule}:${normalWord(issue.word)}`
    : `id:${issue.id}`;

export function disputeEntry(issue: FormatIssue, note: string): DisputeEntry {
  const trimmed = note.trim();
  const noted = trimmed ? { note: trimmed } : {};
  return {
    dispute: issue.word?.trim()
      ? { rule: issue.rule, word: normalWord(issue.word), ...noted }
      : { issue_id: issue.id, ...noted },
    line: issue.line,
    text: issue.text,
  };
}

export const disputeNote = (entry?: DisputeEntry) =>
  entry ? (entry.dispute.note ?? "") : undefined;

/** Disputes by issue id whose problem is gone from the check, most often
 *  because the line was edited and its problems got new ids. */
export function orphanedDisputes(
  check: FormatCheck,
  entries: Record<string, DisputeEntry>,
): [string, DisputeEntry][] {
  const ids = new Set(check.issues.map((issue) => issue.id));
  return Object.entries(entries).filter(
    ([, { dispute }]) => "issue_id" in dispute && !ids.has(dispute.issue_id),
  );
}

export function isDisputeEntry(value: unknown): value is DisputeEntry {
  if (!value || typeof value !== "object") return false;
  const { dispute, line, text } = value as Record<string, unknown>;
  if (!dispute || typeof dispute !== "object") return false;
  const d = dispute as Record<string, unknown>;
  const named =
    typeof d.issue_id === "string"
      ? !!d.issue_id
      : typeof d.rule === "string" && typeof d.word === "string" && !!d.word;
  return (
    named &&
    (d.note === undefined || typeof d.note === "string") &&
    (line === null || typeof line === "number") &&
    typeof text === "string"
  );
}

export const CATEGORY_NAMES: Record<FormatCategory, string> = {
  spelling: "Spelling",
  syllables: "Syllables",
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

/** Rules whose suggestions only change letters or punctuation, so the
 *  creator applies them without asking. */
export const AUTO_FIX_RULES = new Set([
  "regional_spelling",
  "line_capital",
  "all_caps",
  "dashes",
  "quotes",
]);

export const autoFixable = (issue: FormatIssue) =>
  AUTO_FIX_RULES.has(issue.rule) &&
  issue.suggestion !== null &&
  issue.suggestion !== undefined &&
  !issue.disputed;

/** A suggestion with only one answer, so Fix all can take it. Splits change
 *  timing and stay one at a time. */
export const clearFix = (issue: FormatIssue) =>
  issue.suggestion !== null &&
  issue.suggestion !== undefined &&
  !issue.split &&
  !issue.disputed &&
  !issue.alternatives?.some((value) => value !== issue.suggestion);

interface Segment {
  line: number;
  unit: number;
  start: number;
  end: number;
}

function segments(
  lines: CreatorLine[],
  check: FormatCheck,
  issue: FormatIssue,
): { text: string; segments: Segment[] } | null {
  const checked = formatLine(check, issue);
  const paragraph =
    issue.line === null ? undefined : ttmlParagraphs(lines)[issue.line];
  if (!checked || !paragraph) return null;
  if (checked.spans.length) {
    const words = paragraphSpans(lines, paragraph);
    if (words.length !== checked.spans.length) return null;
    return {
      text: checked.text,
      segments: words.map((word, index) => ({
        ...word,
        start: checked.spans[index].start,
        end: checked.spans[index].end,
      })),
    };
  }
  if (paragraph.lead === undefined || paragraph.backgrounds.length) return null;
  const line = lines[paragraph.lead];
  const out: Segment[] = [];
  let at = 0;
  for (const [index, unit] of line.units.entries()) {
    if (index && !unit.joined) at++;
    out.push({
      line: paragraph.lead,
      unit: index,
      start: at,
      end: at + unit.text.length,
    });
    at += unit.text.length;
  }
  return { text: checked.text, segments: out };
}

/**
 * Applies a suggestion across however many timed pieces it covers, so a
 * word split into syllables keeps its splits: a same-length change (case)
 * goes letter by letter, any other must fall inside one piece ("co|lor" to
 * "co|lour"). Only the pieces it touches have to match the check.
 */
export function spanEdit(
  lines: CreatorLine[],
  check: FormatCheck,
  issue: FormatIssue,
  replacement: string,
): CreatorLine[] | null {
  const found = segments(lines, check, issue);
  if (!found) return null;
  const { text } = found;
  const original = text.slice(issue.start, issue.end);
  let head = 0;
  while (
    head < original.length &&
    head < replacement.length &&
    original[head] === replacement[head]
  )
    head++;
  let tail = 0;
  while (
    tail < original.length - head &&
    tail < replacement.length - head &&
    original[original.length - 1 - tail] ===
      replacement[replacement.length - 1 - tail]
  )
    tail++;
  const from = issue.start + head;
  const to = issue.end - tail;
  const middle = replacement.slice(head, replacement.length - tail);
  if (from === to && !middle) return lines;
  const edits = new Map<Segment, string>();
  const current = (segment: Segment) =>
    edits.get(segment) ?? lines[segment.line]?.units[segment.unit]?.text;
  const matches = (segment: Segment) =>
    lines[segment.line]?.units[segment.unit]?.text ===
    text.slice(segment.start, segment.end);
  if (middle.length === to - from) {
    for (let at = from; at < to; at++) {
      const next = middle[at - from];
      if (next === text[at]) continue;
      const segment = found.segments.find(
        (each) => each.start <= at && at < each.end,
      );
      if (!segment || !matches(segment)) return null;
      const was = current(segment)!;
      const offset = at - segment.start;
      edits.set(segment, was.slice(0, offset) + next + was.slice(offset + 1));
    }
  } else {
    const segment = found.segments.find(
      (each) => each.start <= from && to <= each.end,
    );
    if (!segment || !matches(segment)) return null;
    const was = current(segment)!;
    const edited =
      was.slice(0, from - segment.start) +
      middle +
      was.slice(to - segment.start);
    if (!edited.trim()) return null;
    edits.set(segment, edited);
  }
  if (!edits.size) return lines;
  return lines.map((line, index) => {
    const mine = [...edits].filter(([segment]) => segment.line === index);
    if (!mine.length) return line;
    const units = [...line.units];
    for (const [segment, edited] of mine)
      units[segment.unit] = { ...units[segment.unit], text: edited };
    return { ...line, units };
  });
}

function applySplit(
  lines: CreatorLine[],
  check: FormatCheck,
  issue: FormatIssue,
) {
  if (!issue.split || !issue.spans || issue.rule !== "syllable_split")
    return null;
  const { action, current, suggested } = issue.split;
  const [start, end] = issue.spans;
  const source = segments(lines, check, issue);
  const first = source?.segments[start];
  const last = source?.segments[end];
  if (
    !source ||
    !first ||
    !last ||
    first.line !== last.line ||
    first.start > issue.start ||
    last.end < issue.end ||
    source.text.slice(issue.start, issue.end) !== issue.text ||
    current.length < 2 ||
    current.length !== end - start + 1 ||
    last.unit - first.unit !== end - start ||
    current.join("") !== source.text.slice(first.start, last.end) ||
    suggested.join("") !== current.join("") ||
    suggested.some((part) => !part.trim())
  )
    return null;

  const line = lines[first.line];
  const word = line.units.slice(first.unit, last.unit + 1);
  if (
    line.background !== issue.background ||
    line.units[last.unit + 1]?.joined ||
    word.some(
      (unit, i) =>
        unit.text !== current[i] ||
        unit.sungBy !== word[0].sungBy ||
        Boolean(unit.joined) !== i > 0,
    )
  )
    return null;
  const units = line.units.slice();
  if (action === "recut" && suggested.length === word.length) {
    word.forEach((unit, i) => {
      units[first.unit + i] = { ...unit, text: suggested[i] };
    });
  } else if (action === "merge" && suggested.length === 1) {
    if (
      word.some(
        (unit, i) =>
          unit.roman ||
          unit.start === undefined ||
          unit.end === undefined ||
          (i && unit.start !== word[i - 1].end),
      )
    )
      return null;
    units.splice(first.unit, word.length, {
      ...word[0],
      text: suggested[0],
      end: word.at(-1)!.end,
    });
  } else return null;
  const next = lines.slice();
  next[first.line] = { ...line, units };
  return next;
}

/** A suggestion applied to the draft, by syllable where it can be. */
export function applyIssueFix(
  lines: CreatorLine[],
  check: FormatCheck,
  issue: FormatIssue,
  replacement: string,
): CreatorLine[] | null {
  if (issue.split) return applySplit(lines, check, issue);
  const target = fixTarget(lines, check, issue);
  if (target?.joinBefore || target?.joinAfter)
    return applyFix(lines, target, replacement);
  return (
    spanEdit(lines, check, issue, replacement) ??
    (target && applyFix(lines, target, replacement))
  );
}

const TITLE_EXTRA =
  "(?:feat|ft|featuring|with|prod|remix|mix|version|edit|live|acoustic|remaster|remastered|deluxe|instrumental|demo)";

/** Lyssna's own rule: an all-lowercase title means lowercase lyrics, with
 *  credits and version tags left out of the title. */
export function lowercaseTitle(title: string) {
  const core = title
    .replace(
      new RegExp(`[([][^)\\]]*\\b${TITLE_EXTRA}\\b[^)\\]]*[)\\]]`, "gi"),
      "",
    )
    .replace(new RegExp(`\\s-\\s[^-]*\\b${TITLE_EXTRA}\\b.*$`, "i"), "")
    .replace(/\s(?:feat|ft)\.?\s.*$/i, "");
  return /\p{Ll}/u.test(core) && !/\p{Lu}/u.test(core);
}

/** Every line in a lowercase or uppercase song's case, timed or not. The
 *  same lines when nothing changed; `keep` leaves a line as it is. */
export function inSongCase(
  lines: CreatorLine[],
  style: Capitalisation["style"],
  keep?: (line: CreatorLine, index: number) => boolean,
): CreatorLine[] {
  if (style === "normal") return lines;
  const convert = (text: string) =>
    style === "lowercase" ? text.toLowerCase() : text.toUpperCase();
  let changed = false;
  const next = lines.map((line, index) => {
    if (
      line.units.every((unit) => convert(unit.text) === unit.text) ||
      keep?.(line, index)
    )
      return line;
    changed = true;
    return {
      ...line,
      units: line.units.map((unit) => {
        const text = convert(unit.text);
        return text === unit.text ? unit : { ...unit, text };
      }),
    };
  });
  return changed ? next : lines;
}

/** A check leaves out words without a time, so what looks like a line's
 *  opening word, or a hyphen left at its end, may not be. A song all in one
 *  case has no opening capital to misplace: any of its words may change. */
function needsWholeLine(
  check: FormatCheck,
  issue: FormatIssue,
  before: CreatorLine[],
  after: CreatorLine[],
) {
  const dashes = issue.rule === "dashes";
  if (!dashes && issue.rule !== "line_capital" && issue.rule !== "all_caps")
    return false;
  if (!dashes && (check.capitalisation?.style ?? "normal") !== "normal")
    return false;
  return after.some((line, index) => {
    const was = before[index];
    if (line === was) return false;
    if (!lineTimingOnly(was) && !was.units.every(timed)) return true;
    if (issue.rule !== "line_capital") return false;
    const opening = was.units.findIndex((unit) => /\p{L}/u.test(unit.text));
    return line.units.some(
      (unit, at) => at !== opening && unit.text !== was.units[at].text,
    );
  });
}

/**
 * Every automatic fix in the check applied, last first so earlier offsets in
 * a line still hold. Fixes that no longer fit the draft are left for the
 * next check.
 */
export function autoFix(
  lines: CreatorLine[],
  check: FormatCheck,
  hold?: (issue: FormatIssue) => boolean,
  wanted = autoFixable,
): { lines: CreatorLine[]; fixed: number; held: number } {
  const fixable = check.issues.filter(wanted);
  const issues = fixable
    .filter((issue) => !hold?.(issue))
    .sort((a, b) => (b.line ?? -1) - (a.line ?? -1) || b.start - a.start);
  let next = lines;
  let fixed = 0;
  let lastLine: number | null | undefined;
  let lastStart = Infinity;
  for (const issue of issues) {
    // Overlapping fixes on one line: the first applied wins.
    if (issue.line === lastLine && issue.end > lastStart) continue;
    const edited = applyIssueFix(next, check, issue, issue.suggestion!);
    if (
      !edited ||
      edited === next ||
      (wanted === autoFixable && edited.some((line, index) => {
        const before = next[index];
        if (line === before || !before) return false;
        const at = before.units.findIndex((unit) => /\p{L}/u.test(unit.text));
        return before.units[at]?.explicitLowercase &&
          /^\P{L}*\p{Lu}/u.test(line.units[at]?.text ?? "");
      })) ||
      needsWholeLine(check, issue, next, edited)
    )
      continue;
    next = edited;
    fixed++;
    lastLine = issue.line;
    lastStart = issue.start;
  }
  return { lines: next, fixed, held: fixable.length - issues.length };
}

export function issueCursor(
  lines: CreatorLine[],
  check: FormatCheck,
  issue: FormatIssue,
): Cursor | null {
  const target = fixTarget(lines, check, issue);
  if (issue.split && issue.spans) {
    const at = segments(lines, check, issue)?.segments[issue.spans[0]];
    if (at) return { line: at.line, unit: at.unit };
  }
  if (target) return { line: target.line, unit: target.unit };
  const paragraph =
    issue.line === null ? undefined : ttmlParagraphs(lines)[issue.line];
  const line =
    (issue.background ? paragraph?.backgrounds[0] : undefined) ??
    paragraph?.lead ??
    paragraph?.backgrounds[0];
  return line === undefined ? null : { line, unit: 0 };
}
