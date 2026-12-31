import { expect, it } from "vitest";
import { byCountry, fitCities } from "./new-year-cities";
import { worldMidnights, type Place } from "./world-midnights";

const flag = (() => null) as unknown as Place["Flag"];
const other = (() => null) as unknown as Place["Flag"];
const measure = (text: string) => text.length * 0.5;
const places: Place[] = [
  { name: "Tokyo", Flag: flag },
  { name: "Seoul", Flag: other },
  { name: "Osaka", Flag: flag },
];

it("puts cities of one country behind one flag", () => {
  expect(byCountry(places).map(({ names }) => names)).toEqual([
    ["Tokyo", "Osaka"],
    ["Seoul"],
  ]);
});

it("fills the row, dropping cities only when they would get too small", () => {
  const roomy = fitCities(places, 300, 12, 40, measure);
  expect(roomy.count).toBe(3);
  expect(roomy.size * (1.8 * 2 + 0.7 + 6 + 2.5)).toBeCloseTo(300);
  const tight = fitCities(places, 120, 12, 40, measure);
  expect(tight.count).toBe(2);
  expect(tight.size * (1.8 * 2 + 0.7 + 5)).toBeCloseTo(120);
  expect(fitCities(places.slice(0, 1), 900, 12, 40, measure).size).toBe(40);
});

it("names real places for every New Year", () => {
  const schedule = worldMidnights(2027, Date.UTC(2027, 0, 1));
  expect(schedule.length).toBeGreaterThan(36);
  for (const { places } of schedule) {
    expect(places.length).toBeGreaterThan(1);
    expect(places.every(({ Flag }) => Flag)).toBe(true);
  }
});
