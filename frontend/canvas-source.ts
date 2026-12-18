import { useEffect, useState, type RefObject } from "react";

// Canvas loops are short MP4s. Share one complete download between prefetch,
// Now Playing and lyrics instead of opening competing media range requests.
const clips = new Map<string, Promise<Blob | null>>();
const spotifyClip = (url?: string) =>
  !!url && /^https:\/\/(?:canvaz|video-fa)\.scdn\.co\//.test(url);

async function download(url: string) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        credentials: "omit",
        redirect: "error",
        cache: attempt ? "reload" : "default",
        signal: AbortSignal.timeout(5000),
      });
      if (response.status !== 200) continue;
      const blob = await response.blob();
      if (blob.size) return blob;
    } catch {
      // Retry once without the HTTP cache, then use native media loading.
    }
  }
  return null;
}

function clip(url: string) {
  const existing = clips.get(url);
  if (existing) return existing;
  if (clips.size >= 6) clips.delete(clips.keys().next().value!);
  const pending = download(url).then((blob) => {
    if (!blob && clips.get(url) === pending) clips.delete(url);
    return blob;
  });
  clips.set(url, pending);
  return pending;
}

export function preloadCanvas(url: string) {
  if (spotifyClip(url)) void clip(url);
}

export function useCanvasSource(
  video: RefObject<HTMLVideoElement | null>,
  playing: boolean,
  url?: string,
) {
  const [source, setSource] = useState<{ url: string; src: string }>();
  useEffect(() => {
    if (!url || !spotifyClip(url)) return;
    let disposed = false;
    let local: string | undefined;
    void clip(url).then((blob) => {
      if (disposed) return;
      if (blob) local = URL.createObjectURL(blob);
      setSource({ url, src: local ?? url });
    });
    return () => {
      disposed = true;
      if (local) URL.revokeObjectURL(local);
    };
  }, [url]);
  const src = spotifyClip(url)
    ? source?.url === url
      ? source?.src
      : undefined
    : url;

  // WebView can leave a media element on its poster without firing error.
  // Retry a stalled local clip through the native URL once, never on pause.
  const local = !!url && !!src && url !== src;
  const retry = () => {
    if (!local) return false;
    clips.delete(url);
    setSource({ url, src: url });
    return true;
  };
  useEffect(() => {
    const element = video.current;
    if (!element || !playing || !local) return;
    const start = element.currentTime;
    const timer = window.setTimeout(() => {
      if (!document.hidden && element.currentTime === start) retry();
    }, 3500);
    return () => clearTimeout(timer);
  }, [video, playing, src, url, local]);
  return { src, retry };
}
