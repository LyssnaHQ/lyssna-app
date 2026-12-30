import { beforeEach, expect, it, vi } from "vitest";
import { hasUnsentCorrections } from "./review-corrections";
import { parseText } from "./ttml-creator-model";
import { DRAFT_PREFIX, type Draft } from "./ttml-saves";

const uri = "spotify:track:0123456789abcdefghijkl";
const sent = parseText("Morning comes around\nSing the melody");
const review = { id: "sub", revision: "head", uri, sent };
let stored: Map<string, string>;
const save = (draft: Partial<Draft>) =>
  stored.set(
    DRAFT_PREFIX + uri,
    JSON.stringify({ lines: sent, text: "", review, ...draft }),
  );

beforeEach(() => {
  stored = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
  });
});

it("finds corrections left in the song's draft", () => {
  save({ lines: [{ ...sent[0], part: "Verse" }, sent[1]] });
  expect(hasUnsentCorrections(uri, "sub", "head")).toBe(true);
  expect(hasUnsentCorrections(uri, "other", "head")).toBe(false);
  expect(hasUnsentCorrections(uri, "sub", "newer")).toBe(false);
});

it("ignores a submission that was only opened, and ordinary drafts", () => {
  expect(hasUnsentCorrections(uri, "sub", "head")).toBe(false);
  save({});
  expect(hasUnsentCorrections(uri, "sub", "head")).toBe(false);
  save({ lines: [], review: undefined });
  expect(hasUnsentCorrections(uri, "sub", "head")).toBe(false);
});
