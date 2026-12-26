import { readFileSync } from "node:fs";
import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

const SCRIPT = readFileSync("src/providers/ytm/script.js", "utf8");

const song = (videoId: string, selected = false) => ({
  playlistPanelVideoRenderer: { videoId, selected, title: { runs: [] } },
});
type Item = ReturnType<typeof song>;
const idOf = (item: Item) => item.playlistPanelVideoRenderer.videoId;

/** Runs the script over a page with YouTube Music's store and queue. */
function page(ids: string[]) {
  const posts: any[] = [];
  const listeners: (() => void)[] = [];
  const requests: any[] = [];
  let state: any = {
    queue: {
      items: ids.map((id, index) => song(id, index === 0)),
      automixItems: [],
    },
  };
  const update = (items: Item[]) => {
    state = { ...state, queue: { ...state.queue, items } };
    listeners.forEach((listener) => listener());
  };
  const store = {
    getState: () => state,
    subscribe: (listener: () => void) => listeners.push(listener),
    dispatch: (action: any) => {
      const items: Item[] = [...state.queue.items];
      if (action.type === "ADD_ITEMS")
        items.splice(action.payload.index, 0, ...action.payload.items);
      else if (action.type === "REMOVE_ITEM") items.splice(action.payload, 1);
      else return;
      update(items);
    },
  };
  const app = {
    store,
    dispatchEvent: (event: any) => {
      const request = event.detail.args[1];
      requests.push(request);
      const id = request.queueAddEndpoint?.queueTarget.videoId;
      event.detail.returnValue.push({
        ajaxPromise: Promise.resolve({
          data: { queueDatas: [{ content: song(id) }] },
        }),
      });
    },
  };
  const player = {
    playerApi: { getPlayerResponse: () => null, addEventListener() {} },
  };
  class CustomEvent {
    detail: any;
    constructor(_: string, init: any) {
      this.detail = init.detail;
    }
  }
  const window: any = {
    location: { hostname: "music.youtube.com" },
    __lyssnaYtmPost: (json: string) => posts.push(JSON.parse(json)),
    setTimeout,
    addEventListener() {},
  };
  window.self = window.top = window;
  const document = {
    cookie: "",
    readyState: "complete",
    addEventListener() {},
    getElementById: () => null,
    querySelectorAll: () => [],
    querySelector: (selector: string) =>
      selector === "ytmusic-app"
        ? app
        : selector === "ytmusic-player"
          ? player
          : null,
  };
  class HTMLMediaElement {
    get volume() {
      return 1;
    }
    set volume(_: number) {}
  }
  vm.runInNewContext(SCRIPT, {
    window,
    document,
    CustomEvent,
    HTMLMediaElement,
    setInterval,
    setTimeout,
    clearTimeout,
    console,
  });
  vi.advanceTimersByTime(300);
  return {
    requests,
    send: async (command: string, ...args: unknown[]) => {
      window.__LYSSNA_YTM_RECEIVE__({ type: "command", command, args });
      await vi.advanceTimersByTimeAsync(1);
    },
    /** What the host shows: the songs after the playing one, and how many of
     *  them the listener queued. */
    shown: () => {
      const { queue } = posts.filter((post) => post.type === "storeState").at(-1);
      return {
        next: queue.items
          .slice(queue.selectedIndex + 1)
          .map((item: any) => item.videoId),
        queued: queue.queued,
      };
    },
    playing: (id: string) =>
      update(
        state.queue.items.map((item: Item) => song(idOf(item), idOf(item) === id)),
      ),
  };
}

describe("the YouTube Music queue", () => {
  vi.useFakeTimers();
  afterEach(() => vi.clearAllTimers());

  it("puts added songs after the playing one, in the order they were added", async () => {
    const ytm = page(["a", "b", "c"]);
    await ytm.send("queueAdd", { videoId: "x" });
    await ytm.send("queueAdd", { videoId: "y" });
    expect(ytm.shown()).toEqual({ next: ["x", "y", "b", "c"], queued: 2 });
    await ytm.send("queueAdd", { videoId: "z", next: true });
    expect(ytm.shown()).toEqual({ next: ["z", "x", "y", "b", "c"], queued: 3 });
  });

  it("counts down the queued songs as they play", async () => {
    const ytm = page(["a", "b"]);
    await ytm.send("queueAdd", { videoId: "x" });
    await ytm.send("queueAdd", { videoId: "y" });
    ytm.playing("x");
    expect(ytm.shown()).toEqual({ next: ["y", "b"], queued: 1 });
    await ytm.send("queueAdd", { videoId: "z" });
    expect(ytm.shown()).toEqual({ next: ["y", "z", "b"], queued: 2 });
    ytm.playing("b");
    expect(ytm.shown()).toEqual({ next: [], queued: 0 });
  });

  it("removes one song, queued or not", async () => {
    const ytm = page(["a", "b", "c"]);
    await ytm.send("queueAdd", { videoId: "x" });
    await ytm.send("queueAdd", { videoId: "y" });
    await ytm.send("queueRemoveVideo", "x");
    expect(ytm.shown()).toEqual({ next: ["y", "b", "c"], queued: 1 });
    await ytm.send("queueRemoveVideo", "b");
    expect(ytm.shown()).toEqual({ next: ["y", "c"], queued: 1 });
    await ytm.send("queueRemoveVideo", "a");
    expect(ytm.shown()).toEqual({ next: ["y", "c"], queued: 1 });
  });

  it("clears only what was queued", async () => {
    const ytm = page(["a", "b", "c"]);
    await ytm.send("queueClear");
    expect(ytm.shown()).toEqual({ next: ["b", "c"], queued: 0 });
    await ytm.send("queueAdd", { videoId: "x" });
    await ytm.send("queueAdd", { videoId: "y" });
    await ytm.send("queueClear");
    expect(ytm.shown()).toEqual({ next: ["b", "c"], queued: 0 });
  });
});
