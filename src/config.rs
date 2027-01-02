use std::{fs, path::PathBuf};

use anyhow::{Context, Result};
use directories::ProjectDirs;
use serde::{Deserialize, Serialize};

pub const REDIRECT_URI: &str = "http://127.0.0.1:43821/callback";
pub const DASHBOARD_URL: &str = "https://developer.spotify.com/dashboard";
/// Song sort choices a playlist, album or Liked Songs page can remember.
pub const SONG_SORTS: [&str; 10] = [
    "random",
    "recent",
    "added_oldest",
    "newest",
    "oldest",
    "popular",
    "title_asc",
    "title_desc",
    "album_asc",
    "album_desc",
];
pub const MAX_SONG_SORTS: usize = 500;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PinnedLyricsFooter {
    #[default]
    NoWriters,
    Full,
    #[serde(other)]
    Off,
}

/// What full screen lyrics keep on screen while the rest hides on idle:
/// the fork's Always Show In Fullscreen.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FullscreenAlwaysShow {
    Controls,
    Time,
    Both,
    #[default]
    #[serde(other)]
    None,
}

/// Where full screen lyrics put a volume slider: the fork's Fullscreen
/// Volume Slider.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FullscreenVolume {
    Left,
    Right,
    Below,
    #[default]
    #[serde(other)]
    Off,
}

/// Spotify's Audio quality levels: Normal 96 kbps, High 160 kbps, Very high
/// 320 kbps, and Lossless, which only Spotify Soloist plays; Lyssna's own
/// player and downloads use Very high in its place.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AudioQuality {
    Normal,
    High,
    Lossless,
    #[default]
    #[serde(other)]
    VeryHigh,
}

impl AudioQuality {
    pub fn kbps(self) -> u32 {
        match self {
            Self::Normal => 96,
            Self::High => 160,
            Self::VeryHigh | Self::Lossless => 320,
        }
    }
    /// The best a Free account gets: up to High.
    pub fn for_free(self) -> Self {
        match self {
            Self::VeryHigh | Self::Lossless => Self::High,
            other => other,
        }
    }
    /// The value Spotify's own prefs store for this level.
    pub fn spotify_level(self) -> u8 {
        match self {
            Self::Normal => 2,
            Self::High => 3,
            Self::VeryHigh => 4,
            Self::Lossless => 5,
        }
    }
}

/// Where the release year sits beside the artists on the lyrics page: the
/// fork's Release Year Position.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum YearPosition {
    Right,
    Off,
    #[default]
    #[serde(other)]
    Left,
}

/// Keep remembered sorts that name a known choice for a short page key,
/// capped so the settings file stays small.
pub fn clean_song_sorts(sorts: &mut std::collections::BTreeMap<String, String>) {
    sorts.retain(|key, sort| {
        !key.is_empty()
            && key.len() <= 80
            && key.bytes().all(|byte| byte.is_ascii_graphic())
            && SONG_SORTS.contains(&sort.as_str())
    });
    while sorts.len() > MAX_SONG_SORTS {
        sorts.pop_last();
    }
}

/// Animator preset and Custom tuning, as the Spicy Lyrics fork's Animator
/// Behavior panel. The frontend validates values; this keeps the file bounded.
#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct LyricsAnimator {
    pub preset: String,
    pub detail: String,
    pub custom: std::collections::BTreeMap<String, f64>,
    pub saved: Vec<SavedAnimatorPreset>,
    pub selected: Option<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SavedAnimatorPreset {
    pub id: String,
    pub name: String,
    pub values: std::collections::BTreeMap<String, f64>,
}

impl Default for LyricsAnimator {
    fn default() -> Self {
        Self {
            preset: "Lyssna".into(),
            detail: "Basic".into(),
            custom: Default::default(),
            saved: Vec::new(),
            selected: None,
        }
    }
}

const ANIMATOR_VALUES: usize = 32;
const ANIMATOR_PRESETS: usize = 200;
/// The built-in saved-preset choice holding upstream values.
const DEFAULT_ANIMATOR_PRESET: &str = "default";

fn clean_animator_values(values: &mut std::collections::BTreeMap<String, f64>) {
    values.retain(|key, value| {
        !key.is_empty()
            && key.len() <= 32
            && key.bytes().all(|byte| byte.is_ascii_alphanumeric())
            && value.is_finite()
    });
    while values.len() > ANIMATOR_VALUES {
        values.pop_last();
    }
}

impl LyricsAnimator {
    pub fn clean(&mut self) {
        // "Default" was the only built-in preset before Lyssna (Default)
        // replaced it, so it moves to the new default.
        if !["Lyssna", "AppleStyle", "Legacy", "Bouncy", "Custom"].contains(&self.preset.as_str()) {
            self.preset = "Lyssna".into();
        }
        if !["Basic", "Advanced", "Full", "Full + Extras"].contains(&self.detail.as_str()) {
            self.detail = "Basic".into();
        }
        clean_animator_values(&mut self.custom);
        self.saved.retain(|preset| {
            !preset.id.is_empty()
                && preset.id.len() <= 64
                && !preset.name.trim().is_empty()
                && preset.name.chars().count() <= 80
        });
        self.saved.truncate(ANIMATOR_PRESETS);
        for preset in &mut self.saved {
            clean_animator_values(&mut preset.values);
        }
        if self.selected.as_ref().is_some_and(|id| {
            id != DEFAULT_ANIMATOR_PRESET && !self.saved.iter().any(|preset| &preset.id == id)
        }) {
            self.selected = None;
        }
    }
}

