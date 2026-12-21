import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loudness, volumeDuck } from "./volume-duck";

let volume = 80;
const sent: number[] = [];
const player = {
  read: () => volume,
  send: (value: number) => {
    volume = value;
    sent.push(value);
    volumeDuck.noticed();
  },
};

beforeEach(() => {
  vi.useFakeTimers();
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  });
  volume = 80;
  sent.length = 0;
});
afterEach(() => {
  volumeDuck.noticed();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("eases the volume down in small steps and back to where it was", () => {
  volumeDuck.lower(player);
  vi.advanceTimersByTime(3000);
  expect(volume).toBe(64);
  expect(volumeDuck.chosen).toBe(80);
  const steps = sent.map(
    (value, index) => (index ? sent[index - 1] : 80) - value,
  );
  expect(Math.max(...steps)).toBeLessThanOrEqual(3);
  expect(Math.min(...steps)).toBeGreaterThan(0);
  volumeDuck.restore();
  vi.advanceTimersByTime(4000);
  expect(volume).toBe(80);
  expect(volumeDuck.chosen).toBeUndefined();
  expect(localStorage.getItem("lyssna.volume-duck")).toBeNull();
});

it("keeps the music audible at low volumes", () => {
  volume = 10;
  volumeDuck.lower(player);
  vi.advanceTimersByTime(3000);
  expect(volume).toBe(5);
});

it("follows the player's volume curve", () => {
  expect(loudness(1)).toBe(1);
  expect(loudness(0.8)).toBeCloseTo(0.316, 3);
  expect(loudness(0.05)).toBeCloseTo(0.0028, 4);
  expect(loudness(0)).toBe(0);
});

it("leaves a volume the listener sets alone", () => {
  volumeDuck.lower(player);
  vi.advanceTimersByTime(1000);
  volume = 50;
  volumeDuck.noticed();
  volumeDuck.restore();
  vi.advanceTimersByTime(5000);
  expect(volume).toBe(50);
});

it("lets go when another device changes the volume", () => {
  volumeDuck.lower(player);
  vi.advanceTimersByTime(3000);
  volume = 100;
  volumeDuck.restore();
  vi.advanceTimersByTime(5000);
  expect(volume).toBe(100);
});

it("puts the volume back after closing part way", () => {
  localStorage.setItem("lyssna.volume-duck", '{"base":80,"low":28}');
  volume = 28;
  volumeDuck.recover(player);
  expect(volume).toBe(80);
  localStorage.setItem("lyssna.volume-duck", '{"base":80,"low":28}');
  volume = 90;
  volumeDuck.recover(player);
  expect(volume).toBe(90);
});
