import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useSyncExternalStore,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { AppState } from "./state";

const EMBED_PREFIX = "https://www.youtube-nocookie.com/embed/";
const EMBED_ORIGIN = "https://www.youtube-nocookie.com";
// Seeking makes the embed buffer and fall behind again, so small drifts are
// closed by briefly changing speed and only large ones seek.
const SEEK_DRIFT_S = 1;
const AUDIO_SEEK_DRIFT_S = 1.5;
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

// Videos the hidden YouTube Music player is itself playing: the app marks
// their URL with #live, and they show that player's picture, not an embed.
const liveIds = new Set<string>();

// A Spotify song's video can be timed apart from its audio: video time is
// the song's time plus this.
let shiftMs = 0;
export function setVideoShift(ms: number) {
  if (shiftMs === ms) return;
  shiftMs = ms;
  shared?.resync();
}

/** Where the embed's own video is, for when it drives playback. */
export type EmbedClock = {
  videoId: string;
  playing: boolean;
  positionMs: number;
  durationMs: number;
  observedAt: number;
  ended: boolean;
  /** YouTube won't play it here, e.g. an age-restricted video. */
  failed: boolean;
  seekRevision: number;
};
let embedClock: EmbedClock | null = null;
const clockListeners = new Set<() => void>();
// The lyrics clock wants a fresh reading at least every half second while
// playing, as Lyssna's own audio gives, so every reading goes out.
function publishClock(next: EmbedClock | null) {
  if (!embedClock && !next) return;
  embedClock = next;
  clockListeners.forEach((listener) => listener());
}
export function useEmbedClock() {
  return useSyncExternalStore(
    (listener) => {
      clockListeners.add(listener);
      return () => {
        clockListeners.delete(listener);
      };
    },
    () => embedClock,
  );
}

/** While on, the embed is the song's clock: it plays, pauses and seeks on
 *  command instead of following the song's time. */
export function setEmbedDriving(on: boolean, playing = false) {
  player().setDriving(on, playing);
}
export function embedPositionMs() {
  if (!embedClock) return 0;
  const { positionMs, playing, observedAt } = embedClock;
  return positionMs + (playing ? Date.now() - observedAt : 0);
}
export function controlEmbed(
  command: "play" | "pause" | "seek",
  positionMs?: number,
) {
  shared?.control(command, positionMs);
}

export function setEmbedAudio(enabled: boolean, volumePercent: number) {
  if (enabled) player().setAudio(true, volumePercent);
  else shared?.setAudio(false, volumePercent);
}