const LIBRARY_SORTS: [&str; 5] = [
    "recents",
    "recently_added",
    "alphabetical",
    "creator",
    "custom",
];

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub library_order: std::collections::BTreeMap<String, LibraryOrder>,
    pub client_id: String,
    pub last_view: String,
    pub show_lyrics: bool,
    pub compact_library: bool,
    /// Local Files appears in Your Library.
    pub show_local_files: bool,
    /// Folders whose songs Local Files shows, each switched on or off.
    pub local_sources: Vec<LocalSource>,
    /// Your Library's dragged width; `None` keeps the responsive default.
    pub library_width: Option<u32>,
    /// Now playing's dragged width; `None` keeps the default.
    pub now_playing_width: Option<u32>,
    /// Your Library's order: recents, recently_added, alphabetical,
    /// creator or custom (Spotify's own order, folders included).
    pub library_sort: String,
    /// Each Spotify folder's own order by folder ID, like Spotify keeps it.
    pub library_folder_sorts: std::collections::BTreeMap<String, String>,
    /// Your Library's rows: compact, list, grid or large_grid.
    pub library_view: String,
    /// Song lists' rows: list (artwork, artists under the title) or compact.
    pub songs_view: String,
    pub lyric_size: f32,
    pub lyric_offset_ms: i64,
    /// Per-song lyric offsets by track URI, added to `lyric_offset_ms`.
    pub lyric_song_offsets: std::collections::BTreeMap<String, i64>,
    pub romanized: bool,
    /// Japanese romaji spelled as lyrics usually are (kyou, wa, wo).
    pub romaji_as_written: bool,
    /// Romanized reading as a row under each line instead of in its place.
    pub romanization_below: bool,
    pub reduce_motion: bool,
    /// Limit Animation Frame Rate: animations stay at or under
    /// `animation_fps_cap`, 15 to 240.
    pub animation_fps_cap_enabled: bool,
    pub animation_fps_cap: u16,
    /// Animations drop to 30 fps while the window is unfocused.
    pub background_fps_cap: bool,
    /// In fullscreen, a music video fills the page behind the lyrics.
    pub fullscreen_video_background: bool,
    pub fullscreen_remember_state: bool,
    pub fullscreen_f_shortcut: bool,
    /// lrc.red syncs a model timed count as lyrics.
    pub lrcred_allow_ai_syncs: bool,
    /// Show Lyssna syncs that are still waiting for review.
    pub lyrics_display_uncurated: bool,
    /// When Lyssna and Apple Music both have a sync: "off", "community"
    /// (offer Apple Music's) or "apple" (show it first).
    pub lyrics_apple_sync_preference: String,
    /// Unison is asked for Spotify songs too, not only YouTube Music ones.
    pub unison_spotify: bool,
    /// The lyrics page artwork crossfades when the song changes.
    pub cover_animation: bool,
    pub liquid_glass: bool,
    /// "dark", "light" or "system".
    pub theme: String,
    pub canvas_lyrics: bool,
    /// YouTube Music songs show their music video in place of the cover.
    pub ytm_music_videos: bool,
    /// The lyrics toolbar carries that switch while a YouTube Music song plays.
    pub ytm_video_button: bool,
    /// YouTube Music's podcasts in search, on Home and in the library.
    pub ytm_podcasts: bool,
    /// Apple Music's animated album covers, looked up per album.
    pub animated_covers: bool,
    /// Play animated covers in the cover, never in place of a Canvas.
    pub animated_covers_in_cover: bool,
    /// The Now playing panel draws the moving artwork behind itself.
    pub npv_ambience: bool,
    /// The full screen seek bar is frosted glass with a glowing fill.
    pub glass_seek: bool,
    /// Space Gravity lyrics; replaced the earlier floating lyrics option.
    #[serde(alias = "floating_lyrics")]
    pub space_gravity: bool,
    /// Highlighter lyrics player: a marker sweeps behind each sung line.
    pub lyrics_highlighter: bool,
    /// The Highlighter's marker colour: "#rrggbb", or "cover" for the
    /// artwork's colour.
    pub lyrics_highlighter_color: String,
    /// Space Gravity with the Highlighter: marker lines join sung words.
    pub gravity_links: bool,
    /// Their width as a percentage of the Highlighter's band, 10 to 100.
    pub gravity_link_width: u8,
    /// How many words float around the current line, 50 to 150 percent.
    pub gravity_word_density: u8,
    pub gravity_max_rotation: u8,
    pub gravity_rotation_speed: u16,
    pub gravity_bounce: bool,
    pub lyrics_rainbow: bool,
    pub gravity_current_line: bool,
    /// Translations bundled with lyrics; hidden unless asked for.
    pub lyrics_translations: bool,
    pub lyrics_translation_below: bool,
    /// Unset until first run after it was added: someone who already showed
    /// supplied translations never agreed to send lyrics to Google.
    pub lyrics_translate: Option<bool>,
    pub experimental_word_sync: bool,
    pub estimate_syllables: bool,
    pub split_existing_words: bool,
    /// Lyrics page layout toggles from the lyrics toolbar.
    pub lyrics_hide_artwork: bool,
    pub lyrics_artwork_right: bool,
    pub lyrics_up_next: bool,
    pub lyrics_compact: bool,
    pub ttml_creator: bool,
    pub ttml_legacy_word_animations: bool,
    /// Discord shows the song being synced while the TTML Creator is open.
    pub ttml_discord_presence: bool,
    pub ytm_discord_presence: bool,
    /// The lyrics toolbar sits at the bottom of the page instead of the top.
    pub lyrics_toolbar_bottom: bool,
    /// Lyrics display options from Spicy Lyrics' settings panel.
    pub lyrics_right_align: bool,
    pub lyrics_flip_duet: bool,
    pub lyrics_wide_duet: bool,
    /// Credits sit on the side of the song's last lead line.
    pub lyrics_credits_follow: bool,
    pub lyrics_simple: bool,
    pub lyrics_text_blur: bool,
    pub seasonal_offset_minutes: Option<i16>,
    /// In full screen, sung lines fade away and the rest dim, as in Spicy
    /// Lyrics' Minimal Lyrics Mode.
    pub lyrics_minimal: bool,
    /// Frequency bars behind the lyrics, tinted by the cover.
    pub lyrics_visualiser: bool,
    /// The visualiser's opacity, in percent.
    pub lyrics_visualiser_opacity: u8,
    /// Snow behind the lyrics during Lyssna's winter event.
    pub lyrics_snowfall: bool,
    /// Snow on every song in season, not only winter songs.
    pub lyrics_snow_all: bool,
    /// Snow density, flake size and fall speed in percent; wind from -100
    /// (left) to 100 (right).
    pub lyrics_snow_density: u16,
    pub lyrics_snow_size: u16,
    pub lyrics_snow_speed: u16,
    pub lyrics_snow_wind: i16,
    pub lyrics_snow_music: bool,
    pub lyrics_snow_frost: bool,
    pub lyrics_snow_glow: bool,
    /// Unset follows `lyrics_snowfall`, which used to cover New Year too.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lyrics_new_year_countdown: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lyrics_new_year_fireworks: Option<bool>,
    pub lyrics_new_year_firework_volume: u8,
    pub lyrics_new_year_every_midnight: bool,
    pub lyrics_new_year_lower_music: bool,
    /// In Minimal lyrics mode, lines sung over an earlier line stay dimmed.
    pub lyrics_keep_overlaps: bool,
    /// Unique Word Filters: "off", "gibberish", or "lower" or "upper" case.
    pub lyrics_word_filter: String,
    pub lyrics_line_hover: bool,
    pub lyrics_sections: bool,
    /// Off keeps the singer colours without the section headings.
    pub lyrics_section_headings: bool,
    /// Placeholder lines while lyrics load, instead of a message.
    pub lyrics_skeleton: bool,
    /// Songs without lyrics say so; off shows only the song. Failures to
    /// reach a source always show.
    pub lyrics_no_lyrics_notice: bool,
    /// The lyrics toolbar's cache button and what it clears: "song" (this
    /// song's saved copy), "reload" (nothing saved) or "all" (every saved
    /// copy). The song's lyrics are fetched again after each.
    pub lyrics_cache_button: bool,
    pub lyrics_cache_action: String,
    pub lyrics_early_scroll: bool,
    /// While browsing lyrics, a button returns to the current line.
    pub lyrics_follow_button: bool,
    pub lyrics_interactive_menu: bool,
    /// Lyrics follow the song on a spring; off uses plain smooth scrolling.
    pub lyrics_smooth_scroll: bool,
    /// After a seek, the Now Playing card jumps to the line; off glides there.
    pub lyrics_compact_snap: bool,
    /// How far ahead Early scroll moves, in milliseconds: 0 to 800.
    pub lyrics_early_scroll_ms: u16,
    /// Clicking a lyric seeks 300 ms before it, covering the fade-in some
    /// Spotify devices play after a seek.
    pub lyrics_seek_compensation: bool,
    /// Replaced by `lyrics_year_position`; read from older files only.
    #[serde(skip_serializing)]
    pub lyrics_hide_year: bool,
    pub lyrics_year_position: YearPosition,
    pub lyrics_hide_npv: bool,
    pub lyrics_hide_npv_empty: bool,
    /// Lyrics page background: "animated", "static", "cover" (the album
    /// art), "artist" (the artist's header photo), "color" or "none".
    pub lyrics_background: String,
    /// Blur over the Cover art and Artist header backgrounds, 0 to 48 px.
    pub lyrics_background_blur: u8,
    /// Percentage of the default artwork background lighting, 0 to 150.
    pub lyrics_background_brightness: u8,
    /// When TTML lyrics show with default timing and rendering: off, temporary or always.
    pub ttml_reviewer: String,
    pub lyrics_pinned_footer: PinnedLyricsFooter,
    // Absent from older files, whose Off was only ever the old default.
    #[serde(default)]
    pub lyrics_pinned_footer_chosen: bool,
    pub fullscreen_always_show: FullscreenAlwaysShow,
    pub fullscreen_volume: FullscreenVolume,
    /// Lyrics slide down out of view before full screen closes.
    pub fullscreen_animate_close: bool,
    /// Escape leaves the lyrics page too, closing full screen on the way.
    pub lyrics_escape_exits: bool,
    /// Escape goes from full screen to Cinema mode, unless it leaves the page.
    pub lyrics_escape_to_cinema: bool,
    pub lyrics_animator: LyricsAnimator,
    /// Lyric sources in the order they are tried, and the ones turned off.
    pub lyrics_source_order: Vec<String>,
    pub lyrics_sources_disabled: Vec<String>,
    // Absent from older files, so they read as layout 0 and get reset.
    #[serde(default)]
    pub lyrics_sources_layout: u32,
    /// Settings reopens on the tab and scroll position it was closed at.
    pub settings_remember_place: bool,
    /// Developer mode: F12 and Settings > Advanced open the WebView's
    /// developer tools.
    pub developer_mode: bool,
    /// Hide settings: whether rows can be hidden, whether each shows a hide
    /// button, and the hidden rows' IDs.
    pub settings_allow_hiding: bool,
    pub show_connection_status: bool,
    /// Keep the local diagnostics log.
    pub diagnostic_logging: bool,
    pub settings_hide_buttons: bool,
    pub hidden_settings: Vec<String>,
    /// Effects with a toggle on the lyrics toolbar, in the order pinned.
    pub pinned_lyric_effects: Vec<String>,
    pub ui_font: String,
    /// Off keeps the chosen font but shows the default.
    pub custom_fonts_enabled: bool,
    pub lyrics_font_enabled: bool,
    /// Installed fonts used before, newest first.
    pub font_history: Vec<String>,
    pub ui_zoom_percent: u16,
    pub lyric_font: String,
    pub volume_percent: u8,
    /// Windows mixer level of YouTube Music's WebView2 audio, 0 to 1.
    pub webview_mixer_volume: Option<f32>,
    pub audio_output: Option<String>,
    pub auto_download_updates: bool,
    /// Nightly copies build new code in the background. Off by default:
    /// a build takes minutes of CPU.
    pub auto_build_nightly: bool,
    /// Builds to follow: "stable" or "nightly" (built from source).
    pub update_channel: String,
    /// The close button hides Lyssna to the notification area and music
    /// keeps playing; Quit in the tray menu exits. Off by default. Replaces
    /// an earlier `close_to_tray` that was on by default.
    pub keep_playing_on_close: bool,
    /// A Cinema Lyrics button in the player bar opens the full screen lyrics
    /// in a window of their own, as the pixels-spicy-lyrics fork's Cinema
    /// Lyrics Window. Off by default, as there.
    pub cinema_lyrics: bool,
    pub lyrics_popout_button: bool,
    /// Songs overlap when one runs into the next, as Spotify's Crossfade
    /// songs: off by default, 1 to 12 seconds, 5 unless chosen.
    pub crossfade: bool,
    pub crossfade_seconds: u8,
    pub audio_quality: AudioQuality,
    pub download_quality: AudioQuality,
    /// Folder holding downloads; local app data when unset, as Spotify.
    pub offline_location: Option<String>,
    /// Crossfade also into a song played by hand or skipped to while
    /// another plays. Off by default: such songs start straight away.
    pub crossfade_picked: bool,
    /// Play through Spotify Soloist, Spotify's own player, for accounts
    /// whose audio keys Spotify refuses to Lyssna's engine.
    pub soloist: bool,
    /// Shuffle and repeat ("off", "context" or "track") as last chosen, so
    /// they carry over to other playlists and the next launch.
    pub shuffle: bool,
    pub repeat: String,
    pub folders: Vec<PlaylistFolder>,
    /// Whether the Now playing panel is open, kept across restarts.
    pub now_playing_open: bool,
    /// Song sort chosen per page (route key); pages missing use playlist order.
    pub song_sorts: std::collections::BTreeMap<String, String>,
    /// Interface options modelled on the Spotify+ extension.
    pub spotify_plus: SpotifyPlus,
    /// Preferred default music service when multiple providers are connected.
    pub preferred_provider: Option<crate::providers::ProviderId>,
    /// Which service Home and Your Library show when both are connected.
    pub browse_provider: Option<crate::providers::ProviderId>,
    /// Whether YouTube Music was connected and should auto-restore on launch.
    pub ytm_connected: bool,
}

