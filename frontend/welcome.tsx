import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Mic2, Settings, Users } from "lucide-react";
import { rpc } from "./bridge";
import "./welcome.css";

const KEY = "lyssna.welcomed";

const seen = () => {
  try {
    return localStorage.getItem(KEY) !== null;
  } catch {
    return true;
  }
};

const TIPS = [
  [Mic2, "Lyrics", "Press the microphone in the player bar."],
  [Settings, "Settings", "Open the menu under your profile picture."],
  [
    Users,
    "A Lyssna account",
    "Sign in from Settings to add lyrics and hear back about them.",
  ],
] as const;

/** Greets someone once, after they first sign in from the sign-in screen. */
export function Welcome({ screen }: { screen: string }) {
  const [open, setOpen] = useState(false);
  const signingIn = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (screen === "setup") signingIn.current = true;
    if (screen !== "client" || seen()) return;
    // Someone already signed in when Lyssna opens knows it.
    setOpen(signingIn.current);
    try {
      localStorage.setItem(KEY, "1");
    } catch {
      /* It only shows again next time. */
    }
  }, [screen]);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!open || !element || element.open) return;
    element.showModal();
    element.querySelector<HTMLElement>(".pill.primary")?.focus();
  }, [open]);
  if (!open) return null;
  const close = () => setOpen(false);
  return (
    <dialog
      ref={dialog}
      className="dialog update-dialog welcome"
      aria-labelledby="welcome-title"
      onClose={close}
    >
      <h2 id="welcome-title">Welcome to Lyssna</h2>
      <ul>
        {TIPS.map(([Icon, title, text]) => (
          <li key={title}>
            <Icon size={20} aria-hidden="true" />
            <div>
              <strong>{title}</strong>
              <p>{text}</p>
            </div>
          </li>
        ))}
      </ul>
      <div className="inline-actions">
        <button
          className="pill outline"
          onClick={() =>
            void rpc("open_link", { url: "https://lyssna.org/guides" }).catch(
              () => {},
            )
          }
        >
          Read the guides
        </button>
        <button className="pill primary" autoFocus onClick={close}>
          Get started
        </button>
      </div>
    </dialog>
  );
}
