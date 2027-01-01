import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ListChecks,
  LoaderCircle,
  LocateFixed,
  RotateCw,
} from "lucide-react";
import { refreshGuide } from "./syllable-guide";
import { useActingAs } from "./acting-as";
import { CapitalizationException } from "./capitalization-exception";
import { rpc } from "./bridge";
import {
  setArtistSpelling,
  setSongStyle,
  albumStyle,
  setAlbumStyle,
  removeAlbumStyle,
  type AlbumStyle,
  type CapitalisationStyle,
} from "./review-api";
import type { Track } from "./types";
import { formatTime } from "./ttml-creator-model";
import {
  categoriesOf,
  categoryName,
  blocks,
  disputeEntry,
  disputeKey,
  disputeNote,
  formatLine,
  isDisputeEntry,
  orphanedDisputes,
  type ContentVersionName,
  type DisputeEntry,
  type FormatCheck,
  type FormatChoice,
  type FormatIssue,
  type SpellingRegionName,
  lowercaseTitle,
} from "./format-check";

const CHECK_DELAY_MS = 900;

type Result = {
  key: string;
  contentKey?: string;
  uri?: string;
  check?: FormatCheck | null;
  error?: string;
};

export interface FormatCheckState {
  check?: FormatCheck;
  checking: boolean;
  /** The reviewer is not running on the server, so nothing waits on it. */
  offline: boolean;
  error?: string;
  /** Submitting waits for the check, and for it to pass while enforced. */
  blocked: boolean;
  blocking: number;
  /** Problems are open but Lyssna takes the upload anyway. */
  advisory: boolean;
  choice: FormatChoice;
  setVersion: (version: ContentVersionName | undefined) => void;
  disputes: Record<string, DisputeEntry>;
  dispute: (issue: FormatIssue, note: string | null) => void;
  forget: (key: string) => void;
  retry: () => void;
}

const VERSIONS_KEY = "lyssna.ttml-song-versions";
const MAX_SAVED_VERSIONS = 1000;

