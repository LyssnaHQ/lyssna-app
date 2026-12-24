import { useEffect, useRef, useState } from "react";
import { rpc, subscribe } from "./bridge";
import {
  cachedLyssnaAccountId,
  peekLyssnaAccountId,
} from "./lyssna-notifications";
import { reviewEditor } from "./review-editor";

// The review lock: the reviewer working on a submission. Opening a submission takes it, the open event stream
// keeps it alive, and going back to the queue releases it. Only its holder can decide; another reviewer takes
// it over first, which Lyssna logs to its Discord.

export interface LockHolder {
  id: string;
  username: string;
  avatar_url?: string;
}

export interface ReviewLock {
  submission_id: string;
  user: LockHolder;
  taken_at: string;
  expires_at: string;
}

interface LockState {
  lock: ReviewLock | null;
  ours: boolean;
  can_take_over: boolean;
}

interface LockEvent {
  submission_id: string;
  lock: ReviewLock | null;
  reason:
    | "taken"
    | "takeover"
    | "renewed"
    | "released"
    | "left"
    | "expired"
    | "closed";
  previous?: LockHolder;
  status?: string;
}

const review = <T>(method: "post" | "delete", path: string, body?: object) =>
  rpc<T>("lyssna_review", { method, path, body });

export const takeReviewLock = (id: string, takeover = false) =>
  review<LockState>("post", `/v1/submissions/${id}/review-lock`, { takeover });
export const releaseReviewLock = (id: string) =>
  review<null>("delete", `/v1/submissions/${id}/review-lock`);

let nextStream = 0;
/** Follows a review event stream until the returned function is called. */
export function watchLyssna(
  path: string,
  on: (event: string, data: unknown) => void,
) {
  const stream = `review-${++nextStream}`;
  let stopped = false;
  const unlisten = subscribe((event) => {
    if (event.type === "review_event" && event.stream === stream)
      on(event.event, event.data);
  });
  void rpc("lyssna_review_watch", { stream, path }).catch(() => {});
  return () => {
    if (stopped) return;
    stopped = true;
    void rpc("lyssna_review_unwatch", { stream }).catch(() => {});
    void unlisten.then((stop) => stop());
  };
}

const RELEASE_RETRY_MS = 2_000;
/** Gives a lock back after its review closed, trying twice. */
async function letGo(id: string, holder: string, onFailed: () => void) {
  // Another account can't release it; it runs out on its own.
  const switched = () => {
    const now = peekLyssnaAccountId();
    return !!now && now !== holder;
  };
  if (switched()) return;
  try {
    await releaseReviewLock(id);
  } catch {
    await new Promise((wait) => window.setTimeout(wait, RELEASE_RETRY_MS));
    if (switched() || peekLyssnaAccountId() === null) return;
    await releaseReviewLock(id).catch(onFailed);
  }
}

// The TTML Creator can keep a submission open after the sidebar moves on to
// something else, and its lock lasts as long as one of them has it open.
let kept: { id: string; stop: (release: boolean) => void } | undefined;
function keepWhileEditing(id: string, mine: string, onFailed: () => void) {
  let timer: number | undefined;
  const stop = (release: boolean) => {
    if (kept?.stop !== stop) return;
    kept = undefined;
    window.clearTimeout(timer);
    unwatch();
    unsubscribe();
    if (release) void letGo(id, mine, onFailed);
  };
  const unwatch = watchLyssna(
    `/v1/submissions/${id}/review-lock/events`,
    (_, data) => {
      const { lock } = data as { lock: ReviewLock | null };
      if (lock?.user.id !== mine) stop(false);
    },
  );
  const unsubscribe = reviewEditor.subscribe(() => {
    window.clearTimeout(timer);
    // The editor republishes its draft, so one gone for a moment isn't closed.
    if (reviewEditor.draft()?.id !== id)
      timer = window.setTimeout(() => stop(true), 1_000);
  });
  kept = { id, stop };
}

export const holderName = (holder: LockHolder) =>
  holder.username ? `@${holder.username}` : "A deleted account";

/** Every review lock, kept current, for the queue. Closed submissions are
 *  reported so the queue can drop them. */
export function useQueueLocks(onClosed: (id: string) => void, active: boolean) {
  // null until the stream has said which locks there are
  const [locks, setLocks] = useState<Record<string, ReviewLock> | null>(null);
  const closed = useRef(onClosed);
  closed.current = onClosed;
  useEffect(() => {
    if (!active) {
      setLocks(null);
      return;
    }
    return watchLyssna("/v1/queue/events", (event, data) => {
      if (event === "locks") {
        const all = (data as { locks: ReviewLock[] }).locks ?? [];
        setLocks(
          Object.fromEntries(all.map((lock) => [lock.submission_id, lock])),
        );
        return;
      }
      const change = data as LockEvent;
      setLocks((current) => {
        if (!current) return current;
        const next = { ...current };
        if (change.lock) next[change.submission_id] = change.lock;
        else delete next[change.submission_id];
        return next;
      });
      if (event === "closed") closed.current(change.submission_id);
    });
  }, [active]);
  return locks;
}

