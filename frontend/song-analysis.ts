import { useEffect, useMemo, useState } from "react";
import { rpc } from "./bridge";
import { needsWordSync } from "./word-sync";
import type { Lyrics, Settings } from "./types";

type Interval = { start: number; duration: number };
/** Spotify's analysis of a song, in seconds and decibels. */
export type SongAnalysis = {
  track: { duration: number; tempo: number };
  beats: Interval[];
  segments: (Interval & {
    loudness_start: number;
    loudness_max: number;
    loudness_max_time: number;
    loudness_end: number | null;
    pitches: number[];
  })[];
};

const kept = new Map<string, Promise<SongAnalysis | null>>();
const KEPT = 3;

function load(uri: string) {
  let pending = kept.get(uri);
  if (!pending) {
    pending = rpc<SongAnalysis | null>("song_analysis", { uri }).then(
      (analysis) => (analysis?.beats?.length ? analysis : null),
      () => null,
    );
    kept.set(uri, pending);
    if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
  }
  return pending;
}

/** A Spotify song's analysis while something needs it. */
export function useSongAnalysis(uri: string | undefined, wanted: boolean) {
  const [found, setFound] = useState<{ uri: string; analysis: SongAnalysis }>();
  const song = wanted && uri?.startsWith("spotify:track:") ? uri : undefined;
  useEffect(() => {
    if (!song) return;
    let current = true;
    void load(song).then((analysis) => {
      if (current && analysis) setFound({ uri: song, analysis });
    });
    return () => {
      current = false;
    };
  }, [song]);
  return song && found?.uri === song ? found.analysis : undefined;
}

/** The analysis estimated word timing leans on, only for lyrics without
 *  word timing of their own. */
export function useTimingAnalysis(
  lyrics: Lyrics | null | undefined,
  track: { uri: string; duration_ms: number } | null | undefined,
  settings: Settings,
  forced = false,
) {
  const duration = track?.duration_ms ?? 0;
  const estimated = !!settings.experimental_word_sync || forced;
  const wanted = useMemo(
    () => estimated && needsWordSync(lyrics, duration),
    [estimated, lyrics, duration],
  );
  return useSongAnalysis(track?.uri, wanted);
}

/** The last interval begun by `time`. */
export function intervalAt<T extends { start: number }>(
  intervals: readonly T[],
  time: number,
): T | undefined {
  let low = 0,
    high = intervals.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (intervals[middle].start <= time) low = middle + 1;
    else high = middle;
  }
  return intervals[low - 1];
}
