import { beforeEach, expect, it, vi } from "vitest";
import {
  applyPreferences,
  changes,
  localPreferences,
  merged,
  preparePatch,
  sharedPreferences,
  startedAgain,
  withAddedNames,
} from "./cloud-preferences";
import { emptyState } from "./state";
import type { SettingsRecord } from "./transfer-format";

const settings = {
  ...emptyState.settings,
  pinned_lyric_effects: [],
} as unknown as SettingsRecord;
let stored: Map<string, string>;
beforeEach(() => {
  stored = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
});
const creator = () => localPreferences(settings).creator as SettingsRecord;

it("sends only what changed, with removed entries as null", () => {
  expect(
    changes(
      { theme: "dark", offsets: { a: 1, b: 2 }, list: [1] },
      { theme: "light", offsets: { a: 1, c: 3 }, list: [1] },
    ),
  ).toEqual({ theme: "light", offsets: { b: null, c: 3 } });
  expect(
    changes(
      { stops: [{ position: 0, color: "#000000" }] },
      { stops: [{ color: "#000000", position: 0 }] },
    ),
  ).toEqual({});
});

it("takes the cloud's changes and keeps what it never had", () => {
  expect(
    merged(
      { theme: "dark", romanized: true, offsets: { a: 1, mine: 5 } },
      { theme: "dark", offsets: { a: 1 } },
      { theme: "light", offsets: { b: 2 } },
    ),
  ).toEqual({ theme: "light", romanized: true, offsets: { mine: 5, b: 2 } });
});

it("tells a deleted cloud copy from a changed one", () => {
  const before = { theme: "dark", romanized: true, lyric_size: 36 };
  expect(startedAgain(before, { theme: "light" })).toBe(true);
  expect(startedAgain(before, { theme: "light", romanized: true })).toBe(false);
  expect(startedAgain({}, { theme: "light" })).toBe(false);
});

it("shares settings under the names every Lyssna app uses", () => {
  const shared = sharedPreferences({
    ...settings,
    lyrics_sections: true,
    lyrics_section_headings: false,
    cinema_lyrics: true,
    lyrics_popout_button: false,
    audio_output: "Speakers",
    lyric_song_offsets: { "spotify:track:1": 20, "no scheme": 5 },
  });
  expect(shared).toMatchObject({
    lyrics_section_display: "colors",
    cinema_window: true,
    cinema_lyrics: false,
    lyric_song_offsets: { "spotify:track:1": 20 },
  });
  for (const name of ["audio_output", "lyrics_sections", "client_id"])
    expect(shared).not.toHaveProperty(name);
});

it("saves only the settings the cloud changed", () => {
  const mine: SettingsRecord = {
    ...settings,
    lyric_song_offsets: { "no scheme": 5 },
  };
  const now = localPreferences(mine);
  expect(applyPreferences(mine, now)).toEqual({});
  expect(
    applyPreferences(mine, {
      ...now,
      cinema_window: !now.cinema_window,
      lyrics_section_display: "off",
      lyric_song_offsets: { "spotify:track:1": 20 },
      auto_record: true,
    }),
  ).toEqual({
    cinema_lyrics: !mine.cinema_lyrics,
    lyrics_sections: false,
    lyrics_section_headings: false,
    lyric_song_offsets: { "no scheme": 5, "spotify:track:1": 20 },
  });
});

it("takes and sends the YouTube Music video and podcast choices", () => {
  const now = localPreferences(settings);
  const chosen = {
    ytm_music_videos: false,
    ytm_video_button: false,
    ytm_podcasts: true,
  };
  expect(applyPreferences(settings, { ...now, ...chosen })).toEqual(chosen);
  const sent = changes(now, localPreferences({ ...settings, ...chosen }));
  expect(preparePatch(sent, now, now)).toEqual(chosen);
});

