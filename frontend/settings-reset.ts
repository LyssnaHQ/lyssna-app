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
export function resetSettings(current: Settings) {
  return rpc("save_settings", { settings: keptSettings(current) });
}
