import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RefreshCw } from "lucide-react";
import { rpc } from "./bridge";

export type CreatorSync = {
  syncing: boolean;
  progress: number;
  start: () => void;
  cancel: () => void;
};

/**
 * Records the song again through Soloist and checks its timing, with every
 * control locked so nothing breaks the pass. Lyssna drives Soloist itself.
 */
export function useCreatorSync({
  audioId,
  notify,
}: {
  audioId?: number;
  notify: (message: string, error?: boolean) => void;
}): CreatorSync {
  const [syncing, setSyncing] = useState(false);
  const [progress, setProgress] = useState(0);
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const running = useRef(false);
  const cancelled = useRef(false);

  const start = useCallback(() => {
    if (audioId === undefined || running.current) return;
    running.current = true;
    cancelled.current = false;
    setProgress(0);
    setSyncing(true);
    const poll = window.setInterval(() => {
      void rpc<{ sync?: number | null }>("creator_recording", { audioId })
        .then((found) => {
          if (typeof found.sync === "number") setProgress(found.sync);
        })
        .catch(() => undefined);
    }, 250);
    rpc<boolean>("creator_sync", { audioId })
      .then((checked) =>
        notifyRef.current(
          checked
            ? "Waveform and spectrogram synced."
            : "Waveform and spectrogram recorded, but Lyssna couldn't double-check their timing. Sync again if they look off.",
        ),
      )
      .catch((error) =>
        cancelled.current
          ? notifyRef.current("Sync cancelled.")
          : notifyRef.current(`Sync stopped: ${error}`, true),
      )
      .finally(() => {
        window.clearInterval(poll);
        running.current = false;
        setSyncing(false);
      });
  }, [audioId]);

  const cancel = useCallback(() => {
    if (!running.current) return;
    cancelled.current = true;
    void rpc("creator_sync_cancel").catch(() => {});
  }, []);

  useEffect(
    () => () => {
      if (running.current) void rpc("creator_sync_cancel").catch(() => {});
    },
    [],
  );

  // Every key is held back while syncing, except closing the window.
  useEffect(() => {
    if (!syncing) return;
    const hold = (event: Event) => {
      if (event instanceof KeyboardEvent && event.altKey && event.key === "F4")
        return;
      if (
        event instanceof KeyboardEvent &&
        event.type === "keydown" &&
        event.key === "Escape"
      )
        cancel();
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
  }, [syncing, cancel]);

  return { syncing, progress, start, cancel };
}

export function CreatorSyncLock({
  progress,
  onCancel,
}: {
  progress: number;
  onCancel: () => void;
}) {
  const [cancelling, setCancelling] = useState(false);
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
          Soloist plays the song once from the start, then a few short moments
          to check the timing, so the waveform and spectrogram line up with what
          you hear. Controls are locked until it finishes or you cancel.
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
        <div className="creator-sync-footer">
          <button
            type="button"
            className="pill outline"
            disabled={cancelling}
            onClick={() => {
              setCancelling(true);
              onCancel();
            }}
          >
            {cancelling ? "Cancelling…" : "Cancel"}
          </button>
          <span className="creator-sync-percent">{percent}%</span>
        </div>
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