it("never takes or sends what belongs to one device", () => {
  const device = {
    audio_quality: "high",
    volume_percent: 3,
    folders: [],
    soloist: true,
    ui_zoom_percent: 150,
    update_channel: "nightly",
    diagnostic_logging: true,
  };
  const mine = { ...settings, ...device } as SettingsRecord;
  const now = localPreferences(mine);
  for (const name of Object.keys(device)) expect(now).not.toHaveProperty(name);
  // Another app may keep a setting of its own under the same name.
  expect(
    applyPreferences(mine, {
      ...now,
      audio_quality: "low",
      volume_percent: 90,
      soloist: false,
      ui_zoom_percent: 80,
      lyrics_escape_to_cinema: true,
      spotify_plus: { playlist_folders: ["a"] },
    }),
  ).toEqual({
    lyrics_escape_to_cinema: true,
    spotify_plus: { playlist_folders: ["a"] },
  });
});

it("doesn't send newly shared settings over the cloud's or as defaults", () => {
  const now = { theme: "dark", snap: false, cinema: true, plain: false };
  const added = ["snap", "cinema", "plain"];
  const defaults = { snap: true, cinema: false, plain: false };
  const from = (rev: number, cloud: SettingsRecord) =>
    changes(
      withAddedNames(
        { theme: "light" },
        now,
        added,
        { rev, settings: cloud },
        defaults,
      ),
      now,
    );
  expect(from(4, { snap: true })).toEqual({ theme: "dark", cinema: true });
  expect(from(0, {})).toEqual({ theme: "dark" });
});

it("keeps other apps' fields of a shared setting", () => {
  expect(
    preparePatch({ spotify_plus: { theirs: null } }, {}, {}),
  ).toEqual({});
});

it("ignores IDs only other apps know when taking lists", () => {
  const now = localPreferences(settings);
  expect(
    applyPreferences(settings, {
      ...now,
      lyrics_source_order: [
        "elsewhere",
        ...(now.lyrics_source_order as string[]),
      ],
      pinned_lyric_effects: [
        ...((now.pinned_lyric_effects as string[]) ?? []),
        "elsewhere",
      ],
    }),
  ).toEqual({});
});

it("leaves other apps' IDs and settings in the cloud", () => {
  const defaults = { lyrics_source_order: ["a", "b"] };
  const cloud = {
    lyrics_source_order: ["b", "theirs", "a"],
    lyrics_sources_disabled: ["theirs"],
    creator: { hidden_shortcuts: ["theirs"] },
  };
  expect(
    preparePatch(
      {
        client_id: "x",
        lyrics_source_order: ["a", "b"],
        lyrics_sources_disabled: [],
        creator: {
          hidden_shortcuts: ["copy"],
          keys: { start: "f", elsewhere: null },
        },
      },
      cloud,
      defaults,
    ),
  ).toEqual({
    lyrics_source_order: ["a", "b", "theirs"],
    creator: { hidden_shortcuts: ["copy", "theirs"], keys: { start: "f" } },
  });
});

it("carries the Lyrics Creator's preferences both ways", () => {
  stored.set("lyssna.ttml-auto-sections", "0");
  stored.set("lyssna.ttml-automate-new-drafts", "1");
  stored.set("lyssna.ttml-sync-roman", "1");
  stored.set("lyssna.ttml-beat-divide", "3");
  stored.set("lyssna.ttml-keys", "damaged");
  const now = creator();
  expect(now).toEqual({
    automations: { sections: false },
    automation_start: "always",
    romanization_view: "replace",
    beat_division: 3,
  });
  stored.set("lyssna.ttml-splits", '{"baby":[2],"odd":[0]}');
  applyPreferences(settings, {
    ...localPreferences(settings),
    creator: {
      automations: {},
      automation_start: "ask",
      romanization_view: "inline",
      beat_division: 3,
      learned_splits: { lyric: [3] },
      spectrogram: { zoom: 5, follow: false },
      recording_export: true,
    },
  });
  expect(Object.fromEntries(stored)).toEqual({
    "lyssna.ttml-sync-roman": "inline",
    "lyssna.ttml-beat-divide": "3",
    // The damaged key map was never read, so it isn't touched.
    "lyssna.ttml-keys": "damaged",
    "lyssna.ttml-splits": '{"odd":[0],"lyric":[3]}',
    "lyssna.ttml-spectrum-zoom": "50",
    "lyssna.ttml-spectrum-follow": "false",
  });
});
