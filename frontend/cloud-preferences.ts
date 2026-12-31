import { CREATOR_AUTOMATIONS } from "./creator-automations";
import { CREATOR_BUTTONS } from "./creator-buttons";
import { parseRomanView } from "./creator-readings";
import { PINNABLE_PICKERS } from "./quick-effects";
import { PINNABLE_EFFECTS } from "./toolbar-icons";
import {
  isRecord,
  sharedSettings,
  standalonePreferences,
  type SettingsRecord,
} from "./transfer-format";

// Every preference that should follow the person to another device. The API
// stores any name, so what only suits this device must stay out: audio,
// folders, sizes, updates, logs and Soloist, which needs a key on each one.
const SHARED = new Set(
  `theme liquid_glass glass_seek reduce_motion cover_animation canvas_lyrics npv_ambience
  animation_fps_cap_enabled background_fps_cap animation_fps_cap apple_animated_artwork
  custom_fonts_enabled lyrics_font_enabled ui_font lyric_font font_history lyric_size
  lyric_offset_ms lyric_song_offsets romanized romanization_below romaji_as_written
  lyrics_translations lyrics_translation_below experimental_word_sync estimate_syllables
  split_existing_words lyrics_word_filter lyrics_hide_artwork lyrics_artwork_right lyrics_up_next
  lyrics_compact lyrics_toolbar_bottom lyrics_right_align lyrics_flip_duet lyrics_wide_duet
  lyrics_credits_follow lyrics_simple lyrics_minimal lyrics_keep_overlaps lyrics_line_hover
  lyrics_skeleton lyrics_no_lyrics_notice lyrics_hide_npv lyrics_hide_npv_empty lyrics_escape_exits
  lyrics_section_display lyrics_year_position lyrics_pinned_footer lyrics_early_scroll
  lyrics_smooth_scroll lyrics_follow_button lyrics_seek_compensation lyrics_early_scroll_ms
  lyrics_background lyrics_background_blur lyrics_background_brightness lyrics_visualiser
  lyrics_highlighter lyrics_rainbow space_gravity gravity_links gravity_bounce gravity_current_line
  lyrics_visualiser_opacity lyrics_highlighter_color gravity_link_width gravity_word_density
  gravity_max_rotation gravity_rotation_speed pinned_lyric_effects lyrics_animator lyrics_snowfall
  lyrics_snow_all lyrics_snow_music lyrics_snow_frost lyrics_snow_glow lyrics_new_year_countdown
  lyrics_new_year_fireworks lyrics_new_year_every_midnight lyrics_new_year_lower_music
  lyrics_snow_density lyrics_snow_size lyrics_snow_speed lyrics_snow_wind
  lyrics_new_year_firework_volume lyrics_source_order lyrics_sources_disabled lrcred_allow_ai_syncs
  unison_spotify lyrics_display_uncurated lyrics_cache_button lyrics_apple_sync_preference
  lyrics_cache_action cinema_lyrics cinema_window fullscreen_animate_close fullscreen_video_background
  fullscreen_remember_state fullscreen_f_shortcut fullscreen_always_show fullscreen_volume
  compact_library show_local_files crossfade crossfade_picked library_sort library_folder_sorts
  library_view songs_view song_sorts crossfade_seconds preferred_provider browse_provider
  settings_remember_place settings_allow_hiding settings_hide_buttons show_connection_status
  hidden_settings ttml_creator ttml_legacy_word_animations ttml_discord_presence ytm_discord_presence
  ttml_reviewer lyrics_translate lyrics_compact_snap lyrics_escape_to_cinema keep_playing_on_close
  developer_mode spotify_plus ytm_music_videos ytm_video_button ytm_podcasts`.split(/\s+/),
);
/** Shared names this app stores under others, which the transfer code reads. */
const FOREIGN = new Set([
  "lyrics_section_display",
  "apple_animated_artwork",
  "cinema_window",
  "creator",
]);

const own = (record: SettingsRecord, key: string) =>
  Object.hasOwn(record, key) ? record[key] : undefined;
