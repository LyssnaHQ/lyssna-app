import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readSpectrumView, saveSpectrumView } from "./spectrum-view";

const saved = new Map<string, string>();
beforeEach(() =>
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  }),
);
afterEach(() => {
  saved.clear();
  vi.unstubAllGlobals();
});

test("keeps a view for each of the last 200 songs", () => {
  for (let song = 0; song < 201; song++)
    saveSpectrumView(`song${song}`, { zoom: 100 + song, leftMs: song });
  expect(readSpectrumView("song200")).toEqual({ zoom: 300, leftMs: 200 });
  expect(readSpectrumView("song1")).toEqual({ zoom: 101, leftMs: 1 });
  expect(readSpectrumView("song0")).toBeUndefined();
});

test("ignores damaged views", () => {
  saved.set("lyssna.ttml-spectrum-views", '[["a",{"zoom":"x"}],null]');
  expect(readSpectrumView("a")).toBeUndefined();
});
