import { useEffect, useLayoutEffect, useReducer, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

const EMBED_PREFIX = "https://www.youtube-nocookie.com/embed/";
const EMBED_ORIGIN = "https://www.youtube-nocookie.com";
// Seeking makes the embed buffer and fall behind again, so small drifts are
// closed by briefly changing speed and only large ones seek.
const SEEK_DRIFT_S = 1;
const NUDGE_START_S = 0.08;
const NUDGE_STOP_S = 0.03;
const NUDGE_RATE = 0.25;
const SEEK_COOLDOWN_MS = 2000;
const CHECK_MS = 250;
// With no view left the parked player is dropped, so it stops downloading.
const IDLE_UNLOAD_MS = 5000;

type Fit = "cover" | "contain";
type Slot = { host: HTMLElement; fit: Fit };
type Movable = Element & {
  moveBefore?: (node: Node, child: Node | null) => void;
};

export function youtubeEmbedId(url: string | undefined): string | undefined {
  if (!url?.startsWith(EMBED_PREFIX)) return undefined;
  const id = url.slice(EMBED_PREFIX.length).split(/[?#/]/)[0];
  return /^[A-Za-z0-9_-]{8,20}$/.test(id) ? id : undefined;
}

/** One embed for the playing song, moved between views instead of reloaded. */
class EmbedPlayer {
  id: string | null = null;
  shown = false;
  failed = false;
  private frame: HTMLIFrameElement | null = null;
  private parking: HTMLDivElement | null = null;
  private slots: Slot[] = [];
  private listeners = new Set<() => void>();
  private observer: ResizeObserver | null = null;
  private timer = 0;
  private idle = 0;
  private ready = false;
  private playing = false;
  private song: { ms?: number; at: number } = { at: 0 };
  private clock = { time: 0, at: 0, state: -1 };
  private lastSeek = 0;
  private rate = 1;
  private wanted: "play" | "pause" | null = null;

  constructor() {
    window.addEventListener("message", this.onMessage);
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  update(playing: boolean, syncTimeMs?: number) {
    this.playing = playing;
    this.song = { ms: syncTimeMs, at: performance.now() };
    if (this.ready) this.sync();
  }

  attach(id: string, slot: Slot, playing: boolean, syncTimeMs?: number) {
    window.clearTimeout(this.idle);
    this.playing = playing;
    this.song = { ms: syncTimeMs, at: performance.now() };
    if (this.id !== id) this.load(id);
    this.slots.push(slot);
    this.place();
    return () => {
      this.slots = this.slots.filter((item) => item !== slot);
      this.place();
      if (!this.slots.length) {
        this.idle = window.setTimeout(() => this.unload(), IDLE_UNLOAD_MS);
      }
    };
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }

  private send(func: string, args: unknown[] = []) {
    this.frame?.contentWindow?.postMessage(
      JSON.stringify({
        event: "command",
        func,
        args,
        id: 1,
        channel: "widget",
      }),
      EMBED_ORIGIN,
    );
  }

  private load(id: string) {
    this.unload();
    this.id = id;
    const params = new URLSearchParams({
      autoplay: this.playing ? "1" : "0",
      mute: "1",
      controls: "0",
      disablekb: "1",
      fs: "0",
      iv_load_policy: "3",
      cc_load_policy: "0",
      playsinline: "1",
      rel: "0",
      enablejsapi: "1",
      vq: "hd1080",
      origin: window.location.origin,
      start: String(Math.floor((this.song.ms ?? 0) / 1000)),
    });
    const frame = document.createElement("iframe");
    frame.src = `${EMBED_PREFIX}${id}?${params}`;
    frame.title = "Music video";
    frame.allow = "autoplay; encrypted-media";
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    frame.tabIndex = -1;
    frame.style.opacity = "0";
    frame.addEventListener("load", () =>
      frame.contentWindow?.postMessage(
        JSON.stringify({ event: "listening", id: 1, channel: "widget" }),
        EMBED_ORIGIN,
      ),
    );
    this.frame = frame;
    this.timer = window.setInterval(() => {
      if (this.ready) this.sync();
    }, CHECK_MS);
    this.emit();
  }

  private unload() {
    window.clearInterval(this.timer);
    window.clearTimeout(this.idle);
    this.observer?.disconnect();
    this.frame?.remove();
    this.frame = null;
    this.id = null;
    this.ready = false;
    this.shown = false;
    this.failed = false;
    this.clock = { time: 0, at: 0, state: -1 };
    this.lastSeek = 0;
    this.rate = 1;
    this.wanted = null;
    this.emit();
  }

  private parkingLot() {
    if (!this.parking) {
      const lot = document.createElement("div");
      lot.setAttribute("aria-hidden", "true");
      lot.style.cssText =
        "position:fixed;left:-10000px;top:0;width:640px;height:360px;pointer-events:none;";
      document.body.appendChild(lot);
      this.parking = lot;
    }
    return this.parking;
  }

  private place() {
    const frame = this.frame;
    if (!frame) return;
    const slot = this.slots.at(-1);
    const parent: Movable = slot?.host ?? this.parkingLot();
    if (frame.parentElement !== parent) {
      // moveBefore keeps the frame's page alive; appendChild would reload it.
      try {
        if (frame.isConnected && parent.moveBefore)
          parent.moveBefore(frame, null);
        else parent.appendChild(frame);
      } catch {
        parent.appendChild(frame);
      }
    }
    this.observer?.disconnect();
    this.observer = null;
    if (!slot) return;
    const resize = () => this.size(slot);
    resize();
    this.observer = new ResizeObserver(resize);
    this.observer.observe(slot.host);
  }

  private size({ host, fit }: Slot) {
    const frame = this.frame;
    const { width, height } = host.getBoundingClientRect();
    if (!frame || !width || !height) return;
    if (fit === "contain") {
      frame.style.width = `${width}px`;
      frame.style.height = `${height}px`;
      return;
    }
    const videoHeight = Math.max(height, (width * 9) / 16);
    frame.style.width = `${(videoHeight * 16) / 9}px`;
    frame.style.height = `${videoHeight}px`;
  }

  private setRate(next: number) {
    if (this.rate === next) return;
    const now = performance.now();
    const { time, at, state } = this.clock;
    if (state === 1) {
      this.clock = {
        time: time + ((now - at) / 1000) * this.rate,
        at: now,
        state,
      };
    }
    this.rate = next;
    this.send("setPlaybackRate", [next]);
  }

  private sync(force = false) {
    const { ms, at: songAt } = this.song;
    if (ms === undefined) return;
    const now = performance.now();
    // Views re-render on their own schedule, so carry the song time forward.
    const target = (this.playing ? ms + now - songAt : ms) / 1000;
    const { time, at, state } = this.clock;
    const estimate =
      state === 1 ? time + ((now - at) / 1000) * this.rate : time;
    const drift = estimate - target;
    if (
      (force || Math.abs(drift) > SEEK_DRIFT_S) &&
      now - this.lastSeek > SEEK_COOLDOWN_MS
    ) {
      this.lastSeek = now;
      this.setRate(1);
      this.clock = { time: target, at: now, state };
      this.send("seekTo", [target, true]);
    } else if (!this.playing || state !== 1) {
      this.setRate(1);
    } else if (Math.abs(drift) > NUDGE_START_S) {
      this.setRate(drift < 0 ? 1 + NUDGE_RATE : 1 - NUDGE_RATE);
    } else if (Math.abs(drift) < NUDGE_STOP_S) {
      this.setRate(1);
    }
    if (this.playing && state !== 1 && state !== 3 && this.wanted !== "play") {
      this.wanted = "play";
      this.send("playVideo");
    }
    if (!this.playing && state === 1 && this.wanted !== "pause") {
      this.wanted = "pause";
      this.send("pauseVideo");
    }
  }

  private onMessage = (event: MessageEvent) => {
    if (
      !this.frame ||
      event.origin !== EMBED_ORIGIN ||
      event.source !== this.frame.contentWindow ||
      typeof event.data !== "string"
    ) {
      return;
    }
    let data: { event?: string; info?: unknown };
    try {
      data = JSON.parse(event.data);
    } catch {
      return;
    }
    if (data.event === "onReady") {
      this.ready = true;
      this.send("mute");
      // Deprecated and often ignored; the player size usually decides.
      this.send("setPlaybackQuality", ["hd1080"]);
      this.sync(true);
      // An unstarted embed shows only its thumbnail; play briefly so the
      // frame at the song's position appears, then pause on it.
      if (!this.playing) this.send("playVideo");
    } else if (data.event === "onError") {
      this.failed = true;
      this.emit();
    } else if (data.event === "infoDelivery" && data.info) {
      const info = data.info as { currentTime?: number; playerState?: number };
      if (typeof info.currentTime === "number") {
        this.clock = {
          ...this.clock,
          time: info.currentTime,
          at: performance.now(),
        };
      }
      if (typeof info.playerState === "number") {
        const state = info.playerState;
        this.clock = { ...this.clock, state };
        if (
          (state === 1 && this.wanted === "play") ||
          (state === 2 && this.wanted === "pause")
        ) {
          this.wanted = null;
        }
        if (state === 1) {
          if (!this.playing) this.send("pauseVideo");
          if (!this.shown) {
            this.shown = true;
            this.frame.style.opacity = "1";
            this.emit();
          }
        }
      }
    }
  };
}

// Views showing the streamed picture; the player streams while any does.
let streaming = 0;

/** The signed-in YouTube Music player's own picture, for videos YouTube keeps
 *  out of embedded players, such as age-restricted ones. */
function StreamedVideo({ poster }: { poster?: string }) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (streaming++ === 0)
      void invoke("ytm_video_frames", { on: true }).catch(() => undefined);
    const stop = listen<string>("ytm-ad-frame", (event) => {
      if (image.current) image.current.src = event.payload;
    });
    return () => {
      void stop.then((unlisten) => unlisten());
      if (--streaming === 0)
        void invoke("ytm_video_frames", { on: false }).catch(() => undefined);
    };
  }, []);
  // src is set only through the ref, so re-renders never put the poster back.
  useLayoutEffect(() => {
    if (image.current && poster && !image.current.src)
      image.current.src = poster;
  }, [poster]);
  return <img ref={image} alt="" className="youtube-embed-stream" />;
}

let shared: EmbedPlayer | null = null;
const player = () => (shared ??= new EmbedPlayer());

/** A muted YouTube embed that follows the song's clock. */
export function YouTubeVideo({
  id,
  poster,
  playing,
  syncTimeMs,
  fit,
  onActive,
}: {
  id: string;
  poster?: string;
  playing: boolean;
  syncTimeMs?: number;
  fit: Fit;
  onActive?: (active: boolean) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  const latest = useRef({ playing, syncTimeMs });
  latest.current = { playing, syncTimeMs };
  useEffect(() => player().subscribe(rerender), []);
  // Layout effects run before React removes the old view, so the frame is
  // moved out while still in the page and never reloads.
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const { playing: on, syncTimeMs: ms } = latest.current;
    return player().attach(id, { host: element, fit }, on, ms);
  }, [id, fit]);
  useEffect(() => {
    player().update(playing, syncTimeMs);
  }, [playing, syncTimeMs]);
  const current = player().id === id;
  const shown = current && player().shown;
  const failed = current && player().failed;
  useEffect(() => {
    onActive?.(shown || failed);
  }, [shown, failed, onActive]);
  return (
    <div className={`youtube-embed youtube-embed-${fit}`}>
      {poster && !shown && !failed && <img src={poster} alt="" />}
      {failed && <StreamedVideo poster={poster} />}
      <div ref={host} className="youtube-embed-host" hidden={failed} />
    </div>
  );
}