const put = (record: SettingsRecord, key: string, value: unknown) =>
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
const clone = (record: SettingsRecord) =>
  JSON.parse(JSON.stringify(record)) as SettingsRecord;

export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((item, at) => same(item, b[at]));
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]))
  );
}

/** What turns `before` into `now`, as a JSON Merge Patch. */
export function changes(
  before: SettingsRecord,
  now: SettingsRecord,
): SettingsRecord {
  const patch: SettingsRecord = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(now)])) {
    const a = own(before, key);
    const b = own(now, key);
    if (isRecord(b) || (isRecord(a) && b === undefined)) {
      const nested = changes(isRecord(a) ? a : {}, isRecord(b) ? b : {});
      if (Object.keys(nested).length) put(patch, key, nested);
    } else if (!same(a, b)) put(patch, key, b ?? null);
  }
  return patch;
}

/** This device's settings with the cloud's over them. Something nested that
 *  left the cloud goes here too; what the cloud never had stays. */
export function merged(
  now: SettingsRecord,
  before: SettingsRecord,
  cloud: SettingsRecord,
  nested = false,
): SettingsRecord {
  const result = { ...now };
  for (const [key, value] of Object.entries(cloud)) {
    const mine = own(now, key);
    const old = own(before, key);
    put(
      result,
      key,
      isRecord(value)
        ? merged(
            isRecord(mine) ? mine : {},
            isRecord(old) ? old : {},
            value,
            true,
          )
        : value,
    );
  }
  if (nested)
    for (const key of Object.keys(before))
      if (!Object.hasOwn(cloud, key)) delete result[key];
  return result;
}

/** Whether the cloud copy was deleted and started again since `before`. */
export function startedAgain(before: SettingsRecord, cloud: SettingsRecord) {
  const keys = Object.keys(before);
  const gone = keys.filter((key) => !Object.hasOwn(cloud, key));
  return gone.length > keys.length / 2;
}

const PINS: ReadonlySet<string> = new Set([
  ...Object.keys(PINNABLE_EFFECTS),
  ...Object.keys(PINNABLE_PICKERS),
]);
const BUTTONS: ReadonlySet<string> = new Set(
  CREATOR_BUTTONS.flatMap(([, , group]) => group.map(([id]) => id as string)),
);

/** This app drops IDs it doesn't know from these lists; the cloud keeps them. */
function keepUnknown(
  patch: SettingsRecord,
  cloud: SettingsRecord,
  key: string,
  known: ReadonlySet<string>,
) {
  const stored = own(cloud, key);
  if (!Object.hasOwn(patch, key) || !Array.isArray(stored)) return;
  const next = Array.isArray(patch[key]) ? (patch[key] as unknown[]) : [];
  if (
    same(
      stored.filter((id) => known.has(id)),
      next,
    )
  ) {
    delete patch[key];
    return;
  }
  patch[key] = [
    ...next,
    ...stored.filter((id) => !known.has(id) && !next.includes(id)),
  ];
}

/** Shared names a device last synced without, from before they were shared. */
export const namesAddedSince = (names: readonly string[]) =>
  [...SHARED].filter((name) => !names.includes(name));
export const sharedNames = () => [...SHARED];

/** What to compare this device with when names became shared after its last
 *  sync. The cloud's value wins over this device's, and a value nobody
 *  changed from the default isn't sent. */
export function withAddedNames(
  local: SettingsRecord,
  now: SettingsRecord,
  added: readonly string[],
  cloud: { rev: number; settings: SettingsRecord },
  defaults: SettingsRecord,
): SettingsRecord {
  const result = { ...local };
  for (const name of added) {
    const from =
      !cloud.rev || Object.hasOwn(cloud.settings, name) ? now : defaults;
    if (Object.hasOwn(from, name)) result[name] = from[name];
    else delete result[name];
  }
  return result;
}

