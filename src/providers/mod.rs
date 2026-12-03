//! Multi-provider music backend registry, URI/ID routing, and provider implementations.
//!
//! Designed so Spotify, YouTube Music, and future providers (such as SoundCloud)
//! share one unified interface, zero-collision namespaced URI/ID routing, and
//! single-entry aggregation.

use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::model::Profile;

pub mod aggregate;
pub mod ytm;

/// Supported music streaming providers.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub enum ProviderId {
    #[serde(rename = "spotify")]
    Spotify,
    #[serde(rename = "youtube_music")]
    YouTubeMusic,
}

impl ProviderId {
    pub const ALL: [Self; 2] = [Self::Spotify, Self::YouTubeMusic];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Spotify => "spotify",
            Self::YouTubeMusic => "youtube_music",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Spotify => "Spotify",
            Self::YouTubeMusic => "YouTube Music",
        }
    }

    pub fn from_uri(uri: &str) -> Option<Self> {
        if uri.starts_with("spotify:") {
            Some(Self::Spotify)
        } else if uri.starts_with("ytm:") {
            Some(Self::YouTubeMusic)
        } else {
            None
        }
    }

    pub fn from_entity_id(id: &str) -> Self {
        if id.starts_with("ytm:") {
            Self::YouTubeMusic
        } else {
            Self::Spotify
        }
    }

    pub fn from_route(key: &str) -> Option<Self> {
        for prefix in [
            "playlist:",
            "album:",
            "artist:",
            "liked-artist:",
            "discography:",
            "artist-shelf:",
        ] {
            if let Some(rest) = key.strip_prefix(prefix) {
                return Some(Self::from_entity_id(rest));
            }
        }
        None
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionState {
    #[default]
    Disconnected,
    Connecting,
    Connected,
    Error,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ProviderStatus {
    pub id: ProviderId,
    pub state: ConnectionState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<Profile>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub error: String,
}

impl ProviderStatus {
    pub fn disconnected(id: ProviderId) -> Self {
        Self {
            id,
            state: ConnectionState::Disconnected,
            profile: None,
            error: String::new(),
        }
    }

    pub fn is_connected(&self) -> bool {
        self.state == ConnectionState::Connected
    }
}

/// Snapshot of multi-provider connection and default preference state.
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct ProvidersSnapshot {
    pub connected_providers: Vec<ProviderStatus>,
    pub preferred_provider: Option<ProviderId>,
    pub prompt_default_provider: Option<ProviderId>,
}

/// Thread-safe registry tracking connected music providers and default preference.
#[derive(Clone)]
pub struct ProviderRegistry {
    inner: Arc<Mutex<RegistryState>>,
}

struct RegistryState {
    statuses: Vec<ProviderStatus>,
    configured_preferred: Option<ProviderId>,
    prompt_default: Option<ProviderId>,
}

impl Default for ProviderRegistry {
    fn default() -> Self {
        Self::new(None)
    }
}

impl ProviderRegistry {
    pub fn new(configured_preferred: Option<ProviderId>) -> Self {
        Self {
            inner: Arc::new(Mutex::new(RegistryState {
                statuses: ProviderId::ALL
                    .into_iter()
                    .map(ProviderStatus::disconnected)
                    .collect(),
                configured_preferred,
                prompt_default: None,
            })),
        }
    }

    pub fn set_connecting(&self, id: ProviderId) -> ProvidersSnapshot {
        let Ok(mut state) = self.inner.lock() else {
            return ProvidersSnapshot::default();
        };
        if let Some(entry) = state.statuses.iter_mut().find(|s| s.id == id) {
            entry.state = ConnectionState::Connecting;
            entry.error.clear();
        }
        state.snapshot()
    }

    /// Marks `id` connected with `profile`. If another provider was already connected
    /// and `id` is not already the configured default, sets `prompt_default_provider`
    /// (unless `restoring` is true, since startup restores should not nag the user).
    pub fn set_connected(
        &self,
        id: ProviderId,
        profile: Profile,
        restoring: bool,
    ) -> ProvidersSnapshot {
        let Ok(mut state) = self.inner.lock() else {
            return ProvidersSnapshot::default();
        };
        let other_connected = state
            .statuses
            .iter()
            .any(|s| s.id != id && s.is_connected());
        let was_connected = state
            .statuses
            .iter()
            .any(|s| s.id == id && s.is_connected());
        if let Some(entry) = state.statuses.iter_mut().find(|s| s.id == id) {
            entry.state = ConnectionState::Connected;
            entry.profile = Some(profile);
            entry.error.clear();
        }
        if !restoring && !was_connected && other_connected && state.configured_preferred != Some(id)
        {
            state.prompt_default = Some(id);
        }
        state.snapshot()
    }

    pub fn set_error(&self, id: ProviderId, message: String) -> ProvidersSnapshot {
        let Ok(mut state) = self.inner.lock() else {
            return ProvidersSnapshot::default();
        };
        if let Some(entry) = state.statuses.iter_mut().find(|s| s.id == id) {
            entry.state = ConnectionState::Error;
            entry.error = message;
        }
        state.snapshot()
    }

    pub fn set_disconnected(&self, id: ProviderId) -> ProvidersSnapshot {
        let Ok(mut state) = self.inner.lock() else {
            return ProvidersSnapshot::default();
        };
        if let Some(entry) = state.statuses.iter_mut().find(|s| s.id == id) {
            entry.state = ConnectionState::Disconnected;
            entry.profile = None;
            entry.error.clear();
        }
        if state.prompt_default == Some(id) {
            state.prompt_default = None;
        }
        state.snapshot()
    }

    pub fn set_preferred(&self, id: Option<ProviderId>) -> ProvidersSnapshot {
        let Ok(mut state) = self.inner.lock() else {
            return ProvidersSnapshot::default();
        };
        state.configured_preferred = id;
        state.prompt_default = None;
        state.snapshot()
    }

    pub fn dismiss_prompt(&self) -> ProvidersSnapshot {
        let Ok(mut state) = self.inner.lock() else {
            return ProvidersSnapshot::default();
        };
        state.prompt_default = None;
        state.snapshot()
    }

    pub fn is_connected(&self, id: ProviderId) -> bool {
        self.inner.lock().is_ok_and(|state| {
            state
                .statuses
                .iter()
                .any(|s| s.id == id && s.is_connected())
        })
    }

    pub fn connected_ids(&self) -> Vec<ProviderId> {
        self.inner
            .lock()
            .map(|state| {
                state
                    .statuses
                    .iter()
                    .filter(|s| s.is_connected())
                    .map(|s| s.id)
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn effective_preferred(&self) -> Option<ProviderId> {
        self.inner
            .lock()
            .ok()
            .and_then(|state| state.effective_preferred())
    }

    pub fn snapshot(&self) -> ProvidersSnapshot {
        self.inner
            .lock()
            .map(|state| state.snapshot())
            .unwrap_or_default()
    }
}

impl RegistryState {
    fn effective_preferred(&self) -> Option<ProviderId> {
        let connected: Vec<ProviderId> = self
            .statuses
            .iter()
            .filter(|s| s.is_connected())
            .map(|s| s.id)
            .collect();
        if let Some(pref) = self.configured_preferred
            && connected.contains(&pref)
        {
            return Some(pref);
        }
        connected.first().copied()
    }

    fn snapshot(&self) -> ProvidersSnapshot {
        ProvidersSnapshot {
            connected_providers: self.statuses.clone(),
            preferred_provider: self.effective_preferred(),
            prompt_default_provider: self.prompt_default,
        }
    }
}

// --- Shared URI & Entity ID validation across providers ---

pub fn is_valid_spotify_id(id: &str) -> bool {
    id.len() == 22 && id.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

pub fn is_valid_ytm_video_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

pub fn is_valid_ytm_entity_id(id: &str) -> bool {
    (2..=128).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

/// Formats a raw YouTube Music entity ID (`PL...`, `MPREb_...`, `UC...`) into Lyssna's
/// zero-collision namespaced entity ID (`ytm:<raw>`).
pub fn ytm_entity_id(raw: &str) -> String {
    if raw.starts_with("ytm:") {
        raw.to_owned()
    } else {
        format!("ytm:{raw}")
    }
}

/// Strips the `ytm:` prefix from a namespaced entity ID and validates the raw ID.
pub fn strip_ytm_id(id: &str) -> Option<&str> {
    id.strip_prefix("ytm:")
        .filter(|raw| is_valid_ytm_entity_id(raw))
}

pub fn ytm_track_uri(video_id: &str) -> String {
    format!("ytm:track:{video_id}")
}

pub fn strip_ytm_track_uri(uri: &str) -> Option<&str> {
    uri.strip_prefix("ytm:track:")
        .filter(|id| is_valid_ytm_video_id(id))
}

/// Accepts either a 22-char Spotify base62 ID or a namespaced `ytm:<id>` entity ID.
pub fn valid_route_entity_id(id: &str) -> bool {
    is_valid_spotify_id(id) || strip_ytm_id(id).is_some()
}

/// Validates a track URI from any supported provider (or local file).
pub fn valid_track_uri(uri: &str) -> bool {
    if uri.starts_with("spotify:local:") {
        return uri.len() <= 1_000
            && matches!(
                librespot_core::SpotifyUri::from_uri(uri),
                Ok(librespot_core::SpotifyUri::Local { .. })
            );
    }
    if let Some(id) = uri.strip_prefix("spotify:track:") {
        return is_valid_spotify_id(id);
    }
    strip_ytm_track_uri(uri).is_some()
}

/// Validates a playable context URI (playlist, album, artist, or liked collection)
/// across all supported providers.
pub fn valid_context_uri(uri: &str) -> bool {
    if uri == "ytm:collection:liked" {
        return true;
    }
    if let Some(rest) = uri.strip_prefix("ytm:")
        && let Some((kind, id)) = rest.split_once(':')
    {
        return matches!(kind, "playlist" | "album" | "artist") && is_valid_ytm_entity_id(id);
    }
    if let Some(user) = uri
        .strip_prefix("spotify:user:")
        .and_then(|rest| rest.strip_suffix(":collection"))
    {
        return !user.is_empty()
            && user.len() <= 64
            && user
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte));
    }
    uri != crate::home::DJ_URI
        && ["spotify:playlist:", "spotify:album:", "spotify:artist:"]
            .iter()
            .any(|prefix| uri.strip_prefix(prefix).is_some_and(is_valid_spotify_id))
}

/// Converts a Spotify or YouTube Music URI into a Lyssna route key.
pub fn route_from_uri(uri: &str) -> Option<String> {
    if uri == "spotify:collection:tracks" || uri == "ytm:collection:liked" {
        return Some("liked".into());
    }
    if let Some(rest) = uri.strip_prefix("spotify:") {
        let mut parts = rest.split(':');
        let kind = parts.next()?;
        let id = parts.next()?;
        if parts.next().is_some()
            || !["album", "artist", "playlist", "track"].contains(&kind)
            || !is_valid_spotify_id(id)
        {
            return None;
        }
        return Some(format!("{kind}:{id}"));
    }
    if let Some(rest) = uri.strip_prefix("ytm:") {
        let mut parts = rest.split(':');
        let kind = parts.next()?;
        let id = parts.next()?;
        if parts.next().is_some() {
            return None;
        }
        return match kind {
            "track" if is_valid_ytm_video_id(id) => Some(format!("track:ytm:{id}")),
            "album" | "artist" | "playlist" if is_valid_ytm_entity_id(id) => {
                Some(format!("{kind}:ytm:{id}"))
            }
            _ => None,
        };
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(id: &str) -> Profile {
        Profile {
            id: id.into(),
            display_name: Some(id.into()),
            ..Default::default()
        }
    }

    #[test]
    fn registry_defaults_to_connected_service_and_prompts_on_second_login() {
        let registry = ProviderRegistry::new(None);
        assert_eq!(registry.effective_preferred(), None);

        // First login (Spotify): becomes default with no prompt.
        let snap = registry.set_connected(ProviderId::Spotify, profile("sp"), false);
        assert_eq!(snap.preferred_provider, Some(ProviderId::Spotify));
        assert_eq!(snap.prompt_default_provider, None);

        // Second login (YouTube Music) interactively: prompts to switch default!
        let snap = registry.set_connected(ProviderId::YouTubeMusic, profile("ytm"), false);
        assert_eq!(snap.preferred_provider, Some(ProviderId::Spotify));
        assert_eq!(snap.prompt_default_provider, Some(ProviderId::YouTubeMusic));

        // User chooses YouTube Music as default -> clears prompt and switches default.
        let snap = registry.set_preferred(Some(ProviderId::YouTubeMusic));
        assert_eq!(snap.preferred_provider, Some(ProviderId::YouTubeMusic));
        assert_eq!(snap.prompt_default_provider, None);

        // Disconnect YTM -> gracefully falls back to Spotify.
        let snap = registry.set_disconnected(ProviderId::YouTubeMusic);
        assert_eq!(snap.preferred_provider, Some(ProviderId::Spotify));
    }

    #[test]
    fn registry_restoring_second_provider_at_startup_does_not_prompt() {
        let registry = ProviderRegistry::new(Some(ProviderId::Spotify));
        registry.set_connected(ProviderId::Spotify, profile("sp"), true);
        let snap = registry.set_connected(ProviderId::YouTubeMusic, profile("ytm"), true);
        assert_eq!(snap.preferred_provider, Some(ProviderId::Spotify));
        assert_eq!(snap.prompt_default_provider, None);
    }

    #[test]
    fn uri_and_route_validators_handle_spotify_and_ytm_without_collisions() {
        assert!(valid_track_uri("spotify:track:0123456789abcdefghijkl"));
        assert!(valid_track_uri("ytm:track:dQw4w9WgXcQ"));
        assert!(!valid_track_uri("ytm:track:../bad"));
        assert!(!valid_track_uri("other:track:abc"));

        assert!(valid_route_entity_id("0123456789abcdefghijkl"));
        assert!(valid_route_entity_id("ytm:PL12345_abc-9"));
        assert!(valid_route_entity_id("ytm:MPREb_xyz123"));
        assert!(!valid_route_entity_id("ytm:../escape"));
        assert!(!valid_route_entity_id("short"));

        assert_eq!(
            route_from_uri("ytm:playlist:PL12345").as_deref(),
            Some("playlist:ytm:PL12345")
        );
        assert_eq!(
            route_from_uri("ytm:album:MPREb_abc123").as_deref(),
            Some("album:ytm:MPREb_abc123")
        );
        assert_eq!(
            route_from_uri("ytm:collection:liked").as_deref(),
            Some("liked")
        );
        assert_eq!(
            route_from_uri("spotify:album:0123456789abcdefghijkl").as_deref(),
            Some("album:0123456789abcdefghijkl")
        );
    }

    #[test]
    fn provider_id_serializes_with_canonical_wire_names() {
        assert_eq!(
            serde_json::to_string(&ProviderId::Spotify).unwrap(),
            "\"spotify\""
        );
        assert_eq!(
            serde_json::to_string(&ProviderId::YouTubeMusic).unwrap(),
            "\"youtube_music\""
        );
        assert_eq!(
            serde_json::from_str::<ProviderId>("\"youtube_music\"").unwrap(),
            ProviderId::YouTubeMusic
        );
        assert_eq!(
            serde_json::from_str::<ProviderId>("\"spotify\"").unwrap(),
            ProviderId::Spotify
        );
    }
}