export interface ReviewLockView {
  lock: ReviewLock | null;
  /** This reviewer holds the lock. */
  ours: boolean;
  /** Nobody else holds it, so this reviewer may decide. */
  free: boolean;
  canTakeOver: boolean;
  busy: boolean;
  /** Why this reviewer lost the lock, when they did. */
  lost?: string;
  error?: string;
  take(): void;
  takeOver(): void;
  release(): void;
}

/** One submission's lock while it is open. A pending submission's free lock is
 *  taken on opening, unless the reviewer sent it; the lock is released when
 *  neither the panel nor the editor has it open. */
export function useReviewLock(
  submissionId: string,
  submitterId: string,
  autoTake: boolean,
  /** The song is known to play here, so opening the review takes it. */
  playable: boolean,
  onClosed: () => void,
  onReleaseFailed: () => void,
  /** The review stays open, only its panel is going away. */
  staysOpen: () => boolean,
): ReviewLockView {
  const [lock, setLock] = useState<ReviewLock | null>(null);
  const [mine, setMine] = useState<string>();
  const mineRef = useRef(mine);
  mineRef.current = mine;
  const [canTakeOver, setCanTakeOver] = useState(true);
  const [busy, setBusy] = useState(false);
  const [lost, setLost] = useState<string>();
  const [error, setError] = useState<string>();
  const holdBack = useRef(!autoTake);
  const held = useRef(false);
  const closed = useRef(onClosed);
  closed.current = onClosed;
  const releaseFailed = useRef(onReleaseFailed);
  releaseFailed.current = onReleaseFailed;
  const stays = useRef(staysOpen);
  stays.current = staysOpen;
  const open = useRef(true);
  // Counts the times Lyssna said nobody holds it; 0 while someone does.
  const [vacant, setVacant] = useState(0);

  const ours = !!lock && !!mine && lock.user.id === mine;
  held.current = ours;

  const take = async (takeover: boolean) => {
    setBusy(true);
    setError(undefined);
    try {
      const state = await takeReviewLock(submissionId, takeover);
      if (!open.current) {
        if (state.ours && state.lock)
          void letGo(submissionId, state.lock.user.id, releaseFailed.current);
        return;
      }
      setLock(state.lock);
      setCanTakeOver(state.can_take_over);
      if (state.ours && state.lock) {
        setMine(state.lock.user.id);
        holdBack.current = false;
        setLost(undefined);
      }
    } catch (failure) {
      setError(String(failure));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    let live = true;
    open.current = true;
    if (kept && kept.id !== submissionId) kept.stop(true);
    void cachedLyssnaAccountId().then((id) => live && id && setMine(id));
    const stop = watchLyssna(
      `/v1/submissions/${submissionId}/review-lock/events`,
      (event, data) => {
        if (!live) return;
        if (event === "state") {
          const state = data as LockState;
          setLock(state.lock);
          setCanTakeOver(state.can_take_over);
          setVacant((times) => (state.lock ? 0 : times + 1));
          kept?.stop(false);
          return;
        }
        if (event === "closed") {
          setLock(null);
          closed.current();
          return;
        }
        const change = data as LockEvent;
        if (held.current && change.lock?.user.id !== mineRef.current) {
          holdBack.current = true;
          if (change.reason === "takeover" && change.lock)
            setLost(`${holderName(change.lock.user)} took over this review.`);
          else if (change.reason === "expired")
            setLost("Your review lock ran out.");
        }
        setLock(change.lock);
        setVacant(0);
      },
    );
    return () => {
      live = false;
      open.current = false;
      const holder = mineRef.current;
      const failed = releaseFailed.current;
      if (kept?.id === submissionId) {
        if (!stays.current()) kept.stop(true);
      } else if (held.current && holder) {
        if (stays.current()) keepWhileEditing(submissionId, holder, failed);
        else void letGo(submissionId, holder, failed);
      }
      stop();
    };
  }, [submissionId]);

  // A reviewer reading their own submission doesn't hold it up.
  const mayTake = playable && !!mine && mine !== submitterId;
  useEffect(() => {
    if (vacant && mayTake && !holdBack.current) void take(false);
  }, [vacant, mayTake]);

  return {
    lock,
    ours,
    free: !lock || ours,
    canTakeOver,
    busy,
    lost,
    error,
    take: () => void take(false),
    takeOver: () => void take(true),
    release: () => {
      setBusy(true);
      setError(undefined);
      releaseReviewLock(submissionId)
        .then(() => {
          holdBack.current = true;
          setLock(null);
        })
        .catch((failure) => setError(String(failure)))
        .finally(() => setBusy(false));
    },
  };
}
