import { useSyncExternalStore } from "react";
import { rpc } from "./bridge";
import type { Artist, Artwork } from "./types";

export interface Release {
  id: string;
  uri: string;
  name: string;
  album_type: string;
  artists: Artist[];
  images: Artwork[];
  released: string;
  new: boolean;
  playable?: boolean;
}
export type ReleaseKind = "all" | "music" | "podcasts";
interface ReleasePage {
  items: Release[];
  next?: number | null;
}

export async function releasePage(
  kind: ReleaseKind,
  offset = 0,
  limit = 24,
): Promise<ReleasePage> {
  const page = await rpc<ReleasePage>("whats_new", { kind, offset, limit });
  return {
    items: page.items,
    next: page.next && page.next > offset ? page.next : undefined,
  };
}

const EVERY = 15 * 60_000;
const listeners = new Set<() => void>();
let unseen: ReadonlySet<string> = new Set();
let request = 0;
const publish = (next: ReadonlySet<string>) => {
  unseen = next;
  listeners.forEach((listener) => listener());
};

async function count() {
  const current = ++request;
  const found = new Set<string>();
  let offset = 0;
  // Seen releases can come before unseen ones, so look past the first page.
  for (let page = 0; page < 3 && found.size < 100; page++) {
    const { items, next } = await releasePage("all", offset, 100);
    if (current !== request) return;
    for (const item of items) if (item.new && item.id) found.add(item.id);
    if (!next) break;
    offset = next;
  }
  publish(found);
}

/** Tells Spotify these were shown, so its own apps drop them too. */
export async function markSeen(items: readonly Release[]) {
  const ids = items.filter((item) => item.new && item.id).map(({ id }) => id);
  if (!ids.length) return;
  await rpc("whats_new_seen", { ids });
  request++;
  const shown = new Set(ids);
  publish(new Set([...unseen].filter((id) => !shown.has(id))));
}

/** Counts unseen releases for the signed-in account while it stays ready. */
export function watchReleases() {
  const refresh = () => void count().catch(() => {});
  refresh();
  const timer = window.setInterval(refresh, EVERY);
  return () => {
    window.clearInterval(timer);
    request++;
    publish(new Set());
  };
}

export const useUnseenReleases = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => unseen.size,
  );
