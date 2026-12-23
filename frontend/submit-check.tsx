import { useEffect, useMemo, useRef, useState } from "react";
import { Send } from "lucide-react";
import { dismissOnBackdrop } from "./backdrop";
import {
  compareSyncs,
  sectionHeading,
  voiceOf,
  withoutOffset,
  wordGroups,
  type SyncDiff,
  type SyncRow,
} from "./sync-diff";
import { formatTime } from "./ttml-creator-model";
import type { Line, Lyrics } from "./types";
import "./submit-check.css";

export interface CreditEstimate {
  current: { share: number };
  estimated: { share: number };
  change: { share: number };
  basis: "served" | "apple_music" | "none";
  summary: Record<string, number>;
  breakdown?: {
    label: string;
    reason?: string;
    withheld: number;
    credited: number;
    full: number;
    verified: boolean;
  }[];
  verification: { status: string; no_match?: string[]; unverified?: string[] };
  notes?: string[];
}
export interface SubmitBaseline {
  kind: "Apple Music" | "community sync" | "previous submission";
  /** Missing when the sync is known to exist but didn't load. */
  lyrics?: Lyrics;
}

const ESTIMATE_LIMIT_MS = 15_000;
const COMPARE_LIMIT_MS = 8_000;
const within = <T,>(answer: Promise<T>, ms: number) =>
  new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("Too slow")), ms);
    answer.then(resolve, reject).finally(() => window.clearTimeout(timer));
  });
const number = (value: number) => Number(value.toFixed(2));
const plain = (names: string[]) =>
  names.map((name) => name.replace(/_/g, " ")).join(", ");
const readable = (value: CreditEstimate) =>
  !!value?.summary &&
  !!value.verification &&
  [value.current?.share, value.estimated?.share, value.change?.share].every(
    Number.isFinite,
  );

type Loaded<T> =
  | { state: "loading" }
  | { state: "failed"; why?: string }
  | {
      state: "ready";
      value: T;
    };

