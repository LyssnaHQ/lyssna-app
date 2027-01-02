pub mod album;
pub mod api;
pub mod api_backoff;
#[cfg(feature = "legacy-ui")]
pub mod app;
#[path = "ui/icon_pixels.rs"]
pub mod app_icon;
#[cfg(target_os = "linux")]
pub mod appimage_media;
pub mod artist;
mod audio;
pub mod audio_cache;
mod audio_output;
pub mod auth;
#[cfg(feature = "desktop")]
pub mod autostart;
mod beat;
pub mod browse;
pub mod canvas;
pub mod catalogue;
pub mod chrome_release;
pub mod collection;
pub mod config;
pub mod connection_check;
mod creator_stream;
pub mod credential;
mod data_reset;
#[cfg(feature = "desktop")]
pub mod desktop;
mod diagnostic_log;
pub mod dj;
mod effects;
pub mod genius;
pub mod home;
pub mod jam;
pub mod library_cache;
pub mod library_items;
pub mod link_policy;
pub mod links;
pub mod local_files;
pub mod local_isrc;
mod lyric_answers;
pub mod lyric_bulk;
mod lyric_parse;
pub mod lyric_sources;
pub mod lyrics;
pub mod lyssna_account;
pub mod lyssna_install;
pub mod lyssna_lyrics;
pub mod lyssna_presence;
#[cfg(target_os = "macos")]
pub mod mac_bundle;
#[cfg(target_os = "macos")]
mod macos_audio;
#[cfg(feature = "desktop")]
pub mod media;
#[cfg(windows)]
pub mod mixer;
pub mod model;
pub mod motion_cover;
pub mod native;
pub mod native_browse;
mod native_login;
mod native_remote;
pub mod nightly;
pub mod notify;
pub mod offline;
pub mod offline_queue;
pub mod offline_sync;
mod pcm_dsp;
pub mod playback_coordinator;
mod playback_intent;
pub mod process_priority;
pub mod provider;
pub mod providers;
mod reconnect;
mod recording;
mod release_meta;
pub mod rename;
pub mod resume;
pub mod search;
pub mod settings_transfer;
#[cfg(windows)]
pub mod setup;
pub mod soloist;
#[cfg(windows)]
mod soloist_capture;
pub mod soloist_link;
pub mod song_analysis;
pub mod spotify;
mod stand_ins;
mod time_stretch;
pub mod track_facts;
pub mod translate;
pub mod ttml_presence;
#[cfg(feature = "legacy-ui")]
pub mod ui;
pub mod unison;
pub mod updater;
pub mod user_profile;
#[cfg(feature = "desktop")]
pub mod video_audio;
#[cfg(feature = "desktop")]
mod waveform;
pub mod whats_new;
pub mod worker;
pub mod wrapped;
