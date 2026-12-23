import { rpc } from "./bridge";
import type { Settings } from "./types";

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
  "spectrogram",
  "sync-roman",
  "offset",
  "classic-tabs",
  "predict-after-pause",
  "suggest-duet",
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
  "spectrum-zoom",
].map((name) => `lyssna.ttml-${name}`);

function keptSettings(current: Settings) {
  const source = current as unknown as Record<string, unknown>;
  const kept: Record<string, unknown> = {};
  for (const key of KEPT)
    if (source[key] !== undefined) kept[key] = source[key];
  const saved = current.lyrics_animator?.saved;
  if (saved?.length) kept.lyrics_animator = { saved };
  return kept;
}

/** The native side fills every field left out with its default and sends
 *  the result back as a settings event. */
export async function resetSettings(current: Settings) {
  await rpc("save_settings", { settings: keptSettings(current) });
  for (const key of CREATOR_PREFERENCES) localStorage.removeItem(key);
}
