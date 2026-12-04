import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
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
  duration_ms?: number;
};
export type SongVideo = Found & { uri: string; url: string };
export type VideoAudioClock = {
  videoId: string;
  playing: boolean;
  positionMs: number;
  durationMs: number;
  observedAt: number;
};
type Status = "off" | "searching" | "found" | "none";

const listeners = new Set<() => void>();
let on = (() => {
  try {
    return (
      typeof localStorage !== "undefined" && localStorage.getItem(KEY) === "1"
    );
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

/** Plays a Spotify song's music video from YouTube Music: its audio plays
 *  natively through Lyssna's Spotify output (no YouTube ads or account), the
 *  muted embed follows its clock, and lyrics use YouTube Music's offset. */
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
  const [clock, setClock] = useState<VideoAudioClock | null>(null);
  const [embedFallback, setEmbedFallback] = useState(false);
  const stateRef = useRef(state);
  stateRef.current = state;
  const clockRef = useRef(clock);
  clockRef.current = clock;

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

  useEffect(() => {
    let disposed = false;
    const unlisten = listen<{
      type?: string;
      video_id?: string;
      playing?: boolean;
      position_ms?: number;
      duration_ms?: number;
      observed_at?: number;
    }>("lyssna", ({ payload }) => {
      if (disposed || !payload) return;
      if (payload.type === "video_audio" && payload.video_id) {
        setClock({
          videoId: payload.video_id,
          playing: !!payload.playing,
          positionMs: payload.position_ms ?? 0,
          durationMs: payload.duration_ms ?? 0,
          observedAt: payload.observed_at ?? Date.now(),
        });
      } else if (payload.type === "video_audio_stopped") {
        setClock(null);
      } else if (payload.type === "video_audio_ended") {
        setClock(null);
        void rpc("player", { request: { command: "next" } }).catch(
          () => undefined,
        );
      }
    });
    return () => {
      disposed = true;
      void unlisten.then((fn) => fn());
    };
  }, []);

  const videoId = video?.video_id;
  const videoUri = video?.uri;
  const videoOffset = video?.offset_ms ?? 0;
  const videoSongOffset = video?.song_offset_ms ?? 0;

  useEffect(() => {
    setEmbedFallback(false);
    if (!videoId || !videoUri) {
      setClock(null);
      return;
    }
    let cancelled = false;
    const current = stateRef.current;
    const spotifyPos = Math.max(
      0,
      (current.playback.progress_ms ?? 0) +
        (current.playback.is_playing ? Date.now() - current.observed_at : 0),
    );
    const shift = videoOffset - videoSongOffset;
    const startPos = Math.max(0, Math.round(spotifyPos + shift));
    const wasPlaying = current.playback.is_playing;
    void rpc<number>("video_audio_start", {
      videoId,
      positionMs: startPos,
      playing: wasPlaying,
    }).catch(() => {
      if (!cancelled) setEmbedFallback(true);
    });
    return () => {
      cancelled = true;
      const last = clockRef.current;
      void rpc("video_audio_stop").catch(() => undefined);
      setClock(null);
      // Returning to Canvas on the same song resumes Spotify at the matching point.
      if (
        !on &&
        last &&
        last.videoId === videoId &&
        stateRef.current.playback.item?.uri === videoUri
      ) {
        const livePos =
          last.positionMs + (last.playing ? Date.now() - last.observedAt : 0);
        const targetSpotifyMs = Math.max(0, Math.round(livePos - shift));
        void rpc("player", {
          request: {
            command: "play",
            uri: videoUri,
            positionMs: targetSpotifyMs,
          },
        }).catch(() => undefined);
      }
    };
  }, [videoId, videoUri, videoOffset, videoSongOffset]);

  const offset = video ? (draft ?? video.offset_ms) : 0;
  const activeClock =
    video && clock && clock.videoId === video.video_id ? clock : null;
  const lyricShiftMs = video ? video.song_offset_ms - offset : 0;

  useEffect(() => {
    // When native video audio drives the clock, the embed follows it 1:1.
    setVideoShift(
      video && !activeClock ? offset - video.song_offset_ms : 0,
    );
  }, [video, activeClock, offset]);

  const volume =
    state.playback.device.volume_percent ??
    state.settings.volume_percent ??
    100;
  useEffect(() => {
    setEmbedAudio(!!video && embedFallback, volume);
  }, [video, embedFallback, volume]);
  useEffect(() => () => setEmbedAudio(false, 100), []);

  const saved = (ms: number) => {
    if (!key || !result?.video) return;
    const next = { ...result.video, offset_ms: ms, linked: true };
    found.set(key, next);
    setResult({ key, video: next });
    setDraft(null);
  };
  return {
    video,
    clock: activeClock,
    lyricShiftMs,
    draft,
    setDraft,
    saved,
  };
}
