//! Unified cross-provider playback coordinator and mixed-provider queue engine.
//!
//! Responsibilities:
//! - Tracks the single active playback provider (`Spotify` or `YouTubeMusic`).
//! - Guarantees exclusive audio handoff (starting a YouTube Music track pauses Spotify
//!   and vice versa) while maintaining consistent volume across handoffs.
//! - Preserves each provider's native playback path for single-provider playlists/albums
//!   (keeping Spotify gapless/crossfade/Connect and YTM's native queue untouched).
//! - Runs a lightweight `MixedQueue` whenever the user plays across providers (Unified
//!   Liked Songs, Unified Search, or cross-provider "Add to queue") and auto-advances
//!   seamlessly across provider boundaries on track end.
//! - Filters out stale playback events from inactive providers.

use anyhow::Result;
use serde_json::json;

use crate::{
    api::PlayerAction,
    providers::{
        ProviderId, strip_ytm_track_uri,
        ytm::{YtmBridge, YtmRepeatMode, innertube::RADIO_PARAMS},
    },
};

/// Concrete playback commands executed on the YouTube Music WebView bridge.
#[derive(Clone, Debug, PartialEq)]
pub enum YtmCommand {
    Play,
    Pause,
    Next,
    Previous,
    SeekSeconds(f64),
    SetVolume(u8),
    RepeatMode(YtmRepeatMode),
    Shuffle,
    PlayVideo {
        video_id: String,
        playlist_id: Option<String>,
    },
    /// A new mix, whatever is queued already.
    PlayRadio {
        video_id: String,
        playlist_id: String,
    },
    PlayQueueIndex(usize),
    PlayQueueVideo {
        video_id: String,
    },
    QueueAdd {
        video_id: String,
        playlist_id: Option<String>,
        next: bool,
    },
    QueueRemove {
        video_id: String,
    },
    QueueClear,
}

/// Ordered side-effect plan produced by `PlaybackCoordinator::plan_action`.
#[derive(Clone)]
pub enum ProviderCommand {
    PauseProvider(ProviderId),
    Spotify(PlayerAction),
    Ytm(YtmCommand),
}

/// Cross-provider queue owned by Lyssna when playback spans multiple services
/// (e.g. Unified Liked Songs, Unified Search, or cross-provider enqueue).
#[derive(Clone, Debug, Default)]
pub struct MixedQueue {
    items: Vec<String>,
    current_index: usize,
    current_override: Option<String>,
    user_queued: Vec<String>,
    history: Vec<String>,
    pub context: Option<String>,
}

impl MixedQueue {
    pub fn new(items: Vec<String>, offset: usize, context: Option<String>) -> Self {
        let current_index = if items.is_empty() {
            0
        } else {
            offset.min(items.len() - 1)
        };
        Self {
            items,
            current_index,
            current_override: None,
            user_queued: Vec::new(),
            history: Vec::new(),
            context,
        }
    }

    pub fn current_uri(&self) -> Option<&str> {
        self.current_override
            .as_deref()
            .or_else(|| self.items.get(self.current_index).map(String::as_str))
    }

    pub fn enqueue(&mut self, uri: String) {
        self.user_queued.push(uri);
    }

    pub fn enqueue_next(&mut self, uri: String) {
        self.user_queued.insert(0, uri);
    }

    pub fn remove(&mut self, uri: &str) {
        if let Some(pos) = self.user_queued.iter().position(|item| item == uri) {
            self.user_queued.remove(pos);
            return;
        }
        if let Some(rel) = self
            .items
            .iter()
            .skip(self.current_index + 1)
            .position(|item| item == uri)
        {
            self.items.remove(self.current_index + 1 + rel);
        }
    }

    pub fn clear_user_queue(&mut self) {
        self.user_queued.clear();
    }

    pub fn next(&mut self, repeat: &str) -> Option<String> {
        if repeat == "track" {
            return self.current_uri().map(str::to_owned);
        }
        if let Some(prev) = self.current_uri().map(str::to_owned) {
            self.history.push(prev);
            if self.history.len() > 50 {
                self.history.remove(0);
            }
        }
        if !self.user_queued.is_empty() {
            let next = self.user_queued.remove(0);
            self.current_override = Some(next.clone());
            return Some(next);
        }
        self.current_override = None;
        if self.items.is_empty() {
            return None;
        }
        if self.current_index + 1 < self.items.len() {
            self.current_index += 1;
            return Some(self.items[self.current_index].clone());
        }
        if repeat == "context" {
            self.current_index = 0;
            return Some(self.items[0].clone());
        }
        None
    }

