import { rpc } from "./bridge";
import { stopCloudSettings } from "./cloud-settings";
import type { Settings } from "./types";

/** Marks a data reset for the main window to finish as it loads. */
const PENDING_KEY = "lyssna.pending-reset";
const DATABASES = [
  "lyssna-fonts",
  "spotiflex-fonts",
  "lyssna-ttml-saves",
  "lyssna-review",
];

// Not preferences: the developer setup, connected services, where downloads
// live, the library's arrangement and what was playing.
const KEPT = [
  "client_id",
  "ytm_connected",
  "preferred_provider",
  "browse_provider",
  "offline_location",
  "update_channel",
  "folders",
  "library_order",
  "library_sort",
  "library_folder_sorts",
  "library_view",
  "songs_view",
  "song_sorts",
  "library_width",
  "now_playing_width",
  "now_playing_open",
  "last_view",
  "shuffle",
  "repeat",
  "volume_percent",
  "webview_mixer_volume",
] as const;

/** The Lyrics Creator's own preferences. Everything else it stores is work:
 *  drafts, tapped tempos, learned splits, disputes and the author name. */
export const CREATOR_PREFERENCES = [
  "automate-new-drafts",
  "timing-assistance",
  "auto-detect-bpm",
  "auto-lyrics",
  "auto-times",
  "auto-sections",
  "auto-singers",
  "auto-colors",
  "auto-hyphens",
  "auto-format",
  "auto-explicit",
  "auto-pause",
  "spectrogram",
  "sync-roman",
  "offset",
  "classic-tabs",
  "predict-after-pause",
  "suggested-duet",
  "duet-primary-share",
  "auto-split-new-drafts",
  "show-fix-ing-splits",
  "replay-on-double-click",
  "word-roman",
  "beat-divide",
  "keys",
  "metronome",
  "split-options",
  "replace-options",
  "show-preview",
  "spectrum-palette",
  "spectrum-color-stops",
  "spectrum-height",
  "spectrum-gain",
  "spectrum-follow",
  "spectrum-center",
  "spectrum-every-line",
  "spectrum-pitch-scale",
  "spectrum-volume-scale",
  "spectrum-voice",
  "spectrum-zoom",
  "spectrum-views",
  "unpinned-buttons",
].map((name) => `lyssna.ttml-${name}`);

function keptSettings(current: Settings, allData: boolean) {
  const source = current as unknown as Record<string, unknown>;
  const kept: Record<string, unknown> = {};
  for (const key of KEPT)
    if (source[key] !== undefined) kept[key] = source[key];
  const saved = current.lyrics_animator?.saved;
  if (!allData && saved?.length) kept.lyrics_animator = { saved };
  return kept;
}

/** The native side fills every field left out with its default and sends
 *  the result back as a settings event. Syncing stops first, or the reset
 *  would reach every other device. */
export async function resetSettings(current: Settings) {
  stopCloudSettings();
  await rpc("save_settings", { settings: keptSettings(current, false) });
  for (const key of CREATOR_PREFERENCES) localStorage.removeItem(key);
}

/** The main window reloads to finish, so nothing open can save its drafts
 *  again after they are deleted. */
export async function queueDataReset(current: Settings) {
  stopCloudSettings();
  await rpc("save_settings", { settings: keptSettings(current, true) });
  localStorage.setItem(PENDING_KEY, "data");
  try {
    await rpc("reload_for_reset");
  } catch (error) {
    localStorage.removeItem(PENDING_KEY);
    throw error;
  }
}

function clearDatabase(name: string) {
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(name);
    let absent = false;
    request.onupgradeneeded = (event) => {
      absent = event.oldVersion === 0;
      if (absent) request.transaction?.abort();
    };
    request.onerror = () => (absent ? resolve() : reject(request.error));
    request.onblocked = () => reject(new Error(`Could not open ${name}`));
    request.onsuccess = () => {
      const db = request.result;
      const stores = [...db.objectStoreNames];
      if (!stores.length) {
        db.close();
        return resolve();
      }
      const transaction = db.transaction(stores, "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      for (const store of stores) transaction.objectStore(store).clear();
      db.close();
    };
  });
}

function clearLocalStorage() {
  for (const key of Object.keys(localStorage))
    if (/^lyssna[.:-]/.test(key) && key !== "lyssna.pending-update")
      localStorage.removeItem(key);
}

/** Clears this window's part of a queued data reset before the app is shown;
 *  `finished` settles when the native part is done too, true if all of it
 *  worked. Each part runs even if another fails. */
export async function startDataReset() {
  try {
    if (localStorage.getItem(PENDING_KEY) !== "data") return undefined;
    localStorage.removeItem(PENDING_KEY);
  } catch {
    return undefined;
  }
  const native = Promise.allSettled([
    rpc("clear_saved_data"),
    rpc("lyssna_sign_out"),
  ]);
  const local = await Promise.allSettled([
    (async () => clearLocalStorage())(),
    ...DATABASES.map(clearDatabase),
  ]);
  return {
    finished: native.then((results) =>
      [...local, ...results].every(({ status }) => status === "fulfilled"),
    ),
  };
}
