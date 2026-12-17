import { useEffect, useLayoutEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { X } from "lucide-react";
import { rpc } from "./bridge";
import { Logo } from "./brand";
import "./setup.css";

export const SETUP_VIEW = "setup";

type Defaults = { folder: string; installed: string | null; version: string };

export function Setup() {
  const [defaults, setDefaults] = useState<Defaults | null>(null);
  const [folder, setFolder] = useState("");
  const [startMenu, setStartMenu] = useState(true);
  const [desktop, setDesktop] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useLayoutEffect(() => {
    document.documentElement.classList.add("setup-view");
    return () => document.documentElement.classList.remove("setup-view");
  }, []);

  useEffect(() => {
    void rpc<Defaults>("setup_defaults").then((value) => {
      setDefaults(value);
      setFolder(value.folder);
    });
  }, []);

  const choose = async () => {
    const picked = await rpc<string | null>("setup_pick_folder", {
      start: folder,
    });
    if (picked) setFolder(picked);
  };

  const install = async () => {
    setBusy(true);
    setError(null);
    try {
      await rpc("setup_install", { folder, startMenu, desktop });
    } catch (failure) {
      setError(String(failure));
      setBusy(false);
    }
  };

  const target = /[\\/]lyssna[\\/]?$/i.test(folder.trim())
    ? folder.trim()
    : `${folder.trim().replace(/[\\/]+$/, "")}\\Lyssna`;

  return (
    <main className="setup">
      <header className="setup-bar" data-tauri-drag-region>
        <button
          type="button"
          className="setup-close"
          aria-label="Close"
          onClick={() => void getCurrentWindow().close()}
        >
          <X size={16} />
        </button>
      </header>
      <section className="setup-body">
        <div className="setup-mark" aria-hidden="true">
          <Logo size={56} />
        </div>
        <h1>Install Lyssna</h1>
        <p className="setup-lead">
          {defaults?.installed
            ? `Lyssna is already installed. Installing replaces it with version ${defaults.version}.`
            : `Version ${defaults?.version ?? ""}. Your settings and sign-ins carry over.`}
        </p>

        <label className="setup-label" htmlFor="setup-folder">
          Install folder
        </label>
        <div className="setup-folder">
          <input
            id="setup-folder"
            value={folder}
            spellCheck={false}
            onChange={(event) => setFolder(event.target.value)}
            disabled={busy}
          />
          <button
            type="button"
            className="setup-secondary"
            onClick={() => void choose()}
            disabled={busy}
          >
            <span>Browse</span>
          </button>
        </div>
        <p className="setup-hint">
          {target === folder.trim() ? "\u00a0" : `Lyssna goes in ${target}`}
        </p>

        <label className="setup-check">
          <input
            type="checkbox"
            checked={startMenu}
            onChange={(event) => setStartMenu(event.target.checked)}
            disabled={busy}
          />
          <span>Add Lyssna to the Start menu</span>
        </label>
        <label className="setup-check">
          <input
            type="checkbox"
            checked={desktop}
            onChange={(event) => setDesktop(event.target.checked)}
            disabled={busy}
          />
          <span>Add a desktop shortcut</span>
        </label>

        {error && (
          <p className="setup-error" role="alert">
            {error}
          </p>
        )}
      </section>
      <footer className="setup-actions">
        <button
          type="button"
          className="setup-link"
          onClick={() => void rpc("setup_skip")}
          disabled={busy}
        >
          <span>Run without installing</span>
        </button>
        <button
          type="button"
          className="setup-primary"
          onClick={() => void install()}
          disabled={busy || !folder.trim()}
        >
          <span>{busy ? "Installing…" : "Install"}</span>
        </button>
      </footer>
    </main>
  );
}
