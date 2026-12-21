import { useEffect, useRef, useState } from "react";
import { Check, Snowflake } from "lucide-react";
import { rpc } from "./bridge";
import {
  setSeasonalPreview,
  useSeasonalPreview,
  type SeasonalPreview,
} from "./seasonal-preview";
import type { Track } from "./types";

type Decision = { fits: boolean; decided: boolean };
type Choice = "winter" | "excluded" | "automatic";

const FITS: Record<Choice, boolean | null> = {
  winter: true,
  excluded: false,
  automatic: null,
};
const CHOICES: [Choice, string][] = [
  ["winter", "Winter song"],
  ["excluded", "No winter effect"],
  ["automatic", "Automatic"],
];
const PREVIEWS: [SeasonalPreview, string][] = [
  ["snow", "Snow"],
  ["new-year", "New Year countdown"],
  ["off", "Off"],
];

const choiceOf = (decision?: Decision): Choice | undefined =>
  decision &&
  (!decision.decided ? "automatic" : decision.fits ? "winter" : "excluded");

/** Admin controls for seasonal effects, beside the profile: mark the
 *  playing song as a winter song, or preview an effect out of season. */
export function SeasonalAdmin({
  track,
  songId,
  winterNow,
}: {
  track?: Track;
  songId?: string;
  /** The playing song's lyrics carry a winter season. */
  winterNow: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [decision, setDecision] = useState<Decision>();
  const [saving, setSaving] = useState<Choice>();
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const { preview } = useSeasonalPreview();
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  useEffect(() => {
    setDecision(undefined);
    setMessage(undefined);
    if (!open || !songId) return;
    let live = true;
    void rpc<{ gimmicks?: { winter?: Decision } }>("lyssna_review", {
      method: "get",
      path: `/v1/songs/${songId}`,
    }).then(
      (song) => live && setDecision(song?.gimmicks?.winter),
      () =>
        live &&
        setMessage({
          text: "Couldn't load this song's winter status.",
          error: true,
        }),
    );
    return () => {
      live = false;
    };
  }, [open, songId, track?.uri]);

  const save = async (choice: Choice) => {
    if (!track || saving) return;
    setSaving(choice);
    setMessage(undefined);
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
      setMessage({ text: "Winter status saved." });
    } catch (error) {
      setMessage({
        text:
          typeof error === "string"
            ? error
            : "Couldn't save the winter status.",
        error: true,
      });
    } finally {
      setSaving(undefined);
    }
  };

  const current = choiceOf(decision);
  const markable = !!track && (!!songId || !track.is_local);
  const status = !track
    ? "Play a song to mark it."
    : !markable
      ? "Only Spotify songs can be marked."
      : decision
        ? decision.decided
          ? decision.fits
            ? "Marked as a winter song"
            : "Marked as no winter effect"
          : `Automatic · ${decision.fits ? "snows in season" : "no snow"}`
        : songId
          ? "Looking up…"
          : winterNow
            ? "Snows in season · no Lyssna song yet"
            : "No Lyssna song yet · marks its recording";

  return (
    <div className="profile-menu-root seasonal-admin" ref={root}>
      <button
        className={`icon-button review-button ${open || preview !== "off" ? "active" : ""}`}
        title="Seasonal effects"
        aria-label="Seasonal effects"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Snowflake size={20} />
      </button>
      {open && (
        <div
          className="profile-menu seasonal-admin-menu"
          role="menu"
          aria-label="Seasonal effects"
        >
          <p className="seasonal-admin-heading">
            {track ? track.name : "Seasonal effects"}
          </p>
          <p className="seasonal-admin-status">{status}</p>
          {CHOICES.map(([choice, label]) => (
            <button
              key={choice}
              role="menuitemradio"
              aria-checked={current === choice}
              disabled={!markable || !!saving}
              onClick={() => void save(choice)}
            >
              <span>{saving === choice ? `${label}…` : label}</span>
              {current === choice && <Check size={16} />}
            </button>
          ))}
          {message && (
            <p
              className={`seasonal-admin-status ${message.error ? "error" : ""}`}
              role="status"
            >
              {message.text}
            </p>
          )}
          <p className="seasonal-admin-heading">Preview</p>
          {PREVIEWS.map(([value, label]) => (
            <button
              key={value}
              role="menuitemradio"
              aria-checked={preview === value}
              onClick={() => setSeasonalPreview(value)}
            >
              <span>{label}</span>
              {preview === value && <Check size={16} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