function savedVersions(): unknown[][] {
  try {
    const saved = JSON.parse(localStorage.getItem(VERSIONS_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter(Array.isArray) : [];
  } catch {
    return [];
  }
}

function savedVersion(uri?: string): ContentVersionName | undefined {
  const version = savedVersions().find(([song]) => song === uri)?.[1];
  return version === "explicit" || version === "clean" ? version : undefined;
}

function saveVersion(uri: string, version?: ContentVersionName) {
  const others = savedVersions().filter(([song]) => song !== uri);
  if (version) others.push([uri, version]);
  try {
    localStorage.setItem(
      VERSIONS_KEY,
      JSON.stringify(others.slice(-MAX_SAVED_VERSIONS)),
    );
  } catch {
    // Without storage the choice still lasts until the creator closes.
  }
}

const DISPUTES_KEY = "lyssna.ttml-format-disputes";
const MAX_SAVED_DISPUTE_SONGS = 50;

type SavedDisputes = [string, Record<string, DisputeEntry>][];

function savedDisputeSongs(): SavedDisputes {
  try {
    const saved = JSON.parse(localStorage.getItem(DISPUTES_KEY) ?? "[]");
    if (!Array.isArray(saved)) return [];
    return saved.flatMap((song): SavedDisputes => {
      if (!Array.isArray(song) || typeof song[0] !== "string") return [];
      const entries = Object.entries(song[1] ?? {}).filter(([, entry]) =>
        isDisputeEntry(entry),
      ) as [string, DisputeEntry][];
      return [[song[0], Object.fromEntries(entries)]];
    });
  } catch {
    return [];
  }
}

function savedDisputes(uri?: string): Record<string, DisputeEntry> {
  return savedDisputeSongs().find(([song]) => song === uri)?.[1] ?? {};
}

function saveDisputes(uri: string, disputes: Record<string, DisputeEntry>) {
  const others = savedDisputeSongs().filter(([song]) => song !== uri);
  if (Object.keys(disputes).length) others.push([uri, disputes]);
  try {
    localStorage.setItem(
      DISPUTES_KEY,
      JSON.stringify(others.slice(-MAX_SAVED_DISPUTE_SONGS)),
    );
  } catch {
    // Without storage disputes still last while this song stays open.
  }
}

export function useFormatCheck({
  track,
  ttml,
  revision,
  active,
  reviewIsrc,
  spotifyUri,
  picksExplicit = true,
}: {
  track?: Track;
  ttml: string | (() => string);
  revision?: number;
  active: boolean;
  reviewIsrc?: string;
  spotifyUri?: string;
  picksExplicit?: boolean;
}): FormatCheckState {
  const uri = track?.uri;
  const [version, setVersion] = useState(() => savedVersion(uri));
  const [disputes, setDisputes] = useState(() => savedDisputes(uri));
  const [result, setResult] = useState<Result>();
  const [attempt, setAttempt] = useState(0);
  // A retry or a style change asks again at once; edits wait for typing to settle.
  const now = useRef(false);
  useEffect(() => {
    setVersion(savedVersion(uri));
    setDisputes(savedDisputes(uri));
    setResult(undefined);
  }, [uri]);
  const choice = useMemo<FormatChoice>(
    () => ({
      contentVersion: version,
      disputes: Object.values(disputes).map((entry) => entry.dispute),
    }),
    [version, disputes],
  );
  const disputed = useMemo(
    () => JSON.stringify(choice.disputes),
    [choice.disputes],
  );
  const key =
    active && track
      ? JSON.stringify([
          track.uri,
          typeof ttml === "function" ? (revision ?? 0) : ttml,
          version,
          disputed,
          reviewIsrc,
          spotifyUri,
        ])
      : "";
  const latest = useRef({
    key,
    track,
    ttml,
    version,
    disputed,
    choice,
    reviewIsrc,
    spotifyUri,
    result,
  });
  latest.current = {
    key,
    track,
    ttml,
    version,
    disputed,
    choice,
    reviewIsrc,
    spotifyUri,
    result,
  };
  // One check uploads at a time: a whole song's TTML each time, so drafts
  // edited meanwhile wait, and only the newest goes up next.
  const flight = useRef({ busy: false, again: false, live: true });
  const send = useRef(() => {});
  send.current = () => {
    const sent = latest.current;
    if (!sent.key) return;
    if (flight.current.busy) {
      flight.current.again = true;
      return;
    }
    const resolvedTtml =
      typeof sent.ttml === "function" ? sent.ttml() : sent.ttml;
    const contentKey = JSON.stringify([
      sent.track?.uri,
      resolvedTtml,
      sent.version,
      sent.disputed,
      sent.reviewIsrc,
      sent.spotifyUri,
    ]);
    if (sent.result && sent.result.contentKey === contentKey && !now.current) {
      setResult((prev) =>
        prev && prev.contentKey === contentKey
          ? { ...prev, key: sent.key }
          : prev,
      );
      return;
    }
    flight.current.busy = true;
    rpc<FormatCheck | null>("lyssna_format_check", {
      ttml: resolvedTtml,
      track: sent.track,
      reviewIsrc: sent.reviewIsrc,
      spotifyUri: sent.spotifyUri,
      format: sent.choice,
    })
      .then(
        (check): Result => {
          if (check?.syllable_version)
            void refreshGuide(check.syllable_version);
          return { key: sent.key, contentKey, uri: sent.track?.uri, check };
        },
        (error): Result => ({
          key: sent.key,
          contentKey,
          error: String(error),
        }),
      )
      .then((next) => {
        flight.current.busy = false;
        if (!flight.current.live) return;
        if (sent.track?.uri === latest.current.track?.uri) setResult(next);
        if (flight.current.again) {
          flight.current.again = false;
          send.current();
        }
      });
  };
  useEffect(() => {
    flight.current.live = true;
    return () => {
      flight.current.live = false;
    };
  }, []);
  useEffect(() => {
    if (!key) return;
    const timer = window.setTimeout(
      () => send.current(),
      now.current ? 0 : CHECK_DELAY_MS,
    );
    now.current = false;
    return () => clearTimeout(timer);
  }, [key, attempt]);

  const current = !!key && result?.key === key;
  const checking = !!key && !current;
  const offline = current && result?.check === null;
  const error = current ? result?.error : undefined;
  // The last song's check lingers for a render after the song changes.
  const check = (result?.uri === uri && result?.check) || undefined;
  const blocking = check?.issues.filter(blocks).length ?? 0;
  const enforced = !!check?.enforced;
  // Spotify's explicit tag answers the version question when Lyssna can't;
  // only once per song, so picking Clean afterwards sticks.
  const autoPicked = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (
      !picksExplicit ||
      !uri ||
      autoPicked.current === uri ||
      !track?.explicit ||
      !check?.needs_version ||
      version
    )
      return;
    autoPicked.current = uri;
    now.current = true;
    setVersion("explicit");
  }, [picksExplicit, uri, track?.explicit, check?.needs_version, version]);
  return {
    check,
    checking,
    offline,
    error,
    blocked:
      !!key &&
      !offline &&
      (checking || !!error || (enforced && !check?.passed)),
    blocking,
    advisory: current && !offline && !error && !enforced && blocking > 0,
    choice,
    setVersion: (next) => {
      if (uri) saveVersion(uri, next);
      setVersion(next);
    },
    disputes,
    dispute: (issue, note) => {
      const next = { ...disputes };
      if (note === null) delete next[disputeKey(issue)];
      else next[disputeKey(issue)] = disputeEntry(issue, note);
      now.current = true;
      if (uri) saveDisputes(uri, next);
      setDisputes(next);
    },
    forget: (key) => {
      const next = { ...disputes };
      delete next[key];
      if (uri) saveDisputes(uri, next);
      setDisputes(next);
    },
    retry: () => {
      now.current = true;
      setAttempt((count) => count + 1);
    },
  };
}

