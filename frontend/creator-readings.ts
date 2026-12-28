import { useMemo, useRef } from "react";
import { romanizedLyrics, useRomanization } from "./romanization";
import {
  romanizeRequest,
  romanParts,
  type CreatorLine,
} from "./ttml-creator-model";

export type RomanView = "off" | "inline" | "replace";
export const ROMAN_VIEWS: [RomanView, string][] = [
  ["off", "Off"],
  ["inline", "Inline"],
  ["replace", "Replace"],
];

/** "1" was the old on switch, which replaced the words. */
export const parseRomanView = (stored: string | null): RomanView =>
  stored === "1" || stored === "replace"
    ? "replace"
    : stored === "inline"
      ? "inline"
      : "off";

const FOREIGN = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u;
export const canShowReadings = (lines: CreatorLine[]) =>
  lines.some((line) =>
    line.units.some((unit) => unit.roman || FOREIGN.test(unit.text)),
  );

/** Each word's reading: the one it was given, else one Lyssna works out. */
export function readingsOf(
  lines: CreatorLine[],
  romanized: { words: { text: string }[] }[] | undefined,
) {
  return lines.map((line, index) => {
    const words = romanized?.[index]?.words;
    return line.units.map((unit, at) => {
      const reading = unit.roman
        ? romanParts(unit).join("")
        : words?.length === line.units.length
          ? words[at].text.trim()
          : "";
      return reading === unit.text ? "" : reading;
    });
  });
}

function sameWordTexts(a: CreatorLine[], b: CreatorLine[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    const ua = a[i].units;
    const ub = b[i].units;
    if (ua === ub) continue;
    if (ua.length !== ub.length) return false;
    for (let j = 0; j < ua.length; j++) {
      if (ua[j] === ub[j]) continue;
      if (ua[j].text !== ub[j].text || ua[j].joined !== ub[j].joined)
        return false;
    }
  }
  return true;
}

function sameUnitRomans(a: CreatorLine[], b: CreatorLine[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    const ua = a[i].units;
    const ub = b[i].units;
    if (ua === ub) continue;
    if (ua.length !== ub.length) return false;
    for (let j = 0; j < ua.length; j++) {
      if (ua[j] === ub[j]) continue;
      if (ua[j].roman !== ub[j].roman || ua[j].text !== ub[j].text)
        return false;
    }
  }
  return true;
}

export function useReadings(lines: CreatorLine[], enabled: boolean) {
  const version = useRomanization();
  const textCache = useRef<{
    lines: CreatorLine[];
    request: ReturnType<typeof romanizeRequest>;
  } | null>(null);
  const outputCache = useRef<{
    lines: CreatorLine[];
    request: ReturnType<typeof romanizeRequest>;
    version: number;
    readings: string[][];
  } | null>(null);

  const request = useMemo(() => {
    if (!enabled) {
      textCache.current = null;
      return undefined;
    }
    const prev = textCache.current;
    if (prev && sameWordTexts(prev.lines, lines)) return prev.request;
    const next = romanizeRequest(lines);
    textCache.current = { lines, request: next };
    return next;
  }, [enabled, lines]);

  return useMemo(() => {
    if (!request) {
      outputCache.current = null;
      return undefined;
    }
    const prev = outputCache.current;
    if (
      prev &&
      prev.request === request &&
      prev.version === version &&
      sameUnitRomans(prev.lines, lines)
    ) {
      return prev.readings;
    }
    const romanized = romanizedLyrics(request);
    const readings = readingsOf(
      lines,
      romanized === request ? undefined : romanized.lines,
    );
    outputCache.current = { lines, request, version, readings };
    return readings;
  }, [request, lines, version]);
}
