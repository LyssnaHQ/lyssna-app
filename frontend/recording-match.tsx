import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { rpc } from "./bridge";
import { formatTime } from "./state";
import type { Track } from "./types";

type Suggestion = {
  title: string;
  artists: string[];
  album?: string;
  duration_ms: number;
  isrc: string;
};

/** The ISRC a local file goes by; undefined while it is looked up. */
export function useLocalIsrc(track: Track | undefined) {
  const [found, setFound] = useState<{ uri: string; isrc: string | null }>();
  const latest = useRef(track);
  latest.current = track;
  const uri = track?.uri;
  useEffect(() => {
    if (!uri) return;
    let live = true;
    const keep = (isrc: string | null) => live && setFound({ uri, isrc });
    void rpc<string | null>("local_track_isrc", {
      track: latest.current,
    }).then(
      (isrc) => keep(isrc ?? null),
      () => keep(null),
    );
    return () => {
      live = false;
    };
  }, [uri]);
  return [
    uri && found?.uri === uri ? found.isrc : undefined,
    (isrc: string) => uri && setFound({ uri, isrc }),
  ] as const;
}

/** Ties a local file to its recording, so its lyrics can be found and sent
 *  to Lyssna. */
export function RecordingMatch({
  track,
  isrc,
  onMatch,
}: {
  track: Track;
  isrc: string | null | undefined;
  onMatch: (isrc: string) => void;
}) {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [unverified, setUnverified] = useState<string>();
  const [editing, setEditing] = useState(false);
  // Null once there is nothing to suggest.
  const [suggestion, setSuggestion] = useState<Suggestion | null>();
  const form = isrc === null || editing;
  const latest = useRef(track);
  latest.current = track;
  useEffect(() => {
    if (!form) return;
    let live = true;
    setSuggestion(undefined);
    void rpc<Suggestion | null>("local_suggest_isrc", {
      track: latest.current,
    }).then(
      (found) => live && setSuggestion(found ?? null),
      () => live && setSuggestion(null),
    );
    return () => {
      live = false;
    };
  }, [form, track.uri]);
  const finish = (code?: string) => {
    if (code) onMatch(code);
    setEditing(false);
    setInput("");
    setUnverified(undefined);
    setProblem("");
  };
  const attempt = async (action: () => Promise<void>) => {
    setBusy(true);
    setProblem("");
    try {
      await action();
    } catch (error) {
      setProblem(String(error));
    } finally {
      setBusy(false);
    }
  };
  const confirm = (value: string) =>
    void attempt(async () =>
      finish(await rpc<string>("local_confirm_isrc", { track, value })),
    );
  if (isrc === undefined) return null;
  if (!form)
    return (
      <section className="load-ttml-match" aria-label="Local recording match">
        <div className="load-ttml-match-row">
          <div>
            <strong>Local recording matched</strong>
            <small>{isrc}</small>
          </div>
          {!track.isrc && (
            <div className="load-ttml-actions">
              <button onClick={() => setEditing(true)}>
                <span>Change match</span>
              </button>
            </div>
          )}
        </div>
      </section>
    );
  return (
    <section className="load-ttml-match" aria-label="Match local recording">
      <strong>Match local recording</strong>
      <form
        className="load-ttml-match-row"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || !input.trim()) return;
          void attempt(async () => {
            const found = await rpc<{ isrc: string; verified: boolean }>(
              "local_match_recording",
              { track, value: input },
            );
            if (found.verified) finish(found.isrc);
            else setUnverified(found.isrc);
          });
        }}
      >
        <label className="load-ttml-search">
          <Search size={15} aria-hidden="true" />
          <input
            aria-label="ISRC, Spotify song link or Spotify album link"
            placeholder="ISRC, or Spotify song or album link"
            maxLength={300}
            spellCheck={false}
            autoComplete="off"
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              setUnverified(undefined);
              setProblem("");
            }}
          />
        </label>
        <div className="load-ttml-actions">
          <button type="submit" disabled={busy || !input.trim()}>
            <span>{busy ? "Checking…" : "Find match"}</span>
          </button>
          {editing && (
            <button type="button" disabled={busy} onClick={() => finish()}>
              <span>Cancel</span>
            </button>
          )}
        </div>
      </form>
      {problem && (
        <small className="load-ttml-match-problem" role="alert">
          {problem}
        </small>
      )}
      {unverified && (
        <div className="load-ttml-match-row">
          <div>
            <strong>{unverified}</strong>
            <small>
              This code couldn’t be checked against the file. Use it only if it
              belongs to this recording.
            </small>
          </div>
          <div className="load-ttml-actions">
            <button disabled={busy} onClick={() => confirm(unverified)}>
              <span>Use entered ISRC</span>
            </button>
          </div>
        </div>
      )}
      {suggestion ? (
        <div className="load-ttml-match-row">
          <div>
            <small>Suggested. Check it is the same recording first.</small>
            <strong>{suggestion.title}</strong>
            <small>
              {[
                suggestion.artists.join(", "),
                suggestion.album,
                formatTime(suggestion.duration_ms),
                suggestion.isrc,
              ]
                .filter(Boolean)
                .join(" · ")}
            </small>
          </div>
          <div className="load-ttml-actions">
            <button disabled={busy} onClick={() => confirm(suggestion.isrc)}>
              <span>Use suggestion</span>
            </button>
          </div>
        </div>
      ) : (
        <small role="status">
          {suggestion === undefined
            ? "Finding a suggested recording…"
            : "No suggested recording found."}
        </small>
      )}
    </section>
  );
}