    pub fn previous(&mut self) -> Option<String> {
        if let Some(prev) = self.history.pop() {
            if let Some(idx) = self.items.iter().position(|item| item == &prev) {
                self.current_index = idx;
                self.current_override = None;
            } else {
                self.current_override = Some(prev.clone());
            }
            return Some(prev);
        }
        self.current_override = None;
        if self.current_index > 0 {
            self.current_index -= 1;
            return self.items.get(self.current_index).cloned();
        }
        self.items.first().cloned()
    }

    pub fn skip_to(&mut self, uri: &str) -> Option<String> {
        if let Some(prev) = self.current_uri().map(str::to_owned) {
            self.history.push(prev);
        }
        if let Some(pos) = self.user_queued.iter().position(|item| item == uri) {
            let target = self.user_queued.remove(pos);
            self.user_queued.drain(..pos);
            self.current_override = Some(target.clone());
            return Some(target);
        }
        if let Some(rel) = self
            .items
            .iter()
            .skip(self.current_index + 1)
            .position(|item| item == uri)
        {
            self.user_queued.clear();
            self.current_index = self.current_index + 1 + rel;
            self.current_override = None;
            return Some(self.items[self.current_index].clone());
        }
        None
    }

    /// Returns `(upcoming_uris, user_queued_count)` matching `PlayingDetails { queue, queued }`.
    pub fn upcoming(&self) -> (Vec<String>, usize) {
        let mut out = self.user_queued.clone();
        let queued = out.len();
        if self.current_index + 1 < self.items.len() {
            out.extend_from_slice(&self.items[self.current_index + 1..]);
        }
        (out, queued)
    }
}

/// Authoritative coordinator for playback routing across Spotify and YouTube Music.
#[derive(Clone, Debug)]
pub struct PlaybackCoordinator {
    active_provider: Option<ProviderId>,
    master_volume: u8,
    shuffle: bool,
    repeat: String,
    mixed_queue: Option<MixedQueue>,
}

impl Default for PlaybackCoordinator {
    fn default() -> Self {
        Self::new(100, false, "off".into())
    }
}

impl PlaybackCoordinator {
    pub fn new(volume: u8, shuffle: bool, repeat: String) -> Self {
        Self {
            active_provider: None,
            master_volume: volume.min(100),
            shuffle,
            repeat,
            mixed_queue: None,
        }
    }

    pub fn active_provider(&self) -> Option<ProviderId> {
        self.active_provider
    }

    pub fn set_active_provider(&mut self, provider: Option<ProviderId>) {
        self.active_provider = provider;
    }

    pub fn master_volume(&self) -> u8 {
        self.master_volume
    }

    pub fn is_mixed_queue_active(&self) -> bool {
        self.mixed_queue.is_some()
    }

    pub fn mixed_queue_upcoming(&self) -> Option<(Vec<String>, usize)> {
        self.mixed_queue.as_ref().map(MixedQueue::upcoming)
    }

    /// Returns true when playback/progress events from `provider` should update `Snapshot`.
    pub fn accepts_event(&self, provider: ProviderId) -> bool {
        self.active_provider.is_none() || self.active_provider == Some(provider)
    }

