import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AudioLines,
  Scissors,
  UsersRound,
  WandSparkles,
  X,
} from "lucide-react";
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
  splits,
  tempo,
  sections,
  singers,
  signedOut,
  onChoose,
}: {
  splits: boolean;
  tempo: boolean;
  sections: boolean;
  singers: boolean;
  signedOut?: boolean;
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
  const tasks = [
    splits && {
      icon: Scissors,
      title: "Split syllables",
      detail: "Breaks longer words up, ready for timing",
    },
    tempo && {
      icon: AudioLines,
      title: "Detect tempo",
      detail: "Finds the BPM from the song's audio",
    },
    (sections || singers) && {
      icon: UsersRound,
      title:
        sections && singers
          ? "Add sections and singers"
          : sections
            ? "Add sections"
            : "Add singers",
      detail: signedOut
        ? "Needs you to sign in to Lyssna first"
        : sections && singers
          ? "Looks up verses, choruses and who sings them on Genius"
          : sections
            ? "Looks up verses and choruses on Genius"
            : "Looks up who sings each section on Genius",
    },
  ].filter((task) => !!task);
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
      <header>
        <span className="auto-fetch-mark" aria-hidden="true">
          <WandSparkles size={20} />
        </span>
        <div>
          <h2 id="auto-fetch-title">Run Auto fetch?</h2>
          <p id="auto-fetch-copy">Recommended for new drafts</p>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Close and skip this time"
          onClick={() => onChoose(false, false)}
        >
          <X size={18} />
        </button>
      </header>
      <ul>
        {tasks.map(({ icon: Icon, title, detail }) => (
          <li key={title}>
            <Icon size={18} aria-hidden="true" />
            <div>
              <strong>{title}</strong>
              <small>{detail}</small>
            </div>
          </li>
        ))}
      </ul>
      <p className="auto-fetch-note">
        Lyrics load either way. Choose tasks in Creator settings.
      </p>
      <footer>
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
        </button>
      </footer>
    </dialog>,
    document.querySelector(".application") ?? document.body,
  );
}
