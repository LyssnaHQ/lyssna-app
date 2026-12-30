import { syncApproved } from "./lyssna-playlists";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
} from "react";
import {
  CircleCheck,
  CircleX,
  ExternalLink,
  MessageSquareWarning,
  Play,
  RefreshCw,
  SquarePen,
  X,
} from "lucide-react";
import type { Lyrics, Track } from "./types";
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
  prepareSong,
  reviewComments,
  reviewPlayback,
  reviewPublished,
  reviewSubmission,
  revisionTtml,
  reviewTimeline,
  reviewVersions,
  restoreReviewLine,
  tierName,
  timelineComments,
  type DiffRow,
  type EditKind,
  type PlaybackLimit,
  type ReviewAction,
  type ReviewComment,
  type ReviewPlayback,
  type ReviewSubmission,
  type ReviewTimelineEvent,
  type ReviewVersion,
} from "./review-api";
import {
  reviewEditor,
  type ReviewDraft,
  type ReviewOpen,
} from "./review-editor";
import { hasUnsentCorrections } from "./review-corrections";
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
import { holderName, useReviewLock, type ReviewLockView } from "./review-lock";
import {
  ago,
  HolderFace,
  PublicQueue,
  ReviewHistory,
  ReviewQueue,
  useReviewSong,
  who,
} from "./review-queue";
import { ReviewVersions, VersionMenu } from "./review-versions";
import { EmojiField } from "./emoji-field";
import { ReplyBox } from "./reply-box";
import { openSubmissionSite, SubmissionHead } from "./submission-head";
import { SyncFeedback } from "./sync-feedback";
import { WantedSongs } from "./wanted-songs";
import type { ReleaseMenu } from "./whats-new-panel";
import "./review-panel.css";

