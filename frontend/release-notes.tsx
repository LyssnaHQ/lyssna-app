import type { ReactNode } from "react";
import { rpc } from "./bridge";
import "./release-notes.css";

type Section = { heading?: string; items: string[] };
export type Release = { version: string; notes: string };

const parts = (version: string) => version.split(".").map(Number);

export function compareVersions(a: string, b: string) {
  const [left, right] = [parts(a), parts(b)];
  for (let index = 0; index < 3; index++) {
    const difference = (left[index] || 0) - (right[index] || 0);
    if (difference) return difference;
  }
  return 0;
}

/** Every release's notes this copy knows, newest first. */
export const RELEASES: Release[] = Object.entries(
  import.meta.glob<string>("./release-notes/*.md", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
)
  .map(([path, notes]) => ({
    version: path.replace(/^.*\/|\.md$/g, ""),
    notes,
  }))
  .sort((a, b) => compareVersions(b.version, a.version));

/** The releases an update went through. `notes` came signed with `to`. */
export function releasesBetween(from: string, to: string, notes = "") {
  const found = RELEASES.filter(
    ({ version }) =>
      compareVersions(version, from) > 0 && compareVersions(version, to) <= 0,
  );
  if (!notes) return found;
  return [
    { version: to, notes },
    ...found.filter(({ version }) => version !== to),
  ];
}

const BULLET = /^\s*[-*•]\s+/u;

/** Headings and the changes under them, without the "Lyssna 1.2.3" title. */
export function parseNotes(notes: string): Section[] {
  const lines = notes.replace(/\r/g, "").split("\n");
  const sections: Section[] = [{ items: [] }];
  lines.forEach((line, index) => {
    const text = line
      .replace(BULLET, "")
      .replace(/^#+\s+/, "")
      .trim();
    if (!text || /^Lyssna v?\d+\.\d+\.\d+$/i.test(text)) return;
    const heading =
      /^#+\s/.test(line) ||
      (!BULLET.test(line) &&
        !/[.!?]$/.test(text) &&
        !lines[index - 1]?.trim() &&
        BULLET.test(lines[index + 1] ?? ""));
    if (heading) sections.push({ heading: text, items: [] });
    else sections[sections.length - 1].items.push(text);
  });
  return sections.filter(({ items }) => items.length);
}

/** Links, bold and code in one change. */
function inline(text: string) {
  const out: ReactNode[] = [];
  const pattern =
    /\[([^\]]+)\]\((https:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*|`([^`]+)`/g;
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const { index } = match;
    if (index > cursor) out.push(text.slice(cursor, index));
    const [, label, url, bold, code] = match;
    if (url)
      out.push(
        <button
          key={index}
          type="button"
          className="text-link"
          onClick={() => void rpc("open_link", { url }).catch(() => {})}
        >
          {label}
        </button>,
      );
    else if (bold) out.push(<strong key={index}>{bold}</strong>);
    else out.push(<code key={index}>{code}</code>);
    cursor = index + match[0].length;
  }
  if (cursor < text.length) out.push(text.slice(cursor));
  return out;
}

export function ReleaseNotes({
  releases,
  label = "Release notes",
}: {
  releases: Release[];
  label?: string;
}) {
  return (
    <section aria-label={label} className="release-notes" tabIndex={0}>
      {releases.map(({ version, notes }) => {
        const sections = parseNotes(notes);
        const lone =
          sections.length === 1 &&
          !sections[0].heading &&
          sections[0].items.length === 1;
        return (
          <article key={version}>
            {releases.length > 1 && <h3>{version}</h3>}
            {lone ? (
              <p>{inline(sections[0].items[0])}</p>
            ) : (
              sections.map(({ heading, items }, index) => (
                <div key={index}>
                  {heading && <h4>{heading}</h4>}
                  <ul>
                    {items.map((item, row) => (
                      <li key={row}>{inline(item)}</li>
                    ))}
                  </ul>
                </div>
              ))
            )}
          </article>
        );
      })}
    </section>
  );
}

export const showUpdateNotes = () =>
  window.dispatchEvent(new Event("lyssna:update-notes"));
