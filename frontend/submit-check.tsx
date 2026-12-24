import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ExternalLink, Send, X } from "lucide-react";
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
import {
  capital,
  plain,
  reducedGroups,
  summaryParts,
  type CreditRow,
} from "./credit-breakdown";
import { isFirstUpload, openUploadTerms, UPLOAD_NOTICE } from "./first-upload";
import { formatTime } from "./ttml-creator-model";
import type { Line, Lyrics } from "./types";
import "./submit-check.css";

export interface CreditEstimate {
  current: { share: number };
  estimated: { share: number };
  change: { share: number };
  basis: "served" | "apple_music" | "none";
  summary: Record<string, number>;
  breakdown?: CreditRow[];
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
  artist,
  label,
  publishes,
  xml,
  baseline,
  parse,
  estimate,
  onCancel,
  onSubmit,
}: {
  title: string;
  artist: string;
  label: string;
  /** Goes live as soon as it is sent, without a reviewer. */
  publishes: boolean;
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
  const [first, setFirst] = useState<boolean>();
  const asked = useRef<Promise<boolean>>(undefined);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    asked.current = isFirstUpload();
    void asked.current.then((value) => live.current && setFirst(value));
    return () => {
      live.current = false;
    };
  }, []);
  const submit = async () => {
    // Pressed before the answer: a first upload shows the notice instead.
    if (first === undefined && (await asked.current)) return;
    if (!live.current) return;
    live.current = false;
    onSubmit();
  };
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
        <header>
          <span className="ttml-meta-icon">
            <Send size={18} />
          </span>
          <div className="submit-check-title">
            <h3 title={title}>{title}</h3>
            {artist && <p title={artist}>{artist}</p>}
          </div>
          <button
            type="button"
            className="ttml-meta-close"
            aria-label="Close"
            onClick={onCancel}
          >
            <X size={16} />
          </button>
        </header>
        <div className="submit-check-body">
          {first && (
            <section aria-label="Before your first upload">
              <div className="submit-check-card submit-check-first">
                <h5>Before your first upload</h5>
                <p>{UPLOAD_NOTICE}</p>
                <button type="button" onClick={openUploadTerms}>
                  <ExternalLink size={14} />
                  <span>Read the Lyssna terms</span>
                </button>
              </div>
            </section>
          )}
          {diff.state === "loading" ? (
            <p className="submit-check-note loading" role="status">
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
            <section>
              <h4>Your estimated credit</h4>
              <div className="submit-check-card submit-check-credit loading">
                <div className="submit-check-share">
                  <b aria-hidden="true">–%</b>
                  <span role="status">Estimating your credit…</span>
                </div>
                <div className="submit-check-bar" />
                <p>This only takes a moment.</p>
              </div>
            </section>
          ) : credit.state === "failed" ? (
            <p className="submit-check-note" role="status">
              {credit.why ?? "Couldn't estimate your credit."}
            </p>
          ) : (
            credit.value && (
              <Credit estimate={credit.value} publishes={publishes} />
            )
          )}
        </div>
        <footer className="ttml-dialog-row end">
          <button type="button" onClick={onCancel}>
            <span>Cancel</span>
          </button>
          <button
            type="button"
            className="primary"
            autoFocus
            onClick={() => void submit()}
          >
            <Send size={15} />
            <span>{first ? "Agree and submit" : label}</span>
          </button>
        </footer>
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
              <li key={change} title={change}>
                <span>
                  {change === "Background vocals" ? "Background" : change}
                </span>{" "}
                <b>{count}</b>
              </li>
            ))}
          </ul>
          <details>
            <Summary>Show each line</Summary>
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

function Summary({ children }: { children: string }) {
  return (
    <summary>
      <span>{children}</span>
      <ChevronDown size={15} />
    </summary>
  );
}

const BASIS = {
  served: "Compared with the lyrics Lyssna shows now.",
  apple_music: "Compared with the Apple Music lyrics.",
  none: "This is the first sync for this song.",
};

function Item({ title, children }: { title: string; children: ReactNode }) {
  return (
    <li>
      <strong>{title}</strong>
      <small>{children}</small>
    </li>
  );
}

function Credit({
  estimate,
  publishes,
}: {
  estimate: CreditEstimate;
  publishes: boolean;
}) {
  const { current, estimated, change, verification, summary, basis } = estimate;
  const approximate = ["unavailable", "nothing_to_compare"].includes(
    verification.status,
  );
  const parts = summaryParts(summary);
  const reduced = reducedGroups(estimate.breakdown ?? []);
  const kept = Math.min(current.share, estimated.share);
  return (
    <section aria-label="Your estimated credit">
      <h4>Your estimated credit{approximate && " (approximate)"}</h4>
      <div className="submit-check-card submit-check-credit">
        <div className="submit-check-share">
          <b>{number(estimated.share)}%</b>{" "}
          <span>
            of this song's credit once{" "}
            {publishes ? "you submit" : "it's approved"}
          </span>
        </div>
        <div className="submit-check-bar" aria-hidden="true">
          <i style={{ width: `${kept}%` }} />
          <i
            className={change.share < 0 ? "down" : "up"}
            style={{ width: `${Math.abs(estimated.share - current.share)}%` }}
          />
        </div>
        {current.share > 0 && change.share !== 0 && (
          <ul className="submit-check-key">
            <li>
              <i />
              <span>
                You have now <b>{number(current.share)}%</b>
              </span>
            </li>
            <li>
              <i className={change.share < 0 ? "down" : "up"} />
              <span>
                This upload {change.share < 0 ? "takes away" : "adds"}{" "}
                <b>{number(Math.abs(change.share))}%</b>
              </span>
            </li>
          </ul>
        )}
        {approximate && (
          <p>
            Genius couldn't be checked, so your share may drop when you submit.
          </p>
        )}
      </div>
      <details>
        <Summary>How this was worked out</Summary>
        <div className="submit-check-why">
          {parts.length > 0 && (
            <div className="submit-check-card">
              <h5>What you're adding</h5>
              <ul className="submit-check-items">
                {parts.map(([title, detail]) => (
                  <Item key={title} title={title}>
                    {detail}
                  </Item>
                ))}
              </ul>
            </div>
          )}
          {reduced.map((group, at) => (
            <div className="submit-check-card" key={at}>
              <h5>{group.title}</h5>
              <p>
                {group.reason && `${group.reason} `}
                {group.verified
                  ? "Checked by Lyssna."
                  : "Reported by the editor."}
              </p>
              <ul className="submit-check-items">
                {group.rows.map((row) => (
                  <Item key={row.title} title={row.title}>
                    {number(row.credited)} of {number(row.full)} counted
                  </Item>
                ))}
              </ul>
            </div>
          ))}
          {!!verification.no_match?.length && (
            <div className="submit-check-card">
              <h5>Imports not found in the file</h5>
              <p>{capital(plain(verification.no_match))}</p>
            </div>
          )}
          {!!verification.unverified?.length && (
            <div className="submit-check-card">
              <h5>Reported by the editor only</h5>
              <p>{capital(plain(verification.unverified))}</p>
            </div>
          )}
          <div className="submit-check-card">
            <h5>Good to know</h5>
            <ul className="submit-check-notes">
              <li>{BASIS[basis]}</li>
              {estimate.notes?.map((note, at) => (
                <li key={at}>{note}</li>
              ))}
              <li>Fixing imported words and retiming by ear count in full.</li>
            </ul>
          </div>
        </div>
      </details>
    </section>
  );
}
