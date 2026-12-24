import { expect, test } from "vitest";
import names from "./emoji-names.json";
import { emojiMatch } from "./emoji-field";

const match = (text: string) => emojiMatch(text, text.length, names);

test("a finished shortcode is ready to become its emoji", () => {
  expect(match("nice :fire:")).toMatchObject({ start: 5, end: 11, done: true });
  expect(names.fire).toBe("🔥");
  expect(names.heart).toBe("❤️");
  expect(match(":notanemoji:")).toBeUndefined();
});

test("names are suggested from two letters on, the exact one first", () => {
  expect(match(":f")).toBeUndefined();
  expect(match(":FIRE")?.names[0]).toBe("fire");
  expect(match(":fir")?.names.length).toBeLessThanOrEqual(5);
});

test("times and words with a colon aren't shortcodes", () => {
  expect(match("at 0:42")).toBeUndefined();
  expect(match("note:fire")).toBeUndefined();
});
