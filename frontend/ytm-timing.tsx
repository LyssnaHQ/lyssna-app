import { useEffect, useState, type CSSProperties } from "react";
import { Minus, Plus } from "lucide-react";
import { rpc } from "./bridge";
import type { Settings } from "./types";

type Timing = {
  signed_in: boolean;
  linked: boolean;
  offset_ms: number;
  applies_at_once: boolean;
};

const LIMIT = 60_000;
// The slider reaches this far either way, further once a change goes past.
const SLIDER = 10_000;

/** Times the playing YouTube Music video's lyrics apart from Spotify's. A
 *  change plays at once through the song's own offset on this device, and
 *  saving stores it on the song in Lyssna for everyone. */
export function YtmTimingPopover({
  x,
  y,
  uri,
  video,
  settings,
  onSettings,
  onClose,
}: {
  x: number;
  y: number;
  uri: string;
  /** A Spotify song shown with its music video: the lyrics keep Spotify's
   *  timing and the video moves instead, tried out here before saving. */
  video?: {
    id: string;
    offset: number;
    linked: boolean;
    draft: number | null;
    onDraft: (ms: number | null) => void;
    onSaved: (ms: number) => void;
  };
  settings: Settings;
  onSettings: (settings: Partial<Settings>) => void;
  onClose: () => void;
}) {
  const [timing, setTiming] = useState<Timing | null>(null);
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let current = true;
    setTiming(null);
    rpc<Timing>("ytm_timing", { videoId: video?.id }).then(
      (answer) => current && setTiming(answer),
      (error) => current && setStatus(String(error)),
    );
    return () => {
      current = false;
    };
  }, [uri, video?.id]);
  // The device's song offset runs the other way: it moves the clock, so a
  // positive one shows lines earlier.
  const shift = settings.lyric_song_offsets?.[uri] ?? 0;
  const saved = timing?.offset_ms ?? 0;
  const value = video ? (video.draft ?? saved) : saved - shift;
  const set = (next: number) => {
    if (video) {
      const ms = Math.max(
        saved - LIMIT,
        Math.min(saved + LIMIT, Math.round(next)),
      );
      video.onDraft(ms === saved ? null : ms);
      setStatus("");
      return;
    }
    const amount = Math.max(-LIMIT, Math.min(LIMIT, Math.round(saved - next)));
    const offsets = { ...settings.lyric_song_offsets };
    if (amount) offsets[uri] = amount;
    else delete offsets[uri];
    onSettings({ lyric_song_offsets: offsets });
    setStatus("");
  };
  const save = async () => {
    setSaving(true);
    setStatus("");
    try {
      const applied = await rpc<boolean>("set_ytm_timing", {
        offsetMs: value,
        videoId: video?.id,
      });
      if (applied && video) {
        setTiming((old) => old && { ...old, offset_ms: value, linked: true });
        video.onSaved(value);
        setStatus("Saved for this video");
      } else if (applied) {
        setTiming((old) => old && { ...old, offset_ms: value, linked: true });
        const offsets = { ...settings.lyric_song_offsets };
        delete offsets[uri];
        onSettings({ lyric_song_offsets: offsets });
        setStatus("Saved for YouTube Music");
      } else {
        setStatus("Sent for review. It plays this way here meanwhile.");
      }
    } catch (error) {
      setStatus(String(error));
    } finally {
      setSaving(false);
    }
  };
  const label = (ms: number) =>
    ms > 0 ? `+${ms}` : ms < 0 ? `\u2212${-ms}` : "0";
  const change = value - saved;
  const step = (event: { shiftKey: boolean }, sign: number) =>
    set(value + sign * (event.shiftKey ? 100 : 10));
  const reach = Math.min(LIMIT, Math.max(SLIDER, Math.abs(change) + 1_000));
  const fill = (to: number) => `${50 + (50 * to) / reach}%`;
  return (
    <>
      <div className="popover-dismiss" onClick={onClose} />
      <div
        className="song-menu popover ytm-timing"
        role="dialog"
        aria-label="YouTube Music timing"
        style={{ left: x, top: y }}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
      >
        <header className="ytm-timing-head">
          <strong>Lyrics timing</strong>
          <span>
            {video
              ? "Lines the music video up with Spotify's audio."
              : "For this YouTube Music video. Spotify keeps its own."}
          </span>
        </header>
        <div className="ytm-timing-dial">
          <button
            className="ytm-timing-nudge"
            disabled={!timing}
            title="Lyrics earlier (Shift: 100 ms)"
            aria-label="Lyrics earlier"
            onClick={(event) => step(event, -1)}
          >
            <Minus size={18} />
          </button>
          <label className="ytm-timing-readout" data-changed={change !== 0}>
            <span className="ytm-timing-number">
              <input
                key={value}
                type="text"
                inputMode="numeric"
                aria-label="Offset in milliseconds"
                disabled={!timing}
                size={Math.max(2, label(value).length)}
                defaultValue={label(value)}
                onFocus={(event) => event.currentTarget.select()}
                onBlur={(event) => {
                  const typed = Number(
                    event.target.value.replace(/\u2212/g, "-").trim(),
                  );
                  if (Number.isFinite(typed)) set(typed);
                  else event.target.value = label(value);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                    event.preventDefault();
                    step(event, event.key === "ArrowUp" ? 1 : -1);
                  }
                }}
              />
              <small>ms</small>
            </span>
            <span className="ytm-timing-caption">
              {!timing
                ? "Loading…"
                : change
                  ? `${label(change)} ms from saved`
                  : timing.linked
                    ? "Saved timing"
                    : "Not saved for this video yet"}
            </span>
          </label>
          <button
            className="ytm-timing-nudge"
            disabled={!timing}
            title="Lyrics later (Shift: 100 ms)"
            aria-label="Lyrics later"
            onClick={(event) => step(event, 1)}
          >
            <Plus size={18} />
          </button>
        </div>
        <div className="ytm-timing-steps">
          {([-100, -10, 10, 100] as const).map((delta) => (
            <button
              key={delta}
              type="button"
              className="ytm-timing-step"
              disabled={!timing}
              onClick={() => set(value + delta)}
            >
              {label(delta)}
            </button>
          ))}
        </div>
        <input
          className="ytm-timing-slider"
          type="range"
          aria-label="Shift from saved timing"
          min={-reach}
          max={reach}
          step={10}
          disabled={!timing}
          value={change}
          style={
            {
              "--from": fill(Math.min(0, change)),
              "--to": fill(Math.max(0, change)),
            } as CSSProperties
          }
          onChange={(event) => set(saved + Number(event.target.value))}
        />
        <div className="ytm-timing-ends" aria-hidden="true">
          <span>Earlier</span>
          <span>Later</span>
        </div>
        <footer className="ytm-timing-actions">
          <button
            className="ytm-timing-reset"
            disabled={!change || saving}
            onClick={() => set(saved)}
          >
            Reset
          </button>
          <button
            className="ytm-timing-save"
            disabled={!timing?.signed_in || !change || saving}
            title={
              timing && !timing.signed_in
                ? "Sign in to Lyssna in Settings to save"
                : undefined
            }
            onClick={() => void save()}
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </footer>
        {(status || (timing && !timing.signed_in)) && (
          <p className="ytm-timing-status" role="status">
            {status ||
              "Sign in to Lyssna in Settings to save it for everyone. Until then it plays this way on this device."}
          </p>
        )}
      </div>
    </>
  );
}
