import { clippedTitle } from "./clipped-title";
import { dismissOnBackdrop } from "./backdrop";
import { useEffect, useMemo, useRef, useState } from "react";
import { BulkTtml, type BulkFile, type BulkLyric } from "./bulk-ttml";
import {
  isFirstUpload,
  openUploadTerms,
  UPLOAD_NOTICE,
} from "./first-upload";
import type { Track } from "./types";
import { RecordingMatch, useLocalIsrc } from "./recording-match";
import {
  BookOpen,
  Files,
  ChevronLeft,
  Database,
  Download,
  Music2,
  Play,
  RotateCcw,
  Search,
  Send,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { ReviewerMode } from "./ttml-reviewer";

export type LoadMode = "persistent" | "temporary" | "session";

export interface SavedLyrics {
  key: string;
  uri: string;
  name: string;
  artists: string;
  kind: string;
  saved_at: number;
  image?: string;
}

const TITLES = {
  load: "Load TTML",
  database: "TTML Database",
  bulk: "Bulk Load",
  notice: "Before your first upload",
} as const;

const MODES: { mode: LoadMode; title: string; detail: string }[] = [
  {
    mode: "persistent",
    title: "Persistent Load",
    detail: "Saved on this computer, survives restarts",
  },
  {
    mode: "temporary",
    title: "Temporary Load",
    detail: "Applied only to the current song until lyrics reload",
  },
  {
    mode: "session",
    title: "Session Load",
    detail: "Used for this song until Lyssna restarts",
  },
];

/**
 * Spicy Lyrics' "Load TTML" window (iPixelGalaxy/spicy-lyrics,
 * UploadTTMLModal and LyricsManager, AGPL-3.0), reimplemented: three ways to
 * load a lyric file, a reset back to provider lyrics, and the saved files.
 */
export function LoadTtml({
  song,
  onLoad,
  onReset,
  onGuide,
  listSaved,
  deleteSaved,
  onPlay,
  onDownload,
  onClose,
  onBulk,
  searchSongs,
  attachSong,
  onSubmit,
  submitBlocked: accountBlocked,
  localTrack,
  initialView = "load",
  reviewer,
  onReviewer,
}: {
  reviewer: ReviewerMode;
  onReviewer: (mode: ReviewerMode) => void;
  onSubmit: (file: File) => Promise<void>;
  /** Why "Submit to Lyssna" is greyed out, or null when it can be used. */
  submitBlocked: string | null;
  /** The playing song, when it is a file of the listener's own. */
  localTrack?: Track;
  onBulk: (files: BulkFile[]) => Promise<BulkLyric[]>;
  searchSongs: (query: string) => Promise<Track[]>;
  attachSong: (file: BulkFile, song: Track) => Promise<void>;
  initialView?: "load" | "database";
  song: string;
  onLoad: (file: File, mode: LoadMode) => Promise<void>;
  onReset: () => void;
  onGuide: () => void;
  listSaved: () => Promise<SavedLyrics[]>;
  deleteSaved: (key: string) => Promise<void>;
  onPlay: (uri: string) => void;
  onDownload: (item: SavedLyrics) => void;
  onClose: () => void;
}) {
  const [localIsrc, setLocalIsrc] = useLocalIsrc(localTrack);
  const submitBlocked =
    accountBlocked ??
    (localTrack && !localIsrc
      ? "Match this local file to its recording first"
      : null);
  const [view, setView] = useState<keyof typeof TITLES>(initialView);
  const [firstFile, setFirstFile] = useState<File>();
  const [bulkFiles, setBulkFiles] = useState<BulkFile[]>([]);
  const [bulkResults, setBulkResults] = useState<BulkLyric[] | null>(null);
  const many = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [reviewerInfo, setReviewerInfo] = useState(false);
  const [saved, setSaved] = useState<SavedLyrics[] | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [filter, setFilter] = useState("");
  const shown = useMemo(() => {
    const words = filter.trim().toLocaleLowerCase();
    return (saved ?? []).filter(
      (item) =>
        !words ||
        `${item.name} ${item.artists}`.toLocaleLowerCase().includes(words),
    );
  }, [saved, filter]);
  const input = useRef<HTMLInputElement>(null);
  const submitInput = useRef<HTMLInputElement>(null);
  const pending = useRef<LoadMode>("persistent");
  useEffect(() => {
    if (view !== "database") return;
    let live = true;
    setUnread(null);
    void listSaved().then(
      (items) => live && setSaved(items ?? []),
      (why) => live && setUnread(String(why)),
    );
    return () => {
      live = false;
    };
  }, [view, listSaved, attempt]);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const send = async (file: File, agreed = false) => {
    setBusy(true);
    try {
      const first = !agreed && (await isFirstUpload());
      if (!live.current) return;
      if (first) {
        setFirstFile(file);
        setView("notice");
      } else await onSubmit(file);
    } finally {
      setBusy(false);
    }
  };
  const pick = (mode: LoadMode) => {
    if (busy) return;
    pending.current = mode;
    if (input.current) {
      input.current.value = "";
      input.current.click();
    }
  };
  return (
    <div className="modal-backdrop load-ttml-backdrop" {...dismissOnBackdrop(onClose)}>
      <section
        className="dialog load-ttml"
        role="dialog"
        aria-modal="true"
        aria-label={TITLES[view]}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="load-ttml-head">
          <h2>{TITLES[view]}</h2>
          <button className="icon-button" aria-label="Close" onClick={onClose}>
            <X size={20} />
          </button>
        </header>
        {view === "notice" ? (
          <div className="load-ttml-body load-ttml-notice">
            <p>{UPLOAD_NOTICE}</p>
            <div className="load-ttml-actions">
              <button onClick={openUploadTerms}>
                <BookOpen size={14} />
                <span>Read the Lyssna terms</span>
              </button>
              <button disabled={busy} onClick={() => setView("load")}>
                <span>Cancel</span>
              </button>
              <button
                disabled={busy || !firstFile}
                onClick={() => firstFile && void send(firstFile, true)}
              >
                <Send size={14} />
                <span>Agree and upload</span>
              </button>
            </div>
          </div>
        ) : view === "load" ? (
          <div className="load-ttml-body">
            <div className="load-ttml-row">
              <p>For: {song}</p>
              <div className="load-ttml-actions">
                <button onClick={onGuide} disabled={busy}>
                  <BookOpen size={14} />
                  Guide
                </button>
                <button onClick={onReset} disabled={busy}>
                  <RotateCcw size={14} />
                  Reset TTML
                </button>
                <button
                  title="Load many lyric files at once, each saved for its own song"
                  onClick={() => {
                    if (busy || !many.current) return;
                    many.current.value = "";
                    many.current.click();
                  }}
                  disabled={busy}
                >
                  <Files size={14} />
                  Bulk Load
                </button>
                <button onClick={() => setView("database")} disabled={busy}>
                  <Database size={14} />
                  TTML Database
                </button>
              </div>
            </div>
            {localTrack && (
              <RecordingMatch
                key={localTrack.uri}
                track={localTrack}
                isrc={localIsrc}
                onMatch={setLocalIsrc}
              />
            )}
            <input
              ref={input}
              type="file"
              accept=".ttml,.xml,.lrc"
              hidden
              aria-label="Lyric file"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                setBusy(true);
                void onLoad(file, pending.current).finally(() =>
                  setBusy(false),
                );
              }}
            />
            <div className="load-ttml-modes">
              {MODES.map(({ mode, title, detail }) => (
                <button
                  key={mode}
                  className="load-ttml-mode"
                  onClick={() => pick(mode)}
                  disabled={busy}
                >
                  <span className="load-ttml-icon">
                    <Upload size={15} />
                  </span>
                  <span>
                    <strong>{title}</strong>
                    <small>{detail}</small>
                  </span>
                </button>
              ))}
              <button
                className="load-ttml-mode load-ttml-submit"
                title={submitBlocked ?? undefined}
                onClick={() => {
                  if (busy || submitBlocked || !submitInput.current) return;
                  submitInput.current.value = "";
                  submitInput.current.click();
                }}
                disabled={busy || !!submitBlocked}
              >
                <span className="load-ttml-icon">
                  <Send size={15} />
                </span>
                <span>
                  <strong>Submit to Lyssna</strong>
                  <small>
                    {submitBlocked ??
                      "Upload a TTML for this song to Lyssna for everyone"}
                  </small>
                </span>
              </button>
            </div>
            <section
              className="load-ttml-reviewer"
              aria-labelledby="ttml-reviewer-title"
            >
              <div className="load-ttml-reviewer-row">
                <span>
                  <strong id="ttml-reviewer-title">TTML Reviewer</strong>
                  <small>
                    Apply a consistent review profile, then restore your
                    settings when it stops.
                  </small>
                </span>
                <button
                  className="load-ttml-reviewer-info"
                  aria-expanded={reviewerInfo}
                  aria-controls="ttml-reviewer-changes"
                  onClick={() => setReviewerInfo((open) => !open)}
                >
                  What does it change?
                </button>
                <Picker
                  label="TTML Reviewer"
                  options={REVIEWER_MODES}
                  value={reviewer}
                  disabled={busy}
                  onChange={onReviewer}
                />
              </div>
              {reviewerInfo && (
                <ul id="ttml-reviewer-changes">
                  <li>
                    Lyric size, font and timing offsets go back to default
                  </li>
                  <li>
                    Early and smooth scrolling, simple and minimal lyrics use
                    their defaults
                  </li>
                  <li>
                    Space Gravity, Highlighter, romanization, translations and
                    word sync turn off
                  </li>
                  <li>Up next and the visualiser are hidden</li>
                  <li>Your own settings stay saved and come back after</li>
                </ul>
              )}
            </section>
            <input
              ref={submitInput}
              type="file"
              accept=".ttml,.xml"
              hidden
              aria-label="TTML file to submit"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                void send(file);
              }}
            />
            <input
              ref={many}
              type="file"
              accept=".ttml,.xml,.lrc"
              multiple
              hidden
              aria-label="Lyric files"
              onChange={(event) => {
                const picked = Array.from(event.target.files ?? []);
                if (!picked.length) return;
                setView("bulk");
                setBulkResults(null);
                void Promise.all(
                  picked.map(async (file) => ({
                    filename: file.name,
                    contents: await file.text(),
                  })),
                ).then(async (files) => {
                  setBulkFiles(files);
                  setBulkResults(await onBulk(files));
                });
              }}
            />
          </div>
        ) : view === "bulk" ? (
          <div className="load-ttml-body">
            <div className="load-ttml-tools">
              <button
                className="load-ttml-back"
                aria-label="Back to Load TTML"
                onClick={() => setView("load")}
              >
                <ChevronLeft size={16} />
                Back
              </button>
            </div>
            <BulkTtml
              files={bulkFiles}
              results={bulkResults}
              search={searchSongs}
              attach={attachSong}
              onDone={onClose}
            />
          </div>
        ) : (
          <div className="load-ttml-body">
            <div className="load-ttml-tools">
              <button
                className="load-ttml-back"
                aria-label="Back to Load TTML"
                onClick={() => setView("load")}
              >
                <ChevronLeft size={16} />
                Back
              </button>
              <label className="load-ttml-search">
                <Search size={15} />
                <input
                  type="search"
                  placeholder="Search saved lyrics…"
                  aria-label="Search saved lyrics"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                />
              </label>
              <button className="load-ttml-reset" onClick={onReset}>
                <RotateCcw size={14} />
                Reset TTML
              </button>
            </div>
            {unread !== null ? (
              <div className="load-ttml-empty" role="alert">
                <p>Couldn't read your saved lyrics. {unread}</p>
                <button onClick={() => setAttempt((count) => count + 1)}>
                  Try again
                </button>
              </div>
            ) : saved === null ? (
              <p className="load-ttml-empty">Loading saved lyrics…</p>
            ) : saved.length === 0 ? (
              <p className="load-ttml-empty">
                No saved lyrics yet. Persistent loads appear here.
              </p>
            ) : shown.length === 0 ? (
              <p className="load-ttml-empty">No saved lyrics match.</p>
            ) : (
              <ul className="load-ttml-saved">
                {shown.map((item) => {
                  const name = item.name || "Unknown song";
                  return (
                    <li key={item.key}>
                      {item.image ? (
                        <img src={item.image} alt="" loading="lazy" />
                      ) : (
                        <span className="load-ttml-art" aria-hidden="true">
                          <Music2 size={18} />
                        </span>
                      )}
                      <span className="load-ttml-song">
                        <strong onMouseEnter={clippedTitle}>{name}</strong>
                        {item.artists && (
                          <small title={item.artists}>{item.artists}</small>
                        )}
                      </span>
                      <span className="load-ttml-row-actions">
                        <button
                          aria-label={`Play ${name}`}
                          title="Play"
                          disabled={!item.uri.startsWith("spotify:track:")}
                          onClick={() => onPlay(item.uri)}
                        >
                          <Play size={14} fill="currentColor" />
                        </button>
                        <button
                          aria-label={`Download lyrics for ${name}`}
                          title={`Download ${item.kind.toUpperCase()}`}
                          onClick={() => onDownload(item)}
                        >
                          <Download size={14} />
                        </button>
                        <button
                          aria-label={`Delete saved lyrics for ${name}`}
                          title="Delete"
                          onClick={() =>
                            void deleteSaved(item.key).then(() =>
                              setSaved((items) =>
                                (items ?? []).filter(
                                  (entry) => entry.key !== item.key,
                                ),
                              ),
                            )
                          }
                        >
                          <Trash2 size={14} />
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

const REVIEWER_MODES: [ReviewerMode, string][] = [
  ["off", "Off"],
  ["temporary", "Temporary loads"],
  ["always", "All loaded TTML"],
];

function Picker<T extends string>({
  label,
  options,
  value,
  disabled,
  onChange,
}: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  disabled: boolean;
  onChange: (value: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const [room, setRoom] = useState<{ down: boolean; height: number }>();
  const root = useRef<HTMLDivElement>(null);
  // The dialog scrolls under its header and clips, so the menu opens towards
  // the side with more room inside it and scrolls itself when that is short.
  const toggle = () => {
    if (open) return setOpen(false);
    const at = root.current!.getBoundingClientRect();
    const dialog = root.current!.closest<HTMLElement>(".load-ttml");
    const head = dialog
      ?.querySelector(".load-ttml-head")
      ?.getBoundingClientRect();
    const frame = dialog?.getBoundingClientRect();
    const above = at.top - Math.max(head?.bottom ?? 0, frame?.top ?? 0) - 12;
    const below = (frame?.bottom ?? innerHeight) - at.bottom - 12;
    const down = below >= above;
    setRoom({ down, height: Math.max(120, down ? below : above) });
    setOpen(true);
  };
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const index = Math.max(
    0,
    options.findIndex(([option]) => option === value),
  );
  const pick = (option: T) => {
    onChange(option);
    setOpen(false);
  };
  return (
    <div
      className="sort-menu-root reviewer-picker"
      ref={root}
      data-owns-escape={open || undefined}
    >
      <button
        className="settings-select"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={toggle}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          const step = event.key === "ArrowDown" ? 1 : -1;
          onChange(
            options[(index + step + options.length) % options.length][0],
          );
        }}
      >
        {options[index]?.[1]}
      </button>
      {open && (
        <div
          className={`sort-menu ${room?.down ? "opens-down" : ""}`}
          role="listbox"
          aria-label={label}
          style={{ maxHeight: room?.height }}
        >
          {options.map(([option, name]) => (
            <button
              key={option}
              role="option"
              aria-selected={option === value}
              className={option === value ? "active" : ""}
              onClick={() => pick(option)}
            >
              {name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
