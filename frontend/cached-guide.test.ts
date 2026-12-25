import { beforeEach, expect, it, vi } from "vitest";
import { cachedGuide } from "./cached-guide";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("./bridge", () => ({ rpc }));

const stored = new Map<string, string>();
const open = () =>
  cachedGuide<{ version: string }, { version: string }>(
    "words",
    "key",
    { version: "" },
    (data) => {
      if (!data.version) throw new Error("Unsupported");
      return data;
    },
  );

beforeEach(() => {
  vi.useFakeTimers();
  rpc.mockReset();
  stored.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
});

it("starts empty, downloads once and reopens the saved copy offline", async () => {
  rpc.mockResolvedValue(["tag", '{"version":"1"}']);
  const guide = open();
  const heard = vi.fn();
  guide.subscribe(heard);
  expect(guide.get().version).toBe("");
  await Promise.all([guide.refresh(), guide.refresh()]);
  await guide.refresh();
  expect(guide.get().version).toBe("1");
  expect(heard).toHaveBeenCalledTimes(1);
  expect(rpc).toHaveBeenCalledTimes(1);

  rpc.mockRejectedValue(new Error("offline"));
  const reopened = open();
  expect(reopened.get().version).toBe("1");
  await reopened.refresh();
  expect(rpc).toHaveBeenLastCalledWith("words", { etag: "tag" });
  expect(reopened.get().version).toBe("1");
});

it("tries again by itself until the first download works", async () => {
  rpc.mockRejectedValueOnce(new Error("offline"));
  rpc.mockResolvedValue(["tag", '{"version":"1"}']);
  const guide = open();
  await guide.refresh();
  expect(guide.get().version).toBe("");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(guide.get().version).toBe("1");
});

it("keeps a working copy when a newer one can't be used", async () => {
  rpc.mockResolvedValueOnce(["a", '{"version":"1"}']);
  const guide = open();
  await guide.refresh();
  rpc.mockResolvedValue(["b", "{}"]);
  await guide.refresh("1");
  expect(rpc).toHaveBeenCalledTimes(1);
  await guide.refresh("2");
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(guide.get().version).toBe("1");
});