export function SubmitCheck({
  title,
  label,
  xml,
  baseline,
  parse,
  estimate,
  onCancel,
  onSubmit,
}: {
  title: string;
  label: string;
  xml: string;
  baseline: () => Promise<SubmitBaseline | undefined>;
  parse: (xml: string) => Promise<Lyrics>;
  estimate: () => Promise<CreditEstimate | null>;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const ask = useRef({ baseline, parse, estimate });
  const [credit, setCredit] = useState<Loaded<CreditEstimate | null>>({
    state: "loading",
  });
  const [diff, setDiff] = useState<
    Loaded<{ kind: SubmitBaseline["kind"]; diff: SyncDiff } | undefined>
  >({ state: "loading" });
  useEffect(() => {
    let live = true;
    const { baseline, parse, estimate } = ask.current;
    within(estimate(), ESTIMATE_LIMIT_MS).then(
      (value) =>
        live &&
        setCredit(
          value && !readable(value)
            ? { state: "failed" }
            : { state: "ready", value },
        ),
      (error) => {
        const why = String(error).replace(/^Error: /, "");
        if (live)
          setCredit({
            state: "failed",
            why: why.startsWith("Sign in") ? why : undefined,
          });
      },
    );
    within(
      (async () => {
        const base = await baseline();
        if (!base) return undefined;
        if (!base.lyrics) throw new Error("No baseline");
        const found = compareSyncs(
          withoutOffset(base.lyrics),
          await parse(xml),
          base.kind === "Apple Music",
        );
        return found && { kind: base.kind, diff: found };
      })(),
      COMPARE_LIMIT_MS,
    ).then(
      (value) => live && setDiff({ state: "ready", value }),
      () => live && setDiff({ state: "failed" }),
    );
    return () => {
      live = false;
    };
  }, [xml]);
  return (
    <div className="ttml-dialog-backdrop" {...dismissOnBackdrop(onCancel)}>
      <div
        className="ttml-dialog submit-check"
        role="dialog"
        aria-modal="true"
        aria-label="Review before submitting"
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          onCancel();
        }}
      >
        <h3>{title}</h3>
        <div className="submit-check-body">
          {diff.state === "loading" ? (
            <p className="submit-check-note" role="status">
              Comparing with the last version…
            </p>
          ) : diff.state === "failed" ? (
            <p className="submit-check-note" role="status">
              Couldn't load the last version to compare.
            </p>
          ) : (
            diff.value && <Changes {...diff.value} />
          )}
          {credit.state === "loading" ? (
            <p className="submit-check-note" role="status">
              Estimating your credit…
            </p>
          ) : credit.state === "failed" ? (
            <p className="submit-check-note" role="status">
              {credit.why ?? "Couldn't estimate your credit."}
            </p>
          ) : (
            credit.value && <Credit estimate={credit.value} />
          )}
        </div>
        <div className="ttml-dialog-row end">
          <button type="button" onClick={onCancel}>
            <span>Cancel</span>
          </button>
          <button
            type="button"
            className="primary"
            autoFocus
            onClick={onSubmit}
          >
            <Send size={15} />
            <span>{label}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

function Changes({
  kind,
  diff: { rows, counts, shift },
}: {
  kind: SubmitBaseline["kind"];
  diff: SyncDiff;
}) {
  const from = kind === "Apple Music" ? kind : `the ${kind}`;
  const theirs =
    kind === "Apple Music"
      ? "Apple"
      : kind === "community sync"
        ? "Lyssna"
        : "Previous";
  const runs = useMemo(() => {
    const out: (SyncRow | SyncRow[])[] = [];
    for (const row of rows) {
      const last = out[out.length - 1];
      if (row.changes.length) out.push(row);
      else if (Array.isArray(last)) last.push(row);
      else out.push([row]);
    }
    return out;
  }, [rows]);
  return (
    <section aria-label={`Changes from ${from}`}>
      <h4>Changes from {from}</h4>
      {shift !== 0 && (
        <p>
          Everything moved by {shift > 0 ? "+" : ""}
          {shift} ms.
        </p>
      )}
      {counts.size ? (
        <>
          <ul className="submit-check-counts">
            {[...counts].map(([change, count]) => (
              <li key={change}>
                <span>
                  {change} <b>{count}</b>
                </span>
              </li>
            ))}
          </ul>
          <details>
            <summary>Show each line</summary>
            {runs.map((run, at) =>
              Array.isArray(run) ? (
                <p className="submit-check-same" key={at}>
                  {run.length} unchanged {run.length === 1 ? "line" : "lines"}
                </p>
              ) : (
                <div className="submit-check-row" key={at}>
                  <small>
                    {formatTime((run.after ?? run.before)!.start_ms)}{" "}
                    {run.changes.join(", ")}
                  </small>
                  {run.before && (
                    <Side
                      line={run.before}
                      row={run}
                      label={run.after ? theirs : "Removed"}
                    />
                  )}
                  {run.after && (
                    <Side
                      line={run.after}
                      row={run}
                      label={run.before ? "Yours" : "Added"}
                    />
                  )}
                </div>
              ),
            )}
          </details>
        </>
      ) : (
        <p>{shift ? "Nothing else changed." : "Nothing changed."}</p>
      )}
    </section>
  );
}

function Side({
  line,
  row,
  label,
}: {
  line: Line;
  row: SyncRow;
  label: string;
}) {
  const groups = wordGroups(line);
  const changed = (change: SyncRow["changes"][number]) =>
    row.changes.includes(change);
  return (
    <div className="submit-check-side">
      <small>{label}</small>
      <div dir="auto">
        {changed("Sections") && (
          <strong>{sectionHeading(line) || "No section"}</strong>
        )}
        {groups.length
          ? groups.map((group, at) => {
              const split = row.splits.has(at);
              const text = group
                .map((part) => part.text.trim())
                .join(split ? "·" : "");
              return (
                <span key={at}>
                  {at > 0 && " "}
                  {split || row.times.has(at) ? (
                    <mark
                      title={group
                        .map(
                          (part) =>
                            `${part.text.trim()} ${formatTime(part.start_ms)} - ${formatTime(part.end_ms)}`,
                        )
                        .join("\n")}
                    >
                      {text}
                    </mark>
                  ) : (
                    text
                  )}
                </span>
              );
            })
          : line.text}
        {changed("Timing") && (
          <small>
            {formatTime(line.start_ms)} - {formatTime(line.end_ms)}
          </small>
        )}
        {changed("Singers") && (
          <small>
            {line.opposite ? "Right" : "Left"},{" "}
            {[...new Set(line.words.map((part) => voiceOf(line, part)))].join(
              ", ",
            )}
            {Object.entries(line.voice_colors ?? {}).map(([name, color]) => (
              <span key={name} style={{ color: String(color) }}>
                {" "}
                {name}
              </span>
            ))}
          </small>
        )}
        {changed("Background vocals") && (
          <small>{line.background ? "Background" : "Lead"}</small>
        )}
        {changed("Translations") && (
          <small>{line.translation || "No translation"}</small>
        )}
        {changed("Romanization") && (
          <small>{line.romanization || "No romanization"}</small>
        )}
      </div>
    </div>
  );
}

const BASIS = {
  served: "Compared with the approved lyrics.",
  apple_music: "Compared with Apple Music.",
  none: "First sync for this song.",
};

function Credit({ estimate }: { estimate: CreditEstimate }) {
  const { current, estimated, change, verification, summary, basis } = estimate;
  const approximate = ["unavailable", "nothing_to_compare"].includes(
    verification.status,
  );
  const reduced = (estimate.breakdown ?? []).filter((row) => row.withheld > 0);
  const others = Object.entries(summary).filter(
    ([key, count]) => count && !/^(sections|syllables)_/.test(key),
  );
  return (
    <section aria-label="Your estimated credit">
      <h4>Your estimated credit{approximate && " (approximate)"}</h4>
      <ul className="submit-check-counts">
        <li>
          <span>
            Now <b>{number(current.share)}%</b>
          </span>
        </li>
        <li>
          <span>
            Once approved <b>{number(estimated.share)}%</b>
          </span>
        </li>
        <li>
          <span>
            Change{" "}
            <b>
              {change.share > 0 && "+"}
              {number(change.share)}
            </b>
          </span>
        </li>
      </ul>
      <p>
        {BASIS[basis]}
        {approximate &&
          " Genius couldn't be checked, so your share may drop when you submit."}
      </p>
      <details>
        <summary>How this was worked out</summary>
        <p>
          Syllables: {summary.syllables_manual ?? 0} timed by hand,{" "}
          {summary.syllables_auto_timed ?? 0} automatic. Sections:{" "}
          {summary.sections_manual ?? 0} by hand,{" "}
          {summary.sections_imported ?? 0} imported.
        </p>
        {others.length > 0 && (
          <p>
            {others
              .map(([key, count]) => `${plain([key])} ${count}`)
              .join(", ")}
          </p>
        )}
        {!!verification.no_match?.length && (
          <p>
            Lyssna found no sign of these imports in the file:{" "}
            {plain(verification.no_match)}.
          </p>
        )}
        {!!verification.unverified?.length && (
          <p>Reported by the editor only: {plain(verification.unverified)}.</p>
        )}
        {reduced.map((row, at) => (
          <p key={at}>
            <strong>{row.label}</strong> {number(row.credited)} of{" "}
            {number(row.full)} counted.{" "}
            {row.verified ? "Checked by Lyssna." : "Reported by the editor."}{" "}
            {row.reason}
          </p>
        ))}
        {estimate.notes?.map((note, at) => (
          <p key={`note-${at}`}>{note}</p>
        ))}
        <p>Fixing imported words and retiming by ear count in full.</p>
      </details>
    </section>
  );
}
