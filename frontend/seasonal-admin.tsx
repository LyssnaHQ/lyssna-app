import { useEffect, useRef, useState } from "react";
import { rpc } from "./bridge";
import { applyWinterStatus } from "./new-year";
import { SettingRow } from "./setting-row";
import type { Track } from "./types";

const choices = { automatic: null, winter: true, excluded: false } as const;
type Choice = keyof typeof choices;
type Decision = { fits: boolean; decided: boolean };

function decisionChoice(decision?: Decision): Choice | "" {
  if (!decision) return "";
  return !decision.decided
    ? "automatic"
    : decision.fits
      ? "winter"
      : "excluded";
}

/** Admins only, as in Lyssna Lyrics: mark the playing song as a winter
 *  song, never one, or back to automatic. */
export function WinterGimmickSetting({
  track,
  songId,
  onNotice,
}: {
  track?: Track;
  songId?: string;
  onNotice: (message: string, error?: boolean) => void;
}) {
  const [decision, setDecision] = useState<Decision>();
  const [looked, setLooked] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState<Choice>();
  const notify = useRef(onNotice);
  notify.current = onNotice;
  const spotify = !!track && (!!songId || !track.is_local);

  useEffect(() => {
    setDecision(undefined);
    setFailed(false);
    setLooked(!songId);
    if (!songId) return;
    let live = true;
    void rpc<{ gimmicks?: { winter?: Decision } }>("lyssna_review", {
      method: "get",
      path: `/v1/songs/${songId}`,
    }).then(
      (song) => {
        if (!live) return;
        setDecision(song?.gimmicks?.winter);
        setLooked(true);
      },
      () => {
        if (!live) return;
        setFailed(true);
        notify.current("Couldn’t load this song’s Winter status.", true);
      },
    );
    return () => {
      live = false;
    };
  }, [songId]);

  const save = async (choice: Choice) => {
    if (!track || saving) return;
    setSaving(choice);
    try {
      const fits = choices[choice];
      const result = await rpc<{
        songs?: { fits: boolean }[];
        isrcs?: { fits: boolean }[];
      }>("lyssna_mark_winter", { track, songId: songId ?? null, fits });
      const applies =
        (songId ? result?.songs?.[0]?.fits : result?.isrcs?.[0]?.fits) ?? fits;
      applyWinterStatus(track.uri, applies);
      setDecision({
        decided: fits !== null,
        fits: fits ?? decision?.fits ?? false,
      });
      notify.current("Winter status saved.");
    } catch (error) {
      notify.current(
        typeof error === "string"
          ? error
          : "Couldn’t save the Winter status. Try again.",
        true,
      );
    } finally {
      setSaving(undefined);
    }
  };

  const title = track
    ? `${track.name}${track.artists.length ? ` · ${track.artists.map((artist) => artist.name).join(", ")}` : ""}`
    : undefined;
  const status =
    decision &&
    (decision.decided
      ? decision.fits
        ? "Winter song"
        : "No winter effect"
      : `Automatic · ${decision.fits ? "Winter effect applies in season" : "No winter effect"}`);
  const ready = spotify && looked && !failed;
  return (
    <SettingRow
      label="Mark song as winter"
      help={[title, status].filter(Boolean).join(" · ") || undefined}
      keywords="admin seasonal snow snowfall song gimmick christmas effect classification"
      unavailable={
        !track
          ? "Play a song to set its Winter effect."
          : !spotify
            ? "Play a Spotify song to set its Winter effect."
            : undefined
      }
    >
      <select
        className="settings-select"
        aria-label="Winter effect for the current song"
        value={saving ?? decisionChoice(decision)}
        disabled={!ready || !!saving}
        aria-busy={!!saving || (spotify && !looked && !failed)}
        onChange={(event) => void save(event.target.value as Choice)}
      >
        <option value="" disabled>
          {ready
            ? "Choose status"
            : track && !failed
              ? "Looking up…"
              : "Unavailable"}
        </option>
        <option value="winter">Winter song</option>
        <option value="excluded">No winter effect</option>
        <option value="automatic">Automatic</option>
      </select>
    </SettingRow>
  );
}
