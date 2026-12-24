export interface CreditRow {
  label: string;
  reason?: string;
  withheld: number;
  credited: number;
  full: number;
  verified: boolean;
}

export const plain = (names: string[]) =>
  names.map((name) => name.replace(/_/g, " ")).join(", ");
export const capital = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

const HOW: Record<string, string> = {
  manual: "by hand",
  imported: "imported",
  auto_timed: "automatic",
  auto: "automatic",
  formatting: "fixed by formatting",
};
const ORDER = [
  "syllables",
  "words",
  "sections",
  "section_singers",
  "voices",
  "backgrounds",
];
const NAMES: Record<string, string> = { backgrounds: "Background vocals" };

/** Turns counts such as `words_manual: 215` into a title and "215 by hand". */
export function summaryParts(summary: Record<string, number>) {
  const parts = new Map<string, string[]>();
  for (const [key, count] of Object.entries(summary)) {
    if (!count) continue;
    const [, subject, how] =
      /^(.+?)_(manual|imported|auto_timed|auto|formatting)$/.exec(key) ?? [];
    const name = subject ?? key;
    const text = how ? `${count} ${HOW[how]}` : String(count);
    const found = parts.get(name) ?? [];
    if (how === "manual") found.unshift(text);
    else found.push(text);
    parts.set(name, found);
  }
  const rank = (name: string) =>
    ORDER.includes(name) ? ORDER.indexOf(name) : ORDER.length;
  return [...parts]
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(
      ([name, found]) =>
        [NAMES[name] ?? capital(plain([name])), found.join(", ")] as const,
    );
}

/** Rows that share a source and a reason, so the reason is only said once. */
export function reducedGroups(breakdown: CreditRow[]) {
  const groups: {
    title: string;
    reason?: string;
    verified: boolean;
    rows: { title: string; credited: number; full: number }[];
  }[] = [];
  for (const {
    label,
    reason,
    withheld,
    credited,
    full,
    verified,
  } of breakdown) {
    if (withheld <= 0) continue;
    const split = label.indexOf(": ");
    const title = split > 0 ? label.slice(0, split) : "Counts for less";
    const row = {
      title: capital(split > 0 ? label.slice(split + 2) : label),
      credited,
      full,
    };
    const group = groups.find(
      (group) =>
        group.title === title &&
        group.reason === reason &&
        group.verified === verified,
    );
    if (group) group.rows.push(row);
    else groups.push({ title, reason, verified, rows: [row] });
  }
  return groups;
}
