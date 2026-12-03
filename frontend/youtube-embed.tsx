import { useEffect, useRef, useState } from "react";

const EMBED_PREFIX = "https://www.youtube-nocookie.com/embed/";
const EMBED_ORIGIN = "https://www.youtube-nocookie.com";
// The embed reports its time about four times a second; smaller drifts are
// reporting lag, not a real gap.
const DRIFT_S = 1.2;
const SEEK_COOLDOWN_MS = 2500;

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
  const clock = useRef({ time: 0, at: 0, state: -1 });
  const lastSeek = useRef(0);
  const latest = useRef({ playing, syncTimeMs });
  latest.current = { playing, syncTimeMs };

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
    const { playing: on, syncTimeMs: ms } = latest.current;
    if (ms === undefined) return;
    const target = ms / 1000;
    const { time, at, state } = clock.current;
    const estimate =
      state === 1 ? time + (performance.now() - at) / 1000 : time;
    const now = performance.now();
    if (
      (force || Math.abs(estimate - target) > DRIFT_S) &&
      now - lastSeek.current > SEEK_COOLDOWN_MS
    ) {
      lastSeek.current = now;
      clock.current = { time: target, at: now, state };
      send("seekTo", [target, true]);
    }
    if (on && state !== 1 && state !== 3) send("playVideo");
    if (!on && state === 1) send("pauseVideo");
  };

  useEffect(() => {
    setFailed(false);
    setReady(false);
    clock.current = { time: 0, at: 0, state: -1 };
    lastSeek.current = 0;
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
        sync(true);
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
          if (info.playerState === 1) onActive?.(true);
        }
        clock.current = next;
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    if (ready) sync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, playing, syncTimeMs]);

  useEffect(() => {
    const element = box.current;
    const iframe = frame.current;
    if (!element || !iframe || fit === "contain") return;
    // Crop a 16:9 player to fill any box, like object-fit: cover.
    const resize = () => {
      const { width, height } = element.getBoundingClientRect();
      if (!width || !height) return;
      const wide = width / height > 16 / 9;
      iframe.style.width = `${wide ? width : (height * 16) / 9}px`;
      iframe.style.height = `${wide ? (width * 9) / 16 : height}px`;
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, [fit, id, failed]);

  if (failed) return poster ? <img src={poster} alt="Album artwork" /> : null;
  const params = new URLSearchParams({
    autoplay: playing ? "1" : "0",
    mute: "1",
    controls: "0",
    disablekb: "1",
    fs: "0",
    iv_load_policy: "3",
    playsinline: "1",
    rel: "0",
    enablejsapi: "1",
    origin: window.location.origin,
    start: String(Math.floor((syncTimeMs ?? 0) / 1000)),
  });
  return (
    <div ref={box} className={`youtube-embed youtube-embed-${fit}`}>
      <iframe
        key={id}
        ref={frame}
        src={`${EMBED_PREFIX}${id}?${params}`}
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