/** Leaves alone what other Lyssna apps keep in the same document. */
export function preparePatch(
  patch: SettingsRecord,
  cloud: SettingsRecord,
  defaults: SettingsRecord,
) {
  const result = clone(patch);
  for (const key of Object.keys(result))
    if (key !== "creator" && !SHARED.has(key)) delete result[key];
  const sources = new Set(
    Array.isArray(defaults.lyrics_source_order)
      ? (defaults.lyrics_source_order as string[])
      : [],
  );
  keepUnknown(result, cloud, "lyrics_source_order", sources);
  keepUnknown(result, cloud, "lyrics_sources_disabled", sources);
  keepUnknown(result, cloud, "pinned_lyric_effects", PINS);
  // This app forgets fields of it that it doesn't know.
  if (isRecord(result.spotify_plus)) {
    const plus = result.spotify_plus;
    for (const key of Object.keys(plus))
      if (plus[key] === null) delete plus[key];
    if (!Object.keys(plus).length) delete result.spotify_plus;
  }
  const creator = result.creator;
  if (isRecord(creator)) {
    if (isRecord(cloud.creator))
      keepUnknown(creator, cloud.creator, "hidden_shortcuts", BUTTONS);
    // These are written whole, without other apps' actions and options.
    for (const key of ["keys", "split_options", "replace_options"]) {
      const map = creator[key];
      if (!isRecord(map)) continue;
      for (const id of Object.keys(map)) if (map[id] === null) delete map[id];
      if (!Object.keys(map).length) delete creator[key];
    }
    if (!Object.keys(creator).length) delete result.creator;
  }
  return result;
}

type Stored = {
  read: (raw: string) => unknown;
  /** Undefined removes the preference, which is its default. */
  write: (value: unknown, raw: string | null) => string | undefined;
};
const flag: Stored = {
  read: (raw) => (raw === "1" ? true : raw === "0" ? false : undefined),
  write: (value) => (value ? "1" : "0"),
};
const json: Stored = {
  read: (raw) => JSON.parse(raw) as unknown,
  write: (value) => JSON.stringify(value),
};
const clamped = (min: number, max: number): Stored => ({
  read: json.read,
  write: (value) =>
    typeof value === "number"
      ? String(Math.min(max, Math.max(min, value)))
      : undefined,
});
const start: Stored = {
  read: (raw) => (raw === "1" ? "always" : raw === "0" ? "off" : undefined),
  write: (value) =>
    value === "always" ? "1" : value === "off" ? "0" : undefined,
};
const roman: Stored = {
  read: (raw) => {
    const view = parseRomanView(raw);
    return view === "off" ? undefined : view;
  },
  write: (value) =>
    value === "inline" || value === "replace" ? value : undefined,
};
const buttons: Stored = {
  read: json.read,
  write: (value) =>
    Array.isArray(value)
      ? JSON.stringify(value.filter((id) => BUTTONS.has(id)))
      : undefined,
};

const MOST_SPLITS = 5000;
const splitFits = (word: string, cuts: unknown) =>
  [...word].length <= 100 &&
  Array.isArray(cuts) &&
  cuts.length <= 50 &&
  cuts.every((at) => Number.isInteger(at) && at >= 1 && at <= 200);
const splits: Stored = {
  read: (raw) => {
    const all = JSON.parse(raw) as unknown;
    if (!isRecord(all)) return undefined;
    return Object.fromEntries(
      Object.entries(all)
        .filter(([word, cuts]) => splitFits(word, cuts))
        .slice(0, MOST_SPLITS),
    );
  },
  write: (value, raw) => {
    let local: SettingsRecord = {};
    try {
      const all = JSON.parse(raw ?? "{}") as unknown;
      if (isRecord(all)) local = all;
    } catch {
      // Damaged splits are replaced.
    }
    const shared = splits.read(JSON.stringify(local)) as SettingsRecord;
    const kept = Object.entries(local).filter(
      ([word]) => !Object.hasOwn(shared, word),
    );
    return JSON.stringify({
      ...Object.fromEntries(kept),
      ...(isRecord(value) ? value : {}),
    });
  },
};

