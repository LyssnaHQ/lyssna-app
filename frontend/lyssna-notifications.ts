import { useSyncExternalStore } from "react";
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

const EMPTY: readonly LyssnaNotification[] = [];
let entries = EMPTY;
let account: string | undefined;
let knownAccount: string | null | undefined;
let accountInFlight: Promise<string | null> | undefined;
let changedAt = 0;
let generation = 0;
let inFlight: Promise<void> | undefined;
const listeners = new Set<() => void>();
const accountListeners = new Set<() => void>();

const publish = (next: readonly LyssnaNotification[]) => {
  if (entries === next) return;
  entries = next;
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

export async function refreshNotifications(force = false) {
  if (inFlight) return inFlight;
  if (!force && Date.now() - changedAt < 30_000) return;
  const current = generation;
  const request = (async () => {
    const id = await signedIn();
    if (current !== generation) return;
    if (id !== account) {
      account = id;
      publish(EMPTY);
    }
    if (!id) return;
    const next = await rpc<unknown>("lyssna_review", {
      method: "get",
      path: "/v1/me/notifications?limit=200",
    });
    if (current !== generation || account !== id) return;
    if (!Array.isArray(next))
      throw new Error("Lyssna returned an invalid notification list.");
    changedAt = Date.now();
    publish(next as LyssnaNotification[]);
  })();
  inFlight = request;
  try {
    await request;
  } finally {
    if (inFlight === request) inFlight = undefined;
  }
}

export async function acknowledgeNotifications(ids: readonly string[]) {
  const owner = account;
  const selected = new Set(ids);
  const unread = entries
    .filter((entry) => !entry.read && selected.has(entry.id))
    .map((entry) => entry.id);
  // The API reads an empty list as "mark everything read".
  if (!owner || !unread.length) return;
  await rpc("lyssna_review", {
    method: "post",
    path: "/v1/me/notifications/read",
    body: { ids: unread },
  });
  if (account !== owner) return;
  generation++;
  inFlight = undefined;
  changedAt = Date.now();
  publish(
    entries.map((entry) =>
      selected.has(entry.id) ? { ...entry, read: true } : entry,
    ),
  );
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
  refresh();
  return () => {
    window.clearInterval(timer);
    window.removeEventListener("focus", refresh);
    void stop.then((unlisten) => unlisten());
  };
}

export function useNotifications() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => entries,
  );
}
