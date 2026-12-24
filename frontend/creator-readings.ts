import { useMemo } from "react";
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

export function useReadings(lines: CreatorLine[], enabled: boolean) {
  const version = useRomanization();
  // Timing edits leave the words alone, so they reuse the last request.
  const source = useMemo(
    () =>
      enabled
        ? JSON.stringify(
            lines.map(({ units }) =>
              units.map(({ text, joined }) => ({ text, joined })),
            ),
          )
        : "",
    [enabled, lines],
  );
  const request = useMemo(
    () =>
      source
        ? romanizeRequest(
            (JSON.parse(source) as CreatorLine["units"][]).map(
              (units) => ({ units }) as CreatorLine,
            ),
          )
        : undefined,
    [source],
  );
  return useMemo(() => {
    if (!request) return undefined;
    const romanized = romanizedLyrics(request);
    return readingsOf(
      lines,
      romanized === request ? undefined : romanized.lines,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, lines, version]);
}
