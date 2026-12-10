import { useEffect, useState } from "react";
import { Check, ExternalLink, LoaderCircle } from "lucide-react";
import type { Settings, SoloistStatus } from "./types";
import { IS_MAC } from "./platform";
import {
  SOLOIST_DASHBOARD,
  SOLOIST_DEVICE,
  SOLOIST_MAC_ONLY,
} from "./soloist-settings";

export type SoloistReason = "refused" | "free" | "manual";

const STEPS = ["Turn on", "API key", "Download", "Connect"];

/** Mirrors the backend's check, so a bad paste is caught before saving. */
export function looksLikeSoloistKey(key: string) {
  return /^[A-Za-z0-9._-]{16,256}$/.test(key);
}

function stepOf(on: boolean, status: SoloistStatus | null | undefined) {
  if (!on) return 0;
  switch (status?.state) {
    case "needs_key":
      return 1;
    case "needs_pairing":
      return 3;
    case "ready":
      return 4;
    default:
      return 2;
  }
}

/**
 * Walks through turning Soloist on, adding its key, the download and the
 * one-time device pick. Each step follows Soloist's own status, so it
 * moves on by itself.
 */
export function SoloistSetup({
  settings,
  status,
  reason,
  mandatory,
  supported,
  onSettings,
  onCall,
  onOpen,
  onClose,
}: {
  settings: Settings;
  status: SoloistStatus | null | undefined;
  reason: SoloistReason;
  /** Opened because this account can't play otherwise: it stays until done. */
  mandatory: boolean;
  supported: boolean;
  onSettings: (settings: Partial<Settings>) => void;
  onCall: <T = void>(
    command: string,
    args?: Record<string, unknown>,
  ) => Promise<T | undefined>;
  onOpen: (url: string) => void;
  onClose: () => void;
}) {
  const on = !!settings.soloist;
  const step = stepOf(on, status);
  const failed = on && status?.state === "failed" ? status.message : null;
  const unsupported = !supported || status?.state === "unsupported";
  const required = mandatory && !unsupported;
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [desktopApp, setDesktopApp] = useState(false);
  useEffect(() => {
    if (step !== 3) return;
    let live = true;
    void onCall<boolean>("spotify_app_installed").then((installed) => {
      if (live) setDesktopApp(!!installed);
    });
    return () => {
      live = false;
    };
  }, [step, onCall]);
  const trimmed = key.trim();
  const badKey = !!trimmed && !looksLikeSoloistKey(trimmed);
  const save = async () => {
    if (!trimmed || badKey) return;
    setSaving(true);
    try {
      if (await onCall<boolean>("soloist_key", { key: trimmed })) setKey("");
    } finally {
      setSaving(false);
    }
  };
  const retry = () => {
    onSettings({ soloist: false });
    setTimeout(() => onSettings({ soloist: true }), 400);
  };
  const why =
    reason === "refused"
      ? "Spotify won't unlock songs for this account in Lyssna's own player, so nothing can play yet."
      : reason === "free"
        ? "Spotify Free accounts can't play in Lyssna's own player."
        : null;

  let body;
  if (unsupported) {
    body = (
      <>
        <h2 id="soloist-setup-title">Spotify Soloist can't run here</h2>
        {why && <p>{why}</p>}
        <p>
          {IS_MAC
            ? SOLOIST_MAC_ONLY
            : "Spotify Soloist isn't available on this computer."}
        </p>
        <Alternative />
        <div className="inline-actions">
          <button className="pill primary" autoFocus onClick={onClose}>
            Close
          </button>
        </div>
      </>
    );
  } else if (failed) {
    body = (
      <>
        <h2 id="soloist-setup-title">Soloist ran into a problem</h2>
        <p className="soloist-setup-error" role="alert">
          {failed}
        </p>
        <p>
          Lyssna keeps retrying on its own. Check your internet connection, then
          try again. If it keeps failing, turn Soloist off and on in Settings,
          or restart Lyssna.
        </p>
        <div className="inline-actions">
          {!required && (
            <button className="pill" onClick={onClose}>
              Close
            </button>
          )}
          <button className="pill primary" autoFocus onClick={retry}>
            Try again
          </button>
        </div>
      </>
    );
  } else if (step === 0) {
    body = (
      <>
        <h2 id="soloist-setup-title">
          {why
            ? "This account needs Spotify Soloist"
            : "Set up Spotify Soloist"}
        </h2>
        {why && <p>{why}</p>}
        <p>
          Spotify Soloist is Spotify's official background player. Lyssna
          downloads it from Spotify and runs it for you, and your music plays
          through it. You set it up once and it takes about two minutes.
        </p>
        <h3>You'll need</h3>
        <ul className="soloist-setup-needs">
          <li>
            A free Soloist API key from Spotify for Developers. It has to be
            made while logged in with a Spotify Premium account.
          </li>
          <li>
            The Spotify app on your phone or another computer, logged in to this
            same account, to pick Lyssna once.
          </li>
        </ul>
        {why && <Alternative />}
        <div className="inline-actions">
          {!required && (
            <button className="pill" onClick={onClose}>
              Not now
            </button>
          )}
          <button
            className="pill primary"
            autoFocus
            onClick={() => onSettings({ soloist: true })}
          >
            Set up Soloist
          </button>
        </div>
      </>
    );
  } else if (step === 1) {
    body = (
      <>
        <h2 id="soloist-setup-title">Add your Soloist API key</h2>
        <ol className="soloist-setup-list">
          <li>
            <span>
              Open Spotify for Developers and log in with your Spotify account.
              Accept the developer terms if it asks.
            </span>
            <button
              className="pill outline"
              onClick={() => onOpen(SOLOIST_DASHBOARD)}
            >
              Open Spotify for Developers <ExternalLink size={13} />
            </button>
          </li>
          <li>
            <span>Create a Soloist API key, then copy all of it.</span>
          </li>
          <li>
            <span>Paste it here and save.</span>
            <div className="soloist-setup-key">
              <input
                className="field"
                type="password"
                autoComplete="off"
                spellCheck={false}
                autoFocus
                aria-label="Soloist API key"
                aria-invalid={badKey}
                placeholder="Paste your API key"
                value={key}
                onChange={(event) => setKey(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void save();
                }}
              />
              <button
                className="pill primary"
                disabled={!trimmed || badKey || saving}
                onClick={() => void save()}
              >
                Save key
              </button>
            </div>
            {badKey && (
              <span className="soloist-setup-error" role="alert">
                That doesn't look like a Soloist API key. Copy the whole key,
                without spaces or quotes.
              </span>
            )}
          </li>
        </ol>
        <p className="soloist-setup-note">
          The key stays on this computer, in{" "}
          {IS_MAC
            ? "Lyssna's encrypted credential store"
            : "Windows Credential Manager"}
          .
        </p>
        <div className="inline-actions">
          {!required && (
            <button className="pill" onClick={onClose}>
              Finish later
            </button>
          )}
        </div>
      </>
    );
  } else if (step === 2) {
    body = (
      <>
        <h2 id="soloist-setup-title">
          {status?.state === "installing"
            ? "Downloading Spotify Soloist"
            : "Starting Spotify Soloist"}
        </h2>
        <p className="soloist-setup-wait" role="status">
          <LoaderCircle className="spin" size={18} />
          <span>
            {status?.state === "installing"
              ? "Lyssna is downloading Soloist straight from Spotify. The first download can take a minute."
              : "Almost there."}
          </span>
        </p>
        {!IS_MAC && (
          <p className="soloist-setup-note">
            If Windows asks whether Spotify Soloist may use your network, allow
            it on private networks so the Spotify app can find it.
          </p>
        )}
        <div className="inline-actions">
          {!required && (
            <button className="pill" onClick={onClose}>
              Hide
            </button>
          )}
        </div>
      </>
    );
  } else if (step === 3) {
    body = (
      <>
        <h2 id="soloist-setup-title">Pick “{SOLOIST_DEVICE}” once</h2>
        <p>
          Soloist signs in through the Spotify app, using the same account as
          Lyssna. You only do this once.
        </p>
        {desktopApp ? (
          <>
            <div className="inline-actions soloist-setup-open">
              <button
                className="pill primary"
                autoFocus
                onClick={() => void onCall("open_spotify_app")}
              >
                <span>Open Spotify</span> <ExternalLink size={13} />
              </button>
            </div>
            <ol className="soloist-setup-list">
              <li>
                <span>
                  In Spotify, click <strong>Connect to a device</strong> at the
                  bottom right, next to the volume.
                </span>
              </li>
              <li>
                <span>
                  Pick <strong>{SOLOIST_DEVICE}</strong>.
                </span>
              </li>
            </ol>
          </>
        ) : (
          <ol className="soloist-setup-list">
            <li>
              <span>
                Open the Spotify app on your phone, on the same Wi-Fi as this
                computer.
              </span>
            </li>
            <li>
              <span>
                Play any song, tap the devices icon and pick{" "}
                <strong>{SOLOIST_DEVICE}</strong>.
              </span>
            </li>
          </ol>
        )}
        <p className="soloist-setup-wait" role="status">
          <LoaderCircle className="spin" size={18} />
          <span>Waiting for you to pick {SOLOIST_DEVICE}…</span>
        </p>
        {desktopApp && (
          <details className="soloist-setup-help">
            <summary>Use your phone instead</summary>
            <ul>
              <li>
                Open the Spotify app on your phone, on the same Wi-Fi as this
                computer.
              </li>
              <li>
                Play any song, tap the devices icon and pick {SOLOIST_DEVICE}.
              </li>
            </ul>
          </details>
        )}
        <details className="soloist-setup-help">
          <summary>{SOLOIST_DEVICE} isn't in the list</summary>
          <ul>
            <li>
              Check both devices are on the same network, not a guest network,
              and that no VPN is on.
            </li>
            <li>Close the Spotify app fully and open it again.</li>
            {!IS_MAC && (
              <li>
                Allow Spotify Soloist through Windows Firewall on private
                networks, and make sure Windows treats your Wi-Fi as private.
              </li>
            )}
            {IS_MAC && (
              <li>
                Allow Spotify Soloist under System Settings, Privacy &amp;
                Security, Local Network.
              </li>
            )}
            <li>
              Pick it from the Spotify app on a computer instead of a phone, or
              the other way round.
            </li>
          </ul>
        </details>
        <div className="inline-actions">
          {!required && (
            <button className="pill" onClick={onClose}>
              Finish later
            </button>
          )}
        </div>
      </>
    );
  } else {
    body = (
      <>
        <h2 id="soloist-setup-title">Soloist is ready</h2>
        <p>
          Your music now plays through Spotify Soloist. You won't need to set it
          up again on this computer.
          {reason === "refused" && " What was playing moves over to it now."}
        </p>
        <div className="inline-actions">
          <button className="pill primary" autoFocus onClick={onClose}>
            Done
          </button>
        </div>
      </>
    );
  }

  return (
    <div
      className="modal-backdrop soloist-setup-backdrop"
      onClick={(event) => {
        event.stopPropagation();
        if (!required) onClose();
      }}
    >
      <section
        className="dialog soloist-setup-dialog"
        role={required ? "alertdialog" : "dialog"}
        aria-modal="true"
        aria-labelledby="soloist-setup-title"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          if (!required) onClose();
        }}
      >
        {!unsupported && (
          <ol className="soloist-setup-steps" aria-label="Setup steps">
            {STEPS.map((label, index) => (
              <li
                key={label}
                className={
                  index < step ? "done" : index === step ? "current" : ""
                }
                aria-current={index === step ? "step" : undefined}
              >
                <span className="soloist-setup-dot">
                  {index < step ? <Check size={12} /> : <b>{index + 1}</b>}
                </span>
                <span className="soloist-setup-label">{label}</span>
              </li>
            ))}
          </ol>
        )}
        {body}
      </section>
    </div>
  );
}

function Alternative() {
  return (
    <p className="soloist-setup-note">
      Without Soloist, you can still play through the Spotify app: open it, then
      pick its device from Lyssna's Devices button. Picking Lyssna in the
      Spotify app's own device list won't work.
    </p>
  );
}
