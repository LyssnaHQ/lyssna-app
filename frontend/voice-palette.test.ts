import { describe, expect, it } from "vitest";
import {
  artistKey,
  averageVoiceColor,
  suggestVoiceColors,
  withoutStoredColors,
  type StoredVoiceColor,
} from "./voice-palette";
import { shownVoicePalette } from "./voice-suggestions";

const stored = new Map<string, StoredVoiceColor>(
  [
    ["Mira", "#3366ff"],
    ["Aiko", "#ff4455"],
  ].map(([name, color]) => [
    artistKey(name),
    { name, color, source: "upload" },
  ]),
);
const none = new Map<string, string>();
const kept = new Set<string>();
const saturation = (hex: string) => {
  const channels = hex
    .slice(1)
    .match(/../g)!
    .map((channel) => parseInt(channel, 16));
  return Math.max(...channels) - Math.min(...channels);
};

describe("voice colour suggestions", () => {
  it("compares artists' names as the API does", () => {
    expect(artistKey("  Beyonce\u0301   Knowles ")).toBe("beyoncé knowles");
  });

  it("blends in any order without fading to grey", () => {
    const blend = averageVoiceColor(["#3366ff", "#ff4455"]);
    expect(blend).toMatch(/^#[0-9a-f]{6}$/);
    expect(averageVoiceColor(["#ff4455", "#3366ff"])).toBe(blend);
    expect(saturation(blend)).toBeGreaterThan(80);
    expect(averageVoiceColor(["#58C7FF", "#58c7ff"])).toBe("#58c7ff");
    expect(averageVoiceColor(["#000000", "#ffffff"])).toMatch(
      /^#([0-9a-f]{2})\1\1$/,
    );
  });

  it("suggests a lone singer's stored colour", () => {
    const found = suggestVoiceColors(["Mira", "MIRA"], none, stored, kept);
    expect(found.size).toBe(1);
    expect(found.get("mira")?.color).toBe("#3366ff");
  });

  it("blends a group only when every member has a colour", () => {
    const found = suggestVoiceColors(
      ["Mira", "Aiko & Mira", "Mira & Ren"],
      none,
      stored,
      kept,
    );
    expect(found.get("mira")?.color).toBe("#3366ff");
    expect(found.get("aiko & mira")).toEqual({
      color: averageVoiceColor(["#3366ff", "#ff4455"]),
      from: ["Aiko", "Mira"],
    });
    expect(found.has("mira & ren")).toBe(false);
  });

  it("blends the colour picked for a member in this song", () => {
    const found = suggestVoiceColors(
      ["Mira", "Mira & Aiko"],
      new Map([["mira", "#22cc55"]]),
      stored,
      kept,
    );
    expect(found.get("aiko & mira")?.color).toBe(
      averageVoiceColor(["#22cc55", "#ff4455"]),
    );
  });

  it("shows suggestions behind picks and leaves out those turned down", () => {
    const shown = shownVoicePalette(
      ["Mira", "Aiko", "Mira & Aiko"],
      new Map([["mira", "#22cc55"]]),
      stored,
      new Set(["aiko"]),
    );
    expect([...shown]).toEqual([["mira", "#22cc55"]]);
  });

  it("drops a submission's colours where Lyssna stores one", () => {
    const sent = new Map([
      ["mira", "#22cc55"],
      ["ren", "#ffda68"],
      ["aiko & mira", "#ffffff"],
      ["mira & ren", "#b59bff"],
    ]);
    const left = withoutStoredColors(
      ["Mira", "Ren", "Mira & Aiko", "Mira & Ren"],
      sent,
      stored,
    );
    expect([...left.keys()]).toEqual(["ren", "mira & ren"]);
  });
});
