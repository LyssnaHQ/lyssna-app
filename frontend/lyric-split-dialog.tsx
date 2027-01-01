import { useLayoutEffect, useRef, useState } from "react";
import { cutAt, suggestSplit } from "./ttml-syllables";
import { hasEntry, menuWord } from "./shared-dictionary";

import { SharedSplit, SplitPoints } from "./split-editor";
import { Info } from "lucide-react";
import "./ttml-creator.css";

export type SplitTarget = { word: string; canEdit?: boolean };
export function splitTarget(text?: string, canEdit?: boolean): SplitTarget | undefined {
  if (!text) return;
  const word = menuWord(text);
  if (word.length >= 2 && word.length <= 40 && /^[a-z]+(?:'[a-z]+)*$/.test(word))
    return { word, canEdit };
}

export function LyricSplitDialog({ target, copy, close }: {
  target: SplitTarget;
  copy(text: string): Promise<unknown>;
  close(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { word, canEdit } = target;
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return (
    <dialog ref={dialog} className="lyric-split-dialog" aria-label="Syllable split"
      onCancel={event => {
        event.preventDefault();
        if (!dialog.current?.querySelector(".ttml-dismiss:disabled")) close();
      }}
      onKeyDown={event => event.stopPropagation()}>
      <div className="ttml-creator">
        <div className="ttml-dialog ttml-word-split">
          {canEdit
            ? <SharedSplit word={word} initial={suggestSplit(word)} onBack={close} />
            : <SplitProposal word={word} copy={copy} close={close} />}
        </div>
      </div>
    </dialog>
  );
}

function SplitProposal({ word, copy, close }: {
  word: string;
  copy(text: string): Promise<unknown>;
  close(): void;
}) {
  const [cuts, setCuts] = useState(() => new Set(suggestSplit(word)));
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const preview = cutAt(word, [...cuts].sort((a, b) => a - b)).join("/");
  const current = hasEntry(word) ? cutAt(word, suggestSplit(word)).join("/") : "";
  async function submit() {
    setSaving(true);
    setError("");
    try {
      await copy("Suggested syllable split for " + word + " - " + preview);
      setDone(true);
    } catch {
      setError("Couldn't copy the suggestion. Please try again.");
    } finally {
      setSaving(false);
    }
  }
  return <>
    <h3>Suggest a split</h3>
    <p className="ttml-dialog-note"><Info size={16} />
      Click between letters to split the word. Copy your suggestion to share with a moderator.
    </p>
    <SplitPoints word={word} cuts={cuts} onChange={setCuts} disabled={saving || done} />
    {done ? <p role="status">Copied <strong>{preview}</strong>.</p> :
      <div className="ttml-dialog-row">
        <span>{current ? "Current split: " + current : "No shared entry"}</span>
        <button type="button" disabled={saving || !cuts.size} onClick={() => setCuts(new Set())}>Keep whole</button>
      </div>}
    {error && <p role="alert">{error}</p>}
    <div className="ttml-dialog-row end">
      <button type="button" className="ttml-dismiss" disabled={saving} onClick={close}>{done ? "Done" : "Cancel"}</button>
      {!done && <button type="button" className="primary" disabled={saving || preview === current} onClick={submit}>
        Copy {preview}
      </button>}
    </div>
  </>;
}
