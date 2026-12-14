import { expect, test } from "vitest";
import { fill, key, pairLines, readGoogle } from "./translate";

test("Genius lines pair up by section and place", () => {
  const pairs = pairLines(
    "[Verse 1]\n紅蓮の華よ\n咲き誇れ\n[Chorus]\n強くなれる\n理由を知った\n余分",
    "[Verse 1]\nO crimson lotus\nBloom proudly\n[Chorus]\nI found the reason\nI can become strong",
  );
  expect(pairs.get(key("紅蓮の華よ"))).toBe("O crimson lotus");
  expect(pairs.get(key("咲き誇れ"))).toBe("Bloom proudly");
  expect(pairs.get(key("強くなれる"))).toBeUndefined();
});

test("lines already in English are left alone", async () => {
  const known = new Map([
    [key("紅蓮の華よ"), "O crimson lotus"],
    [key("Yeah!"), "Yeah"],
  ]);
  const out = await fill(
    ["Ooh", "愛してる", "I love you", "紅蓮の華よ", "Yeah!"],
    known,
    async (wanted) => {
      expect(wanted).toEqual(["Ooh", "愛してる", "I love you"]);
      return [["ooh", "I love you", "I love you."], "ja"];
    },
  );
  expect(out.lines).toEqual(["", "I love you", "", "O crimson lotus", ""]);
  expect(out.from_genius).toBe(1);
});

test("Google segments join back into lines", () => {
  expect(
    readGoogle([
      [
        ["All people are born free\n", "Allen Menschen sind frei geboren\n"],
        ["There is no doubt about that", "Daran gibt es keinen Zweifel"],
      ],
      null,
      "de",
    ]),
  ).toEqual([
    ["All people are born free", "There is no doubt about that"],
    "de",
  ]);
});
