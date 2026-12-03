import { useEffect, useMemo, useRef, useState } from "react";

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

export function youtubeEmbedId(url: string | undefined): string | undefined {
  if (!url?.startsWith(EMBED_PREFIX)) return undefined;
  const id = url.slice(EMBED_PREFIX.length).split(/[?#/]/)[0];
  return /^[A-Za-z0-9_-]{8,20}$/.test(id) ? id : undefined;
}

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
  fit: "cover" | "contain";
  onActive?: (active: boolean) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [shown, setShown] = useState(false);
  const clock = useRef({ time: 0, at: 0, state: -1 });
  const lastSeek = useRef(0);
  const latest = useRef({ playing, syncTimeMs });
  latest.current = { playing, syncTimeMs };
  // Parents re-render on their own schedule, so the song time is carried
  // forward from when it was last given.
  const song = useRef({ ms: syncTimeMs, at: performance.now() });
  const songNow = () => {
    const { ms, at } = song.current;
    if (ms === undefined) return undefined;
    return latest.current.playing ? ms + performance.now() - at : ms;
  };
  const wanted = useRef<"play" | "pause" | null>(null);
  const rate = useRef(1);
  const setRate = (next: number) => {
    if (rate.current === next) return;
    const now = performance.now();
    const { time, at, state } = clock.current;
    if (state === 1) {
      clock.current = {
        time: time + ((now - at) / 1000) * rate.current,
        at: now,
        state,
      };
    }
    rate.current = next;
    send("setPlaybackRate", [next]);
  };

  const send = (func: string, args: unknown[] = []) =>
    frame.current?.contentWindow?.postMessage(
      JSON.stringify({
        event: "command",
        func,
        args,
        id: 1,
        channel: "widget",
      }),
      EMBED_ORIGIN,
    );

  const sync = (force = false) => {
    const on = latest.current.playing;
    const ms = songNow();
    if (ms === undefined) return;
    const target = ms / 1000;
    const { time, at, state } = clock.current;
    const now = performance.now();
    const estimate =
      state === 1 ? time + ((now - at) / 1000) * rate.current : time;
    const drift = estimate - target;
    if (
      (force || Math.abs(drift) > SEEK_DRIFT_S) &&
      now - lastSeek.current > SEEK_COOLDOWN_MS
    ) {
      lastSeek.current = now;
      setRate(1);
      clock.current = { time: target, at: now, state };
      send("seekTo", [target, true]);
    } else if (!on || state !== 1) {
      setRate(1);
    } else if (Math.abs(drift) > NUDGE_START_S) {
      setRate(drift < 0 ? 1 + NUDGE_RATE : 1 - NUDGE_RATE);
    } else if (Math.abs(drift) < NUDGE_STOP_S) {
      setRate(1);
    }
    // Each play or pause flashes YouTube's icon, so send only real changes.
    if (on && state !== 1 && state !== 3 && wanted.current !== "play") {
      wanted.current = "play";
      send("playVideo");
    }
    if (!on && state === 1 && wanted.current !== "pause") {
      wanted.current = "pause";
      send("pauseVideo");
    }
  };

  useEffect(() => {
    setFailed(false);
    setReady(false);
    setShown(false);
    wanted.current = null;
    clock.current = { time: 0, at: 0, state: -1 };
    lastSeek.current = 0;
    rate.current = 1;
    onActive?.(false);
    const onMessage = (event: MessageEvent) => {
      if (
        event.origin !== EMBED_ORIGIN ||
        event.source !== frame.current?.contentWindow ||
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
        setReady(true);
        send("mute");
        // Deprecated and often ignored; the player size usually decides.
        send("setPlaybackQuality", ["hd1080"]);
        sync(true);
        // An unstarted embed shows only its thumbnail; play briefly so the
        // frame at the song's position appears, then pause on it.
        if (!latest.current.playing) send("playVideo");
      } else if (data.event === "onError") {
        setFailed(true);
        onActive?.(false);
      } else if (data.event === "infoDelivery" && data.info) {
        const info = data.info as {
          currentTime?: number;
          playerState?: number;
        };
        const next = { ...clock.current };
        if (typeof info.currentTime === "number") {
          next.time = info.currentTime;
          next.at = performance.now();
        }
        if (typeof info.playerState === "number") {
          next.state = info.playerState;
          if (
            (info.playerState === 1 && wanted.current === "play") ||
            (info.playerState === 2 && wanted.current === "pause")
          ) {
            wanted.current = null;
          }
          if (info.playerState === 1) {
            setShown(true);
            onActive?.(true);
            if (!latest.current.playing) send("pauseVideo");
          }
        }
        clock.current = next;
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    song.current = { ms: syncTimeMs, at: performance.now() };
  }, [syncTimeMs, playing]);

  useEffect(() => {
    if (!ready) return;
    sync();
    const timer = window.setInterval(() => sync(), CHECK_MS);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, playing, syncTimeMs]);

  useEffect(() => {
    const element = box.current;
    const iframe = frame.current;
    if (!element || !iframe) return;
    const resize = () => {
      const { width, height } = element.getBoundingClientRect();
      if (!width || !height) return;
      if (fit === "contain") {
        iframe.style.width = `${width}px`;
        iframe.style.height = `${height}px`;
        return;
      }
      // Like object-fit: cover.
      const videoHeight = Math.max(height, (width * 9) / 16);
      iframe.style.width = `${(videoHeight * 16) / 9}px`;
      iframe.style.height = `${videoHeight}px`;
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, [fit, id, failed]);

  // Built once per video: any change to the address reloads the player.
  const src = useMemo(() => {
    const params = new URLSearchParams({
      autoplay: latest.current.playing ? "1" : "0",
      mute: "1",
      controls: "0",
      disablekb: "1",
      fs: "0",
      iv_load_policy: "3",
      playsinline: "1",
      rel: "0",
      enablejsapi: "1",
      vq: "hd1080",
      origin: window.location.origin,
      start: String(Math.floor((latest.current.syncTimeMs ?? 0) / 1000)),
    });
    return `${EMBED_PREFIX}${id}?${params}`;
  }, [id]);

  if (failed) return poster ? <img src={poster} alt="Album artwork" /> : null;
  return (
    <div ref={box} className={`youtube-embed youtube-embed-${fit}`}>
      {poster && !shown && <img src={poster} alt="" />}
      <iframe
        key={id}
        ref={frame}
        src={src}
        style={{ opacity: shown ? 1 : 0 }}
        title="Music video"
        allow="autoplay; encrypted-media"
        referrerPolicy="strict-origin-when-cross-origin"
        tabIndex={-1}
        onLoad={() =>
          frame.current?.contentWindow?.postMessage(
            JSON.stringify({ event: "listening", id: 1, channel: "widget" }),
            EMBED_ORIGIN,
          )
        }
      />
    </div>
  );
}