const FIELDS: [path: string, suffix: string, stored: Stored][] = [
  ...[
    "classic_tabs",
    "predict_after_pause",
    "replay_on_double_click",
    "auto_split_new_drafts",
    "auto_detect_bpm",
    "show_fix_ing_splits",
    "show_preview",
  ].map((name): [string, string, Stored] => [
    name,
    name.replaceAll("_", "-"),
    flag,
  ]),
  ["word_romanization", "word-roman", flag],
  ...CREATOR_AUTOMATIONS.map(([id]): [string, string, Stored] => [
    `automations.${id}`,
    `auto-${id}`,
    flag,
  ]),
  ["automation_start", "automate-new-drafts", start],
  ["romanization_view", "sync-roman", roman],
  ["metronome", "metronome", json],
  ["keys", "keys", json],
  ["duet_primary_share", "duet-primary-share", json],
  ["beat_division", "beat-divide", json],
  ["timing_assistance", "timing-assistance", json],
  ["hidden_shortcuts", "unpinned-buttons", buttons],
  ["split_options", "split-options", json],
  ["replace_options", "replace-options", json],
  ["learned_splits", "splits", splits],
  ["spectrogram.open", "spectrogram", flag],
  ["spectrogram.follow", "spectrum-follow", json],
  ["spectrogram.centered", "spectrum-center", json],
  ["spectrogram.every_line", "spectrum-every-line", json],
  ["spectrogram.voice", "spectrum-voice", json],
  // The spectrogram's own limits, which are narrower than the cloud's.
  ["spectrogram.gain", "spectrum-gain", clamped(1 / 32, 8)],
  ["spectrogram.zoom", "spectrum-zoom", clamped(50, 10000)],
  ["spectrogram.pitch_scale", "spectrum-pitch-scale", json],
  ["spectrogram.volume_scale", "spectrum-volume-scale", json],
  ["spectrogram.palette", "spectrum-palette", json],
  ["spectrogram.color_stops", "spectrum-color-stops", json],
];
const storageKey = (suffix: string) => `lyssna.ttml-${suffix}`;

function creatorPreferences(): SettingsRecord {
  const result: SettingsRecord = {};
  for (const [path, suffix, stored] of FIELDS) {
    const raw = localStorage.getItem(storageKey(suffix));
    if (raw === null) continue;
    let value: unknown;
    try {
      value = stored.read(raw);
    } catch {
      continue;
    }
    if (value === undefined || value === null) continue;
    const [group, child] = path.split(".");
    if (child) ((result[group] ??= {}) as SettingsRecord)[child] = value;
    else result[group] = value;
  }
  return result;
}

function saveCreatorPreferences(now: SettingsRecord, next: SettingsRecord) {
  const at = (record: SettingsRecord, path: string) => {
    const [group, child] = path.split(".");
    const value = own(record, group);
    if (!child) return value;
    return isRecord(value) ? own(value, child) : undefined;
  };
  for (const [path, suffix, stored] of FIELDS) {
    const value = at(next, path);
    if (same(at(now, path), value)) continue;
    const key = storageKey(suffix);
    const text =
      value === undefined || value === null
        ? undefined
        : stored.write(value, localStorage.getItem(key));
    if (text === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, text);
  }
}

const OFFSET_KEY = /^[a-z][a-z0-9_-]*:/;
const offsetFits = (uri: string) => OFFSET_KEY.test(uri) && uri.length <= 512;
const filled = (value: unknown): unknown =>
  isRecord(value)
    ? Object.fromEntries(
        Object.entries(value)
          .filter(([, item]) => item !== null && item !== undefined)
          .map(([key, item]) => [key, filled(item)]),
      )
    : value;

