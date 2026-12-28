import type { RestoreLine } from "./review-api";

export interface VersionLine {
  text: string;
  /** Everything about the line's timing. */
  timing: string;
  begin?: string;
}

export interface VersionChange {
  kind: "changed" | "retimed" | "missing" | "added";
  /** The line as the earlier version has it; the current one when added. */
  text: string;
  begin?: string;
  /** What the current version says instead. */
  now?: string;
  /** What brings the earlier line back. */
  restore: RestoreLine;
}

/** The lines of a TTML file in file order, as Lyssna counts them. */
export function versionLines(ttml: string): VersionLine[] {
  const file = new DOMParser().parseFromString(ttml, "application/xml");
  if (file.querySelector("parsererror")) return [];
  return Array.from(file.getElementsByTagNameNS("*", "p"), (line) => {
    const timed = [line, ...line.querySelectorAll("[begin], [end]")];
    return {
      text: (line.textContent ?? "").trim().replace(/\s+/g, " "),
      timing: timed
        .map(
          (part) => `${part.getAttribute("begin")}-${part.getAttribute("end")}`,
        )
        .join(" "),
      begin:
        line.getAttribute("begin") ??
        line.querySelector("[begin]")?.getAttribute("begin") ??
        undefined,
    };
  });
}

/** What differs between an earlier version and the current one, line by line,
 *  each with the step that undoes it. */
export function versionChanges(
  earlier: VersionLine[],
  current: VersionLine[],
): VersionChange[] {
  const earlierKeys = earlier.map((line) => line.text.toLowerCase());
  const currentKeys = current.map((line) => line.text.toLowerCase());
  const width = current.length + 1;
  const same = new Uint16Array((earlier.length + 1) * width);
  for (let i = earlier.length - 1; i >= 0; i--) {
    const ek = earlierKeys[i];
    const rOff = i * width;
    const nextOff = (i + 1) * width;
    for (let j = current.length - 1; j >= 0; j--) {
      same[rOff + j] =
        ek === currentKeys[j]
          ? same[nextOff + j + 1] + 1
          : Math.max(same[nextOff + j], same[rOff + j + 1]);
    }
  }
  const changes: VersionChange[] = [];
  let i = 0;
  let j = 0;
  while (i < earlier.length || j < current.length) {
    const from = i;
    const line = j;
    // Lines between two that match: they pair up in order, the rest were
    // taken out or put in.
    while (
      i < earlier.length &&
      j < current.length &&
      earlierKeys[i] !== currentKeys[j]
    ) {
      if (same[(i + 1) * width + j] >= same[i * width + j + 1]) i++;
      else j++;
    }
    if (i === earlier.length) j = current.length;
    else if (j === current.length) i = earlier.length;
    for (let at = 0; at < Math.max(i - from, j - line); at++) {
      const old = from + at < i ? earlier[from + at] : undefined;
      const now = line + at < j ? current[line + at] : undefined;
      if (old && now)
        changes.push({
          kind: "changed",
          text: old.text,
          begin: old.begin,
          now: now.text,
          restore: { op: "replace", line: line + at, from: from + at },
        });
      else if (old)
        changes.push({
          kind: "missing",
          text: old.text,
          begin: old.begin,
          restore: { op: "insert", after: j - 1, from: from + at },
        });
      else if (now)
        changes.push({
          kind: "added",
          text: now.text,
          begin: now.begin,
          restore: { op: "remove", line: line + at },
        });
    }
    if (i === earlier.length || j === current.length) continue;
    if (
      earlier[i].timing !== current[j].timing ||
      earlier[i].text !== current[j].text
    )
      changes.push({
        kind: earlier[i].text === current[j].text ? "retimed" : "changed",
        text: earlier[i].text,
        begin: earlier[i].begin,
        now: current[j].text,
        restore: { op: "replace", line: j, from: i },
      });
    i++;
    j++;
  }
  return changes;
}