/// Spotify+ options. Older hide-menu fields in saved settings are ignored.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SpotifyPlus {
    /// Spotify folder IDs whose playlists Add to playlist offers; empty
    /// offers every editable playlist.
    pub playlist_folders: Vec<String>,
    /// Offers every playlist without forgetting the folders.
    pub playlist_folders_paused: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            library_order: Default::default(),
            client_id: String::new(),
            last_view: "home".into(),
            show_lyrics: true,
            compact_library: false,
            show_local_files: true,
            local_sources: LocalSource::defaults(),
            library_width: None,
            now_playing_width: None,
            library_sort: "recents".into(),
            library_folder_sorts: Default::default(),
            library_view: "list".into(),
            songs_view: "list".into(),
            lyric_size: 36.0,
            lyric_offset_ms: 0,
            romaji_as_written: true,
            romanization_below: true,
            lyric_song_offsets: Default::default(),
            romanized: false,
            reduce_motion: false,
            animation_fps_cap_enabled: false,
            animation_fps_cap: 60,
            background_fps_cap: false,
            lrcred_allow_ai_syncs: false,
            lyrics_display_uncurated: false,
            lyrics_apple_sync_preference: "off".into(),
            unison_spotify: false,
            fullscreen_video_background: false,
            fullscreen_remember_state: false,
            fullscreen_f_shortcut: false,
            cover_animation: true,
            liquid_glass: false,
            theme: "dark".into(),
            canvas_lyrics: true,
            ytm_music_videos: true,
            ytm_video_button: true,
            ytm_podcasts: false,
            animated_covers: true,
            animated_covers_in_cover: false,
            npv_ambience: true,
            glass_seek: true,
            space_gravity: false,
            lyrics_highlighter: false,
            lyrics_highlighter_color: "#d4b80f".into(),
            gravity_links: true,
            gravity_link_width: 100,
            gravity_word_density: 100,
            gravity_max_rotation: 180,
            gravity_rotation_speed: 100,
            gravity_bounce: false,
            lyrics_rainbow: false,
            gravity_current_line: false,
            lyrics_translations: false,
            lyrics_translation_below: true,
            lyrics_translate: None,
            experimental_word_sync: false,
            estimate_syllables: false,
            split_existing_words: false,
            lyrics_hide_artwork: false,
            lyrics_artwork_right: false,
            lyrics_up_next: true,
            lyrics_compact: false,
            ttml_creator: false,
            ttml_legacy_word_animations: false,
            ttml_discord_presence: false,
            ytm_discord_presence: true,
            lyrics_toolbar_bottom: false,
            lyrics_right_align: false,
            lyrics_flip_duet: false,
            lyrics_wide_duet: true,
            lyrics_credits_follow: false,
            lyrics_simple: false,
            lyrics_text_blur: true,
            seasonal_offset_minutes: None,
            lyrics_minimal: false,
            lyrics_visualiser: false,
            lyrics_visualiser_opacity: 40,
            lyrics_snowfall: true,
            lyrics_snow_all: false,
            lyrics_snow_density: 100,
            lyrics_snow_size: 100,
            lyrics_snow_speed: 100,
            lyrics_snow_wind: 0,
            lyrics_snow_music: true,
            lyrics_snow_frost: false,
            lyrics_snow_glow: false,
            lyrics_new_year_countdown: None,
            lyrics_new_year_fireworks: None,
            lyrics_new_year_firework_volume: 30,
            lyrics_new_year_every_midnight: false,
            lyrics_new_year_lower_music: true,
            lyrics_keep_overlaps: true,
            lyrics_word_filter: "off".into(),
            lyrics_line_hover: false,
            lyrics_sections: true,
            lyrics_section_headings: true,
            lyrics_skeleton: true,
            lyrics_no_lyrics_notice: true,
            lyrics_cache_button: true,
            lyrics_cache_action: "song".into(),
            lyrics_early_scroll: true,
            lyrics_follow_button: true,
            lyrics_interactive_menu: false,
            lyrics_smooth_scroll: true,
            lyrics_compact_snap: false,
            lyrics_early_scroll_ms: 200,
            lyrics_seek_compensation: true,
            lyrics_hide_year: false,
            lyrics_year_position: YearPosition::Left,
            lyrics_hide_npv: false,
            lyrics_hide_npv_empty: false,
            lyrics_background: "animated".into(),
            lyrics_background_blur: 0,
            lyrics_background_brightness: 100,
            ttml_reviewer: "off".into(),
            lyrics_pinned_footer: PinnedLyricsFooter::NoWriters,
            lyrics_pinned_footer_chosen: true,
            fullscreen_always_show: FullscreenAlwaysShow::None,
            fullscreen_volume: FullscreenVolume::Off,
            fullscreen_animate_close: false,
            lyrics_escape_exits: false,
            lyrics_escape_to_cinema: false,
            lyrics_source_order: crate::lyric_sources::DEFAULT_ORDER
                .iter()
                .map(|id| (*id).into())
                .collect(),
            lyrics_sources_disabled: crate::lyric_sources::DEFAULT_DISABLED
                .iter()
                .map(|id| (*id).into())
                .collect(),
            lyrics_sources_layout: crate::lyric_sources::LAYOUT,
            settings_remember_place: true,
            developer_mode: false,
            settings_allow_hiding: false,
            show_connection_status: false,
            diagnostic_logging: true,
            settings_hide_buttons: true,
            hidden_settings: Vec::new(),
            pinned_lyric_effects: Vec::new(),
            ui_font: String::new(),
            custom_fonts_enabled: true,
            lyrics_font_enabled: true,
            font_history: Vec::new(),
            ui_zoom_percent: 110,
            lyric_font: String::new(),
            volume_percent: 100,
            webview_mixer_volume: None,
            audio_output: None,
            auto_download_updates: true,
            auto_build_nightly: false,
            update_channel: "stable".into(),
            keep_playing_on_close: false,
            cinema_lyrics: false,
            lyrics_popout_button: true,
            crossfade: false,
            crossfade_seconds: 5,
            audio_quality: AudioQuality::VeryHigh,
            download_quality: AudioQuality::VeryHigh,
            offline_location: None,
            crossfade_picked: false,
            soloist: false,
            shuffle: false,
            repeat: "off".into(),
            folders: Vec::new(),
            now_playing_open: true,
            song_sorts: Default::default(),
            spotify_plus: SpotifyPlus::default(),
            preferred_provider: None,
            browse_provider: None,
            ytm_connected: false,
            lyrics_animator: LyricsAnimator::default(),
        }
    }
}