/** The case a song's lyrics are written in, or undefined until known. Lyssna
 *  only checks timed words, so before there are any a lowercase title is
 *  confirmed with `probe`, the smallest lyrics it accepts. */
export function useSongCase(
  track: Track | undefined,
  check: FormatCheck | undefined,
  active: boolean,
  probe: () => string,
): CapitalisationStyle | undefined {
  const uri = track?.uri;
  const [known, setKnown] = useState<{
    uri: string;
    style: CapitalisationStyle;
  }>();
  const checked = check?.capitalisation?.style;
  const style = checked ?? (known?.uri === uri ? known?.style : undefined);
  const ask = active && !!track && !style && lowercaseTitle(track.name);
  useEffect(() => {
    if (uri && checked) setKnown({ uri, style: checked });
  }, [uri, checked]);
  useEffect(() => {
    if (!ask || !track) return;
    let live = true;
    const settle = (answer?: FormatCheck | null) =>
      live &&
      setKnown({
        uri: track.uri,
        style: answer?.capitalisation?.style ?? "lowercase",
      });
    void rpc<FormatCheck | null>("lyssna_format_check", {
      ttml: probe(),
      track,
      format: { disputes: [] },
    }).then(settle, () => settle());
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask, uri]);
  return style;
}

const SOURCE_NAMES = { spotify: "Spotify", apple_music: "Apple Music" };

const STYLE_NAMES: Record<CapitalisationStyle, string> = {
  normal: "Sentence case",
  lowercase: "lowercase",
  uppercase: "UPPERCASE",
};
const REGION_NAMES: Record<SpellingRegionName, string> = {
  american: "American English",
  british: "British English",
  canadian: "Canadian English",
};

