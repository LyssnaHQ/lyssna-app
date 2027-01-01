import { useState } from "react";
import { actingAs } from "./acting-as";
import { rpc } from "./bridge";
import type { FormatIssue } from "./format-check";

const readRules = () => rpc<Rules>("lyssna_review", {
  method: "get",
  path: "/v1/format-check/rules",
});

function writeExceptions(exceptions: string[]) {
  if (actingAs()) throw new Error("Stop acting as another user before changing formatting.");
  return rpc<Rule>("lyssna_review", {
    method: "patch",
    path: "/v1/admin/format-check/rules/line_capital",
    body: { params: { exceptions } },
  });
}

type Rule = { id: string; setting: { params: { exceptions?: string[] } } };
type Rules = { rules: Rule[] };

// The API flags a single initial, but exceptions are case-sensitive word prefixes.
function exceptionWord(issue: FormatIssue, line?: string) {
  if (!line || issue.rule !== "line_capital" || !/^\p{Ll}$/u.test(issue.text) ||
      issue.suggestion !== issue.text.toUpperCase() ||
      line.slice(issue.start, issue.end) !== issue.text ||
      /[\p{L}\p{M}\p{N}']$/u.test(line.slice(0, issue.start))) return;
  const word = line.slice(issue.start).match(/^[\p{L}\p{M}\p{N}]+(?:[.'_-][\p{L}\p{M}\p{N}]+)*/u)?.[0];
  if (word && Array.from(word).length > 1 && new TextEncoder().encode(word).length <= 64)
    return word;
}

// The rules API replaces the list. Serialize edits from this window and
// read the latest list before each write, including the built-in entries.
let writing = false;
async function addException(word: string) {
  if (writing) throw new Error("Another exception is being saved. Try again.");
  writing = true;
  try {
    const { rules } = await readRules();
    const existing = rules.find(rule => rule.id === "line_capital")?.setting.params.exceptions;
    if (!Array.isArray(existing) || !existing.every(entry => typeof entry === "string"))
      throw new Error("Could not read the current exceptions.");
    if (existing.some(prefix => word.startsWith(prefix))) return;
    if (existing.length >= 500) throw new Error("The exception list is full.");
    const saved = await writeExceptions([...existing, word]);
    if (!saved.setting.params.exceptions?.includes(word))
      throw new Error("The API did not confirm this exception.");
  } finally {
    writing = false;
  }
}

export function CapitalizationException({ issue, line, onSaved }: {
  issue: FormatIssue;
  line?: string;
  onSaved(): void;
}) {
  const [confirm, setConfirm] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const word = exceptionWord(issue, line);
  if (!word) return null;
  const save = async () => {
    setSaving(true);
    setError("");
    try {
      await addException(word);
      setConfirm(undefined);
      onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  };
  if (confirm !== word) return (
    <button type="button" className="format-link" onClick={() => setConfirm(word)}>
      Add capitalization exception
    </button>
  );
  return (
    <div className="format-dispute">
      <p>Allow words starting with <q>{word}</q> to stay lowercase in all songs?</p>
      {error && <p role="alert">{error}</p>}
      <span>
        <button type="button" disabled={saving} onClick={() => { setConfirm(undefined); setError(""); }}>Cancel</button>
        <button type="button" className="primary" disabled={saving} onClick={save}>
          {saving ? "Saving..." : "Add exception"}
        </button>
      </span>
    </div>
  );
}
