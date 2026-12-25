import { useSyncExternalStore } from "react";
import { actingAs } from "./acting-as";
import { rpc } from "./bridge";
import {
  cachedLyssnaAccountId,
  onLyssnaAccountChange,
  onNotifications,
  peekLyssnaAccountId,
  peekNotifications,
  type LyssnaNotification,
} from "./lyssna-notifications";
import { playlistCover } from "./lyssna-playlist-cover";
import {
  canReview,
  type ReviewLink,
  type ReviewSubmission,
} from "./review-api";
import { onFeedbackChanged } from "./submission-feedback";
import type { Playlist } from "./types";

export const PLAYLIST_KINDS = {
  submissions: "Submissions",
  contributions: "Contributions",
  reviewed: "Reviewed",
  combined: "Contributions & Reviews",
};
export type PlaylistKind = keyof typeof PLAYLIST_KINDS;
export const withReviews = (kind: PlaylistKind) =>
  kind === "reviewed" || kind === "combined";
/** Songs with less credit than this are left out by default. */
export const minimumShare = (kind: PlaylistKind) =>
  kind === "submissions" ? 30 : 10;

const ORDERS = {
  newest: "Newest approved",
  oldest: "Oldest approved",
  share: "Largest contribution",
  title: "Song title",
  artist: "Artist",
  plays: "Most Lyssna plays",
};
export type PlaylistOrder = keyof typeof ORDERS;
/** Reviewed songs carry no artist, share or play count to sort by. */
export function playlistOrders(kind: PlaylistKind): [PlaylistOrder, string][] {
  const names: Record<PlaylistOrder, string> =
    kind === "submissions"
      ? { ...ORDERS, newest: "Newest first", oldest: "Oldest first" }
      : ORDERS;
  return (Object.entries(names) as [PlaylistOrder, string][]).filter(
    ([order]) =>
      !withReviews(kind) || ["newest", "oldest", "title"].includes(order),
  );
}

export type PlaylistSchedule =
  "upload" | "6" | "12" | "24" | "72" | "168" | "manual";
const SCHEDULES: readonly string[] = [
  "upload",
  "6",
  "12",
  "24",
  "72",
  "168",
  "manual",
] satisfies PlaylistSchedule[];

export interface PlaylistPreferences {
  /** The linked Spotify playlist. */
  id?: string;
  order: PlaylistOrder;
  includeMinor: boolean;
  schedule: PlaylistSchedule;
  /** Songs Lyssna put there; anything else in the playlist is left alone. */
  managed?: string[];
  /** The name Lyssna gave it, or null once the listener picked their own. */
  name?: string | null;
  /** What the cover last sent says. */
  cover?: string;
  /** The release approved for each song, kept past the history's 200 rows. */
  approved?: Record<string, { id: string; at: string }>;
  lastRun?: number;
  count?: number;
}
export interface PlaylistResult {
  tone: "success" | "warning" | "error";
  message: string;
}
export interface PlaylistAccount {
  id: string;
  username: string;
  role: string;
  avatar_url?: string | null;
}

export interface Contribution {
  song_id: string;
  spotify_id?: string;
  title: string;
  artists: string[];
  share: number;
  original: boolean;
  plays: number;
  approved_at?: string;
}

const spotifyId = /^[a-zA-Z0-9]{22}$/;
/** A playlist's ID from its link, URI or the bare ID. */
export function parsePlaylistId(text: string) {
  const id =
    /(?:open\.spotify\.com\/(?:intl-[a-z-]+\/)?playlist\/|^spotify:playlist:)([a-zA-Z0-9]{22})(?![a-zA-Z0-9])/.exec(
      text.trim(),
    )?.[1] ?? text.trim();
  return spotifyId.test(id) ? id : undefined;
}
export const lyssnaPlaylistName = (username: string, kind: PlaylistKind) =>
  `${username}'s Lyssna ${PLAYLIST_KINDS[kind]}`;