export function youtubeEmbedId(url: string | undefined): string | undefined {
  if (!url?.startsWith(EMBED_PREFIX)) return undefined;
  const id = url.slice(EMBED_PREFIX.length).split(/[?#/]/)[0];
  if (!/^[A-Za-z0-9_-]{8,20}$/.test(id)) return undefined;
  if (url.endsWith("#live")) liveIds.add(id);
  return id;
}

/** The state with a YouTube Music song's video taken out, where videos are
 *  off. The cover shows in its place. */
export function withVideoSetting(state: AppState): AppState {
  return state.settings.ytm_music_videos === false &&
    state.playback.item?.uri.startsWith("ytm:") &&
    youtubeEmbedId(state.canvas_url)
    ? { ...state, canvas_url: undefined }
    : state;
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
  private audioEnabled = false;
  private volume = 100;
  private spotifyMuted = false;
  private driving = false;
  private duration = 0;
  private seekRevision = 0;

  constructor() {
    window.addEventListener("message", this.onMessage);
  }

  private setSpotifyMuted(muted: boolean) {
    if (this.spotifyMuted === muted) return;
    this.spotifyMuted = muted;
    void invoke("set_video_audio_mute", { muted }).catch(() => undefined);
  }

  setAudio(enabled: boolean, volumePercent: number) {
    this.audioEnabled = enabled;
    this.volume = Math.max(0, Math.min(100, Math.round(volumePercent)));
    if (!enabled) {
      if (this.ready) this.send("mute");
      this.setSpotifyMuted(false);
      return;
    }
    if (this.ready && this.shown && !this.failed && this.playing)
      this.applyVolume();
  }

  // YouTube's unMute brings back the last audible level, so 0% stays muted.
  private applyVolume() {
    this.send("setVolume", [this.volume]);
    this.send(this.volume > 0 ? "unMute" : "mute");
    this.setSpotifyMuted(true);
  }

  resync() {
    if (this.ready) this.sync(true);
  }

  setDriving(on: boolean, playing: boolean) {
    this.driving = on;
    if (!on) {
      publishClock(null);
      return;
    }
    // The song's state now comes from this player, so it keeps its own
    // intent instead of taking it back from the views.
    this.playing = playing;
    if (this.ready) this.sync();
    this.publish();
  }

  control(command: "play" | "pause" | "seek", positionMs?: number) {
    if (!this.driving || !this.ready) return;
    const now = performance.now();
    if (command === "seek" && positionMs !== undefined) {
      const time = Math.max(0, positionMs) / 1000;
      this.lastSeek = now;
      this.seekRevision += 1;
      this.clock = { ...this.clock, time, at: now };
      this.send("seekTo", [time, true]);
    } else {
      this.playing = command === "play";
      this.wanted = this.playing ? "play" : "pause";
      this.send(command === "play" ? "playVideo" : "pauseVideo");
      if (this.playing) this.setAudio(this.audioEnabled, this.volume);
    }
    this.publish();
  }

  private publish() {
    if (!this.driving || !this.id) return;
    const now = performance.now();
    const { time, at, state } = this.clock;
    const playing = state === 1 || (state === 3 && this.playing);
    publishClock({
      videoId: this.id,
      playing,
      positionMs: Math.round(
        (state === 1 ? time + ((now - at) / 1000) * this.rate : time) * 1000,
      ),
      durationMs: this.duration,
      observedAt: Date.now(),
      ended: state === 0,
      failed: this.failed,
      seekRevision: this.seekRevision,
    });
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  update(playing: boolean, syncTimeMs?: number) {
    if (!this.driving) this.playing = playing;
    this.song = { ms: syncTimeMs, at: performance.now() };
    if (this.ready) this.sync();
  }

  attach(id: string, slot: Slot, playing: boolean, syncTimeMs?: number) {
    window.clearTimeout(this.idle);
    if (!this.driving) this.playing = playing;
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
      start: String(
        Math.max(0, Math.floor(((this.song.ms ?? 0) + shiftMs) / 1000)),
      ),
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
      if (!this.ready) return;
      this.sync();
      this.publish();
    }, CHECK_MS);
    this.emit();
  }

  private unload() {
    this.setSpotifyMuted(false);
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
    this.duration = 0;
    this.lastSeek = 0;
    this.rate = 1;
    this.wanted = null;
    if (this.driving) publishClock(null);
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
    if (this.driving) {
      // A catch-up nudge left over from following the song would otherwise
      // stick, as nothing below resets it.
      this.setRate(1);
      const { state } = this.clock;
      if (
        this.playing &&
        state !== 1 &&
        state !== 3 &&
        state !== 0 &&
        this.wanted !== "play"
      ) {
        this.wanted = "play";
        this.send("playVideo");
      }
      if (!this.playing && state === 1 && this.wanted !== "pause") {
        this.wanted = "pause";
        this.send("pauseVideo");
      }
      return;
    }
    const { ms, at: songAt } = this.song;
    if (ms === undefined) return;
    const now = performance.now();
    // Views re-render on their own schedule, so carry the song time forward.
    const target =
      Math.max(0, (this.playing ? ms + now - songAt : ms) + shiftMs) / 1000;
    const { time, at, state } = this.clock;
    const estimate =
      state === 1 ? time + ((now - at) / 1000) * this.rate : time;
    const drift = estimate - target;
    const seekDrift = this.audioEnabled ? AUDIO_SEEK_DRIFT_S : SEEK_DRIFT_S;
    const cooldown = Math.abs(drift) > 3 ? 350 : SEEK_COOLDOWN_MS;
    if (
      (force || Math.abs(drift) > seekDrift) &&
      now - this.lastSeek > cooldown
    ) {
      this.lastSeek = now;
      this.setRate(1);
      this.clock = { time: target, at: now, state };
      this.send("seekTo", [target, true]);
    } else if (this.audioEnabled || !this.playing || state !== 1) {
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
      this.setSpotifyMuted(false);
      this.publish();
      this.emit();
    } else if (data.event === "infoDelivery" && data.info) {
      const info = data.info as {
        currentTime?: number;
        playerState?: number;
        duration?: number;
      };
      if (typeof info.duration === "number" && info.duration > 0)
        this.duration = Math.round(info.duration * 1000);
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
          if (this.audioEnabled && this.playing) this.applyVolume();
        }
      }
      this.publish();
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

const LIVE_TRIES = 3;
// Frames stopping this long while the song plays means the picture froze.
const LIVE_STALL_MS = 4000;
// Further apart than this the copy seeks; closer, it gently changes speed,
// since a seek would stall it.
const MIRROR_SEEK_S = 0.4;
const MIRROR_NUDGE = 0.05;
// A seek takes a moment, during which the song moves on.
const MIRROR_SEEK_LEAD_S = 0.08;
const LIVE_IDLE_MS = 60_000;

type MirrorOp = {
  op: string;
  n?: number;
  mime?: string;
  value?: number | string | null;
  start?: number;
  end?: number;
  data?: Uint8Array<ArrayBuffer>;
};
type Clock = { t: number; p: boolean; r: number; id: string };

/** The hidden YouTube Music player's own video, shown in Lyssna's window.
 *  The player's video data is mirrored over a local connection and played
 *  here natively in step with its sound; failing that, its picture is sent
 *  re-encoded. One video element moves to whichever view shows it last. */
class LiveFeed {
  broken = new Set<string>();
  playing = false;
  ready = false;
  readonly video = document.createElement("video");
  private pc: RTCPeerConnection | null = null;
  private slots: HTMLElement[] = [];
  private copies = new Map<HTMLElement, HTMLCanvasElement>();
  private resize: ResizeObserver | null = null;
  private frameRequest = 0;
  private parking: HTMLElement | null = null;
  private listeners = new Set<() => void>();
  private idle = 0;
  private retry = 0;
  private watch = 0;
  private tries = 0;
  private generation = 0;
  private frames = -1;
  private stalledSince = 0;
  private id = "";
  private session = 0;
  private remoteId = "";
  private remotePlaying = false;
  private mode: "" | "mirror" | "track" = "";
  private mirror = true;
  private source: MediaSource | null = null;
  private buffer: SourceBuffer | null = null;
  private url = "";
  private ops: MirrorOp[] = [];
  private pending: { data: Uint8Array<ArrayBuffer>; at: number } | null = null;

  constructor() {
    const video = this.video;
    video.className = "youtube-live";
    video.muted = true;
    video.playsInline = true;
    video.disablePictureInPicture = true;
    video.style.opacity = "0";
    for (const name of ["loadeddata", "canplay", "emptied", "playing"])
      video.addEventListener(name, () => this.updateReady());
    video.addEventListener("error", () => {
      if (this.mode !== "mirror") return;
      // The video data would not play here: use the re-encoded picture.
      this.mirror = false;
      this.fail(this.id);
    });
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }

  // The biggest view holds the video itself; the others paint a copy of
  // each frame, so a small panel never takes it from the main one.
  holder() {
    let best: HTMLElement | null = null;
    let bestArea = -1;
    for (const slot of this.slots) {
      const { width, height } = slot.getBoundingClientRect();
      if (width * height >= bestArea) {
        best = slot;
        bestArea = width * height;
      }
    }
    return best;
  }

  attach(id: string, host: HTMLElement) {
    window.clearTimeout(this.idle);
    const fresh = this.id !== id;
    if (fresh) {
      this.id = id;
      this.tries = 0;
    }
    this.slots.push(host);
    const copy = document.createElement("canvas");
    copy.className = "youtube-live";
    copy.style.opacity = this.video.style.opacity;
    this.copies.set(host, copy);
    host.appendChild(copy);
    this.resize ??= new ResizeObserver(() => this.place());
    this.resize.observe(host);
    this.place();
    // A re-encoded picture froze after song changes, so each video gets a
    // connection of its own; the mirror follows song changes by itself.
    if (fresh && this.pc && this.mode !== "mirror") this.reconnect();
    else if (!this.pc) void this.connect();
    if (!this.watch)
      this.watch = window.setInterval(() => this.checkFlowing(), 1000);
    this.updateReady();
    this.emit();
    return () => {
      this.slots = this.slots.filter((slot) => slot !== host);
      this.copies.get(host)?.remove();
      this.copies.delete(host);
      this.resize?.unobserve(host);
      this.place();
      this.emit();
      if (this.slots.length) return;
      window.clearInterval(this.watch);
      this.watch = 0;
      // Kept a while, so leaving the lyrics for the TTML Creator or a page
      // and coming back shows the video at once.
      this.idle = window.setTimeout(() => this.close(), LIVE_IDLE_MS);
    };
  }

  private parkingLot() {
    if (!this.parking) {
      const lot = document.createElement("div");
      lot.setAttribute("aria-hidden", "true");
      lot.style.cssText =
        "position:fixed;left:-10000px;top:0;width:320px;height:180px;pointer-events:none;";
      document.body.appendChild(lot);
      this.parking = lot;
    }
    return this.parking;
  }

  // Moving rather than re-adding keeps the video playing between views.
  private place() {
    const video = this.video;
    const holder = this.holder();
    for (const [slot, copy] of this.copies)
      copy.style.display = slot === holder ? "none" : "";
    this.paint();
    const parent: Movable = holder ?? this.parkingLot();
    if (video.parentElement === parent) return;
    try {
      if (video.isConnected && parent.moveBefore)
        parent.moveBefore(video, null);
      else parent.appendChild(video);
    } catch {
      parent.appendChild(video);
    }
  }

  // Painted on every frame the video shows, so copies move as smoothly.
  private onFrame = () => {
    this.frameRequest = 0;
    this.paint();
  };

  private paint = () => {
    const video = this.video;
    let shown = 0;
    for (const [slot, copy] of this.copies) {
      if (copy.style.display === "none") continue;
      shown += 1;
      if (video.readyState < 2 || !video.videoWidth) continue;
      const { width, height } = slot.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      const scale = Math.min(
        1,
        Math.max(
          (width * ratio) / video.videoWidth,
          (height * ratio) / video.videoHeight,
        ),
      );
      const w = Math.max(1, Math.round(video.videoWidth * scale));
      const h = Math.max(1, Math.round(video.videoHeight * scale));
      if (copy.width !== w) copy.width = w;
      if (copy.height !== h) copy.height = h;
      copy.getContext("2d")?.drawImage(video, 0, 0, w, h);
    }
    if (shown && !this.frameRequest)
      this.frameRequest = video.requestVideoFrameCallback(this.onFrame);
  };

  private updateReady() {
    const ready =
      !!this.pc &&
      this.video.readyState >= 2 &&
      (this.mode === "track" || this.remoteId === this.id);
    this.video.style.opacity = ready ? "1" : "0";
    for (const copy of this.copies.values())
      copy.style.opacity = this.video.style.opacity;
    if (ready === this.ready) return;
    this.ready = ready;
    this.emit();
  }

  private checkFlowing() {
    const video = this.video;
    const now = performance.now();
    const frames = video.getVideoPlaybackQuality().totalVideoFrames;
    const expected =
      this.mode === "mirror"
        ? this.remotePlaying && this.remoteId === this.id
        : this.playing;
    if (!this.pc || !expected || video.seeking || frames !== this.frames) {
      this.frames = frames;
      this.stalledSince = now;
      return;
    }
    if (
      now - this.stalledSince >
      LIVE_STALL_MS * (this.mode === "mirror" ? 2 : 1)
    ) {
      this.stalledSince = now;
      this.fail(this.id);
    }
  }

  private resetSource() {
    this.ops = [];
    this.pending = null;
    this.source = null;
    this.buffer = null;
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = "";
    this.video.srcObject = null;
    if (this.video.hasAttribute("src")) {
      this.video.removeAttribute("src");
      this.video.load();
    }
  }

  private openSource(mime: string) {
    this.resetSource();
    const source = new MediaSource();
    this.source = source;
    this.url = URL.createObjectURL(source);
    source.addEventListener(
      "sourceopen",
      () => {
        if (this.source !== source) return;
        try {
          const buffer = source.addSourceBuffer(mime);
          buffer.addEventListener("updateend", () => this.pump());
          this.buffer = buffer;
          this.pump();
        } catch {
          this.mirror = false;
          this.fail(this.id);
        }
      },
      { once: true },
    );
    this.video.src = this.url;
  }

  private receive(message: unknown) {
    if (typeof message === "string") {
      const op = JSON.parse(message) as MirrorOp;
      if (op.op === "append") {
        this.pending = { data: new Uint8Array(op.n ?? 0), at: 0 };
        if (!op.n) this.pending = null;
      } else if (op.op === "source") this.openSource(op.mime ?? "");
      else {
        this.ops.push(op);
        this.pump();
      }
      return;
    }
    const pending = this.pending;
    if (!pending || !(message instanceof ArrayBuffer)) return;
    pending.data.set(new Uint8Array(message), pending.at);
    pending.at += message.byteLength;
    if (pending.at < pending.data.byteLength) return;
    this.pending = null;
    this.ops.push({ op: "append", data: pending.data });
    this.pump();
  }

  // The same operations the player made on its own media, in its order.
  private pump() {
    const { source, buffer } = this;
    while (
      source &&
      buffer &&
      source.readyState !== "closed" &&
      !buffer.updating &&
      this.ops.length
    ) {
      const op = this.ops.shift()!;
      try {
        switch (op.op) {
          case "append":
            buffer.appendBuffer(op.data!);
            break;
          case "remove":
            if ((op.end ?? 0) > (op.start ?? 0))
              buffer.remove(op.start!, op.end!);
            break;
          case "abort":
            if (source.readyState === "open") buffer.abort();
            break;
          case "changeType":
            buffer.changeType(op.mime!);
            break;
          case "tso":
            buffer.timestampOffset = Number(op.value);
            break;
          case "aws":
            buffer.appendWindowStart = Number(op.value);
            break;
          case "awe":
            buffer.appendWindowEnd =
              op.value === null ? Infinity : Number(op.value);
            break;
          case "mode":
            buffer.mode = op.value as AppendMode;
            break;
          case "duration":
            source.duration = op.value === null ? Infinity : Number(op.value);
            break;
          case "eos":
            if (source.readyState === "open") source.endOfStream();
            break;
        }
      } catch (error) {
        // Full: make room behind the playhead, then try the piece again.
        const behind = this.video.currentTime - 10;
        if (
          op.op === "append" &&
          (error as DOMException).name === "QuotaExceededError" &&
          behind > 0
        ) {
          this.ops.unshift(op);
          buffer.remove(0, behind);
        }
      }
    }
  }

  // The copy plays muted, so speed changes keep it in step unheard.
  private follow(clock: Clock) {
    this.remoteId = clock.id;
    this.remotePlaying = !clock.p;
    this.updateReady();
    if (this.mode !== "mirror") return;
    const video = this.video;
    // Nothing shows it: rest until a view comes back, then catch up.
    if (!this.slots.length) {
      if (!video.paused) video.pause();
      return;
    }
    if (clock.p) {
      if (!video.paused) video.pause();
      video.playbackRate = 1;
      if (!video.seeking && Math.abs(video.currentTime - clock.t) > 0.05)
        video.currentTime = clock.t;
      return;
    }
    if (video.paused) void video.play().catch(() => undefined);
    if (video.seeking) return;
    const drift = clock.t - video.currentTime;
    if (Math.abs(drift) > MIRROR_SEEK_S) {
      video.playbackRate = clock.r;
      video.currentTime = clock.t + MIRROR_SEEK_LEAD_S;
      return;
    }
    const nudge = Math.max(-MIRROR_NUDGE, Math.min(MIRROR_NUDGE, drift));
    video.playbackRate = clock.r * (1 + nudge);
  }

  private drop() {
    this.generation += 1;
    window.clearTimeout(this.retry);
    this.pc?.close();
    this.pc = null;
    this.mode = "";
    this.remoteId = "";
    this.remotePlaying = false;
    this.resetSource();
    this.updateReady();
  }

  private reconnect() {
    this.drop();
    void this.connect();
  }

  private async connect() {
    const generation = ++this.generation;
    const id = this.id;
    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;
    const current = () => this.generation === generation;
    try {
      const transceiver = pc.addTransceiver("video", { direction: "recvonly" });
      // H.264 first: the graphics card encodes and decodes it.
      const codecs = RTCRtpReceiver.getCapabilities("video")?.codecs ?? [];
      const h264 = codecs.filter((codec) => codec.mimeType === "video/H264");
      if (h264.length)
        transceiver.setCodecPreferences([
          ...h264,
          ...codecs.filter((codec) => codec.mimeType !== "video/H264"),
        ]);
      const data = pc.createDataChannel("mse", { negotiated: true, id: 0 });
      data.binaryType = "arraybuffer";
      data.onmessage = (event) => {
        if (current()) this.receive(event.data);
      };
      data.onclose = () => {
        if (current()) this.fail(id);
      };
      const clock = pc.createDataChannel("clock", {
        negotiated: true,
        id: 1,
        ordered: false,
        maxRetransmits: 0,
      });
      clock.onmessage = (event) => {
        if (current()) this.follow(JSON.parse(event.data) as Clock);
      };
      pc.ontrack = (event) => {
        if (!current()) return;
        this.resetSource();
        this.video.srcObject =
          event.streams[0] ?? new MediaStream([event.track]);
        void this.video.play().catch(() => undefined);
      };
      pc.onconnectionstatechange = () => {
        if (current() && pc.connectionState === "failed") this.fail(id);
      };
      await pc.setLocalDescription(await pc.createOffer());
      await new Promise<void>((resolve) => {
        if (pc.iceGatheringState === "complete") return resolve();
        pc.addEventListener("icegatheringstatechange", () => {
          if (pc.iceGatheringState === "complete") resolve();
        });
        window.setTimeout(resolve, 2000);
      });
      if (!current()) return;
      const answer = await invoke<{
        sdp: string;
        mode: string;
        session: number;
      }>("ytm_rtc_offer", {
        sdp: pc.localDescription?.sdp ?? "",
        mirror: this.mirror,
      });
      if (!current()) return;
      this.mode = answer.mode === "mirror" ? "mirror" : "track";
      this.session = answer.session;
      await pc.setRemoteDescription({ type: "answer", sdp: answer.sdp });
      this.tries = 0;
    } catch {
      if (current()) this.fail(id);
    } finally {
      if (!current()) pc.close();
    }
  }

  private fail(id: string) {
    const mirrored = this.mode === "mirror";
    this.drop();
    if (!this.slots.length || id !== this.id) return this.emit();
    this.tries += 1;
    // A mirror that keeps failing gives way to the re-encoded picture, and
    // that in turn to the embed.
    if (mirrored && this.tries >= 2) {
      this.mirror = false;
      this.tries = 0;
    }
    if (this.tries >= LIVE_TRIES) this.broken.add(id);
    else
      this.retry = window.setTimeout(
        () => void this.connect(),
        1000 * Math.max(1, this.tries),
      );
    this.emit();
  }

  private close() {
    this.drop();
    void invoke("ytm_rtc_close", { session: this.session }).catch(
      () => undefined,
    );
    this.emit();
  }
}

let liveShared: LiveFeed | null = null;
const live = () => (liveShared ??= new LiveFeed());

function LiveVideo({
  id,
  poster,
  playing,
  fit,
  onActive,
  onVideo,
}: {
  id: string;
  poster?: string;
  playing: boolean;
  fit: Fit;
  onActive?: (active: boolean) => void;
  onVideo?: (video: HTMLVideoElement | null) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  useEffect(() => live().subscribe(rerender), []);
  live().playing = playing;
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    return live().attach(id, element);
  }, [id]);
  // The cover stands in until the first frame, never black.
  const ready = live().ready;
  useEffect(() => {
    onActive?.(ready);
  }, [ready, onActive]);
  useEffect(() => {
    if (!ready || !onVideo) return;
    onVideo(live().video);
    return () => onVideo(null);
  }, [ready, onVideo, id]);
  return (
    <div ref={host} className={`youtube-embed youtube-embed-${fit}`}>
      {poster && !ready && <img src={poster} alt="" />}
    </div>
  );
}

let shared: EmbedPlayer | null = null;
const player = () => (shared ??= new EmbedPlayer());

type VideoProps = {
  id: string;
  poster?: string;
  playing: boolean;
  syncTimeMs?: number;
  fit: Fit;
  onActive?: (active: boolean) => void;
  onVideo?: (video: HTMLVideoElement | null) => void;
};

/** The music video: live from the YouTube Music player when it plays this
 *  very video, otherwise a muted embed that follows the song's clock. */
export function YouTubeVideo(props: VideoProps) {
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  useEffect(() => live().subscribe(rerender), []);
  return liveIds.has(props.id) && !live().broken.has(props.id) ? (
    <LiveVideo
      id={props.id}
      poster={props.poster}
      playing={props.playing}
      fit={props.fit}
      onActive={props.onActive}
      onVideo={props.onVideo}
    />
  ) : (
    <EmbedVideo {...props} />
  );
}

function EmbedVideo({
  id,
  poster,
  playing,
  syncTimeMs,
  fit,
  onActive,
}: VideoProps) {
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
