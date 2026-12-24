import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Check, CheckCheck, Play, SquarePen } from "lucide-react";
import { actingAs, useActingAs } from "./acting-as";
import { rpc } from "./bridge";
import { Cover } from "./components";
import {
  acknowledgeNotifications,
  acknowledgeEvery,
  cachedLyssnaAccountId,
  loadOlderNotifications,
  onLyssnaAccountChange,
  peekLyssnaAccountId,
  refreshNotifications,
  useNotifications,
  type LyssnaNotification,
} from "./lyssna-notifications";
import { ReplyBox } from "./reply-box";
import {
  readReviewDraftText,
  reviewDraftKeys,
  saveReviewDraftText,
} from "./review-draft-storage";
import {
  addReviewComment,
  decisionLabel,
  peekReviewCover,
  rememberSubmissionSong,
  reviewCover,
  reviewSubmission,
  revisionTtml,
  reviewSong,
  type ReviewComment,
  type ReviewSubmission,
} from "./review-api";
import { reviewEditor, type ReviewOpen } from "./review-editor";
import { ReviewThread } from "./review-thread";
import { SidebarGroup } from "./sidebar-group";
import { SongSkeleton } from "./sidebar-song";
import {
  isReviewerNotification,
  listFeedback,
  listPublished,
  mergeNotifications,
  notificationLabel,
  notificationSection,
  onFeedbackChanged,
  readFeedback,
  takesEdits,
  type FeedbackItem,
  type FeedbackList,
} from "./submission-feedback";
import { SubmissionHead } from "./submission-head";
import type { Artwork, Track } from "./types";
import { newsDate, type ReleaseMenu } from "./whats-new-panel";
import "./review-panel.css";

const openSite = (url: string) =>
  void rpc("open_link", { url }).catch(() => {});

const NO_NOTES: [] = [];
const ROWS = 100;
type Detail = Awaited<ReturnType<typeof readFeedback>>;

// Kept across panel closes, so reopening doesn't load from scratch.
const feedbackCache: {
  account?: string | null;
  list?: FeedbackList;
  loadedAt: number;
} = { loadedAt: 0 };
/** Whether the signed-in account sent this, as far as the lists loaded say. */
export const isOwnSubmission = (id: string) =>
  !!feedbackCache.list?.owned.has(id);

/** A submission without a place waits for its sender's requested changes. */
function queuePlace(submission: ReviewSubmission, list?: FeedbackList) {
  const { queue_position: place } = submission;
  if (place)
    return `About ${place.toLocaleString()}${ordinal(place)} in the queue`;
  const blocked = [...(list?.owned.values() ?? [])].some(
    (other) => other.status === "changes_requested",
  );
  return blocked ? "Waiting on your other changes" : "Waiting for review";
}
function ordinal(count: number) {
  const tens = count % 100;
  if (tens > 10 && tens < 14) return "th";
  return ["th", "st", "nd", "rd"][count % 10] ?? "th";
}

