import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Ellipsis, Eye, EyeOff, MessageCircle } from "lucide-react";
import { Cover } from "./components";
import {
  isReviewerNotification,
  onFeedbackChanged,
} from "./submission-feedback";
import {
  acknowledgeNotifications,
  useNotifications,
} from "./lyssna-notifications";
import {
  decisionLabel,
  isReviewerActivity,
  publicQueue,
  reviewChanges,
  reviewHistory,
  reviewQueue,
  reviewSong,
  reviewSubmission,
  reviewTimeline,
  tierName,
  type PendingSubmission,
  type ReviewSubmission,
} from "./review-api";
import { savedReviewHistory, saveReviewHistory } from "./review-history-cache";
import {
  IGNORE_REASONS,
  ignoredReviews,
  type IgnoreReason,
} from "./review-ignore";
import {
  holderName,
  useQueueLocks,
  type LockHolder,
  type ReviewLock,
} from "./review-lock";
import { SidebarGroup } from "./sidebar-group";
import { SidebarSong, SongSkeleton, type SongActions } from "./sidebar-song";
import { isOwnSubmission } from "./sync-feedback";
import type { Track } from "./types";
import "./review-panel.css";

export const ago = (iso: string) => {
  const minutes = Math.max(0, (Date.now() - Date.parse(iso)) / 60000);
  if (minutes < 60) return `${Math.round(minutes)}m ago`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h ago`;
  return `${Math.round(minutes / 60 / 24)}d ago`;
};
export const who = (submission: ReviewSubmission) =>
  submission.submitter_name ? `@${submission.submitter_name}` : "Deleted user";
/** Coming back to the window fetches a queue older than this again. */
const QUEUE_AGE_MS = 15_000;

export function useReviewSong(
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

/** Loads now, when `revision` rises, and when the window comes back to a
 *  list that has aged. What's shown stays until the new list is in. */
function useSidebarList<T>(
  load: () => Promise<T>,
  active: boolean,
  revision: number,
) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [generation, setGeneration] = useState(0);
  const loadedAt = useRef(0);
  const loader = useRef(load);
  loader.current = load;
  useEffect(() => {
    let live = true;
    loader.current().then(
      (next) => {
        if (!live) return;
        loadedAt.current = Date.now();
        setError("");
        setData(next);
      },
      (why) => live && setError(String(why)),
    );
    return () => {
      live = false;
    };
  }, [revision, generation]);
  useEffect(() => {
    if (!active) return;
    if (loadedAt.current && Date.now() - loadedAt.current > QUEUE_AGE_MS)
      setGeneration((count) => count + 1);
    const back = () => {
      if (!document.hidden && Date.now() - loadedAt.current > QUEUE_AGE_MS)
        setGeneration((count) => count + 1);
    };
    const stop = onFeedbackChanged(() => setGeneration((count) => count + 1));
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      stop();
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [active]);
  return { data, setData, error };
}

interface Activity {
  head?: string;
  checkedAt: number;
  any: boolean;
  mine: boolean;
}
const activityCache = new Map<string, Activity>();
/** Which waiting submissions a reviewer already worked on. Lyssna only says so
 *  per submission, so it is asked a few at a time and remembered. */
function useReviewerActivity(
  rows: ReviewSubmission[] | undefined,
  account: string | null | undefined,
) {
  const [, setChecked] = useState(0);
  useEffect(() => {
    if (!rows || !account) return;
    const left = rows.filter((row) => {
      const known = activityCache.get(`${account} ${row.id}`);
      return (
        !known ||
        (!known.mine &&
          (known.head !== row.head_revision_id ||
            Date.now() - known.checkedAt > 15 * 60_000))
      );
    });
    let live = true;
    let timer: number;
    const next = async () => {
      let failed = false;
      await Promise.all(
        left.splice(0, 3).map(async (row) => {
          try {
            const acts = (await reviewTimeline(row.id)).filter(
              (event) =>
                event.actor_id &&
                event.actor_id !== row.submitter_id &&
                isReviewerActivity(event),
            );
            activityCache.set(`${account} ${row.id}`, {
              head: row.head_revision_id,
              checkedAt: Date.now(),
              any: acts.length > 0,
              mine: acts.some((event) => event.actor_id === account),
            });
          } catch {
            failed = true;
          }
        }),
      );
      if (!live) return;
      setChecked((count) => count + 1);
      if (left.length && !failed) timer = window.setTimeout(next, 3_000);
    };
    if (left.length) timer = window.setTimeout(next, 400);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [rows, account]);
  return (id: string) => activityCache.get(`${account} ${id}`);
}

/** Opens the latest version of a listed submission, one at a time. */
function useOpening(onPick: (submission: ReviewSubmission) => void) {
  const [opening, setOpening] = useState<string>();
  const [error, setError] = useState("");
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const open = async (id: string) => {
    if (opening) return;
    setOpening(id);
    setError("");
    try {
      const latest = await reviewSubmission(id);
      if (live.current) onPick(latest);
    } catch (why) {
      if (live.current) setError(String(why));
    } finally {
      if (live.current) setOpening(undefined);
    }
  };
  return { opening, error, open };
}

/** Everything waiting for a reviewer. */
export function ReviewQueue({
  active,
  account,
  revision,
  onPick,
  onChanged,
}: {
  active: boolean;
  account?: string | null;
  revision: number;
  onPick: (submission: ReviewSubmission) => void;
  /** What waits for review changed, so counts elsewhere refresh. */
  onChanged: () => void;
}) {
  const { entries } = useNotifications();
  const { data, setData, error } = useSidebarList(
    async () => {
      const [priority, backlog, changes] = await Promise.all([
        reviewQueue("priority", 200),
        reviewQueue("backlog", 200),
        reviewChanges().catch(() => []),
      ]);
      const others = (item: ReviewSubmission) =>
        !account || item.submitter_id !== account;
      return {
        pending: [
          ...(priority ?? []).map((item) => ({ ...item, priority: true })),
          ...(backlog ?? []).map((item) => ({ ...item, priority: false })),
        ].filter(others),
        changes: changes.filter(others),
      };
    },
    active,
    revision,
  );
  const locks = useQueueLocks(
    (id) =>
      setData(
        (all) =>
          all && {
            ...all,
            pending: all.pending.filter((item) => item.id !== id),
          },
      ),
    active,
  );
  // The stream's locks once it has sent them, the queue's own until then.
  const lockOf = (item: ReviewSubmission) =>
    locks ? locks[item.id] : item.review_lock;
  const activity = useReviewerActivity(data?.pending, account);
  const {
    opening,
    error: openError,
    open,
  } = useOpening((submission) => {
    void acknowledgeNotifications(
      entries
        .filter(
          (entry) =>
            !entry.read &&
            isReviewerNotification(entry) &&
            entry.payload?.submission_id === submission.id,
        )
        .map((entry) => entry.id),
    ).catch(() => {});
    onPick(submission);
  });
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
    onChanged();
  };
  const restore = (id: string) => {
    ignoredReviews.restore(id);
    closeMenu();
    onChanged();
  };

  const notices = useMemo(() => {
    const about = new Set<string>();
    const replies = new Set<string>();
    for (const entry of entries) {
      const id = entry.payload?.submission_id;
      if (!id || !isReviewerNotification(entry)) continue;
      about.add(id);
      if (!entry.read && entry.kind === "submission.reply") replies.add(id);
    }
    return { about, replies };
  }, [entries]);
  const started = (item: ReviewSubmission) => {
    const lock = lockOf(item);
    if (lock) return lock.user.id === account;
    return activity(item.id)?.mine || notices.about.has(item.id);
  };
  const all = [...(data?.pending ?? []), ...(data?.changes ?? [])];
  const hidden = all.filter((item) => ignored[item.id]).length;
  const shown = (items: ReviewSubmission[]) =>
    items.filter((item) => showIgnored || !ignored[item.id]);
  const pending = shown(data?.pending ?? []);
  const isMine = (item: ReviewSubmission) => !ignored[item.id] && started(item);
  const groups: [string, ReviewSubmission[], boolean?][] = [
    ["Reviews to check", pending.filter(isMine)],
    ["Priority", pending.filter((item) => item.priority && !isMine(item))],
    ["Backlog", pending.filter((item) => !item.priority && !isMine(item))],
    ["Changes requested", shown(data?.changes ?? []), true],
  ];
  return (
    <div className="sidebar-tab" hidden={!active}>
      {(openError || error) && (
        <p className="review-empty wanted-error" role="alert">
          {openError || error}
        </p>
      )}
      {!data && !error && <SongSkeleton rows={6} />}
      {data && !groups.some(([, items]) => items.length) && (
        <p className="review-empty">
          {hidden
            ? "Nothing here you haven't ignored."
            : "Nothing waiting here."}
        </p>
      )}
      {groups.map(
        ([title, items, folded]) =>
          items.length > 0 && (
            <SidebarGroup
              key={title}
              title={title}
              count={items.length}
              urgent={title === "Reviews to check"}
              folded={folded}
            >
              <ul className="review-list">
                {items.map((item) => (
                  <li
                    key={item.id}
                    className={ignored[item.id] ? "ignored" : undefined}
                  >
                    <button
                      type="button"
                      disabled={!!opening}
                      aria-busy={opening === item.id}
                      onClick={() => void open(item.id)}
                    >
                      <ReviewSongRow
                        submission={item}
                        ignored={ignored[item.id]}
                        lock={lockOf(item)}
                        account={account}
                        touched={activity(item.id)?.any}
                        replied={notices.replies.has(item.id)}
                      />
                    </button>
                    <button
                      type="button"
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
                  </li>
                ))}
              </ul>
            </SidebarGroup>
          ),
      )}
      {hidden > 0 && (
        <button
          type="button"
          className="sidebar-text-button"
          onClick={() => setShowIgnored(!showIgnored)}
        >
          {showIgnored ? <EyeOff size={15} /> : <Eye size={15} />}
          <span>{showIgnored ? "Hide ignored" : `Show ${hidden} ignored`}</span>
        </button>
      )}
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
    </div>
  );
}

/** The waiting submissions anyone signed in may see. */
export function PublicQueue({
  active,
  revision,
  onPlay,
  onOpen,
}: SongActions & { active: boolean; revision: number }) {
  const { data, error } = useSidebarList<PendingSubmission[]>(
    publicQueue,
    active,
    revision,
  );
  const others = data?.filter((item) => !isOwnSubmission(item.id));
  return (
    <div className="sidebar-tab" hidden={!active}>
      <p className="review-empty">
        Everyone&rsquo;s syncs waiting for a reviewer, longest waiting first.
      </p>
      {error && (
        <p className="review-empty wanted-error" role="alert">
          {error}
        </p>
      )}
      {!data && !error && <SongSkeleton rows={6} />}
      {others && !others.length && (
        <p className="review-empty">Nothing waiting here.</p>
      )}
      {!!others?.length && (
        <ul className="review-list">
          {others.map((item) => (
            <SidebarSong
              key={item.id}
              song={item}
              onPlay={onPlay}
              onOpen={onOpen}
            >
              <small>Sent {ago(item.submitted_at)}</small>
            </SidebarSong>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Submissions already decided. */
export function ReviewHistory({
  active,
  account,
  revision,
  onPick,
}: {
  active: boolean;
  account?: string | null;
  revision: number;
  onPick: (submission: ReviewSubmission) => void;
}) {
  const [items, setItems] = useState<ReviewSubmission[]>();
  const [failed, setFailed] = useState("");
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [nextOffset, setNextOffset] = useState<number>();
  const { opening, error: openError, open } = useOpening(onPick);
  const historyEnd = useRef<HTMLDivElement>(null);
  // Filters can hide whole pages; after a few in a row that show nothing
  // new, older history waits for a click instead of paging on its own.
  const [paging, setPaging] = useState({ quiet: 0, shown: 0 });
  const [ignoreInstrumentals, setIgnoreInstrumentals] = useState(true);
  const [ignoreSelfApproved, setIgnoreSelfApproved] = useState(true);
  const { entries } = useNotifications();
  const latest = useMemo(() => {
    const heard = new Map<string, number>();
    for (const entry of entries) {
      const id = entry.payload?.submission_id;
      const at = Date.parse(entry.created_at);
      if (id && at > (heard.get(id) ?? 0)) heard.set(id, at);
    }
    return (item: ReviewSubmission) =>
      Math.max(
        Date.parse(item.decided_at ?? item.submitted_at) || 0,
        item.status === "changes_requested"
          ? Date.parse(item.last_activity_at ?? "") || 0
          : 0,
        item.status === "changes_requested" ? (heard.get(item.id) ?? 0) : 0,
      );
  }, [entries]);
  const shown = items
    ?.filter(
      (item) =>
        (!ignoreInstrumentals || !item.instrumental) &&
        (!ignoreSelfApproved ||
          item.status !== "approved" ||
          item.decided_by !== item.submitter_id),
    )
    .sort((a, b) => latest(b) - latest(a));
  useEffect(() => {
    if (!account) return;
    let live = true;
    savedReviewHistory(account).then(
      (saved) => live && saved && setItems((current) => current ?? saved),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [account]);
  useEffect(() => {
    let live = true;
    reviewHistory(offset).then(
      ({ items, nextOffset }) => {
        if (!live) return;
        setFailed("");
        if (!offset && account)
          saveReviewHistory(account, items).catch(() => {});
        setItems((previous) => {
          if (!offset || !previous) return items;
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
  }, [refresh, offset, account]);
  const reload = () => {
    setOffset(0);
    setNextOffset(undefined);
    setPaging({ quiet: 0, shown: 0 });
    setRefresh((count) => count + 1);
  };
  // It stays mounted behind an open submission, so coming back fetches it
  // again rather than showing it as it was.
  const shownBefore = useRef(active);
  useEffect(() => {
    const was = shownBefore.current;
    shownBefore.current = active;
    if (active && !was) reload();
  }, [active]);
  const loaded = useRef(revision);
  useEffect(() => {
    if (loaded.current === revision) return;
    loaded.current = revision;
    reload();
  }, [revision]);
  const shownCount = shown?.length ?? 0;
  const autoPaging = paging.quiet < 3;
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
          timer = window.setTimeout(() => {
            setPaging((last) => ({
              quiet: shownCount > last.shown ? 0 : last.quiet + 1,
              shown: shownCount,
            }));
            setOffset(nextOffset);
          }, 650);
      },
      { root: end.closest(".review-panel"), rootMargin: "160px 0px" },
    );
    observer.observe(end);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [active, autoPaging, failed, nextOffset, offset, opening, shownCount]);
  return (
    <div className="sidebar-tab" hidden={!active}>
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
          <span>Ignore instrumentals</span>
        </label>
        <label>
          <input
            type="checkbox"
            checked={ignoreSelfApproved}
            onChange={(event) =>
              setIgnoreSelfApproved(event.currentTarget.checked)
            }
          />
          <span>Ignore self-approved</span>
        </label>
      </div>
      {(openError || failed) && (
        <p className="review-empty wanted-error" role="alert">
          {openError || failed}
        </p>
      )}
      {!items && !failed && <SongSkeleton rows={6} />}
      {!failed && items && !shownCount && nextOffset === undefined && (
        <p className="review-empty">
          {ignoreInstrumentals || ignoreSelfApproved
            ? "No matching submissions."
            : "No reviewed submissions."}
        </p>
      )}
      {!!shown?.length && (
        <ul className="review-list">
          {shown.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                disabled={!!opening}
                aria-busy={opening === item.id}
                onClick={() => void open(item.id)}
              >
                <ReviewSongRow submission={item} decided />
              </button>
            </li>
          ))}
        </ul>
      )}
      {items &&
        nextOffset !== undefined &&
        !failed &&
        (autoPaging ? (
          <div ref={historyEnd}>
            <SongSkeleton rows={2} />
          </div>
        ) : (
          <button
            type="button"
            className="sidebar-text-button"
            disabled={!!opening}
            onClick={() => {
              setPaging({ quiet: 0, shown: shownCount });
              setOffset(nextOffset);
            }}
          >
            <span>Load older history</span>
          </button>
        ))}
    </div>
  );
}

export function HolderFace({ holder }: { holder: LockHolder }) {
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
  account,
  touched,
  replied,
  decided = false,
}: {
  submission: ReviewSubmission;
  ignored?: IgnoreReason;
  lock?: ReviewLock;
  account?: string | null;
  /** A reviewer commented on it, edited it or decided it before. */
  touched?: boolean;
  /** Its sender answered and nobody read that yet. */
  replied?: boolean;
  /** Listed for its decision. */
  decided?: boolean;
}) {
  const row = useRef<HTMLSpanElement>(null);
  const song = useReviewSong(submission, row);
  const title = decided
    ? submission.song_title
    : (song?.name ?? submission.song_title);
  const decision = decided && decisionLabel(submission.status);
  return (
    <>
      <Cover images={song?.album.images ?? []} className="review-cover" />
      <span className="review-song" ref={row}>
        <strong title={title}>{title}</strong>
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
          <small
            className="submission-status"
            data-decision={submission.status}
          >
            {decision}
            {submission.decided_at && ` · ${ago(submission.decided_at)}`}
          </small>
        )}
        {!decided && submission.status === "changes_requested" && (
          <small className={replied ? "submission-status" : undefined}>
            {replied && "New reply · "}
            {submission.priority
              ? "Keeps its priority place"
              : "In the backlog"}
          </small>
        )}
        {lock && (
          <small className="review-holder">
            <HolderFace holder={lock.user} />
            <span>
              {account && lock.user.id === account
                ? "You're reviewing this"
                : `${holderName(lock.user)} is reviewing`}
            </span>
          </small>
        )}
      </span>
      {touched && (
        <span
          className="review-touched"
          role="img"
          title="A reviewer already worked on this"
          aria-label="A reviewer already worked on this"
        >
          <MessageCircle size={14} aria-hidden="true" />
        </span>
      )}
    </>
  );
}