const time = (date?: string) => (date ? Date.parse(date) : NaN);
const linkedTrack = (links?: ReviewLink[]) =>
  links?.find(
    (link) => link.platform === "spotify" && spotifyId.test(link.external_id),
  )?.external_id;

/** Other people's syncs this account approved, once per song. */
export function reviewedSongs(rows: ReviewSubmission[], account: string) {
  const songs = new Map<string, Contribution>();
  for (const row of rows) {
    if (
      row.status !== "approved" ||
      row.decided_by !== account ||
      row.submitter_id === account ||
      row.instrumental
    )
      continue;
    const id = linkedTrack(row.proposed_links);
    const date = row.decided_at ?? row.submitted_at;
    const previous = songs.get(row.song_id);
    if (previous && time(previous.approved_at) >= time(date)) {
      previous.spotify_id ??= id;
      continue;
    }
    songs.set(row.song_id, {
      song_id: row.song_id,
      title: row.song_title,
      artists: [],
      share: 0,
      original: false,
      plays: 0,
      approved_at: date,
      spotify_id: id ?? previous?.spotify_id,
    });
  }
  return songs;
}

/** Adds waiting submissions to the credited songs, and plays the release each
 *  was submitted for rather than the song's default one. */
export function withSubmissions(
  credited: Contribution[],
  rows: ReviewSubmission[],
  known: PlaylistPreferences["approved"] = {},
) {
  const approved = { ...known };
  const songs = new Map<string, Contribution>(
    credited.map((song) => [song.song_id, { ...song }]),
  );
  const newest = rows
    .filter((row) => !row.instrumental)
    .sort((a, b) => time(b.submitted_at) - time(a.submitted_at));
  for (const row of newest) {
    const id = linkedTrack(row.proposed_links);
    if (row.status !== "approved" || !id) continue;
    const previous = approved[row.song_id];
    if (!previous || time(previous.at) <= time(row.submitted_at))
      approved[row.song_id] = { id, at: row.submitted_at };
  }
  for (const song of songs.values())
    song.spotify_id = approved[song.song_id]?.id ?? song.spotify_id;
  const chosen = new Set<string>();
  for (const row of newest) {
    if (row.status !== "pending" && row.status !== "changes_requested")
      continue;
    const id = linkedTrack(row.proposed_links);
    const song = songs.get(row.song_id) ?? {
      song_id: row.song_id,
      title: row.song_title,
      artists: [],
      share: 0,
      original: row.kind === "new",
      plays: 0,
      approved_at: row.submitted_at,
    };
    songs.set(row.song_id, song);
    if (!id || chosen.has(row.song_id)) continue;
    chosen.add(row.song_id);
    song.spotify_id = id;
  }
  return { songs: [...songs.values()], approved };
}

/** The playlist's songs in order, and what was left out of it. */
export function choosePlaylistSongs(
  kind: PlaylistKind,
  prefs: Pick<PlaylistPreferences, "order" | "includeMinor">,
  credited: Contribution[],
  reviewed: Map<string, Contribution> = new Map(),
) {
  const minor = (song: Contribution) => song.share < minimumShare(kind);
  const reviews = new Map(reviewed);
  const songs: Contribution[] = [];
  let excluded = 0;
  let includesMinor = false;
  for (const song of kind === "reviewed" ? [] : credited) {
    if (kind !== "submissions" && song.original) continue;
    const review = reviews.get(song.song_id);
    if (!prefs.includeMinor && minor(song)) {
      if (!review) excluded++;
      continue;
    }
    includesMinor ||= minor(song);
    reviews.delete(song.song_id);
    const newer =
      review &&
      !(time(song.approved_at) >= time(review.approved_at)) &&
      review.approved_at;
    songs.push({
      ...song,
      spotify_id: song.spotify_id ?? review?.spotify_id,
      approved_at: newer || song.approved_at,
    });
  }
  songs.push(...reviews.values());
  const compare = (a: Contribution, b: Contribution) => {
    switch (prefs.order) {
      case "artist":
        return a.artists.join(", ").localeCompare(b.artists.join(", "));
      case "title":
        return 0;
      case "share":
        return b.share - a.share;
      case "plays":
        return b.plays - a.plays;
      default:
        if (!a.approved_at || !b.approved_at)
          return Number(!a.approved_at) - Number(!b.approved_at);
        return (
          (time(a.approved_at) - time(b.approved_at)) *
          (prefs.order === "oldest" ? 1 : -1)
        );
    }
  };
  songs.sort(
    (a, b) =>
      compare(a, b) ||
      a.title.localeCompare(b.title) ||
      a.song_id.localeCompare(b.song_id),
  );
  const playable = songs.filter((song) =>
    spotifyId.test(song.spotify_id ?? ""),
  );
  return {
    tracks: [
      ...new Set(playable.map((song) => `spotify:track:${song.spotify_id}`)),
    ],
    missing: songs.length - playable.length,
    excluded,
    includesMinor,
  };
}

