use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Artist {
    #[serde(default)]
    pub monthly_listeners: Option<u64>,
    pub id: Option<String>,
    #[serde(default)]
    pub uri: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub images: Vec<Artwork>,
    #[serde(default)]
    pub genres: Vec<String>,
    pub followers: Option<Followers>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verified: Option<bool>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub biography: String,
    /// The wide header photo from the artist's page, for the lyrics page's
    /// Artist header background.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub header_image: String,
    /// The first photo of the artist's About section, which Spotify's
    /// About the artist card shows.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub gallery_image: String,
    /// Set once the artist's About details arrived, so Now playing's card
    /// waits for its photo instead of showing the avatar first.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub about_loaded: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<crate::providers::ProviderId>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub alternates: Vec<Artist>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Followers {
    pub total: u64,
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Artwork {
    pub url: String,
    #[serde(default)]
    pub width: Option<u32>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Album {
    #[serde(default)]
    pub copyrights: Vec<Copyright>,
    pub id: Option<String>,
    #[serde(default)]
    pub uri: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub images: Vec<Artwork>,
    #[serde(default)]
    pub artists: Vec<Artist>,
    #[serde(default)]
    pub release_date: String,
    #[serde(default)]
    pub album_type: String,
    #[serde(default)]
    pub total_tracks: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<crate::providers::ProviderId>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub alternates: Vec<Album>,
}
#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Copyright {
    pub text: String,
    #[serde(rename = "type")]
    pub kind: String,
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Track {
    #[serde(default)]
    pub added_at: String,
    #[serde(default)]
    pub explicit: bool,
    #[serde(default)]
    pub songwriters: Vec<String>,
    pub id: Option<String>,
    #[serde(default)]
    pub uri: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub artists: Vec<Artist>,
    #[serde(default)]
    pub album: Album,
    #[serde(default)]
    pub duration_ms: u64,
    #[serde(default)]
    pub is_local: bool,
    /// A local song found in a Local Files folder, so it can play.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub on_disk: bool,
    /// A local file's own ISRC tag.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub isrc: Option<String>,
    /// Context (album, playlist, artist) a recently played track came from.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub played_context: String,
    /// Spotify cannot play it for this account: removed, not released yet,
    /// or not offered in the listener's country, with no alternative.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unavailable: bool,
    /// How often the listener played it, from a Spotify-made list such as Your Top Songs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub listener_plays: Option<u64>,
    /// Spotify's line on why it made that list, e.g. "You came back to this on 68 different days".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub listener_note: Option<String>,
    /// The colour Spotify gives those plays on this list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub listener_colour: Option<String>,
    /// Which streaming provider this track comes from (defaults to Spotify when absent).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<crate::providers::ProviderId>,
    /// Matching versions of this track available on other connected providers.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub alternates: Vec<Track>,
    /// YouTube Music's classification of the currently loaded recording.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ytm_video_type: Option<crate::providers::ytm::YtmVideoType>,
}

impl Track {
    pub fn provider_id(&self) -> crate::providers::ProviderId {
        self.provider
            .or_else(|| crate::providers::ProviderId::from_uri(&self.uri))
            .unwrap_or(crate::providers::ProviderId::Spotify)
    }

    pub fn artist(&self) -> String {
        self.artists
            .iter()
            .map(|artist| artist.name.as_str())
            .collect::<Vec<_>>()
            .join(", ")
    }

    pub fn addable(&self) -> bool {
        !self.is_local && self.id.is_some() && self.uri.starts_with("spotify:track:")
    }
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Profile {
    #[serde(default)]
    pub images: Vec<Artwork>,
    pub id: String,
    pub display_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<crate::providers::ProviderId>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Owner {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub display_name: Option<String>,
}

/// A Spotify library folder a playlist sits in.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct FolderRef {
    pub id: String,
    pub name: String,
}

/// A Spotify library folder with the folders around it, outermost first.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct LibraryFolder {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub parents: Vec<String>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Playlist {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub images: Vec<Artwork>,
    #[serde(default)]
    pub owner: Owner,
    #[serde(default)]
    pub collaborative: bool,
    /// Spotify folders containing this playlist, outermost first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub folders: Vec<FolderRef>,
    /// When it joined Your Library, in Unix milliseconds; 0 when unknown.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub added_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<crate::providers::ProviderId>,
}

fn is_zero(value: &i64) -> bool {
    *value == 0
}

impl Playlist {
    pub fn editable_by(&self, user_id: &str) -> bool {
        !user_id.is_empty() && (self.owner.id == user_id || self.collaborative)
    }
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Device {
    pub id: Option<String>,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub is_active: bool,
    #[serde(default)]
    pub volume_percent: Option<u8>,
    /// Spotify Connect lists the speaker on standby.
    #[serde(default)]
    pub is_offline: bool,
    /// The Web API sends this as `type`, e.g. "Smartphone".
    #[serde(default, alias = "type")]
    pub kind: String,
    #[serde(default)]
    pub platform: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct AdInfo {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub author: String,
    #[serde(default, alias = "durationMs")]
    pub duration_ms: u64,
    #[serde(default, alias = "progressMs")]
    pub progress_ms: u64,
    #[serde(default)]
    pub skippable: bool,
    #[serde(default, alias = "skipInSec", skip_serializing_if = "Option::is_none")]
    pub skip_in_sec: Option<u32>,
    #[serde(
        default,
        alias = "thumbnailUrl",
        skip_serializing_if = "Option::is_none"
    )]
    pub thumbnail_url: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Playback {
    pub item: Option<Track>,
    #[serde(default)]
    pub is_playing: bool,
    pub progress_ms: Option<u64>,
    #[serde(default)]
    pub shuffle_state: bool,
    #[serde(
        default = "default_repeat_state",
        deserialize_with = "deserialize_repeat_state"
    )]
    pub repeat_state: String,
    #[serde(default)]
    pub device: Device,
    /// URI of the playlist, album, artist or Liked Songs collection playing.
    /// The Web API sends `{"uri": ...}` or null; snapshots carry the string.
    #[serde(default, deserialize_with = "context_uri")]
    pub context: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ad: Option<AdInfo>,
}

impl Default for Playback {
    fn default() -> Self {
        Self {
            item: None,
            is_playing: false,
            progress_ms: None,
            shuffle_state: false,
            repeat_state: default_repeat_state(),
            device: Device::default(),
            context: None,
            ad: None,
        }
    }
}

pub fn normalize_repeat_state(value: &str) -> &'static str {
    match value {
        "context" => "context",
        "track" => "track",
        _ => "off",
    }
}