    /// Plans the exact commands needed to execute `action` cleanly across providers.
    pub fn plan_action(
        &mut self,
        action: &PlayerAction,
        current_uri: Option<&str>,
    ) -> Vec<ProviderCommand> {
        if self.active_provider.is_none()
            && let Some(provider) = current_uri.and_then(ProviderId::from_uri)
        {
            self.active_provider = Some(provider);
        }
        match action {
            PlayerAction::Play(Some(uri)) => {
                self.mixed_queue = None;
                self.play_single_uri(uri, None)
            }
            PlayerAction::Play(None) => match self.active_provider {
                Some(ProviderId::YouTubeMusic) => vec![ProviderCommand::Ytm(YtmCommand::Play)],
                _ => vec![ProviderCommand::Spotify(PlayerAction::Play(None))],
            },
            PlayerAction::Pause => match self.active_provider {
                Some(ProviderId::YouTubeMusic) => vec![ProviderCommand::Ytm(YtmCommand::Pause)],
                _ => vec![ProviderCommand::Spotify(PlayerAction::Pause)],
            },
            PlayerAction::Seek(position_ms) => match self.active_provider {
                Some(ProviderId::YouTubeMusic) => vec![ProviderCommand::Ytm(
                    YtmCommand::SeekSeconds(*position_ms as f64 / 1000.0),
                )],
                _ => vec![ProviderCommand::Spotify(PlayerAction::Seek(*position_ms))],
            },
            PlayerAction::Volume(volume) => {
                let vol = (*volume).min(100);
                self.master_volume = vol;
                match self.active_provider {
                    Some(ProviderId::YouTubeMusic) => {
                        vec![ProviderCommand::Ytm(YtmCommand::SetVolume(vol))]
                    }
                    _ => vec![ProviderCommand::Spotify(PlayerAction::Volume(vol))],
                }
            }
            PlayerAction::Shuffle(enabled) => {
                self.shuffle = *enabled;
                match self.active_provider {
                    Some(ProviderId::YouTubeMusic) => {
                        vec![ProviderCommand::Ytm(YtmCommand::Shuffle)]
                    }
                    _ => vec![ProviderCommand::Spotify(PlayerAction::Shuffle(*enabled))],
                }
            }
            PlayerAction::Repeat(mode) => {
                self.repeat = mode.clone();
                match self.active_provider {
                    Some(ProviderId::YouTubeMusic) => {
                        if let Some(ytm_mode) = YtmRepeatMode::from_lyssna_str(mode) {
                            vec![ProviderCommand::Ytm(YtmCommand::RepeatMode(ytm_mode))]
                        } else {
                            Vec::new()
                        }
                    }
                    _ => vec![ProviderCommand::Spotify(PlayerAction::Repeat(mode.clone()))],
                }
            }
            PlayerAction::PlayContext { context, offset } => {
                self.mixed_queue = None;
                // Normalize any legacy `spotify:<kind>:ytm:<id>` context URIs and honor YTM offsets.
                let normalized_ctx = context
                    .strip_prefix("spotify:playlist:ytm:")
                    .map(|id| format!("ytm:playlist:{id}"))
                    .or_else(|| {
                        context
                            .strip_prefix("spotify:album:ytm:")
                            .map(|id| format!("ytm:album:{id}"))
                    })
                    .or_else(|| {
                        context
                            .strip_prefix("spotify:artist:ytm:")
                            .map(|id| format!("ytm:artist:{id}"))
                    });
                let ctx = normalized_ctx.as_deref().unwrap_or(context.as_str());
                let target = offset
                    .as_deref()
                    .and_then(ProviderId::from_uri)
                    .or_else(|| ProviderId::from_uri(ctx))
                    .unwrap_or(ProviderId::Spotify);
                match target {
                    ProviderId::YouTubeMusic => {
                        if ctx.starts_with("ytm:track:") {
                            return self.play_single_uri(ctx, None);
                        }
                        // Only pass `playlistId` for actual YTM playlists (not `MPREb_` album browse IDs).
                        let playlist_id = ctx.strip_prefix("ytm:playlist:").map(str::to_owned);
                        if let Some(offset_uri) = offset.as_deref() {
                            self.play_single_uri(offset_uri, playlist_id)
                        } else if let Some(pid) = playlist_id {
                            self.handoff_to(
                                ProviderId::YouTubeMusic,
                                ProviderCommand::Ytm(YtmCommand::PlayVideo {
                                    video_id: String::new(),
                                    playlist_id: Some(pid),
                                }),
                            )
                        } else {
                            Vec::new()
                        }
                    }
                    ProviderId::Spotify => self.handoff_to(
                        ProviderId::Spotify,
                        ProviderCommand::Spotify(action.clone()),
                    ),
                }
            }
            PlayerAction::PlayUris {
                uris,
                offset,
                context,
            } => {
                if uris.is_empty() {
                    return Vec::new();
                }
                let idx = (*offset).min(uris.len() - 1);
                let has_spotify = uris
                    .iter()
                    .any(|u| ProviderId::from_uri(u) == Some(ProviderId::Spotify));
                let has_ytm = uris
                    .iter()
                    .any(|u| ProviderId::from_uri(u) == Some(ProviderId::YouTubeMusic));

                if has_spotify && !has_ytm {
                    // Single-provider Spotify fast path: keep native gapless/crossfade.
                    self.mixed_queue = None;
                    return self.handoff_to(
                        ProviderId::Spotify,
                        ProviderCommand::Spotify(action.clone()),
                    );
                }

                // Pure-YTM list OR mixed Spotify+YTM list: drive exact order with MixedQueue
                // (or YTM playlistId context when available for pure-YTM playlists).
                if has_ytm
                    && !has_spotify
                    && let Some(playlist_id) = context
                        .as_deref()
                        .and_then(|c| c.strip_prefix("ytm:playlist:"))
                        .map(str::to_owned)
                {
                    self.mixed_queue = None;
                    return self.play_single_uri(&uris[idx], Some(playlist_id));
                }

                let start_uri = uris[idx].clone();
                self.mixed_queue = Some(MixedQueue::new(uris.clone(), idx, context.clone()));
                self.play_single_uri(&start_uri, None)
            }
            PlayerAction::Next => {
                if let Some(queue) = self.mixed_queue.as_mut() {
                    let repeat = self.repeat.clone();
                    return match queue.next(&repeat) {
                        Some(uri) => self.play_single_uri(&uri, None),
                        None => Vec::new(),
                    };
                }
                match self.active_provider {
                    Some(ProviderId::YouTubeMusic) => vec![ProviderCommand::Ytm(YtmCommand::Next)],
                    _ => vec![ProviderCommand::Spotify(PlayerAction::Next)],
                }
            }
            PlayerAction::Previous => {
                if let Some(queue) = self.mixed_queue.as_mut() {
                    return match queue.previous() {
                        Some(uri) => self.play_single_uri(&uri, None),
                        None => Vec::new(),
                    };
                }
                match self.active_provider {
                    Some(ProviderId::YouTubeMusic) => {
                        vec![ProviderCommand::Ytm(YtmCommand::Previous)]
                    }
                    _ => vec![ProviderCommand::Spotify(PlayerAction::Previous)],
                }
            }
            PlayerAction::SkipTo(uri) => {
                if let Some(queue) = self.mixed_queue.as_mut() {
                    return match queue.skip_to(uri) {
                        Some(target) => self.play_single_uri(&target, None),
                        None => Vec::new(),
                    };
                }
                match ProviderId::from_uri(uri) {
                    Some(ProviderId::YouTubeMusic) => {
                        let Some(video_id) = strip_ytm_track_uri(uri) else {
                            return Vec::new();
                        };
                        let mut commands = Vec::new();
                        if self.active_provider == Some(ProviderId::Spotify) {
                            commands.push(ProviderCommand::PauseProvider(ProviderId::Spotify));
                        }
                        self.active_provider = Some(ProviderId::YouTubeMusic);
                        commands.push(ProviderCommand::Ytm(YtmCommand::PlayQueueVideo {
                            video_id: video_id.to_owned(),
                        }));
                        commands
                    }
                    _ => vec![ProviderCommand::Spotify(action.clone())],
                }
            }
            PlayerAction::Enqueue(uri) | PlayerAction::PlayNext(uri) => {
                let next = matches!(action, PlayerAction::PlayNext(_));
                let target = ProviderId::from_uri(uri).unwrap_or(ProviderId::Spotify);
                if let Some(queue) = self.mixed_queue.as_mut() {
                    if next {
                        queue.enqueue_next(uri.clone());
                    } else {
                        queue.enqueue(uri.clone());
                    }
                    return Vec::new();
                }
                if self.active_provider.is_some_and(|active| active != target) {
                    // Promote current single-provider track into MixedQueue so the cross-provider
                    // track plays next seamlessly!
                    let seed = current_uri.map(|u| vec![u.to_owned()]).unwrap_or_default();
                    let mut mq = MixedQueue::new(seed, 0, None);
                    mq.enqueue(uri.clone());
                    self.mixed_queue = Some(mq);
                    return Vec::new();
                }
                match target {
                    ProviderId::YouTubeMusic => {
                        if let Some(video_id) = strip_ytm_track_uri(uri) {
                            vec![ProviderCommand::Ytm(YtmCommand::QueueAdd {
                                video_id: video_id.to_owned(),
                                playlist_id: None,
                                next,
                            })]
                        } else {
                            Vec::new()
                        }
                    }
                    ProviderId::Spotify => {
                        vec![ProviderCommand::Spotify(PlayerAction::Enqueue(uri.clone()))]
                    }
                }
            }
            PlayerAction::RemoveFromQueue(uri) => {
                if let Some(queue) = self.mixed_queue.as_mut() {
                    queue.remove(uri);
                    return Vec::new();
                }
                if self.active_provider == Some(ProviderId::YouTubeMusic)
                    && let Some(video_id) = strip_ytm_track_uri(uri)
                {
                    return vec![ProviderCommand::Ytm(YtmCommand::QueueRemove {
                        video_id: video_id.to_owned(),
                    })];
                }
                vec![ProviderCommand::Spotify(action.clone())]
            }
            PlayerAction::ClearQueue => {
                if let Some(queue) = self.mixed_queue.as_mut() {
                    queue.clear_user_queue();
                    return Vec::new();
                }
                if self.active_provider == Some(ProviderId::YouTubeMusic) {
                    return vec![ProviderCommand::Ytm(YtmCommand::QueueClear)];
                }
                vec![ProviderCommand::Spotify(PlayerAction::ClearQueue)]
            }
            PlayerAction::Resume {
                uris,
                offset,
                position_ms,
                ..
            } => {
                self.mixed_queue = None;
                let uri = uris
                    .get(*offset)
                    .or_else(|| uris.first())
                    .map(String::as_str);
                match uri.and_then(ProviderId::from_uri) {
                    Some(ProviderId::YouTubeMusic) => {
                        let Some(uri) = uri else {
                            return Vec::new();
                        };
                        let mut cmds = self.play_single_uri(uri, None);
                        if *position_ms > 0 {
                            cmds.push(ProviderCommand::Ytm(YtmCommand::SeekSeconds(
                                *position_ms as f64 / 1000.0,
                            )));
                        }
                        cmds
                    }
                    _ => self.handoff_to(
                        ProviderId::Spotify,
                        ProviderCommand::Spotify(action.clone()),
                    ),
                }
            }
            _ => vec![ProviderCommand::Spotify(action.clone())],
        }
    }

