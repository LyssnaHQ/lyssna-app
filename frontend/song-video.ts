import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { rpc } from "./bridge";
import type { AppState } from "./state";
import { setEmbedAudio, setVideoShift } from "./youtube-embed";

const KEY = "lyssna.spotifyVideo";
const EMBED = "https://www.youtube-nocookie.com/embed/";

type Found = {
  video_id: string;
  offset_ms: number;
  linked: boolean;
  song_offset_ms: number;
};
export type SongVideo = Found & { uri: string; url: string };
type Status = "off" | "searching" | "found" | "none";

const listeners = new Set<() => void>();
let on = (() => {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
})();
let status: Status = "off";
const notify = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const setStatus = (next: Status) => {
  if (status === next) return;
  status = next;
  notify();
};

export function setSongVideoMode(next: boolean) {
  on = next;
  try {
    if (typeof localStorage !== "undefined")
      localStorage.setItem(KEY, next ? "1" : "0");
  } catch {
    // Ignore storage errors outside browser contexts.
  }
  notify();
}

export function useSongVideoMode() {
  const mode = useSyncExternalStore(subscribe, () => on);
  const found = useSyncExternalStore(subscribe, () => status);
  return { on: mode, status: found };
}

const found = new Map<string, Found | null>();

/** A Spotify song shown with its music video: a muted YouTube embed kept to
 *  Spotify's clock, moved by the video's own Lyssna timing. */
export function useSongVideo(state: AppState) {
  const { on: mode } = useSongVideoMode();
  const track = state.playback.item;
  const uri =
    mode && track && !track.is_local && !track.uri.startsWith("ytm:")
      ? track.uri
      : undefined;
  // Only ask once the lyrics have settled, so a song's Lyssna link is used.
  const settled = !!state.lyrics || !!state.lyric_error;
  const songId =
    state.lyrics?.source === "lyssna" ? state.lyrics.song_id : undefined;
  const key = uri && settled ? `${uri}|${songId ?? ""}` : undefined;
  const [result, setResult] = useState<{ key: string; video: Found | null }>();
  const [draft, setDraft] = useState<number | null>(null);
  useEffect(() => {
    setDraft(null);
    if (!key) {
      setStatus(mode && uri ? "searching" : "off");
      return;
    }
    if (found.has(key)) {
      const video = found.get(key) ?? null;
      setResult({ key, video });
      setStatus(video ? "found" : "none");
      return;
    }
    setStatus("searching");
    let current = true;
    rpc<Found | null>("spotify_music_video", { songId }).then(
      (video) => {
        found.set(key, video);
        if (!current) return;
        setResult({ key, video });
        setStatus(video ? "found" : "none");
      },
      () => current && setStatus("none"),
    );
    return () => {
      current = false;
    };
  }, [key, mode, uri, songId]);
  const video = useMemo<SongVideo | null>(() => {
    if (!key || !uri || result?.key !== key || !result.video) return null;
    return {
      ...result.video,
      uri,
      url: `${EMBED}${result.video.video_id}`,
    };
  }, [key, uri, result]);
  const offset = video ? (draft ?? video.offset_ms) : 0;
  useEffect(() => {
    setVideoShift(video ? offset - video.song_offset_ms : 0);
  }, [video, offset]);
  const volume =
    state.playback.device.volume_percent ??
    state.settings.volume_percent ??
    100;
  useEffect(() => {
    setEmbedAudio(!!video, volume);
  }, [video, volume]);
  useEffect(() => () => setEmbedAudio(false, 100), []);
  const saved = (ms: number) => {
    if (!key || !result?.video) return;
    const next = { ...result.video, offset_ms: ms, linked: true };
    found.set(key, next);
    setResult({ key, video: next });
    setDraft(null);
  };
  return { video, draft, setDraft, saved };
}
