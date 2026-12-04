import { useSyncExternalStore } from "react";
import { rpc } from "./bridge";
import type { AppState } from "./state";
import type { PlayerRequest } from "./types";

type Found = {
  video_id: string;
  offset_ms: number;
  linked: boolean;
  song_offset_ms: number;
};
/** The Spotify song a video was switched from. `shift` maps the song's
 *  time onto the video's: video time = song time + shift. */
type Origin = { spotify: string; video: string; shift: number };
type Status = "idle" | "searching" | "none";

const KEY = "lyssna.videoOrigin";
const listeners = new Set<() => void>();
let status: Status = "idle";
let origin: Origin | null = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null") as Origin | null;
  } catch {
    return null;
  }
})();
const notify = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const setStatus = (next: Status) => {
  status = next;
  notify();
};
const setOrigin = (next: Origin | null) => {
  origin = next;
  if (next) localStorage.setItem(KEY, JSON.stringify(next));
  else localStorage.removeItem(KEY);
  notify();
};

export function useSongVideoSwitch() {
  return {
    status: useSyncExternalStore(subscribe, () => status),
    origin: useSyncExternalStore(subscribe, () => origin),
  };
}

const position = (state: AppState) =>
  Math.max(
    0,
    (state.playback.progress_ms ?? 0) +
      (state.playback.is_playing ? Date.now() - state.observed_at : 0),
  );

/** Hands a Spotify song over to its music video on YouTube Music, picking up
 *  at the same point in the music. */
export async function switchToVideo(
  state: AppState,
  play: (request: PlayerRequest) => void,
) {
  const track = state.playback.item;
  if (!track || status === "searching") return;
  setStatus("searching");
  const songId =
    state.lyrics?.source === "lyssna" ? state.lyrics.song_id : undefined;
  let found: Found | null = null;
  try {
    found = await rpc<Found | null>("spotify_music_video", { songId });
  } catch {
    found = null;
  }
  if (!found) {
    setStatus("none");
    window.setTimeout(() => status === "none" && setStatus("idle"), 4000);
    return;
  }
  const shift = found.offset_ms - found.song_offset_ms;
  // Read after the lookup, so the time it took is counted.
  const at = position(state);
  setOrigin({ spotify: track.uri, video: found.video_id, shift });
  setStatus("idle");
  play({
    command: "play",
    uri: `ytm:track:${found.video_id}`,
    positionMs: Math.max(0, Math.round(at + shift)),
  });
}

/** Goes back from the video to the Spotify song at the same point. */
export function switchToSpotify(
  state: AppState,
  play: (request: PlayerRequest) => void,
) {
  if (!origin) return;
  const { spotify, shift } = origin;
  setOrigin(null);
  play({
    command: "play",
    uri: spotify,
    positionMs: Math.max(0, Math.round(position(state) - shift)),
  });
}
