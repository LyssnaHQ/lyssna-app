import { useEffect, useState, type RefObject } from "react";

// Canvas loops are short MP4s. Share one complete download between prefetch,
// Now Playing and lyrics instead of opening competing media range requests.
const clips = new Map<string, Promise<Blob | null>>();
const spotifyClip = (url?: string) =>
  !!url && /^https:\/\/(?:canvaz|video-fa)\.scdn\.co\//.test(url);

async function download(url: string, reload: boolean) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        credentials: "omit",
        redirect: "error",
        cache: reload || attempt ? "reload" : "default",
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

function clip(url: string, failed?: Promise<Blob | null>) {
  const existing = clips.get(url);
  // Both panels can reject the same cached bytes. Only the first one
  // starts a fresh request, the other joins it.
  if (existing && existing !== failed) return existing;
  if (!existing && clips.size >= 6) clips.delete(clips.keys().next().value!);
  const pending = download(url, !!failed).then((blob) => {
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
  const [source, setSource] = useState<{
    url: string;
    src: string;
    retry: () => boolean;
  }>();
  useEffect(() => {
    if (!url || !spotifyClip(url)) return;
    let disposed = false;
    let local: string | undefined;
    // A full-size HTTP 200 response can still be a corrupt cached MP4.
    // Reload it once before falling back to direct media playback.
    const load = async (failed?: Promise<Blob | null>) => {
      const pending = clip(url, failed);
      const blob = await pending;
      if (disposed) return;
      if (local) URL.revokeObjectURL(local);
      local = blob ? URL.createObjectURL(blob) : undefined;
      let retrying = false;
      const retry = () => {
        if (!blob || disposed) return false;
        if (retrying) return true;
        retrying = true;
        if (!failed) void load(pending);
        else {
          if (clips.get(url) === pending) clips.delete(url);
          setSource({ url, src: url, retry: () => false });
        }
        return true;
      };
      setSource({ url, src: local ?? url, retry });
    };
    void load();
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
  const retry = source?.url === url ? source?.retry : undefined;
  useEffect(() => {
    const element = video.current;
    if (!element || !playing || !retry || src === url) return;
    const start = element.currentTime;
    const timer = window.setTimeout(() => {
      if (!document.hidden && element.currentTime === start) retry();
    }, 3500);
    return () => clearTimeout(timer);
  }, [video, playing, src, url, retry]);
  return { src, retry: retry ?? (() => false) };
}