type SidebarTab = "queue" | "wanted" | "syncs" | "history";
const TABS: [SidebarTab, string][] = [
  ["queue", "Queue"],
  ["wanted", "Wanted"],
  ["syncs", "Your syncs"],
  ["history", "History"],
];
const TAB_KEY = "lyssna:sidebar-tab";
function saveTab(tab: SidebarTab) {
  try {
    localStorage.setItem(TAB_KEY, tab);
  } catch {
    // Kept while Lyssna stays open.
  }
}
function savedTab() {
  try {
    const saved = localStorage.getItem(TAB_KEY);
    return TABS.find(([tab]) => tab === saved)?.[0];
  } catch {
    return undefined;
  }
}
// Switching the sidebar to Now Playing or the queue keeps the open review.
const remembered: { picked?: ReviewSubmission } = {};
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
// This account's own submission left open in Your syncs.
const FEEDBACK_KEY = "lyssna:feedback-open";
function savedFeedback(): { account?: string; id?: string } {
  try {
    return JSON.parse(localStorage.getItem(FEEDBACK_KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
}
function saveFeedback(account?: string | null, id?: string) {
  try {
    if (account && id)
      localStorage.setItem(FEEDBACK_KEY, JSON.stringify({ account, id }));
    else localStorage.removeItem(FEEDBACK_KEY);
  } catch {
    // It reopens only while the sidebar stays open.
  }
}

const PLAYBACK_LIMITS: Record<PlaybackLimit, string> = {
  explicit: "Your Spotify account's explicit content filter blocks this song.",
  region: "This recording isn't on Spotify in your region.",
  account: "Spotify can't play this recording on your account.",
};
const QUOTE_TYPE = "application/x-lyssna-review-quote";

/** Everything Lyssna's community does with lyrics: what waits for review,
 *  songs that need them, this account's own syncs and past decisions. */
export function ReviewPanel({
  reviewer,
  waiting,
  unread,
  playing,
  audible,
  provider,
  onPlay,
  onOpen,
  onNavigate,
  onMenu,
  onParse,
  onDecided,
  notify,
  onClose,
}: {
  /** This account decides submissions. */
  reviewer: boolean;
  /** Submissions waiting for a reviewer. */
  waiting: number;
  /** Unread Lyssna notifications. */
  unread: number;
  playing?: Track;
  /** That song is playing, not paused. */
  audible: boolean;
  provider: "spotify" | "youtube_music";
  onPlay: (uri: string, positionMs?: number) => void;
  /** Loads a submission into the TTML Creator. */
  onOpen: (open: ReviewOpen) => void;
  /** Opens an album or artist page. */
  onNavigate: (route: string) => void;
  onMenu: ReleaseMenu;
  onParse: (ttml: string, durationMs: number) => Promise<Lyrics>;
  /** A decision was made or the queue changed, so waiting counts refresh. */
  onDecided: () => void;
  /** `lively` celebrates good news and shakes bad news. */
  notify: (message: string, error?: boolean, lively?: boolean) => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState(
    reviewer ? remembered.picked : undefined,
  );
  const pickedRef = useRef(picked);
  const account = useLyssnaAccountId();
  const [chosen, setChosen] = useState(savedTab);
  const tab =
    chosen && (reviewer || chosen !== "history")
      ? chosen
      : reviewer
        ? "queue"
        : "syncs";
  const [feedback, setFeedback] = useState<string>();
  const reopened = useRef(false);
  useEffect(() => {
    if (!account || reopened.current) return;
    reopened.current = true;
    const saved = savedFeedback();
    if (tab === "syncs" && saved.account === account && saved.id)
      setFeedback((open) => open ?? saved.id);
  }, [account]);
  const [revision, setRevision] = useState(0);
  const refresh = () => {
    setRevision((count) => count + 1);
    onDecided();
  };
  const [notice, setNotice] = useState("");
  const editing = useSyncExternalStore(
    reviewEditor.subscribe,
    reviewEditor.draft,
  );
  const opening = useSyncExternalStore(
    reviewEditor.subscribe,
    reviewEditor.request,
  );
  const panel = useRef<HTMLDivElement>(null);
  const listScroll = useRef(0);
  useLayoutEffect(() => panel.current?.focus({ preventScroll: true }), []);
  useLayoutEffect(() => {
    if (panel.current)
      panel.current.scrollTop = !picked && !feedback ? listScroll.current : 0;
  }, [picked?.id, feedback, tab]);
  const keepScroll = () => {
    if (!pickedRef.current && !feedback)
      listScroll.current = panel.current?.scrollTop ?? 0;
  };
  const pick = (submission?: ReviewSubmission) => {
    if (submission) keepScroll();
    pickedRef.current = submission;
    remembered.picked = submission;
    saveOpen(submission?.id);
    setPicked(submission);
  };
  const review = (submission: ReviewSubmission) => {
    setNotice("");
    pick(submission);
  };
  useEffect(() => {
    if (reopenChecked || !reviewer) return;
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
  const listing = !picked && !feedback;
  // A tab opened once stays loaded behind the others.
  const [visited, setVisited] = useState<SidebarTab[]>([]);
  if (!visited.includes(tab)) setVisited([...visited, tab]);
  const shows = (value: SidebarTab) => listing && tab === value;
  return (
    <div
      className="review-panel"
      role="region"
      aria-label="Lyssna"
      ref={panel}
      tabIndex={-1}
    >
      {listing && (
        <>
          <header className="review-head">
            <h3>Lyssna</h3>
            <button
              type="button"
              className="review-icon"
              title="Refresh"
              aria-label="Refresh Lyssna"
              onClick={refresh}
            >
              <RefreshCw size={15} />
            </button>
            <button
              type="button"
              className="review-icon"
              title="Close"
              aria-label="Close Lyssna"
              onClick={onClose}
            >
              <X size={17} />
            </button>
          </header>
          <div
            className="review-lanes sidebar-tabs"
            role="tablist"
            aria-label="Lyssna"
          >
            {TABS.map(([value, label]) => {
              if (value === "history" && !reviewer) return null;
              const count =
                value === "queue" ? waiting : value === "syncs" ? unread : 0;
              return (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={tab === value}
                  className={tab === value ? "active" : ""}
                  onClick={() => {
                    listScroll.current = 0;
                    setNotice("");
                    setChosen(value);
                    saveTab(value);
                  }}
                >
                  <span>{label}</span>
                  {count > 0 && (
                    <small>
                      <span data-count={count}>
                        {count > 99 ? "99+" : count}
                      </span>
                    </small>
                  )}
                </button>
              );
            })}
          </div>
        </>
      )}
      {notice && (
        <p className="review-notice" role="status">
          {notice}
        </p>
      )}
      {visited.includes("queue") &&
        (reviewer ? (
          <ReviewQueue
            active={shows("queue")}
            account={account}
            revision={revision}
            onPick={review}
            onChanged={onDecided}
          />
        ) : (
          <PublicQueue
            active={shows("queue")}
            revision={revision}
            onPlay={onPlay}
            onOpen={onNavigate}
          />
        ))}
      {visited.includes("wanted") && (
        <WantedSongs
          active={shows("wanted")}
          revision={revision}
          onPlay={onPlay}
          onOpen={onNavigate}
        />
      )}
      {visited.includes("syncs") && (
        <SyncFeedback
          active={!picked && tab === "syncs"}
          revision={revision}
          detailId={feedback}
          onDetail={(id) => {
            if (id) keepScroll();
            reopened.current = true;
            saveFeedback(account, id);
            setFeedback(id);
          }}
          onPlay={onPlay}
          onEdit={onOpen}
          onOpen={onNavigate}
          onMenu={onMenu}
          onReview={review}
          onClose={onClose}
        />
      )}
      {reviewer && visited.includes("history") && (
        <ReviewHistory
          active={shows("history")}
          account={account}
          revision={revision}
          onPick={review}
        />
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
          backLabel={
            tab === "queue"
              ? "Back to the queue"
              : tab === "history"
                ? "Back to history"
                : "Back"
          }
          onPlay={onPlay}
          onOpen={onOpen}
          onNavigate={onNavigate}
          onMenu={onMenu}
          onParse={onParse}
          notify={notify}
          onBack={back}
          onClose={onClose}
          onChanged={refresh}
          onRevision={(updated) => {
            if (pickedRef.current?.id === updated.id) pick(updated);
            refresh();
          }}
          onDecided={(message, approved) => {
            refresh();
            if (approved) notify(message, false, true);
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
  const barred = !!lock && !view.ours && !view.canTakeOver;
  return (
    <div className="review-lock" data-state={state}>
      {lock && <HolderFace holder={lock.user} />}
      <p
        className="review-lock-text"
        title={
          view.ours
            ? "Other reviewers see this until you go back to the queue or release it."
            : undefined
        }
      >
        {!lock ? (
          <span>Nobody's reviewing this</span>
        ) : view.ours ? (
          <span>You're reviewing this</span>
        ) : (
          <>
            <span title={holderName(lock.user)}>{holderName(lock.user)}</span>
            <small>started {ago(lock.taken_at)}</small>
          </>
        )}
      </p>
      {!lock ? (
        <button disabled={view.busy} onClick={view.take}>
          <span>Review this</span>
        </button>
      ) : view.ours ? (
        <button disabled={view.busy} onClick={view.release}>
          <span>Release</span>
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
            <span>{armed ? "Click again to take over" : "Take over"}</span>
          </button>
        )
      )}
      {barred && (
        <p className="review-lock-note">
          An admin has barred your account from taking over reviews.
        </p>
      )}
      {(view.lost || view.error) && (
        <p className="review-lock-note review-lock-notice" role="alert">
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
  backLabel,
  onPlay,
  onOpen,
  onNavigate,
  onMenu,
  onParse,
  notify,
  onBack,
  onClose,
  onChanged,
  onRevision,
  onDecided,
}: {
  account: string | null;
  submission: ReviewSubmission;
  playing?: Track;
  audible: boolean;
  provider: "spotify" | "youtube_music";
  editing?: ReviewDraft;
  opening: boolean;
  backLabel: string;
  onPlay: (uri: string, positionMs?: number) => void;
  onOpen: (open: ReviewOpen) => void;
  onNavigate: (route: string) => void;
  onMenu: ReleaseMenu;
  onParse: (ttml: string, durationMs: number) => Promise<Lyrics>;
  notify: (message: string, error?: boolean, lively?: boolean) => void;
  onBack: () => void;
  onClose: () => void;
  onChanged: () => void;
  /** It has a newer version now. */
  onRevision: (submission: ReviewSubmission) => void;
  onDecided: (message: string, approved?: boolean) => void;
}) {
  const song = useReviewSong(submission);
  const [resolved, setResolved] = useState<{
    provider: typeof provider;
    playback: ReviewPlayback | null;
  }>();
  const playback =
    resolved?.provider === provider ? resolved.playback : undefined;
  const uri = playback?.uri;
  const [ttml, setTtml] = useState<string | null>();
  const [ttmlHead, setTtmlHead] = useState<string>();
  const [preview, setPreview] = useState<Lyrics>();
  const [showPreview, setShowPreview] = useState(false);
  const [diff, setDiff] = useState<DiffRow[] | null>();
  const [kinds, setKinds] = useState<{ kind: EditKind; lines: number }[]>([]);
  const [comments, setComments] = useState<ReviewComment[]>();
  const [commentError, setCommentError] = useState(false);
  const [reviewNotes, setReviewNotes] = useState<ReviewTimelineEvent[]>([]);
  const [versions, setVersions] = useState<ReviewVersion[]>([]);
  const [compared, setCompared] = useState<string>();
  const [sentId, setSentId] = useState<string>();
  const { replyKey, decisionKey } = useMemo(
    () => reviewDraftKeys(submission, account),
    [submission, account],
  );
  const [reply, setReply] = useState(() =>
    readReviewDraftText(replyKey).slice(0, NOTE_LIMIT),
  );
  const currentReply = useRef(reply);
  const draftTimers = useRef(new Map<string, { timer: number; value: string }>());
  const scheduleDraftSave = useCallback((key: string, value: string) => {
    const existing = draftTimers.current.get(key);
    if (existing) window.clearTimeout(existing.timer);
    const timer = window.setTimeout(() => {
      draftTimers.current.delete(key);
      saveReviewDraftText(key, value);
    }, 250);
    draftTimers.current.set(key, { timer, value });
  }, []);
  useEffect(() => {
    const map = draftTimers.current;
    return () => {
      for (const [key, entry] of map) {
        window.clearTimeout(entry.timer);
        saveReviewDraftText(key, entry.value);
      }
      map.clear();
    };
  }, []);
  const updateReply = (text: string) => {
    scheduleDraftSave(replyKey, text);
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
      scheduleDraftSave(decisionKey, JSON.stringify(next));
      currentDecision.current = next;
      setDecisionDraft(next);
    },
    [decisionKey, scheduleDraftSave],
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
  const restriction = checked?.limit
    ? PLAYBACK_LIMITS[checked.limit]
    : undefined;
  const prepare =
    submission.status === "pending" &&
    checked?.limit === null &&
    !playingIt &&
    uri?.startsWith("spotify:")
      ? uri
      : undefined;
  useEffect(() => {
    if (prepare) void prepareSong(prepare);
  }, [prepare]);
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
  }, [id, provider]);
  const headRevisionId = submission.head_revision_id;
  const baseRevisionId = submission.base_revision_id;
  const submissionKind = submission.kind;
  useEffect(() => {
    let live = true;
    if (headRevisionId && !instrumental)
      revisionTtml(headRevisionId).then(
        (text) => {
          if (!live) return;
          setTtml(text);
          setTtmlHead(headRevisionId);
        },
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
      if (events) setVersions(reviewVersions(events));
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
  }, [headRevisionId, id, instrumental]);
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
    if (!ttml || submissionKind !== "edit" || !baseRevisionId)
      return setDiff(null);
    if (!preview) return;
    let live = true;
    const lines = (lyrics: Lyrics) =>
      lyrics.lines
        .filter((line) => !line.background)
        .map((line) => ({ text: line.text, startMs: line.start_ms }));
    revisionTtml(baseRevisionId)
      .then((base) => parse.current(base, 0))
      .then(
        (before) => {
          if (!live) return;
          setDiff(diffLines(lines(before), lines(preview)));
          setKinds(editKinds(before, preview));
        },
        () => live && setDiff(null),
      );
    return () => {
      live = false;
    };
  }, [ttml, preview, submissionKind, baseRevisionId]);

  const seek = uri
    ? (positionMs: number) =>
        onPlay(uri, Math.max(0, positionMs + (playback?.offsetMs ?? 0)))
    : undefined;
  const restoreBlocked =
    submission.status !== "pending"
      ? "This submission isn't waiting for review."
      : !lock.ours
        ? "Press “Review this” to restore lines."
        : editing || opening || head !== submission.head_revision_id
          ? "Close this sync in the TTML Creator to restore lines."
          : undefined;
  const [unsent, setUnsent] = useState(false);
  useEffect(() => {
    const check = () =>
      setUnsent(!editing && !!uri && hasUnsentCorrections(uri, id, head));
    check();
    // The editor saves its draft up to 400ms after the last change.
    const timer = window.setTimeout(check, 600);
    return () => window.clearTimeout(timer);
  }, [editing, uri, id, head]);
  const canDecide = (instrumental || !!ttml) && lock.free;
  const decide = async (action: ReviewAction, withEdits = false) => {
    if (busy || submission.status !== "pending" || !canDecide) return;
    if (withEdits && (!editing?.changed || editing.uploadBlock)) return;
    if (
      action === "approve" &&
      !editing &&
      uri &&
      hasUnsentCorrections(uri, id, head)
    ) {
      setUnsent(true);
      return;
    }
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
      if (action === "approve") {
        void reviewPublished(submission, expected);
        syncApproved();
      }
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
      notify(message, true, true);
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
      notify(String(error), true, true);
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
    if (submission.status !== "pending" || busy || !text.trim()) return {};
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
      <SubmissionHead
        id={id}
        title={submission.song_title}
        track={song}
        back={backLabel}
        disabled={busy}
        siteLink={false}
        onBack={onBack}
        onClose={onClose}
        onOpen={onNavigate}
        onMenu={(track, x, y) => onMenu({ track }, x, y)}
      >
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
          · {tierName(submission.submitter_tier)} ·{" "}
          {ago(submission.submitted_at)}
          {submission.client?.kind === "web"
            ? " via lyssna.org"
            : submission.client?.kind === "app" &&
              submission.client.name &&
              ` via ${submission.client.name}`}
          {playback?.matched && (
            <>
              <br />
              Matched on Spotify by ISRC {playback.isrc}
            </>
          )}
        </p>
        {decisionLabel(submission.status) && (
          <p className="submission-status" data-decision={submission.status}>
            {[
              decisionLabel(submission.status),
              GRADES.find(([grade]) => grade === submission.quality_grade)?.[1],
              submission.decided_at && ago(submission.decided_at),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        )}
      </SubmissionHead>
      {submission.status === "pending" && <ReviewLockBar view={lock} />}
      <div className="review-buttons review-actions">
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
          <Play size={15} />
          <span>
            {playingIt
              ? "Playing"
              : playback === undefined
                ? "Finding song…"
                : "Play song"}
          </span>
        </button>
        {!instrumental && (
          <button
            disabled={!uri || !ttml || !!editing || opening || busy}
            onClick={() =>
              playback && ttml && onOpen({ submission, ...playback, ttml })
            }
          >
            <SquarePen size={15} />{" "}
            <span>
              {opening
                ? "Opening…"
                : editing
                  ? "Opened in editor"
                  : "Open in editor"}
            </span>
          </button>
        )}
        <button onClick={() => openSubmissionSite(id)}>
          <ExternalLink size={15} />
          <span>Open on site</span>
        </button>
        {!instrumental &&
          versions.length + (submission.base_revision_id ? 1 : 0) > 1 && (
            <VersionMenu
              versions={versions}
              head={submission.head_revision_id}
              original={submission.base_revision_id}
              chosen={compared ?? submission.head_revision_id}
              onChoose={setCompared}
            />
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
      {preview && (
        <section className="review-section">
          <div className="review-buttons review-preview-actions">
            <button
              aria-expanded={showPreview}
              onClick={() => setShowPreview(!showPreview)}
            >
              <span>
                {showPreview
                  ? "Hide submitted lyrics"
                  : "Show submitted lyrics"}
              </span>
            </button>
          </div>
          {showPreview && (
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
      {!!ttml &&
        !instrumental &&
        compared &&
        compared !== submission.head_revision_id && (
          <ReviewVersions
            chosen={compared}
            name={
              compared === submission.base_revision_id
                ? "the original"
                : `v${versions.find((version) => version.revision_id === compared)?.version ?? "?"}`
            }
            ttml={ttml}
            loading={ttmlHead !== submission.head_revision_id}
            blocked={restoreBlocked}
            onRestore={async (from, line) => {
              const updated = {
                ...submission,
                ...(await restoreReviewLine(submission, from, line)),
              };
              const next = reviewDraftKeys(updated, account).decisionKey;
              if (next !== decisionKey) {
                saveReviewDraftText(
                  next,
                  JSON.stringify(currentDecision.current),
                );
                saveReviewDraftText(decisionKey, "");
              }
              onRevision(updated);
            }}
          />
        )}
      <section className="review-section">
        <h4>Conversation</h4>
        <ReviewThread
          comments={comments}
          notes={reviewNotes}
          versions={versions}
          submission={submission}
          failed={commentError}
          sentId={sentId}
          seek={seek}
        />
        <ReplyBox
          label="Comment"
          placeholder="Comment to the submitter"
          value={reply}
          sending={sending}
          onChange={updateReply}
          onSend={() => void send()}
        />
      </section>
      {submission.status === "pending" && (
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
                <Icon size={15} /> <span>{label}</span>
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
                    <span>{label}</span>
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
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </>
          )}
          <EmojiField
            fieldRef={noteField}
            value={note}
            placeholder={
              outcome === "request-changes"
                ? "What should the submitter change?"
                : "Note for the submitter (optional)"
            }
            aria-label="Decision note"
            maxLength={NOTE_LIMIT}
            onText={(note) => {
              updateDecision({ note });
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
          {outcome === "approve" && unsent && (
            <p className="review-empty" role="alert">
              Your corrections haven't been sent. Open this sync in the editor,
              then use Fix and approve.
            </p>
          )}
          <div className="review-buttons">
            {outcome === "approve" ? (
              <>
                <button
                  className="review-confirm"
                  disabled={busy || !canDecide || !!editing?.edited || unsent}
                  title={
                    !lock.free
                      ? "Take over the review to decide"
                      : editing?.edited
                        ? "You corrected this in the editor. Use Fix and approve, or reset to the submitted lyrics to approve them as they are"
                        : unsent
                          ? "Open it in the editor to send or reset your corrections"
                          : undefined
                  }
                  onClick={() => void decide("approve")}
                >
                  <CircleCheck size={14} />{" "}
                  <span>
                    {instrumental ? "Approve as instrumental" : "Approve"}
                  </span>
                </button>
                {!instrumental && (
                  <button
                    disabled={
                      busy ||
                      !canDecide ||
                      !editing?.changed ||
                      !!editing.uploadBlock
                    }
                    title={
                      editing?.uploadBlock ??
                      (editing?.changed
                        ? "Save your corrections to this submission, then approve it"
                        : "Open it in the editor and make corrections first")
                    }
                    onClick={() => void decide("approve", true)}
                  >
                    <SquarePen size={14} /> <span>Fix and approve</span>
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
                <MessageSquareWarning size={14} /> <span>Ask for changes</span>
              </button>
            ) : (
              <button
                className="review-confirm"
                disabled={busy || !canDecide}
                onClick={() => void decide("reject")}
              >
                <CircleX size={14} /> <span>Reject</span>
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
