import type { AnimatorSettings } from "./animator-tuning";
export type ProviderId = "spotify" | "youtube_music";
export type ConnectionState = "disconnected" | "connecting" | "connected" | "error";
export interface ProviderStatus {
  id: ProviderId;
  state: ConnectionState;
  profile?: Profile | null;
  error?: string;
}
export interface Artwork {
  url: string;
  width?: number;
}
/** An artist's About details for Now playing's card, kept by artist. */
export type ArtistAbout = {
  about_loaded: true;
  gallery_image?: string | null;
  header_image?: string | null;
  monthly_listeners?: number | null;
  verified?: boolean | null;
  biography?: string;
  /** Header photo or avatar, for artists with no other picture. */
  image?: string | null;
};
export interface Artist {
  /** The artist page's wide header photo. */
  header_image?: string;
  /** The About section's first photo, for Now playing's artist card. */
  gallery_image?: string;
  /** The About details arrived; Now playing's card waits for them. */
  about_loaded?: boolean;
  monthly_listeners?: number;
  id?: string;
  uri?: string;
  name: string;
  images?: Artwork[];
  genres?: string[];
  followers?: { total: number };
  verified?: boolean;
  biography?: string;
  provider?: ProviderId;
  alternates?: Artist[];
}
/** Spotify's Discography shelf, as its artist page lists it. */
export interface Discography {
  latest?: Album | null;
  popular: Album[];
  albums: Album[];
  singles: Album[];
  compilations: Album[];
}
export interface Album {
  copyrights?: { text: string; type: string }[];
  id?: string;
  uri?: string;
  name: string;
  images: Artwork[];
  artists?: Artist[];
  release_date?: string;
  album_type?: string;
  total_tracks?: number;
  provider?: ProviderId;
  alternates?: Album[];
}
export interface Track {
  added_at?: string;
  /** How often the listener played it, from a Spotify-made list such as Your Top Songs. */
  listener_plays?: number;
  /** Spotify's line on why the song made that list. */
  listener_note?: string;
  /** Spotify's colour for those plays on this list. */
  listener_colour?: string;
  explicit?: boolean;
  songwriters?: string[];
  id?: string;
  /** A local file's own ISRC tag. */
  isrc?: string;
  uri: string;
  name: string;
  artists: Artist[];
  album: Album;
  duration_ms: number;
  is_local: boolean;
  /** A local song found in a Local Files folder, so it can play. */
  on_disk?: boolean;
  played_context?: string;
  /** Spotify cannot play it for this account; shown dimmed, never started. */
  unavailable?: boolean;
  /** The listener's own file of the recording, playing in its place. */
  stand_in?: Track;
  provider?: ProviderId;
  ytm_video_type?:
    | "UNKNOWN"
    | "MUSIC_AUDIO"
    | "MUSIC_VIDEO"
    | "MUSIC_UPLOADED"
    | "PODCAST_EPISODE";
  alternates?: Track[];
}
export interface Device {
  id?: string;
  name: string;
  is_active: boolean;
  volume_percent?: number;
  is_offline?: boolean;
  kind?: string;
  platform?: string;
}
export interface TrackFacts {
  plays?: number;
  likes?: number;
  genres: string[];
  release_date: string;
}
export interface AdInfo {
  title: string;
  author: string;
  duration_ms: number;
  progress_ms: number;
  skippable: boolean;
  skip_in_sec?: number | null;
  thumbnail_url?: string | null;
}
export interface Playback {
  item?: Track;
  is_playing: boolean;
  progress_ms?: number;
  shuffle_state: boolean;
  repeat_state: string;
  device: Device;
  /** URI of the playlist, album, artist or Liked Songs playing. */
  context?: string | null;
  ad?: AdInfo | null;
}
export interface Profile {
  images?: Artwork[];
  id: string;
  display_name?: string;
  provider?: ProviderId;
}
/** A Spotify library folder. */
export interface FolderRef {
  id: string;
  name: string;
}
/** A Spotify folder in the library, with its parent folder IDs. */
export interface LibraryFolder extends FolderRef {
  parents: string[];
}
export interface Playlist {
  id: string;
  name: string;
  images: Artwork[];
  owner: { id: string; display_name?: string };
  collaborative: boolean;
  /** Spotify folders containing the playlist, outermost first. */
  folders?: FolderRef[];
  /** When it joined Your Library, in Unix milliseconds. */
  added_at?: number;
  provider?: ProviderId;
}
export interface SearchResults {
  tracks: Track[];
  artists: Artist[];
  albums: Album[];
  playlists: Playlist[];
  /** Spotify user profiles; native search only. */
  users?: Profile[];
  top_results: string[];
}
export interface Folder {
  name: string;
  playlist_ids: string[];
  show_in_picker: boolean;
}
export interface Settings {
  browse_provider?: ProviderId | null;
  library_order?: Record<string, import("./library-order").LibraryOrder>;
  client_id: string;
  last_view: string;
  show_lyrics: boolean;
  compact_library: boolean;
  show_local_files: boolean;
  local_sources: { path: string; enabled: boolean }[];
  /** Your Library's dragged width, kept between launches. */
  library_width?: number | null;
  /** Now playing's dragged width, kept between launches. */
  now_playing_width?: number | null;
  lyric_size: number;
  lyric_offset_ms: number;
  lyric_song_offsets?: Record<string, number>;
  romanized: boolean;
  romaji_as_written?: boolean;
  romanization_below?: boolean;
  reduce_motion: boolean;
  animation_fps_cap_enabled?: boolean;
  animation_fps_cap?: number;
  background_fps_cap?: boolean;
  cover_animation?: boolean;
  liquid_glass?: boolean;
  theme?: "dark" | "light" | "system";
  canvas_lyrics?: boolean;
  /** YouTube Music songs show their music video in place of the cover. */
  ytm_music_videos?: boolean;
  /** The lyrics toolbar carries that switch while a YouTube Music song plays. */
  ytm_video_button?: boolean;
  /** YouTube Music's podcasts in search, on Home and in the library. */
  ytm_podcasts?: boolean;
  animated_covers?: boolean;
  /** Play animated covers in the cover, never in place of a Canvas. */
  animated_covers_in_cover?: boolean;
  npv_ambience?: boolean;
  glass_seek?: boolean;
  space_gravity?: boolean;
  /** Highlighter lyrics player: a marker sweeps behind each sung line. */
  lyrics_highlighter?: boolean;
  /** Your Library's order. */
  library_sort?: LibrarySort;
  library_folder_sorts?: Record<string, LibrarySort>;
  /** Your Library's rows. */
  library_view?: LibraryView;
  /** Song lists' rows: list, or compact without artwork. */
  songs_view?: "list" | "compact";
  /** The marker colour: "#rrggbb", or "cover" for the artwork's colour. */
  lyrics_highlighter_color?: string;
  /** Space Gravity with the Highlighter: marker lines join sung words. */
  gravity_links?: boolean;
  /** Their width as a percentage of the Highlighter's band, 10 to 100. */
  gravity_link_width?: number;
  /** How many words float around the current line, 50 to 150 percent. */
  gravity_word_density?: number;
  gravity_max_rotation?: number;
  gravity_rotation_speed?: number;
  gravity_bounce?: boolean;
  gravity_current_line?: boolean;
  lyrics_translations?: boolean;
  lyrics_translation_below?: boolean;
  lyrics_translate?: boolean;
  lyrics_animator?: AnimatorSettings;
  experimental_word_sync?: boolean;
  estimate_syllables?: boolean;
  split_existing_words?: boolean;
  lyrics_hide_artwork?: boolean;
  lyrics_artwork_right?: boolean;
  lyrics_up_next?: boolean;
  lyrics_compact?: boolean;
  ttml_creator?: boolean;
  ttml_legacy_word_animations?: boolean;
  lyrics_toolbar_bottom?: boolean;
  lyrics_right_align?: boolean;
  lyrics_flip_duet?: boolean;
  lyrics_wide_duet?: boolean;
  lyrics_credits_follow?: boolean;
  lyrics_simple?: boolean;
  lyrics_text_blur?: boolean;
  seasonal_offset_minutes?: number | null;
  lyrics_minimal?: boolean;
  lyrics_visualiser?: boolean;
  lyrics_snowfall?: boolean;
  lyrics_snow_all?: boolean;
  lyrics_snow_density?: number;
  lyrics_snow_size?: number;
  lyrics_snow_speed?: number;
  lyrics_snow_wind?: number;
  lyrics_snow_music?: boolean;
  lyrics_snow_frost?: boolean;
  lyrics_snow_glow?: boolean;
  /** Unset follows lyrics_snowfall. */
  lyrics_new_year_countdown?: boolean;
  lyrics_new_year_fireworks?: boolean;
  lyrics_new_year_firework_volume?: number;
  lyrics_new_year_every_midnight?: boolean;
  lyrics_new_year_lower_music?: boolean;
  ttml_discord_presence?: boolean;
  ytm_discord_presence?: boolean;
  lyrics_visualiser_opacity?: number;
  lyrics_keep_overlaps?: boolean;
  lyrics_rainbow?: boolean;
  lyrics_word_filter?: import("./word-filter").WordFilter;
  lyrics_line_hover?: boolean;
  lyrics_sections?: boolean;
  /** Off keeps singer colours without the section headings. */
  lyrics_section_headings?: boolean;
  lyrics_skeleton?: boolean;
  lyrics_no_lyrics_notice?: boolean;
  lyrics_cache_button?: boolean;
  lyrics_cache_action?: "song" | "reload" | "all";
  lyrics_early_scroll?: boolean;
  lyrics_follow_button?: boolean;
  lyrics_interactive_menu?: boolean;
  lyrics_smooth_scroll?: boolean;
  /** After a seek, the Now Playing card jumps to the line; off glides. */
  lyrics_compact_snap?: boolean;
  /** Early scroll lead in milliseconds, 0 to 800; 250 unless chosen. */
  lyrics_early_scroll_ms?: number;
  /** Lyric clicks seek 300 ms early, ahead of a device's seek fade-in. */
  lyrics_seek_compensation?: boolean;
  /** Release year beside the artists on the lyrics page. */
  lyrics_year_position?: "left" | "right" | "off";
  lyrics_hide_npv?: boolean;
  lyrics_hide_npv_empty?: boolean;
  now_playing_open?: boolean;
  song_sorts?: Record<string, string>;
  lyrics_background?:
    "animated" | "static" | "cover" | "artist" | "color" | "none";
  lyrics_background_blur?: number;
  lyrics_background_brightness?: number;
  ttml_reviewer?: "off" | "temporary" | "always";
  lyrics_pinned_footer?: "off" | "no_writers" | "full";
  /** Full screen parts kept visible while the rest hides on idle. */
  fullscreen_always_show?: "none" | "controls" | "time" | "both";
  fullscreen_volume?: "off" | "left" | "right" | "below";
  fullscreen_animate_close?: boolean;
  lyrics_escape_exits?: boolean;
  lyrics_escape_to_cinema?: boolean;
  lyrics_source_order?: string[];
  lrcred_allow_ai_syncs?: boolean;
  lyrics_display_uncurated?: boolean;
  lyrics_apple_sync_preference?: "off" | "community" | "apple";
  unison_spotify?: boolean;
  fullscreen_video_background?: boolean;
  fullscreen_remember_state?: boolean;
  fullscreen_f_shortcut?: boolean;
  lyrics_sources_disabled?: string[];
  settings_remember_place?: boolean;
  developer_mode?: boolean;
  settings_allow_hiding?: boolean;
  show_connection_status?: boolean;
  diagnostic_logging?: boolean;
  settings_hide_buttons?: boolean;
  hidden_settings?: string[];
  pinned_lyric_effects?: (
    | "space_gravity"
    | "lyrics_highlighter"
    | "lyrics_visualiser"
    | import("./quick-effects").PickerId
  )[];
  /** Off keeps the chosen font but shows the default. */
  custom_fonts_enabled?: boolean;
  lyrics_font_enabled?: boolean;
  /** Installed fonts used before, newest first. */
  font_history?: string[];
  ui_font?: string;
  ui_zoom_percent?: number;
  lyric_font?: string;
  volume_percent?: number;
  auto_download_updates: boolean;
  auto_build_nightly: boolean;
  /** Nightly copies are built from source and never download updates. */
  update_channel?: "stable" | "nightly";
  keep_playing_on_close?: boolean;
  cinema_lyrics?: boolean;
  lyrics_popout_button?: boolean;
  crossfade?: boolean;
  crossfade_seconds?: number;
  audio_quality?: AudioQuality;
  download_quality?: AudioQuality;
  crossfade_picked?: boolean;
  soloist?: boolean;
  audio_output?: string | null;
  folders: Folder[];
  spotify_plus?: SpotifyPlus;
}
/** Interface options modelled on the Spotify+ extension. */
export interface SpotifyPlus {
  /** Folders whose playlists Add to playlist offers; empty offers all. */
  playlist_folders?: string[];
  /** Offers every playlist again without forgetting the folders. */
  playlist_folders_paused?: boolean;
}
export interface Word {
  start_ms: number;
  end_ms: number;
  text: string;
  /** Timing estimated by experimental word sync, not authored. */
  estimated?: boolean;
  /** Set when another voice than the line's sings this word. */
  sung_by?: "first" | "second" | "third" | "together" | `voice-${number}`;
}
export interface Line {
  start_ms: number;
  end_ms: number;
  text: string;
  translation: string;
  romanization: string;
  /** The supplied romanization timed piece by piece; a word may hold several. */
  romanization_words?: Word[];
  /** Romanized reading shown under the line, timed like the line. */
  reading?: Line;
  /** The line in the listener's language, timed like the line. */
  translatedLine?: Line;
  words: Word[];
  background: boolean;
  /** A background vocal in a paragraph of its own, not answering a lead. */
  standalone_background?: boolean;
  opposite: boolean;
  /** Genius style in a section several voices sing: the second is italic, the third bold. */
  sung_by?: "second" | "third" | "together" | `voice-${number}`;
  /** The song section this line starts, like "Chorus". */
  section?: string;
  /** Who sings that section. */
  section_singer?: string;
  /** Custom colours for that section's voices (`lyssna:voiceColor`). */
  voice_colors?: Record<string, string>;
  /** Where the line sits in its TTML file, which can differ from time order. */
  ttml_index?: number;
  /** From the TTML's tts:direction, when it declares one. */
  direction?: "rtl" | "ltr";
}
export interface Lyrics {
  songwriters?: string[];
  lines: Line[];
  source: string;
  instrumental: boolean;
  synced: boolean;
  /** Word timing was estimated (experimental word sync). */
  estimated_words?: boolean;
  /** Merged Apple Music words were split by experimental word sync. */
  split_words?: boolean;
  /** Lyssna cut or corrected these words' syllables for playback. */
  syllable_splits?: boolean;
  /** A Lyssna sync still waiting for review. */
  uncurated?: boolean;
  /** The song's other sync, offered under the lyrics. */
  other_sync?: "lyssna" | "apple";
  /** Line boundaries were estimated from static text and track duration. */
  estimated_lines?: boolean;
  /** Lyssna community members credited, largest share first. */
  credits?: LyssnaCredit[];
  reviewers?: LyssnaReviewer[];
  /** The Lyssna song these lyrics belong to. */
  song_id?: string;
  /** The credit line a source asks to be shown with its lyrics. */
  source_credit?: { text: string; url: string };
  /** Who submitted these lyrics to Unison, and the video they were for. */
  unison?: UnisonSubmitter;
  /** Already added to every time, for a linked video that starts later or
   *  earlier than the song. */
  offset_ms?: number;
  /** Apple Music's own sync these lyrics are, so an edit of it uploads as one. */
  apple_original?: AppleOriginal;
  /** Lyssna counts the song as a winter song; snow falls in this window. */
  winter?: Season;
  /** New Year: a countdown to midnight, then fireworks. */
  new_year?: Season;
}
export interface UnisonSubmitter {
  key: string;
  name: string;
  avatar?: string;
  video?: string;
}
/** Local wall-clock times, YYYY-MM-DDTHH:MM:SS with no zone. */
export interface Season {
  starts: string;
  ends: string;
  countdown_to?: string;
}
/** A deleted account has no user_id, username or avatar_url. */
export interface AppleOriginal {
  apple_id: string;
  sha256: string;
}
export interface LyssnaCredit {
  user_id?: string;
  username?: string;
  avatar_url?: string;
  share: number;
  text_share: number;
  timing_share: number;
  original: boolean;
  /** `apple_music` for Apple Music's original sync, which isn't an account. */
  source?: string;
}
export interface LyssnaReviewer {
  user_id: string;
  username: string;
  avatar_url?: string | null;
  approvals: number;
  reviews?: number | null;
}
export interface PlayingDetails {
  artists: Artist[];
  queue: Track[];
  /** How many songs at the front of `queue` the listener queued. */
  queued?: number;
  /** How many songs at the front of `queue` can be taken out of it, where
   *  that is more than `queued`. */
  removable?: number;
  /** Songs played before this one, newest last, to predict Previous. */
  played?: Track[];
}
export interface BrowseInfo {
  playlist?: {
    owner: string;
    owner_profile?: Profile | null;
    total_tracks?: number | null;
    format: string;
  };
  album_details?: {
    streams: Record<string, number>;
    duration_ms: number;
    complete_duration: boolean;
    copyrights: { text: string; type: string }[];
    more: Album[];
  };
  overview?: {
    header_image?: string;
    verified?: boolean;
    monthly_listeners?: number;
    followers?: number;
    biography: string;
    popular: { track: Track; streams?: number }[];
    source_url: string;
    fetched_at: number;
    avatar_image?: string;
    /** Spotify's worldwide listener rank, when ranked. */
    world_rank?: number;
    /** A large artist photo for the About card. */
    gallery_image?: string;
    /** Every gallery photo, for the About window. */
    gallery?: string[];
    /** Cities with the most listeners. */
    top_cities?: { city: string; country: string; listeners: number }[];
    /** The biography with Spotify's links kept. */
    biography_html?: string;
    /** Featuring, Discovered on, Artist Playlists, Fans also like, Appears On. */
    sections?: HomeSection[];
    /** The item the artist pinned ("Artist pick"). */
    pick?: HomeItem;
    pick_comment?: string;
    pick_background?: string;
    /** The releases Spotify's own artist page lists. */
    discography?: Discography;
  };
  key: string;
  title: string;
  subtitle: string;
  images: Artwork[];
  artist?: Artist;
  album?: Album;
  albums: Album[];
}
export interface Snapshot {
  login_issue?: { message: string; retry_saved: boolean } | null;
  narrating: boolean;
  home?: HomePage;
  /** Each service's last Home, so the top-bar switch swaps without waiting. */
  home_cache?: Partial<Record<ProviderId, HomePage>>;
  home_loading: boolean;
  home_error: string;
  canvas_url?: string;
  profile?: Profile;
  playlists: Playlist[];
  playback: Playback;
  settings: Settings;
  native_ready: boolean;
  local_device_name: string;
  local_device_id?: string;
  local_desktop?: boolean;
  native_status: string;
  /** Spotify Soloist's state while it is switched on. */
  soloist?: SoloistStatus | null;
  /** Spotify refused this account's audio keys to Lyssna's player. */
  keys_refused?: boolean;
  /** When a refused play last asked for Soloist's setup guide. */
  soloist_prompt?: number;
  provider_configured: boolean;
  login_pending: boolean;
  /** The signed-in account is on Spotify Free. */
  free_account?: boolean;
  can_follow: boolean;
  lyrics?: Lyrics;
  lyrics_uri?: string;
  lyric_error: string;
  details: PlayingDetails;
  route: string;
  generation: number;
  tracks: Track[];
  search_playlists: Playlist[];
  search_artists: Artist[];
  search_albums: Album[];
  search_top_results: string[];
  search_users?: Profile[];
  search_playlists_loading: boolean;
  search_playlists_error: string;
  browse_info?: BrowseInfo;
  loading: boolean;
  more: boolean;
  update_status: string;
  update_version?: string;
  update_notes?: string;
  /** The latest Nightly build's progress, while or after it runs. */
  nightly?: NightlyReport;
  notice: string;
  observed_at: number;
  connected_providers?: ProviderStatus[];
  preferred_provider?: ProviderId | null;
  prompt_default_provider?: ProviderId | null;
}
export type HomeItem = {
  uri: string;
  route: string;
  name: string;
  subtitle: string;
  images: Artwork[];
  kind: string;
  playable: boolean;
  format: string;
};
export type HomeSection = {
  uri: string;
  title: string;
  subtitle: string;
  items: HomeItem[];
  /** The section's own picture, such as the artist of a new release. */
  header_images?: Artwork[];
};
export type BrowseCategory = {
  id: string;
  title: string;
  color: string;
  images: Artwork[];
};
export type BrowseCategoryPage = {
  title: string;
  color: string;
  sections: HomeSection[];
  categories: BrowseCategory[];
  next: number | null;
};
/** A Spotify user's profile page, as the desktop client shows it. */
export type UserProfilePage = {
  id: string;
  name: string;
  images: Artwork[];
  public_playlists: number;
  followers: number;
  following: number;
  is_current_user: boolean;
  /** Whether the viewer follows this profile; absent for their own. */
  is_following?: boolean | null;
  allow_follows: boolean;
  sections: HomeSection[];
};
export type HomePage = {
  account: string;
  greeting: string;
  sections: HomeSection[];
  cached?: boolean;
};
export type PlayerRequest = {
  command: string;
  uri?: string;
  uris?: string[];
  context?: string;
  offset?: number;
  positionMs?: number;
  volume?: number;
  enabled?: boolean;
  repeat?: string;
  track?: Track;
};
export type DownloadProgress = {
  uri: string;
  done: number;
  total: number;
  downloading: boolean;
};
export type DownloadStatus = {
  collections: DownloadProgress[];
  locked: boolean;
  songs: number;
  bytes: number;
};
export type AppEvent =
  | { type: "downloads"; status: DownloadStatus }
  | { type: "window_activity"; minimized: boolean; focused: boolean }
  | { type: "window_moved"; x: number; y: number }
  | { type: "login_failed"; issue: { message: string; retry_saved: boolean } }
  | { type: "narration"; active: boolean }
  /** Signed in or out of Lyssna, possibly from another window. */
  | { type: "lyssna_account" }
  /** How far adding ISRC links to every Lyssna song is. */
  | { type: "lyssna_backfill"; done: number; total: number }
  /** An event of a review lock stream the Review tab follows. */
  | { type: "review_event"; stream: string; event: string; data: unknown }
  | { type: "dj_context"; active: boolean }
  /** Spotify changed the Jam this account is in. */
  | { type: "jam_changed"; following: boolean; jam?: Jam | null }
  /** A song or profile page opened or closed over the window. */
  | { type: "creator_profile"; open: boolean }
  | { type: "play_uri"; uri: string }
  /** A `lyssna://` link is waiting; `take_link` returns it. */
  | { type: "link" }
  | { type: "local_files"; count: number }
  | {
      /** A press on the taskbar buttons, media keys or the media flyout. */
      type: "media_control";
      action: "toggle" | "play" | "pause" | "next" | "previous" | "seek";
      position_ms?: number | null;
    }
  | { type: "home"; page: HomePage; provider?: ProviderId | null }
  | { type: "home_loading"; account: string; provider?: ProviderId | null }
  | {
      type: "home_error";
      account: string;
      message: string;
      provider?: ProviderId | null;
    }
  | { type: "track_facts"; facts: Record<string, TrackFacts> }
  | { type: "canvas"; uri: string; url?: string }
  | { type: "canvas_prefetch"; uri: string; url: string }
  | { type: "artist_about"; id: string; about: ArtistAbout }
  | { type: "play_failed" }
  | { type: "page_prefetch"; key: string; tracks: Track[]; more: boolean }
  | { type: "info_prefetch"; info: BrowseInfo }
  | { type: "session"; profile: Profile; can_follow: boolean }
  | {
      type: "providers";
      connected_providers: ProviderStatus[];
      preferred_provider?: ProviderId | null;
      prompt_default_provider?: ProviderId | null;
    }
  | { type: "profile"; profile: Profile }
  | { type: "login_finished" }
  | { type: "account_plan"; free: boolean }
  /** `switching`: closed to sign in another account, a saved one when
   *  `restoring`. */
  | { type: "signed_out"; switching?: boolean; restoring?: boolean }
  | { type: "provider_configured" }
  | { type: "native"; ready: boolean; status: string }
  | {
      type: "soloist";
      status?: SoloistStatus | null;
      keys_refused: boolean;
      /** Refused with Soloist off: open its setup guide. */
      prompt?: boolean;
    }
  | { type: "library"; playlists: Playlist[] }
  | { type: "library_folders"; folders: LibraryFolder[] }
  | {
      type: "search_results";
      account: string;
      key: string;
      generation: number;
      results: SearchResults;
      message: string;
    }
  | {
      type: "search_playlists";
      account: string;
      key: string;
      generation: number;
      playlists: Playlist[];
      message: string;
    }
  | {
      type: "playback";
      loading?: boolean;
      playback: Playback;
      observed_at: number;
      changed: boolean;
    }
  | {
      type: "native_position";
      seeked?: boolean;
      uri: string;
      position_ms: number;
      playing?: boolean;
      observed_at: number;
    }
  | {
      type: "tracks";
      key: string;
      generation: number;
      offset: number;
      tracks: Track[];
      more: boolean;
    }
  | { type: "tracks_failed"; generation: number; message: string }
  | { type: "browse_info"; generation: number; info: BrowseInfo }
  | { type: "playing_details"; uri: string; details: PlayingDetails }
  | { type: "lyrics"; uri: string; lyrics: Lyrics }
  | { type: "lyric_error"; uri: string; message: string }
  | { type: "devices"; devices: Device[] }
  | {
      type: "notice";
      message: string;
      error: boolean;
      stalled?: boolean;
      lively?: boolean;
    }
  | { type: "saved"; uri: string; saved: boolean }
  | { type: "disliked"; uri: string; disliked: boolean }
  | { type: "saved_many"; items: Record<string, boolean> }
  | { type: "update"; status: string; version?: string; notes?: string }
  | { type: "nightly"; report: NightlyReport };

