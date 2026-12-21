import { useEffect, useRef, useState } from "react";
import { rpc } from "./bridge";
import {
  setSeasonalPreview,
  useSeasonalPreview,
  type SeasonalPreview,
} from "./seasonal-preview";
import { SettingRow } from "./setting-row";
import type { Track } from "./types";

type Decision = { fits: boolean; decided: boolean };
type Choice = "winter" | "excluded" | "automatic";

const FITS: Record<Choice, boolean | null> = {
  winter: true,
  excluded: false,
  automatic: null,
};

const choiceOf = (decision?: Decision): Choice | "" =>
  !decision
    ? ""
    : !decision.decided
      ? "automatic"
      : decision.fits
        ? "winter"
        : "excluded";

/** Admins only: mark the playing song as a winter song, or preview an
 *  effect out of season. */
export function SeasonalAdminSettings({
  track,
  songId,
  winterNow,
  onNotice,
}: {
  track?: Track;
  songId?: string;
  /** The playing song's lyrics carry a winter season. */
  winterNow: boolean;
  onNotice: (message: string, error?: boolean) => void;
}) {
  const [decision, setDecision] = useState<Decision>();
  const [saving, setSaving] = useState<Choice>();
  const { preview } = useSeasonalPreview();
  const notify = useRef(onNotice);
  notify.current = onNotice;

  useEffect(() => {
    setDecision(undefined);
    if (!songId) return;
    let live = true;
    void rpc<{ gimmicks?: { winter?: Decision } }>("lyssna_review", {
      method: "get",
      path: `/v1/songs/${songId}`,
    }).then(
      (song) => live && setDecision(song?.gimmicks?.winter),
      () =>
        live &&
        notify.current("Couldn't load this song's winter status.", true),
    );
    return () => {
      live = false;
    };
  }, [songId, track?.uri]);

  const save = async (choice: Choice) => {
    if (!track || saving) return;
    setSaving(choice);
    try {
      await rpc("lyssna_mark_winter", {
        track,
        songId: songId ?? null,
        fits: FITS[choice],
      });
      setDecision(
        choice === "automatic"
          ? { decided: false, fits: decision?.fits ?? false }
          : { decided: true, fits: choice === "winter" },
      );
      onNotice("Winter status saved.");
    } catch (error) {
      onNotice(
        typeof error === "string" ? error : "Couldn't save the winter status.",
        true,
      );
    } finally {
      setSaving(undefined);
    }
  };

  const markable = !!track && (!!songId || !track.is_local);
  const status = decision
    ? decision.decided
      ? decision.fits
        ? "Marked as a winter song"
        : "Marked as no winter effect"
      : `Automatic · ${decision.fits ? "snows in season" : "no snow"}`
    : songId
      ? "Looking up…"
      : winterNow
        ? "Snows in season"
        : "Not on Lyssna yet · the mark goes on its recording";
  return (
    <>
      <SettingRow
        label="Mark song as winter"
        help={track ? `${track.name} · ${status}` : undefined}
        keywords="admin seasonal snow snowfall winter christmas gimmick effect classification"
        unavailable={
          !track
            ? "Play a song to set its winter effect."
            : !markable
              ? "Only Spotify songs can be marked."
              : undefined
        }
      >
        <select
          className="settings-select"
          aria-label="Winter effect for the current song"
          value={saving ?? (songId ? choiceOf(decision) : "")}
          disabled={!markable || !!saving}
          onChange={(event) => void save(event.target.value as Choice)}
        >
          <option value="" disabled>
            Choose status
          </option>
          <option value="winter">Winter song</option>
          <option value="excluded">No winter effect</option>
          <option value="automatic">Automatic</option>
        </select>
      </SettingRow>
      <SettingRow
        label="Preview seasonal effects"
        help="Show snow or a 10-second New Year countdown and fireworks behind the lyrics now, out of season. Only on this computer, until Lyssna closes."
        keywords="admin seasonal preview test snow snowfall new year countdown fireworks christmas"
      >
        <select
          className="settings-select"
          aria-label="Preview seasonal effects"
          value={preview}
          onChange={(event) =>
            setSeasonalPreview(event.target.value as SeasonalPreview)
          }
        >
          <option value="off">Off</option>
          <option value="snow">Snow</option>
          <option value="new-year">New Year</option>
        </select>
      </SettingRow>
    </>
  );
}
