import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { WandSparkles, X } from "lucide-react";
import { Toggle } from "./setting-row";

export type AutomationStart = "ask" | "always" | "off";

// "0" and absent are what the earlier on/off switch stored.
const START_KEY = "lyssna.ttml-automate-new-drafts";
const STORED = { ask: null, always: "1", off: "0" } as const;

export function readAutomationStart(): AutomationStart {
  try {
    const stored = localStorage.getItem(START_KEY);
    return stored === "0" ? "off" : stored === "1" ? "always" : "ask";
  } catch {
    return "ask";
  }
}

export function saveAutomationStart(start: AutomationStart) {
  try {
    const stored = STORED[start];
    if (stored === null) localStorage.removeItem(START_KEY);
    else localStorage.setItem(START_KEY, stored);
  } catch {
    // The choice still applies until Lyssna closes.
  }
}

// The creator unmounts whenever the Lyrics page shows, so an answer has to
// outlive it: running lasts until Lyssna closes, skipping covers one song.
let runThisSession = false;
let skippedSong: string | undefined;

/** Whether tasks may run, or undefined when the user should be asked. */
export function automationAllowed(uri?: string): boolean | undefined {
  const start = readAutomationStart();
  if (start !== "ask") return start === "always";
  if (runThisSession) return true;
  return uri && uri === skippedSong ? false : undefined;
}

export function rememberAutomation(run: boolean, uri?: string) {
  runThisSession = run;
  skippedSong = run ? undefined : uri;
}

export function AutoFetchPrompt({
  onChoose,
}: {
  onChoose: (run: boolean, remember: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const run = useRef<HTMLButtonElement>(null);
  const [remember, setRemember] = useState(false);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    run.current?.focus();
    return () => element.close();
  }, []);
  return createPortal(
    <dialog
      ref={dialog}
      className="dialog load-ttml auto-fetch-prompt"
      aria-labelledby="auto-fetch-title"
      aria-describedby="auto-fetch-copy"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        onChoose(false, false);
      }}
    >
      <header className="load-ttml-head">
        <WandSparkles size={19} aria-hidden="true" />
        <h2 id="auto-fetch-title">Run Auto fetch?</h2>
        <button
          type="button"
          className="icon-button"
          aria-label="Close and skip this time"
          onClick={() => onChoose(false, false)}
        >
          <X size={19} />
        </button>
      </header>
      <div className="load-ttml-body">
        <p id="auto-fetch-copy">
          <strong>We recommend running Auto fetch.</strong> It can split
          syllables, detect tempo and look up sections and singers on Genius.
        </p>
        <p>
          Choose tasks in <strong>Creator settings &gt; Automation</strong>.
          Lyrics still load if you skip.
        </p>
        <footer className="load-ttml-actions">
          <label>
            <Toggle
              label="Remember my choice"
              checked={remember}
              onChange={setRemember}
            />
            <span>Remember my choice</span>
          </label>
          <button type="button" onClick={() => onChoose(false, remember)}>
            <span>{remember ? "Always skip" : "Skip this time"}</span>
          </button>
          <button
            ref={run}
            type="button"
            className="auto-fetch-run"
            onClick={() => onChoose(true, remember)}
          >
            <span>{remember ? "Always run" : "Run this session"}</span>
            <small>Recommended</small>
          </button>
        </footer>
      </div>
    </dialog>,
    document.querySelector(".application") ?? document.body,
  );
}