fn default_repeat_state() -> String {
    "off".into()
}

fn deserialize_repeat_state<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<String, D::Error> {
    let value = Option::<String>::deserialize(deserializer)?;
    Ok(normalize_repeat_state(value.as_deref().unwrap_or("")).into())
}

fn context_uri<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Context {
        Uri(String),
        Object { uri: Option<String> },
    }
    Ok(match Option::<Context>::deserialize(deserializer)? {
        Some(Context::Uri(uri)) | Some(Context::Object { uri: Some(uri) }) => Some(uri),
        _ => None,
    }
    .filter(|uri| !uri.is_empty()))
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct PlaylistDetails {
    pub owner: String,
    #[serde(default)]
    pub owner_profile: Option<Profile>,
    pub total_tracks: Option<usize>,
    pub format: String,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct BrowseInfo {
    pub playlist: Option<PlaylistDetails>,
    pub album_details: Option<crate::album::AlbumDetails>,
    pub key: String,
    pub title: String,
    pub subtitle: String,
    pub images: Vec<Artwork>,
    pub artist: Option<Artist>,
    pub album: Option<Album>,
    pub albums: Vec<Album>,
    pub overview: Option<crate::artist::ArtistOverview>,
}

#[derive(Clone, Default, Serialize)]
pub struct PlayingDetails {
    pub artists: Vec<Artist>,
    pub queue: Vec<Track>,
    /// How many songs at the front of `queue` the listener added, shown
    /// under Next in queue before the playing context's songs.
    #[serde(default)]
    pub queued: usize,
    /// How many songs at the front of `queue` can be taken out of it, where
    /// that is more than `queued`.
    #[serde(default)]
    pub removable: usize,
}

impl Playback {
    /// Apply native decoder metadata, retaining richer catalogue fields for the same song.
    /// `volume` is this computer's own volume: the device shown before may
    /// have been a speaker with its own level.
    pub fn load_native_track(
        &mut self,
        track: Track,
        native_id: Option<&str>,
        own_name: &str,
        volume: u8,
    ) -> bool {
        self.is_playing = false;
        self.device.name = own_name.into();
        self.device.id = native_id.map(str::to_owned);
        self.device.is_active = true;
        self.device.is_offline = false;
        self.device.volume_percent = Some(volume.min(100));
        if let Some(current) = self
            .item
            .as_mut()
            .filter(|current| current.uri == track.uri)
        {
            current.duration_ms = track.duration_ms;
            if !track.songwriters.is_empty() {
                current.songwriters = track.songwriters;
            }
            return false;
        }
        self.item = Some(track);
        self.progress_ms = Some(0);
        true
    }
    pub fn keep_native_when_empty(
        &self,
        incoming: &Self,
        native_ready: bool,
        native_name: &str,
    ) -> bool {
        (native_ready || !self.is_playing)
            && self.item.is_some()
            && self.device.name == native_name
            && incoming.item.is_none()
    }
    /// The song played to its end and stopped there; Play should restart it.
    pub fn finished(&self) -> bool {
        !self.is_playing
            && self.item.as_ref().is_some_and(|track| {
                track.duration_ms > 0
                    && self.progress_ms.unwrap_or_default() + 1500 >= track.duration_ms
            })
    }
    /// Apply a local player event only to the matching track and device.
    pub fn apply_native_position(
        &mut self,
        native_id: Option<&str>,
        own_name: &str,
        uri: &str,
        position_ms: u64,
        playing: Option<bool>,
    ) -> bool {
        if native_id.is_none()
            || !self.item.as_ref().is_some_and(|track| track.uri == uri)
            || (self.device.id.as_deref() != native_id && self.device.name != own_name)
        {
            return false;
        }
        self.progress_ms = Some(position_ms);
        if let Some(playing) = playing {
            self.is_playing = playing;
        }
        true
    }
}

/// Pick the Web API device to play on: the requested ID when Spotify lists
/// it, else this computer's Lyssna player (matched by name). With no
/// requested device, fall back to the active device.
pub fn resolve_device(
    devices: &[Device],
    requested: Option<&str>,
    own_name: &str,
) -> Option<String> {
    let listed = |id: &str| {
        devices
            .iter()
            .any(|device| device.id.as_deref() == Some(id))
    };
    requested
        .filter(|id| listed(id))
        .map(str::to_owned)
        .or_else(|| {
            devices
                .iter()
                .find(|device| device.name == own_name)
                .and_then(|device| device.id.clone())
        })
        .or_else(|| {
            if requested.is_some() {
                return None;
            }
            devices
                .iter()
                .find(|device| device.is_active)
                .and_then(|device| device.id.clone())
        })
}

/// Preserve selection order, remove existing tracks and duplicates in the selection.
pub fn unique_additions(existing: &HashSet<String>, selected: &[Track]) -> Vec<String> {
    let mut seen = existing.clone();
    selected
        .iter()
        .filter(|track| track.addable())
        .filter_map(|track| seen.insert(track.uri.clone()).then_some(track.uri.clone()))
        .collect()
}

/// Playable URIs around `index` (at most `limit`), with the clicked track's
/// position inside the window. Local files cannot be started through the Web API.
pub fn play_window(tracks: &[Track], index: usize, limit: usize) -> Option<(Vec<String>, usize)> {
    let playable: Vec<(usize, &str)> = tracks
        .iter()
        .enumerate()
        .filter(|(_, track)| {
            !track.unavailable
                && (track.uri.starts_with("spotify:track:")
                    || track.uri.starts_with("spotify:episode:"))
        })
        .map(|(position, track)| (position, track.uri.as_str()))
        .collect();
    let clicked = playable
        .iter()
        .position(|(position, _)| *position == index)?;
    let start = clicked
        .saturating_sub(limit / 5)
        .min(playable.len().saturating_sub(limit));
    let end = (start + limit).min(playable.len());
    Some((
        playable[start..end]
            .iter()
            .map(|(_, uri)| (*uri).to_owned())
            .collect(),
        clicked - start,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn playback_context_reads_web_api_objects_and_snapshot_strings() {
        let context = |json: &str| serde_json::from_str::<Playback>(json).unwrap().context;
        assert_eq!(
            context(r#"{"context":{"uri":"spotify:playlist:abc","type":"playlist"}}"#),
            Some("spotify:playlist:abc".into())
        );
        assert_eq!(
            context(r#"{"context":"spotify:album:abc"}"#),
            Some("spotify:album:abc".into())
        );
        assert_eq!(context(r#"{"context":null}"#), None);
        assert_eq!(context(r#"{"context":{"uri":""}}"#), None);
        assert_eq!(context("{}"), None);
    }
    #[test]
    fn playback_repeat_state_defaults_and_normalizes_invalid_values() {
        assert_eq!(Playback::default().repeat_state, "off");
        let repeat = |json: &str| serde_json::from_str::<Playback>(json).unwrap().repeat_state;
        assert_eq!(repeat("{}"), "off");
        assert_eq!(repeat(r#"{"repeat_state":""}"#), "off");
        assert_eq!(repeat(r#"{"repeat_state":null}"#), "off");
        assert_eq!(repeat(r#"{"repeat_state":"none"}"#), "off");
        assert_eq!(repeat(r#"{"repeat_state":"context"}"#), "context");
        assert_eq!(repeat(r#"{"repeat_state":"track"}"#), "track");
    }
    #[test]
    fn a_song_stopped_at_its_end_counts_as_finished() {
        let mut playback = Playback {
            item: Some(Track {
                duration_ms: 188_000,
                ..Track::default()
            }),
            progress_ms: Some(187_200),
            ..Playback::default()
        };
        assert!(playback.finished());
        playback.is_playing = true;
        assert!(!playback.finished(), "still playing out the last second");
        playback.is_playing = false;
        playback.progress_ms = Some(120_000);
        assert!(!playback.finished(), "paused mid-song resumes in place");
        assert!(!Playback::default().finished());
    }

    #[test]
    fn same_song_takeover_accepts_actual_decoder_position() {
        let track = Track {
            uri: "spotify:track:current".into(),
            ..Track::default()
        };
        let mut playback = Playback {
            item: Some(track.clone()),
            progress_ms: Some(77_000),
            is_playing: true,
            device: Device {
                id: Some("spotify-desktop".into()),
                name: "Spotify".into(),
                volume_percent: Some(9),
                ..Device::default()
            },
            ..Playback::default()
        };
        assert!(!playback.load_native_track(track, Some("native-session"), "Lyssna", 35));
        // The speaker's level must not become this computer's.
        assert_eq!(playback.device.volume_percent, Some(35));
        assert!(playback.apply_native_position(
            Some("native-session"),
            "Lyssna",
            "spotify:track:current",
            1200,
            Some(true)
        ));
        assert_eq!(playback.progress_ms, Some(1200));
        assert_eq!(playback.device.name, "Lyssna");
    }

    #[test]
    fn pause_event_updates_web_api_device_alias_without_waiting_for_poll() {
        let mut playback = Playback {
            item: Some(Track {
                uri: "spotify:track:current".into(),
                ..Track::default()
            }),
            is_playing: true,
            device: Device {
                id: Some("web-api-id".into()),
                name: "Lyssna (PC)".into(),
                ..Device::default()
            },
            ..Playback::default()
        };
        assert!(playback.apply_native_position(
            Some("session-id"),
            "Lyssna (PC)",
            "spotify:track:current",
            1234,
            Some(false)
        ));
        assert!(!playback.is_playing);
        assert_eq!(playback.progress_ms, Some(1234));
        playback.device.name = "Phone".into();
        assert!(!playback.apply_native_position(
            Some("session-id"),
            "Lyssna (PC)",
            "spotify:track:current",
            9999,
            Some(true)
        ));
        assert!(!playback.is_playing);
    }

    fn track(id: &str) -> Track {
        Track {
            id: Some(id.into()),
            uri: format!("spotify:track:{id}"),
            ..Track::default()
        }
    }

    #[test]
    fn playlist_additions_skip_existing_repeated_and_local_tracks() {
        let existing = HashSet::from(["spotify:track:one".into()]);
        let mut local = track("local");
        local.is_local = true;
        assert_eq!(
            unique_additions(
                &existing,
                &[
                    track("one"),
                    track("two"),
                    track("two"),
                    local,
                    track("three")
                ]
            ),
            vec!["spotify:track:two", "spotify:track:three"]
        );
    }

    #[test]
    fn device_resolution_prefers_listed_request_then_own_player() {
        let device = |id: &str, name: &str, active: bool| Device {
            id: Some(id.into()),
            name: name.into(),
            is_active: active,
            ..Default::default()
        };
        let devices = vec![
            device("phone", "Phone", true),
            device("web-id", "Lyssna (PC)", false),
        ];
        assert_eq!(
            resolve_device(&devices, Some("phone"), "Lyssna (PC)").as_deref(),
            Some("phone")
        );
        // librespot's own ID is not what the Web API lists: match by name.
        assert_eq!(
            resolve_device(&devices, Some("librespot-id"), "Lyssna (PC)").as_deref(),
            Some("web-id")
        );
        assert_eq!(
            resolve_device(&devices, None, "Lyssna (PC)").as_deref(),
            Some("web-id")
        );
        assert_eq!(
            resolve_device(&devices[..1], None, "Lyssna (PC)").as_deref(),
            Some("phone")
        );
        assert_eq!(resolve_device(&[], None, "Lyssna (PC)"), None);
    }

    #[test]
    fn waiting_for_native_device_does_not_transfer_playback_to_another_device() {
        let devices = vec![Device {
            id: Some("phone".into()),
            name: "Phone".into(),
            is_active: true,
            ..Default::default()
        }];
        assert_eq!(
            resolve_device(&devices, Some("not-yet-listed-native-id"), "Lyssna (PC)"),
            None
        );
    }

    #[test]
    fn play_window_keeps_clicked_track_and_skips_local_files() {
        let mut tracks: Vec<Track> = (0..10).map(|n| track(&n.to_string())).collect();
        tracks[1].uri = "spotify:local:a".into();
        let (uris, offset) = play_window(&tracks, 6, 5).unwrap();
        assert_eq!(uris.len(), 5);
        assert_eq!(uris[offset], "spotify:track:6");
        assert!(!uris.iter().any(|uri| uri.starts_with("spotify:local")));
        let (uris, offset) = play_window(&tracks, 0, 100).unwrap();
        assert_eq!((uris.len(), offset), (9, 0));
        assert!(play_window(&tracks, 1, 5).is_none());
    }
}
