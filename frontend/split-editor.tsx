import { useState } from "react";
import { Info } from "lucide-react";
import { hasEntry, saveSplit } from "./shared-dictionary";
import { syllableGuide } from "./syllable-guide";
import { cutAt, suggestSplit } from "./ttml-syllables";

export function SplitPoints({
  word,
  cuts,
  onChange,
  disabled,
}: {
  word: string;
  cuts: Set<number>;
  onChange: (cuts: Set<number>) => void;
  disabled?: boolean;
}) {
  return (
    <div className="ttml-splitter" aria-label="Split points">
      {Array.from(word, (char, index) => (
        <span key={index} className="ttml-split-char">
          {index > 0 && (
            <button
              className={`ttml-split-gap${cuts.has(index) ? " on" : ""}`}
              disabled={disabled}
              aria-label={`Split before letter ${index + 1}`}
              aria-pressed={cuts.has(index)}
              onClick={() => {
                const next = new Set(cuts);
                if (!next.delete(index)) next.add(index);
                onChange(next);
              }}
            />
          )}
          {char}
        </span>
      ))}
    </div>
  );
}

export function SharedSplit({
  word,
  initial,
  onBack,
  onSaved,
}: {
  word: string;
  initial: number[];
  onBack: () => void;
  onSaved?: () => void;
}) {
  const [cuts, setCuts] = useState(() => new Set(initial));
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const parts = cutAt(
    word,
    [...cuts].sort((a, b) => a - b),
  );
  const readEntry = () => hasEntry(word) ? cutAt(word, suggestSplit(word)) : undefined;
  const [current] = useState(readEntry);
  const save = async () => {
    if (saving || saved) return;
    setSaving(true);
    setError("");
    try {
      if (readEntry()?.join("/") !== current?.join("/"))
        throw new Error("The entry changed. Reopen this word to review it.");
      await saveSplit(word, parts, note);
      setSaved(true);
      onSaved?.();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : typeof reason === "string"
            ? reason
            : "Couldn't save the shared split.",
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <h3>Shared syllable dictionary</h3>
      <p className="ttml-dialog-note">
        <Info size={16} />
        Changes apply to everyone using Lyssna.{onSaved && " Your draft stays unchanged."}
      </p>
      <SplitPoints
        word={word}
        cuts={cuts}
        onChange={setCuts}
        disabled={saving || saved}
      />
      {saved ? (
        <p role="status">
          Saved <strong>{parts.join("/")}</strong> for everyone.
        </p>
      ) : (
        <>
          <div className="ttml-dialog-row ttml-shared-current">
            <span>
              {current
                ? `Current split: ${current.join("/")}`
                : syllableGuide().version
                  ? "No shared entry"
                  : "Couldn't load the shared dictionary"}
            </span>
            <button
              type="button"
              disabled={saving || !cuts.size}
              onClick={() => setCuts(new Set())}
            >
              Keep whole
            </button>
          </div>
          <label className="ttml-field">
            Reason (optional)
            <input
              value={note}
              maxLength={300}
              disabled={saving}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
          {error && <p role="alert">{error}</p>}
        </>
      )}
      <div className="ttml-dialog-row end">
        <button type="button" disabled={saving} className="ttml-dismiss" onClick={onBack}>
          {onSaved ? "Back to split" : saved ? "Done" : "Cancel"}
        </button>
        {!saved && (
          <button
            className="primary"
            type="button"
            disabled={saving || current?.join("/") === parts.join("/")}
            onClick={save}
          >
            {saving
              ? "Saving..."
              : `${current ? "Update" : "Add"} ${parts.join("/")} for everyone`}
          </button>
        )}
      </div>
    </>
  );
}
