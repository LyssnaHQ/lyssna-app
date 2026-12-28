import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { isThisComputer } from "./local-device";
import { rpc, subscribe as subscribeEvents } from "./bridge";
import { hasLevelListeners } from "./level-bars";
import { clearLivePosition, publishLivePosition } from "./live-position";
import { hasSpectrumListeners } from "./lyrics-visualiser";
import { windowShown } from "./volume-duck";
import type { AppState } from "./state";
import type { PlayerRequest } from "./types";
import {
  controlEmbed,
  embedPositionMs,
  setEmbedAudio,
  setEmbedDriving,
  setVideoShift,
  useEmbedClock,
} from "./youtube-embed";

const KEY = "lyssna.spotifyVideo";
const EMBED = "https://www.youtube-nocookie.com/embed/";

type Found = {
  video_id: string;
  offset_ms: number;
  linked: boolean;
  song_offset_ms: number;
  duration_ms?: number;
  video_url?: string | null;
  live_ytm?: boolean;
  age_restricted?: boolean;
};
export type SongVideo = Found & { uri: string; url: string };
export type VideoAudioClock = {
  videoId: string;
  playing: boolean;
  positionMs: number;
  durationMs: number;
  observedAt: number;
};
type Status = "off" | "searching" | "found" | "none" | "age_restricted";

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

