import { useLayoutEffect, useRef, useState } from "react";
import { rpc } from "./bridge";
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

export function LyricSplitDialog({ target, songId, close }: {
  target: SplitTarget;
  songId?: string;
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
            : <SplitProposal word={word} songId={songId} close={close} />}
        </div>
      </div>
    </dialog>
  );
}

function SplitProposal({ word, songId, close }: {
  word: string;
  songId?: string;
  close(): void;
}) {
  const [cuts, setCuts] = useState(() => new Set(suggestSplit(word)));
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const parts = cutAt(word, [...cuts].sort((a, b) => a - b));
  const preview = parts.join("/");
  const current = hasEntry(word) ? cutAt(word, suggestSplit(word)).join("/") : "";
  async function submit() {
    if (saving || done || preview === current) return;
    setSaving(true);
    setError("");
    try {
      const body = { word, parts, ...(songId ? { song_id: songId } : {}) };
      await rpc("lyssna_review", { method: "post", path: "/v1/syllables/en/suggestions", body });
      setDone(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  }
  return <>
    <h3>Suggest a split</h3>
    <p className="ttml-dialog-note"><Info size={16} />
      Click between letters to split the word. Approved splits arrive with the shared dictionary.
    </p>
    <SplitPoints word={word} cuts={cuts} onChange={setCuts} disabled={saving || done} />
    {done ? <p role="status">Sent. A moderator will look at it.</p> :
      <div className="ttml-dialog-row">
        <span>{current ? "Current split: " + current : "No shared entry"}</span>
        <button type="button" disabled={saving || !cuts.size} onClick={() => setCuts(new Set())}>Keep whole</button>
      </div>}
    {error && <p role="alert">{error}</p>}
    <div className="ttml-dialog-row end">
      <button type="button" className="ttml-dismiss" disabled={saving} onClick={close}>{done ? "Done" : "Cancel"}</button>
      {!done && <button type="button" className="primary" disabled={saving || preview === current} onClick={submit}>
        {saving ? "Sending..." : "Send " + preview}
      </button>}
    </div>
  </>;
}
