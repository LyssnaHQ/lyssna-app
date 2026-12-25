import { useEffect, useState, useSyncExternalStore } from "react";
import { actingAs } from "./acting-as";
import { rpc, subscribe as subscribeEvents } from "./bridge";

export interface LyssnaNotification {
  id: string;
  kind: string;
  payload?: {
    submission_id?: string;
    song_id?: string;
    song?: string;
    name?: string;
    resubmitted?: boolean;
  };
  read: boolean;
  created_at: string;
}

interface Snapshot {
  entries: readonly LyssnaNotification[];
  /** Every unread one on the account, loaded or not. */
  unread: number;
  /** The last one loaded, while older unread ones are left. */
  before?: string;
  failed?: boolean;
}

const PAGE = 200;
const OLDER_PAGE = 50;
const EMPTY: Snapshot = { entries: [], unread: 0 };
let snapshot = EMPTY;
let account: string | undefined;
let knownAccount: string | null | undefined;
let accountInFlight: Promise<string | null> | undefined;
let changedAt = 0;
let generation = 0;
let inFlight: Promise<void> | undefined;
const listeners = new Set<() => void>();
const accountListeners = new Set<() => void>();

const countUnread = (entries: readonly LyssnaNotification[]) =>
  entries.filter((entry) => !entry.read).length;

const publish = (next: Snapshot) => {
  if (snapshot === next) return;
  snapshot = next;
  listeners.forEach((listener) => listener());
};

export const peekLyssnaAccountId = () => knownAccount;

export function onLyssnaAccountChange(listener: () => void) {
  accountListeners.add(listener);
  return () => {
    accountListeners.delete(listener);
  };
}

/** Cached signed-in Lyssna account ID, cleared on sign-in / sign-out events. */
export function cachedLyssnaAccountId(force = false): Promise<string | null> {
  if (!force && knownAccount !== undefined)
    return Promise.resolve(knownAccount);
  if (accountInFlight) return accountInFlight;
  const current = generation;
  const request = rpc<{ id: string } | null>("lyssna_account")
    .then((value) => {
      const id = value?.id ?? null;
      if (current === generation) knownAccount = id;
      return id;
    })
    .catch(() => knownAccount ?? null)
    .finally(() => {
      if (accountInFlight === request) accountInFlight = undefined;
    });
  accountInFlight = request;
  return request;
}

const signedIn = () => cachedLyssnaAccountId().then((id) => id ?? undefined);

async function load(before?: string) {
  const current = generation;
  const request = (async () => {
    const id = await signedIn();
    if (current !== generation) return;
    if (id !== account) {
      account = id;
      publish(EMPTY);
    }
    if (!id) return;
    const limit = before ? OLDER_PAGE : PAGE;
    const answer = await rpc<{
      entries: LyssnaNotification[];
      unread?: number | null;
    } | null>("lyssna_review", {
      method: "get",
      path: before
        ? `/v1/me/notifications?limit=${limit}&unread=true&before=${before}`
        : `/v1/me/notifications?limit=${limit}`,
    });
    if (current !== generation || account !== id) return;
    if (!Array.isArray(answer?.entries))
      throw new Error("Lyssna returned an invalid notification list.");
    const page = answer.entries;
    const entries = before
      ? [
          ...new Map(
            [...snapshot.entries, ...page].map((entry) => [entry.id, entry]),
          ).values(),
        ]
      : page;
    const loaded = countUnread(entries);
    const unread = Math.max(answer.unread ?? loaded, loaded);
    const last = page.at(-1)?.id;
    if (!before) changedAt = Date.now();
    publish({
      entries,
      unread,
      before:
        page.length === limit && unread > loaded && last !== before
          ? last
          : undefined,
    });
  })().catch((error) => {
    if (current === generation) publish({ ...snapshot, failed: true });
    throw error;
  });
  inFlight = request;
  try {
    await request;
  } finally {
    if (inFlight === request) inFlight = undefined;
  }
}

export async function refreshNotifications(force = false) {
  if (inFlight) return inFlight;
  if (!force && Date.now() - changedAt < 30_000) return;
  return load();
}

export async function loadOlderNotifications() {
  const current = generation;
  await inFlight;
  if (current === generation && snapshot.before) await load(snapshot.before);
}

/** Marks every matching notification read, on pages not loaded yet too. */
export async function acknowledgeEvery(
  matches: (entry: LyssnaNotification) => boolean,
) {
  const current = generation;
  while (current === generation && snapshot.before) {
    const { before } = snapshot;
    await loadOlderNotifications();
    if (snapshot.before === before) break;
  }
  if (current === generation)
    await acknowledgeNotifications(
      snapshot.entries.filter(matches).map((entry) => entry.id),
    );
}

export async function acknowledgeNotifications(ids: readonly string[] | "all") {
  const owner = account;
  const everything = ids === "all";
  const selected = new Set(everything ? [] : ids);
  const unread = snapshot.entries
    .filter((entry) => !entry.read && selected.has(entry.id))
    .map((entry) => entry.id);
  // Someone else's notifications stay as they left them, and the API reads an
  // empty list as "mark everything read", so only "all" may send one.
  if (!owner || actingAs()) return;
  if (everything ? !snapshot.unread : !unread.length) return;
  await rpc("lyssna_review", {
    method: "post",
    path: "/v1/me/notifications/read",
    body: { ids: unread },
  });
  if (account !== owner) return;
  generation++;
  inFlight = undefined;
  changedAt = Date.now();
  const entries = snapshot.entries.map((entry) =>
    everything || selected.has(entry.id) ? { ...entry, read: true } : entry,
  );
  const left = countUnread(entries);
  const total = everything
    ? 0
    : Math.max(left, snapshot.unread - unread.length);
  publish({
    entries,
    unread: total,
    before: total > left ? snapshot.before : undefined,
  });
}

/** Polls the signed-in Lyssna account's notifications while the app runs. */
export function startNotifications() {
  const refresh = () => {
    if (!document.hidden) void refreshNotifications().catch(() => {});
  };
  const stop = subscribeEvents((event) => {
    if (event.type !== "lyssna_account") return;
    generation++;
    inFlight = undefined;
    knownAccount = undefined;
    accountInFlight = undefined;
    changedAt = 0;
    accountListeners.forEach((listener) => listener());
    refresh();
  });
  const timer = window.setInterval(refresh, 5 * 60_000);
  window.addEventListener("focus", refresh);
  window.addEventListener("online", refresh);
  document.addEventListener("visibilitychange", refresh);
  refresh();
  return () => {
    window.clearInterval(timer);
    window.removeEventListener("focus", refresh);
    window.removeEventListener("online", refresh);
    document.removeEventListener("visibilitychange", refresh);
    void stop.then((unlisten) => unlisten());
  };
}

export const peekNotifications = () => snapshot;
export function onNotifications(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useNotifications() {
  return useSyncExternalStore(onNotifications, peekNotifications);
}

/** `undefined` until it is known, `null` when signed out. */
export function useLyssnaAccountId() {
  const [id, setId] = useState(knownAccount);
  useEffect(() => {
    let live = true;
    const read = () =>
      void cachedLyssnaAccountId().then((next) => live && setId(next));
    read();
    const stop = onLyssnaAccountChange(read);
    return () => {
      live = false;
      stop();
    };
  }, []);
  return id;
}
