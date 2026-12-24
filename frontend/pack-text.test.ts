import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isPacked, packText, unpackText } from "./pack-text";
import { DRAFT_PREFIX, loadDraft, packDrafts, writeDraft } from "./ttml-saves";

const draft = (word: string, count = 400) => ({
  text: word,
  lines: [
    {
      background: false,
      opposite: false,
      units: Array.from({ length: count }, (_, index) => ({
        text: `${word}${index % 7}`,
        joined: false,
        start: index * 311,
        end: index * 311 + 290,
      })),
    },
  ],
});

describe("packed text", () => {
  it("comes back exactly as it was", () => {
    let mixed = "";
    for (let at = 0, seed = 7; at < 200_000; at++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      mixed += String.fromCodePoint(32 + ((seed >> 8) % 3000));
    }
    for (const text of ["", "a", "aaaaaaaaa", "愛してる 🎵 café", mixed])
      expect(unpackText(packText(text))).toBe(text);
    expect(unpackText("plain")).toBe("plain");
  });

  it("shrinks a draft well below its size", () => {
    const text = JSON.stringify(draft("hello"));
    expect(packText(text).length).toBeLessThan(text.length / 3);
  });
});

describe("drafts in full storage", () => {
  const kept = new Map<string, string>();
  let room = Infinity;
  beforeEach(() => {
    kept.clear();
    room = Infinity;
    vi.stubGlobal("localStorage", {
      get length() {
        return kept.size;
      },
      key: (index: number) => [...kept.keys()][index] ?? null,
      getItem: (key: string) => kept.get(key) ?? null,
      removeItem: (key: string) => kept.delete(key),
      setItem: (key: string, value: string) => {
        let size = key.length + value.length;
        for (const [name, held] of kept)
          if (name !== key) size += name.length + held.length;
        if (size > room) throw new Error("QuotaExceededError");
        kept.set(key, value);
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("packs other songs to make room for the one being saved", () => {
    writeDraft("a", draft("one"));
    writeDraft("b", draft("two"));
    room = [...kept].reduce(
      (sum, [key, text]) => sum + key.length + text.length,
      10,
    );
    expect(writeDraft("c", draft("three"))).toBe(true);
    expect(isPacked(kept.get(`${DRAFT_PREFIX}a`)!)).toBe(true);
    expect(loadDraft("a")).toEqual(draft("one"));
    expect(loadDraft("b")).toEqual(draft("two"));
    expect(loadDraft("c")).toEqual(draft("three"));
  });

  it("says when a draft could not be saved, keeping the last copy", () => {
    writeDraft("a", draft("old", 5));
    room = 700;
    expect(writeDraft("a", draft("new"))).toBe(false);
    expect(loadDraft("a")).toEqual(draft("old", 5));
  });

  it("leaves a few drafts alone", () => {
    writeDraft("a", draft("one"));
    packDrafts("b");
    expect(isPacked(kept.get(`${DRAFT_PREFIX}a`)!)).toBe(false);
  });
});