/** When the playlist should next refresh by itself. */
export function playlistDue(
  kind: PlaylistKind,
  prefs: PlaylistPreferences,
  { startedAt, changedAt }: { startedAt: number; changedAt: number },
) {
  if (!prefs.id || prefs.schedule === "manual") return;
  const lastRun = prefs.lastRun ?? 0;
  if (prefs.schedule !== "upload")
    return lastRun + Number(prefs.schedule) * 3_600_000;
  // Something sent from another computer brings no notification while it waits.
  const catchUp = kind === "submissions" && lastRun < startedAt;
  const changed = Math.max(changedAt, catchUp ? startedAt : 0);
  if (changed > lastRun) return Math.max(changed + 5000, lastRun + 60_000);
}

/** The latest review decision that changes what belongs in the playlist. */
export function lastDecision(
  kind: PlaylistKind,
  entries: readonly LyssnaNotification[],
) {
  if (kind === "reviewed") return 0;
  const decisions = ["submission.approved"];
  if (kind === "submissions")
    decisions.push(
      "submission.rejected",
      "submission.replaced",
      "submission.withdrawn",
    );
  return entries.reduce(
    (latest, entry) =>
      decisions.includes(entry.kind)
        ? Math.max(latest, time(entry.created_at) || 0)
        : latest,
    0,
  );
}

const DEFAULTS: PlaylistPreferences = {
  order: "newest",
  includeMinor: false,
  schedule: "upload",
};
let spotify: string | undefined;
let library: Playlist[] = [];
const running = new Map<string, Promise<PlaylistResult>>();
const listeners = new Set<() => void>();
let version = 0;
const changed = () => {
  version++;
  listeners.forEach((listener) => listener());
};

const storageKey = (account: string, kind: PlaylistKind) =>
  `lyssna.playlist.${kind}.${account}.${spotify}`;

export function readPlaylist(
  account: string,
  kind: PlaylistKind,
): PlaylistPreferences {
  try {
    const saved = JSON.parse(
      localStorage.getItem(storageKey(account, kind)) ?? "{}",
    ) as Partial<PlaylistPreferences>;
    return {
      ...DEFAULTS,
      ...saved,
      id: saved.id && spotifyId.test(saved.id) ? saved.id : undefined,
      order: saved.order && saved.order in ORDERS ? saved.order : "newest",
      schedule:
        saved.schedule && SCHEDULES.includes(saved.schedule)
          ? saved.schedule
          : "upload",
    };
  } catch {
    return DEFAULTS;
  }
}
function save(
  account: string,
  kind: PlaylistKind,
  patch: Partial<PlaylistPreferences>,
) {
  const next = { ...readPlaylist(account, kind), ...patch };
  localStorage.setItem(storageKey(account, kind), JSON.stringify(next));
  changed();
}

export function setSpotifyLibrary(
  account?: string,
  playlists: Playlist[] = [],
) {
  spotify = account;
  library = playlists;
  changed();
}

/** Kinds never set up here that one playlist in the library is already named
 *  for. Unlinking keeps a record, so those stay unlinked. */
