import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ArrowLeft,
  CircleCheck,
  CirclePlus,
  Disc3,
  ExternalLink,
  Play,
  RefreshCw,
  SquarePen,
  UserRound,
  X,
} from "lucide-react";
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
import {
  NOTE_LIMIT,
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
import { TimestampText } from "./review-timestamps";
import {
  isReviewerNotification,
  listFeedback,
  mergeNotifications,
  notificationLabel,
  notificationSection,
  onFeedbackChanged,
  readFeedback,
  readReviewer,
  takesEdits,
  type FeedbackItem,
  type FeedbackList,
  type FeedbackReviewer,
} from "./submission-feedback";
import type { Artist, Artwork, Track } from "./types";
import "./review-panel.css";
import "./whats-new-panel.css";

export interface Release {
  id: string;
  uri: string;
  name: string;
  album_type: string;
  artists: Artist[];
  images: Artwork[];
  released: string;
  new: boolean;
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
export function newsDate(date?: string) {
  const ms = Date.parse(date ?? "");
  return Number.isFinite(ms) ? dateFormat.format(ms) : undefined;
}

const DAY = 86_400_000;
const KINDS: Record<string, string> = {
  SINGLE: "Single",
  ALBUM: "Album",
  EP: "EP",
  COMPILATION: "Compilation",
  EPISODE: "Episode",
};
type Filter = "all" | "music" | "podcasts";
const FILTERS: [Filter, string][] = [
  ["all", "All"],
  ["music", "Music"],
  ["podcasts", "Podcasts & Shows"],
];

const singles = new Map<string, Promise<Track | undefined>>();
/** A single's one song, so right-clicking it gives the song menu. */
function singleSong(id: string) {
  let song = singles.get(id);
  if (!song) {
    song = rpc<[Track[], unknown]>("release_tracks", { id })
      .then(([tracks]) => (tracks.length === 1 ? tracks[0] : undefined))
      .catch(() => undefined);
    singles.set(id, song);
  }
  return song;
}
export type ReleaseMenu = (
  target: { track: Track } | { album: string; name: string },
  x: number,
  y: number,
) => void;

const openSite = (url: string) =>
  void rpc("open_link", { url }).catch(() => {});

function Releases({
  active,
  account,
  ready,
  saved,
  onOpen,
  onPlay,
  onSave,
  onMenu,
}: {
  active: boolean;
  onMenu: ReleaseMenu;
  account?: string;
  ready: boolean;
  saved: Record<string, boolean>;
  onOpen: (route: string) => void;
  onPlay: (uri: string) => void;
  onSave: (uri: string, saved: boolean) => void;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [releases, setReleases] = useState<Release[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fetchedAt = useRef(0);
  const request = useRef(0);
  const load = useCallback(() => {
    if (!account || !ready) return;
    const id = ++request.current;
    setBusy(true);
    setError("");
    rpc<Release[]>("whats_new")
      .then((items) => {
        if (id !== request.current) return;
        fetchedAt.current = Date.now();
        setReleases(items ?? []);
        const uris = (items ?? [])
          .filter((item) => item.album_type !== "EPISODE")
          .map((item) => item.uri);
        if (uris.length) void rpc("saved_status", { uris }).catch(() => {});
      })
      .catch((reason) => id === request.current && setError(String(reason)))
      .finally(() => id === request.current && setBusy(false));
  }, [account, ready]);
  useEffect(() => {
    if (active && Date.now() - fetchedAt.current >= 5 * 60_000) load();
  }, [active, load]);

  // Spotify marks items seen once any client shows them, so a week's
  // releases also count as new, as in Spotify's own New section.
  const isFresh = (item: Release) =>
    item.new || Date.now() - Date.parse(item.released) < 7 * DAY;
  const shown = (releases ?? []).filter((item) =>
    filter === "all"
      ? true
      : filter === "podcasts"
        ? item.album_type === "EPISODE"
        : item.album_type !== "EPISODE",
  );
  const row = (release: Release) => {
    const [, type, id] = release.uri.split(":");
    const open = () =>
      type === "album" && id ? onOpen(`album:${id}`) : onPlay(release.uri);
    const isSaved = saved[release.uri];
    const date = newsDate(release.released);
    const action = isSaved
      ? "Remove from Your Library"
      : "Save to Your Library";
    return (
      <li
        key={release.id || release.uri}
        className="whats-new-release"
        data-context-route={type === "album" && id ? `album:${id}` : undefined}
        data-context-name={release.name}
        onContextMenu={(event) => {
          if (type !== "album" || !id || release.album_type !== "SINGLE")
            return;
          event.preventDefault();
          const { clientX: x, clientY: y } = event;
          void singleSong(id).then((track) =>
            onMenu(track ? { track } : { album: id, name: release.name }, x, y),
          );
        }}
      >
        <button
          type="button"
          className="whats-new-cover"
          aria-label={`Open ${release.name}`}
          onClick={open}
        >
          <Cover images={release.images} />
        </button>
        <div className="whats-new-release-text">
          <button type="button" className="whats-new-title" onClick={open}>
            {release.name}
          </button>
          <span>
            {release.artists.map((artist, index) => (
              <span key={artist.uri || index}>
                {index > 0 && ", "}
                {artist.id ? (
                  <button
                    type="button"
                    className="whats-new-artist"
                    onClick={() => onOpen(`artist:${artist.id}`)}
                  >
                    {artist.name}
                  </button>
                ) : (
                  artist.name
                )}
              </span>
            ))}
          </span>
          <small>
            {KINDS[release.album_type] ?? "Release"}
            {date && ` · ${date}`}
          </small>
        </div>
        <div className="whats-new-release-actions">
          {release.album_type !== "EPISODE" && (
            <button
              type="button"
              className={`review-icon${isSaved ? " saved" : ""}`}
              aria-label={`${action} · ${release.name}`}
              aria-pressed={!!isSaved}
              title={action}
              onClick={() => onSave(release.uri, !isSaved)}
            >
              {isSaved ? <CircleCheck size={17} /> : <CirclePlus size={17} />}
            </button>
          )}
          <button
            type="button"
            className="review-icon whats-new-release-play"
            aria-label={`Play ${release.name}`}
            title="Play"
            onClick={() => onPlay(release.uri)}
          >
            <Play size={16} fill="currentColor" />
          </button>
        </div>
      </li>
    );
  };
  const group = (title: string, items: Release[]) =>
    items.length > 0 && (
      <section className="whats-new-group">
        <h4>{title}</h4>
        <ul className="review-list">{items.map(row)}</ul>
      </section>
    );
  return (
    <div className="whats-new-pane" hidden={!active}>
      <div className="whats-new-controls">
        <div className="review-choice" role="group" aria-label="Release type">
          {FILTERS.map(([id, name]) => (
            <button
              key={id}
              type="button"
              className={filter === id ? "active" : ""}
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
            >
              {name}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="review-icon"
          aria-label="Refresh releases"
          title="Refresh releases"
          disabled={busy}
          onClick={load}
        >
          <RefreshCw size={15} />
        </button>
      </div>
      {group("New", shown.filter(isFresh))}
      {group(
        "Earlier",
        shown.filter((item) => !isFresh(item)),
      )}
      {error ? (
        <p className="review-empty" role="alert">
          {error}
        </p>
      ) : releases === null ? (
        <p className="review-empty" role="status">
          Loading releases…
        </p>
      ) : (
        !shown.length && (
          <p className="review-empty">
            <Disc3 size={14} /> No releases here yet.
          </p>
        )
      )}
    </div>
  );
}

function FeedbackText({
  body,
  seek,
}: {
  body: string;
  seek?: (ms: number) => void;
}) {
  return (
    <p className="whats-new-feedback-text">
      <TimestampText body={body} seek={seek} />
    </p>
  );
}

function ReviewerNote({
  body,
  reviewerId,
  known,
  seek,
}: {
  body: string;
  reviewerId?: string;
  known?: FeedbackReviewer;
  seek?: (ms: number) => void;
}) {
  const [profile, setProfile] = useState<FeedbackReviewer>();
  useEffect(() => {
    if (known || !reviewerId) return;
    let live = true;
    void readReviewer(reviewerId).then((value) => live && setProfile(value));
    return () => {
      live = false;
    };
  }, [known, reviewerId]);
  const reviewer = known ?? profile;
  return (
    <div>
      <div className="whats-new-reviewer-heading">
        <h4>Reviewer note</h4>
        {reviewer && (
          <button
            type="button"
            className="whats-new-reviewer-profile"
            onClick={() =>
              openSite(
                `https://lyssna.org/${encodeURIComponent(reviewer.username)}`,
              )
            }
          >
            <span className="whats-new-reviewer-avatar" aria-hidden="true">
              <UserRound size={14} />
              {reviewer.avatar && (
                <img
                  src={reviewer.avatar}
                  alt=""
                  referrerPolicy="no-referrer"
                  onError={(event) => {
                    event.currentTarget.hidden = true;
                  }}
                />
              )}
            </span>
            <span>{reviewer.username}</span>
          </button>
        )}
      </div>
      <FeedbackText body={body} seek={seek} />
    </div>
  );
}

const SECTIONS = [
  ["to_review", "To review"],
  ["changes_requested", "Changes requested"],
  ["other", "Other feedback"],
  ["approved", "Approved"],
] as const;
type Detail = Awaited<ReturnType<typeof readFeedback>>;

// Keeps Sync feedback warm across panel closes so reopening doesn't flash
// "Loading feedback…" or re-fetch from scratch every time.
const feedbackCache: {
  account?: string | null;
  list?: FeedbackList;
  loadedAt: number;
} = { loadedAt: 0 };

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
  account,
  onSent,
}: {
  submission: ReviewSubmission;
  account: string;
  onSent: (comment: ReviewComment) => void;
}) {
  const { replyKey } = useMemo(
    () => reviewDraftKeys(submission, account),
    [submission, account],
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
      <form
        className="whats-new-reply"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <textarea
          aria-label="Reply to the reviewer"
          placeholder="Reply to the reviewer"
          rows={1}
          maxLength={NOTE_LIMIT}
          value={text}
          readOnly={sending}
          onChange={(event) => {
            setText(event.target.value);
            saveReviewDraftText(replyKey, event.target.value);
          }}
          onKeyDown={(event) => {
            if (
              event.key !== "Enter" ||
              event.shiftKey ||
              event.nativeEvent.isComposing
            )
              return;
            event.preventDefault();
            void send();
          }}
        />
        <button type="submit" disabled={sending || !text.trim()}>
          <span>{sending ? "Sending…" : "Send"}</span>
        </button>
      </form>
      {error && (
        <p className="review-notice" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function SyncFeedback({
  active,
  entries,
  older,
  failed,
  resetScroll,
  onPlay,
  onEdit,
  onOpen,
  onMenu,
  onReview,
}: {
  onReview: (submission: ReviewSubmission) => void;
  active: boolean;
  onOpen: (route: string) => void;
  onMenu: ReleaseMenu;
  entries: readonly LyssnaNotification[];
  older: boolean;
  failed: boolean;
  resetScroll: () => void;
  onPlay: (uri: string, ms?: number) => void;
  onEdit: (open: ReviewOpen) => void;
}) {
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
  const [detailId, setDetailId] = useState<string>();
  const [detail, setDetail] = useState<Detail>();
  const [track, setTrack] = useState<Track>();
  const [detailError, setDetailError] = useState("");
  const [acknowledging, setAcknowledging] = useState(false);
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
        setDetailId(undefined);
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
      feedbackCache.list = listResult.value;
      feedbackCache.loadedAt = Date.now();
      setList(listResult.value);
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

  const openDetail = useCallback(
    async (id: string, quietly = false) => {
      const request = ++detailRequest.current;
      setDetailError("");
      if (!quietly) {
        setDetailId(id);
        setDetail(undefined);
        setTrack(undefined);
        resetScroll();
      }
      try {
        const owner = account ?? (await cachedLyssnaAccountId());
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
    [account, resetScroll],
  );
  const changed = useRef(() => {});
  changed.current = () => {
    feedbackCache.loadedAt = 0;
    if (active) void refresh(true);
    if (detailId) void openDetail(detailId, true);
  };
  useEffect(() => onFeedbackChanged(() => changed.current()), []);
  const back = () => {
    detailRequest.current++;
    setDetailId(undefined);
    resetScroll();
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
  const items = list
    ? mergeNotifications(list, entries).filter(
        (item) => !unreadSubmissions.has(item.id),
      )
    : [];

  const feedbackRow = (item: FeedbackItem) => {
    const date = newsDate(item.date);
    return (
      <li key={item.id}>
        <button
          type="button"
          className="whats-new-feedback-row"
          onClick={() => void openDetail(item.id)}
        >
          <FeedbackCover
            submission={list?.owned.get(item.id)}
            submissionId={item.id}
            songId={item.songId ?? entrySongIds.get(item.id)}
          />
          <span className="review-song">
            <strong>{item.title}</strong>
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
      <li key={entry.id} className="whats-new-notification-row">
        {submission ? (
          <button
            type="button"
            className="whats-new-notification-title"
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
          <button
            type="button"
            className="whats-new-notification-title"
            onClick={() => openSite(site)}
          >
            {content}
          </button>
        ) : (
          <div className="whats-new-notification-title">{content}</div>
        )}
        {canMarkRead(entry) && (
          <button
            type="button"
            className="whats-new-mark-read"
            disabled={acknowledging}
            onClick={() => void acknowledge([entry.id])}
            aria-label={`Mark ${title} as read`}
          >
            Mark as read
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

  return (
    <div className="whats-new-pane" hidden={!active}>
      {account === null ? (
        <p className="review-empty">
          Sign in to Lyssna in Settings to see feedback on your syncs.
        </p>
      ) : detailId ? (
        <>
          <div className="whats-new-controls">
            <button type="button" onClick={back}>
              <ArrowLeft size={15} /> All feedback
            </button>
            <button
              type="button"
              className="review-icon"
              aria-label="Refresh submission"
              title="Refresh submission"
              onClick={() => void openDetail(detailId)}
            >
              <RefreshCw size={15} />
            </button>
          </div>
          {!detail && !detailError && (
            <p className="review-empty" role="status">
              Loading submission…
            </p>
          )}
          {detail && submission && (
            <>
              <div
                className="whats-new-feedback-song"
                onContextMenu={(event) => {
                  if (!track) return;
                  event.preventDefault();
                  onMenu({ track }, event.clientX, event.clientY);
                }}
              >
                <button
                  type="button"
                  className="review-cover whats-new-cover"
                  aria-label={`Open ${track?.album.name ?? submission.song_title}`}
                  disabled={!track?.album.id}
                  onClick={() =>
                    track?.album.id && onOpen(`album:${track.album.id}`)
                  }
                >
                  {track && <Cover images={track.album.images} />}
                </button>
                <div className="review-song">
                  <button
                    type="button"
                    className="whats-new-title"
                    disabled={!track?.album.id}
                    onClick={() =>
                      track?.album.id && onOpen(`album:${track.album.id}`)
                    }
                  >
                    {submission.song_title}
                  </button>
                  {track && (
                    <span>
                      {track.artists.map((artist, index) => (
                        <span key={artist.id ?? index}>
                          {index > 0 && ", "}
                          {artist.id ? (
                            <button
                              type="button"
                              className="whats-new-artist"
                              onClick={() => onOpen(`artist:${artist.id}`)}
                            >
                              {artist.name}
                            </button>
                          ) : (
                            artist.name
                          )}
                        </span>
                      ))}
                    </span>
                  )}
                  <small>
                    {decisionLabel(submission.status) ??
                      (submission.status === "pending"
                        ? "Waiting for review"
                        : submission.status)}
                  </small>
                </div>
              </div>
              <div className="review-buttons">
                {play && (
                  <button type="button" onClick={() => play()}>
                    <Play size={15} /> Play song
                  </button>
                )}
                {editable && (
                  <button
                    type="button"
                    disabled={opening || inEditor}
                    onClick={() => void openEditor()}
                  >
                    <SquarePen size={15} />{" "}
                    {opening
                      ? "Opening…"
                      : inEditor
                        ? "Opened in editor"
                        : "Open in editor"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    openSite(
                      `https://lyssna.org/submission?id=${encodeURIComponent(detailId)}`,
                    )
                  }
                >
                  <ExternalLink size={15} /> Open on site
                </button>
                {!!detailUnread.length && (
                  <button
                    type="button"
                    disabled={acknowledging}
                    onClick={() => void acknowledge(detailUnread)}
                  >
                    Mark as read
                  </button>
                )}
              </div>
              <section
                className="whats-new-feedback-notes"
                aria-label="Reviewer feedback"
              >
                {submission.decision_note?.trim() && (
                  <ReviewerNote
                    body={submission.decision_note}
                    reviewerId={detail.reviewerId}
                    known={detail.reviewer}
                    seek={play}
                  />
                )}
                {detail.comments.map((comment) => (
                  <article key={comment.id}>
                    <h4>
                      {comment.author_name ? (
                        <button
                          type="button"
                          className="whats-new-artist"
                          onClick={() =>
                            openSite(
                              `https://lyssna.org/${encodeURIComponent(comment.author_name!)}`,
                            )
                          }
                        >
                          {comment.author_name}
                        </button>
                      ) : (
                        "Lyssna user"
                      )}{" "}
                      <small>{newsDate(comment.created_at)}</small>
                    </h4>
                    <FeedbackText body={comment.body} seek={play} />
                  </article>
                ))}
                {!submission.decision_note?.trim() &&
                  !detail.comments.length && (
                    <p className="review-empty">
                      No comments on this submission yet.
                    </p>
                  )}
              </section>
              <FeedbackReply
                key={submission.id}
                submission={submission}
                account={submission.submitter_id}
                onSent={(comment) =>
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
                  )
                }
              />
            </>
          )}
          {detailError && (
            <p className="review-notice" role="alert">
              {detailError}
            </p>
          )}
        </>
      ) : (
        <>
          <div className="whats-new-controls">
            <h4>Submission feedback</h4>
            <button
              type="button"
              className="review-icon"
              aria-label="Refresh feedback"
              title="Refresh feedback"
              disabled={loading}
              onClick={() => void refresh(true)}
            >
              <RefreshCw size={15} />
            </button>
          </div>
          {SECTIONS.map(([section, label]) => {
            const pending = unread.filter(
              (entry) => notificationSection(entry, list) === section,
            );
            const submissions = items.filter(
              (item) => item.section === section,
            );
            const markAll = section === "approved" && unread.some(isApproval);
            if (!pending.length && !submissions.length && !markAll) return null;
            return (
              <section
                key={section}
                className="whats-new-group"
                aria-label={label}
              >
                <div className="whats-new-group-heading">
                  <h4>{label}</h4>
                  {markAll && (
                    <button
                      type="button"
                      className="whats-new-mark-read"
                      aria-label="Mark all approval notifications as read"
                      disabled={acknowledging || loading}
                      onClick={() =>
                        void acknowledge(
                          (entry) => !entry.read && isApproval(entry),
                        )
                      }
                    >
                      Mark all as read
                    </button>
                  )}
                </div>
                <ul className="review-list whats-new-feedback-list">
                  {pending.map(notificationRow)}
                  {submissions.map(feedbackRow)}
                </ul>
              </section>
            );
          })}
          {older && (
            <button
              type="button"
              className="whats-new-mark-read"
              disabled={acknowledging}
              onClick={() => void loadOlder()}
            >
              Load older unread notifications
            </button>
          )}
          {failed && !listError && (
            <p className="review-empty" role="alert">
              Couldn&rsquo;t load notifications. Refresh to try again.
            </p>
          )}
          {listError ? (
            <p className="review-empty" role="alert">
              {listError}
            </p>
          ) : !list ? (
            <p className="review-empty" role="status">
              Loading feedback…
            </p>
          ) : (
            !items.length &&
            !unread.length && (
              <p className="review-empty">No feedback on your syncs yet.</p>
            )
          )}
        </>
      )}
    </div>
  );
}

const TAB_KEY = "lyssna:whats-new-tab";
type WhatsNewTab = "releases" | "feedback";

/** Spotify's What's New and Lyssna's feedback on your syncs, docked in the
 *  right sidebar in place of Now playing. */
export function WhatsNewPanel({
  account,
  ready,
  saved,
  onOpen,
  onPlay,
  onPlaySong,
  onSave,
  onMenu,
  onEdit,
  onReview,
  onClose,
}: {
  onMenu: ReleaseMenu;
  onEdit: (open: ReviewOpen) => void;
  /** Opens a submission this account reviews in the review panel. */
  onReview: (submission: ReviewSubmission) => void;
  account?: string;
  ready: boolean;
  saved: Record<string, boolean>;
  onOpen: (route: string) => void;
  onPlay: (uri: string) => void;
  onPlaySong: (uri: string, ms?: number) => void;
  onSave: (uri: string, saved: boolean) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<WhatsNewTab>(() => {
    try {
      if (localStorage.getItem(TAB_KEY) === "feedback") return "feedback";
    } catch {
      // The releases tab is the default.
    }
    return "releases";
  });
  const selectTab = (next: WhatsNewTab) => {
    setTab(next);
    try {
      localStorage.setItem(TAB_KEY, next);
    } catch {
      // Kept for this visit only.
    }
  };
  const { entries, unread, before, failed } = useNotifications();
  useEffect(() => {
    void refreshNotifications().catch(() => {});
  }, []);
  const scroll = useRef<HTMLElement>(null);
  const resetScroll = useCallback(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, []);
  return (
    <aside
      className="review-panel whats-new-panel"
      ref={scroll}
      aria-label="What's New"
    >
      <header className="review-head">
        <h3>What&rsquo;s New</h3>
        <button
          type="button"
          className="review-icon"
          aria-label="Close What's New"
          title="Close"
          onClick={onClose}
        >
          <X size={17} />
        </button>
      </header>
      <div
        className="review-lanes"
        role="group"
        aria-label="What's New sections"
      >
        <button
          type="button"
          className={tab === "releases" ? "active" : ""}
          aria-pressed={tab === "releases"}
          onClick={() => {
            selectTab("releases");
            resetScroll();
          }}
        >
          Spotify releases
        </button>
        <button
          type="button"
          className={tab === "feedback" ? "active" : ""}
          aria-pressed={tab === "feedback"}
          onClick={() => {
            selectTab("feedback");
            resetScroll();
          }}
        >
          Sync feedback
          {unread > 0 && ` (${unread > 99 ? "99+" : unread})`}
        </button>
      </div>
      <Releases
        active={tab === "releases"}
        account={account}
        ready={ready}
        saved={saved}
        onOpen={onOpen}
        onPlay={onPlay}
        onSave={onSave}
        onMenu={onMenu}
      />
      <SyncFeedback
        active={tab === "feedback"}
        entries={entries}
        older={!!before}
        failed={!!failed}
        resetScroll={resetScroll}
        onPlay={onPlaySong}
        onEdit={onEdit}
        onReview={onReview}
        onOpen={onOpen}
        onMenu={onMenu}
      />
    </aside>
  );
}
