import { clippedTitle } from "./clipped-title";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type RefObject,
} from "react";
import {
  ArrowLeft,
  CircleCheck,
  CircleX,
  Ellipsis,
  Eye,
  EyeOff,
  MessageSquareWarning,
  Play,
  RefreshCw,
  SquarePen,
  X,
} from "lucide-react";
import type { Lyrics, Track } from "./types";
import { Cover } from "./components";
import {
  GRADES,
  REJECT_REASONS,
  addReviewComment,
  decisionLabel,
  decideReview,
  diffLines,
  editKinds,
  isReviewDecision,
  playbackLimit,
  reviewComments,
  reviewHistory,
  reviewPlayback,
  reviewPublished,
  reviewQueue,
  reviewSong,
  reviewSubmission,
  revisionTtml,
  reviewTimeline,
  tierName,
  timelineComments,
  type DiffRow,
  type EditKind,
  type PlaybackLimit,
  type ReviewAction,
  type ReviewComment,
  type ReviewLane,
  type ReviewPlayback,
  type ReviewSubmission,
  type ReviewTimelineEvent,
} from "./review-api";
import { reviewEditor, type ReviewDraft, type ReviewOpen } from "./review-editor";
import { createPortal } from "react-dom";
import {
  IGNORE_REASONS,
  ignoredReviews,
  type IgnoreReason,
} from "./review-ignore";
import { formatReviewQuote } from "./review-quotes";
import {
  NOTE_LIMIT,
  readReviewDecisionDraft,
  readReviewDraftText,
  reviewDraftKeys,
  saveReviewDraftText,
  type ReviewDecisionDraft,
} from "./review-draft-storage";
import { ReviewThread } from "./review-thread";
import { useLyssnaAccountId } from "./lyssna-notifications";
import { ProfileName } from "./profile-name";
import {
  holderName,
  useQueueLocks,
  useReviewLock,
  type LockHolder,
  type ReviewLock,
  type ReviewLockView,
} from "./review-lock";
import "./review-panel.css";