export type LibrarySort =
  "recents" | "recently_added" | "alphabetical" | "creator" | "custom";
export type LibraryView = "compact" | "list" | "grid" | "large_grid";

/** A Spotify Jam this computer is in. */
export type JamMember = {
  id: string;
  username: string;
  display_name: string;
  image_url: string | null;
};
export type Jam = {
  session_id: string;
  owner_id: string;
  is_owner: boolean;
  members: JamMember[];
  invite_url: string;
  qr_svg: string;
  queue_only: boolean;
  /** When Spotify last changed the Jam. */
  timestamp: number;
};

/** One step of building Nightly, as the backend reports it. */
export interface NightlyStep {
  id: string;
  label: string;
  state: "pending" | "running" | "done" | "skipped" | "failed";
  /** 0 to 1 when known; null shows a moving bar. */
  progress: number | null;
  detail: string;
}

export interface NightlyReport {
  steps: NightlyStep[];
  mode: "install" | "stage";
  running: boolean;
  error: string | null;
  /** Why it ended without installing, as when already up to date. */
  note: string | null;
  finished: boolean;
  log: string | null;
}

export type SoloistStatus =
  | { state: "unsupported" | "needs_key" | "installing" | "starting" }
  | { state: "needs_pairing" | "ready" }
  | { state: "failed"; message: string };

export type PlaylistPrivacy = { private: boolean; on_profile: boolean };

export type AudioQuality = "normal" | "high" | "very_high" | "lossless";