// When Lyssna can't play a video's audio itself, the embed plays it and is
// the song's clock, so play, pause and seek go to the embed.
let embedDriving = false;
export function controlSongVideo(request: PlayerRequest): boolean {
  if (!embedDriving) return false;
  if (request.command === "pause") controlEmbed("pause");
  else if (
    request.command === "play" &&
    !request.uri &&
    !request.uris &&
    !request.context
  )
    controlEmbed("play");
  else if (request.command === "seek" && request.positionMs !== undefined)
    controlEmbed("seek", request.positionMs);
  // As Spotify does, Previous restarts a song a few seconds in.
  else if (request.command === "previous" && embedPositionMs() > 3000)
    controlEmbed("seek", 0);
  else return false;
  return true;
}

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
  const [clockRevision, setClockRevision] = useState(0);
  const [embedFallback, setEmbedFallback] = useState(false);
  const stateRef = useRef(state);
  stateRef.current = state;
  const clockRef = useRef(clock);

  useEffect(() => {
    setDraft(null);
    if (!key) {
      setStatus(mode && uri ? "searching" : "off");
      return;
    }
    if (found.has(key)) {
      const video = found.get(key) ?? null;
      setResult({ key, video });
      setStatus(
        video?.age_restricted ? "age_restricted" : video ? "found" : "none",
      );
      return;
    }
    setStatus("searching");
    let current = true;
    rpc<Found | null>("spotify_music_video", { songId }).then(
      (video) => {
        if (!video?.age_restricted) found.set(key, video);
        if (!current) return;
        setResult({ key, video });
        setStatus(
          video?.age_restricted ? "age_restricted" : video ? "found" : "none",
        );
      },
      () => current && setStatus("none"),
    );
    return () => {
      current = false;
    };
  }, [key, mode, uri, songId]);

  const video = useMemo<SongVideo | null>(() => {
    if (
      !key ||
      !uri ||
      result?.key !== key ||
      !result.video ||
      result.video.age_restricted
    ) {
      return null;
    }
    return {
      ...result.video,
      uri,
      url: result.video.video_url || `${EMBED}${result.video.video_id}`,
    };
  }, [key, uri, result]);

  const uriRef = useRef(uri);
  uriRef.current = uri;

  useEffect(() => {
    let disposed = false;
    const unlisten = subscribeEvents((raw) => {
      const payload = raw as {
        type?: string;
        video_id?: string;
        playing?: boolean;
        position_ms?: number;
        duration_ms?: number;
        observed_at?: number;
        seeked?: boolean;
      };
      if (disposed || !payload) return;
      if (payload.type === "video_audio" && payload.video_id) {
        const nextPos = payload.position_ms ?? 0;
        const nextAt = payload.observed_at ?? Date.now();
        const nextPlaying = !!payload.playing;
        const nextDuration = payload.duration_ms ?? 0;
        const prev = clockRef.current;
        const prevExpected = prev
          ? prev.positionMs +
            (prev.playing ? Math.max(0, nextAt - prev.observedAt) : 0)
          : nextPos;
        const jumped =
          Boolean(payload.seeked) ||
          (prev &&
            prev.videoId === payload.video_id &&
            Math.abs(nextPos - prevExpected) > 1500);
        if (jumped) setClockRevision((r) => r + 1);
        const nextClock = {
          videoId: payload.video_id,
          playing: nextPlaying,
          positionMs: nextPos,
          durationMs: nextDuration,
          observedAt: nextAt,
        };
        const steady =
          !!prev &&
          !jumped &&
          prev.videoId === nextClock.videoId &&
          prev.playing === nextClock.playing &&
          prev.playing &&
          prev.durationMs === nextClock.durationMs;
        clockRef.current = nextClock;
        if (steady && uriRef.current) {
          publishLivePosition({
            uri: uriRef.current,
            position_ms: nextPos,
            observed_at: nextAt,
          });
        } else {
          clearLivePosition();
          setClock(nextClock);
        }
      } else if (payload.type === "video_audio_stopped") {
        clearLivePosition();
        setClock(null);
      } else if (payload.type === "video_audio_ended") {
        clearLivePosition();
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
  const videoLiveYtm = !!video?.live_ytm;
  const videoOffset = video?.offset_ms ?? 0;
  const videoSongOffset = video?.song_offset_ms ?? 0;
  const onLocalDevice =
    !state.local_device_name ||
    !state.playback.device.name ||
    isThisComputer(state, state.playback.device);

  useEffect(() => {
    setEmbedFallback(false);
    if (!videoId || !videoUri || !onLocalDevice) {
      setClock(null);
      return;
    }
    let cancelled = false;
    const current = stateRef.current;
    const shift = videoOffset - videoSongOffset;
    const wasPlaying = current.playback.is_playing;
    void rpc<number>("video_audio_start", {
      videoId,
      shiftMs: shift,
      playing: wasPlaying,
      liveYtm: videoLiveYtm,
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
        // Seek within what's loaded: playing the song by its URI loads it
        // alone, and on repeat that one song then loops.
        void rpc("player", {
          request: { command: "seek", positionMs: targetSpotifyMs },
        })
          .then(() =>
            last.playing
              ? rpc("player", { request: { command: "play" } })
              : undefined,
          )
          .catch(() => undefined);
      }
    };
  }, [videoId, videoUri, videoLiveYtm, videoOffset, videoSongOffset, onLocalDevice]);

  const driving = !!video && embedFallback && onLocalDevice;
  const embedClock = useEmbedClock();
  useEffect(() => {
    if (!driving) return;
    embedDriving = true;
    setEmbedDriving(true, stateRef.current.playback.is_playing);
    return () => {
      embedDriving = false;
      setEmbedDriving(false);
    };
  }, [driving]);
  // The embed carries on from where Spotify was; Spotify waits underneath,
  // and is paused again if anything (Previous at a song's start, a remote)
  // sets the same song playing.
  const spotifyPlaying = state.playback.is_playing;
  useEffect(() => {
    if (driving && spotifyPlaying)
      void rpc("player", { request: { command: "pause" } }).catch(
        () => undefined,
      );
  }, [driving, spotifyPlaying]);
  // An embed YouTube refuses (age-restricted, embedding off) can't stand in
  // either: the song goes back to Spotify, which picks up where it paused.
  const embedFailed =
    !!embedFallback && !!embedClock?.failed && embedClock.videoId === videoId;
  useEffect(() => {
    if (!embedFailed || !key) return;
    found.set(key, null);
    setResult({ key, video: null });
    setStatus("none");
    void rpc("player", { request: { command: "play" } }).catch(() => undefined);
  }, [embedFailed, key]);
  const embedEnded =
    driving && !!embedClock?.ended && embedClock.videoId === videoId;
  useEffect(() => {
    if (embedEnded)
      void rpc("player", { request: { command: "next" } }).catch(
        () => undefined,
      );
  }, [embedEnded]);

  const offset = video ? (draft ?? video.offset_ms) : 0;
  const nativeClock =
    video && clock && clock.videoId === video.video_id ? clock : null;
  const activeClock =
    nativeClock ??
    (driving && embedClock && embedClock.videoId === video?.video_id
      ? embedClock
      : null);
  // Kept after the video goes, so switching back to Canvas can resume
  // Spotify from the video's last position; it's matched by video id.
  if (activeClock) clockRef.current = activeClock;
  const lyricShiftMs = video ? video.song_offset_ms - offset : 0;

  useEffect(() => {
    // When native video audio drives the clock, the embed follows it 1:1.
    setVideoShift(video && !activeClock ? offset - video.song_offset_ms : 0);
  }, [video, activeClock, offset]);

  // The video's sound can't be measured, but it is the song's: the song's
  // own samples at the matching point keep the visualisers moving.
  const metering = !!video && !!activeClock;
  const meterShift = video ? offset - video.song_offset_ms : 0;
  const meterUri = video?.uri;
  useEffect(() => {
    if (!metering || !meterUri) return;
    let busy = false;
    const timer = window.setInterval(() => {
      const clock = clockRef.current;
      if (
        busy ||
        !clock?.playing ||
        !windowShown() ||
        (!hasLevelListeners() && !hasSpectrumListeners())
      )
        return;
      busy = true;
      const at = clock.positionMs + (Date.now() - clock.observedAt) - meterShift;
      void rpc("video_meters", { uri: meterUri, positionMs: Math.max(0, at) })
        .catch(() => undefined)
        .finally(() => (busy = false));
    }, 33);
    return () => {
      window.clearInterval(timer);
      void rpc("clear_video_meters").catch(() => undefined);
    };
  }, [metering, meterUri, meterShift]);

  const volume =
    state.playback.device.volume_percent ??
    state.settings.volume_percent ??
    100;
  useEffect(() => {
    setEmbedAudio(!!video && embedFallback && onLocalDevice, volume);
  }, [video, embedFallback, onLocalDevice, volume]);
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
    revision: activeClock
      ? clockRevision + (driving ? (embedClock?.seekRevision ?? 0) : 0)
      : 0,
    lyricShiftMs,
    draft,
    setDraft,
    saved,
  };
}