export function spotifyAlbum(
  track?: Track | null,
): FormatStyleControl["album"] {
  if (!track?.uri.startsWith("spotify:track:")) return undefined;
  const id = track.album.uri?.replace(/^spotify:album:/, "") ?? track.album.id;
  if (!id || !/^[A-Za-z0-9]{22}$/.test(id)) return undefined;
  return { id, name: track.album.name, artist: track.artists[0]?.name };
}

/** What the person may change about the check beyond their own draft. */
export interface FormatStyleControl {
  /** The song's lead artist, whose spelling a moderator can set. */
  artist?: string;
  /** The Lyssna song, for a moderator's capitalisation override. */
  songId?: string;
  /** The Spotify album, for a moderator's album-wide capitalisation. */
  album?: { id: string; name: string; artist?: string };
  moderator: boolean;
  admin?: boolean;
  notify: (message: string, error?: boolean) => void;
}

export function FormatCheckButton({
  state,
  disabled,
  locked,
  canFix,
  fixable,
  onFixAll,
  lineOf,
  onFix,
  onJump,
  styles,
}: {
  state: FormatCheckState;
  disabled: boolean;
  /** Greyed out while the submit window is open. */
  locked: boolean;
  /** How many problems Fix all would fix; worked out while the panel is open. */
  fixable: () => number;
  onFixAll: () => void;
  styles: FormatStyleControl;
  canFix: (issue: FormatIssue) => boolean;
  /** The editor's row for a problem, which counts backing vocals apart. */
  lineOf: (issue: FormatIssue) => number | null;
  onFix: (issue: FormatIssue, replacement: string) => void;
  onJump: (issue: FormatIssue) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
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

  const { check, checking, offline, error, blocking } = state;
  const warnings =
    check?.issues.filter((issue) => issue.severity === "warning").length ?? 0;
  const status = disabled
    ? "Time the lyrics to check their formatting"
    : offline
      ? "The formatting check isn't running on Lyssna right now"
      : error
        ? `Couldn't check the formatting: ${error}`
        : checking && !check
          ? "Checking the formatting…"
          : blocking && !check?.enforced
            ? `${blocking} formatting ${blocking === 1 ? "problem" : "problems"} open. Lyssna isn't enforcing the check yet, so you can submit anyway: the problems go to the reviewer as they are.`
            : blocking
              ? `${blocking} formatting ${blocking === 1 ? "problem" : "problems"} to fix or mark as right before submitting`
              : warnings
                ? `${warnings} formatting ${warnings === 1 ? "warning" : "warnings"}. You can still submit.`
                : "The formatting follows Lyssna's style";

  return (
    <span className="ttml-export format-check" ref={root}>
      <button
        onClick={() => {
          // Rules change on the server without an app update, so opening
          // the panel asks again instead of showing an older answer.
          if (!open && !state.checking) state.retry();
          setOpen(!open);
        }}
        disabled={disabled || locked}
        aria-expanded={open}
        title={status}
      >
        <ListChecks size={15} />
        <span className="ttml-label">Check</span>
        <span className="format-beta">Beta</span>
        {!disabled &&
          (checking ? (
            <LoaderCircle size={14} className="format-spin" aria-hidden />
          ) : error ? (
            <AlertTriangle size={14} className="format-warn" aria-hidden />
          ) : blocking ? (
            <span className="format-count">
              <span>{blocking}</span>
            </span>
          ) : warnings && !offline ? (
            <AlertTriangle size={14} className="format-warn" aria-hidden />
          ) : check && !offline ? (
            <Check size={14} className="format-ok" aria-hidden />
          ) : null)}
      </button>
      {open && !disabled && (
        <div
          className="format-panel"
          role="dialog"
          aria-label="Formatting check"
        >
          <header className="format-panel-head">
            <strong>Formatting check</strong>
            <span className="format-beta">Beta</span>
            {checking && <small>Checking…</small>}
          </header>
          <p className="format-status" role="status">
            {status}
          </p>
          {error && (
            <button className="format-retry" onClick={state.retry}>
              <RotateCw size={14} />
              Try again
            </button>
          )}
          {check && !offline && (
            <FormatResults
              check={check}
              state={state}
              canFix={canFix}
              fixable={fixable()}
              onFixAll={onFixAll}
              lineOf={lineOf}
              styles={styles}
              onFix={onFix}
              onJump={(issue) => {
                setOpen(false);
                onJump(issue);
              }}
            />
          )}
          <footer className="format-foot">
            <small>Uses Lyssna's formatting rules.</small>
          </footer>
        </div>
      )}
    </span>
  );
}

function FormatResults({
  check,
  state,
  canFix,
  fixable,
  onFixAll,
  lineOf,
  onFix,
  onJump,
  styles,
}: {
  check: FormatCheck;
  fixable: number;
  onFixAll: () => void;
  state: FormatCheckState;
  styles: FormatStyleControl;
  canFix: (issue: FormatIssue) => boolean;
  lineOf: (issue: FormatIssue) => number | null;
  onFix: (issue: FormatIssue, replacement: string) => void;
  onJump: (issue: FormatIssue) => void;
}) {
  const [filter, setFilter] = useState<"all" | FormatIssue["severity"]>("all");
  const acting = useActingAs();
  const { counts, flagsOf } = useMemo(() => {
    const counts = { all: check.issues.length, error: 0, warning: 0 };
    const flagsOf = new Map<string, number>();
    for (const issue of check.issues) {
      counts[issue.severity]++;
      const key = disputeKey(issue);
      flagsOf.set(key, (flagsOf.get(key) ?? 0) + 1);
    }
    return { counts, flagsOf };
  }, [check]);
  const groups = useMemo(() => {
    const visible = check.issues.filter(
      (issue) => filter === "all" || issue.severity === filter,
    );
    return categoriesOf(visible)
      .map((category) => ({
        category,
        issues: visible.filter((issue) => issue.category === category),
      }))
      .filter((group) => group.issues.length);
  }, [check, filter]);
  const version = check.content_version;
  const chosen = state.choice.contentVersion;
  const orphaned = useMemo(
    () => (state.checking ? [] : orphanedDisputes(check, state.disputes)),
    [state.checking, check, state.disputes],
  );
  return (
    <>
      <div className="format-version">
        <span>
          {check.needs_version && !version.used
            ? "Is this the explicit or the clean version of the song?"
            : `Censoring follows the ${version.used ?? "explicit"} version`}
          {version.override ? (
            <small>Your choice. Reviewers will see you changed it.</small>
          ) : version.source ? (
            <small>From {SOURCE_NAMES[version.source]}</small>
          ) : null}
        </span>
        <span
          className="format-version-pick"
          role="group"
          aria-label="Song version"
        >
          {(["explicit", "clean"] as const).map((name) => (
            <button
              key={name}
              aria-pressed={version.used === name}
              className={version.used === name ? "active" : ""}
              onClick={() =>
                state.setVersion(
                  name === version.detected && !check.needs_version
                    ? undefined
                    : name,
                )
              }
            >
              {name === "explicit" ? "Explicit" : "Clean"}
            </button>
          ))}
        </span>
        {chosen && version.detected && chosen !== version.detected && (
          <button
            className="format-link"
            onClick={() => state.setVersion(undefined)}
          >
            Use {SOURCE_NAMES[version.source ?? "spotify"]}'s
          </button>
        )}
      </div>
      {check.capitalisation && (
        <PickRow
          label="Capitalisation"
          value={check.capitalisation.style}
          names={STYLE_NAMES}
          buttons={{ normal: "Aa", lowercase: "aa", uppercase: "AA" }}
          group={
            styles.moderator && styles.songId
              ? "This song's capitalisation"
              : undefined
          }
          hint="Override the capitalisation this song's title suggests"
          save={(style) => setSongStyle(styles.songId!, style)}
          notify={styles.notify}
          onChanged={state.retry}
        />
      )}
      {check.capitalisation &&
        styles.moderator &&
        (check.capitalisation.spotify_album_id ?? styles.album?.id) && (
          <AlbumStyleRow
            albumId={
              (check.capitalisation.spotify_album_id ?? styles.album?.id)!
            }
            album={styles.album}
            notify={styles.notify}
            onChanged={state.retry}
          />
        )}
      {check.spelling && (
        <PickRow
          label="Spelling"
          value={check.spelling.region}
          names={REGION_NAMES}
          buttons={{ american: "US", british: "UK", canadian: "CA" }}
          group={
            styles.moderator && (check.spelling.artist ?? styles.artist)
              ? `${check.spelling.artist ?? styles.artist}'s spelling`
              : undefined
          }
          hint={`How ${check.spelling.artist ?? styles.artist} spells, for every song they lead`}
          save={(region) =>
            setArtistSpelling(
              (check.spelling!.artist ?? styles.artist)!,
              region,
            )
          }
          notify={styles.notify}
          onChanged={state.retry}
        />
      )}
      {check.skipped.some((skip) => skip.rule === "spelling") && (
        <p className="format-note">
          Spelling isn't checked: these lyrics aren't mostly English.
        </p>
      )}
      {check.skipped
        .filter((skip) => skip.rule === "syllable_split")
        .map((skip) => (
          <p key={skip.rule} className="format-note">
            Syllable splits skipped ({skip.reason.replaceAll("_", " ")}).
          </p>
        ))}
      <div className="format-tools">
        <div
          className="format-version-pick format-filters"
          role="group"
          aria-label="Filter problems"
        >
          {(["all", "error", "warning"] as const).map((key) => (
            <button
              key={key}
              aria-pressed={filter === key}
              className={filter === key ? "active" : ""}
              onClick={() => setFilter(key)}
            >
              {{ all: "All", error: "Errors", warning: "Warnings" }[key]} (
              {counts[key]})
            </button>
          ))}
        </div>
        {!!fixable && (
          <button
            title="Applies every suggestion that has only one answer"
            disabled={state.checking}
            onClick={onFixAll}
          >
            <span>Fix all ({fixable})</span>
          </button>
        )}
      </div>
      {orphaned.map(([key, entry]) => (
        <p key={key} className="format-note format-orphan" role="status">
          {entry.line === null
            ? "A"
            : `Line ${entry.line + 1} changed, so your`}{" "}
          mark on <q>{shown(entry.text)}</q> no longer applies. If it's still
          flagged, mark it as right again.
          <button className="format-link" onClick={() => state.forget(key)}>
            Dismiss
          </button>
        </p>
      ))}
      {!groups.length && (
        <p className="format-note">
          No {filter === "all" ? "problems" : filter + "s"} found.
        </p>
      )}
      {groups.map(({ category, issues }) => (
        <section key={category} className="format-group">
          <h4>
            {categoryName(category)}
            <span>{issues.length}</span>
          </h4>
          {issues.map((issue) => (
            <FormatIssueRow
              key={issue.id}
              check={check}
              issue={issue}
              onException={styles.admin && !acting && !state.checking && check.capitalisation?.style === "normal"
                ? state.retry : undefined}
              note={disputeNote(state.disputes[disputeKey(issue)])}
              sharedWith={
                issue.word?.trim() ? (flagsOf.get(disputeKey(issue)) ?? 1) : 1
              }
              fixable={canFix(issue)}
              row={lineOf(issue)}
              onFix={(replacement) => onFix(issue, replacement)}
              onJump={() => onJump(issue)}
              onDispute={(note) => state.dispute(issue, note)}
            />
          ))}
        </section>
      ))}
    </>
  );
}

function PickRow<T extends string>({
  label,
  value,
  names,
  buttons,
  group,
  hint,
  save,
  notify,
  onChanged,
}: {
  label: string;
  value: T;
  names: Record<T, string>;
  buttons: Record<T, string>;
  /** Moderators only; left out, the row only shows the value. */
  group?: string;
  hint?: string;
  save: (next: T) => Promise<unknown>;
  notify: (message: string, error?: boolean) => void;
  onChanged: () => void;
}) {
  // Shown at once; the check that follows confirms it.
  const [chosen, setChosen] = useState<T>();
  useEffect(() => setChosen(undefined), [value]);
  const shownValue = chosen ?? value;
  const pick = async (next: T) => {
    if (next === shownValue) return;
    setChosen(next);
    try {
      await save(next);
      onChanged();
    } catch (error) {
      setChosen(undefined);
      notify(String(error), true);
    }
  };
  return (
    <div className="format-version">
      <span>
        {label}: {names[shownValue]}
      </span>
      {group && (
        <span
          className="format-version-pick"
          role="group"
          aria-label={group}
          title={hint}
        >
          {(Object.keys(buttons) as T[]).map((name) => (
            <button
              key={name}
              aria-pressed={shownValue === name}
              className={shownValue === name ? "active" : ""}
              onClick={() => void pick(name)}
            >
              {buttons[name]}
            </button>
          ))}
        </span>
      )}
    </div>
  );
}

function AlbumStyleRow({
  albumId,
  album,
  notify,
  onChanged,
}: {
  albumId: string;
  album?: FormatStyleControl["album"];
  notify: (message: string, error?: boolean) => void;
  onChanged: () => void;
}) {
  const [current, setCurrent] = useState<AlbumStyle | null>();
  useEffect(() => {
    let live = true;
    setCurrent(undefined);
    albumStyle(albumId).then(
      (style) => live && setCurrent(style ?? null),
      () => live && setCurrent(null),
    );
    return () => {
      live = false;
    };
  }, [albumId]);
  const named = album?.id === albumId ? album : undefined;
  const pick = async (next: CapitalisationStyle | null) => {
    const before = current;
    try {
      if (next === null) {
        if (!before) return;
        setCurrent(null);
        await removeAlbumStyle(before.id);
      } else {
        if (before?.style === next) return;
        setCurrent(
          await setAlbumStyle(albumId, next, named?.name, named?.artist),
        );
      }
      onChanged();
    } catch (error) {
      setCurrent(before);
      notify(String(error), true);
    }
  };
  const buttons: [CapitalisationStyle, string][] = [
    ["normal", "Aa"],
    ["lowercase", "aa"],
    ["uppercase", "AA"],
  ];
  return (
    <div className="format-version">
      <span>Album: {current ? STYLE_NAMES[current.style] : "No override"}</span>
      <span
        className="format-version-pick"
        role="group"
        aria-label="This album's capitalisation"
        title={`Override the capitalisation of every song on ${named?.name ?? "this album"}`}
      >
        {buttons.map(([name, label]) => (
          <button
            key={name}
            aria-pressed={current?.style === name}
            className={current?.style === name ? "active" : ""}
            disabled={current === undefined}
            onClick={() => void pick(name)}
          >
            {label}
          </button>
        ))}
        <button
          aria-label="Clear album override"
          title="Clear album override"
          disabled={!current}
          onClick={() => void pick(null)}
        >
          ×
        </button>
      </span>
    </div>
  );
}

const shown = (text: string) => (text.trim() ? text : text.replace(/ /g, "␣"));

function FormatIssueRow({
  onException,
  check,
  issue,
  note,
  sharedWith,
  fixable,
  row,
  onFix,
  onJump,
  onDispute,
}: {
  check: FormatCheck;
  issue: FormatIssue;
  note?: string;
  /** Flags of this word in the song that one dispute covers. */
  sharedWith: number;
  onException?: () => void;
  fixable: boolean;
  row: number | null;
  onFix: (replacement: string) => void;
  onJump: () => void;
  onDispute: (note: string | null) => void;
}) {
  const [arguing, setArguing] = useState(false);
  const [draft, setDraft] = useState(note ?? "");
  useEffect(() => setDraft(note ?? ""), [note]);
  const line = formatLine(check, issue);
  const fixes = [
    ...new Set(
      [issue.suggestion, ...(issue.alternatives ?? [])].filter(
        (fix): fix is string => fix !== null && fix !== undefined,
      ),
    ),
  ];
  const disputed = note !== undefined;
  const where =
    issue.line === null
      ? "Whole song"
      : `Line ${(row ?? issue.line) + 1}${issue.background ? " · backing vocal" : ""}`;
  return (
    <details
      className={`format-issue ${disputed ? "disputed" : blocks(issue) ? "error" : "warning"}`}
    >
      <summary>
        <span className="format-dot" aria-hidden />
        <span className="format-message">{issue.message}</span>
        <small>{where}</small>
        <ChevronDown size={14} className="format-chevron" aria-hidden />
      </summary>
      <div className="format-body">
        {line && (
          <p className="format-context">
            {line.text.slice(0, issue.start)}
            <mark>{shown(line.text.slice(issue.start, issue.end) || " ")}</mark>
            {line.text.slice(issue.end)}
          </p>
        )}
        {issue.begin_ms !== undefined && issue.end_ms !== undefined && (
          <p className="format-times">
            {formatTime(issue.begin_ms)} → {formatTime(issue.end_ms)}
          </p>
        )}
        <div className="format-fixes">
          {issue.split && (
            <button
              disabled={!fixable}
              onClick={() => onFix("")}
              title={
                fixable ? undefined : "Check again or adjust the split by hand"
              }
            >
              {issue.split.action === "merge" ? "Merge" : "Use"}{" "}
              <q>{issue.split.suggested.join("/")}</q>
            </button>
          )}
          {fixes.map((fix) => (
            <button
              key={fix}
              onClick={() => onFix(fix)}
              disabled={!fixable}
              title={fixable ? undefined : "Fix this one by hand in the editor"}
            >
              {fix === "" ? (
                <>
                  Remove <q>{shown(issue.text)}</q>
                </>
              ) : (
                <>
                  Use <q>{shown(fix)}</q>
                </>
              )}
            </button>
          ))}
          {issue.line !== null && (
            <button onClick={onJump}>
              <LocateFixed size={14} />
              Go to line
            </button>
          )}
        </div>
        {onException && <CapitalizationException issue={issue} line={line?.text} onSaved={onException} />}
        {issue.disputable &&
          issue.severity === "error" &&
          (disputed ? (
            <p className="format-disputed">
              {sharedWith > 1
                ? `Marked as right in all ${sharedWith} places in the song. A reviewer checks it when you submit.`
                : "Marked as right. A reviewer checks it when you submit."}
              <button className="format-link" onClick={() => onDispute(null)}>
                Undo
              </button>
            </p>
          ) : arguing ? (
            <form
              className="format-dispute"
              onSubmit={(event) => {
                event.preventDefault();
                onDispute(draft);
                setArguing(false);
              }}
            >
              <textarea
                value={draft}
                maxLength={300}
                placeholder="Why is it right? A reviewer reads this when you submit."
                onChange={(event) => setDraft(event.target.value)}
              />
              <span>
                <button type="button" onClick={() => setArguing(false)}>
                  Cancel
                </button>
                <button type="submit" className="primary">
                  {sharedWith > 1
                    ? `Mark all ${sharedWith} as right`
                    : "Mark as right"}
                </button>
              </span>
            </form>
          ) : (
            <button className="format-link" onClick={() => setArguing(true)}>
              This is right as written
            </button>
          ))}
      </div>
    </details>
  );
}
