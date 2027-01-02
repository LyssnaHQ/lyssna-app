/** Where the settings window remembers its tab; a sign Lyssna was used before. */
const PLACE_KEY = "lyssna.settings-place";
const STORE_KEY = "lyssna.settings-badges";
const LIFETIME = 24 * 60 * 60 * 1000;

// Named by a setting row's key. Raise the revision to tag a row again.
const revisions: Record<string, { revision: number; label?: "Updated" }> = {
  lyssna: { revision: 1, label: "Updated" },
  "cloud-settings": { revision: 1 },
  "lyssna-playlists": { revision: 2, label: "Updated" },
  "playlist-folders-on": { revision: 1 },
  lyrics_snowfall: { revision: 1, label: "Updated" },
  lyrics_snow_density: { revision: 1 },
  lyrics_snow_size: { revision: 1 },
  lyrics_snow_speed: { revision: 1 },
  lyrics_snow_wind: { revision: 1 },
  lyrics_snow_music: { revision: 1 },
  lyrics_snow_frost: { revision: 1 },
  lyrics_snow_glow: { revision: 1 },
  lyrics_new_year_countdown: { revision: 3, label: "Updated" },
  lyrics_new_year_fireworks: { revision: 2, label: "Updated" },
  lyrics_new_year_firework_volume: { revision: 5, label: "Updated" },
  lyrics_new_year_lower_music: { revision: 3, label: "Updated" },
  lyrics_new_year_every_midnight: { revision: 2, label: "Updated" },
  seasonal_offset_minutes: { revision: 1 },
  offset: { revision: 1, label: "Updated" },
  lyrics_compact_snap: { revision: 1 },
  lyrics_interactive_menu: { revision: 1 },
  lyrics_text_blur: { revision: 1 },
  experimental_word_sync: { revision: 1, label: "Updated" },
  split_existing_words: { revision: 2, label: "Updated" },
  show_connection_status: { revision: 1 },
  lyrics_sections: { revision: 3, label: "Updated" },
  "pinned-footer": { revision: 2, label: "Updated" },
  sources: { revision: 1, label: "Updated" },
  escape: { revision: 1, label: "Updated" },
  lyrics_display_uncurated: { revision: 1 },
  "apple-sync": { revision: 1 },
  lyrics_rainbow: { revision: 1 },
  gravity_max_rotation: { revision: 1 },
  gravity_rotation_speed: { revision: 1 },
  gravity_bounce: { revision: 1 },
  gravity_current_line: { revision: 1 },
  lyrics_translations: { revision: 1, label: "Updated" },
  lyrics_translate: { revision: 1 },
  romanization_below: { revision: 1, label: "Updated" },
  "word-filter": { revision: 1, label: "Updated" },
  animator: { revision: 1, label: "Updated" },
  fullscreen_remember_state: { revision: 1 },
  fullscreen_f_shortcut: { revision: 1 },
  diagnostic_logging: { revision: 1 },
  "diagnostic-export": { revision: 1 },
  reset: { revision: 1, label: "Updated" },
  lyrics_popout_button: { revision: 1 },
  "lyrics-cache": { revision: 1, label: "Updated" },
  animated_covers: { revision: 1, label: "Updated" },
  "canvas-frame": { revision: 1 },
  lyric_font: { revision: 2, label: "Updated" },
  ui_font: { revision: 2, label: "Updated" },
  automate: { revision: 1, label: "Updated" },
  "creator-auto-lyrics": { revision: 1 },
  "creator-auto-times": { revision: 1 },
  "creator-auto-sections": { revision: 1 },
  "creator-auto-singers": { revision: 1 },
  "creator-auto-colors": { revision: 1 },
  "creator-auto-hyphens": { revision: 1 },
  "creator-auto-format": { revision: 1 },
  "creator-auto-explicit": { revision: 1 },
  "creator-auto-pause": { revision: 1 },
  "auto-split": { revision: 1, label: "Updated" },
  "fix-splits": { revision: 1, label: "Updated" },
  "suggest-duet": { revision: 1, label: "Updated" },
  predictive: { revision: 1, label: "Updated" },
  "creator-buttons-files": { revision: 1 },
  "creator-buttons-timing": { revision: 1 },
  "creator-buttons-editing": { revision: 1 },
  "creator-buttons-spectrogram": { revision: 1 },
};

type Store = { read: Record<string, number>; expires: Record<string, number> };

const listeners = new Set<() => void>();
let store: Store | undefined;
let unread: ReadonlySet<string> = new Set();
let timer = 0;

function load(): Store {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? "null");
    if (saved?.read && saved.expires) return saved as Store;
    // On a first install every setting is new, so none is tagged.
    if (!localStorage.getItem(PLACE_KEY))
      return {
        read: Object.fromEntries(
          Object.entries(revisions).map(([id, { revision }]) => [id, revision]),
        ),
        expires: {},
      };
  } catch {
    // Unreadable history: tag everything recent.
  }
  return { read: {}, expires: {} };
}

function update(next: Store) {
  window.clearTimeout(timer);
  const now = Date.now();
  const read = { ...next.read };
  const expires: Record<string, number> = {};
  for (const [id, deadline] of Object.entries(next.expires)) {
    if (!revisions[id] || (read[id] ?? 0) >= revisions[id].revision) continue;
    if (deadline <= now) read[id] = revisions[id].revision;
    else expires[id] = deadline;
  }
  store = { read, expires };
  unread = new Set(
    Object.keys(revisions).filter(
      (id) => (read[id] ?? 0) < revisions[id].revision,
    ),
  );
  const soonest = Math.min(...Object.values(expires));
  if (Number.isFinite(soonest))
    timer = window.setTimeout(() => store && update(store), soonest - now);
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch {
    // The tags still work until Lyssna closes.
  }
  listeners.forEach((listener) => listener());
}

export function unreadSettings() {
  if (!store) update(load());
  return unread;
}

export function subscribeUnreadSettings(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const settingBadgeLabel = (id: string) => revisions[id]?.label ?? "New";
export const settingBadgeExpiry = (id: string) => store?.expires[id];

export function markSettingsRead(ids: readonly string[]) {
  if (!store) return;
  const read = { ...store.read };
  for (const id of ids) if (revisions[id]) read[id] = revisions[id].revision;
  update({ ...store, read });
}

/** Tags on a page that has been opened clear by themselves a day later. */
export function expireSettingBadges(ids: readonly string[]) {
  if (!store) return;
  const fresh = ids.filter(
    (id) => unread.has(id) && store?.expires[id] === undefined,
  );
  if (!fresh.length) return;
  const deadline = Date.now() + LIFETIME;
  update({
    ...store,
    expires: {
      ...store.expires,
      ...Object.fromEntries(fresh.map((id) => [id, deadline])),
    },
  });
}
