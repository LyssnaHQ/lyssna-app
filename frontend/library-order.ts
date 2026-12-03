import type { Playlist, PlayerRequest, Settings } from "./types";
import type { AppState } from "./state";
export const DJ_ID = "37i9dQZF1EYkqdzj48dyYq";
export const DJ_PLAYLIST: Playlist = {
  id: DJ_ID,
  name: "DJ",
  images: [],
  owner: { id: "spotify" },
  collaborative: false,
};
export interface LibraryOrder {
  pinned: string[];
  recent: string[];
  items: Playlist[];
  /** When each context was last played here, in Unix milliseconds. */
  played?: Record<string, number>;
}
/** Local Files' entry in `pinned` and `played`. */
export const LOCAL_FILES = "local";
export const emptyOrder = (): LibraryOrder => ({
  pinned: [],
  recent: [],
  items: [],
});
const PLAYED_LIMIT = 64;
export const playedKey = (key: string) =>
  key === LOCAL_FILES ||
  (key.length <= 128 &&
    (key.startsWith("spotify:") || key.startsWith("ytm:")) &&
    !key.includes("..") &&
    /^[A-Za-z0-9:._-]+$/.test(key));
/** Remembers that `context` started playing at `at`, newest 64 kept. */
export function recordPlayed(
  order: LibraryOrder,
  context: string,
  at: number,
): LibraryOrder {
  // Settings refuse the whole save over one context they can't take.
  if (!playedKey(context)) return order;
  const played = Object.entries({ ...order.played, [context]: at })
    .sort((a, b) => b[1] - a[1])
    .slice(0, PLAYED_LIMIT);
  return { ...order, played: Object.fromEntries(played) };
}
export function toggleLocalPin(order: LibraryOrder): LibraryOrder {
  const pinned = order.pinned.includes(LOCAL_FILES)
    ? order.pinned.filter((id) => id !== LOCAL_FILES)
    : [...order.pinned, LOCAL_FILES];
  if (pinned.length > 3)
    throw new Error("Four pins maximum, including Liked Songs.");
  return { ...order, pinned };
}
export function accountOrder(state: AppState): LibraryOrder {
  return (
    state.settings.library_order?.[state.profile?.id ?? ""] ?? emptyOrder()
  );
}
export function libraryItems(state: AppState): Playlist[] {
  const order = accountOrder(state),
    items = new Map(
      [...order.items, DJ_PLAYLIST, ...state.playlists].map((item) => [
        item.id,
        item,
      ]),
    );
  // Playing a playlist reorders it only when it is already saved: Your
  // Library never gains playlists the user did not add.
  const saved = new Set(state.playlists.map((item) => item.id));
  const ids = [
      ...order.pinned.filter((id) => id !== LOCAL_FILES),
      ...order.recent.filter((id) => id === DJ_ID || saved.has(id)),
      DJ_ID,
      ...state.playlists.map((item) => item.id),
    ],
    seen = new Set<string>();
  return ids.flatMap((id) => {
    const item = items.get(id);
    if (!item || seen.has(id)) return [];
    seen.add(id);
    return [item];
  });
}
function remember(order: LibraryOrder, item: Playlist): Playlist[] {
  const items = [item, ...order.items.filter((old) => old.id !== item.id)];
  return [
    ...items.filter((entry) => order.pinned.includes(entry.id)),
    ...items.filter((entry) => !order.pinned.includes(entry.id)).slice(0, 40),
  ];
}
export function recordManualPlay(
  order: LibraryOrder,
  item: Playlist,
): LibraryOrder {
  return {
    ...order,
    recent: [item.id, ...order.recent.filter((id) => id !== item.id)].slice(
      0,
      40,
    ),
    items: remember(order, item),
  };
}
/** Drop a removed playlist from pins, recents and remembered items. */
export function forgetPlaylist(order: LibraryOrder, id: string): LibraryOrder {
  return {
    ...order,
    pinned: order.pinned.filter((item) => item !== id),
    recent: order.recent.filter((item) => item !== id),
    items: order.items.filter((item) => item.id !== id),
  };
}
export function togglePlaylistPin(
  order: LibraryOrder,
  item: Playlist,
): LibraryOrder {
  const pinned = order.pinned.includes(item.id)
    ? order.pinned.filter((id) => id !== item.id)
    : [...order.pinned, item.id];
  if (pinned.length > 3)
    throw new Error("Four pins maximum, including Liked Songs.");
  const next = { ...order, pinned };
  return { ...next, items: remember(next, item) };
}
export function playlistForManualPlay(
  state: AppState,
  request: PlayerRequest,
): Playlist | undefined {
  if (
    !["play_context", "play_home", "play_uris", "dj"].includes(request.command)
  )
    return;
  const spId = request.context?.match(
    /^spotify:playlist:([A-Za-z0-9]{22})$/,
  )?.[1];
  const ytmRaw = request.context?.match(
    /^ytm:playlist:([A-Za-z0-9_-]{2,128})$/,
  )?.[1];
  const id =
    request.command === "dj" ? DJ_ID : (spId ?? (ytmRaw ? `ytm:${ytmRaw}` : undefined));
  if (!id) return;
  const existing = libraryItems(state).find((item) => item.id === id);
  if (existing) return existing;
  const home =
    state.home?.account === state.profile?.id
      ? state.home?.sections
          .flatMap((section) => section.items)
          .find((item) => item.route === `playlist:${id}`)
      : undefined;
  const info =
    state.browse_info?.key === `playlist:${id}` ? state.browse_info : undefined;
  if (!home && !info?.title) return;
  return {
    id,
    name: home?.name || info?.title || "Playlist",
    images: home?.images || info?.images || [],
    owner: { id: info?.playlist?.owner || "spotify" },
    collaborative: false,
  };
}
export function saveAccountOrder(
  state: AppState,
  order: LibraryOrder,
): Partial<Settings> {
  return {
    library_order: {
      ...state.settings.library_order,
      [state.profile!.id]: order,
    },
  };
}

/** Spotify's own Your Library order ("Custom order"): pinned playlists
 *  first, then saved playlists as Spotify lists them, then the rest. */
export function customOrder(
  visible: Playlist[],
  library: Playlist[],
  pinned: string[] = [],
): Playlist[] {
  const place = new Map(library.map((item, index) => [item.id, index]));
  const rank = (item: Playlist) =>
    pinned.includes(item.id)
      ? -1
      : (place.get(item.id) ?? Number.MAX_SAFE_INTEGER);
  return visible
    .map((item, index) => ({ item, index }))
    .sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index)
    .map(({ item }) => item);
}

/** Home without DJ cards, for when DJ cannot play. Sections left empty go. */
export function withoutDJ<
  T extends { sections: { items: { uri: string }[] }[] },
>(home: T | undefined): T | undefined {
  if (!home) return home;
  const uri = `spotify:playlist:${DJ_ID}`;
  return {
    ...home,
    sections: home.sections
      .map((section) => ({
        ...section,
        items: section.items.filter((item) => item.uri !== uri),
      }))
      .filter((section) => section.items.length),
  };
}