/// A folder Local Files reads songs from.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct LocalSource {
    pub path: String,
    pub enabled: bool,
}

impl LocalSource {
    /// Downloads and Music, listed but off, as Spotify lists them.
    pub fn defaults() -> Vec<Self> {
        let Some(dirs) = directories::UserDirs::new() else {
            return Vec::new();
        };
        [dirs.download_dir(), dirs.audio_dir()]
            .into_iter()
            .flatten()
            .map(|path| Self {
                path: path.display().to_string(),
                enabled: false,
            })
            .collect()
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct LibraryOrder {
    pub pinned: Vec<String>,
    pub recent: Vec<String>,
    pub items: Vec<crate::model::Playlist>,
    /// When each context was last played here, in Unix milliseconds, so
    /// Recents keeps its order across restarts.
    pub played: std::collections::BTreeMap<String, i64>,
}

/// Local Files' entry in `LibraryOrder::pinned` and `played`.
pub const LOCAL_FILES: &str = "local";

fn library_id(id: &str) -> bool {
    crate::providers::valid_route_entity_id(id)
}

fn played_key(key: &str) -> bool {
    key == LOCAL_FILES
        || (key.len() <= 128
            && (key.starts_with("spotify:") || key.starts_with("ytm:"))
            && !key.contains("..")
            // Provider IDs (including Spotify user IDs and YTM IDs) may hold '.', '_' and '-'.
            && key
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b":._-".contains(&byte)))
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct PlaylistFolder {
    pub name: String,
    pub playlist_ids: Vec<String>,
    pub show_in_picker: bool,
}

pub fn data_dir() -> Result<PathBuf> {
    let dirs = ProjectDirs::from("", "", "Lyssna")
        .context("Cannot locate Lyssna application data directory")?;
    Ok(dirs.config_dir().to_path_buf())
}

impl Settings {
    /// Crossfade length in seconds, or 0 while Crossfade songs is off.
    pub fn active_crossfade_seconds(&self) -> u8 {
        if self.crossfade {
            self.crossfade_seconds.clamp(1, 12)
        } else {
            0
        }
    }
    /// Keeps Spicy Lyrics display options inside the ranges Settings offers.
    pub fn clean_lyrics_options(&mut self) {
        self.lyrics_translate
            .get_or_insert(!self.lyrics_translations);
        self.lyrics_early_scroll_ms = self.lyrics_early_scroll_ms.min(800);
        self.lyrics_visualiser_opacity = self.lyrics_visualiser_opacity.clamp(5, 100);
        self.lyrics_snow_density = self.lyrics_snow_density.clamp(25, 200);
        self.lyrics_snow_size = self.lyrics_snow_size.clamp(50, 200);
        self.lyrics_snow_speed = self.lyrics_snow_speed.clamp(25, 200);
        self.lyrics_snow_wind = self.lyrics_snow_wind.clamp(-100, 100);
        self.lyrics_new_year_firework_volume = self.lyrics_new_year_firework_volume.min(100);
        self.lyrics_background_blur = self.lyrics_background_blur.min(48);
        self.seasonal_offset_minutes = self
            .seasonal_offset_minutes
            .filter(|minutes| (-720..=840).contains(minutes));
        self.lyrics_background_brightness = self.lyrics_background_brightness.min(150);
        if !matches!(self.ttml_reviewer.as_str(), "off" | "temporary" | "always") {
            self.ttml_reviewer = "off".into();
        }
        let mut fonts = std::collections::HashSet::new();
        self.font_history.retain(|name| {
            !name.trim().is_empty()
                && name.chars().count() <= 100
                && !name.chars().any(char::is_control)
                && fonts.insert(name.to_lowercase())
        });
        self.font_history.truncate(20);
        self.animation_fps_cap = self.animation_fps_cap.clamp(15, 240);
        self.gravity_link_width = self.gravity_link_width.clamp(10, 100);
        self.gravity_max_rotation = self.gravity_max_rotation.min(180);
        self.gravity_rotation_speed = self.gravity_rotation_speed.min(300);
        self.gravity_word_density = self.gravity_word_density.clamp(50, 150);
        let mut seen = std::collections::HashSet::new();
        self.hidden_settings.retain(|id| {
            !id.is_empty()
                && id.len() <= 64
                && id.bytes().all(|byte| byte.is_ascii_graphic())
                && seen.insert(id.clone())
        });
        self.hidden_settings.truncate(200);
        let mut pinned = std::collections::HashSet::new();
        self.pinned_lyric_effects.retain(|id| {
            matches!(
                id.as_str(),
                "space_gravity"
                    | "lyrics_highlighter"
                    | "lyrics_visualiser"
                    | "animator"
                    | "word-filter"
                    | "lyric_font"
                    | "lyrics_translations"
            ) && pinned.insert(id.clone())
        });
        self.lyric_song_offsets.retain(|uri, offset| {
            *offset = (*offset).clamp(-10_000, 10_000);
            *offset != 0 && !uri.is_empty() && uri.len() <= 512
        });
        while self.lyric_song_offsets.len() > 5_000 {
            self.lyric_song_offsets.pop_first();
        }
        if !LIBRARY_SORTS.contains(&self.library_sort.as_str()) {
            self.library_sort = "recents".into();
        }
        self.library_folder_sorts.retain(|id, sort| {
            !id.is_empty() && id.len() <= 128 && LIBRARY_SORTS.contains(&sort.as_str())
        });
        while self.library_folder_sorts.len() > 1000 {
            self.library_folder_sorts.pop_last();
        }
        if !crate::soloist::supported() {
            self.soloist = false;
        }
        if self.download_quality == AudioQuality::Lossless {
            self.download_quality = AudioQuality::VeryHigh;
        }
        if !["dark", "light", "system"].contains(&self.theme.as_str()) {
            self.theme = "dark".into();
        }
        if !["compact", "list", "grid", "large_grid"].contains(&self.library_view.as_str()) {
            self.library_view = "list".into();
        }
        if !["compact", "list"].contains(&self.songs_view.as_str()) {
            self.songs_view = "list".into();
        }
        if !["animated", "static", "cover", "artist", "color", "none"]
            .contains(&self.lyrics_background.as_str())
        {
            self.lyrics_background = "animated".into();
        }
        let mut colour = self.lyrics_highlighter_color.to_ascii_lowercase();
        // The first marker presets were dark fills behind the text; the ink
        // now lies over it, see-through, so each moves to its bright shade.
        if let Some((_, bright)) = [
            ("#7d6f08", "#d4b80f"),
            ("#8a4a10", "#e07a1f"),
            ("#8a2a5c", "#e0479a"),
            ("#5b3290", "#a066e8"),
            ("#24508f", "#3f8ee8"),
            ("#1f7a3a", "#3fbf5f"),
        ]
        .iter()
        .find(|(old, _)| *old == colour)
        {
            colour = (*bright).into();
        }
        self.lyrics_highlighter_color = if colour == "cover"
            || (colour.len() == 7
                && colour.starts_with('#')
                && colour[1..].bytes().all(|byte| byte.is_ascii_hexdigit()))
        {
            colour
        } else {
            "#d4b80f".into()
        };
        if !["off", "sentence", "gibberish", "lower", "upper"]
            .contains(&self.lyrics_word_filter.as_str())
        {
            self.lyrics_word_filter = "off".into();
        }
        if !["off", "community", "apple"].contains(&self.lyrics_apple_sync_preference.as_str()) {
            self.lyrics_apple_sync_preference = "off".into();
        }
        if !["song", "reload", "all"].contains(&self.lyrics_cache_action.as_str()) {
            self.lyrics_cache_action = "song".into();
        }
        if std::mem::take(&mut self.lyrics_hide_year) {
            self.lyrics_year_position = YearPosition::Off;
        }
    }
    fn adopt_pinned_footer(&mut self) {
        if !std::mem::replace(&mut self.lyrics_pinned_footer_chosen, true)
            && self.lyrics_pinned_footer == PinnedLyricsFooter::Off
        {
            self.lyrics_pinned_footer = PinnedLyricsFooter::NoWriters;
        }
    }
    fn adopt_source_layout(&mut self) {
        if self.lyrics_sources_layout < 1 {
            let fresh = Self::default();
            self.lyrics_source_order = fresh.lyrics_source_order;
            self.lyrics_sources_disabled = fresh.lyrics_sources_disabled;
        }
        self.lyrics_sources_layout = crate::lyric_sources::LAYOUT;
    }
    pub fn load() -> Result<Self> {
        flush_saved();
        let path = data_dir()?.join("settings.json");
        let mut settings: Self = if path.exists() {
            serde_json::from_slice(&fs::read(&path)?)
                .context("Cannot read settings.json; existing file was preserved")?
        } else {
            Self::default()
        };
        if settings.client_id.is_empty() {
            settings.client_id = std::env::var("SPOTIFY_CLIENT_ID").unwrap_or_default();
        }
        settings.lyric_size = settings.lyric_size.clamp(18.0, 60.0);
        settings.ui_zoom_percent = settings.ui_zoom_percent.clamp(75, 200);
        settings.lyric_offset_ms = settings.lyric_offset_ms.clamp(-10_000, 10_000);
        settings.clean_lyrics_options();
        settings.adopt_source_layout();
        settings.adopt_pinned_footer();
        settings.lyrics_source_order = crate::lyric_sources::migrate(
            &settings.lyrics_source_order,
            &mut settings.lyrics_sources_disabled,
        );
        settings.audio_output = settings
            .audio_output
            .filter(|name| crate::audio_output::valid_name(name));
        clean_song_sorts(&mut settings.song_sorts);
        for order in settings.library_order.values_mut() {
            order
                .pinned
                .retain(|id| id == LOCAL_FILES || library_id(id));
            order.recent.retain(|id| library_id(id));
            order.items.retain(|item| library_id(&item.id));
            order.played.retain(|key, _| played_key(key));
        }
        settings.repeat = crate::model::normalize_repeat_state(&settings.repeat).into();
        settings.lyrics_animator.clean();
        crate::diagnostic_log::set_kept(settings.diagnostic_logging);
        Ok(settings)
    }

    pub fn save(&self) -> Result<()> {
        anyhow::ensure!(
            self.audio_output
                .as_deref()
                .is_none_or(crate::audio_output::valid_name),
            "Choose a valid audio output"
        );
        anyhow::ensure!(self.library_order.len() <= 16, "Too many library accounts");
        for order in self.library_order.values() {
            anyhow::ensure!(
                order.pinned.len() <= 3
                    && order.recent.len() <= 40
                    && order.items.len() <= 43
                    && order.played.len() <= 64,
                "Library order exceeds limits"
            );
            anyhow::ensure!(
                order
                    .pinned
                    .iter()
                    .all(|id| id == LOCAL_FILES || library_id(id))
                    && order
                        .recent
                        .iter()
                        .chain(order.items.iter().map(|item| &item.id))
                        .all(|id| library_id(id))
                    && order.played.keys().all(|key| played_key(key)),
                "Invalid playlist ID in library order"
            );
        }
        let directory = data_dir()?;
        crate::diagnostic_log::set_kept(self.diagnostic_logging);
        #[cfg(test)]
        {
            write_settings_file(&directory, self)?;
        }
        #[cfg(not(test))]
        {
            schedule_settings_write(directory, self.clone());
        }
        Ok(())
    }
}

fn write_settings_file(directory: &std::path::Path, settings: &Settings) -> Result<()> {
    fs::create_dir_all(directory)?;
    let temporary = directory.join("settings.json.tmp");
    fs::write(&temporary, serde_json::to_vec_pretty(settings)?)?;
    fs::rename(temporary, directory.join("settings.json"))
        .context("Cannot save Lyssna settings")?;
    Ok(())
}

#[cfg(not(test))]
mod async_save {
    use super::{Settings, write_settings_file};
    use std::path::PathBuf;
    use std::sync::{Condvar, Mutex, OnceLock};
    use std::time::Duration;

    struct Pending {
        next: Option<(PathBuf, Settings)>,
        writing: bool,
        flushing: bool,
    }

    static WRITER: OnceLock<(Mutex<Pending>, Condvar)> = OnceLock::new();

    fn hub() -> &'static (Mutex<Pending>, Condvar) {
        WRITER.get_or_init(|| {
            let pair = (
                Mutex::new(Pending {
                    next: None,
                    writing: false,
                    flushing: false,
                }),
                Condvar::new(),
            );
            let _ = std::thread::Builder::new()
                .name("settings-save".into())
                .spawn(move || {
                    let (lock, cvar) = hub();
                    loop {
                        let job = {
                            let Ok(mut guard) = lock.lock() else {
                                return;
                            };
                            while guard.next.is_none() {
                                guard = match cvar.wait(guard) {
                                    Ok(g) => g,
                                    Err(_) => return,
                                };
                            }
                            if !guard.flushing {
                                let (g, _) =
                                    match cvar.wait_timeout(guard, Duration::from_millis(200)) {
                                        Ok(res) => res,
                                        Err(_) => return,
                                    };
                                guard = g;
                            }
                            guard.writing = true;
                            guard.next.take()
                        };
                        if let Some((dir, settings)) = job {
                            let _ = write_settings_file(&dir, &settings);
                        }
                        if let Ok(mut guard) = lock.lock() {
                            guard.writing = false;
                            if guard.next.is_none() {
                                guard.flushing = false;
                                cvar.notify_all();
                            }
                        }
                    }
                });
            pair
        })
    }

    pub(super) fn schedule(directory: PathBuf, settings: Settings) {
        let (lock, cvar) = hub();
        if let Ok(mut guard) = lock.lock() {
            guard.next = Some((directory, settings));
            cvar.notify_all();
        }
    }

    pub(super) fn flush() {
        let Some((lock, cvar)) = WRITER.get() else {
            return;
        };
        if let Ok(mut guard) = lock.lock()
            && (guard.next.is_some() || guard.writing)
        {
            guard.flushing = true;
            cvar.notify_all();
            while guard.flushing {
                guard = match cvar.wait(guard) {
                    Ok(g) => g,
                    Err(_) => return,
                };
            }
        }
    }
}

#[cfg(not(test))]
fn schedule_settings_write(directory: std::path::PathBuf, settings: Settings) {
    async_save::schedule(directory, settings);
}

/// Writes settings still waiting, so what is on disk is current.
pub fn flush_saved() {
    #[cfg(not(test))]
    async_save::flush();
}

pub fn valid_client_id(value: &str) -> bool {
    value.len() == 32 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

#[cfg(test)]
mod tests {
    use super::{
        FullscreenAlwaysShow, FullscreenVolume, LyricsAnimator, PinnedLyricsFooter, Settings,
        YearPosition,
    };
    #[test]
    fn lossless_is_spotify_level_five_and_never_a_download_quality() {
        use super::AudioQuality;
        let lossless: AudioQuality = serde_json::from_str("\"lossless\"").unwrap();
        assert_eq!(lossless, AudioQuality::Lossless);
        assert_eq!(lossless.spotify_level(), 5);
        assert_eq!(lossless.kbps(), 320);
        let mut settings = Settings {
            audio_quality: AudioQuality::Lossless,
            download_quality: AudioQuality::Lossless,
            ..Settings::default()
        };
        settings.clean_lyrics_options();
        assert_eq!(settings.audio_quality, AudioQuality::Lossless);
        assert_eq!(settings.download_quality, AudioQuality::VeryHigh);
        assert_eq!(AudioQuality::Lossless.for_free(), AudioQuality::High);
        assert_eq!(AudioQuality::VeryHigh.for_free(), AudioQuality::High);
        assert_eq!(AudioQuality::Normal.for_free(), AudioQuality::Normal);
    }

    #[test]
    fn library_play_times_take_only_spotify_contexts_and_local_files() {
        assert!(super::played_key("spotify:playlist:4123456789abcdefghijkl"));
        assert!(super::played_key("spotify:user:someone:collection"));
        assert!(super::played_key("spotify:user:some_one.x-y:collection"));
        assert!(super::played_key(super::LOCAL_FILES));
        assert!(!super::played_key("https://example.com"));
        assert!(!super::played_key("spotify:playlist:../x"));
        assert!(!super::played_key(&format!("spotify:{}", "a".repeat(130))));
        let order: super::LibraryOrder =
            serde_json::from_str(r#"{"pinned":["local"],"recent":[],"items":[]}"#).unwrap();
        assert!(order.played.is_empty());
    }

    #[test]
    fn older_settings_take_the_new_source_layout_once() {
        let mut old: Settings = serde_json::from_str(
            r#"{"lyrics_source_order":["spotify","musixmatch"],"lyrics_sources_disabled":["musixmatch"]}"#,
        )
        .unwrap();
        old.adopt_source_layout();
        assert_eq!(
            old.lyrics_source_order,
            Settings::default().lyrics_source_order
        );
        assert_eq!(old.lyrics_source_order[..3], ["lyssna", "apple", "lrcred"]);
        assert_eq!(old.lyrics_sources_disabled, ["lrclib"]);
        old.lyrics_source_order.reverse();
        let mut saved: Settings =
            serde_json::from_str(&serde_json::to_string(&old).unwrap()).unwrap();
        saved.adopt_source_layout();
        assert_eq!(saved.lyrics_source_order, old.lyrics_source_order);
    }

    #[test]
    fn a_saved_source_order_survives_a_new_layout() {
        let mut saved: Settings = serde_json::from_str(
            r#"{"lyrics_sources_layout":1,"lyrics_source_order":["musixmatch","lyssna","apple"],"lyrics_sources_disabled":["netease"]}"#,
        )
        .unwrap();
        saved.adopt_source_layout();
        assert_eq!(saved.lyrics_source_order, ["musixmatch", "lyssna", "apple"]);
        assert_eq!(saved.lyrics_sources_disabled, ["netease"]);
        assert_eq!(saved.lyrics_sources_layout, crate::lyric_sources::LAYOUT);
    }

    #[test]
    fn pinned_lyrics_footer_survives_settings_restore_and_unknown_modes() {
        for (value, expected) in [
            ("off", PinnedLyricsFooter::Off),
            ("no_writers", PinnedLyricsFooter::NoWriters),
            ("full", PinnedLyricsFooter::Full),
            ("unknown", PinnedLyricsFooter::Off),
        ] {
            let settings: Settings = serde_json::from_value(serde_json::json!({
                "lyrics_pinned_footer": value
            }))
            .unwrap();
            assert_eq!(settings.lyrics_pinned_footer, expected);
            let restored: Settings =
                serde_json::from_value(serde_json::to_value(settings).unwrap()).unwrap();
            assert_eq!(restored.lyrics_pinned_footer, expected);
        }
        let older: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(older.lyrics_pinned_footer, PinnedLyricsFooter::NoWriters);
    }

    #[test]
    fn an_old_files_unpinned_footer_moves_once_and_a_later_off_stays() {
        let mut saved: Settings =
            serde_json::from_str(r#"{"lyrics_pinned_footer":"off"}"#).unwrap();
        saved.adopt_pinned_footer();
        assert_eq!(saved.lyrics_pinned_footer, PinnedLyricsFooter::NoWriters);
        saved.lyrics_pinned_footer = PinnedLyricsFooter::Off;
        let mut saved: Settings =
            serde_json::from_value(serde_json::to_value(saved).unwrap()).unwrap();
        saved.adopt_pinned_footer();
        assert_eq!(saved.lyrics_pinned_footer, PinnedLyricsFooter::Off);
    }

    #[test]
    fn lyrics_go_to_the_translator_only_for_people_who_chose_it() {
        let clean = |json: &str| {
            let mut settings: Settings = serde_json::from_str(json).unwrap();
            settings.clean_lyrics_options();
            settings.lyrics_translate
        };
        assert_eq!(clean("{}"), Some(true));
        assert_eq!(clean(r#"{"lyrics_translations":true}"#), Some(false));
        assert_eq!(
            clean(r#"{"lyrics_translations":true,"lyrics_translate":true}"#),
            Some(true)
        );
    }

    #[test]
    fn animator_settings_keep_known_presets_and_bounded_values() {
        let mut settings: Settings = serde_json::from_str(
            r#"{"lyrics_animator":{"preset":"Pixel","detail":"Full + Extras",
            "custom":{"wordPeakScale":1.2,"bad key":2},
            "saved":[{"id":"a","name":"Mine","values":{"glowStrength":2}},{"id":"","name":"x"}],
            "selected":"gone"}}"#,
        )
        .unwrap();
        settings.lyrics_animator.clean();
        let animator = &settings.lyrics_animator;
        assert_eq!(animator.preset, "Lyssna");
        assert_eq!(animator.detail, "Full + Extras");
        assert_eq!(animator.custom.len(), 1);
        assert_eq!(animator.saved.len(), 1);
        assert_eq!(animator.selected, None);
        assert_eq!(Settings::default().lyrics_animator.preset, "Lyssna");
        for (stored, kept) in [
            ("Default", "Lyssna"),
            ("Legacy", "Legacy"),
            ("Bouncy", "Bouncy"),
            ("AppleStyle", "AppleStyle"),
            ("Custom", "Custom"),
        ] {
            let mut animator = LyricsAnimator {
                preset: stored.into(),
                ..LyricsAnimator::default()
            };
            animator.clean();
            assert_eq!(animator.preset, kept);
        }
        let mut chosen = LyricsAnimator {
            selected: Some("default".into()),
            ..LyricsAnimator::default()
        };
        chosen.clean();
        assert_eq!(chosen.selected.as_deref(), Some("default"));
    }

    #[test]
    fn saved_floating_lyrics_choice_becomes_space_gravity() {
        let settings: Settings = serde_json::from_str(r#"{"floating_lyrics":true}"#).unwrap();
        assert!(settings.space_gravity);
        assert!(!settings.experimental_word_sync);
        let saved = serde_json::to_value(&settings).unwrap();
        assert_eq!(saved["space_gravity"], true);
        assert!(saved.get("floating_lyrics").is_none());
    }

    #[test]
    fn lyrics_options_start_at_their_defaults_and_stay_in_range() {
        let older: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(older.lyrics_early_scroll_ms, 200);
        assert!(older.lyrics_early_scroll);
        assert!(older.lyrics_seek_compensation);
        assert!(older.lyrics_skeleton);
        assert!(older.cover_animation);
        assert!(older.lyrics_follow_button);
        assert!(older.npv_ambience);
        assert!(older.glass_seek);
        assert!(older.lyrics_keep_overlaps);
        assert!(older.lyrics_smooth_scroll);
        assert!(!older.lyrics_compact_snap);
        assert!(older.lyrics_no_lyrics_notice);
        assert!(older.lyrics_sections);
        assert_eq!(older.fullscreen_always_show, FullscreenAlwaysShow::None);
        let chosen: Settings =
            serde_json::from_str(r#"{"fullscreen_always_show":"both"}"#).unwrap();
        assert_eq!(chosen.fullscreen_always_show, FullscreenAlwaysShow::Both);
        let unknown: Settings =
            serde_json::from_str(r#"{"fullscreen_always_show":"all"}"#).unwrap();
        assert_eq!(unknown.fullscreen_always_show, FullscreenAlwaysShow::None);
        assert_eq!(older.fullscreen_volume, FullscreenVolume::Off);
        let below: Settings = serde_json::from_str(r#"{"fullscreen_volume":"below"}"#).unwrap();
        assert_eq!(below.fullscreen_volume, FullscreenVolume::Below);
        let mut wild: Settings =
            serde_json::from_str(r#"{"lyrics_early_scroll_ms":5000}"#).unwrap();
        wild.clean_lyrics_options();
        assert_eq!(wild.lyrics_early_scroll_ms, 800);
        let mut action: Settings =
            serde_json::from_str(r#"{"lyrics_cache_action":"wipe"}"#).unwrap();
        action.clean_lyrics_options();
        assert_eq!(action.lyrics_cache_action, "song");
        let mut filter: Settings =
            serde_json::from_str(r#"{"lyrics_word_filter":"Shout"}"#).unwrap();
        filter.clean_lyrics_options();
        assert_eq!(filter.lyrics_word_filter, "off");
        let mut gibberish: Settings =
            serde_json::from_str(r#"{"lyrics_word_filter":"gibberish"}"#).unwrap();
        gibberish.clean_lyrics_options();
        assert_eq!(gibberish.lyrics_word_filter, "gibberish");
        let older: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(older.lyrics_highlighter_color, "#d4b80f");
        for (saved, kept) in [
            ("#12AB34", "#12ab34"),
            ("cover", "cover"),
            ("red", "#d4b80f"),
            ("#24508F", "#3f8ee8"),
        ] {
            let mut marker: Settings =
                serde_json::from_value(serde_json::json!({ "lyrics_highlighter_color": saved }))
                    .unwrap();
            marker.clean_lyrics_options();
            assert_eq!(marker.lyrics_highlighter_color, kept);
        }
        let mut background: Settings =
            serde_json::from_str(r#"{"lyrics_background":"legacy","lyrics_background_blur":200,"lyrics_background_brightness":200}"#)
                .unwrap();
        background.clean_lyrics_options();
        assert_eq!(background.lyrics_background, "animated");
        assert_eq!(background.lyrics_background_blur, 48);
        assert_eq!(background.lyrics_background_brightness, 150);
        let older: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(older.lyrics_background_brightness, 100);
        assert_eq!(older.ttml_reviewer, "off");
        let mut pins: Settings = serde_json::from_str(
            r#"{"pinned_lyric_effects":["lyrics_highlighter","nope","lyrics_highlighter","space_gravity","lyrics_visualiser","animator"],"ttml_reviewer":"sometimes"}"#,
        )
        .unwrap();
        pins.clean_lyrics_options();
        assert_eq!(
            pins.pinned_lyric_effects,
            [
                "lyrics_highlighter",
                "space_gravity",
                "lyrics_visualiser",
                "animator"
            ]
        );
        assert_eq!(pins.ttml_reviewer, "off");
        let mut fps: Settings = serde_json::from_str(r#"{"animation_fps_cap":5}"#).unwrap();
        fps.clean_lyrics_options();
        assert_eq!(fps.animation_fps_cap, 15);
        let mut hidden: Settings =
            serde_json::from_str(r#"{"hidden_settings":["romanized","romanized","","bad id"]}"#)
                .unwrap();
        hidden.clean_lyrics_options();
        assert_eq!(hidden.hidden_settings, vec!["romanized"]);
        assert_eq!(older.animation_fps_cap, 60);
        let mut artist: Settings =
            serde_json::from_str(r#"{"lyrics_background":"artist"}"#).unwrap();
        artist.clean_lyrics_options();
        assert_eq!(artist.lyrics_background, "artist");
        assert!(older.lyrics_cache_button);
        assert!(older.settings_remember_place);
    }

    #[test]
    fn hidden_release_year_becomes_year_position_off() {
        let mut hidden: Settings = serde_json::from_str(r#"{"lyrics_hide_year":true}"#).unwrap();
        hidden.clean_lyrics_options();
        assert_eq!(hidden.lyrics_year_position, YearPosition::Off);
        let saved = serde_json::to_value(&hidden).unwrap();
        assert!(saved.get("lyrics_hide_year").is_none());
        assert_eq!(saved["lyrics_year_position"], "off");
        let mut shown: Settings = serde_json::from_str("{}").unwrap();
        shown.clean_lyrics_options();
        assert_eq!(shown.lyrics_year_position, YearPosition::Left);
        let right: Settings = serde_json::from_str(r#"{"lyrics_year_position":"right"}"#).unwrap();
        assert_eq!(right.lyrics_year_position, YearPosition::Right);
    }

    #[test]
    fn older_settings_keep_now_playing_open_and_default_sorts() {
        let settings: Settings = serde_json::from_str("{}").unwrap();
        assert!(settings.now_playing_open);
        assert!(settings.song_sorts.is_empty());
    }

    #[test]
    fn song_offsets_drop_zeroes_and_stay_in_range() {
        let mut settings = Settings {
            lyric_song_offsets: std::collections::BTreeMap::from([
                ("spotify:track:a".to_owned(), 50_000),
                ("spotify:track:b".to_owned(), 0),
                ("spotify:track:c".to_owned(), -120),
                (String::new(), 10),
            ]),
            ..Settings::default()
        };
        settings.clean_lyrics_options();
        assert_eq!(
            settings.lyric_song_offsets,
            std::collections::BTreeMap::from([
                ("spotify:track:a".to_owned(), 10_000),
                ("spotify:track:c".to_owned(), -120),
            ])
        );
        let older: Settings = serde_json::from_str("{}").unwrap();
        assert!(older.lyric_song_offsets.is_empty());
    }

    #[test]
    fn song_sorts_keep_only_known_choices_within_limits() {
        let mut sorts = std::collections::BTreeMap::from([
            ("playlist:abc".to_owned(), "recent".to_owned()),
            ("album:abc".to_owned(), "random".to_owned()),
            ("liked".to_owned(), "bogus".to_owned()),
            ("x".repeat(200), "recent".to_owned()),
        ]);
        super::clean_song_sorts(&mut sorts);
        assert_eq!(sorts.len(), 2);
        assert_eq!(sorts["playlist:abc"], "recent");
        assert_eq!(sorts["album:abc"], "random");
        let mut many: std::collections::BTreeMap<_, _> = (0..900)
            .map(|index| (format!("playlist:{index}"), "popular".to_owned()))
            .collect();
        super::clean_song_sorts(&mut many);
        assert_eq!(many.len(), super::MAX_SONG_SORTS);
    }
}
