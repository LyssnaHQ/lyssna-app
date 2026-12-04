import { useEffect, useState } from "react";
import { rpc } from "./bridge";
import type { Settings } from "./types";

type Timing = {
  signed_in: boolean;
  linked: boolean;
  offset_ms: number;
  applies_at_once: boolean;
};

const LIMIT = 10_000;

/** Times the playing YouTube Music video's lyrics apart from Spotify's. A
 *  change plays at once through the song's own offset on this device, and
 *  saving stores it on the song in Lyssna for everyone. */
export function YtmTimingPopover({
  x,
  y,
  uri,
  settings,
  onSettings,
  onClose,
}: {
  x: number;
  y: number;
  uri: string;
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
    rpc<Timing>("ytm_timing").then(
      (answer) => current && setTiming(answer),
      (error) => current && setStatus(String(error)),
    );
    return () => {
      current = false;
    };
  }, [uri]);
  // The device's song offset runs the other way: it moves the clock, so a
  // positive one shows lines earlier.
  const shift = settings.lyric_song_offsets?.[uri] ?? 0;
  const saved = timing?.offset_ms ?? 0;
  const value = saved - shift;
  const set = (next: number) => {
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
      const applied = await rpc<boolean>("set_ytm_timing", { offsetMs: value });
      if (applied) {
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
  const label = (ms: number) => (ms > 0 ? `+${ms}` : ms < 0 ? `−${-ms}` : "0");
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
        <div className="ytm-timing-head">
          <strong>YouTube Music timing</strong>
          <span>Only this video's lyrics move; Spotify keeps its own.</span>
        </div>
        <div className="ytm-timing-stepper">
          {[-100, -10].map((step) => (
            <button
              key={step}
              disabled={!timing}
              aria-label={`${step} milliseconds`}
              onClick={() => set(value + step)}
            >
              {label(step)}
            </button>
          ))}
          <label className="ytm-timing-value" data-changed={shift !== 0}>
            <input
              key={value}
              type="text"
              inputMode="numeric"
              aria-label="Offset in milliseconds"
              disabled={!timing}
              defaultValue={label(value)}
              onFocus={(event) => event.currentTarget.select()}
              onBlur={(event) => {
                const typed = Number(
                  event.target.value.replace(/−/g, "-").trim(),
                );
                if (Number.isFinite(typed)) set(typed);
                else event.target.value = label(value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                  event.preventDefault();
                  const step = event.shiftKey ? 100 : 10;
                  set(value + (event.key === "ArrowUp" ? step : -step));
                }
              }}
            />
            <span>ms</span>
          </label>
          {[10, 100].map((step) => (
            <button
              key={step}
              disabled={!timing}
              aria-label={`+${step} milliseconds`}
              onClick={() => set(value + step)}
            >
              {label(step)}
            </button>
          ))}
        </div>
        <div className="ytm-timing-hint">
          <span>Lyrics earlier</span>
          <span>Lyrics later</span>
        </div>
        <div className="ytm-timing-actions">
          <button
            className="ytm-timing-reset"
            disabled={!shift || saving}
            onClick={() => set(saved)}
          >
            Reset
          </button>
          <button
            className="ytm-timing-save"
            disabled={!timing?.signed_in || !shift || saving}
            title={
              timing && !timing.signed_in
                ? "Sign in to Lyssna in Settings to save"
                : undefined
            }
            onClick={() => void save()}
          >
            {saving ? "Saving…" : "Save for everyone"}
          </button>
        </div>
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
