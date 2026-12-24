import type { CreatorLine, MetaEntry } from "./ttml-creator-model";
import type { DraftAssist } from "./ttml-assist";
import { isPacked, packText, unpackText } from "./pack-text";
import type { AppleOriginal, Track } from "./types";

// Like amll-ttml-tool's autosave: the latest state per song plus a few dated
// versions. The latest state stays in localStorage so it is written
// synchronously and survives the window closing mid-edit.
export const DRAFT_PREFIX = "lyssna.ttml-draft.";
export const VERSION_LIMIT = 10;
export const VERSION_INTERVAL_MS = 10 * 60_000;

/** The submission a draft edits. */
export interface DraftReview {
  id: string;
  /** The version it was opened from. */
  revision?: string;
  /** Your own, opened to make a reviewer's requested changes. */
  own?: boolean;
  uri: string;
  isrc?: string;
  spotifyUri?: string;
  offsetMs?: number;
  /** Its lines and details as opened. */
  sent: CreatorLine[];
  colors?: [string, string][];
  metadata?: MetaEntry[];
}
export interface Draft {
  lines: CreatorLine[];
  text: string;
  metadata?: MetaEntry[];
  savedAt?: number;
  song?: Track;
  /** The Apple Music sync the draft started from. */
  appleOriginal?: AppleOriginal;
  /** How far the draft's times are ahead of the song's on Lyssna, for a
   *  linked video that starts later or earlier. */
  linkOffset?: number;
  /** Reset to source turned Auto fetch off for this draft. */
  automationPaused?: boolean;
  /** Missing from drafts saved before it was kept. */
  assist?: DraftAssist;
  review?: DraftReview;
}
export interface SavedSong {
  uri: string;
  savedAt?: number;
  song?: Track;
  lines: number;
}
export interface DraftVersion {
  id?: number;
  uri: string;
  savedAt: number;
  lines: CreatorLine[];
  text: string;
  metadata?: MetaEntry[];
  /** Missing from versions saved before they were kept. */
  appleOriginal?: AppleOriginal;
  assist?: DraftAssist;
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeStorage(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function parseDraft(raw: string | null): Draft | null {
  if (!raw) return null;
  try {
    const draft = JSON.parse(unpackText(raw)) as Draft;
    return Array.isArray(draft.lines) && typeof draft.text === "string"
      ? draft
      : null;
  } catch {
    return null;
  }
}

export const loadDraft = (uri: string) =>
  parseDraft(readStorage(DRAFT_PREFIX + uri));

/** Drafts share about five million characters of storage with everything
 *  else the app remembers. */
export const PLAIN_DRAFT_LIMIT = 1_500_000;

/** Packs the drafts of songs other than `uri` once they take up much room, or
 *  whenever `now` is set. Each stays readable, at a fraction of the size. */
export function packDrafts(uri?: string, now = false) {
  try {
    const plain: string[] = [];
    let size = 0;
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(DRAFT_PREFIX) || key === DRAFT_PREFIX + uri)
        continue;
      const value = localStorage.getItem(key);
      if (!value || isPacked(value)) continue;
      plain.push(key);
      size += value.length;
    }
    if (!now && size < PLAIN_DRAFT_LIMIT) return;
    for (const key of plain) {
      const value = localStorage.getItem(key);
      if (!value) continue;
      const packed = packText(value);
      if (packed.length < value.length && unpackText(packed) === value)
        writeStorage(key, packed);
    }
  } catch {
    // The drafts stay as they were.
  }
}

/** Whether the draft was really saved. */
export function writeDraft(uri: string, draft: Draft | null) {
  const key = DRAFT_PREFIX + uri;
  if (!draft) return writeStorage(key, null);
  const value = JSON.stringify(draft);
  if (writeStorage(key, value)) return true;
  packDrafts(uri, true);
  return writeStorage(key, value) || writeStorage(key, packText(value));
}

/** Turns drafts of a decided submission back into ordinary ones. */
export function forgetReview(id: string) {
  for (const { uri } of listDrafts()) {
    const draft = loadDraft(uri);
    if (draft?.review?.id !== id) continue;
    delete draft.review;
    writeDraft(uri, draft);
  }
}

export function listDrafts(): SavedSong[] {
  const songs: SavedSong[] = [];
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(DRAFT_PREFIX)) continue;
      const draft = parseDraft(localStorage.getItem(key));
      if (!draft) continue;
      songs.push({
        uri: key.slice(DRAFT_PREFIX.length),
        savedAt: draft.savedAt,
        song: draft.song,
        lines: draft.lines.length,
      });
    }
  } catch {
    return songs;
  }
  return songs.sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
}

export function newVersionDue(
  last: number | undefined,
  now: number,
  leaving: boolean,
) {
  return leaving || last === undefined || now - last >= VERSION_INTERVAL_MS;
}

/** Ids of versions past the newest `limit`. */
export function staleVersions(versions: DraftVersion[], limit = VERSION_LIMIT) {
  return [...versions]
    .sort((a, b) => b.savedAt - a.savedAt)
    .slice(limit)
    .flatMap((version) => (version.id === undefined ? [] : [version.id]));
}

export function savedLabel(savedAt: number, now = Date.now()) {
  const date = new Date(savedAt);
  const today = new Date(now).toDateString() === date.toDateString();
  const time = date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  return today
    ? time
    : `${date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: date.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric" })}, ${time}`;
}

let database: Promise<IDBDatabase> | undefined;
function openVersions() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("lyssna-ttml-saves", 1);
    request.onupgradeneeded = () =>
      request.result
        .createObjectStore("versions", { keyPath: "id", autoIncrement: true })
        .createIndex("uri", "uri");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      database = undefined;
      reject(new Error("TTML save history is unavailable"));
    };
  }));
}

function done(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = transaction.onabort = () => reject(transaction.error);
  });
}

export async function listVersions(uri: string): Promise<DraftVersion[]> {
  const db = await openVersions();
  const versions = await new Promise<DraftVersion[]>((resolve, reject) => {
    const request = db
      .transaction("versions")
      .objectStore("versions")
      .index("uri")
      .getAll(uri);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return versions.sort((a, b) => b.savedAt - a.savedAt);
}

export async function addVersion(version: DraftVersion) {
  const db = await openVersions();
  const transaction = db.transaction("versions", "readwrite");
  transaction.objectStore("versions").add(version);
  await done(transaction);
  const stale = staleVersions(await listVersions(version.uri));
  if (!stale.length) return;
  const pruning = db.transaction("versions", "readwrite");
  for (const id of stale) pruning.objectStore("versions").delete(id);
  await done(pruning);
}

export async function deleteSaves(uri: string) {
  writeDraft(uri, null);
  const versions = await listVersions(uri).catch(() => []);
  if (!versions.length) return;
  const db = await openVersions();
  const transaction = db.transaction("versions", "readwrite");
  for (const version of versions)
    if (version.id !== undefined)
      transaction.objectStore("versions").delete(version.id);
  await done(transaction);
}