/** The song's artwork, looked up once the row scrolls into view. */
function FeedbackCover({
  submission,
  submissionId,
  songId,
}: {
  submission?: ReviewSubmission;
  submissionId?: string;
  songId?: string;
}) {
  const target = useRef<HTMLSpanElement>(null);
  const resolvedSongId = songId ?? submission?.song_id;
  const resolvedSubId = submission?.id ?? submissionId;
  const submissionRef = useRef(submission);
  submissionRef.current = submission;
  const cached = peekReviewCover({
    submission,
    submissionId: resolvedSubId,
    songId: resolvedSongId,
  });
  const [images, setImages] = useState<Artwork[] | null | undefined>(cached);
  useEffect(() => {
    const hit = peekReviewCover({
      submission: submissionRef.current,
      submissionId: resolvedSubId,
      songId: resolvedSongId,
    });
    if (hit !== undefined) {
      setImages(hit);
      return;
    }
    const element = target.current;
    if (!element || (!resolvedSubId && !resolvedSongId)) return;
    let live = true;
    const observer = new IntersectionObserver((seen) => {
      if (!seen.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      void reviewCover({
        submission: submissionRef.current,
        submissionId: resolvedSubId,
        songId: resolvedSongId,
      }).then((found) => live && setImages(found));
    });
    observer.observe(element);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [resolvedSubId, resolvedSongId]);
  const shown = cached ?? images;
  return (
    <span ref={target} aria-hidden="true">
      {shown === undefined && (resolvedSubId || resolvedSongId) ? (
        <span className="review-cover review-cover-pending" />
      ) : (
        <Cover images={shown ?? []} className="review-cover" />
      )}
    </span>
  );
}

function FeedbackReply({
  submission,
  onSent,
}: {
  submission: ReviewSubmission;
  onSent: (comment: ReviewComment) => void;
}) {
  const { replyKey } = useMemo(
    () => reviewDraftKeys(submission, submission.submitter_id),
    [submission],
  );
  const [text, setText] = useState(() => readReviewDraftText(replyKey));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setError("");
    try {
      const comment = await addReviewComment(submission.id, body);
      saveReviewDraftText(replyKey, "", text);
      setText("");
      onSent(comment);
    } catch (why) {
      setError(why instanceof Error ? why.message : String(why));
    } finally {
      setSending(false);
    }
  };
  return (
    <>
      <ReplyBox
        label="Reply to the reviewer"
        placeholder="Reply to the reviewer"
        value={text}
        sending={sending}
        onChange={(next) => {
          setText(next);
          saveReviewDraftText(replyKey, next);
        }}
        onSend={() => void send()}
      />
      {error && (
        <p className="review-empty wanted-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

const SECTIONS = [
  ["to_review", "To review"],
  ["changes_requested", "Changes requested"],
  ["waiting", "Waiting for review"],
  ["approved", "Approved"],
  ["other", "Other"],
] as const;

/** What became of this account's own syncs, and one of them opened. */
export function SyncFeedback({
  active,
  revision,
  detailId,
  onDetail,
  onPlay,
  onEdit,
  onOpen,
  onMenu,
  onReview,
  onClose,
}: {
  active: boolean;
  /** Raised to load everything again. */
  revision: number;
  /** The submission opened from the list. */
  detailId?: string;
  onDetail: (id?: string) => void;
  onPlay: (uri: string, ms?: number) => void;
  onEdit: (open: ReviewOpen) => void;
  onOpen: (route: string) => void;
  onMenu: ReleaseMenu;
  /** Opens someone else's submission that this account reviews. */
  onReview: (submission: ReviewSubmission) => void;
  onClose: () => void;
}) {
  const acting = useActingAs();
  const { entries, before, failed } = useNotifications();
  const editing = useSyncExternalStore(
    reviewEditor.subscribe,
    reviewEditor.draft,
  );
  const [opening, setOpening] = useState(false);
  const [account, setAccount] = useState<string | null | undefined>(
    () => feedbackCache.account ?? peekLyssnaAccountId(),
  );
  const [list, setList] = useState<FeedbackList | undefined>(
    () => feedbackCache.list,
  );
  const [listError, setListError] = useState("");
  const [loading, setLoading] = useState(false);
  const [approvedRows, setApprovedRows] = useState(ROWS);
  const [detail, setDetail] = useState<Detail>();
  const [track, setTrack] = useState<Track>();
  const [detailError, setDetailError] = useState("");
  const [acknowledging, setAcknowledging] = useState(false);
  const setDetailId = useRef(onDetail);
  setDetailId.current = onDetail;
  const listRequest = useRef(0);
  const detailRequest = useRef(0);

  useEffect(
    () =>
      onLyssnaAccountChange(() => {
        feedbackCache.account = undefined;
        feedbackCache.list = undefined;
        feedbackCache.loadedAt = 0;
        listRequest.current++;
        detailRequest.current++;
        setDetailId.current(undefined);
        setDetail(undefined);
        setTrack(undefined);
        setDetailError("");
        setAccount(undefined);
        setList(undefined);
        setListError("");
      }),
    [],
  );

  const refresh = useCallback(async (force = false) => {
    const request = ++listRequest.current;
    setLoading(true);
    setListError("");
    // Kick off notifications in parallel without blocking the submissions list.
    void refreshNotifications(force).catch(() => {});
    try {
      const known = force ? undefined : peekLyssnaAccountId();
      if (known === null) {
        feedbackCache.account = null;
        feedbackCache.list = undefined;
        setAccount(null);
        setList(undefined);
        return;
      }
      const accountPromise = cachedLyssnaAccountId(force);
      const listPromise = listFeedback();
      const [signedIn, listResult] = await Promise.all([
        accountPromise,
        listPromise.then(
          (value) => ({ ok: true as const, value }),
          (error: unknown) => ({ ok: false as const, error }),
        ),
      ]);
      if (request !== listRequest.current) return;
      feedbackCache.account = signedIn;
      setAccount(signedIn);
      if (!signedIn) {
        feedbackCache.list = undefined;
        setList(undefined);
        return;
      }
      if (!listResult.ok) throw listResult.error;
      for (const submission of listResult.value.owned.values()) {
        if (submission.song_id)
          rememberSubmissionSong(submission.id, submission.song_id);
      }
      const next = {
        ...listResult.value,
        published: feedbackCache.list?.published,
      };
      feedbackCache.list = next;
      feedbackCache.loadedAt = Date.now();
      setList(next);
      const published = await listPublished(actingAs()?.id ?? signedIn).catch(
        () => undefined,
      );
      if (request !== listRequest.current || !published) return;
      feedbackCache.list = { ...next, published };
      setList(feedbackCache.list);
    } catch (error) {
      if (request === listRequest.current)
        setListError(error instanceof Error ? error.message : String(error));
    } finally {
      if (request === listRequest.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (
      active &&
      (!feedbackCache.list || Date.now() - feedbackCache.loadedAt >= 30_000)
    )
      void refresh();
  }, [active, refresh]);
  const loaded = useRef(revision);
  useEffect(() => {
    if (loaded.current === revision) return;
    loaded.current = revision;
    if (active) void refresh(true);
    else feedbackCache.loadedAt = 0;
  }, [active, revision, refresh]);

  const opened = useRef<string>(undefined);
  const openDetail = useCallback(
    async (id: string, quietly = false) => {
      const request = ++detailRequest.current;
      setDetailError("");
      if (!quietly) {
        opened.current = id;
        setDetailId.current(id);
        setDetail(undefined);
        setTrack(undefined);
      }
      try {
        const owner =
          actingAs()?.id ?? account ?? (await cachedLyssnaAccountId());
        if (!owner) throw new Error("Sign in to Lyssna in Settings first.");
        const known = feedbackCache.list?.owned.get(id);
        const prefetchedSong = known ? reviewSong(known) : undefined;
        const next = await readFeedback(id, owner);
        if (request !== detailRequest.current) return;
        setDetail(next);
        const song = await (prefetchedSong ?? reviewSong(next.submission));
        if (request === detailRequest.current) setTrack(song);
      } catch (error) {
        if (request === detailRequest.current)
          setDetailError(
            error instanceof Error ? error.message : String(error),
          );
      }
    },
    [account],
  );
  // One left open before the sidebar closed arrives without its feedback.
  useEffect(() => {
    if (detailId && opened.current !== detailId) void openDetail(detailId);
  }, [detailId]);
  const changed = useRef(() => {});
  changed.current = () => {
    feedbackCache.loadedAt = 0;
    if (active) void refresh(true);
    if (detailId) void openDetail(detailId, true);
  };
  useEffect(() => onFeedbackChanged(() => changed.current()), []);
  const back = () => {
    detailRequest.current++;
    setDetailId.current(undefined);
  };

  const acknowledge = async (
    which: string[] | ((entry: LyssnaNotification) => boolean),
  ) => {
    if (acknowledging || !which.length) return;
    setAcknowledging(true);
    try {
      await (typeof which === "function"
        ? acknowledgeEvery(which)
        : acknowledgeNotifications(which));
    } catch (error) {
      setListError(error instanceof Error ? error.message : String(error));
    } finally {
      setAcknowledging(false);
    }
  };

  // A change request stays unread until the lyrics are resent, and reviewer
  // notices clear once the review opens.
  const canMarkRead = (entry: LyssnaNotification) => {
    if (isReviewerNotification(entry)) return false;
    const id = entry.payload?.submission_id;
    const submission =
      id && detail?.submission.id === id
        ? detail.submission
        : id
          ? list?.owned.get(id)
          : undefined;
    return (
      entry.kind !== "submission.changes_requested" &&
      submission?.status !== "changes_requested"
    );
  };
  const loadOlder = async () => {
    if (acknowledging) return;
    setAcknowledging(true);
    try {
      await loadOlderNotifications();
    } catch (error) {
      setListError(error instanceof Error ? error.message : String(error));
    } finally {
      setAcknowledging(false);
    }
  };
  const unread = entries.filter((entry) => !entry.read);
  const detailUnread = detailId
    ? unread
        .filter(
          (entry) =>
            entry.payload?.submission_id === detailId && canMarkRead(entry),
        )
        .map((entry) => entry.id)
    : [];
  const unreadSubmissions = new Set(
    unread
      .filter((entry) => !isReviewerNotification(entry))
      .map((entry) => entry.payload?.submission_id),
  );
  const isApproval = (entry: LyssnaNotification) =>
    entry.kind === "submission.approved" &&
    canMarkRead(entry) &&
    notificationSection(entry, list) === "approved";
  const [openingReview, setOpeningReview] = useState<string>();
  const openReview = async (id: string) => {
    if (openingReview) return;
    setOpeningReview(id);
    try {
      const submission = await reviewSubmission(id).catch(() => undefined);
      if (!submission)
        throw new Error("This submission is no longer available.");
      const notices = unread
        .filter(
          (entry) =>
            isReviewerNotification(entry) &&
            entry.payload?.submission_id === id,
        )
        .map((entry) => entry.id);
      void acknowledgeNotifications(notices).catch(() => {});
      onReview(submission);
    } catch (error) {
      setListError(error instanceof Error ? error.message : String(error));
    } finally {
      setOpeningReview(undefined);
    }
  };
  // Share song_ids across notifications for the same submission so reply
  // rows without song_id reuse the resubmission row's song_id immediately.
  const entrySongIds = new Map<string, string>();
  for (const entry of entries) {
    const subId = entry.payload?.submission_id;
    const sId = entry.payload?.song_id;
    if (subId && sId) {
      entrySongIds.set(subId, sId);
      rememberSubmissionSong(subId, sId);
    }
  }
  const waiting = [...(list?.owned.values() ?? [])]
    .filter(
      (submission) =>
        submission.status === "pending" &&
        !unreadSubmissions.has(submission.id),
    )
    .sort(
      (a, b) =>
        (a.queue_position ?? Infinity) - (b.queue_position ?? Infinity) ||
        Date.parse(a.submitted_at) - Date.parse(b.submitted_at),
    );
  const items = list
    ? mergeNotifications(list, entries).filter(
        (item) =>
          !unreadSubmissions.has(item.id) &&
          list.owned.get(item.id)?.status !== "pending",
      )
    : [];

  const feedbackRow = (item: FeedbackItem) => {
    const date = newsDate(item.date);
    return (
      <li key={item.id} className="sync-row">
        <button
          type="button"
          onClick={() =>
            item.published && item.songId
              ? openSite(
                  `https://lyssna.org/song/${encodeURIComponent(item.songId)}`,
                )
              : void openDetail(item.id)
          }
        >
          <FeedbackCover
            submission={list?.owned.get(item.id)}
            submissionId={item.published ? undefined : item.id}
            songId={item.songId ?? entrySongIds.get(item.id)}
          />
          <span className="review-song">
            <strong title={item.title}>{item.title}</strong>
            <small>
              {item.label}
              {date && ` · ${date}`}
            </small>
          </span>
        </button>
      </li>
    );
  };
  const notificationRow = (entry: LyssnaNotification) => {
    const label = notificationLabel(entry);
    const { submission_id: submission, song_id: song } = entry.payload ?? {};
    const forReviewer = isReviewerNotification(entry);
    const tierChanged = entry.kind === "tier.changed";
    const title = tierChanged
      ? label
      : entry.payload?.song || entry.payload?.name || label;
    const description =
      tierChanged && entry.payload?.name
        ? `New tier: ${entry.payload.name}`
        : title !== label
          ? label
          : undefined;
    const date = newsDate(entry.created_at);
    const rowSongId =
      song ??
      (submission
        ? (list?.owned.get(submission)?.song_id ?? entrySongIds.get(submission))
        : undefined);
    const content = (
      <>
        {(submission || rowSongId) && (
          <FeedbackCover
            submission={submission ? list?.owned.get(submission) : undefined}
            submissionId={submission}
            songId={rowSongId}
          />
        )}
        <span className="review-song">
          <strong>{title}</strong>
          <small>{[description, date].filter(Boolean).join(" · ")}</small>
        </span>
      </>
    );
    const site = submission
      ? `https://lyssna.org/submission?id=${encodeURIComponent(submission)}`
      : song
        ? `https://lyssna.org/song/${encodeURIComponent(song)}`
        : undefined;
    return (
      <li key={entry.id} className="sync-row unread">
        {submission ? (
          <button
            type="button"
            disabled={forReviewer && !!openingReview}
            aria-busy={forReviewer && openingReview === submission}
            onClick={() =>
              void (forReviewer
                ? openReview(submission)
                : openDetail(submission))
            }
          >
            {content}
          </button>
        ) : site ? (
          <button type="button" onClick={() => openSite(site)}>
            {content}
          </button>
        ) : (
          <div>{content}</div>
        )}
        {canMarkRead(entry) && (
          <button
            type="button"
            className="review-icon"
            disabled={acknowledging}
            onClick={() => void acknowledge([entry.id])}
            title="Mark as read"
            aria-label={`Mark ${title} as read`}
          >
            <Check size={16} />
          </button>
        )}
      </li>
    );
  };

  const submission = detail?.submission;
  const editable =
    !!track?.uri &&
    !!submission?.head_revision_id &&
    !submission.instrumental &&
    takesEdits(submission);
  const inEditor = !!submission && editing?.id === submission.id;
  // Times in the feedback jump the TTML Creator there, opening the
  // submission in it first when it isn't already.
  const openEditor = async (positionMs?: number) => {
    if (!track?.uri || !submission?.head_revision_id || opening) return;
    setOpening(true);
    try {
      const ttml = await revisionTtml(submission.head_revision_id);
      onEdit({ submission, uri: track.uri, ttml, own: true, positionMs });
    } catch (error) {
      setDetailError(error instanceof Error ? error.message : String(error));
    } finally {
      setOpening(false);
    }
  };
  const play = track?.uri
    ? (ms?: number) =>
        ms !== undefined && editable && !inEditor
          ? void openEditor(ms)
          : onPlay(track.uri, ms)
    : undefined;
  const [sentId, setSentId] = useState<string>();
  const thread = useMemo(
    () =>
      detail && {
        ...detail.submission,
        decided_by: detail.submission.decided_by ?? detail.reviewerId,
      },
    [detail],
  );

  if (detailId)
    return (
      <div className="review-detail" hidden={!active}>
        <SubmissionHead
          id={detailId}
          title={
            submission?.song_title ??
            list?.owned.get(detailId)?.song_title ??
            "Submission"
          }
          track={track}
          back="Back to your syncs"
          onBack={back}
          onClose={onClose}
          onRefresh={() => void openDetail(detailId, true)}
          onOpen={onOpen}
          onMenu={(track, x, y) => onMenu({ track }, x, y)}
          actions={
            !!detailUnread.length && (
              <button
                type="button"
                className="review-icon"
                title="Mark as read"
                aria-label="Mark as read"
                disabled={acknowledging}
                onClick={() => void acknowledge(detailUnread)}
              >
                <CheckCheck size={17} />
              </button>
            )
          }
        >
          {submission && (
            <p className="submission-status" data-decision={submission.status}>
              {decisionLabel(submission.status) ??
                (submission.status === "pending"
                  ? queuePlace(submission, list)
                  : submission.status)}
            </p>
          )}
        </SubmissionHead>
        {!detail && !detailError && <SongSkeleton rows={2} />}
        {detail && submission && thread && (
          <>
            {(play || editable) && (
              <div className="review-buttons">
                {play && (
                  <button type="button" onClick={() => play()}>
                    <Play size={15} /> <span>Play song</span>
                  </button>
                )}
                {editable && (
                  <button
                    type="button"
                    className={
                      submission.status === "changes_requested"
                        ? "review-primary"
                        : undefined
                    }
                    disabled={opening || inEditor}
                    onClick={() => void openEditor()}
                  >
                    <SquarePen size={15} />{" "}
                    <span>
                      {opening
                        ? "Opening…"
                        : inEditor
                          ? "Opened in editor"
                          : "Open in editor"}
                    </span>
                  </button>
                )}
              </div>
            )}
            <section className="review-section">
              <h4>Conversation</h4>
              <ReviewThread
                comments={detail.comments}
                notes={NO_NOTES}
                submission={thread}
                failed={false}
                sentId={sentId}
                seek={play}
              />
              {!acting && (
                <FeedbackReply
                  key={submission.id}
                  submission={submission}
                  onSent={(comment) => {
                    setSentId(comment.id);
                    setDetail(
                      (open) =>
                        open && {
                          ...open,
                          comments: open.comments.some(
                            (each) => each.id === comment.id,
                          )
                            ? open.comments
                            : [...open.comments, comment],
                        },
                    );
                  }}
                />
              )}
            </section>
          </>
        )}
        {detailError && (
          <p className="review-empty wanted-error" role="alert">
            {detailError}
          </p>
        )}
      </div>
    );
  return (
    <div className="sidebar-tab" hidden={!active}>
      {SECTIONS.map(([section, label]) => {
        const pending =
          section === "waiting"
            ? []
            : unread.filter(
                (entry) => notificationSection(entry, list) === section,
              );
        const submissions = items.filter((item) => item.section === section);
        const rows =
          pending.length +
          (section === "waiting" ? waiting.length : submissions.length);
        const markAll = section === "approved" && unread.some(isApproval);
        if (!rows && !markAll) return null;
        return (
          <SidebarGroup
            key={section}
            title={label}
            count={rows}
            urgent={section === "to_review" || section === "changes_requested"}
            folded={section === "approved" && !pending.length}
          >
            {markAll && (
              <button
                type="button"
                className="sidebar-text-button"
                aria-label="Mark all approval notifications as read"
                disabled={acknowledging || loading}
                onClick={() =>
                  void acknowledge((entry) => !entry.read && isApproval(entry))
                }
              >
                <CheckCheck size={15} /> <span>Mark all as read</span>
              </button>
            )}
            <ul className="review-list">
              {pending.map(notificationRow)}
              {section === "waiting"
                ? waiting.map((submission) =>
                    feedbackRow({
                      id: submission.id,
                      title: submission.song_title,
                      label: queuePlace(submission, list),
                      date: submission.submitted_at,
                      section: "other",
                      songId: submission.song_id,
                    }),
                  )
                : (section === "approved"
                    ? submissions.slice(0, approvedRows)
                    : submissions
                  ).map(feedbackRow)}
            </ul>
            {section === "approved" && submissions.length > approvedRows && (
              <button
                type="button"
                className="sidebar-text-button"
                onClick={() => setApprovedRows(approvedRows + ROWS)}
              >
                <span>Show more</span>
              </button>
            )}
          </SidebarGroup>
        );
      })}
      {!!before && (
        <button
          type="button"
          className="sidebar-text-button"
          disabled={acknowledging}
          onClick={() => void loadOlder()}
        >
          <span>Load older unread notifications</span>
        </button>
      )}
      {failed && !listError && (
        <p className="review-empty" role="alert">
          Couldn&rsquo;t load notifications. Refresh to try again.
        </p>
      )}
      {listError ? (
        <p className="review-empty wanted-error" role="alert">
          {listError}
        </p>
      ) : !list ? (
        <SongSkeleton rows={5} />
      ) : (
        !items.length &&
        !waiting.length &&
        !unread.length && (
          <p className="review-empty">
            Nothing yet. Syncs you submit show up here with their feedback.
          </p>
        )
      )}
    </div>
  );
}
