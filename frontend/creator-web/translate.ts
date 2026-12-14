// The app's src/translate.rs for the website: a person's translation from
// Genius where one matches the line, Google Translate for the rest.

export interface Translated {
  lines: string[];
  from_genius: number;
  source: string;
}

/** Google's web endpoint refuses much longer requests. */
const MAX_REQUEST_CHARS = 4000;

export const key = (line: string) =>
  [...line.toLowerCase()].filter((c) => /[\p{L}\p{N}]/u.test(c)).join("");

function sections(text: string) {
  const out: string[][] = [[]];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("[") && line.endsWith("]")) out.push([]);
    else out[out.length - 1].push(line);
  }
  return out.filter((section) => section.length);
}

/** Each original line with the translated line in the same place. Where a
 *  section's line count differs, that section is left out. */
export function pairLines(original: string, translated: string) {
  const [a, b] = [sections(original), sections(translated)];
  let pairs: [string, string][] = [];
  if (a.length === b.length) {
    a.forEach((section, index) => {
      if (section.length === b[index].length)
        section.forEach((line, at) => pairs.push([line, b[index][at]]));
    });
  } else {
    const [flatA, flatB] = [a.flat(), b.flat()];
    if (flatA.length === flatB.length)
      pairs = flatA.map((line, at) => [line, flatB[at]]);
  }
  return new Map(
    pairs
      .filter(([line]) => key(line))
      .map(([line, english]) => [key(line), english]),
  );
}

export async function fill(
  lines: string[],
  known: Map<string, string>,
  translate: (wanted: string[]) => Promise<[string[], string]>,
): Promise<Translated> {
  const out: Translated = {
    lines: lines.map(() => ""),
    from_genius: 0,
    source: "",
  };
  const wanted: string[] = [];
  const waiting: [number, number][] = [];
  lines.forEach((raw, index) => {
    const line = raw.trim();
    if (!line) return;
    const found = known.get(key(line));
    if (found !== undefined) {
      if (key(found) !== key(line)) {
        out.lines[index] = found;
        out.from_genius++;
      }
      return;
    }
    let slot = wanted.indexOf(line);
    if (slot < 0) slot = wanted.push(line) - 1;
    waiting.push([index, slot]);
  });
  if (wanted.length) {
    const [translated, source] = await translate(wanted);
    out.source = source;
    // A line that comes back as it went, like "Ooh" or an English line in a
    // Japanese song, is English already.
    for (const [index, slot] of waiting)
      if (key(translated[slot] ?? "") !== key(wanted[slot]))
        out.lines[index] = translated[slot];
  }
  return out;
}

export function readGoogle(found: any): [string[], string] {
  const joined = (Array.isArray(found?.[0]) ? found[0] : [])
    .map((segment: any) => (typeof segment?.[0] === "string" ? segment[0] : ""))
    .join("");
  return [
    joined
      .replace(/\n+$/, "")
      .split("\n")
      .map((line: string) => line.trim()),
    typeof found?.[2] === "string" ? found[2] : "",
  ];
}

async function googleRequest(text: string) {
  let response: Response;
  try {
    response = await fetch(
      "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=en&dt=t",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded;charset=utf-8",
        },
        body: new URLSearchParams({ q: text }),
      },
    );
  } catch {
    throw new Error("Google Translate is unreachable");
  }
  if (!response.ok) throw new Error("Google Translate refused the lyrics");
  return readGoogle(await response.json());
}

export async function google(lines: string[]): Promise<[string[], string]> {
  const out: string[] = [];
  let source = "";
  let start = 0;
  while (start < lines.length) {
    let end = start + 1;
    let size = lines[start].length;
    while (end < lines.length && size + lines[end].length < MAX_REQUEST_CHARS) {
      size += lines[end].length + 1;
      end++;
    }
    const batch = lines.slice(start, end);
    let [translated, found] = await googleRequest(batch.join("\n"));
    // Google sometimes joins or splits lines; then each goes on its own.
    if (translated.length !== batch.length)
      translated = await Promise.all(
        batch.map((line) =>
          googleRequest(line).then(([text]) => text.join("")),
        ),
      );
    source ||= found;
    out.push(...translated);
    start = end;
  }
  return [out, source];
}