export function reconnectPlaylists(account: PlaylistAccount) {
  const kinds = Object.keys(PLAYLIST_KINDS) as PlaylistKind[];
  const used = new Set(kinds.map((kind) => readPlaylist(account.id, kind).id));
  for (const kind of kinds) {
    const key = storageKey(account.id, kind);
    if (withReviews(kind) && !canReview(account.role)) continue;
    if (localStorage.getItem(key) !== null || running.has(key)) continue;
    const matches = matchingPlaylists(account.username, kind);
    if (matches.length !== 1 || used.has(matches[0].id)) continue;
    const name = lyssnaPlaylistName(account.username, kind);
    save(account.id, kind, {
      id: matches[0].id,
      name: matches[0].name === name ? name : null,
      lastRun: Date.now(),
    });
  }
}

/** Playlists of the listener's own that already carry the Lyssna name. */
export function matchingPlaylists(username: string, kind: PlaylistKind) {
  const normal = (name: string) =>
    name.trim().replaceAll("’", "'").toLowerCase();
  const name = normal(lyssnaPlaylistName(username, kind));
  return library.filter(
    (playlist) =>
      spotifyId.test(playlist.id) &&
      playlist.owner.id === spotify &&
      normal(playlist.name) === name,
  );
}

const get = <T>(path: string) =>
  rpc<T>("lyssna_review", { method: "get", path });
const PAGE = 200;

/** Every page of a list, or an error: part of one would drop songs. */
async function everyPage<T>(
  path: string,
  key: (row: T) => string,
  guard: () => void,
) {
  const rows = new Map<string, T>();
  for (let offset = 0; ; offset += PAGE) {
    guard();
    const page = await get<T[]>(`${path}limit=${PAGE}&offset=${offset}`);
    if (!Array.isArray(page)) throw new Error("Lyssna sent an invalid list.");
    for (const row of page) {
      if (!key(row) || rows.has(key(row)))
        throw new Error("The list changed while loading. Refresh again.");
      rows.set(key(row), row);
    }
    if (page.length < PAGE) return [...rows.values()];
  }
}

async function addTracks(songs: Iterable<Contribution>, guard: () => void) {
  for (const song of songs) {
    if (song.spotify_id) continue;
    guard();
    try {
      const { links } = await get<{ links?: ReviewLink[] }>(
        `/v1/songs/${song.song_id}`,
      );
      song.spotify_id = linkedTrack(links);
    } catch (error) {
      if (!/not found/i.test(String(error))) throw error;
    }
  }
}

async function chooseSongs(
  kind: PlaylistKind,
  account: string,
  prefs: PlaylistPreferences,
  guard: () => void,
) {
  let credited: Contribution[] = [];
  if (kind !== "reviewed")
    credited = await everyPage<Contribution>(
      `/v1/users/${account}/contributions?`,
      (song) => song.song_id,
      guard,
    );
  let approved = prefs.approved;
  if (kind === "submissions") {
    guard();
    const rows = await get<ReviewSubmission[]>(
      `/v1/me/submissions?limit=${PAGE}`,
    );
    if (
      !Array.isArray(rows) ||
      rows.some((row) => row.submitter_id !== account)
    )
      throw new Error("Lyssna sent an invalid list.");
    const merged = withSubmissions(credited, rows, approved);
    credited = merged.songs;
    approved = merged.approved;
    if (prefs.includeMinor) await addTracks(credited, guard);
  }
  let reviewed: Map<string, Contribution> | undefined;
  if (withReviews(kind)) {
    reviewed = reviewedSongs(
      await everyPage<ReviewSubmission>(
        "/v1/submissions?status=approved&",
        (row) => row.id,
        guard,
      ),
      account,
    );
    await addTracks(reviewed.values(), guard);
  }
  guard();
  return { approved, ...choosePlaylistSongs(kind, prefs, credited, reviewed) };
}

const plural = (count: number) => (count === 1 ? "1 song" : `${count} songs`);
const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