    /// Plays a YouTube Music radio, which replaces any queue.
    pub fn play_radio(&mut self, playlist_id: String, video_id: String) -> Vec<ProviderCommand> {
        self.mixed_queue = None;
        self.handoff_to(
            ProviderId::YouTubeMusic,
            ProviderCommand::Ytm(YtmCommand::PlayRadio {
                video_id,
                playlist_id,
            }),
        )
    }

    /// Called when `provider` signals that its current track naturally finished.
    pub fn on_provider_ended(&mut self, provider: ProviderId) -> Vec<ProviderCommand> {
        if self.active_provider != Some(provider) {
            return Vec::new();
        }
        let repeat = self.repeat.clone();
        let next_uri = self
            .mixed_queue
            .as_mut()
            .and_then(|queue| queue.next(&repeat));
        match next_uri {
            Some(uri) => self.play_single_uri(&uri, None),
            None => Vec::new(),
        }
    }

    fn play_single_uri(&mut self, uri: &str, playlist_id: Option<String>) -> Vec<ProviderCommand> {
        match ProviderId::from_uri(uri) {
            Some(ProviderId::YouTubeMusic) => {
                let Some(video_id) = strip_ytm_track_uri(uri) else {
                    return Vec::new();
                };
                self.handoff_to(
                    ProviderId::YouTubeMusic,
                    ProviderCommand::Ytm(YtmCommand::PlayVideo {
                        video_id: video_id.to_owned(),
                        playlist_id,
                    }),
                )
            }
            _ => self.handoff_to(
                ProviderId::Spotify,
                ProviderCommand::Spotify(PlayerAction::Play(Some(uri.to_owned()))),
            ),
        }
    }

