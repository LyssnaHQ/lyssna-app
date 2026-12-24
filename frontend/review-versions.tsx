import { useEffect, useMemo, useState } from "react";
import { RotateCcw } from "lucide-react";
import {
  revisionTtml,
  type RestoreLine,
  type ReviewVersion,
} from "./review-api";
import { SidebarMenu } from "./sidebar-menu";
import {
  versionChanges,
  versionLines,
  type VersionChange,
} from "./version-changes";

const savedAt = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
/** 1:04 from any clock time a TTML file may use. */
const clock = (time: string) => {
  const seconds = Math.floor(
    time.split(":").reduce((sum, part) => sum * 60 + parseFloat(part), 0),
  );
  return Number.isFinite(seconds)
    ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
    : time;
};
const ACTIONS: Record<VersionChange["kind"], string> = {
  changed: "Bring this line back",
  retimed: "Bring this line's timing back",
  missing: "Put this line back",
  added: "Take this line out",
};
const NOTES: Record<VersionChange["kind"], string> = {
  changed: "Now",
  retimed: "Timing changed",
  missing: "Not in the current version",
  added: "Added since",
};

/** Picks the version the submission is compared with. */
export function VersionMenu({
  versions,
  head,
  original,
  chosen,
  onChoose,
}: {
  versions: ReviewVersion[];
  /** The revision under review. */
  head?: string;
  /** The published lyrics an edit started from. */
  original?: string;
  chosen?: string;
  onChoose: (revision: string) => void;
}) {
  return (
    <SidebarMenu
      label="Compare with"
      value={chosen ?? ""}
      options={[
        ...versions.map((version) => ({
          value: version.revision_id,
          name: `v${version.version}${version.revision_id === head ? " (current)" : ""}`,
          about: [
            version.actor_name ? `@${version.actor_name}` : "Deleted user",
            savedAt.format(Date.parse(version.at)),
          ].join(" · "),
        })),
        ...(original
          ? [
              {
                value: original,
                name: "Original lyrics",
                about: "What was live before this edit",
              },
            ]
          : []),
      ]}
      onChange={onChoose}
    />
  );
}

/** What changed since the chosen version of a submission, line by line. */
export function ReviewVersions({
  chosen,
  name,
  ttml,
  loading,
  blocked,
  onRestore,
}: {
  chosen: string;
  name: string;
  ttml: string;
  /** The lyrics shown are older than head, so their line numbers may be off. */
  loading: boolean;
  /** Why lines can't be restored right now. */
  blocked?: string;
  onRestore: (from: string, line: RestoreLine) => Promise<void>;
}) {
  const [earlier, setEarlier] = useState<{ id: string; ttml: string }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setError("");
    let live = true;
    revisionTtml(chosen).then(
      (text) => live && setEarlier({ id: chosen, ttml: text }),
      (why) => live && setError(String(why)),
    );
    return () => {
      live = false;
    };
  }, [chosen]);
  const changes = useMemo(() => {
    if (earlier?.id !== chosen) return;
    const before = versionLines(earlier.ttml);
    return before.length
      ? versionChanges(before, versionLines(ttml))
      : undefined;
  }, [chosen, earlier, ttml]);
  const restore = async (line: RestoreLine) => {
    if (busy || loading) return;
    setBusy(true);
    setError("");
    try {
      await onRestore(chosen, line);
    } catch (why) {
      setError(why instanceof Error ? why.message : String(why));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="review-section review-versions">
      <h4>Changes since {name}</h4>
      {error && (
        <p className="review-empty wanted-error" role="alert">
          {error}
        </p>
      )}
      {!error && earlier?.id !== chosen && (
        <p className="review-empty" role="status">
          Comparing…
        </p>
      )}
      {earlier?.id === chosen && !changes && (
        <p className="review-empty">Couldn&rsquo;t read this version.</p>
      )}
      {changes && (
        <p className="review-empty">
          {!changes.length
            ? "Every line is the same as now."
            : (blocked ??
              "Restoring a line saves a new version for this review.")}
        </p>
      )}
      {!!changes?.length && (
        <ol className="version-changes">
          {changes.map((change, index) => (
            <li key={index} data-kind={change.kind}>
              <span>
                <strong>{change.text || "(empty line)"}</strong>
                <small>
                  {change.begin && `${clock(change.begin)} · `}
                  {change.kind === "changed"
                    ? `${NOTES.changed}: ${change.now || "(empty line)"}`
                    : NOTES[change.kind]}
                </small>
              </span>
              <button
                type="button"
                className="review-icon"
                disabled={busy || loading || !!blocked}
                title={blocked ?? ACTIONS[change.kind]}
                aria-label={`${ACTIONS[change.kind]}: ${change.text}`}
                onClick={() => void restore(change.restore)}
              >
                <RotateCcw size={15} />
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
