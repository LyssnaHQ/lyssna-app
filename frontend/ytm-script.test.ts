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
function page(ids: string[], videoDetails?: object, microformat?: object, fetch?: unknown) {
  const posts: any[] = [];
  const listeners: (() => void)[] = [];
  const requests: any[] = [];
  const playerEvents = new Map<string, (event: unknown) => void>();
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
    playerApi: {
      getPlayerResponse: () => (videoDetails ? { videoDetails, microformat } : null),
      addEventListener: (name: string, listener: (event: unknown) => void) =>
        playerEvents.set(name, listener),
    },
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
    fetch,
    structuredClone,
  });
  vi.advanceTimersByTime(300);
  return {
    posts,
    update,
    playerEvent: (name: string, event: unknown) => playerEvents.get(name)?.(event),
    requests,
    rpc: async (method: string, params: object) => {
      window.__LYSSNA_YTM_RECEIVE__({ type: "rpcRequest", id: "1", method, params });
      await vi.advanceTimersByTimeAsync(1);
      return posts.filter((post) => post.type === "rpcResponse").at(-1);
    },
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

describe("YouTube Music's artists", () => {
  const run = (text: string, pageType?: string, browseId?: string) =>
    pageType
      ? {
          text,
          navigationEndpoint: {
            browseEndpoint: {
              browseId,
              browseEndpointContextSupportedConfigs: {
                browseEndpointContextMusicConfig: { pageType },
              },
            },
          },
        }
      : { text };
  const artist = (name: string) =>
    run(name, "MUSIC_PAGE_TYPE_ARTIST", `UC${name}`);
  const entry = (videoId: string, type: string, byline: unknown[]): any => ({
    playlistPanelVideoRenderer: {
      videoId,
      title: { runs: [{ text: "Try Everything" }] },
      longBylineText: { runs: byline },
      shortBylineText: { runs: byline },
      navigationEndpoint: {
        watchEndpoint: {
          watchEndpointMusicSupportedConfigs: {
            watchEndpointMusicConfig: { musicVideoType: `MUSIC_VIDEO_TYPE_${type}` },
          },
        },
      },
    },
  });
  const album = [run(" • "), run("Zootopia", "MUSIC_PAGE_TYPE_ALBUM", "MPREb_z"), run(" • "), run("2016")];

  const queued = async (item: any) => {
    vi.useFakeTimers();
    const ytm = page(["playing"]);
    await vi.advanceTimersByTimeAsync(2000);
    ytm.update([item]);
    return ytm.posts.filter((post) => post.type === "storeState").at(-1).queue.items[0];
  };

  it("lists each artist whatever word joins them", async () => {
    const item = await queued(
      entry("a", "ATV", [artist("Shakira"), run(" a\u00a0"), artist("Disney"), ...album]),
    );
    expect(item.artists).toEqual([
      { id: "UCShakira", name: "Shakira" },
      { id: "UCDisney", name: "Disney" },
    ]);
  });

  it("keeps an artist who has no page", async () => {
    const item = await queued(
      entry("a", "ATV", [run("ordinary mondays"), run(", "), artist("Disney"), ...album]),
    );
    expect(item.artists).toEqual([
      { id: null, name: "ordinary mondays" },
      { id: "UCDisney", name: "Disney" },
    ]);
  });

  it("doesn't take an uploader or a show for an artist", async () => {
    const uploader = run("SILLYCOW", "MUSIC_PAGE_TYPE_USER_CHANNEL", "UCup");
    for (const item of [
      entry("a", "UGC", [uploader, run(" • "), run("823K views")]),
      entry("a", "UGC", [run("SILLYCOW"), run(" • "), run("823K views")]),
      entry("a", "PODCAST_EPISODE", [run("5d ago"), run(" • "), run("A show")]),
    ])
      expect((await queued(item)).artists).toEqual([]);
  });

  it("names the playing song's artists before the queue selects it", async () => {
    vi.useFakeTimers();
    const ytm = page(["before"], {
      videoId: "a",
      title: "Try Everything",
      author: "Shakira a\u00a0Disney",
      channelId: "UCShakira",
    });
    ytm.update([
      song("before", true),
      entry("a", "ATV", [artist("Shakira"), run(" a\u00a0"), artist("Disney"), ...album]),
    ]);
    ytm.playerEvent("onVideoDataChange", { playertype: 1, type: "dataloaded" });
    const { details } = ytm.posts.filter((post) => post.type === "videoDetails").at(-1);
    expect(details.author).toBe("Shakira");
    expect(details.artists.map((one: any) => one.name)).toEqual(["Shakira", "Disney"]);
  });
});

describe("a YouTube Music song's release date", () => {
  const microformat = {
    microformatDataRenderer: {
      description: "Shakira & Disney",
      publishDate: "2018-10-26T01:56:12-07:00",
    },
  };
  const details = (type: string) => ({
    videoId: "a",
    title: "Try Everything",
    author: "Shakira",
    musicVideoType: `MUSIC_VIDEO_TYPE_${type}`,
  });
  const reported = async (type: string) => {
    vi.useFakeTimers();
    const ytm = page(["a"], details(type), microformat);
    await vi.advanceTimersByTimeAsync(2000);
    return ytm.posts.filter((post) => post.type === "videoDetails").at(-1).details.releaseDate;
  };

  it("isn't taken from the day YouTube published the song", async () => {
    expect(await reported("ATV")).toBeNull();
    expect(await reported("OMV")).toBe("2018-10-26");
  });

  it("comes from YouTube's own description", async () => {
    vi.useFakeTimers();
    const description =
      "Provided to YouTube by Universal Music Group\n\nReleased on: 2016-02-12\n\nProducer: StarGate";
    const fetch = vi.fn(async (_url: string, _init: any) => ({
      ok: true,
      json: async () => ({ videoDetails: { shortDescription: description } }),
    }));
    const ytm = page(["a"], details("ATV"), microformat, fetch);
    await vi.advanceTimersByTimeAsync(2000);
    const { data } = await ytm.rpc("getTrackMeta", { videoId: "a" });
    expect(data.description).toBe(description);
    const [, request] = fetch.mock.calls[0];
    expect(request.credentials).toBe("omit");
    expect(JSON.parse(request.body).context.client).toMatchObject({ clientName: "WEB", hl: "en" });
  });
});