async function sync(
  account: PlaylistAccount,
  kind: PlaylistKind,
  link?: string,
): Promise<PlaylistResult> {
  const listener = spotify;
  const guard = () => {
    if (actingAs())
      throw new Error(
        "Stop acting as another account to update your playlists.",
      );
    if (
      !listener ||
      spotify !== listener ||
      (peekLyssnaAccountId() ?? account.id) !== account.id
    )
      throw new Error("Your account changed. Refresh again.");
  };
  guard();
  const store = (patch: Partial<PlaylistPreferences>) => {
    guard();
    save(account.id, kind, patch);
  };
  const prefs = readPlaylist(account.id, kind);
  const name = lyssnaPlaylistName(account.username, kind);
  if (
    link &&
    (Object.keys(PLAYLIST_KINDS) as PlaylistKind[]).some(
      (other) => other !== kind && readPlaylist(account.id, other).id === link,
    )
  )
    throw new Error("That playlist is already used for another type.");
  if (
    link &&
    !library.some(
      (playlist) => playlist.id === link && playlist.owner.id === listener,
    )
  )
    throw new Error("Choose a playlist you own from your library.");
  const { tracks, missing, excluded, includesMinor, approved } =
    await chooseSongs(kind, account.id, prefs, guard);
  const notes = [
    excluded && `${plural(excluded)} under ${minimumShare(kind)}% left out.`,
    missing && `${plural(missing)} without a Spotify link skipped.`,
  ].filter(Boolean);
  const answer = (tone: PlaylistResult["tone"], message: string) => ({
    tone,
    message: [message, ...notes].join(" "),
  });
  if (!tracks.length)
    return answer("warning", "No songs to add yet, so nothing changed.");
  let id = prefs.id ?? link;
  if (!id) {
    if (matchingPlaylists(account.username, kind).length)
      throw new Error("You already have a playlist with this name. Link it.");
    id = await rpc<string>("lyssna_playlist_create", { name });
    store({ id, name, managed: tracks });
  } else if (prefs.id)
    // An interrupted refresh still knows every song it may have added.
    store({ managed: [...new Set([...(prefs.managed ?? []), ...tracks])] });
  await rpc("lyssna_playlist_sync", {
    id,
    managed: prefs.managed ?? [],
    tracks,
  });
  store({ id, managed: tracks, count: tracks.length, approved });

  const named = readPlaylist(account.id, kind).name;
  if (named !== null && named !== name) {
    const current = await rpc<string>("lyssna_playlist_rename", {
      id,
      from: named ?? name,
      to: name,
    });
    store({ name: current === name ? name : null });
  }
  const order =
    playlistOrders(kind).find(([value]) => value === prefs.order)?.[1] ?? "";
  const filter = includesMinor ? "Includes minor contributions" : "";
  const cover = JSON.stringify([
    kind,
    account.username,
    order,
    filter,
    account.avatar_url,
  ]);
  if (cover !== prefs.cover)
    try {
      const image = await playlistCover(
        kind,
        account.username,
        order,
        filter,
        account.avatar_url ?? undefined,
      );
      guard();
      await rpc("lyssna_playlist_cover", { id, cover: image });
      store({ cover });
    } catch (error) {
      return answer(
        "warning",
        `${plural(tracks.length)} synced, but the cover wasn't updated: ${reason(error)}`,
      );
    }
  return answer("success", `${plural(tracks.length)} synced.`);
}

export function refreshPlaylist(
  account: PlaylistAccount,
  kind: PlaylistKind,
  link?: string,
) {
  const key = storageKey(account.id, kind);
  const current = running.get(key);
  if (current) return current;
  const job = (async () => {
    const started = Date.now();
    try {
      const result = await sync(account, kind, link);
      return result;
    } finally {
      // Also after a failure, so a broken playlist isn't retried in a loop.
      if (key === storageKey(account.id, kind))
        save(account.id, kind, { lastRun: started });
    }
  })()
    .catch((error): PlaylistResult => ({
      tone: "error",
      message: reason(error),
    }))
    .finally(() => {
      running.delete(key);
      changed();
    });
  running.set(key, job);
  changed();
  return job;
}

export const playlistRunning = (account: string, kind: PlaylistKind) =>
  running.has(storageKey(account, kind));