    fn handoff_to(&mut self, target: ProviderId, cmd: ProviderCommand) -> Vec<ProviderCommand> {
        let mut out = Vec::new();
        let switching = self.active_provider.is_some_and(|prev| prev != target);
        if let Some(prev) = self.active_provider
            && prev != target
        {
            out.push(ProviderCommand::PauseProvider(prev));
        }
        self.active_provider = Some(target);
        if switching && target == ProviderId::YouTubeMusic {
            out.push(ProviderCommand::Ytm(YtmCommand::SetVolume(
                self.master_volume,
            )));
        }
        out.push(cmd);
        out
    }
}

/// Whether `playlist_id` is the radio YouTube Music makes from `video_id`.
fn is_song_radio(playlist_id: &str, video_id: &str) -> bool {
    !video_id.is_empty() && playlist_id.strip_prefix("RDAMVM") == Some(video_id)
}

/// Executes a `YtmCommand` over a live `YtmBridge`.
pub fn execute_ytm_command(bridge: &YtmBridge, cmd: &YtmCommand) -> Result<()> {
    match cmd {
        YtmCommand::Play => bridge.send_command("play", vec![]),
        YtmCommand::Pause => bridge.send_command("pause", vec![]),
        YtmCommand::Next => bridge.send_command("next", vec![]),
        YtmCommand::Previous => bridge.send_command("previous", vec![]),
        YtmCommand::SeekSeconds(secs) => bridge.send_command("seekTo", vec![json!(secs)]),
        YtmCommand::SetVolume(vol) => bridge.send_command("setVolume", vec![json!(vol.min(&100))]),
        YtmCommand::RepeatMode(mode) => {
            let wire = match mode {
                YtmRepeatMode::None => "NONE",
                YtmRepeatMode::All => "ALL",
                YtmRepeatMode::One => "ONE",
            };
            bridge.send_command("repeatMode", vec![json!(wire)])
        }
        YtmCommand::Shuffle => bridge.send_command("shuffle", vec![]),
        YtmCommand::PlayVideo {
            video_id,
            playlist_id,
        } => {
            if let Some(pid) = playlist_id.as_deref()
                && !video_id.is_empty()
                && let Some(cached) =
                    crate::providers::ytm::innertube::cached_playlist_watch_endpoint(pid, video_id)
            {
                return bridge.send_command("navigate", vec![json!({ "watchEndpoint": cached })]);
            }
            let mut watch = serde_json::Map::new();
            if !video_id.is_empty() {
                watch.insert("videoId".into(), json!(video_id));
            }
            if let Some(pid) = playlist_id {
                let norm = pid.strip_prefix("VL").unwrap_or(pid);
                watch.insert("playlistId".into(), json!(norm));
                if is_song_radio(norm, video_id) {
                    watch.insert("params".into(), json!(RADIO_PARAMS));
                }
            }
            bridge.send_command("navigate", vec![json!({ "watchEndpoint": watch })])
        }
        YtmCommand::PlayRadio {
            video_id,
            playlist_id,
        } => bridge.send_command(
            "navigate",
            vec![json!({ "watchEndpoint": {
                "videoId": video_id,
                "playlistId": playlist_id,
                "params": RADIO_PARAMS,
            } })],
        ),
        YtmCommand::PlayQueueIndex(idx) => bridge.send_command("playQueueIndex", vec![json!(idx)]),
        YtmCommand::PlayQueueVideo { video_id } => {
            bridge.send_command("playQueueVideo", vec![json!(video_id)])
        }
        YtmCommand::QueueAdd {
            video_id,
            playlist_id,
            next,
        } => bridge.send_command(
            "queueAdd",
            vec![json!({ "videoId": video_id, "playlistId": playlist_id, "next": next })],
        ),
        YtmCommand::QueueRemove { video_id } => {
            bridge.send_command("queueRemoveVideo", vec![json!(video_id)])
        }
        YtmCommand::QueueClear => bridge.send_command("queueClear", vec![]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SP1: &str = "spotify:track:0000000000000000000001";
    const SP2: &str = "spotify:track:0000000000000000000002";
    const YTM1: &str = "ytm:track:dQw4w9WgXcQ";
    const YTM2: &str = "ytm:track:9bZkp7q19f0";

    #[test]
    fn song_radio_replaces_a_mixed_queue_and_asks_for_a_new_mix() {
        let mut coord = PlaybackCoordinator::new(65, false, "off".into());
        coord.plan_action(
            &PlayerAction::PlayUris {
                uris: vec![SP1.into(), YTM2.into()],
                offset: 0,
                context: None,
            },
            None,
        );
        assert!(coord.is_mixed_queue_active());

        let plan = coord.plan_action(
            &PlayerAction::PlayContext {
                context: "ytm:playlist:RDAMVMdQw4w9WgXcQ".into(),
                offset: Some(YTM1.into()),
            },
            Some(SP1),
        );
        assert!(!coord.is_mixed_queue_active());
        assert!(matches!(
            plan[0],
            ProviderCommand::PauseProvider(ProviderId::Spotify)
        ));
        let Some(ProviderCommand::Ytm(command)) = plan.last() else {
            panic!("the radio should play on YouTube Music");
        };

        let bridge = YtmBridge::new();
        let sent = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let log = sent.clone();
        bridge.attach_transport(std::sync::Arc::new(move |payload: String| {
            log.lock().unwrap().push(payload);
            Ok(())
        }));
        execute_ytm_command(&bridge, command).unwrap();
        let sent = sent.lock().unwrap().join("\n");
        assert!(
            sent.contains(r#""playlistId":"RDAMVMdQw4w9WgXcQ""#),
            "{sent}"
        );
        assert!(sent.contains(r#""params":"wAEB""#), "{sent}");
    }

    #[test]
    fn a_radio_pauses_spotify_and_replaces_a_mixed_queue() {
        let mut coord = PlaybackCoordinator::default();
        coord.plan_action(&PlayerAction::Play(Some(SP1.into())), None);
        coord.plan_action(&PlayerAction::Enqueue(YTM1.into()), Some(SP1));
        let plan = coord.play_radio("RDAMPLPL1".into(), "9bZkp7q19f0".into());
        assert!(!coord.is_mixed_queue_active());
        assert!(matches!(
            plan[0],
            ProviderCommand::PauseProvider(ProviderId::Spotify)
        ));
        assert!(matches!(
            plan.last(),
            Some(ProviderCommand::Ytm(YtmCommand::PlayRadio { playlist_id, .. }))
                if playlist_id == "RDAMPLPL1"
        ));
    }

    #[test]
    fn only_a_songs_own_radio_asks_for_a_new_mix() {
        assert!(is_song_radio("RDAMVMdQw4w9WgXcQ", "dQw4w9WgXcQ"));
        assert!(!is_song_radio("RDAMVMdQw4w9WgXcQ", "9bZkp7q19f0"));
        assert!(!is_song_radio("PLabc", "dQw4w9WgXcQ"));
        assert!(!is_song_radio("RDAMVM", ""));
    }

    #[test]
    fn ytm_skip_to_preserves_queue_via_play_queue_video() {
        let mut coord = PlaybackCoordinator::new(65, false, "off".into());
        let _ = coord.plan_action(
            &PlayerAction::PlayContext {
                context: "ytm:playlist:PL123".into(),
                offset: Some(YTM1.into()),
            },
            None,
        );
        let skip_cmds = coord.plan_action(&PlayerAction::SkipTo(YTM2.into()), Some(YTM1));
        assert_eq!(coord.active_provider(), Some(ProviderId::YouTubeMusic));
        assert!(skip_cmds.iter().any(|cmd| matches!(
            cmd,
            ProviderCommand::Ytm(YtmCommand::PlayQueueVideo { video_id }) if video_id == "9bZkp7q19f0"
        )));
    }

    #[test]
    fn a_youtube_music_queue_takes_adds_removals_and_clears() {
        let mut coord = PlaybackCoordinator::default();
        coord.plan_action(
            &PlayerAction::PlayContext {
                context: "ytm:playlist:PL123".into(),
                offset: Some(YTM1.into()),
            },
            None,
        );
        let mut only =
            |action: PlayerAction| match coord.plan_action(&action, Some(YTM1)).as_slice() {
                [ProviderCommand::Ytm(command)] => command.clone(),
                _ => panic!("one YouTube Music command expected"),
            };
        let added = |next| YtmCommand::QueueAdd {
            video_id: "9bZkp7q19f0".into(),
            playlist_id: None,
            next,
        };
        assert_eq!(only(PlayerAction::Enqueue(YTM2.into())), added(false));
        assert_eq!(only(PlayerAction::PlayNext(YTM2.into())), added(true));
        assert_eq!(
            only(PlayerAction::RemoveFromQueue(YTM2.into())),
            YtmCommand::QueueRemove {
                video_id: "9bZkp7q19f0".into()
            }
        );
        assert_eq!(only(PlayerAction::ClearQueue), YtmCommand::QueueClear);
    }

    #[test]
    fn play_next_goes_ahead_of_a_mixed_queue_and_last_on_spotify() {
        let mut coord = PlaybackCoordinator::default();
        coord.plan_action(&PlayerAction::Play(Some(YTM1.into())), None);
        coord.plan_action(&PlayerAction::Enqueue(SP1.into()), Some(YTM1));
        coord.plan_action(&PlayerAction::PlayNext(YTM2.into()), Some(YTM1));
        assert_eq!(
            coord.mixed_queue_upcoming(),
            Some((vec![YTM2.into(), SP1.into()], 2))
        );

        let mut spotify = PlaybackCoordinator::default();
        spotify.plan_action(&PlayerAction::Play(Some(SP1.into())), None);
        assert!(matches!(
            spotify.plan_action(&PlayerAction::PlayNext(SP2.into()), Some(SP1)).as_slice(),
            [ProviderCommand::Spotify(PlayerAction::Enqueue(uri))] if uri == SP2
        ));
    }

    #[test]
    fn exclusive_handoff_pauses_previous_provider_and_syncs_volume() {
        let mut coord = PlaybackCoordinator::new(65, false, "off".into());

        // Start Spotify track.
        let cmds = coord.plan_action(&PlayerAction::Play(Some(SP1.into())), None);
        assert_eq!(coord.active_provider(), Some(ProviderId::Spotify));
        assert_eq!(cmds.len(), 1);
        assert!(matches!(cmds[0], ProviderCommand::Spotify(_)));

        // Switch to YTM track -> pauses Spotify, sets YTM volume to 65, starts YTM video.
        let cmds = coord.plan_action(&PlayerAction::Play(Some(YTM1.into())), Some(SP1));
        assert_eq!(coord.active_provider(), Some(ProviderId::YouTubeMusic));
        assert!(matches!(
            cmds[0],
            ProviderCommand::PauseProvider(ProviderId::Spotify)
        ));
        assert!(matches!(
            cmds[1],
            ProviderCommand::Ytm(YtmCommand::SetVolume(65))
        ));
        assert!(matches!(
            cmds[2],
            ProviderCommand::Ytm(YtmCommand::PlayVideo { ref video_id, .. }) if video_id == "dQw4w9WgXcQ"
        ));

        // Stale Spotify events must now be rejected while YTM is active.
        assert!(!coord.accepts_event(ProviderId::Spotify));
        assert!(coord.accepts_event(ProviderId::YouTubeMusic));

        // Switch back to Spotify -> pauses YTM first.
        let cmds = coord.plan_action(&PlayerAction::Play(Some(SP2.into())), Some(YTM1));
        assert_eq!(coord.active_provider(), Some(ProviderId::Spotify));
        assert!(matches!(
            cmds[0],
            ProviderCommand::PauseProvider(ProviderId::YouTubeMusic)
        ));
        assert!(matches!(cmds[1], ProviderCommand::Spotify(_)));
    }

    #[test]
    fn single_provider_spotify_list_bypasses_mixed_queue() {
        let mut coord = PlaybackCoordinator::default();
        let cmds = coord.plan_action(
            &PlayerAction::PlayUris {
                uris: vec![SP1.into(), SP2.into()],
                offset: 0,
                context: None,
            },
            None,
        );
        assert!(!coord.is_mixed_queue_active());
        assert_eq!(coord.active_provider(), Some(ProviderId::Spotify));
        assert!(matches!(
            cmds[0],
            ProviderCommand::Spotify(PlayerAction::PlayUris { .. })
        ));
    }

    #[test]
    fn mixed_queue_advances_seamlessly_across_spotify_and_ytm_on_end_and_next() {
        let mut coord = PlaybackCoordinator::default();
        let cmds = coord.plan_action(
            &PlayerAction::PlayUris {
                uris: vec![SP1.into(), YTM1.into(), SP2.into()],
                offset: 0,
                context: None,
            },
            None,
        );
        assert!(coord.is_mixed_queue_active());
        assert_eq!(coord.active_provider(), Some(ProviderId::Spotify));
        assert!(matches!(cmds[0], ProviderCommand::Spotify(_)));

        // Spotify track finishes -> automatically pauses Spotify & starts YTM1!
        let cmds = coord.on_provider_ended(ProviderId::Spotify);
        assert_eq!(coord.active_provider(), Some(ProviderId::YouTubeMusic));
        assert!(matches!(
            cmds[0],
            ProviderCommand::PauseProvider(ProviderId::Spotify)
        ));
        assert!(cmds.iter().any(|c| matches!(
            c,
            ProviderCommand::Ytm(YtmCommand::PlayVideo { video_id, .. }) if video_id == "dQw4w9WgXcQ"
        )));

        // Inactive Spotify Ended event is ignored while YTM is playing.
        assert!(coord.on_provider_ended(ProviderId::Spotify).is_empty());

        // YTM track finishes -> advances back to SP2!
        let cmds = coord.on_provider_ended(ProviderId::YouTubeMusic);
        assert_eq!(coord.active_provider(), Some(ProviderId::Spotify));
        assert!(matches!(
            cmds[0],
            ProviderCommand::PauseProvider(ProviderId::YouTubeMusic)
        ));

        // Previous returns to YTM1!
        let cmds = coord.plan_action(&PlayerAction::Previous, Some(SP2));
        assert_eq!(coord.active_provider(), Some(ProviderId::YouTubeMusic));
        assert!(cmds.iter().any(|c| matches!(
            c,
            ProviderCommand::Ytm(YtmCommand::PlayVideo { video_id, .. }) if video_id == "dQw4w9WgXcQ"
        )));
    }

    #[test]
    fn cross_provider_enqueue_promotes_into_mixed_queue() {
        let mut coord = PlaybackCoordinator::default();
        coord.plan_action(&PlayerAction::Play(Some(SP1.into())), None);
        assert!(!coord.is_mixed_queue_active());

        // Enqueue a YTM track while playing Spotify!
        let cmds = coord.plan_action(&PlayerAction::Enqueue(YTM2.into()), Some(SP1));
        assert!(cmds.is_empty());
        assert!(coord.is_mixed_queue_active());
        assert_eq!(coord.mixed_queue_upcoming(), Some((vec![YTM2.into()], 1)));

        // Next plays the queued YTM track!
        let cmds = coord.plan_action(&PlayerAction::Next, Some(SP1));
        assert_eq!(coord.active_provider(), Some(ProviderId::YouTubeMusic));
        assert!(cmds.iter().any(|c| matches!(
            c,
            ProviderCommand::Ytm(YtmCommand::PlayVideo { video_id, .. }) if video_id == "9bZkp7q19f0"
        )));
    }

    #[test]
    fn adopts_ytm_active_provider_from_hydrated_current_uri() {
        let mut coord = PlaybackCoordinator::new(80, false, "off".into());
        assert_eq!(coord.active_provider(), None);

        let pause_cmds = coord.plan_action(&PlayerAction::Pause, Some(YTM1));
        assert_eq!(coord.active_provider(), Some(ProviderId::YouTubeMusic));
        assert!(matches!(
            pause_cmds.as_slice(),
            [ProviderCommand::Ytm(YtmCommand::Pause)]
        ));

        let seek_cmds = coord.plan_action(&PlayerAction::Seek(42_500), Some(YTM1));
        assert!(matches!(
            seek_cmds.as_slice(),
            [ProviderCommand::Ytm(YtmCommand::SeekSeconds(s))] if (*s - 42.5).abs() < 0.01
        ));
    }
}