// Switching the sidebar to Now Playing or the queue keeps the open review.
type ReviewTab = ReviewLane | "history";
const REVIEW_TABS: [ReviewTab, string][] = [
  ["priority", "Priority"],
  ["backlog", "Backlog"],
  ["history", "History"],
];
const remembered: { picked?: ReviewSubmission; tab: ReviewTab } = {
  tab: "priority",
};
/** Opens `submission` the next time the review panel shows. */
export function openInReview(submission: ReviewSubmission) {
  remembered.picked = submission;
  saveOpen(submission.id);
}
// The submission left open, so a restart reopens it.
const OPEN_KEY = "lyssna:review-open";
function savedOpen() {
  try {
    return localStorage.getItem(OPEN_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}
function saveOpen(id?: string) {
  try {
    if (id) localStorage.setItem(OPEN_KEY, id);
    else localStorage.removeItem(OPEN_KEY);
  } catch {
    // It reopens only while Lyssna stays open.
  }
}
let reopenChecked = false;

const ago = (iso: string) => {
  const minutes = Math.max(0, (Date.now() - Date.parse(iso)) / 60000);
  if (minutes < 60) return `${Math.round(minutes)}m ago`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h ago`;
  return `${Math.round(minutes / 60 / 24)}d ago`;
};
const who = (submission: ReviewSubmission) =>
  submission.submitter_name ? `@${submission.submitter_name}` : "Deleted user";
/** Coming back to the window fetches a queue older than this again. */
const QUEUE_AGE_MS = 15_000;
const PLAYBACK_LIMITS: Record<PlaybackLimit, string> = {
  explicit: "Your Spotify account's explicit content filter blocks this song.",
  region: "This recording isn't on Spotify in your region.",
  account: "Spotify can't play this recording on your account.",
};
const QUOTE_TYPE = "application/x-lyssna-review-quote";

function useReviewSong(
  submission: ReviewSubmission,
  whenVisible?: RefObject<HTMLSpanElement | null>,
) {
  const [song, setSong] = useState<Track | null>();
  useEffect(() => {
    let live = true;
    const load = () =>
      void reviewSong(submission).then(
        (found) => live && setSong(found ?? null),
      );
    const target = whenVisible?.current;
    const observer =
      target &&
      new IntersectionObserver(
        ([entry]) => {
          if (!entry.isIntersecting) return;
          observer?.disconnect();
          load();
        },
        { root: target.closest(".review-panel") },
      );
    if (target && observer) observer.observe(target);
    else load();
    return () => {
      live = false;
      observer?.disconnect();
    };
  }, [submission, whenVisible]);
  return song;
}

function ReviewQueue({
  tab,
  active,
  onTab,
  onPick,
  onClose,
  onRefresh,
}: {
  tab: ReviewTab;
  active: boolean;
  onTab: (tab: ReviewTab) => void;
  onPick: (submission: ReviewSubmission) => void;
  onClose: () => void;
  onRefresh: () => void;
}) {
  const [items, setItems] = useState<ReviewSubmission[] | null>(null);
  const [failed, setFailed] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  const [opening, setOpening] = useState<string>();
  const [openError, setOpenError] = useState<string>();
  const request = useRef(0);
  const loadedAt = useRef(Date.now());
  const history = tab === "history";
  const [offset, setOffset] = useState(0);
  const [nextOffset, setNextOffset] = useState<number>();
  const historyEnd = useRef<HTMLDivElement>(null);
  // Filters can hide whole pages; after a few in a row that show nothing
  // new, older history waits for a click instead of paging on its own.
  const [paging, setPaging] = useState({ quiet: 0, shown: 0 });
  const [ignoreInstrumentals, setIgnoreInstrumentals] = useState(true);
  const [ignoreSelfApproved, setIgnoreSelfApproved] = useState(true);
  const ignored = useSyncExternalStore(
    ignoredReviews.subscribe,
    ignoredReviews.all,
  );
  const [showIgnored, setShowIgnored] = useState(false);
  const [menu, setMenu] = useState<{
    id: string;
    right: number;
    top: number;
    above: number;
  }>();
  const closeMenu = () => setMenu(undefined);
  const ignore = (id: string, reason: IgnoreReason) => {
    ignoredReviews.ignore(id, reason);
    closeMenu();
    onRefresh();
  };
  const restore = (id: string) => {
    ignoredReviews.restore(id);
    closeMenu();
    onRefresh();
  };
  const locks = useQueueLocks(
    (id) => setItems((list) => list?.filter((item) => item.id !== id) ?? list),
    active && !history,
  );
  // the stream's locks once it has sent them, the queue's own until then
  const lockOf = (item: ReviewSubmission) =>
    locks ? locks[item.id] : item.review_lock;
  const hidden = history
    ? 0
    : (items?.filter((item) => ignored[item.id]).length ?? 0);
  const shown = items?.filter((item) =>
    history
      ? (!ignoreInstrumentals || !item.instrumental) &&
        (!ignoreSelfApproved ||
          item.status !== "approved" ||
          item.decided_by !== item.submitter_id)
      : showIgnored || !ignored[item.id],
  );
  const resetList = () => {
    closeMenu();
    setOpenError(undefined);
    setFailed(undefined);
    setItems(null);
    setOffset(0);
    setNextOffset(undefined);
    setPaging({ quiet: 0, shown: 0 });
  };
  useEffect(() => {
    let live = true;
    const load =
      tab === "history"
        ? reviewHistory(offset)
        : reviewQueue(tab).then((items) => ({ items, nextOffset: undefined }));
    load.then(
      ({ items, nextOffset }) => {
        if (!live) return;
        loadedAt.current = Date.now();
        setFailed(undefined);
        setItems((previous) => {
          if (!offset || !previous) return items ?? [];
          const ids = new Set(previous.map((item) => item.id));
          return [...previous, ...items.filter((item) => !ids.has(item.id))];
        });
        setNextOffset(nextOffset);
      },
      (error) => live && setFailed(String(error)),
    );
    return () => {
      live = false;
    };
  }, [tab, refresh, offset]);
  useEffect(() => {
    if (history || !active) return;
    const back = () => {
      if (!document.hidden && Date.now() - loadedAt.current > QUEUE_AGE_MS)
        setRefresh((count) => count + 1);
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [active, history]);
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  // History stays mounted behind an open submission, so coming back to it
  // fetches it again rather than showing it as it was.
  const shownBefore = useRef(active);
  useEffect(() => {
    const was = shownBefore.current;
    shownBefore.current = active;
    if (!history || !active || was) return;
    resetList();
    setRefresh((count) => count + 1);
  }, [active, history]);
  const shownCount = shown?.length ?? 0;
  const autoPaging = paging.quiet < 3;
  const loadOlder = (next: number) => {
    setPaging((last) => ({
      quiet: shownCount > last.shown ? 0 : last.quiet + 1,
      shown: shownCount,
    }));
    setOffset(next);
  };
  useEffect(() => {
    const end = historyEnd.current;
    if (
      !autoPaging ||
      !active ||
      !end ||
      opening ||
      failed ||
      nextOffset === undefined ||
      nextOffset === offset
    )
      return;
    let timer: number | undefined;
    const observer = new IntersectionObserver(
      ([entry]) => {
        window.clearTimeout(timer);
        if (entry.isIntersecting)
          timer = window.setTimeout(() => loadOlder(nextOffset), 650);
      },
      { root: end.closest(".review-panel"), rootMargin: "160px 0px" },
    );
    observer.observe(end);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [active, autoPaging, failed, nextOffset, offset, opening, shownCount]);
  const emptyMessage = history
    ? ignoreInstrumentals || ignoreSelfApproved
      ? "No matching submissions."
      : "No reviewed submissions."
    : hidden
      ? "Nothing here you haven't ignored."
      : "Nothing waiting here.";
  // The queue can be minutes old, so a pick opens the latest revision.
  const pick = async (item: ReviewSubmission) => {
    if (opening) return;
    const id = ++request.current;
    setOpening(item.id);
    setOpenError(undefined);
    try {
      const latest = await reviewSubmission(item.id);
      if (request.current === id) onPick(latest);
    } catch (error) {
      if (request.current === id) setOpenError(String(error));
    } finally {
      if (request.current === id) setOpening(undefined);
    }
  };
  return (
    <>
      <header className="review-head">
        <h3>Review</h3>
        <button
          className="review-icon"
          disabled={!!opening}
          onClick={() => {
            resetList();
            setRefresh((count) => count + 1);
            onRefresh();
          }}
          title="Refresh"
          aria-label={history ? "Refresh review history" : "Refresh queue"}
        >
          <RefreshCw size={15} />
        </button>
        <button
          className="review-icon"
          onClick={onClose}
          aria-label="Close review"
        >
          <X size={16} />
        </button>
      </header>
      <div className="review-queue">
        <div className="review-lanes" role="tablist" aria-label="Review">
          {REVIEW_TABS.map(([value, label]) => (
            <button
              key={value}
              role="tab"
              aria-selected={tab === value}
              disabled={!!opening}
              className={tab === value ? "active" : ""}
              onClick={() => {
                if (tab === value) return;
                resetList();
                onTab(value);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {history && (
          <div
            className="review-history-filters"
            role="group"
            aria-label="History filters"
          >
            <label>
              <input
                type="checkbox"
                checked={ignoreInstrumentals}
                onChange={(event) =>
                  setIgnoreInstrumentals(event.currentTarget.checked)
                }
              />
              Ignore instrumentals
            </label>
            <label>
              <input
                type="checkbox"
                checked={ignoreSelfApproved}
                onChange={(event) =>
                  setIgnoreSelfApproved(event.currentTarget.checked)
                }
              />
              Ignore self-approved
            </label>
          </div>
        )}
        {openError && (
          <p className="review-empty" role="alert">
            {openError}
          </p>
        )}
        {failed && (
          <p className="review-empty" role="alert">
            {failed}
          </p>
        )}
        {!failed && items === null && <p className="review-empty">Loading…</p>}
        {!failed && items && !shownCount && nextOffset === undefined && (
          <p className="review-empty">{emptyMessage}</p>
        )}
        {!!shown?.length && (
          <ul
            className={history ? "review-list review-history" : "review-list"}
          >
            {shown.map((item) => (
              <li
                key={item.id}
                className={!history && ignored[item.id] ? "ignored" : undefined}
              >
                <button
                  disabled={!!opening}
                  aria-busy={opening === item.id}
                  onClick={() => void pick(item)}
                >
                  <ReviewSongRow
                    submission={item}
                    ignored={history ? undefined : ignored[item.id]}
                    lock={history ? undefined : lockOf(item)}
                    showDecision={history}
                  />
                </button>
                {!history && (
                  <button
                    className="review-more"
                    aria-label="More options"
                    aria-haspopup="menu"
                    aria-expanded={menu?.id === item.id}
                    onClick={(event) => {
                      const box = event.currentTarget.getBoundingClientRect();
                      setMenu(
                        menu?.id === item.id
                          ? undefined
                          : {
                              id: item.id,
                              right: window.innerWidth - box.right,
                              top: box.bottom + 4,
                              above: box.top - 4,
                            },
                      );
                    }}
                  >
                    <Ellipsis size={16} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {history &&
          nextOffset !== undefined &&
          !failed &&
          (autoPaging ? (
            <div ref={historyEnd} className="review-empty" role="status">
              Loading more…
            </div>
          ) : (
            <button
              className="review-show-ignored"
              disabled={!!opening}
              onClick={() => {
                setPaging({ quiet: 0, shown: shownCount });
                setOffset(nextOffset);
              }}
            >
              Load older history
            </button>
          ))}
        {hidden > 0 && (
          <button
            className="review-show-ignored"
            onClick={() => setShowIgnored(!showIgnored)}
          >
            {showIgnored ? <EyeOff size={14} /> : <Eye size={14} />}
            {showIgnored ? "Hide ignored" : `Show ${hidden} ignored`}
          </button>
        )}
      </div>
      {menu &&
        createPortal(
          <>
            <div className="popover-dismiss" onClick={closeMenu} />
            <div
              className="song-menu popover review-ignore-menu"
              role="menu"
              aria-label="Submission options"
              style={{ right: menu.right, top: menu.top }}
              ref={(element) => {
                if (!element) return;
                // Opens upwards when there's no room below the row.
                const { height } = element.getBoundingClientRect();
                if (menu.top + height > window.innerHeight - 8)
                  element.style.top = `${Math.max(8, menu.above - height)}px`;
                element.querySelector("button")?.focus();
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") closeMenu();
              }}
            >
              {ignored[menu.id] ? (
                <button role="menuitem" onClick={() => restore(menu.id)}>
                  Stop ignoring
                </button>
              ) : (
                <>
                  <button
                    role="menuitem"
                    onClick={() => ignore(menu.id, "Ignored")}
                  >
                    Ignore
                  </button>
                  <hr />
                  {IGNORE_REASONS.map((reason) => (
                    <button
                      key={reason}
                      role="menuitem"
                      onClick={() => ignore(menu.id, reason)}
                    >
                      {reason}
                    </button>
                  ))}
                </>
              )}
            </div>
          </>,
          document.body,
        )}
    </>
  );
}

function HolderFace({ holder }: { holder: LockHolder }) {
  const [broken, setBroken] = useState(false);
  return (
    <span className="review-holder-face" aria-hidden="true">
      {holder.avatar_url && !broken ? (
        <img src={holder.avatar_url} alt="" onError={() => setBroken(true)} />
      ) : (
        (holder.username || "?").charAt(0).toUpperCase()
      )}
    </span>
  );
}

function ReviewSongRow({
  submission,
  ignored,
  lock,
  showDecision,
}: {
  submission: ReviewSubmission;
  ignored?: IgnoreReason;
  lock?: ReviewLock;
  showDecision: boolean;
}) {
  const row = useRef<HTMLSpanElement>(null);
  const song = useReviewSong(submission, showDecision ? row : undefined);
  const decision = showDecision && decisionLabel(submission.status);
  return (
    <>
      <Cover images={song?.album.images ?? []} className="review-cover" />
      <span className="review-song" ref={row}>
        <strong>
          {showDecision
            ? submission.song_title
            : (song?.name ?? submission.song_title)}
        </strong>
        {song && (
          <span>{song.artists.map((artist) => artist.name).join(", ")}</span>
        )}
        <small>
          {submission.instrumental
            ? "Instrumental"
            : submission.kind === "edit"
              ? "Edit"
              : "New"}{" "}
          · {who(submission)} · {tierName(submission.submitter_tier)} ·{" "}
          {ago(submission.submitted_at)}
          {submission.major_rewrite
            ? " · Major rewrite"
            : submission.light_review
              ? " · Light review"
              : ""}
          {ignored &&
            ` · ${ignored === "Ignored" ? "Ignored" : `Ignored: ${ignored}`}`}
        </small>
        {decision && (
          <small className="review-history-decision">
            {decision}
            {submission.decided_at && ` · ${ago(submission.decided_at)}`}
          </small>
        )}
        {lock && (
          <small className="review-holder">
            <HolderFace holder={lock.user} />
            {holderName(lock.user)} is reviewing
          </small>
        )}
      </span>
    </>
  );
}

/** The right sidebar's review queue, and a picked submission's changes,
 *  comments and decision. */
export function ReviewPanel({
  playing,
  audible,
  provider,
  onPlay,
  onOpen,
  onParse,
  onDecided,
  notify,
  onClose,
}: {
  playing?: Track;
  /** That song is playing, not paused. */
  audible: boolean;
  provider: "spotify" | "youtube_music";
  onPlay: (uri: string, positionMs?: number) => void;
  /** Loads a submission into the TTML Creator. */
  onOpen: (open: ReviewOpen) => void;
  onParse: (ttml: string, durationMs: number) => Promise<Lyrics>;
  /** A decision was made or the queue changed, so waiting counts refresh. */
  onDecided: () => void;
  notify: (message: string, error?: boolean) => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState(remembered.picked);
  const pickedRef = useRef(picked);
  const account = useLyssnaAccountId();
  const [tab, setTab] = useState(remembered.tab);
  const [notice, setNotice] = useState("");
  const editing = useSyncExternalStore(
    reviewEditor.subscribe,
    reviewEditor.draft,
  );
  const opening = useSyncExternalStore(
    reviewEditor.subscribe,
    reviewEditor.request,
  );
  useEffect(() => {
    remembered.tab = tab;
  }, [tab]);
  const panel = useRef<HTMLDivElement>(null);
  const historyScroll = useRef(0);
  useLayoutEffect(() => panel.current?.focus({ preventScroll: true }), []);
  useLayoutEffect(() => {
    if (panel.current)
      panel.current.scrollTop =
        !picked && tab === "history" ? historyScroll.current : 0;
  }, [picked, tab]);
  const pick = (submission?: ReviewSubmission) => {
    pickedRef.current = submission;
    remembered.picked = submission;
    saveOpen(submission?.id);
    setPicked(submission);
  };
  useEffect(() => {
    if (reopenChecked) return;
    reopenChecked = true;
    const id = savedOpen();
    if (!id || pickedRef.current) return;
    reviewSubmission(id).then(
      (submission) => {
        if (submission && !pickedRef.current && panel.current) pick(submission);
      },
      () => {
        saveOpen(undefined);
        if (panel.current) setNotice("Couldn't reopen the last submission.");
      },
    );
  }, []);
  const back = () => {
    const request = reviewEditor.request();
    if (request && request.submission.id === picked?.id)
      reviewEditor.cancel(request);
    pick(undefined);
  };
  return (
    <div
      className="review-panel"
      role="region"
      aria-label="Review"
      ref={panel}
      tabIndex={-1}
    >
      {(!picked || tab === "history") && (
        <div hidden={!!picked}>
          <ReviewQueue
            tab={tab}
            active={!picked}
            onTab={(next) => {
              historyScroll.current = 0;
              setTab(next);
            }}
            onPick={(submission) => {
              if (tab === "history")
                historyScroll.current = panel.current?.scrollTop ?? 0;
              setNotice("");
              pick(submission);
            }}
            onClose={onClose}
            onRefresh={onDecided}
          />
        </div>
      )}
      {picked && account !== undefined && (
        <ReviewDetail
          key={`${account} ${picked.id}`}
          account={account}
          submission={picked}
          playing={playing}
          audible={audible}
          provider={provider}
          editing={editing?.id === picked.id ? editing : undefined}
          opening={opening?.submission.id === picked.id}
          onPlay={onPlay}
          onOpen={onOpen}
          onParse={onParse}
          notify={notify}
          onBack={back}
          onClose={onClose}
          onChanged={onDecided}
          onDecided={(message, approved) => {
            onDecided();
            if (approved) notify(message);
            if (!panel.current) {
              if (remembered.picked?.id === picked.id) {
                remembered.picked = undefined;
                saveOpen(undefined);
              }
              return;
            }
            if (pickedRef.current?.id !== picked.id) return;
            back();
            if (approved) onClose();
            else setNotice(message);
          }}
        />
      )}
      {notice && (
        <p className="review-notice" role="status">
          {notice}
        </p>
      )}
    </div>
  );
}

/** Who is reviewing an open submission, with the button to take it,
 *  take it over or let it go. */
function ReviewLockBar({ view }: { view: ReviewLockView }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), 4000);
    return () => window.clearTimeout(timer);
  }, [armed]);
  const { lock } = view;
  const state = !lock ? "free" : view.ours ? "ours" : "theirs";
  return (
    <div className="review-lock" data-state={state}>
      {lock && <HolderFace holder={lock.user} />}
      <p>
        {!lock
          ? "Nobody is reviewing this right now."
          : view.ours
            ? "You're reviewing this. Other reviewers see it until you go back to the queue or release it."
            : `${holderName(lock.user)} started reviewing this ${ago(lock.taken_at)}.${
                view.canTakeOver
                  ? ""
                  : " An admin has barred your account from taking over reviews."
              }`}
      </p>
      {!lock ? (
        <button disabled={view.busy} onClick={view.take}>
          Review this
        </button>
      ) : view.ours ? (
        <button disabled={view.busy} onClick={view.release}>
          Release
        </button>
      ) : (
        view.canTakeOver && (
          <button
            disabled={view.busy}
            onClick={() => {
              // two clicks, so a takeover is never an accident
              if (!armed) return setArmed(true);
              setArmed(false);
              view.takeOver();
            }}
          >
            {armed ? "Click again to take over" : "Take over"}
          </button>
        )
      )}
      {(view.lost || view.error) && (
        <p className="review-lock-notice" role="alert">
          {view.lost ?? view.error}
        </p>
      )}
    </div>
  );
}

function ReviewDetail({
  account,
  submission,
  playing,
  audible,
  provider,
  editing,
  opening,
  onPlay,
  onOpen,
  onParse,
  notify,
  onBack,
  onClose,
  onChanged,
  onDecided,
}: {
  account: string | null;
  submission: ReviewSubmission;
  playing?: Track;
  audible: boolean;
  provider: "spotify" | "youtube_music";
  editing?: ReviewDraft;
  opening: boolean;
  onPlay: (uri: string, positionMs?: number) => void;
  onOpen: (open: ReviewOpen) => void;
  onParse: (ttml: string, durationMs: number) => Promise<Lyrics>;
  notify: (message: string, error?: boolean) => void;
  onBack: () => void;
  onClose: () => void;
  onChanged: () => void;
  onDecided: (message: string, approved?: boolean) => void;
}) {
  const song = useReviewSong(submission);
  const [resolved, setResolved] = useState<{
    provider: typeof provider;
    playback: ReviewPlayback | null;
  }>();
  const playback = resolved?.provider === provider ? resolved.playback : undefined;
  const uri = playback?.uri;
  const [ttml, setTtml] = useState<string | null>();
  const [preview, setPreview] = useState<Lyrics>();
  const [showPreview, setShowPreview] = useState(false);
  const [diff, setDiff] = useState<DiffRow[] | null>();
  const [kinds, setKinds] = useState<{ kind: EditKind; lines: number }[]>([]);
  const [comments, setComments] = useState<ReviewComment[]>();
  const [commentError, setCommentError] = useState(false);
  const [reviewNotes, setReviewNotes] = useState<ReviewTimelineEvent[]>([]);
  const [sentId, setSentId] = useState<string>();
  const { replyKey, decisionKey } = useMemo(
    () => reviewDraftKeys(submission, account),
    [submission, account],
  );
  const changesRequested = submission.status === "changes_requested";
  const [reply, setReply] = useState(() =>
    readReviewDraftText(replyKey).slice(0, NOTE_LIMIT),
  );
  const currentReply = useRef(reply);
  const updateReply = (text: string) => {
    saveReviewDraftText(replyKey, text);
    currentReply.current = text;
    setReply(text);
  };
  const [sending, setSending] = useState(false);
  const [decisionDraft, setDecisionDraft] = useState(() =>
    readReviewDecisionDraft(decisionKey),
  );
  const currentDecision = useRef(decisionDraft);
  const { grade, note, outcome, reason } = decisionDraft;
  const updateDecision = useCallback(
    (patch: Partial<ReviewDecisionDraft>) => {
      const next = { ...currentDecision.current, ...patch };
      saveReviewDraftText(decisionKey, JSON.stringify(next));
      currentDecision.current = next;
      setDecisionDraft(next);
    },
    [decisionKey],
  );
  const [quoteTooLong, setQuoteTooLong] = useState(false);
  const [busy, setBusy] = useState(false);
  const [decisionError, setDecisionError] = useState("");
  // The version our own corrections made of it, once saved.
  const [corrected, setCorrected] = useState<{
    submission: ReviewSubmission;
    head: string;
  }>();
  const head =
    corrected?.submission === submission
      ? corrected.head
      : submission.head_revision_id;
  const id = submission.id;
  const instrumental = !!submission.instrumental;
  // Our own decision closes the submission too; only someone else's is news.
  const deciding = useRef(false);
  const playingIt = !!uri && playing?.uri === uri;
  const [limit, setLimit] = useState<{
    uri: string;
    limit?: PlaybackLimit | null;
  }>();
  useEffect(() => {
    if (!uri) return;
    if (!uri.startsWith("spotify:")) return setLimit({ uri, limit: null });
    let live = true;
    void playbackLimit(uri).then((limit) => live && setLimit({ uri, limit }));
    return () => {
      live = false;
    };
  }, [uri]);
  // Hearing it settles the matter, whatever the lookup said.
  useEffect(() => {
    if (uri && playingIt && audible) setLimit({ uri, limit: null });
  }, [uri, playingIt, audible]);
  const checked = limit && limit.uri === uri ? limit : undefined;
  const restriction = checked?.limit ? PLAYBACK_LIMITS[checked.limit] : undefined;
  const unclaimed =
    submission.status !== "pending"
      ? undefined
      : playback === null
        ? provider === "youtube_music"
          ? "No matching YouTube Music recording found, so this review isn't claimed."
          : "Couldn't find this song on Spotify, so this review isn't claimed."
        : checked && checked.limit === undefined
          ? "Spotify couldn't confirm that this song plays. Play it to claim this review."
          : restriction && `${restriction} This review isn't claimed.`;
  const lock = useReviewLock(
    id,
    submission.submitter_id,
    submission.status === "pending",
    checked?.limit === null,
    () => {
      if (deciding.current) return;
      notify("Someone else decided this submission, or it was withdrawn.");
      onChanged();
      onBack();
    },
    () =>
      notify(
        `Couldn't release your review of ${submission.song_title}. It frees up on its own soon.`,
        true,
      ),
    () => remembered.picked?.id === id && reviewEditor.draft()?.id === id,
  );
  // Callers pass fresh callbacks each render; the fetches below run once.
  const parse = useRef(onParse);
  parse.current = onParse;
  const tell = useRef(notify);
  tell.current = notify;
  const duration = song?.duration_ms ?? 0;
  useEffect(() => {
    let live = true;
    setResolved(undefined);
    void reviewPlayback(submission, provider).then(
      (playback) => {
        if (live) setResolved({ provider, playback: playback ?? null });
      },
      (error) => {
        if (!live) return;
        setResolved({ provider, playback: null });
        tell.current(String(error), true);
      },
    );
    return () => {
      live = false;
    };
  }, [submission, provider]);
  useEffect(() => {
    let live = true;
    if (submission.head_revision_id && !instrumental)
      revisionTtml(submission.head_revision_id).then(
        (text) => live && setTtml(text),
        (error) => {
          if (!live) return;
          setTtml(null);
          tell.current(String(error), true);
        },
      );
    setCommentError(false);
    setReviewNotes([]);
    const load = async () => {
      const events = await reviewTimeline(id).catch(() => undefined);
      if (!live) return;
      if (events)
        setReviewNotes(
          events.filter(
            (event) => isReviewDecision(event) && event.note?.trim(),
          ),
        );
      const list = events ? timelineComments(events) : await reviewComments(id);
      if (live) setComments(list);
    };
    load().catch(() => live && setCommentError(true));
    return () => {
      live = false;
    };
  }, [submission, id, instrumental]);
  useEffect(() => {
    if (!ttml) return;
    let live = true;
    parse.current(ttml, duration).then(
      (lyrics) => live && setPreview(lyrics),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [ttml, duration]);
  useEffect(() => {
    if (!ttml || submission.kind !== "edit" || !submission.base_revision_id)
      return setDiff(null);
    let live = true;
    const lines = (lyrics: Lyrics) =>
      lyrics.lines
        .filter((line) => !line.background)
        .map((line) => ({ text: line.text, startMs: line.start_ms }));
    revisionTtml(submission.base_revision_id)
      .then((base) =>
        Promise.all([parse.current(base, 0), parse.current(ttml, 0)]),
      )
      .then(
        ([before, after]) => {
          if (!live) return;
          setDiff(diffLines(lines(before), lines(after)));
          setKinds(editKinds(before, after));
        },
        () => live && setDiff(null),
      );
    return () => {
      live = false;
    };
  }, [ttml, submission]);

  const seek = uri
    ? (positionMs: number) =>
        onPlay(uri, Math.max(0, positionMs + (playback?.offsetMs ?? 0)))
    : undefined;
  const canDecide = (instrumental || !!ttml) && lock.free;
  const decide = async (action: ReviewAction, withEdits = false) => {
    if (busy || submission.status !== "pending" || !canDecide) return;
    if (withEdits && (!editing?.changed || editing.uploadBlock)) return;
    setBusy(true);
    deciding.current = true;
    setDecisionError("");
    let saved = false;
    try {
      if (withEdits) await editing?.checkUpload();
      const latest = await reviewSubmission(id);
      if (
        latest.status !== "pending" ||
        latest.head_revision_id !== head ||
        !!latest.instrumental !== instrumental
      ) {
        notify("This submission changed. Open it again from the queue.", true);
        onChanged();
        onBack();
        return;
      }
      let expected = head;
      if (withEdits) {
        expected = await editing!.save();
        saved = true;
        setCorrected({ submission, head: expected });
      }
      await decideReview(id, action, {
        grade: action === "approve" && !instrumental ? grade : undefined,
        reason: action === "reject" ? reason : undefined,
        note: note.trim() || undefined,
        expected_head_revision_id: expected,
      });
      saveReviewDraftText(decisionKey, "", JSON.stringify(decisionDraft));
      reviewEditor.decided(id);
      if (action === "approve") void reviewPublished(submission);
      onDecided(
        action === "approve"
          ? `Approved ${submission.song_title}${withEdits ? " with your corrections" : ""}.`
          : action === "reject"
            ? `Rejected ${submission.song_title}.`
            : `Asked for changes to ${submission.song_title}.`,
        action === "approve",
      );
    } catch (error) {
      deciding.current = false;
      const message = saved
        ? `Your corrections are saved. Approve to publish them. ${error}`
        : String(error);
      setDecisionError(message);
      notify(message, true);
    } finally {
      setBusy(false);
    }
  };
  const send = async () => {
    const sent = currentReply.current;
    const body = sent.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const comment = await addReviewComment(id, body);
      setComments((list) => [...(list ?? []), comment]);
      setSentId(comment.id);
      saveReviewDraftText(replyKey, "", sent);
      if (currentReply.current === sent) {
        currentReply.current = "";
        setReply("");
      }
    } catch (error) {
      notify(String(error), true);
    } finally {
      setSending(false);
    }
  };
  const changed = diff?.filter((row) => row.kind !== "same" || row.retimed);
  const noteField = useRef<HTMLTextAreaElement>(null);
  const canQuote =
    submission.status === "pending" && !busy && !instrumental && lock.free;
  // Right-clicking a line or word in the lyrics quotes it into the note.
  useLayoutEffect(() => {
    if (!canQuote || !uri || !ttml) return;
    return reviewEditor.registerQuoteContext({
      uri,
      comment(quote) {
        const field = noteField.current;
        if (!field) return;
        const previous = field.value;
        const separator = previous && !previous.endsWith("\n") ? "\n" : "";
        const canonical = {
          ...quote,
          startsMs: quote.startsMs.map((ms) =>
            ms === undefined
              ? undefined
              : Math.max(0, ms - (playback?.offsetMs ?? 0)),
          ),
        };
        const next = `${previous}${separator}${formatReviewQuote(canonical)}
`;
        const tooLong = next.length > NOTE_LIMIT;
        setQuoteTooLong(tooLong);
        if (!tooLong) updateDecision({ note: next });
        window.requestAnimationFrame(() => {
          if (!field.isConnected) return;
          field.focus();
          if (!tooLong) field.setSelectionRange(next.length, next.length);
        });
      },
    });
  }, [canQuote, uri, ttml, playback?.offsetMs]);
  // Lines drag into the decision note as quotes.
  const quoteDrag = (text: string, startMs?: number) => {
    if (submission.status !== "pending" || busy || !text.trim())
      return {};
    return {
      draggable: true,
      title: "Drag into the decision note to quote",
      onDragStart(event: DragEvent<HTMLLIElement>) {
        event.dataTransfer.setData(
          QUOTE_TYPE,
          formatReviewQuote({ text, startsMs: [startMs] }),
        );
        event.dataTransfer.effectAllowed = "copy";
      },
    };
  };
  const dropQuote = (event: DragEvent<HTMLTextAreaElement>) => {
    delete event.currentTarget.dataset.quoteOver;
    const quote = event.dataTransfer.getData(QUOTE_TYPE);
    if (!quote) return;
    event.preventDefault();
    event.stopPropagation();
    const separator = note && !note.endsWith("\n") ? "\n" : "";
    const next = note + separator + quote;
    setQuoteTooLong(next.length > NOTE_LIMIT);
    if (next.length <= NOTE_LIMIT) updateDecision({ note: next });
    event.currentTarget.focus({ preventScroll: true });
  };

  return (
    <div className="review-detail">
      <header className="review-head">
        <button
          className="review-icon"
          disabled={busy}
          onClick={onBack}
          aria-label="Back to the queue"
        >
          <ArrowLeft size={16} />
        </button>
        <Cover images={song?.album.images ?? []} className="review-cover" />
        <h3 onMouseEnter={clippedTitle}>{submission.song_title}</h3>
        <button
          className="review-icon"
          onClick={onClose}
          aria-label="Close review"
        >
          <X size={16} />
        </button>
      </header>
      <p className="review-meta">
        {instrumental
          ? "Marked instrumental"
          : submission.kind === "edit"
            ? "Edit"
            : "New lyrics"}{" "}
        by{" "}
        {submission.submitter_name ? (
          <ProfileName user={submission.submitter_name}>
            {who(submission)}
          </ProfileName>
        ) : (
          who(submission)
        )}{" "}
        · {tierName(submission.submitter_tier)} · {ago(submission.submitted_at)}
      </p>
      {submission.status === "pending" && <ReviewLockBar view={lock} />}
      <div className="review-buttons">
        <button
          disabled={
            !uri ||
            !!restriction ||
            opening ||
            busy ||
            (!instrumental &&
              !!submission.head_revision_id &&
              ttml === undefined)
          }
          title={
            restriction ??
            (playback === null
              ? provider === "youtube_music"
                ? "No matching YouTube Music recording found"
                : "No Spotify link for this song"
              : undefined)
          }
          onClick={() => {
            if (!playback) return;
            // Playing a submission opens it, unless it already is open.
            if (ttml && !editing && !instrumental) {
              onOpen({ submission, ...playback, ttml });
              // Opening only starts a song that isn't loaded already.
              if (playingIt) onPlay(playback.uri);
            } else onPlay(playback.uri);
          }}
        >
          <Play size={14} />
          {playingIt
            ? "Playing"
            : playback === undefined
              ? "Finding song…"
              : "Play song"}
        </button>
        {!instrumental && (
          <button
            disabled={!uri || !ttml || !!editing || opening || busy}
            onClick={() =>
              playback && ttml && onOpen({ submission, ...playback, ttml })
            }
          >
            <SquarePen size={14} />{" "}
            {opening
              ? "Opening…"
              : editing
                ? "Opened in editor"
                : "Open in editor"}
          </button>
        )}
      </div>
      {unclaimed && !lock.ours ? (
        <p className="review-empty" role="status">
          {unclaimed}
        </p>
      ) : (
        (restriction ||
          (provider === "youtube_music" && playback === null)) && (
          <p className="review-empty">
            {restriction ?? "No matching YouTube Music recording found."}
          </p>
        )
      )}
      {instrumental && (
        <p className="review-instrumental">
          No lyrics sent. The submitter says this song is instrumental. Play it
          and approve if nobody sings in it.
        </p>
      )}
      {(preview || changesRequested) && (
        <section className="review-section">
          <div className="review-buttons review-preview-actions">
            {preview && (
              <button
                aria-expanded={showPreview}
                onClick={() => setShowPreview(!showPreview)}
              >
                {showPreview
                  ? "Hide submitted lyrics"
                  : "Show submitted lyrics"}
              </button>
            )}
            {changesRequested && (
              <span
                className="review-decision-label"
                data-decision={submission.status}
                title={
                  submission.decided_at ? ago(submission.decided_at) : undefined
                }
              >
                {decisionLabel(submission.status)}
              </span>
            )}
          </div>
          {preview && showPreview && (
            <ol className="review-diff review-lyrics">
              {preview.lines
                .filter((line) => !line.background)
                .map((line, index) => (
                  <li
                    key={index}
                    {...quoteDrag(
                      line.text,
                      preview.synced ? line.start_ms : undefined,
                    )}
                  >
                    {line.text || "(empty line)"}
                  </li>
                ))}
            </ol>
          )}
        </section>
      )}
      {submission.kind === "edit" && !instrumental && (
        <section className="review-section">
          <h4>Changes</h4>
          {!!kinds.length && (
            <ul className="review-kinds">
              {kinds.map(({ kind, lines }) => (
                <li key={kind}>
                  {kind}{" "}
                  <span>
                    {lines} {lines === 1 ? "line" : "lines"}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {diff === undefined ? (
            <p className="review-empty">Comparing…</p>
          ) : diff === null ? (
            <p className="review-empty">
              Couldn't compare with the live lyrics.
            </p>
          ) : !changed?.length ? (
            !kinds.length && (
              <p className="review-empty">
                No line changes; only song details differ.
              </p>
            )
          ) : (
            <ol className="review-diff">
              {diff.map((row, index) =>
                row.kind === "same" && !row.retimed ? null : (
                  <li
                    key={index}
                    data-kind={row.kind === "same" ? "retimed" : row.kind}
                    {...quoteDrag(row.text)}
                  >
                    {row.text || "(empty line)"}
                  </li>
                ),
              )}
            </ol>
          )}
        </section>
      )}
      <section className="review-section">
        <h4>Conversation</h4>
        <ReviewThread
          comments={comments}
          notes={reviewNotes}
          submission={submission}
          failed={commentError}
          sentId={sentId}
          seek={seek}
        />
        <div className="review-reply">
          <input
            value={reply}
            placeholder="Comment to the submitter"
            aria-label="Comment"
            maxLength={2000}
            onChange={(event) => updateReply(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && void send()}
          />
          <button
            onClick={() => void send()}
            disabled={!reply.trim() || sending}
          >
            Send
          </button>
        </div>
      </section>
      {changesRequested ? null : submission.status !== "pending" ? (
        <section className="review-section">
          <h4>{decisionLabel(submission.status) ?? "Review closed"}</h4>
          {submission.decided_at && (
            <p className="review-meta">{ago(submission.decided_at)}</p>
          )}
        </section>
      ) : (
        <section
          className="review-section review-decide"
          data-outcome={outcome}
        >
          <h4>Decision</h4>
          {decisionError && (
            <p className="review-empty" role="alert">
              {decisionError}
            </p>
          )}
          <div
            className="review-outcomes"
            role="radiogroup"
            aria-label="Decision"
          >
            {(
              [
                ["approve", "Approve", CircleCheck],
                ["request-changes", "Changes", MessageSquareWarning],
                ["reject", "Reject", CircleX],
              ] as const
            ).map(([value, label, Icon]) => (
              <button
                key={value}
                role="radio"
                aria-checked={outcome === value}
                disabled={busy}
                data-outcome={value}
                onClick={() => updateDecision({ outcome: value })}
              >
                <Icon size={15} /> {label}
              </button>
            ))}
          </div>
          {outcome === "approve" && !instrumental && (
            <>
              <small className="review-label">Quality</small>
              <div
                className="review-choice"
                role="radiogroup"
                aria-label="Quality"
              >
                {GRADES.map(([value, label]) => (
                  <button
                    key={value}
                    role="radio"
                    aria-checked={grade === value}
                    disabled={busy}
                    className={grade === value ? "active" : ""}
                    onClick={() => updateDecision({ grade: value })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </>
          )}
          {outcome === "reject" && (
            <>
              <small className="review-label">Reason</small>
              <div
                className="review-choice"
                role="radiogroup"
                aria-label="Reject reason"
              >
                {REJECT_REASONS.map(([value, label]) => (
                  <button
                    key={value}
                    role="radio"
                    aria-checked={reason === value}
                    disabled={busy}
                    className={reason === value ? "active" : ""}
                    onClick={() => updateDecision({ reason: value })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </>
          )}
          <textarea
            ref={noteField}
            value={note}
            placeholder={
              outcome === "request-changes"
                ? "What should the submitter change?"
                : "Note for the submitter (optional)"
            }
            aria-label="Decision note"
            maxLength={NOTE_LIMIT}
            onChange={(event) => {
              updateDecision({ note: event.target.value });
              setQuoteTooLong(false);
            }}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes(QUOTE_TYPE)) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "copy";
              event.currentTarget.dataset.quoteOver = "";
            }}
            onDragLeave={(event) => {
              delete event.currentTarget.dataset.quoteOver;
            }}
            onDrop={dropQuote}
          />
          {quoteTooLong && (
            <p className="review-empty" role="alert">
              This quote would go over the 2,000-character note limit.
            </p>
          )}
          <div className="review-buttons">
            {outcome === "approve" ? (
              <>
                <button
                  className="review-confirm"
                  disabled={busy || !canDecide || !!editing?.edited}
                  title={
                    !lock.free
                      ? "Take over the review to decide"
                      : editing?.edited
                        ? "You corrected this in the editor. Use Fix and approve, or reset to the submitted lyrics to approve them as they are"
                        : undefined
                  }
                  onClick={() => void decide("approve")}
                >
                  <CircleCheck size={14} />{" "}
                  {instrumental ? "Approve as instrumental" : "Approve"}
                </button>
                {!instrumental && (
                  <button
                    disabled={
                      busy || !canDecide || !editing?.changed || !!editing.uploadBlock
                    }
                    title={
                      editing?.uploadBlock ??
                      (editing?.changed
                        ? "Save your corrections to this submission, then approve it"
                        : "Open it in the editor and make corrections first")
                    }
                    onClick={() => void decide("approve", true)}
                  >
                    <SquarePen size={14} /> Fix and approve
                  </button>
                )}
              </>
            ) : outcome === "request-changes" ? (
              <button
                className="review-confirm"
                disabled={busy || !canDecide || !note.trim()}
                title={
                  note.trim() ? undefined : "Write a note saying what to change"
                }
                onClick={() => void decide("request-changes")}
              >
                <MessageSquareWarning size={14} /> Ask for changes
              </button>
            ) : (
              <button
                className="review-confirm"
                disabled={busy || !canDecide}
                onClick={() => void decide("reject")}
              >
                <CircleX size={14} /> Reject
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