export function changePlaylist(
  account: string,
  kind: PlaylistKind,
  patch: Partial<
    Pick<PlaylistPreferences, "order" | "includeMinor" | "schedule">
  >,
) {
  save(account, kind, patch);
}
/** Forgets the playlist; it stays in Spotify as it is. */
export function unlinkPlaylist(account: string, kind: PlaylistKind) {
  const { order, includeMinor, schedule } = readPlaylist(account, kind);
  localStorage.setItem(
    storageKey(account, kind),
    JSON.stringify({ order, includeMinor, schedule }),
  );
  changed();
}

export const usePlaylistChanges = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
  );

const changedAt: Partial<Record<PlaylistKind, number>> = {};
const touched = (kinds: PlaylistKind[]) => {
  for (const kind of kinds) changedAt[kind] = Date.now();
  changed();
};
/** The reviewer signed in here approved someone's sync. */
export const syncApproved = () => touched(["reviewed", "combined"]);

/** Keeps linked playlists refreshed while the app runs. */
export function startLyssnaPlaylists() {
  const startedAt = Date.now();
  const kinds = Object.keys(PLAYLIST_KINDS) as PlaylistKind[];
  // Spotify may still be connecting when the app opens.
  const retries: Partial<Record<PlaylistKind, { at: number; tries: number }>> =
    {};
  let timer: number | undefined;
  let stopped = false;
  let checking = false;
  let again = false;
  let searched: { place?: string; library?: Playlist[] } = {};
  const check = async () => {
    window.clearTimeout(timer);
    if (checking) {
      again = true;
      return;
    }
    checking = true;
    try {
      if (!spotify || actingAs() || !navigator.onLine) return;
      const id = await cachedLyssnaAccountId();
      if (!id || stopped) return;
      const place = `${id} ${spotify}`;
      if (
        library.length &&
        (searched.place !== place || searched.library !== library)
      ) {
        const checked = library;
        const account = await rpc<PlaylistAccount | null>("lyssna_account");
        if (stopped || actingAs() || account?.id !== id) return;
        if (library === checked && `${id} ${spotify}` === place) {
          searched = { place, library };
          reconnectPlaylists(account);
        }
      }
      let next = Infinity;
      for (const kind of kinds) {
        if (playlistRunning(id, kind)) continue;
        const due = playlistDue(kind, readPlaylist(id, kind), {
          startedAt,
          changedAt: Math.max(
            changedAt[kind] ?? 0,
            lastDecision(kind, peekNotifications().entries),
          ),
        });
        const at = retries[kind]?.at ?? due;
        if (at === undefined) continue;
        if (at > Date.now()) {
          next = Math.min(next, at);
          continue;
        }
        const account = await rpc<PlaylistAccount | null>("lyssna_account");
        if (stopped || !account || account.id !== id) return;
        if (withReviews(kind) && !canReview(account.role)) continue;
        const { tone } = await refreshPlaylist(account, kind);
        const tries = (retries[kind]?.tries ?? 0) + 1;
        if (tone === "error" && tries < 4) {
          retries[kind] = { at: Date.now() + 30_000 * 2 ** tries, tries };
          next = Math.min(next, retries[kind].at);
        } else delete retries[kind];
      }
      if (next < Infinity && !stopped)
        timer = window.setTimeout(
          () => void check(),
          Math.min(next - Date.now(), 7 * 86_400_000),
        );
    } catch {
      timer = window.setTimeout(() => void check(), 5 * 60_000);
    } finally {
      checking = false;
      if (again && !stopped) {
        again = false;
        void check();
      }
    }
  };
  const update = () => void check();
  listeners.add(update);
  const stops = [
    onNotifications(update),
    onLyssnaAccountChange(update),
    onFeedbackChanged(() =>
      touched(["submissions", "contributions", "combined"]),
    ),
  ];
  window.addEventListener("online", update);
  update();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    listeners.delete(update);
    stops.forEach((stop) => stop());
    window.removeEventListener("online", update);
  };
}
