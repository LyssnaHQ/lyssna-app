import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RefreshCw } from "lucide-react";
import { rpc } from "./bridge";
import type { PlayerRequest } from "./types";

// Soloist goes on to the next song at the end, which would end the sync on
// another song; stopping just short keeps it on this one.
const END_MARGIN_MS = 400;
const STALL_MS = 6000;

export type CreatorSync = {
  syncing: boolean;
  progress: number;
  start: () => void;
};

/**
 * Records the song again in one unbroken pass through Soloist, from the
 * start, with every control locked so nothing breaks the pass.
 */
export function useCreatorSync({
  audioId,
  durationMs,
  read,
  playing,
  onPlayer,
  notify,
}: {
  audioId?: number;
  durationMs: number;
  /** Soloist's position, as it reports it. */
  read: () => number;
  playing: boolean;
  onPlayer: (request: PlayerRequest) => void;
  notify: (message: string, error?: boolean) => void;
}): CreatorSync {
  const [syncing, setSyncing] = useState(false);
  const [progress, setProgress] = useState(0);
  const live = useRef({ audioId, durationMs, read, playing, onPlayer, notify });
  live.current = { audioId, durationMs, read, playing, onPlayer, notify };
  const run = useRef(0);
  const timer = useRef<number | undefined>(undefined);

  const stop = useCallback((error?: string) => {
    run.current++;
    window.clearInterval(timer.current);
    timer.current = undefined;
    setSyncing(false);
    if (error) live.current.notify(`Sync stopped: ${error}`, true);
  }, []);

  const start = useCallback(() => {
    const { audioId, durationMs, read, playing } = live.current;
    if (audioId === undefined || !durationMs || timer.current !== undefined)
      return;
    const id = ++run.current;
    const back = { position: read(), playing };
    setProgress(0);
    setSyncing(true);
    const send = (request: PlayerRequest) => live.current.onPlayer(request);
    rpc("creator_resync", { audioId })
      .then(() => {
        if (run.current !== id) return;
        send({ command: "seek", positionMs: 0 });
        if (!live.current.playing) send({ command: "play" });
        const began = performance.now();
        let heard = began;
        timer.current = window.setInterval(() => {
          const now = live.current;
          if (run.current !== id) return;
          if (now.audioId !== audioId) {
            stop("the song changed.");
            return;
          }
          const at = now.read();
          if (now.playing) heard = performance.now();
          else if (performance.now() - heard > STALL_MS) {
            stop("the song stopped playing.");
            return;
          }
          if (performance.now() - began > durationMs + 60_000) {
            stop("it took too long.");
            return;
          }
          setProgress(Math.min(1, at / durationMs));
          if (now.playing && at >= durationMs - END_MARGIN_MS) {
            send({ command: "pause" });
            send({
              command: "seek",
              positionMs: Math.max(0, Math.round(back.position)),
            });
            if (back.playing) send({ command: "play" });
            stop();
            now.notify("Waveform and spectrogram synced.");
          }
        }, 200);
      })
      .catch((error) => {
        if (run.current === id) stop(String(error));
      });
  }, [stop]);

  useEffect(() => () => stop(), [stop]);

  // Every key is held back while syncing, except closing the window.
  useEffect(() => {
    if (!syncing) return;
    const hold = (event: Event) => {
      if (event instanceof KeyboardEvent && event.altKey && event.key === "F4")
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const kinds = ["keydown", "keyup", "keypress", "wheel"] as const;
    for (const kind of kinds)
      window.addEventListener(kind, hold, { capture: true, passive: false });
    document.body.classList.add("creator-syncing");
    const focused = document.activeElement;
    if (focused instanceof HTMLElement) focused.blur();
    return () => {
      for (const kind of kinds)
        window.removeEventListener(kind, hold, { capture: true });
      document.body.classList.remove("creator-syncing");
    };
  }, [syncing]);

  return { syncing, progress, start };
}

export function CreatorSyncLock({ progress }: { progress: number }) {
  const percent = Math.round(progress * 100);
  return createPortal(
    <div
      className="creator-sync-lock"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="creator-sync-title"
      aria-describedby="creator-sync-detail"
      onPointerDownCapture={(event) => event.preventDefault()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="creator-sync-card">
        <div className="creator-sync-heading">
          <RefreshCw
            size={18}
            aria-hidden="true"
            className="creator-sync-spin"
          />
          <span id="creator-sync-title">Syncing waveform…</span>
        </div>
        <p id="creator-sync-detail">
          Soloist plays the song once from the start to line up the waveform and
          spectrogram with what you hear. Controls are locked until it finishes.
        </p>
        <div
          className="creator-sync-bar"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <div style={{ width: `${percent}%` }} />
        </div>
        <span className="creator-sync-percent">{percent}%</span>
      </div>
    </div>,
    document.body,
  );
}

export function SyncButton({
  syncing,
  onSync,
}: {
  syncing: boolean;
  onSync: () => void;
}) {
  return (
    <button
      type="button"
      className="icon-button creator-sync-button"
      aria-label="Sync waveform and spectrogram"
      aria-busy={syncing}
      title="Play the song once from the start to line up the waveform and spectrogram with what you hear"
      disabled={syncing}
      onClick={onSync}
    >
      <RefreshCw size={17} aria-hidden="true" />
      <span>Sync</span>
    </button>
  );
}
