import { useEffect, useState } from "react";
import { useSongAnalysis, type SongAnalysis } from "./song-analysis";
import { inSourceOrder } from "./ttml-creator-model";
import type { Lyrics } from "./types";
import { displayLyrics, needsWordSync } from "./word-sync";

const ANALYSIS_WAIT = 1500;

const lacksWordTimes = (
  lyrics: Lyrics | null | undefined,
  durationMs: number,
): lyrics is Lyrics => !!lyrics?.synced && needsWordSync(lyrics, durationMs);

/** Line-synced lyrics with each word's time estimated; others unchanged. */
export function estimateWordTimes(
  lyrics: Lyrics,
  durationMs: number,
  analysis?: SongAnalysis,
): Lyrics {
  if (!lacksWordTimes(lyrics, durationMs)) return lyrics;
  // Estimating adds lines without a file index, which would sort to the end.
  const lines = inSourceOrder(lyrics.lines).map(
    ({ ttml_index: _, ...line }) => line,
  );
  return displayLyrics(
    { ...lyrics, lines },
    true,
    false,
    durationMs,
    "off",
    analysis,
  );
}

/** The lyrics a new draft starts from, or undefined while the song's analysis
 *  loads. A late analysis never changes what was already given. */
export function useSeedLyrics(
  lyrics: Lyrics | null | undefined,
  uri: string | undefined,
  durationMs: number,
  estimate: boolean,
): Lyrics | undefined {
  const wanted = estimate && lacksWordTimes(lyrics, durationMs);
  const analysis = useSongAnalysis(uri, wanted);
  const [ready, setReady] = useState<{ from: Lyrics; lyrics: Lyrics }>();
  const settled = !!lyrics && ready?.from === lyrics;
  useEffect(() => {
    if (!wanted || settled) return;
    const finish = () =>
      setReady({
        from: lyrics,
        lyrics: estimateWordTimes(lyrics, durationMs, analysis),
      });
    if (analysis || !uri?.startsWith("spotify:track:")) return finish();
    const timer = window.setTimeout(finish, ANALYSIS_WAIT);
    return () => window.clearTimeout(timer);
  }, [wanted, settled, lyrics, uri, durationMs, analysis]);
  if (!wanted) return lyrics ?? undefined;
  return settled ? ready.lyrics : undefined;
}
