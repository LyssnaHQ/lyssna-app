import { useEffect, useMemo, useState } from "react";
import { rpc, subscribe } from "./bridge";
import type { Track } from "./types";

/** Local files for the songs on a page that Spotify can't play, by the
 *  song's URI. Looked up once each, and again when Local Files change. */
export function useStandIns(tracks: Track[], enabled: boolean) {
  const [found, setFound] = useState<ReadonlyMap<string, Track>>(new Map());
  const [scan, setScan] = useState(0);
  useEffect(() => {
    const stop = subscribe((event) => {
      if (event.type === "local_files") setScan((count) => count + 1);
    });
    return () => void stop.then((unlisten) => unlisten());
  }, []);
  const missing = useMemo(
    () =>
      enabled
        ? tracks.filter(
            (track) =>
              track.unavailable && track.uri.startsWith("spotify:track:"),
          )
        : [],
    [tracks, enabled],
  );
  const key = missing.map((track) => track.uri).join();
  useEffect(() => {
    setFound((old) => (old.size ? new Map() : old));
    if (!missing.length) return;
    let live = true;
    rpc<Record<string, Track>>("stand_ins", { tracks: missing }).then(
      (files) => {
        const entries = Object.entries(files ?? {});
        if (live && entries.length) setFound(new Map(entries));
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [key, scan]);
  return found;
}