/** Settings under the names every Lyssna app shares, without the Creator's. */
export function sharedPreferences(settings: SettingsRecord): SettingsRecord {
  const all = sharedSettings(settings);
  const result: SettingsRecord = {};
  for (const [key, value] of Object.entries(all))
    if (SHARED.has(key) && value !== null && value !== undefined)
      result[key] = filled(value);
  if (isRecord(result.lyric_song_offsets))
    result.lyric_song_offsets = Object.fromEntries(
      Object.entries(result.lyric_song_offsets).filter(([uri]) =>
        offsetFits(uri),
      ),
    );
  return result;
}

/** Everything on this device that syncs. */
export const localPreferences = (settings: SettingsRecord): SettingsRecord => ({
  ...sharedPreferences(settings),
  creator: creatorPreferences(),
});

/** The part of the cloud's settings that this app can hold, so replacing it
 *  doesn't remove what only other apps know. */
export function supportedPreferences(cloud: SettingsRecord): SettingsRecord {
  const result: SettingsRecord = {};
  for (const [key, value] of Object.entries(cloud))
    if (SHARED.has(key)) result[key] = value;
  if (isRecord(cloud.lyric_song_offsets))
    result.lyric_song_offsets = Object.fromEntries(
      Object.entries(cloud.lyric_song_offsets).filter(([uri]) =>
        /^(spotify|ytm):/.test(uri),
      ),
    );
  const creator: SettingsRecord = {};
  if (isRecord(cloud.creator))
    for (const [path] of FIELDS) {
      const [group, child] = path.split(".");
      const value = own(cloud.creator, group);
      if (value === undefined) continue;
      if (!child) creator[group] = value;
      else if (isRecord(value) && Object.hasOwn(value, child))
        ((creator[group] ??= {}) as SettingsRecord)[child] = value[child];
    }
  return { ...result, creator };
}

const readBack = (settings: SettingsRecord) =>
  standalonePreferences({
    format: "lyssna-settings",
    version: 1,
    source: "standalone",
    exportedAt: "",
    standalone: { settings },
    lyrics: [],
  });

/** Takes out IDs this app would drop anyway, so they don't look like a change. */
function onlyKnown(next: SettingsRecord, settings: SettingsRecord) {
  const result = { ...next };
  const pins = result.pinned_lyric_effects;
  if (Array.isArray(pins))
    result.pinned_lyric_effects = pins.filter((id) => PINS.has(id));
  const sources = settings.lyrics_source_order;
  if (!Array.isArray(sources)) return result;
  const { lyrics_source_order: order, lyrics_sources_disabled: disabled } =
    result;
  if (Array.isArray(order))
    result.lyrics_source_order = [
      ...order.filter((id) => sources.includes(id)),
      ...sources.filter((id) => !order.includes(id)),
    ];
  if (Array.isArray(disabled))
    result.lyrics_sources_disabled = disabled.filter((id) =>
      sources.includes(id),
    );
  return result;
}

/** Stores the Creator's part of `next` and returns the app settings to save. */
export function applyPreferences(
  settings: SettingsRecord,
  next: SettingsRecord,
): SettingsRecord {
  const now = localPreferences(settings);
  saveCreatorPreferences(
    now.creator as SettingsRecord,
    isRecord(next.creator) ? next.creator : {},
  );
  const before = readBack(now);
  // The cloud holds other apps' settings, which may share a name with one of
  // this device's own.
  const known = Object.fromEntries(
    Object.entries(next).filter(([key]) => SHARED.has(key)),
  );
  const after = readBack(onlyKnown(known, settings));
  const result: SettingsRecord = {};
  for (const [key, value] of Object.entries(after)) {
    if (FOREIGN.has(key) || same(own(before, key), value)) continue;
    if (SHARED.has(key) || Object.hasOwn(settings, key)) result[key] = value;
  }
  if (isRecord(result.lyric_song_offsets)) {
    const kept = Object.entries(
      isRecord(settings.lyric_song_offsets) ? settings.lyric_song_offsets : {},
    ).filter(([uri]) => !offsetFits(uri));
    result.lyric_song_offsets = {
      ...Object.fromEntries(kept),
      ...result.lyric_song_offsets,
    };
  }
  return result;
}
