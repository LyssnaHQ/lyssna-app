//! Public desktop events. Tokens and the configured provider URL stay in Rust.
use crate::{
    api::PlayerAction,
    auth,
    config::{self, Settings},
    lyrics::Lyrics,
    model::{BrowseInfo, Device, Playback, PlayingDetails, Playlist, Profile, Track},
    native::{self, NativeControls, NativeEvent},
    notify::Notifier,
    updater,
    worker::{Command, Event, LyricCommand, Worker},
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU32, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager, State};

/// Drop playback queued during connect if audio took longer than this.
const QUEUED_NATIVE_TTL: Duration = Duration::from_secs(45);
/// Play on after a dropped connection only if audio came back this soon.
const RESUME_AFTER_DROP: Duration = Duration::from_secs(120);
fn send_queued_native(
    queued: &Mutex<Option<(PlayerAction, Instant)>>,
    controls: &NativeControls,
) -> bool {
    queued
        .lock()
        .ok()
        .and_then(|mut queued| queued.take())
        .filter(|(_, at)| at.elapsed() < QUEUED_NATIVE_TTL)
        .is_some_and(|(action, _)| controls.send(action).is_ok())
}
#[derive(Clone, Serialize)]
pub struct Snapshot {
    narrating: bool,
    home: Option<crate::home::HomePage>,
    home_loading: bool,
    home_error: String,
    canvas_url: Option<String>,
    profile: Option<Profile>,
    playlists: Vec<Playlist>,
    playback: Playback,
    settings: Settings,
    native_ready: bool,
    local_device_name: String,
    local_device_id: String,
    local_desktop: bool,
    native_status: String,
    /// Spotify Soloist's state while it is switched on.
    soloist: Option<crate::soloist::Status>,
    /// Spotify refused this account's audio keys to Lyssna's engine.
    keys_refused: bool,
    provider_configured: bool,
    login_pending: bool,
    /// The signed-in account is on Spotify Free.
    free_account: bool,
    login_issue: Option<auth::LoginIssue>,
    can_follow: bool,
    lyrics: Option<Lyrics>,
    lyric_error: String,
    details: PlayingDetails,
    route: String,
    generation: u64,
    tracks: Vec<Track>,
    search_playlists: Vec<Playlist>,
    search_artists: Vec<crate::model::Artist>,
    search_albums: Vec<crate::model::Album>,
    search_top_results: Vec<String>,
    search_users: Vec<crate::model::Profile>,
    search_playlists_loading: bool,
    search_playlists_error: String,
    browse_info: Option<BrowseInfo>,
    loading: bool,
    more: bool,
    update_status: String,
    update_version: Option<String>,
    update_notes: String,
    notice: String,
    observed_at: u64,
    connected_providers: Vec<crate::providers::ProviderStatus>,
    preferred_provider: Option<crate::providers::ProviderId>,
    prompt_default_provider: Option<crate::providers::ProviderId>,
}
type SearchMergeSlot = Mutex<
    Option<(
        u64,
        Vec<(crate::providers::ProviderId, crate::search::SearchResults)>,
    )>,
>;
type TrackMergeSlot = Mutex<Option<(u64, Vec<(crate::providers::ProviderId, Vec<Track>)>)>>;

struct Inner {
    dj_requests: crate::dj::requests::Requests,
    dj_voice: crate::dj::voice::VoiceCapture,
    home_generation: std::sync::atomic::AtomicU64,
    /// YouTube Music's Home loads beside Spotify's, so it is superseded separately.
    home_generation_ytm: std::sync::atomic::AtomicU64,
    snapshot: Mutex<Snapshot>,
    providers: crate::providers::ProviderRegistry,
    coordinator: Mutex<crate::playback_coordinator::PlaybackCoordinator>,
    ytm_bridge: crate::providers::ytm::YtmBridge,
    ytm_webview: Arc<crate::providers::ytm::webview::YtmWebView>,
    spotify_playlists: Mutex<Vec<Playlist>>,
    ytm_playlists: Mutex<Vec<Playlist>>,
    ytm_library_generation: std::sync::atomic::AtomicU64,
    /// Held while a YouTube Music playlist is reordered.
    ytm_playlist_moves: Arc<Mutex<()>>,
    search_merge: SearchMergeSlot,
    recent_merge: TrackMergeSlot,
    ytm_recent: Mutex<std::collections::VecDeque<Track>>,
    video_audio: crate::video_audio::VideoAudioPlayer,
    live_video_id: Mutex<Option<String>>,
    restoring_spotify: AtomicBool,
    restoring_ytm: AtomicBool,
    commands: mpsc::Sender<Command>,
    lyrics: mpsc::Sender<LyricCommand>,
    controls: NativeControls,
    creator_files: CreatorFiles,
    effects: crate::effects::Effects,
    native_id: Mutex<Option<String>>,
    generation: Mutex<u64>,
    last_native: Mutex<Option<Instant>>,
    pending_track: Mutex<Option<(String, Instant)>>,
    chosen_modes: Mutex<ChosenModes>,
    /// The Jam this computer sends its playback commands to, when the Jam
    /// asks for them.
    jam_commands: Mutex<Option<String>>,
    /// Click-to-audio timing for the last local selection, by page kind.
    start_timing: Mutex<Option<(String, Instant, &'static str)>>,
    /// Local playback requested before native audio connected.
    queued_native: Mutex<Option<(PlayerAction, Instant)>>,
    /// When a dropped connection cut off a playing song; Play resumes it.
    resume_on_ready: Mutex<Option<Instant>>,
    login_cancelled: Mutex<Arc<AtomicBool>>,
    stopped: AtomicBool,
    update_commands: mpsc::Sender<updater::Command>,
    available: Mutex<Option<updater::Update>>,
    ready_update: Mutex<Option<updater::ReadyUpdate>>,
    soloist: Mutex<Option<crate::soloist::Supervisor>>,
    /// Soloist's Spotify Connect device ID once it shows up signed in.
    soloist_device: Mutex<Option<String>>,
    /// Move playback to Soloist as soon as it is ready.
    soloist_takeover: AtomicBool,
    // The song was already playing here, so it moves as it is.
    soloist_carry: AtomicBool,
    soloist_link: Mutex<Option<crate::soloist_link::Link>>,
    events_in: mpsc::Sender<Event>,
}
pub struct Desktop(Arc<Inner>);

#[derive(Default)]
struct CreatorFiles {
    next_id: AtomicU32,
    samples: Mutex<HashMap<u32, crate::waveform::Pcm>>,
    output: crate::audio::AudioBuffer,
}

impl CreatorFiles {
    fn pcm(&self, id: u32) -> Result<crate::waveform::Pcm> {
        lock(&self.samples)?
            .get(&id)
            .cloned()
            .context("The editor audio file is no longer loaded")
    }
}
fn restore_playback(snapshot: &mut Snapshot, value: crate::resume::LastPlayed) {
    if value.dj_context.is_some()
        && let Some(profile) = snapshot.profile.as_ref()
    {
        crate::resume::remember_dj_context(&profile.id, &value.track.uri, value.dj_context);
    }
    snapshot.playback.item = Some(value.track);
    snapshot.playback.progress_ms = Some(value.position_ms);
    snapshot.playback.is_playing = false;
    snapshot.playback.shuffle_state = snapshot.settings.shuffle;
    snapshot.playback.repeat_state = snapshot.settings.repeat.clone();
    snapshot.playback.device = Device {
        name: native::device_name(),
        volume_percent: Some(snapshot.settings.volume_percent.min(100)),
        ..Device::default()
    };
    snapshot.observed_at = now_ms();
    snapshot.lyrics = None;
    snapshot.lyric_error.clear();
    snapshot.canvas_url = None;
    snapshot.details = PlayingDetails::default();
}
pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u64::MAX as u128) as u64
}
fn error(error: impl std::fmt::Display) -> String {
    error.to_string()
}
fn lock<T>(value: &Mutex<T>) -> Result<std::sync::MutexGuard<'_, T>> {
    value
        .lock()
        .map_err(|_| anyhow::anyhow!("Desktop state unavailable"))
}

fn targets_local_device(target: Option<&str>, native_id: Option<&str>, device: &Device) -> bool {
    target == Some("native")
        || target.is_some_and(|target| Some(target) == native_id)
        || device.name == native::device_name()
            && (target.is_none() || target == device.id.as_deref())
}

/// Starts or stops Spotify Soloist to match the setting.
fn sync_soloist(inner: &Inner) {
    let wanted = inner
        .snapshot
        .lock()
        .is_ok_and(|snapshot| snapshot.settings.soloist);
    set_soloist(inner, wanted);
}

fn set_soloist(inner: &Inner, wanted: bool) {
    let Ok(mut slot) = inner.soloist.lock() else {
        return;
    };
    if wanted && slot.is_none() {
        if let Ok(snapshot) = inner.snapshot.lock() {
            apply_quality(&snapshot.settings);
            crate::soloist_link::remember_volume(snapshot.settings.volume_percent);
        }
        *slot = Some(crate::soloist::Supervisor::start());
        if let (Ok(data), Ok(mut link)) = (crate::soloist::data_dir(), inner.soloist_link.lock()) {
            let events = inner.events_in.clone();
            let controls = inner.controls.clone();
            let mut known: Option<crate::model::Track> = None;
            let mut last_playing: Option<crate::soloist_link::State> = None;
            let mut hold: Option<(String, i64)> = None;
            *link = Some(crate::soloist_link::Link::start(
                data,
                move |mut state| {
                    // Soloist's first report of a song can lack its artists and
                    // length, and it does not send a fuller one later.
                    if let Some(track) = state.track.as_mut() {
                        match known.as_ref().filter(|known| known.uri == track.uri) {
                            Some(full) => *track = full.clone(),
                            None => {
                                if let Ok(full) = controls.track(&track.uri) {
                                    *track = full.clone();
                                    known = Some(full);
                                }
                            }
                        }
                    }
                    // After a song ends on its own, the next one's audio
                    // trails Soloist's first reports of it.
                    let uri = state.track.as_ref().map(|track| track.uri.clone());
                    if let (Some(previous), Some(uri)) = (&last_playing, &uri)
                        && let Some(lag) = crate::soloist_link::handover_lag(previous, &state)
                    {
                        native::diagnostic(&format!("soloist holds the next song {lag} ms"));
                        hold = Some((uri.clone(), lag));
                    }
                    // Only the handover's own reports wait; a later seek
                    // back to the start plays at once.
                    if let Some((song, lag)) = &hold {
                        let held = uri.as_ref() == Some(song) && state.position_ms <= 1500;
                        if held {
                            state.measured_at += lag;
                        }
                        if !held || state.playing {
                            hold = None;
                        }
                    }
                    crate::soloist::set_playing(state.playing);
                    #[cfg(windows)]
                    crate::soloist_capture::observe(&state);
                    if state.playing {
                        last_playing = Some(state.clone());
                    }
                    let observed_at = now_ms().max(state.measured_at.max(0) as u64);
                    let _ = events.send(Event::SoloistPlayback(
                        Box::new(soloist_playback(state)),
                        observed_at,
                    ));
                },
                {
                    let events = inner.events_in.clone();
                    move || {
                        let _ = events.send(Event::SoloistQueueChanged);
                    }
                },
            ));
        }
    } else if !wanted && let Some(supervisor) = slot.take() {
        drop(slot);
        drop(supervisor);
        if let Ok(mut link) = inner.soloist_link.lock() {
            *link = None;
        }
        if let Ok(mut device) = inner.soloist_device.lock() {
            *device = None;
        }
    }
}

fn soloist_playback(state: crate::soloist_link::State) -> crate::model::Playback {
    let elapsed = if state.playing && state.measured_at > 0 {
        (now_ms() as i64).saturating_sub(state.measured_at).max(0) as u64
    } else {
        0
    };
    crate::model::Playback {
        progress_ms: state.track.as_ref().map(|track| {
            let position = state.position_ms.saturating_add(elapsed);
            if track.duration_ms > 0 {
                position.min(track.duration_ms)
            } else {
                position
            }
        }),
        item: state.track,
        is_playing: state.playing,
        shuffle_state: state.shuffle,
        repeat_state: state.repeat,
        device: Device {
            name: crate::soloist::DEVICE_NAME.into(),
            is_active: state.active,
            volume_percent: state.volume,
            ..Device::default()
        },
        context: state.context,
        ad: None,
    }
}

/// Why Soloist can't take a command yet, from what its supervisor reports.
fn soloist_not_ready(status: Option<&crate::soloist::Status>) -> String {
    use crate::soloist::Status;
    match status {
        Some(Status::NeedsKey) => {
            "Spotify Soloist needs its API key. Add it in Settings under Soloist.".into()
        }
        Some(Status::Installing) => {
            "Spotify Soloist is still downloading. Try again in a moment.".into()
        }
        Some(Status::NeedsPairing) => format!(
            "Spotify Soloist isn't signed in yet. Pick \"{}\" once as the device in a Spotify app on your phone or computer.",
            crate::soloist::DEVICE_NAME
        ),
        Some(Status::Unsupported) => "Spotify Soloist isn't available on this computer.".into(),
        Some(Status::Failed(reason)) => format!("Spotify Soloist couldn't start: {reason}"),
        Some(Status::Ready) => format!(
            "Spotify Soloist is signed in, but Spotify hasn't listed \"{}\" yet. Try again in a moment.",
            crate::soloist::DEVICE_NAME
        ),
        Some(Status::Starting) | None => {
            "Spotify Soloist is still starting. Try again in a moment.".into()
        }
    }
}

/// Soloist's device ID while Soloist plays for this computer.
fn soloist_in_use(inner: &Inner) -> Option<String> {
    let on = inner
        .snapshot
        .lock()
        .is_ok_and(|snapshot| snapshot.settings.soloist);
    let live = inner
        .soloist_link
        .lock()
        .is_ok_and(|link| link.as_ref().is_some_and(|link| link.live()));
    if !(on && live) {
        return None;
    }
    inner.soloist_device.lock().ok().and_then(|id| id.clone())
}

fn soloist_active(inner: &Inner) -> bool {
    inner
        .soloist_link
        .lock()
        .is_ok_and(|link| link.as_ref().is_some_and(|link| link.active()))
}

fn apply_providers_snapshot(
    snapshot: &mut Snapshot,
    ps: crate::providers::ProvidersSnapshot,
    app: &tauri::AppHandle,
) {
    snapshot.connected_providers = ps.connected_providers;
    snapshot.preferred_provider = ps.preferred_provider;
    snapshot.prompt_default_provider = ps.prompt_default_provider;
    let _ = app.emit(
        "lyssna",
        json!({
            "type": "providers",
            "connected_providers": snapshot.connected_providers,
            "preferred_provider": snapshot.preferred_provider,
            "prompt_default_provider": snapshot.prompt_default_provider,
        }),
    );
}

fn publish_unified_library(inner: &Inner, app: &tauri::AppHandle) {
    let Ok(mut snapshot) = inner.snapshot.lock() else {
        return;
    };
    let mut combined = Vec::new();
    if let Ok(sp) = inner.spotify_playlists.lock() {
        combined.extend(sp.iter().cloned());
    }
    if let Ok(ytm) = inner.ytm_playlists.lock() {
        combined.extend(ytm.iter().cloned());
    }
    snapshot.playlists = combined;
    let _ = app.emit(
        "lyssna",
        json!({ "type": "library", "playlists": snapshot.playlists }),
    );
}

fn fetch_ytm_playlists(
    mut fetch: impl FnMut() -> Result<Vec<Playlist>>,
    mut wait: impl FnMut(Duration) -> bool,
) -> Option<Result<Vec<Playlist>>> {
    const DELAYS_MS: [u64; 4] = [0, 350, 1_000, 2_000];
    for (attempt, delay) in DELAYS_MS.into_iter().enumerate() {
        if !wait(Duration::from_millis(delay)) {
            return None;
        }
        let result = fetch();
        if attempt + 1 == DELAYS_MS.len() || result.as_ref().is_ok_and(|lists| !lists.is_empty()) {
            return Some(result);
        }
        // An early response can be empty while the library is still coming online.
    }
    None
}

fn wait_for_ytm_playlist_session(inner: &Inner, generation: u64) -> Result<bool> {
    use crate::providers::{ConnectionState, ProviderId};

    // Startup can also wait for the previous WebView to release its profile.
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        if inner.stopped.load(Ordering::Relaxed) || lock(&inner.snapshot)?.generation != generation
        {
            return Ok(false);
        }
        if inner.ytm_bridge.is_signed_in() {
            return Ok(true);
        }
        let connecting = inner
            .providers
            .snapshot()
            .connected_providers
            .iter()
            .any(|status| {
                status.id == ProviderId::YouTubeMusic && status.state == ConnectionState::Connecting
            });
        ensure!(
            connecting,
            "Connect YouTube Music in Settings to open this playlist"
        );
        ensure!(
            Instant::now() < deadline,
            "YouTube Music is still connecting. Try opening the playlist again."
        );
        thread::sleep(Duration::from_millis(100));
    }
}

fn refresh_ytm_library(inner: Arc<Inner>, app: tauri::AppHandle) {
    if !inner.ytm_bridge.is_signed_in()
        || !inner
            .providers
            .is_connected(crate::providers::ProviderId::YouTubeMusic)
    {
        return;
    }
    let generation = inner.ytm_library_generation.fetch_add(1, Ordering::AcqRel) + 1;
    let ytm_profile = inner
        .providers
        .snapshot()
        .connected_providers
        .into_iter()
        .find(|p| p.id == crate::providers::ProviderId::YouTubeMusic)
        .and_then(|p| p.profile);
    thread::spawn(move || {
        let current = || {
            inner.ytm_library_generation.load(Ordering::Acquire) == generation
                && inner.ytm_bridge.is_signed_in()
                && !inner.stopped.load(Ordering::Relaxed)
        };
        let Some(result) = fetch_ytm_playlists(
            || crate::providers::ytm::innertube::library_playlists(&inner.ytm_bridge),
            |delay| {
                if !delay.is_zero() {
                    thread::sleep(delay);
                }
                current()
            },
        ) else {
            return;
        };
        if !current() {
            return;
        }
        match result {
            Ok(mut lists) => {
                if let Some(profile) = ytm_profile.as_ref() {
                    let me_name = profile.display_name.as_deref().unwrap_or_default().trim();
                    for pl in &mut lists {
                        let owner_label =
                            pl.owner.display_name.as_deref().unwrap_or_default().trim();
                        let looks_owned = owner_label.is_empty()
                            || owner_label.eq_ignore_ascii_case("You")
                            || (!me_name.is_empty() && owner_label.eq_ignore_ascii_case(me_name));
                        if looks_owned {
                            pl.owner.id = profile.id.clone();
                            if pl.owner.display_name.is_none() {
                                pl.owner.display_name = profile.display_name.clone();
                            }
                        }
                    }
                }
                if let Ok(mut slot) = inner.ytm_playlists.lock() {
                    if !current() {
                        return;
                    }
                    *slot = lists;
                }
                publish_unified_library(&inner, &app);
            }
            Err(err) => {
                log::warn!("YouTube Music library playlists fetch failed: {err:#}");
            }
        }
    });
}

/// Search lists the service picked in the header first, so its version of
/// each result leads and the other service's sits in the dropdown.
fn search_preference(inner: &Inner) -> Option<crate::providers::ProviderId> {
    inner
        .snapshot
        .lock()
        .ok()
        .map(|snapshot| selected_browse_provider(&snapshot))
        .or_else(|| inner.providers.effective_preferred())
}

fn apply_merged_search(
    inner: &Inner,
    app: &tauri::AppHandle,
    generation: u64,
    key: &str,
    provider: crate::providers::ProviderId,
    incoming: crate::search::SearchResults,
    message: String,
) {
    let preferred = search_preference(inner);
    let merged = {
        let Ok(mut slot) = inner.search_merge.lock() else {
            return;
        };
        let entry = match slot.as_mut() {
            Some((gen_id, buckets)) if *gen_id == generation => buckets,
            _ => {
                *slot = Some((generation, Vec::new()));
                &mut slot.as_mut().unwrap().1
            }
        };
        entry.retain(|(id, _)| *id != provider);
        entry.push((provider, incoming));
        crate::providers::aggregate::aggregate_search(
            entry.clone(),
            preferred,
            key.strip_prefix("search:").unwrap_or_default(),
        )
    };
    if let Ok(mut snapshot) = inner.snapshot.lock() {
        if snapshot.generation != generation || snapshot.route != key {
            return;
        }
        let account = snapshot
            .profile
            .as_ref()
            .map(|p| p.id.clone())
            .unwrap_or_default();
        snapshot.tracks = merged.tracks.clone();
        snapshot.search_playlists = merged.playlists.clone();
        snapshot.search_artists = merged.artists.clone();
        snapshot.search_albums = merged.albums.clone();
        snapshot.search_top_results = merged.top_results.clone();
        snapshot.search_users = merged.users.clone();
        snapshot.loading = false;
        snapshot.more = false;
        snapshot.search_playlists_loading = false;
        snapshot.search_playlists_error = message.clone();
        let _ = app.emit(
            "lyssna",
            json!({
                "type": "search_results",
                "account": account,
                "key": key,
                "generation": generation,
                "results": merged,
                "message": message,
            }),
        );
    }
}

fn apply_merged_track_list(
    inner: &Inner,
    app: &tauri::AppHandle,
    route_key: &str,
    generation: u64,
    provider: crate::providers::ProviderId,
    incoming: Vec<Track>,
    more: bool,
) {
    let slot_mutex = &inner.recent_merge;
    let preferred = inner.providers.effective_preferred();
    let merged = {
        let Ok(mut slot) = slot_mutex.lock() else {
            return;
        };
        let entry = match slot.as_mut() {
            Some((gen_id, buckets)) if *gen_id == generation => buckets,
            _ => {
                *slot = Some((generation, Vec::new()));
                &mut slot.as_mut().unwrap().1
            }
        };
        entry.retain(|(id, _)| *id != provider);
        entry.push((provider, incoming));
        crate::providers::aggregate::aggregate_tracks(entry.clone(), preferred)
    };
    if let Ok(mut snapshot) = inner.snapshot.lock() {
        if snapshot.generation != generation || snapshot.route != route_key {
            return;
        }
        snapshot.loading = false;
        snapshot.more = more;
        snapshot.tracks = merged.clone();
        let _ = app.emit(
            "lyssna",
            json!({
                "type": "tracks",
                "key": route_key,
                "generation": generation,
                "offset": 0,
                "tracks": merged,
                "more": more,
            }),
        );
    }
}

fn apply_merged_recent(
    inner: &Inner,
    app: &tauri::AppHandle,
    generation: u64,
    provider: crate::providers::ProviderId,
    incoming: Vec<Track>,
    more: bool,
) {
    apply_merged_track_list(inner, app, "recent", generation, provider, incoming, more);
}

fn record_ytm_recent(inner: &Inner, mut track: Track, context: Option<String>) {
    if track.uri.is_empty() || track.name.is_empty() {
        return;
    }
    track.added_at =
        crate::providers::ytm::innertube::format_utc_rfc3339(time::OffsetDateTime::now_utc());
    if track.played_context.is_empty() {
        track.played_context = context.unwrap_or_else(|| track.album.uri.clone());
    }
    if let Ok(mut recent) = inner.ytm_recent.lock() {
        if recent.front().is_some_and(|prev| prev.uri == track.uri) {
            if let Some(front) = recent.front_mut() {
                *front = track;
            }
            return;
        }
        recent.push_front(track);
        while recent.len() > 50 {
            recent.pop_back();
        }
    }
}

fn merge_ytm_recent_with_history(local: Vec<Track>, remote: Vec<Track>) -> Vec<Track> {
    let mut out = Vec::with_capacity(local.len() + remote.len());
    for track in local {
        out.push(track);
    }
    // Skip leading remote entries that duplicate what we already recorded in-session
    // so the user doesn't see back-to-back copies of the same play at the top of Recents.
    let local_uris: std::collections::HashSet<String> = out.iter().map(|t| t.uri.clone()).collect();
    let mut skipping_prefix = true;
    for track in remote {
        if skipping_prefix && local_uris.contains(&track.uri) {
            continue;
        }
        skipping_prefix = false;
        out.push(track);
    }
    out
}

fn sync_mixed_queue_in_snapshot(
    inner: &Inner,
    snapshot: &mut Snapshot,
    app: &tauri::AppHandle,
    extra_tracks: &[Track],
) {
    let upcoming = inner
        .coordinator
        .lock()
        .ok()
        .and_then(|c| c.mixed_queue_upcoming());
    let Some((uris, queued)) = upcoming else {
        return;
    };
    let mut lookup: std::collections::HashMap<String, Track> = std::collections::HashMap::new();
    for track in snapshot
        .details
        .queue
        .iter()
        .chain(snapshot.tracks.iter())
        .chain(extra_tracks.iter())
        .chain(snapshot.playback.item.iter())
    {
        lookup
            .entry(track.uri.clone())
            .or_insert_with(|| track.clone());
    }
    let resolved: Vec<Track> = uris
        .into_iter()
        .map(|uri| {
            lookup.get(&uri).cloned().unwrap_or_else(|| Track {
                id: crate::providers::strip_ytm_track_uri(&uri)
                    .map(crate::providers::ytm_entity_id)
                    .or_else(|| uri.strip_prefix("spotify:track:").map(str::to_owned)),
                uri,
                ..Default::default()
            })
        })
        .collect();
    snapshot.details.removable = resolved.len();
    snapshot.details.queue = resolved;
    snapshot.details.queued = queued;
    if let Some(uri) = snapshot.playback.item.as_ref().map(|t| t.uri.clone()) {
        let _ = app.emit(
            "lyssna",
            json!({
                "type": "playing_details",
                "uri": uri,
                "details": snapshot.details,
            }),
        );
    }
}

fn sync_mixed_queue_details(inner: &Inner, app: &tauri::AppHandle, extra_tracks: &[Track]) {
    if let Ok(mut snapshot) = inner.snapshot.lock() {
        sync_mixed_queue_in_snapshot(inner, &mut snapshot, app, extra_tracks);
    }
}

fn pause_spotify_for_handoff(inner: &Inner) {
    let _ = inner.controls.send(PlayerAction::Pause);
    if let Ok(link) = inner.soloist_link.lock()
        && let Some(link) = link.as_ref()
    {
        let _ = link.send(&PlayerAction::Pause);
    }
}

fn execute_ytm_plan_commands(
    inner: &Inner,
    commands: &[crate::playback_coordinator::ProviderCommand],
) -> Result<()> {
    use crate::playback_coordinator::{ProviderCommand, execute_ytm_command};
    for cmd in commands {
        match cmd {
            ProviderCommand::PauseProvider(crate::providers::ProviderId::Spotify) => {
                pause_spotify_for_handoff(inner);
            }
            ProviderCommand::PauseProvider(crate::providers::ProviderId::YouTubeMusic) => {
                let _ = execute_ytm_command(
                    &inner.ytm_bridge,
                    &crate::playback_coordinator::YtmCommand::Pause,
                );
            }
            ProviderCommand::Ytm(ytm_cmd) => {
                execute_ytm_command(&inner.ytm_bridge, ytm_cmd)?;
            }
            ProviderCommand::Spotify(sp_action) => {
                if inner.controls.send(sp_action.clone()).is_err() {
                    let _ = inner.commands.send(Command::Player {
                        action: sp_action.clone(),
                        device: None,
                    });
                }
            }
        }
    }
    Ok(())
}

fn spawn_ytm_artist_about(
    inner: Arc<Inner>,
    app: tauri::AppHandle,
    track_uri: String,
    artist: crate::model::Artist,
) {
    let artist_id = artist.id.clone().unwrap_or_default();
    let artist_name = crate::local_isrc::clean_ytm_artist(&artist.name);
    if artist_id.is_empty() && artist_name.is_empty() {
        return;
    }
    thread::spawn(move || {
        let mut raw_channel = artist
            .id
            .as_deref()
            .and_then(crate::providers::strip_ytm_id)
            .map(str::to_owned);
        let mut loaded = raw_channel.as_deref().and_then(|cid| {
            crate::providers::ytm::innertube::artist_page(&inner.ytm_bridge, cid).ok()
        });

        // If the video's uploader channel wasn't a canonical YTM artist page (e.g. a Topic
        // or UGC channel with no bio/listeners/banner), resolve the canonical artist via search.
        let needs_fallback = loaded.as_ref().is_none_or(|(info, _)| {
            let ov = info.overview.as_ref();
            ov.is_none_or(|o| {
                o.biography.is_empty() && o.monthly_listeners.is_none() && o.header_image.is_none()
            })
        });
        if needs_fallback
            && !artist_name.is_empty()
            && let Ok(search) =
                crate::providers::ytm::innertube::search_catalogue(&inner.ytm_bridge, &artist_name)
            && let Some(found) = search.artists.into_iter().next()
            && let Some(cid) = found.id.as_deref().and_then(crate::providers::strip_ytm_id)
            && let Ok(page) = crate::providers::ytm::innertube::artist_page(&inner.ytm_bridge, cid)
        {
            raw_channel = Some(cid.to_owned());
            loaded = Some(page);
        }

        let Some((info, _)) = loaded else {
            return;
        };
        let Some(overview) = info.overview else {
            return;
        };
        let resolved_id = if !artist_id.is_empty() {
            artist_id
        } else if let Some(cid) = raw_channel.as_deref() {
            crate::providers::ytm_entity_id(cid)
        } else {
            return;
        };
        let image = overview
            .header_image
            .clone()
            .or_else(|| overview.avatar_image.clone())
            .or_else(|| info.images.last().map(|img| img.url.clone()));
        let header = overview.header_image.clone().or_else(|| image.clone());
        let gallery = header.clone();
        let listeners = overview.monthly_listeners;
        let followers = overview.followers;
        let biography = overview.biography;

        let _ = app.emit(
            "lyssna",
            json!({
                "type": "artist_about",
                "id": resolved_id,
                "about": {
                    "about_loaded": true,
                    "gallery_image": gallery,
                    "header_image": header,
                    "monthly_listeners": listeners,
                    "verified": overview.verified,
                    "biography": biography,
                    "image": image,
                },
            }),
        );
        if let Ok(mut snapshot) = inner.snapshot.lock()
            && snapshot
                .playback
                .item
                .as_ref()
                .is_some_and(|t| t.uri == track_uri)
        {
            for item in &mut snapshot.details.artists {
                if item.id.as_deref() == Some(resolved_id.as_str())
                    || (item.id.is_none() && item.name == artist.name)
                {
                    if item.id.is_none() {
                        item.id = Some(resolved_id.clone());
                    }
                    if let Some(cid) = raw_channel.as_deref()
                        && item.uri.is_empty()
                    {
                        item.uri = format!("ytm:artist:{cid}");
                    }
                    if listeners.is_some() {
                        item.monthly_listeners = listeners;
                    }
                    if let Some(total) = followers {
                        item.followers = Some(crate::model::Followers { total });
                    }
                    if !biography.is_empty() {
                        item.biography = biography.clone();
                    }
                    if let Some(url) = &header {
                        item.header_image = url.clone();
                    }
                    if let Some(url) = &gallery {
                        item.gallery_image = url.clone();
                    }
                    if item.images.is_empty()
                        && let Some(url) = &image
                    {
                        item.images = vec![crate::model::Artwork {
                            url: url.clone(),
                            width: None,
                        }];
                    }
                    item.about_loaded = true;
                }
            }
            let _ = app.emit(
                "lyssna",
                json!({
                    "type": "playing_details",
                    "uri": track_uri,
                    "details": snapshot.details,
                }),
            );
        }
    });
}

fn emit_ytm_play_facts(app: &tauri::AppHandle, plays: &std::collections::HashMap<String, u64>) {
    if plays.is_empty() {
        return;
    }
    let facts: std::collections::HashMap<String, crate::track_facts::Facts> = plays
        .iter()
        .map(|(uri, &count)| {
            (
                uri.clone(),
                crate::track_facts::Facts {
                    plays: Some(count),
                    likes: None,
                    genres: Vec::new(),
                    release_date: String::new(),
                },
            )
        })
        .collect();
    let _ = app.emit("lyssna", json!({ "type": "track_facts", "facts": facts }));
}

fn emit_ytm_single_fact(app: &tauri::AppHandle, uri: &str, plays: Option<u64>, likes: Option<u64>) {
    if plays.is_none() && likes.is_none() {
        return;
    }
    let mut facts = std::collections::HashMap::with_capacity(1);
    facts.insert(
        uri.to_owned(),
        crate::track_facts::Facts {
            plays,
            likes,
            genres: Vec::new(),
            release_date: String::new(),
        },
    );
    let _ = app.emit("lyssna", json!({ "type": "track_facts", "facts": facts }));
}

fn watch_ytm(inner: Arc<Inner>, app: tauri::AppHandle) {
    let rx = inner.ytm_bridge.subscribe();
    thread::spawn(move || {
        while !inner.stopped.load(Ordering::Relaxed) {
            let Ok(event) = rx.recv_timeout(Duration::from_millis(250)) else {
                continue;
            };
            match event {
                crate::providers::ytm::YtmBridgeEvent::Ready { signed_in }
                | crate::providers::ytm::YtmBridgeEvent::AuthChanged { signed_in } => {
                    // A freshly loaded page starts with its meters off.
                    YTM_METERS_ON.store(false, Ordering::Release);
                    let restoring = inner.restoring_ytm.swap(false, Ordering::AcqRel);
                    if !signed_in {
                        let was_connected = inner
                            .providers
                            .is_connected(crate::providers::ProviderId::YouTubeMusic);
                        if restoring || was_connected {
                            inner.ytm_library_generation.fetch_add(1, Ordering::AcqRel);
                            if let Ok(mut ytm) = inner.ytm_playlists.lock() {
                                ytm.clear();
                            }
                            let ps = inner.providers.set_error(
                                crate::providers::ProviderId::YouTubeMusic,
                                "YouTube Music session expired. Reconnect in Settings.".into(),
                            );
                            if let Ok(mut snapshot) = inner.snapshot.lock() {
                                apply_providers_snapshot(&mut snapshot, ps, &app);
                            }
                            if was_connected {
                                publish_unified_library(&inner, &app);
                            }
                        }
                        continue;
                    }
                    let profile = inner
                        .ytm_bridge
                        .rpc(
                            "getAccountProfile",
                            json!({}),
                            crate::providers::ytm::bridge::DEFAULT_RPC_TIMEOUT,
                        )
                        .ok()
                        .and_then(|val| {
                            crate::providers::ytm::innertube::parse_account_profile(&val)
                        })
                        .unwrap_or_else(|| Profile {
                            id: "ytm:account".into(),
                            display_name: Some("YouTube Music".into()),
                            images: Vec::new(),
                            provider: Some(crate::providers::ProviderId::YouTubeMusic),
                        });
                    if !inner.ytm_bridge.is_signed_in() {
                        continue;
                    }
                    inner.ytm_webview.hide();
                    let ps = inner.providers.set_connected(
                        crate::providers::ProviderId::YouTubeMusic,
                        profile.clone(),
                        restoring,
                    );
                    if let Ok(mut snapshot) = inner.snapshot.lock() {
                        if !snapshot.settings.ytm_connected {
                            snapshot.settings.ytm_connected = true;
                            let _ = snapshot.settings.save();
                        }
                        let saved_vol = snapshot.settings.volume_percent.min(100);
                        let _ = inner
                            .ytm_bridge
                            .send_command("setVolume", vec![json!(saved_vol)]);
                        // With Spotify the default and still signing back in, a faster
                        // YouTube Music restore would otherwise show its account and
                        // device until Spotify's replaces them.
                        let waits_for_spotify = inner.restoring_spotify.load(Ordering::Acquire)
                            && snapshot.settings.preferred_provider
                                != Some(crate::providers::ProviderId::YouTubeMusic);
                        let unlocking = snapshot.profile.is_none() && !waits_for_spotify;
                        if unlocking {
                            snapshot.profile = Some(profile.clone());
                            snapshot.login_pending = false;
                            snapshot.login_issue = None;
                            snapshot.native_status = "YouTube Music connected".into();
                            let _ = app.emit(
                                "lyssna",
                                json!({
                                    "type": "session",
                                    "profile": profile,
                                    "can_follow": snapshot.can_follow,
                                }),
                            );
                            let _ = app.emit(
                                "lyssna",
                                json!({
                                    "type": "native",
                                    "ready": snapshot.native_ready,
                                    "status": snapshot.native_status,
                                }),
                            );
                            let shown = selected_browse_provider(&snapshot);
                            if snapshot.home.is_none()
                                && let Some(page) = crate::library_cache::home(&profile.id)
                                && home_matches_provider(&page, shown)
                            {
                                snapshot.home = Some(page.clone());
                                let _ = app.emit(
                                    "lyssna",
                                    json!({ "type": "home", "page": page, "provider": shown }),
                                );
                            }
                            if let Some(value) = crate::resume::load(&profile.id) {
                                restore_playback(&mut snapshot, value);
                                if !inner
                                    .providers
                                    .is_connected(crate::providers::ProviderId::Spotify)
                                    || snapshot
                                        .playback
                                        .item
                                        .as_ref()
                                        .is_some_and(|t| t.uri.starts_with("ytm:"))
                                {
                                    snapshot.playback.device = Device {
                                        id: Some("ytm".into()),
                                        name: "YouTube Music".into(),
                                        is_active: true,
                                        volume_percent: Some(saved_vol),
                                        kind: "Computer".into(),
                                        platform: "YouTube Music".into(),
                                        ..Device::default()
                                    };
                                }
                                let _ = app.emit(
                                    "lyssna",
                                    json!({
                                        "type": "playback",
                                        "playback": snapshot.playback,
                                        "observed_at": snapshot.observed_at,
                                        "changed": true,
                                    }),
                                );
                                if let Some(track) = snapshot.playback.item.clone() {
                                    snapshot.details.artists = track.artists.clone();
                                    let _ = app.emit(
                                        "lyssna",
                                        json!({
                                            "type": "playing_details",
                                            "uri": track.uri,
                                            "details": snapshot.details,
                                        }),
                                    );
                                    if let Some(primary_artist) = track.artists.first().cloned()
                                        && track.uri.starts_with("ytm:")
                                    {
                                        spawn_ytm_artist_about(
                                            inner.clone(),
                                            app.clone(),
                                            track.uri.clone(),
                                            primary_artist,
                                        );
                                    }
                                    let _ = inner.commands.send(Command::FetchLyrics(track));
                                }
                            }
                        }
                        if !waits_for_spotify
                            && !inner
                                .providers
                                .is_connected(crate::providers::ProviderId::Spotify)
                        {
                            let ytm_device = Device {
                                id: Some("ytm".into()),
                                name: "YouTube Music".into(),
                                is_active: true,
                                volume_percent: Some(saved_vol),
                                kind: "Computer".into(),
                                platform: "YouTube Music".into(),
                                ..Device::default()
                            };
                            let _ = app.emit(
                                "lyssna",
                                json!({ "type": "devices", "devices": [ytm_device] }),
                            );
                        }
                        apply_providers_snapshot(&mut snapshot, ps, &app);
                    }
                    refresh_ytm_library(inner.clone(), app.clone());
                }
                crate::providers::ytm::YtmBridgeEvent::VideoChanged(details) => {
                    let ytm_playing = inner.ytm_bridge.snapshot().state.is_playing();
                    let spotify_connected = inner
                        .providers
                        .is_connected(crate::providers::ProviderId::Spotify);
                    let accepts = inner
                        .coordinator
                        .lock()
                        .map(|mut c| {
                            if c.active_provider().is_none() && (ytm_playing || !spotify_connected)
                            {
                                c.set_active_provider(Some(
                                    crate::providers::ProviderId::YouTubeMusic,
                                ));
                            }
                            c.accepts_event(crate::providers::ProviderId::YouTubeMusic)
                        })
                        .unwrap_or(false);
                    if !accepts
                        || details.video_id.is_empty()
                        || inner.ytm_bridge.snapshot().ad_playing
                    {
                        continue;
                    }
                    let mut track =
                        crate::providers::ytm::innertube::video_details_to_track(&details);
                    let mut recent_record: Option<(Track, Option<String>)> = None;
                    if let Ok(mut snapshot) = inner.snapshot.lock() {
                        let changed = snapshot
                            .playback
                            .item
                            .as_ref()
                            .is_none_or(|prev| prev.uri != track.uri);
                        // The date is looked up once a song starts, and later reports
                        // of the same song still lack it.
                        if !changed
                            && track.album.release_date.is_empty()
                            && let Some(prev) = snapshot.playback.item.as_ref()
                        {
                            track.album.release_date = prev.album.release_date.clone();
                        }
                        snapshot.playback.item = Some(track.clone());
                        snapshot.playback.device = Device {
                            id: Some("ytm".into()),
                            name: "YouTube Music".into(),
                            is_active: true,
                            volume_percent: Some(snapshot.settings.volume_percent.min(100)),
                            kind: "Computer".into(),
                            platform: "YouTube Music".into(),
                            ..Device::default()
                        };
                        snapshot.playback.context = details
                            .playlist_id
                            .as_ref()
                            .map(|id| format!("ytm:playlist:{id}"));
                        snapshot.observed_at = now_ms();
                        sync_ytm_discord_presence(&snapshot, &inner.ytm_bridge);
                        if changed {
                            recent_record =
                                Some((track.clone(), snapshot.playback.context.clone()));
                            snapshot.canvas_url = None;
                            snapshot.lyrics = None;
                            snapshot.lyric_error.clear();
                            snapshot.details.artists = track.artists.clone();
                            sync_mixed_queue_in_snapshot(&inner, &mut snapshot, &app, &[]);
                            if let Some(profile) = snapshot.profile.as_ref() {
                                let _ = crate::resume::save(
                                    &profile.id,
                                    &snapshot.playback,
                                    snapshot.observed_at,
                                    true,
                                );
                            }
                        } else if snapshot.details.artists.len() < track.artists.len() {
                            // A new song can be reported with its artists still joined
                            // into one name.
                            snapshot.details.artists = track.artists.clone();
                            let _ = app.emit(
                                "lyssna",
                                json!({
                                    "type": "playing_details",
                                    "uri": track.uri,
                                    "details": snapshot.details,
                                }),
                            );
                            if snapshot.lyrics.is_none() {
                                let _ = inner.commands.send(Command::FetchLyrics(track.clone()));
                            }
                        }
                        let _ = app.emit(
                            "lyssna",
                            json!({
                                "type": "playback",
                                "playback": snapshot.playback,
                                "observed_at": snapshot.observed_at,
                                "changed": changed,
                            }),
                        );
                        if changed {
                            let _ = app.emit(
                                "lyssna",
                                json!({
                                    "type": "playing_details",
                                    "uri": track.uri,
                                    "details": snapshot.details,
                                }),
                            );
                            if let Some(primary_artist) = track.artists.first().cloned() {
                                spawn_ytm_artist_about(
                                    inner.clone(),
                                    app.clone(),
                                    track.uri.clone(),
                                    primary_artist,
                                );
                            }
                            if track.album.release_date.is_empty() {
                                let meta_inner = inner.clone();
                                let meta_app = app.clone();
                                let meta_uri = track.uri.clone();
                                let meta_vid = details.video_id.clone();
                                thread::spawn(move || {
                                    if let Ok(Some(release_date)) =
                                        crate::providers::ytm::innertube::track_release_date(
                                            &meta_inner.ytm_bridge,
                                            &meta_vid,
                                        )
                                        && let Ok(mut snap) = meta_inner.snapshot.lock()
                                        && let Some(item) = snap.playback.item.as_mut()
                                        && item.uri == meta_uri
                                        && item.album.release_date.is_empty()
                                    {
                                        item.album.release_date = release_date.clone();
                                        let _ = meta_app.emit(
                                            "lyssna",
                                            json!({
                                                "type": "playback",
                                                "playback": snap.playback,
                                                "observed_at": snap.observed_at,
                                                "changed": false,
                                            }),
                                        );
                                        let mut facts = std::collections::HashMap::with_capacity(1);
                                        facts.insert(
                                            meta_uri,
                                            crate::track_facts::Facts {
                                                plays: None,
                                                likes: None,
                                                genres: Vec::new(),
                                                release_date,
                                            },
                                        );
                                        let _ = meta_app.emit(
                                            "lyssna",
                                            json!({ "type": "track_facts", "facts": facts }),
                                        );
                                    }
                                });
                            }
                            let _ = inner.commands.send(Command::FetchLyrics(track.clone()));
                        }
                        if changed || snapshot.canvas_url.is_none() {
                            let mv_inner = inner.clone();
                            let mv_app = app.clone();
                            let mv_uri = track.uri.clone();
                            let mv_vid = details.video_id.clone();
                            let is_video_native = details.video_type
                                != crate::providers::ytm::protocol::YtmVideoType::MusicAudio;
                            // An official video is already the music video, so
                            // it shows at once instead of after the lookup.
                            let is_official = details.video_type
                                == crate::providers::ytm::protocol::YtmVideoType::MusicVideo;
                            thread::spawn(move || {
                                let counterpart = if is_official {
                                    None
                                } else {
                                    ytm_counterpart(&mv_inner.ytm_bridge, &mv_vid, !is_video_native)
                                };
                                let target_vid =
                                    counterpart.or(is_video_native.then(|| mv_vid.clone()));
                                // The hidden player plays this very video, so the
                                // window shows its picture live instead of an embed.
                                let live =
                                    is_video_native && target_vid.as_deref() == Some(&mv_vid);
                                if let Some(vid) = target_vid
                                    && let Some(proxy_url) =
                                        crate::providers::ytm::innertube::ytm_embed_url(&vid).map(
                                            |url| if live { format!("{url}#live") } else { url },
                                        )
                                    && let Ok(mut snap) = mv_inner.snapshot.lock()
                                    && snap
                                        .playback
                                        .item
                                        .as_ref()
                                        .is_some_and(|item| item.uri == mv_uri)
                                {
                                    crate::native::diagnostic(&format!(
                                        "ytm music video ready: {vid}"
                                    ));
                                    snap.canvas_url = Some(proxy_url.clone());
                                    let _ = mv_app.emit(
                                        "lyssna",
                                        json!({
                                            "type": "canvas",
                                            "uri": mv_uri,
                                            "url": proxy_url,
                                        }),
                                    );
                                }
                            });
                        }
                        emit_ytm_single_fact(
                            &app,
                            &track.uri,
                            details.view_count.filter(|&v| v > 0),
                            details.like_count.filter(|&v| v > 0),
                        );
                    }
                    if let Some((recent_track, recent_ctx)) = recent_record {
                        record_ytm_recent(&inner, recent_track, recent_ctx);
                    }
                }
                crate::providers::ytm::YtmBridgeEvent::PlaybackChanged { state, progress_ms } => {
                    if let Ok(live) = inner.live_video_id.lock()
                        && let Some(ref vid) = *live
                    {
                        // Buffering during a seek should not pause the lyrics clock.
                        if state == crate::providers::ytm::protocol::YtmVideoState::Buffering {
                            continue;
                        }
                        let dur_ms = inner
                            .ytm_bridge
                            .snapshot()
                            .video
                            .as_ref()
                            .map(|v| (v.length_seconds.max(0.0) * 1000.0).round() as u64)
                            .unwrap_or(0);
                        let _ = app.emit(
                            "lyssna",
                            json!({
                                "type": "video_audio",
                                "video_id": vid,
                                "playing": state.is_playing(),
                                "position_ms": progress_ms,
                                "duration_ms": dur_ms,
                                "observed_at": now_ms(),
                            }),
                        );
                        continue;
                    }
                    let accepts = inner
                        .coordinator
                        .lock()
                        .map(|mut c| {
                            // Never let an idle/paused YTM player on boot hijack active_provider.
                            if c.active_provider().is_none() && state.is_playing() {
                                c.set_active_provider(Some(
                                    crate::providers::ProviderId::YouTubeMusic,
                                ));
                            }
                            c.accepts_event(crate::providers::ProviderId::YouTubeMusic)
                        })
                        .unwrap_or(false);
                    if !accepts {
                        continue;
                    }
                    if !state.is_playing() {
                        crate::audio::clear_external_meters();
                    }
                    if let Ok(mut snapshot) = inner.snapshot.lock() {
                        snapshot.playback.is_playing = state.is_playing();
                        snapshot.playback.progress_ms = Some(progress_ms);
                        snapshot.observed_at = now_ms();
                        sync_ytm_discord_presence(&snapshot, &inner.ytm_bridge);
                        let uri = snapshot
                            .playback
                            .item
                            .as_ref()
                            .map(|t| t.uri.clone())
                            .unwrap_or_default();
                        let _ = app.emit(
                            "lyssna",
                            json!({
                                "type": "playback",
                                "playback": snapshot.playback,
                                "observed_at": snapshot.observed_at,
                                "changed": false,
                            }),
                        );
                        if !uri.is_empty() {
                            let _ = app.emit(
                                "lyssna",
                                json!({
                                    "type": "native_position",
                                    "uri": uri,
                                    "position_ms": progress_ms,
                                    "observed_at": snapshot.observed_at,
                                    "playing": state.is_playing(),
                                }),
                            );
                        }
                    }
                }
                crate::providers::ytm::YtmBridgeEvent::Progress { progress_ms } => {
                    if let Ok(live) = inner.live_video_id.lock()
                        && let Some(ref vid) = *live
                    {
                        let snap = inner.ytm_bridge.snapshot();
                        let dur_ms = snap
                            .video
                            .as_ref()
                            .map(|v| (v.length_seconds.max(0.0) * 1000.0).round() as u64)
                            .unwrap_or(0);
                        let playing = snap.state.is_playing();
                        let _ = app.emit(
                            "lyssna",
                            json!({
                                "type": "video_audio",
                                "video_id": vid,
                                "playing": playing,
                                "position_ms": progress_ms,
                                "duration_ms": dur_ms,
                                "observed_at": now_ms(),
                            }),
                        );
                        continue;
                    }
                    let accepts = inner
                        .coordinator
                        .lock()
                        .is_ok_and(|c| c.accepts_event(crate::providers::ProviderId::YouTubeMusic));
                    if !accepts {
                        continue;
                    }
                    if let Ok(mut snapshot) = inner.snapshot.lock() {
                        snapshot.playback.progress_ms = Some(progress_ms);
                        snapshot.observed_at = now_ms();
                        if let Some(track) = snapshot.playback.item.as_ref() {
                            let _ = app.emit(
                                "lyssna",
                                json!({
                                    "type": "native_position",
                                    "uri": track.uri,
                                    "position_ms": progress_ms,
                                    "observed_at": snapshot.observed_at,
                                    "playing": snapshot.playback.is_playing,
                                }),
                            );
                        }
                    }
                }
                crate::providers::ytm::YtmBridgeEvent::StoreChanged {
                    queue,
                    video_id,
                    like_status,
                    like_count,
                    volume,
                    muted,
                    ad_playing,
                } => {
                    let (accepts, mixed) = inner
                        .coordinator
                        .lock()
                        .map(|c| {
                            (
                                c.accepts_event(crate::providers::ProviderId::YouTubeMusic),
                                c.is_mixed_queue_active(),
                            )
                        })
                        .unwrap_or((false, false));
                    if !accepts {
                        continue;
                    }
                    if let Ok(mut snapshot) = inner.snapshot.lock() {
                        if !ad_playing && snapshot.playback.ad.is_some() {
                            snapshot.playback.ad = None;
                        }
                        snapshot.playback.repeat_state = queue.repeat_mode.to_lyssna_str().into();
                        snapshot.playback.shuffle_state = queue.shuffle_enabled;
                        let saved_vol = snapshot.settings.volume_percent.min(100);
                        // Keep Lyssna's saved volume authoritative so a fresh hidden YTM WebView
                        // starting at 100% never clobbers the user's persisted volume level.
                        snapshot.playback.device.volume_percent =
                            Some(if muted { 0 } else { saved_vol });
                        if !muted && volume != saved_vol {
                            let _ = inner
                                .ytm_bridge
                                .send_command("setVolume", vec![json!(saved_vol)]);
                        }
                        if !mixed {
                            let start = queue.selected_index.map(|i| i + 1).unwrap_or(0);
                            let upcoming: Vec<Track> = queue
                                .items
                                .iter()
                                .skip(start)
                                .chain(queue.automix_items.iter())
                                .map(crate::providers::ytm::innertube::queue_item_to_track)
                                .collect();
                            snapshot.details.queue = upcoming;
                            snapshot.details.queued = queue.queued;
                            snapshot.details.removable = queue.items.len().saturating_sub(start);
                            if let Some(uri) =
                                snapshot.playback.item.as_ref().map(|t| t.uri.clone())
                            {
                                let _ = app.emit(
                                    "lyssna",
                                    json!({
                                        "type": "playing_details",
                                        "uri": uri,
                                        "details": snapshot.details,
                                    }),
                                );
                            }
                        }
                        // The rating can arrive before the song it is about becomes
                        // the playing one, or while a Spotify song plays.
                        let rated = snapshot.playback.item.as_ref().filter(|track| {
                            crate::providers::strip_ytm_track_uri(&track.uri)
                                == Some(video_id.as_str())
                        });
                        // Only hydrate positive Like state passively; never emit `saved: false`
                        // from an unhydrated overlay default (which would remove tracks from an
                        // open Liked Songs list when played).
                        if like_status == crate::providers::ytm::YtmLikeStatus::Like
                            && let Some(track) = rated
                        {
                            let _ = app.emit(
                                "lyssna",
                                json!({ "type": "saved", "uri": track.uri, "saved": true }),
                            );
                        }
                        if like_status == crate::providers::ytm::YtmLikeStatus::Dislike
                            && let Some(track) = rated
                        {
                            let _ = app.emit(
                                "lyssna",
                                json!({ "type": "disliked", "uri": track.uri, "disliked": true }),
                            );
                        }
                        if let Some(likes) = like_count.filter(|&v| v > 0)
                            && let Some(track) = rated
                        {
                            emit_ytm_single_fact(&app, &track.uri, None, Some(likes));
                        }
                    }
                }
                crate::providers::ytm::YtmBridgeEvent::Signal {
                    signal: crate::providers::ytm::YtmSignal::Ended,
                    ..
                } => {
                    if let Ok(mut live) = inner.live_video_id.lock()
                        && let Some(vid) = live.take()
                    {
                        let _ = inner.ytm_bridge.send_command("pause", vec![]);
                        if let Ok(output) = inner.controls.audio_buffer() {
                            output.set_temporary_volume(None);
                        }
                        let _ = app.emit(
                            "lyssna",
                            json!({ "type": "video_audio_ended", "video_id": vid }),
                        );
                        continue;
                    }
                    let planned = inner
                        .coordinator
                        .lock()
                        .map(|mut c| {
                            c.on_provider_ended(crate::providers::ProviderId::YouTubeMusic)
                        })
                        .unwrap_or_default();
                    if !planned.is_empty() {
                        let _ = execute_ytm_plan_commands(&inner, &planned);
                        sync_mixed_queue_details(&inner, &app, &[]);
                    }
                }
                crate::providers::ytm::YtmBridgeEvent::Signal {
                    signal: crate::providers::ytm::YtmSignal::HookError,
                    message: detail,
                } => {
                    log::warn!("YouTube Music playback hook error: {:?}", detail);
                    let message =
                        "YouTube Music engine could not attach. Try reconnecting in Settings.";
                    let ps = inner
                        .providers
                        .set_error(crate::providers::ProviderId::YouTubeMusic, message.into());
                    if let Ok(mut snapshot) = inner.snapshot.lock() {
                        apply_providers_snapshot(&mut snapshot, ps, &app);
                    }
                    let _ = app.emit("lyssna", json!({ "type": "notice", "message": message }));
                }
                crate::providers::ytm::YtmBridgeEvent::AdChanged(ad) => {
                    let accepts = inner
                        .coordinator
                        .lock()
                        .map(|mut c| {
                            if c.active_provider().is_none() && ad.is_some() {
                                c.set_active_provider(Some(
                                    crate::providers::ProviderId::YouTubeMusic,
                                ));
                            }
                            c.accepts_event(crate::providers::ProviderId::YouTubeMusic)
                        })
                        .unwrap_or(false);
                    if !accepts {
                        continue;
                    }
                    if let Ok(mut snapshot) = inner.snapshot.lock()
                        && snapshot.playback.ad != ad
                    {
                        snapshot.playback.ad = ad;
                        snapshot.observed_at = now_ms();
                        sync_ytm_discord_presence(&snapshot, &inner.ytm_bridge);
                        let _ = app.emit(
                            "lyssna",
                            json!({
                                "type": "playback",
                                "playback": snapshot.playback,
                                "observed_at": snapshot.observed_at,
                                "changed": false,
                            }),
                        );
                    }
                }
                // Frames skip the snapshot so a moving ad doesn't re-render the app.
                crate::providers::ytm::YtmBridgeEvent::AdFrame(frame) => {
                    let _ = app.emit("ytm-ad-frame", frame);
                }
                crate::providers::ytm::YtmBridgeEvent::AudioMeters { levels, spectrum } => {
                    if !crate::audio::meters_wanted() {
                        if YTM_METERS_ON.swap(false, Ordering::AcqRel) {
                            let _ = inner
                                .ytm_bridge
                                .send_command("setMetersEnabled", vec![json!(false)]);
                        }
                    } else {
                        let accepts = inner.coordinator.lock().is_ok_and(|c| {
                            c.accepts_event(crate::providers::ProviderId::YouTubeMusic)
                        });
                        if accepts {
                            crate::audio::set_external_meters(levels, spectrum);
                        }
                    }
                }
                crate::providers::ytm::YtmBridgeEvent::Disconnected => {
                    YTM_METERS_ON.store(false, Ordering::Release);
                    crate::audio::clear_external_meters();
                    inner.ytm_library_generation.fetch_add(1, Ordering::AcqRel);
                    if let Ok(mut ytm) = inner.ytm_playlists.lock() {
                        ytm.clear();
                    }
                    let ps = inner
                        .providers
                        .set_disconnected(crate::providers::ProviderId::YouTubeMusic);
                    if let Ok(mut snapshot) = inner.snapshot.lock() {
                        apply_providers_snapshot(&mut snapshot, ps, &app);
                    }
                    publish_unified_library(&inner, &app);
                }
                _ => {}
            }
        }
    });
}

/// Reports Soloist's state, learns its device ID and moves playback to it
/// when Spotify refused this account's keys.
fn watch_soloist(inner: Arc<Inner>, app: tauri::AppHandle) {
    thread::spawn(move || {
        let mut looked_up: Option<Instant> = None;
        let mut saved = Instant::now();
        while !inner.stopped.load(Ordering::Relaxed) {
            // Soloist reports only when the song or play state changes, and
            // a closed or killed Lyssna may skip its exit save, so keep the
            // listening position fresh as Lyssna's own player does.
            if saved.elapsed() >= Duration::from_secs(5) {
                saved = Instant::now();
                if let Ok(snapshot) = inner.snapshot.lock()
                    && snapshot.playback.is_playing
                    && snapshot.playback.device.name == crate::soloist::DEVICE_NAME
                    && let Some(profile) = &snapshot.profile
                {
                    let _ = crate::resume::save(
                        &profile.id,
                        &snapshot.playback,
                        snapshot.observed_at,
                        true,
                    );
                }
            }
            let status = inner
                .soloist
                .lock()
                .ok()
                .and_then(|slot| slot.as_ref().map(|supervisor| supervisor.status()));
            let ready = status == Some(crate::soloist::Status::Ready);
            if let Ok(mut snapshot) = inner.snapshot.lock()
                && snapshot.soloist != status
            {
                snapshot.soloist = status.clone();
                let _ = app.emit(
                    "lyssna",
                    json!({"type":"soloist","status":status,"keys_refused":snapshot.keys_refused}),
                );
            }
            let known = inner.soloist_device.lock().is_ok_and(|id| id.is_some());
            if ready
                && (!known || looked_up.is_none_or(|at| at.elapsed() > Duration::from_secs(60)))
            {
                let first = looked_up.is_none();
                looked_up = Some(Instant::now());
                let lookup = match inner.controls.devices() {
                    Ok(devices) => {
                        let id = devices
                            .iter()
                            .filter(|device| device.name == crate::soloist::DEVICE_NAME)
                            .max_by_key(|device| device.is_active)
                            .and_then(|device| device.id.clone());
                        if id.is_none() && first {
                            native::diagnostic(&format!(
                                "soloist signed in but not among {} Connect devices",
                                devices.len()
                            ));
                        }
                        Some(id)
                    }
                    Err(error) => {
                        if first {
                            native::diagnostic(&format!("soloist device lookup failed: {error}"));
                        }
                        None
                    }
                };
                if let Some(id) = lookup
                    && let Ok(mut device) = inner.soloist_device.lock()
                {
                    *device = id;
                }
            }
            if !ready {
                looked_up = None;
            }
            let device = inner.soloist_device.lock().ok().and_then(|id| id.clone());
            if let Some(id) = device.filter(|_| ready)
                && inner.soloist_takeover.swap(false, Ordering::AcqRel)
            {
                take_over(&inner, &app, &id);
            }
            if status.is_none() && !inner.soloist_takeover.load(Ordering::Relaxed) {
                thread::sleep(Duration::from_secs(4));
            } else {
                thread::sleep(Duration::from_secs(1));
            }
        }
    });
}

/// Moves what was playing to Soloist and plays it there.
fn take_over(inner: &Inner, app: &tauri::AppHandle, id: &str) {
    let resume = inner.snapshot.lock().ok().and_then(|snapshot| {
        snapshot.playback.item.as_ref().map(|track| {
            (
                track.uri.clone(),
                snapshot.playback.progress_ms.unwrap_or(0),
            )
        })
    });
    let carry = inner.soloist_carry.swap(false, Ordering::AcqRel);
    let moved = inner
        .controls
        .remote_action(PlayerAction::Transfer(id.to_owned()), None)
        .and_then(|()| match resume {
            Some((uri, _)) if !carry => inner
                .controls
                .remote_action(PlayerAction::Play(Some(uri)), Some(id)),
            _ => Ok(()),
        });
    let message = match moved {
        Ok(()) => "Playing through Spotify Soloist.".to_owned(),
        Err(error) => format!("Couldn't move playback to Spotify Soloist: {error:#}"),
    };
    let _ = app.emit("lyssna", json!({"type":"notice","message":message}));
}

/// DJ narration exists only in this computer's player; every other command,
/// including playing an album or playlist page, follows the chosen device.
/// Spotify keeps listing this computer's earlier Lyssna session for a while
/// after a restart, under the same name and its old ID. A command sent there
/// reaches no one, and Spotify refuses it as "Permission denied"; it is meant
/// for this computer.
fn earlier_session_of_this_computer(target: Option<&str>, devices: &[Device], name: &str) -> bool {
    target.is_some_and(|target| {
        devices
            .iter()
            .any(|device| device.id.as_deref() == Some(target) && device.name == name)
    })
}

const YTM_DEVICE: &str = "ytm";

fn plays_locally(
    command: &str,
    target: Option<&str>,
    native_id: Option<&str>,
    device: &Device,
) -> bool {
    command == "dj" || targets_local_device(target, native_id, device)
}

/// Whether a command is meant for Soloist: sent to it, or, while it plays,
/// a control for what it plays. Switching to another device while Soloist
/// plays is for that device, not Soloist.
fn soloist_for(
    command: &str,
    target: Option<&str>,
    soloist: Option<&str>,
    playing_on: Option<&str>,
) -> bool {
    soloist.is_some() && (target == soloist || command != "transfer" && playing_on == soloist)
}

/// Whether a command goes to Spotify Soloist rather than Lyssna's own player.
/// DJ only plays in Lyssna's own player, so while that player holds a song,
/// its controls stay with it; handing a skip to an idle Soloist made Spotify
/// move playback there with stale state. Picking something new still moves
/// to Soloist.
fn routes_to_soloist(command: &str, for_this_computer: bool, native_busy: bool) -> bool {
    let controls = matches!(
        command,
        "play"
            | "pause"
            | "next"
            | "skip_to"
            | "previous"
            | "seek"
            | "volume"
            | "shuffle"
            | "repeat"
            | "enqueue"
            | "remove_from_queue"
            | "clear_queue"
    );
    for_this_computer && command != "dj" && !(native_busy && controls)
}

fn load_native_catalogue(
    inner: Arc<Inner>,
    app: tauri::AppHandle,
    account: String,
    key: String,
    generation: Option<u64>,
) {
    let controls = inner.controls.scoped(&account).unwrap_or_default();
    thread::spawn(move || {
        let Some((kind, id)) = key
            .split_once(':')
            .filter(|(kind, _)| matches!(*kind, "artist" | "album"))
        else {
            return;
        };
        let cached = crate::library_cache::info(&account, &key);
        let complete = cached.as_ref().is_some_and(|info| {
            if kind == "artist" {
                info.overview.is_some()
            } else {
                info.album_details.is_some()
            }
        });
        let info = if generation.is_none()
            && complete
            && crate::library_cache::info_is_fresh(&account, &key)
        {
            cached
        } else {
            controls.catalogue(kind, id, 0).ok().and_then(|entity| {
                let mut info = crate::catalogue::base_info(&entity, kind, id).ok()?;
                if kind == "artist" {
                    info.overview = crate::artist::from_entity(&entity, id).ok();
                } else {
                    info.album_details = Some(crate::album::parse(&entity));
                }
                Some(crate::library_cache::save_info(&account, info))
            })
        };
        let Some(info) = info else {
            if let Some(generation) = generation
                && let Ok(snapshot) = inner.snapshot.lock()
                && snapshot.generation == generation
                && snapshot.route == key
                && snapshot
                    .profile
                    .as_ref()
                    .is_some_and(|profile| profile.id == account)
            {
                let _ = inner.commands.send(Command::BrowseInfo { key, generation });
            }
            return;
        };
        let album_incomplete = info
            .album_details
            .as_ref()
            .is_some_and(|details| !details.complete_duration || details.streams.is_empty());
        let Ok(mut snapshot) = inner.snapshot.lock() else {
            return;
        };
        if snapshot
            .profile
            .as_ref()
            .is_none_or(|profile| profile.id != account)
        {
            return;
        }
        if let Some(generation) = generation {
            if snapshot.generation != generation || snapshot.route != key {
                return;
            }
            let needs_status = info
                .overview
                .as_ref()
                .is_some_and(|overview| !overview.details_loaded)
                && snapshot
                    .browse_info
                    .as_ref()
                    .and_then(|info| info.overview.as_ref())
                    .is_none();
            snapshot.browse_info = Some(info.clone());
            if kind == "artist" && info.overview.is_some() {
                snapshot.loading = false;
                snapshot.more = false;
            }
            let _ = app.emit(
                "lyssna",
                json!({"type":"browse_info","generation":generation,"info":info}),
            );
            if needs_status {
                let _ = inner.commands.send(Command::ArtistTracks {
                    account,
                    generation,
                    info: Box::new(info),
                });
            }
            if album_incomplete {
                let _ = inner.commands.send(Command::BrowseInfo { key, generation });
            }
        } else {
            let _ = app.emit("lyssna", json!({"type":"info_prefetch","info":info}));
        }
    });
}

impl Desktop {
    fn start(app: tauri::AppHandle) -> Result<Self> {
        let (settings, notice) = match Settings::load() {
            Ok(settings) => (settings, String::new()),
            Err(_) => (
                Settings::default(),
                "Existing settings could not be read. Sign in to continue.".into(),
            ),
        };
        let (wake, wakes) = mpsc::sync_channel(1);
        let notifier = Notifier::new(move || {
            let _ = wake.try_send(());
        });
        crate::lyric_sources::configure(
            &settings.lyrics_source_order,
            &settings.lyrics_sources_disabled,
            settings.lrcred_allow_ai_syncs,
            settings.unison_spotify,
        );
        crate::lyric_sources::set_apple_sync(&settings.lyrics_apple_sync_preference);
        crate::lyric_sources::UNCURATED.store(
            settings.lyrics_display_uncurated,
            std::sync::atomic::Ordering::Relaxed,
        );
        crate::providers::ytm::innertube::set_podcasts(settings.ytm_podcasts);
        crate::lyric_sources::forget_musixmatch_token();
        apply_quality(&settings);
        updater::set_channel(&settings.update_channel);
        let scanned = app.clone();
        crate::local_files::on_change(move |count| {
            let _ = scanned.emit("lyssna", json!({"type":"local_files","count":count}));
        });
        crate::local_files::rescan(&settings);
        let worker = Worker::start(notifier.clone());
        let updates = updater::Updater::start(notifier);
        let route = settings.last_view.clone();
        let providers = crate::providers::ProviderRegistry::new(settings.preferred_provider);
        let initial_providers = providers.snapshot();
        let ytm_bridge = crate::providers::ytm::YtmBridge::new();
        {
            let lyrics_bridge = ytm_bridge.clone();
            crate::lyric_sources::register_ytm_fetcher(move |track| {
                let video_id =
                    crate::providers::strip_ytm_track_uri(&track.uri).unwrap_or_default();
                crate::providers::ytm::innertube::fetch_timed_lyrics(
                    &lyrics_bridge,
                    video_id,
                    track.duration_ms,
                )
            });
        }
        let ytm_webview = Arc::new(crate::providers::ytm::webview::YtmWebView::new(
            app.clone(),
            ytm_bridge.clone(),
        ));
        let inner = Arc::new(Inner {
            home_generation: std::sync::atomic::AtomicU64::new(0),
            home_generation_ytm: std::sync::atomic::AtomicU64::new(0),
            dj_requests: crate::dj::requests::Requests::default(),
            dj_voice: crate::dj::voice::VoiceCapture::default(),
            creator_files: CreatorFiles::default(),
            effects: Default::default(),
            providers,
            coordinator: Mutex::new(crate::playback_coordinator::PlaybackCoordinator::new(
                settings.volume_percent,
                settings.shuffle,
                settings.repeat.clone(),
            )),
            ytm_bridge,
            ytm_webview,
            spotify_playlists: Mutex::new(Vec::new()),
            ytm_playlists: Mutex::new(Vec::new()),
            ytm_library_generation: std::sync::atomic::AtomicU64::new(0),
            ytm_playlist_moves: Arc::default(),
            search_merge: Mutex::new(None),
            recent_merge: Mutex::new(None),
            ytm_recent: Mutex::new(std::collections::VecDeque::new()),
            video_audio: crate::video_audio::VideoAudioPlayer::default(),
            live_video_id: Mutex::new(None),
            restoring_spotify: AtomicBool::new(true),
            restoring_ytm: AtomicBool::new(settings.ytm_connected),
            snapshot: Mutex::new(Snapshot {
                narrating: false,
                canvas_url: None,
                home: None,
                home_loading: false,
                home_error: String::new(),
                profile: None,
                playlists: Vec::new(),
                playback: Playback {
                    device: Device {
                        volume_percent: Some(settings.volume_percent.min(100)),
                        ..Device::default()
                    },
                    shuffle_state: settings.shuffle,
                    repeat_state: settings.repeat.clone(),
                    ..Playback::default()
                },
                settings: settings.clone(),
                native_ready: false,
                local_device_name: native::device_name(),
                local_device_id: native::session_config().device_id,
                local_desktop: native::is_desktop(),
                native_status: "Waiting for sign-in".into(),
                soloist: None,
                keys_refused: false,
                provider_configured: crate::provider::configured(),
                login_pending: true,
                free_account: false,
                login_issue: None,
                can_follow: false,
                lyrics: None,
                lyric_error: String::new(),
                details: PlayingDetails::default(),
                route,
                generation: 0,
                tracks: Vec::new(),
                search_playlists: Vec::new(),
                search_artists: Vec::new(),
                search_albums: Vec::new(),
                search_top_results: Vec::new(),
                search_users: Vec::new(),
                search_playlists_loading: false,
                search_playlists_error: String::new(),
                browse_info: None,
                loading: false,
                more: false,
                update_status: "Checking for updates…".into(),
                update_version: None,
                update_notes: String::new(),
                notice,
                observed_at: now_ms(),
                connected_providers: initial_providers.connected_providers,
                preferred_provider: initial_providers.preferred_provider,
                prompt_default_provider: initial_providers.prompt_default_provider,
            }),
            commands: worker.commands.clone(),
            lyrics: worker.lyrics.clone(),
            controls: worker.native_controls.clone(),
            native_id: Mutex::new(None),
            generation: Mutex::new(0),
            last_native: Mutex::new(None),
            pending_track: Mutex::new(None),
            chosen_modes: Mutex::default(),
            jam_commands: Mutex::new(None),
            start_timing: Mutex::new(None),
            queued_native: Mutex::new(None),
            resume_on_ready: Mutex::new(None),
            login_cancelled: Mutex::new(Arc::new(AtomicBool::new(false))),
            stopped: AtomicBool::new(false),
            update_commands: updates.commands.clone(),
            available: Mutex::new(None),
            ready_update: Mutex::new(None),
            soloist: Mutex::new(None),
            soloist_device: Mutex::new(None),
            soloist_takeover: AtomicBool::new(false),
            soloist_carry: AtomicBool::new(false),
            soloist_link: Mutex::new(None),
            events_in: worker.events_in.clone(),
        });
        let saved_spotify_profile = crate::native::saved_profile().ok().flatten();
        if let Some(profile) = &saved_spotify_profile {
            crate::soloist::set_account(&profile.id);
        }
        sync_soloist(&inner);
        watch_soloist(inner.clone(), app.clone());
        watch_ytm(inner.clone(), app.clone());
        if settings.ytm_connected {
            let ps = inner
                .providers
                .set_connecting(crate::providers::ProviderId::YouTubeMusic);
            if let Ok(mut snapshot) = inner.snapshot.lock() {
                apply_providers_snapshot(&mut snapshot, ps, &app);
            }
            let ytm_wv = inner.ytm_webview.clone();
            tauri::async_runtime::spawn(async move {
                let _ = tauri::async_runtime::spawn_blocking(|| {
                    crate::providers::ytm::webview::wait_for_profile(Duration::from_secs(15))
                })
                .await;
                if let Err(err) = ytm_wv.ensure_started(false) {
                    log::warn!("YouTube Music startup restore failed: {err:#}");
                }
            });
        }
        let has_saved_spotify = saved_spotify_profile.is_some();
        if has_saved_spotify {
            // Reconnecting rather than absent, so the service switch shows
            // from launch instead of appearing seconds later.
            let ps = inner
                .providers
                .set_connecting(crate::providers::ProviderId::Spotify);
            if let Ok(mut snapshot) = inner.snapshot.lock() {
                apply_providers_snapshot(&mut snapshot, ps, &app);
            }
        }
        if !settings.ytm_connected || has_saved_spotify {
            inner.commands.send(Command::NativeLogin {
                restoring: true,
                cancelled: lock(&inner.login_cancelled)?.clone(),
            })?;
        } else {
            inner.restoring_spotify.store(false, Ordering::Release);
        }
        // A Nightly copy looks for newer code and builds it.
        let watched = inner.clone();
        let updated = inner.clone();
        let statuses = app.clone();
        let reports = app.clone();
        crate::nightly::watch(
            move || {
                watched.snapshot.lock().map_or((false, false), |snapshot| {
                    (
                        snapshot.settings.update_channel == "nightly",
                        snapshot.settings.auto_build_nightly,
                    )
                })
            },
            move |status| nightly_update_status(&updated, &statuses, status),
            move |report| {
                let _ = reports.emit("lyssna", json!({"type":"nightly","report":report}));
            },
        );
        let pump = inner.clone();
        thread::spawn(move || {
            let emit = |value: Value| {
                let _ = app.emit("lyssna", value);
            };
            while !pump.stopped.load(Ordering::Relaxed) {
                let has_queued = pump.queued_native.lock().is_ok_and(|q| q.is_some());
                let wait = if has_queued {
                    Duration::from_millis(50)
                } else {
                    // Not every sender of events wakes this loop.
                    Duration::from_millis(250)
                };
                let _ = wakes.recv_timeout(wait);
                while let Ok(event) = worker.events.try_recv() {
                    let Ok(mut snapshot) = pump.snapshot.lock() else {
                        return;
                    };
                    match event {
                        Event::TrackFacts(facts) => {
                            if snapshot.profile.is_some() {
                                emit(json!({"type":"track_facts","facts":facts}));
                            }
                        }
                        Event::LastPlayed { account, value } => {
                            if snapshot
                                .profile
                                .as_ref()
                                .is_some_and(|profile| profile.id == account)
                                && !snapshot.playback.is_playing
                                && (snapshot.playback.item.is_none()
                                    || snapshot.playback.device.name == native::device_name())
                                && pump
                                    .last_native
                                    .lock()
                                    .ok()
                                    .is_some_and(|last| last.is_none())
                                && let Some(value) = crate::resume::newer(
                                    crate::resume::load(&account),
                                    Some(*value),
                                )
                            {
                                restore_playback(&mut snapshot, value);
                                emit(
                                    json!({"type":"playback","playback":snapshot.playback,"observed_at":snapshot.observed_at,"changed":true}),
                                );
                                if let Some(track) = snapshot.playback.item.clone() {
                                    let _ = pump.commands.send(Command::FetchLyrics(track.clone()));
                                    let _ = pump.commands.send(Command::PlayingDetails(track));
                                }
                            }
                        }
                        Event::PagePrefetched {
                            account,
                            key,
                            tracks,
                            info,
                        } => {
                            if snapshot
                                .profile
                                .as_ref()
                                .is_some_and(|profile| profile.id == account)
                            {
                                emit(
                                    json!({"type":"page_prefetch","key":key,"more":tracks.len()==50,"tracks":tracks}),
                                );
                                if let Some(info) = info {
                                    emit(json!({"type":"info_prefetch","info":info}));
                                }
                            }
                        }
                        Event::CanvasPrefetched { uri, url } => {
                            emit(json!({"type":"canvas_prefetch","uri":uri,"url":url}));
                        }
                        Event::Canvas { uri, url } => {
                            if snapshot
                                .playback
                                .item
                                .as_ref()
                                .is_some_and(|track| track.uri == uri)
                            {
                                snapshot.canvas_url = url.clone();
                                emit(json!({"type":"canvas","uri":uri,"url":url}));
                            }
                        }
                        Event::ArtistStats {
                            uri,
                            artist_id,
                            listeners,
                            image,
                            header,
                            gallery,
                            verified,
                            biography,
                        } => {
                            // Every artist's About, upcoming ones too: the window
                            // keeps them by artist and preloads the photo, so the
                            // card fills the moment a song starts.
                            emit(json!({
                                "type": "artist_about",
                                "id": artist_id,
                                "about": {
                                    "about_loaded": true,
                                    "gallery_image": gallery,
                                    "header_image": header,
                                    "monthly_listeners": listeners,
                                    "verified": verified,
                                    "biography": biography,
                                    "image": image,
                                },
                            }));
                            if snapshot
                                .playback
                                .item
                                .as_ref()
                                .is_some_and(|track| track.uri == uri)
                            {
                                for artist in &mut snapshot.details.artists {
                                    if artist.id.as_deref() == Some(&artist_id) {
                                        if listeners.is_some() {
                                            artist.monthly_listeners = listeners;
                                        }
                                        if verified.is_some() {
                                            artist.verified = verified;
                                        }
                                        if !biography.is_empty() {
                                            artist.biography = biography.clone();
                                        }
                                        if let Some(url) = &header {
                                            artist.header_image = url.clone();
                                        }
                                        if let Some(url) = &gallery {
                                            artist.gallery_image = url.clone();
                                        }
                                        artist.about_loaded = true;
                                        // Local playback only knows artists whose page
                                        // was opened; fall back to the header photo.
                                        if artist.images.is_empty()
                                            && let Some(url) = &image
                                        {
                                            artist.images = vec![crate::model::Artwork {
                                                url: url.clone(),
                                                width: None,
                                            }];
                                        }
                                    }
                                }
                                emit(
                                    json!({"type":"playing_details","uri":uri,"details":snapshot.details}),
                                );
                            }
                        }
                        Event::TrackInfo { uri, mut track } => {
                            if snapshot
                                .playback
                                .item
                                .as_ref()
                                .is_some_and(|current| current.uri == uri)
                            {
                                track.uri = uri;
                                if track.songwriters.is_empty() {
                                    track.songwriters = snapshot
                                        .playback
                                        .item
                                        .as_ref()
                                        .map(|item| item.songwriters.clone())
                                        .unwrap_or_default();
                                }
                                snapshot.playback.item = Some(*track);
                                emit(
                                    json!({"type":"playback","playback":snapshot.playback,"observed_at":snapshot.observed_at,"changed":false}),
                                );
                            }
                        }
                        Event::Songwriters { uri, names } => {
                            if let Some(item) = snapshot
                                .playback
                                .item
                                .as_mut()
                                .filter(|item| item.uri == uri && item.songwriters.is_empty())
                            {
                                item.songwriters = names;
                                emit(
                                    json!({"type":"playback","playback":snapshot.playback,"observed_at":snapshot.observed_at,"changed":false}),
                                );
                            }
                        }
                        Event::AccountPlan { account, free } => {
                            if snapshot
                                .profile
                                .as_ref()
                                .is_none_or(|profile| profile.id != account)
                            {
                                continue;
                            }
                            snapshot.free_account = free;
                            FREE_ACCOUNT.store(free, Ordering::Release);
                            apply_quality(&snapshot.settings);
                            emit(json!({"type":"account_plan","free":free}));
                        }
                        Event::ProfileRefreshed(profile) => {
                            if snapshot.profile.as_ref().map(|old| &old.id) == Some(&profile.id) {
                                let _ = crate::native::save_profile(&profile);
                                snapshot.profile = Some(profile.clone());
                                emit(json!({"type":"profile","profile":profile}));
                            }
                        }
                        Event::Session(profile) => {
                            // YouTube Music can connect first at startup and clear
                            // `login_pending`; a restored Spotify sign-in arriving
                            // afterwards must still attach as the connected Spotify
                            // session even when the user is currently browsing YTM.
                            let replaces_ytm = snapshot.profile.as_ref().is_some_and(|p| {
                                p.provider == Some(crate::providers::ProviderId::YouTubeMusic)
                            });
                            if !snapshot.login_pending && !replaces_ytm {
                                continue;
                            }
                            let shown = selected_browse_provider(&snapshot);
                            let keep_ytm_home = replaces_ytm
                                && shown == crate::providers::ProviderId::YouTubeMusic
                                && snapshot
                                    .home
                                    .as_ref()
                                    .is_some_and(|page| home_matches_provider(page, shown));
                            if !keep_ytm_home
                                && snapshot.profile.as_ref().map(|old| &old.id) != Some(&profile.id)
                            {
                                snapshot.home = None;
                                snapshot.home_loading = false;
                                snapshot.home_error.clear();
                                pump.home_generation.fetch_add(1, Ordering::SeqCst);
                                pump.home_generation_ytm.fetch_add(1, Ordering::SeqCst);
                            }
                            // Soloist restarts in the new account's own folder.
                            if crate::soloist::set_account(&profile.id) && snapshot.settings.soloist
                            {
                                let restart = pump.clone();
                                thread::spawn(move || {
                                    set_soloist(&restart, false);
                                    sync_soloist(&restart);
                                });
                            }
                            snapshot.profile = Some(profile.clone());
                            snapshot.login_issue = None;
                            snapshot.login_pending = false;
                            let restoring = pump.restoring_spotify.swap(false, Ordering::AcqRel);
                            let mut spotify_profile = profile.clone();
                            spotify_profile.provider = Some(crate::providers::ProviderId::Spotify);
                            let ps = pump.providers.set_connected(
                                crate::providers::ProviderId::Spotify,
                                spotify_profile,
                                restoring,
                            );
                            apply_providers_snapshot(&mut snapshot, ps, &app);
                            snapshot.can_follow =
                                pump.controls.connected_or_connecting(&profile.id)
                                    || auth::Tokens::load(&snapshot.settings.client_id)
                                        .ok()
                                        .flatten()
                                        .is_some_and(|tokens| {
                                            tokens
                                                .scopes
                                                .split_whitespace()
                                                .any(|scope| scope == "user-follow-modify")
                                        });
                            emit(
                                json!({"type":"session","profile":profile,"can_follow":snapshot.can_follow}),
                            );
                            if let Some(connection) =
                                pump.controls.connection_event(Some(&profile.id))
                            {
                                match connection {
                                    NativeEvent::Ready(id) => {
                                        let offline = id == OFFLINE_DEVICE;
                                        snapshot.native_ready = true;
                                        snapshot.native_status = ready_status(&id);
                                        if let Ok(mut current) = pump.native_id.lock() {
                                            *current = Some(id);
                                        }
                                        if !offline {
                                            let _ = pump.commands.send(Command::Library);
                                        }
                                    }
                                    NativeEvent::Authorizing => {
                                        snapshot.native_status =
                                            "Authorize audio playback in your browser…".into()
                                    }
                                    NativeEvent::Error(message) => {
                                        snapshot.native_ready = false;
                                        snapshot.native_status = message;
                                    }
                                    _ => {}
                                }
                                emit(
                                    json!({"type":"native","ready":snapshot.native_ready,"status":snapshot.native_status}),
                                );
                            }
                            if keep_ytm_home && let Some(page) = snapshot.home.clone() {
                                emit(json!({"type":"home","page":page,"provider":shown}));
                            } else if snapshot.home.is_none()
                                && let Some(page) = crate::library_cache::home(&profile.id)
                                && home_matches_provider(&page, shown)
                            {
                                snapshot.home = Some(page.clone());
                                emit(json!({"type":"home","page":page,"provider":shown}));
                            }
                            if snapshot.playback.item.is_none()
                                && let Some(value) = crate::resume::load(&profile.id)
                            {
                                restore_playback(&mut snapshot, value);
                                if let Some(provider) =
                                    snapshot.playback.item.as_ref().and_then(|t| {
                                        crate::providers::ProviderId::from_uri(&t.uri)
                                    })
                                    && let Ok(mut coord) = pump.coordinator.lock()
                                    && coord.active_provider().is_none()
                                {
                                    coord.set_active_provider(Some(provider));
                                }
                                emit(
                                    json!({"type":"playback","playback":snapshot.playback,"observed_at":snapshot.observed_at,"changed":true}),
                                );
                                // Saved lyrics and details show without
                                // waiting for the first playback report.
                                if let Some(track) = snapshot.playback.item.clone() {
                                    let _ = pump.commands.send(Command::FetchLyrics(track.clone()));
                                    let _ = pump.commands.send(Command::PlayingDetails(track));
                                }
                            }
                        }
                        closed @ (Event::SignedOut | Event::Switching { .. }) => {
                            let switching = match closed {
                                Event::Switching { restoring } => Some(restoring),
                                _ => None,
                            };
                            pump.dj_requests.cancel_all();
                            pump.dj_voice.cancel_all();
                            if let Ok(mut queued) = pump.queued_native.lock() {
                                *queued = None;
                            }
                            let ps = pump
                                .providers
                                .set_disconnected(crate::providers::ProviderId::Spotify);
                            let ytm_fallback = if switching.is_none() {
                                ps.connected_providers
                                    .iter()
                                    .find(|s| s.is_connected())
                                    .and_then(|s| s.profile.clone())
                            } else {
                                None
                            };
                            apply_providers_snapshot(&mut snapshot, ps, &app);
                            if let Some(fallback_profile) = ytm_fallback {
                                snapshot.profile = Some(fallback_profile.clone());
                                snapshot.login_issue = None;
                                snapshot.login_pending = false;
                                snapshot.free_account = false;
                                FREE_ACCOUNT.store(false, Ordering::Release);
                                snapshot.native_ready = false;
                                emit(json!({
                                    "type": "session",
                                    "profile": fallback_profile,
                                    "can_follow": false,
                                }));
                                continue;
                            }
                            snapshot.profile = None;
                            snapshot.login_issue = None;
                            snapshot.login_pending = switching.is_some();
                            snapshot.free_account = false;
                            FREE_ACCOUNT.store(false, Ordering::Release);
                            snapshot.playlists.clear();
                            snapshot.home = None;
                            snapshot.home_loading = false;
                            snapshot.home_error.clear();
                            snapshot.playback = Playback::default();
                            snapshot.narrating = false;
                            snapshot.native_ready = false;
                            snapshot.lyrics = None;
                            snapshot.lyric_error.clear();
                            snapshot.canvas_url = None;
                            snapshot.details = PlayingDetails::default();
                            snapshot.tracks.clear();
                            snapshot.search_playlists.clear();
                            snapshot.search_artists.clear();
                            snapshot.search_albums.clear();
                            snapshot.search_top_results.clear();
                            snapshot.search_users.clear();
                            snapshot.search_playlists_loading = false;
                            snapshot.search_playlists_error.clear();
                            emit(json!({
                                "type": "signed_out",
                                "switching": switching.is_some(),
                                "restoring": switching == Some(true),
                            }));
                        }
                        Event::LoginFailed(issue) => {
                            if !pump
                                .providers
                                .is_connected(crate::providers::ProviderId::Spotify)
                            {
                                let ps = pump
                                    .providers
                                    .set_disconnected(crate::providers::ProviderId::Spotify);
                                apply_providers_snapshot(&mut snapshot, ps, &app);
                            }
                            if !snapshot.login_pending {
                                continue;
                            }
                            // YouTube Music held off unlocking for Spotify's restore;
                            // with that failed, it unlocks the app instead.
                            if snapshot.profile.is_none()
                                && pump.restoring_spotify.swap(false, Ordering::AcqRel)
                                && pump
                                    .providers
                                    .is_connected(crate::providers::ProviderId::YouTubeMusic)
                            {
                                snapshot.login_pending = false;
                                pump.ytm_bridge.replay_auth();
                                continue;
                            }
                            if snapshot.profile.is_some()
                                && pump
                                    .providers
                                    .is_connected(crate::providers::ProviderId::YouTubeMusic)
                            {
                                snapshot.login_pending = false;
                                continue;
                            }
                            snapshot.login_issue = Some(issue.clone());
                            snapshot.login_pending = false;
                            emit(json!({"type":"login_failed","issue":issue}));
                        }
                        Event::LoginFinished => {
                            snapshot.login_pending = false;
                            emit(json!({"type":"login_finished"}));
                        }
                        Event::NativeStarting(generation) => {
                            pump.dj_requests.cancel_all();
                            pump.dj_voice.cancel_all();
                            if let Ok(mut current) = pump.generation.lock() {
                                *current = generation;
                            }
                            if let Ok(mut last) = pump.last_native.lock() {
                                *last = None;
                            }
                            snapshot.native_ready = false;
                            snapshot.native_status = "Connecting native audio…".into();
                            if snapshot.playback.device.name == native::device_name() {
                                snapshot.playback.is_playing = false;
                                snapshot.observed_at = now_ms();
                                emit(
                                    json!({"type":"playback","playback":snapshot.playback,"observed_at":snapshot.observed_at,"changed":false}),
                                );
                            }
                            emit(
                                json!({"type":"native","ready":false,"status":snapshot.native_status}),
                            );
                        }
                        Event::SoloistQueueChanged => {
                            if let Some(track) = snapshot.playback.item.clone() {
                                let _ = pump.commands.send(Command::PlayingDetails(track));
                            }
                            if snapshot.route == "queue" {
                                let _ = pump.commands.send(Command::Tracks {
                                    key: "queue".into(),
                                    offset: 0,
                                    generation: snapshot.generation,
                                });
                            }
                        }
                        Event::Library(playlists) => {
                            if let Ok(mut sp) = pump.spotify_playlists.lock() {
                                *sp = playlists;
                            }
                            let mut combined = Vec::new();
                            if let Ok(sp) = pump.spotify_playlists.lock() {
                                combined.extend(sp.iter().cloned());
                            }
                            if let Ok(ytm) = pump.ytm_playlists.lock() {
                                combined.extend(ytm.iter().cloned());
                            }
                            snapshot.playlists = combined;
                            emit(json!({"type":"library","playlists":snapshot.playlists}));
                        }
                        Event::LibraryFolders(folders) => {
                            emit(json!({"type":"library_folders","folders":folders}));
                        }
                        event @ (Event::Playback(..) | Event::SoloistPlayback(..)) => {
                            if !pump.coordinator.lock().is_ok_and(|c| {
                                c.accepts_event(crate::providers::ProviderId::Spotify)
                            }) {
                                continue;
                            }
                            let observed_at = match &event {
                                Event::SoloistPlayback(_, at) => (*at).max(now_ms()),
                                _ => now_ms(),
                            };
                            let mut playback = match event {
                                // Soloist's own reports are current; polled
                                // ones lag behind it.
                                Event::Playback(playback, _)
                                    if !soloist_active(&pump)
                                        && !(!snapshot.settings.soloist
                                            && soloist_ghost(&playback)) =>
                                {
                                    playback
                                }
                                Event::SoloistPlayback(mut playback, _)
                                    if playback.device.is_active && snapshot.settings.soloist =>
                                {
                                    playback.device.id =
                                        pump.soloist_device.lock().ok().and_then(|id| id.clone());
                                    playback
                                }
                                _ => continue,
                            };
                            let soloist_id =
                                pump.soloist_device.lock().ok().and_then(|id| id.clone());
                            if soloist_id.is_some() && playback.device.id == soloist_id {
                                playback.device.name = crate::soloist::DEVICE_NAME.into();
                            }
                            if (pump.video_audio.is_active()
                                || pump.live_video_id.lock().ok().is_some_and(|l| l.is_some()))
                                && playback.is_playing
                                && !playback.device.name.is_empty()
                                && playback.device.name != native::device_name()
                            {
                                pump.video_audio.stop();
                                if let Ok(mut live) = pump.live_video_id.lock()
                                    && live.take().is_some()
                                {
                                    let _ = pump.ytm_bridge.send_command("pause", vec![]);
                                }
                                if let Ok(output) = pump.controls.audio_buffer() {
                                    output.set_temporary_volume(None);
                                }
                            }
                            if snapshot.native_ready
                                && playback.device.name == native::device_name()
                            {
                                playback.device.volume_percent =
                                    Some(snapshot.settings.volume_percent);
                            }
                            if snapshot.settings.soloist
                                && playback.device.name == crate::soloist::DEVICE_NAME
                            {
                                playback.device.volume_percent =
                                    Some(snapshot.settings.volume_percent);
                            }
                            if snapshot.playback.keep_native_when_empty(
                                &playback,
                                snapshot.native_ready,
                                &native::device_name(),
                            ) {
                                continue;
                            }
                            if let Ok(mut pending) = pump.pending_track.lock()
                                && let Some((uri, requested)) = pending.as_ref()
                            {
                                if playback.item.as_ref().is_none_or(|track| &track.uri != uri)
                                    && requested.elapsed() < Duration::from_secs(8)
                                {
                                    continue;
                                }
                                *pending = None;
                            }
                            let changed = snapshot.playback.item.as_ref().map(|track| &track.uri)
                                != playback.item.as_ref().map(|track| &track.uri);
                            if changed
                                && playback.device.name == native::device_name()
                                && pump
                                    .last_native
                                    .lock()
                                    .ok()
                                    .and_then(|value| *value)
                                    .is_some_and(|native| native.elapsed() < Duration::from_secs(2))
                            {
                                continue;
                            }
                            if !changed
                                && playback.device.name == native::device_name()
                                && pump
                                    .last_native
                                    .lock()
                                    .ok()
                                    .and_then(|value| *value)
                                    .is_some_and(|native| native.elapsed() < Duration::from_secs(2))
                            {
                                let elapsed = if snapshot.playback.is_playing {
                                    now_ms().saturating_sub(snapshot.observed_at)
                                } else {
                                    0
                                };
                                playback.progress_ms = snapshot
                                    .playback
                                    .progress_ms
                                    .map(|position| position.saturating_add(elapsed));
                                playback.is_playing = snapshot.playback.is_playing;
                                playback.shuffle_state = snapshot.playback.shuffle_state;
                                playback.repeat_state = snapshot.playback.repeat_state.clone();
                                playback.device.volume_percent =
                                    snapshot.playback.device.volume_percent;
                                // The Web API can lag a context this player just loaded.
                                if snapshot.playback.context.is_some() {
                                    playback.context = snapshot.playback.context.clone();
                                }
                            }
                            if playback.device.name != native::device_name()
                                && let Ok(mut chosen) = pump.chosen_modes.lock()
                            {
                                chosen.hold(&mut playback);
                            }
                            snapshot.playback = *playback;
                            snapshot.observed_at = observed_at;
                            // Lyssna's own player saves from its position
                            // events; Soloist only reports here.
                            if snapshot.playback.device.name == crate::soloist::DEVICE_NAME
                                && let Some(profile) = &snapshot.profile
                            {
                                let _ = crate::resume::save(
                                    &profile.id,
                                    &snapshot.playback,
                                    snapshot.observed_at,
                                    false,
                                );
                            }
                            if changed {
                                snapshot.lyrics = None;
                                snapshot.canvas_url = None;
                                snapshot.lyric_error.clear();
                                snapshot.details = PlayingDetails::default();
                                if let Some(track) = snapshot.playback.item.clone() {
                                    let _ = pump.commands.send(Command::FetchLyrics(track.clone()));
                                    let _ = pump.commands.send(Command::PlayingDetails(track));
                                }
                            }
                            emit(
                                json!({"type":"playback","playback":snapshot.playback,"observed_at":snapshot.observed_at,"changed":changed}),
                            );
                        }
                        Event::SearchResults {
                            account,
                            key,
                            generation,
                            results,
                            message,
                        } => {
                            if snapshot.generation != generation
                                || snapshot.route != key
                                || snapshot
                                    .profile
                                    .as_ref()
                                    .is_none_or(|profile| profile.id != account)
                            {
                                continue;
                            }
                            if pump
                                .providers
                                .is_connected(crate::providers::ProviderId::YouTubeMusic)
                            {
                                drop(snapshot);
                                apply_merged_search(
                                    &pump,
                                    &app,
                                    generation,
                                    &key,
                                    crate::providers::ProviderId::Spotify,
                                    *results,
                                    message,
                                );
                                continue;
                            }
                            snapshot.tracks = results.tracks.clone();
                            snapshot.search_playlists = results.playlists.clone();
                            snapshot.search_artists = results.artists.clone();
                            snapshot.search_albums = results.albums.clone();
                            snapshot.search_top_results = results.top_results.clone();
                            snapshot.search_users = results.users.clone();
                            snapshot.loading = false;
                            snapshot.more = false;
                            snapshot.search_playlists_loading = false;
                            snapshot.search_playlists_error = message.clone();
                            emit(
                                json!({"type":"search_results","account":account,"key":key,"generation":generation,"results":results,"message":message}),
                            );
                        }
                        Event::Tracks {
                            key,
                            offset,
                            generation,
                            tracks,
                            more,
                        } => {
                            if snapshot.generation != generation || snapshot.route != key {
                                continue;
                            }
                            if key == "recent"
                                && offset == 0
                                && pump
                                    .providers
                                    .is_connected(crate::providers::ProviderId::YouTubeMusic)
                            {
                                drop(snapshot);
                                apply_merged_recent(
                                    &pump,
                                    &app,
                                    generation,
                                    crate::providers::ProviderId::Spotify,
                                    tracks,
                                    more,
                                );
                                continue;
                            }
                            snapshot.loading = false;
                            snapshot.more = more;
                            if offset == 0
                                && let Some((_, asked)) = ASKED
                                    .lock()
                                    .ok()
                                    .and_then(|mut asked| asked.take())
                                    .filter(|(asked, _)| *asked == generation)
                            {
                                crate::native::diagnostic(&format!(
                                    "browse sent {} {} songs {}ms after asking",
                                    page_kind(&key),
                                    tracks.len(),
                                    asked.elapsed().as_millis()
                                ));
                            }
                            if offset == 0 {
                                snapshot.tracks = tracks.clone();
                            } else if snapshot.tracks.len() == offset {
                                snapshot.tracks.extend(tracks.clone());
                            }
                            emit(
                                json!({"type":"tracks","key":key,"generation":generation,"offset":offset,"tracks":tracks,"more":snapshot.more}),
                            );
                        }
                        Event::TracksFailed {
                            generation,
                            message,
                        } => {
                            if generation == snapshot.generation {
                                snapshot.loading = false;
                                emit(
                                    json!({"type":"tracks_failed","generation":generation,"message":message}),
                                );
                            }
                        }
                        Event::BrowseInfo { generation, info } => {
                            if generation == snapshot.generation {
                                if info
                                    .overview
                                    .as_ref()
                                    .is_some_and(|overview| !overview.details_loaded)
                                {
                                    let _ = pump.commands.send(Command::ArtistTracks {
                                        account: snapshot
                                            .profile
                                            .as_ref()
                                            .map(|profile| profile.id.clone())
                                            .unwrap_or_default(),
                                        generation,
                                        info: info.clone(),
                                    });
                                }
                                snapshot.browse_info = Some(*info.clone());
                                emit(
                                    json!({"type":"browse_info","generation":generation,"info":info}),
                                );
                            }
                        }
                        Event::PlayingDetails { uri, details } => {
                            if snapshot
                                .playback
                                .item
                                .as_ref()
                                .is_some_and(|track| track.uri == uri)
                            {
                                let mut details = *details;
                                // Same song again: keep the About details already
                                // shown, so the card's photo never blinks out.
                                for artist in &mut details.artists {
                                    if let Some(known) =
                                        snapshot.details.artists.iter().find(|known| {
                                            known.about_loaded && known.id == artist.id
                                        })
                                    {
                                        artist.about_loaded = true;
                                        artist.gallery_image = known.gallery_image.clone();
                                        artist.header_image = known.header_image.clone();
                                        artist.monthly_listeners = known.monthly_listeners;
                                        artist.verified = known.verified;
                                        artist.biography = known.biography.clone();
                                        if artist.images.is_empty() {
                                            artist.images = known.images.clone();
                                        }
                                    }
                                }
                                snapshot.details = details.clone();
                                emit(json!({"type":"playing_details","uri":uri,"details":details}));
                            } else {
                                crate::native::diagnostic(
                                    "details dropped: the song changed meanwhile",
                                );
                            }
                        }
                        Event::PageChanged(key) => {
                            if snapshot.route == key {
                                if key.starts_with("playlist:") {
                                    let _ = pump.commands.send(Command::BrowseInfo {
                                        key: key.clone(),
                                        generation: snapshot.generation,
                                    });
                                }
                                let _ = pump.commands.send(Command::Tracks {
                                    key,
                                    offset: 0,
                                    generation: snapshot.generation,
                                });
                            }
                        }
                        Event::SavedMany(items) => {
                            emit(json!({
                                "type": "saved_many",
                                "items": items.into_iter().collect::<std::collections::HashMap<_, _>>()
                            }));
                        }
                        Event::Saved { uri, saved } => {
                            emit(json!({"type":"saved","uri":uri,"saved":saved}));
                        }
                        Event::Devices(devices) => {
                            emit(json!({"type":"devices","devices":devices}))
                        }
                        Event::Notice(message) => {
                            emit(json!({"type":"notice","message":message,"error":false}))
                        }
                        // Offline, background work fails for want of Spotify;
                        // the banner already says so.
                        Event::Error(_) if snapshot.native_status.starts_with("Offline") => {}
                        Event::Error(_)
                            if !pump
                                .providers
                                .is_connected(crate::providers::ProviderId::Spotify)
                                && pump
                                    .providers
                                    .is_connected(crate::providers::ProviderId::YouTubeMusic) => {}
                        Event::Error(message) => {
                            snapshot.notice = message.clone();
                            emit(json!({"type":"notice","message":message,"error":true}));
                        }
                    }
                }
                while let Ok(message) = worker.native_events.try_recv() {
                    if pump
                        .generation
                        .lock()
                        .map_or(true, |generation| *generation != message.generation)
                    {
                        continue;
                    }
                    // A mixed Spotify and YouTube Music queue gives Spotify one
                    // song at a time, so its end must start the next one here.
                    if matches!(message.event, NativeEvent::Ended) {
                        let planned = pump
                            .coordinator
                            .lock()
                            .map(|mut c| c.on_provider_ended(crate::providers::ProviderId::Spotify))
                            .unwrap_or_default();
                        if !planned.is_empty() {
                            let _ = execute_ytm_plan_commands(&pump, &planned);
                            sync_mixed_queue_details(&pump, &app, &[]);
                        }
                        continue;
                    }
                    let Ok(mut snapshot) = pump.snapshot.lock() else {
                        return;
                    };
                    if snapshot.profile.is_none() {
                        continue;
                    }
                    match message.event {
                        NativeEvent::Ended => {}
                        NativeEvent::Stopped => {
                            if snapshot.playback.device.name == native::device_name() {
                                snapshot.playback.is_playing = false;
                                snapshot.observed_at = now_ms();
                                emit(
                                    json!({"type":"playback","playback":snapshot.playback,"observed_at":snapshot.observed_at,"changed":false}),
                                );
                            }
                        }
                        NativeEvent::Narration(active) => {
                            snapshot.narrating = active;
                            emit(json!({"type":"narration","active":active}));
                        }
                        NativeEvent::Transport {
                            shuffle,
                            repeat,
                            volume,
                        } => {
                            if snapshot.playback.device.name == native::device_name() {
                                if let Some(shuffle) = shuffle {
                                    snapshot.playback.shuffle_state = shuffle;
                                }
                                if let Some(repeat) = repeat {
                                    snapshot.playback.repeat_state = repeat;
                                }
                                if let Some(volume) = volume {
                                    snapshot.settings.volume_percent = volume;
                                    snapshot.playback.device.volume_percent = Some(volume);
                                    crate::soloist_link::remember_volume(volume);
                                    crate::video_audio::set_volume(volume);
                                    save_volume_soon(&pump);
                                }
                                emit(
                                    json!({"type":"playback","playback":snapshot.playback,"observed_at":snapshot.observed_at,"changed":false}),
                                );
                            }
                        }
                        NativeEvent::Track(track) => {
                            if !pump.coordinator.lock().is_ok_and(|c| {
                                c.accepts_event(crate::providers::ProviderId::Spotify)
                            }) {
                                continue;
                            }
                            let track = *track;
                            if let Ok(mut pending) = pump.pending_track.lock()
                                && let Some((uri, requested)) = pending.as_ref()
                            {
                                if *uri != track.uri && requested.elapsed() < Duration::from_secs(8)
                                {
                                    continue;
                                }
                                *pending = None;
                            }
                            let native_id = pump.native_id.lock().ok().and_then(|id| id.clone());
                            snapshot.observed_at = now_ms();
                            let volume = snapshot.settings.volume_percent;
                            if !snapshot.playback.load_native_track(
                                track.clone(),
                                native_id.as_deref(),
                                &native::device_name(),
                                volume,
                            ) {
                                // The clicked song is already shown, but rows from
                                // search carry no release date; fetch full details.
                                if snapshot.playback.item.as_ref().is_some_and(|item| {
                                    item.uri == track.uri && item.album.release_date.is_empty()
                                }) {
                                    let _ = pump.commands.send(Command::TrackInfo(track.uri));
                                }
                                emit(
                                    json!({"type":"playback","playback":snapshot.playback,"observed_at":snapshot.observed_at,"changed":false,"loading":true}),
                                );
                                continue;
                            }
                            snapshot.observed_at = now_ms();
                            snapshot.lyrics = None;
                            snapshot.canvas_url = None;
                            snapshot.lyric_error.clear();
                            snapshot.details = PlayingDetails::default();
                            let _ = pump.commands.send(Command::TrackInfo(track.uri.clone()));
                            let _ = pump.commands.send(Command::FetchLyrics(track.clone()));
                            let _ = pump.commands.send(Command::PlayingDetails(track));
                            emit(
                                json!({"type":"playback","playback":snapshot.playback,"observed_at":snapshot.observed_at,"changed":true,"loading":true}),
                            );
                        }
                        NativeEvent::Reconnecting(seconds) => {
                            snapshot.narrating = false;
                            snapshot.native_ready = false;
                            snapshot.native_status =
                                format!("Reconnecting native audio in {seconds}s…");
                            // The song still sounding through the dropout, or cut off
                            // by it: either way the new connection takes it over.
                            if snapshot.playback.device.name == native::device_name()
                                && snapshot.playback.is_playing
                                && let Ok(mut resume) = pump.resume_on_ready.lock()
                            {
                                *resume = Some(Instant::now());
                            }
                            if snapshot.playback.device.name == native::device_name()
                                && !pump.controls.carrying_on()
                            {
                                snapshot.playback = playback_now(&snapshot);
                                snapshot.playback.is_playing = false;
                                snapshot.observed_at = now_ms();
                                emit(
                                    json!({"type":"playback","playback":snapshot.playback,"observed_at":snapshot.observed_at,"changed":false}),
                                );
                            }
                            emit(
                                json!({"type":"native","ready":false,"status":snapshot.native_status}),
                            );
                        }
                        NativeEvent::Authorizing => {
                            snapshot.narrating = false;
                            snapshot.native_ready = false;
                            snapshot.native_status =
                                "Authorize audio playback in your browser…".into();
                            emit(
                                json!({"type":"native","ready":false,"status":snapshot.native_status}),
                            );
                        }
                        NativeEvent::Ready(id) => {
                            if !matches!(pump.controls.connection_event(snapshot.profile.as_ref().map(|profile|profile.id.as_str())),Some(NativeEvent::Ready(current))if current==id)
                            {
                                continue;
                            }
                            let offline = id == OFFLINE_DEVICE;
                            snapshot.native_status = ready_status(&id);
                            let mut was_offline = false;
                            if let Ok(mut current) = pump.native_id.lock() {
                                was_offline = current.as_deref() == Some(OFFLINE_DEVICE);
                                *current = Some(id);
                            }
                            if offline != was_offline {
                                emit(json!({
                                    "type": "notice",
                                    "message": if offline {
                                        "You're offline. Downloaded songs keep playing."
                                    } else {
                                        "You're back online."
                                    },
                                    "error": false,
                                }));
                            }
                            snapshot.native_ready = true;
                            if !offline {
                                if let Some(profile) = snapshot.profile.as_ref() {
                                    resume_downloads(&app, &pump.controls, &profile.id);
                                }
                                // Reload playlists from Spotify's own library list.
                                let _ = pump.commands.send(Command::Library);
                            }
                            let clicked = send_queued_native(&pump.queued_native, &pump.controls);
                            if clicked && let Ok(mut last) = pump.last_native.lock() {
                                *last = Some(Instant::now());
                            }
                            if (pump
                                .resume_on_ready
                                .lock()
                                .ok()
                                .and_then(|mut resume| resume.take())
                                .is_some_and(|lost| {
                                    lost.elapsed() < RESUME_AFTER_DROP
                                        || snapshot.playback.is_playing
                                })
                                || was_offline && !offline && snapshot.playback.is_playing)
                                && !clicked
                                && snapshot.playback.item.is_some()
                            {
                                // Picks up where the song is now: it may have kept
                                // playing, or even ended, while audio reconnected.
                                snapshot.playback = playback_now(&snapshot);
                                snapshot.observed_at = now_ms();
                                let ended = snapshot.playback.item.as_ref().is_some_and(|track| {
                                    track.duration_ms > 0
                                        && snapshot.playback.progress_ms.unwrap_or_default() + 1500
                                            >= track.duration_ms
                                });
                                native::diagnostic(if ended {
                                    "the song ended while audio reconnected; playing the next"
                                } else {
                                    "taking over the song from before the dropped connection"
                                });
                                if !ended && let Some(track) = snapshot.playback.item.as_ref() {
                                    pump.controls.taking_over(&track.uri);
                                }
                                emit(json!({
                                    "type": "media_control",
                                    "action": if ended { "next" } else { "play" },
                                }));
                            }
                            if ["playlist:", "album:", "artist:"]
                                .iter()
                                .any(|prefix| snapshot.route.starts_with(prefix))
                                && snapshot.profile.is_some()
                            {
                                if snapshot.route.starts_with("artist:")
                                    || snapshot.route.starts_with("album:")
                                {
                                    load_native_catalogue(
                                        pump.clone(),
                                        app.clone(),
                                        snapshot
                                            .profile
                                            .as_ref()
                                            .map(|profile| profile.id.clone())
                                            .unwrap_or_default(),
                                        snapshot.route.clone(),
                                        Some(snapshot.generation),
                                    );
                                } else {
                                    let _ = pump.commands.send(Command::BrowseInfo {
                                        key: snapshot.route.clone(),
                                        generation: snapshot.generation,
                                    });
                                }
                            }
                            emit(
                                json!({"type":"native","ready":true,"status":snapshot.native_status}),
                            );
                            if let Some(track) = snapshot.playback.item.clone() {
                                // A song restored from last session may lack its date.
                                if track.album.release_date.is_empty() {
                                    let _ =
                                        pump.commands.send(Command::TrackInfo(track.uri.clone()));
                                }
                                let _ = pump.commands.send(Command::FetchLyrics(track.clone()));
                                let _ = pump.commands.send(Command::PlayingDetails(track));
                            }
                        }
                        NativeEvent::Error(message) => {
                            snapshot.narrating = false;
                            if let Ok(mut queued) = pump.queued_native.lock() {
                                *queued = None;
                            }
                            snapshot.native_ready = false;
                            snapshot.native_status = message;
                            if snapshot.playback.device.name == native::device_name() {
                                snapshot.playback.is_playing = false;
                                snapshot.observed_at = now_ms();
                                emit(
                                    json!({"type":"playback","playback":snapshot.playback,"observed_at":snapshot.observed_at,"changed":false}),
                                );
                            }
                            emit(
                                json!({"type":"native","ready":false,"status":snapshot.native_status}),
                            );
                        }
                        NativeEvent::ControlError(message) => emit(
                            json!({"type":"notice","message":message,"error":true,"stalled":true}),
                        ),
                        NativeEvent::KeysRefused => {
                            snapshot.keys_refused = true;
                            if snapshot.settings.soloist {
                                pump.soloist_takeover.store(true, Ordering::Release);
                                emit(
                                    json!({"type":"notice","message":"Spotify refused this account here, so Lyssna is switching to Spotify Soloist."}),
                                );
                            } else if !crate::soloist::supported() {
                                emit(
                                    json!({"type":"notice","message":native::keys_refused_message(),"error":true,"stalled":true}),
                                );
                            }
                            // Soloist's setup guide stands in for the notice wherever it can run.
                            let prompt = !snapshot.settings.soloist && crate::soloist::supported();
                            emit(
                                json!({"type":"soloist","status":snapshot.soloist,"keys_refused":true,"prompt":prompt}),
                            );
                        }
                        NativeEvent::Position {
                            uri,
                            position_ms,
                            playing,
                            seeked,
                        } => {
                            if !pump.coordinator.lock().is_ok_and(|c| {
                                c.accepts_event(crate::providers::ProviderId::Spotify)
                            }) {
                                if seeked {
                                    native::diagnostic(&format!(
                                        "seek to {position_ms}ms not shown: another provider is active"
                                    ));
                                }
                                continue;
                            }
                            let id = pump.native_id.lock().ok().and_then(|value| value.clone());
                            let shown = snapshot.playback.apply_native_position(
                                id.as_deref(),
                                &native::device_name(),
                                &uri,
                                position_ms,
                                playing,
                            );
                            if seeked {
                                let playback = &snapshot.playback;
                                native::diagnostic(&format!(
                                    "seek to {position_ms}ms {}: player {}, song {}, device {:?} {:?}, this computer {:?}",
                                    if shown { "shown" } else { "not shown" },
                                    uri,
                                    playback
                                        .item
                                        .as_ref()
                                        .map_or("none", |track| track.uri.as_str()),
                                    playback.device.id,
                                    playback.device.name,
                                    id,
                                ));
                            }
                            if shown {
                                if playing == Some(true)
                                    && let Ok(mut pending) = pump.pending_track.lock()
                                {
                                    *pending = None;
                                }
                                if playing == Some(true)
                                    && let Ok(mut timing) = pump.start_timing.lock()
                                    && let Some((_, started, kind)) =
                                        timing.take_if(|(wanted, ..)| *wanted == uri)
                                {
                                    record_start_time(kind, started.elapsed());
                                }
                                if let Ok(mut last) = pump.last_native.lock() {
                                    *last = Some(Instant::now());
                                }
                                snapshot.observed_at = now_ms();
                                if let Some(profile) = &snapshot.profile {
                                    let _ = crate::resume::save(
                                        &profile.id,
                                        &snapshot.playback,
                                        snapshot.observed_at,
                                        false,
                                    );
                                }
                                emit(
                                    json!({"type":"native_position","uri":uri,"position_ms":position_ms,"playing":playing,"seeked":seeked,"observed_at":snapshot.observed_at}),
                                );
                            }
                        }
                        NativeEvent::DJContext(active) => {
                            emit(json!({"type": "dj_context", "active": active}));
                        }
                        // Guests joining or leaving, or this computer's
                        // place in the Jam: the app asks for the Jam again.
                        NativeEvent::Jam(following, session) => {
                            let jam = session
                                .and_then(|session| serde_json::from_str(&session).ok())
                                .and_then(|session: serde_json::Value| crate::jam::parse(&session));
                            emit(
                                json!({"type": "jam_changed", "following": following, "jam": jam}),
                            );
                        }
                        // Only this computer's player loads queues, so its
                        // context is the one playing; the track may follow.
                        // Kept for other playlists and the next launch.
                        NativeEvent::Modes(modes) => {
                            snapshot.settings.shuffle = modes.shuffle;
                            snapshot.settings.repeat = modes.repeat.clone();
                            if let Err(error) = snapshot.settings.save() {
                                log::warn!("Cannot save shuffle and repeat: {error:#}");
                            }
                            // Before this computer plays, Spirc reports nothing.
                            let device = &snapshot.playback.device.name;
                            if device.is_empty() || *device == native::device_name() {
                                snapshot.playback.shuffle_state = modes.shuffle;
                                snapshot.playback.repeat_state = modes.repeat;
                                emit(
                                    json!({"type":"playback","playback":snapshot.playback,"observed_at":snapshot.observed_at,"changed":false}),
                                );
                            }
                        }
                        NativeEvent::Context(uri) => {
                            snapshot.playback.context = (!uri.is_empty()).then_some(uri);
                            emit(
                                json!({"type":"playback","playback":snapshot.playback,"observed_at":snapshot.observed_at,"changed":false}),
                            );
                        }
                        NativeEvent::QueueChanged => {
                            if let Some(track) = snapshot.playback.item.clone() {
                                let _ = pump.commands.send(Command::PlayingDetails(track));
                            }
                            if snapshot.route == "queue" {
                                let _ = pump.commands.send(Command::Tracks {
                                    key: "queue".into(),
                                    offset: 0,
                                    generation: snapshot.generation,
                                });
                            }
                        }
                    }
                }
                while let Ok(event) = worker.lyric_events.try_recv() {
                    let Ok(mut snapshot) = pump.snapshot.lock() else {
                        return;
                    };
                    if event.uri.is_empty() {
                        match event.result {
                            Ok(_) => {
                                snapshot.provider_configured = true;
                                snapshot.lyric_error.clear();
                                emit(json!({"type":"provider_configured"}));
                                if let Some(track) = snapshot.playback.item.clone() {
                                    let _ = pump.commands.send(Command::FetchLyrics(track));
                                }
                            }
                            Err(message) => {
                                emit(json!({"type":"notice","message":message,"error":true}))
                            }
                        }
                    } else if snapshot
                        .playback
                        .item
                        .as_ref()
                        .is_some_and(|track| track.uri == event.uri)
                    {
                        match event.result {
                            Ok(mut lyrics) => {
                                crate::lyrics::split_bracketed_background(&mut lyrics);
                                snapshot.lyrics = Some(lyrics.clone());
                                snapshot.lyric_error.clear();
                                emit(json!({"type":"lyrics","uri":event.uri,"lyrics":lyrics}));
                            }
                            Err(message) => {
                                snapshot.lyric_error = message.clone();
                                emit(
                                    json!({"type":"lyric_error","uri":event.uri,"message":message}),
                                );
                            }
                        }
                    }
                }
                // A click parked for audio that never came back would spin forever.
                let expired = pump.queued_native.lock().is_ok_and(|mut queued| {
                    queued
                        .take_if(|(_, at)| at.elapsed() >= QUEUED_NATIVE_TTL)
                        .is_some()
                });
                if expired {
                    let account = pump.snapshot.lock().ok().and_then(|snapshot| {
                        snapshot.profile.as_ref().map(|profile| profile.id.clone())
                    });
                    native::diagnostic(&format!(
                        "parked click dropped: audio {}",
                        native::status_label(
                            pump.controls.connection_event(account.as_deref()).as_ref()
                        )
                    ));
                    emit(json!({
                        "type": "notice",
                        "message": "This computer's audio didn't reconnect in time. Press Play to try again.",
                        "error": true,
                        "stalled": true,
                    }));
                }
                while let Ok(event) = updates.events.try_recv() {
                    let Ok(mut snapshot) = pump.snapshot.lock() else {
                        return;
                    };
                    match event {
                        updater::Event::Current => {
                            snapshot.update_status = "Up to date".into();
                            snapshot.update_version = None;
                            snapshot.update_notes.clear();
                        }
                        // Nightly's own watcher reports its updates.
                        updater::Event::Nightly => {
                            if let Ok(mut available) = pump.available.lock() {
                                *available = None;
                            }
                            if let Ok(mut ready) = pump.ready_update.lock() {
                                *ready = None;
                            }
                        }
                        // Found before the switch to Nightly.
                        updater::Event::Available(_)
                            if snapshot.settings.update_channel == "nightly" => {}
                        updater::Event::Available(update) => {
                            snapshot.update_version = Some(update.manifest.version.clone());
                            snapshot.update_notes = update.manifest.notes.clone();
                            snapshot.update_status = "Update available".into();
                            if snapshot.settings.auto_download_updates {
                                let _ = pump
                                    .update_commands
                                    .send(updater::Command::Download(update.clone()));
                            }
                            if let Ok(mut available) = pump.available.lock() {
                                *available = Some(update);
                            }
                        }
                        updater::Event::Progress { downloaded, total } => {
                            snapshot.update_status = format!(
                                "Downloading update · {}%",
                                downloaded.saturating_mul(100) / total.max(1)
                            )
                        }
                        updater::Event::Ready(update) => {
                            snapshot.update_status = "Ready to install".into();
                            if let Ok(mut ready) = pump.ready_update.lock() {
                                *ready = Some(update);
                            }
                        }
                        updater::Event::Restarted => {
                            exit_cleanly(&app);
                            return;
                        }
                        updater::Event::Error(message) => snapshot.update_status = message,
                    }
                    emit(
                        json!({"type":"update","status":snapshot.update_status,"version":snapshot.update_version,"notes":snapshot.update_notes}),
                    );
                }
            }
        });
        Ok(Self(inner))
    }
    fn stop(&self) {
        self.0.dj_requests.cancel_all();
        self.0.dj_voice.cancel_all();
        // Every volume change already lands in the settings. The device's
        // level is not copied back: YouTube Music reports 0 while muted
        // under a music video, which saved 0 as the volume.
        if let Ok(snapshot) = self.0.snapshot.lock() {
            let _ = snapshot.settings.save();
        }
        crate::config::flush_saved();
        if let Ok(snapshot) = self.0.snapshot.lock()
            && let Some(profile) = &snapshot.profile
            && (snapshot.playback.device.name == crate::soloist::DEVICE_NAME
                || snapshot.playback.device.id.as_deref() == Some("ytm")
                || self
                    .0
                    .last_native
                    .lock()
                    .ok()
                    .is_some_and(|last| last.is_some()))
        {
            let _ = crate::resume::save(&profile.id, &playback_now(&snapshot), now_ms(), true);
        }
        crate::resume::flush();
        self.0.stopped.store(true, Ordering::Relaxed);
        self.0.ytm_webview.shutdown();
        if let Ok(cancelled) = self.0.login_cancelled.lock() {
            cancelled.store(true, Ordering::Relaxed);
        }
        let _ = self.0.commands.send(Command::Shutdown);
        let _ = self.0.update_commands.send(updater::Command::Shutdown);
    }
}

#[tauri::command]
fn bootstrap(state: State<'_, Desktop>) -> std::result::Result<Snapshot, String> {
    lock(&state.0.snapshot)
        .map(|snapshot| snapshot.clone())
        .map_err(error)
}
#[tauri::command]
fn dj_prepare(account: String, state: State<'_, Desktop>) -> std::result::Result<(), String> {
    let snapshot = lock(&state.0.snapshot).map_err(error)?;
    crate::dj::requests::authorize(
        snapshot.profile.as_ref().map(|p| p.id.as_str()),
        snapshot.native_ready,
        &account,
    )
    .map_err(error)?;
    state.0.controls.prewarm_dj_request(&account).map_err(error)
}
#[tauri::command]
async fn romanize_lyrics(
    lines: Vec<lyric_romanize::Line>,
    options: lyric_romanize::Options,
) -> std::result::Result<Vec<Option<lyric_romanize::RomanizedLine>>, String> {
    tauri::async_runtime::spawn_blocking(move || lyric_romanize::romanize_lines(&lines, options))
        .await
        .map_err(|_| "romanization unavailable".to_owned())
}

#[tauri::command]
async fn dj_request(
    account: String,
    id: String,
    text: String,
    input: crate::dj::PromptInput,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    let inner = state.0.clone();
    let ticket = {
        let snapshot = lock(&inner.snapshot).map_err(error)?;
        crate::dj::requests::authorize(
            snapshot.profile.as_ref().map(|p| p.id.as_str()),
            snapshot.native_ready,
            &account,
        )
        .map_err(error)?;
        inner.dj_requests.reserve(&id).map_err(error)?
    };
    let prompt = crate::dj::Prompt::new(&text, input).map_err(error)?;
    tauri::async_runtime::spawn_blocking(move || {
        inner
            .controls
            .request_dj(&account, prompt, ticket.cancelled.clone())
    })
    .await
    .map_err(|_| "DJ worker unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
async fn dj_voice(
    account: String,
    id: String,
    dialog: String,
    state: State<'_, Desktop>,
    app: tauri::AppHandle,
) -> std::result::Result<String, String> {
    let (capture, vocabulary) = {
        let snapshot = lock(&state.0.snapshot).map_err(error)?;
        crate::dj::requests::authorize(
            snapshot.profile.as_ref().map(|p| p.id.as_str()),
            snapshot.native_ready,
            &account,
        )
        .map_err(error)?;
        let vocabulary = crate::dj::voice::artist_vocabulary(
            snapshot
                .playback
                .item
                .iter()
                .flat_map(|track| &track.artists)
                .chain(&snapshot.details.artists)
                .chain(snapshot.tracks.iter().flat_map(|track| &track.artists))
                .map(|artist| artist.name.as_str()),
        );
        (
            state.0.dj_voice.reserve(id.clone()).map_err(error)?,
            vocabulary,
        )
    };
    tauri::async_runtime::spawn_blocking(move || {
        capture.transcribe_in_dialog(&vocabulary,&dialog,|progress| {
            let _ = app.emit(
                "lyssna-dj-voice",
                json!({"account":account,"id":id,"level":progress.level,"speech":progress.speech,"stage":progress.stage,"percent":progress.percent}),
            );
        })
    })
    .await
    .map_err(|_| "Voice worker unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
async fn dj_release_voice(dialog: String) -> std::result::Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || crate::dj::voice::release_model(&dialog))
        .await
        .map_err(|_| "Voice cleanup unavailable".to_owned())
}
#[tauri::command]
fn dj_cancel(id: String, state: State<'_, Desktop>) {
    state.0.dj_requests.cancel(&id);
    state.0.dj_voice.cancel(&id);
}
#[tauri::command]
fn prefetch_metadata(
    keys: Vec<String>,
    state: State<'_, Desktop>,
    app: tauri::AppHandle,
) -> std::result::Result<(), String> {
    let snapshot = lock(&state.0.snapshot).map_err(error)?;
    let account = snapshot
        .profile
        .as_ref()
        .map(|profile| profile.id.clone())
        .ok_or_else(|| "Sign in first".to_owned())?;
    if !snapshot.native_ready {
        return Ok(());
    }
    let mut seen = std::collections::HashSet::new();
    for key in keys
        .into_iter()
        .take(8)
        .filter(|key| valid_route(key) && (key.starts_with("artist:") || key.starts_with("album:")))
    {
        if seen.insert(key.clone()) {
            load_native_catalogue(state.0.clone(), app.clone(), account.clone(), key, None);
        }
    }
    Ok(())
}
#[tauri::command]
fn sign_in(client_id: String, state: State<'_, Desktop>) -> std::result::Result<(), String> {
    let result = || -> Result<()> {
        ensure!(
            client_id.is_empty() || config::valid_client_id(&client_id),
            "Client ID must contain 32 hexadecimal characters"
        );
        let mut snapshot = lock(&state.0.snapshot)?;
        if !client_id.is_empty() {
            snapshot.settings.client_id = client_id.clone();
        }
        snapshot.settings.save()?;
        snapshot.login_pending = true;
        snapshot.login_issue = None;
        state.0.restoring_spotify.store(false, Ordering::Release);
        // With other accounts saved here, the browser's one may not be wanted.
        crate::auth::PICK_ACCOUNT.store(
            !crate::native::saved_accounts().is_empty(),
            Ordering::Release,
        );
        let mut old = lock(&state.0.login_cancelled)?;
        old.store(true, Ordering::Relaxed);
        *old = Arc::new(AtomicBool::new(false));
        let command = if client_id.is_empty() {
            Command::NativeLogin {
                restoring: false,
                cancelled: old.clone(),
            }
        } else {
            Command::Login(client_id, old.clone())
        };
        state.0.commands.send(command)?;
        Ok(())
    };
    result().map_err(error)
}
/// Load a page the pointer is resting on, without navigating, so opening it
/// is instant. Results go to the frontend page cache only.
#[tauri::command]
fn prefetch_page(key: String, state: State<'_, Desktop>) -> std::result::Result<(), String> {
    let result = || -> Result<()> {
        ensure!(valid_route(&key), "Unknown page");
        ensure!(lock(&state.0.snapshot)?.profile.is_some(), "Sign in first");
        if !state
            .0
            .providers
            .is_connected(crate::providers::ProviderId::Spotify)
        {
            return Ok(());
        }
        state.0.commands.send(Command::PrefetchPage(key))?;
        Ok(())
    };
    result().map_err(error)
}

/// Resolve Canvas videos for tracks the user is about to play (hovered rows).
#[tauri::command]
fn prefetch_canvas(uris: Vec<String>, state: State<'_, Desktop>) {
    let uris: Vec<String> = uris
        .into_iter()
        .filter(|uri| uri.starts_with("spotify:track:") && uri.len() < 64)
        .take(8)
        .collect();
    if !uris.is_empty() {
        let _ = state.0.commands.send(Command::PrefetchCanvas(uris));
    }
}
#[tauri::command]
fn cancel_sign_in(app: tauri::AppHandle, state: State<'_, Desktop>) {
    if let Ok(cancelled) = state.0.login_cancelled.lock() {
        cancelled.store(true, Ordering::Relaxed);
    }
    if let Ok(mut snapshot) = state.0.snapshot.lock() {
        snapshot.login_pending = false;
    }
    let _ = app.emit("lyssna", json!({"type":"login_finished"}));
}
#[tauri::command]
fn retry_sign_in(state: State<'_, Desktop>) -> std::result::Result<(), String> {
    let result = || -> Result<()> {
        let mut snapshot = lock(&state.0.snapshot)?;
        ensure!(
            snapshot.profile.is_none() && !snapshot.login_pending,
            "Sign-in already active"
        );

        let mut cancelled = lock(&state.0.login_cancelled)?;
        cancelled.store(true, Ordering::Release);
        *cancelled = Arc::new(AtomicBool::new(false));
        state.0.commands.send(Command::NativeLogin {
            restoring: true,
            cancelled: cancelled.clone(),
        })?;
        snapshot.login_pending = true;
        snapshot.login_issue = None;
        state.0.restoring_spotify.store(true, Ordering::Release);
        Ok(())
    };
    result().map_err(error)
}
#[tauri::command]
fn saved_accounts() -> Vec<Profile> {
    crate::native::saved_accounts()
}
/// Closes the current account, keeping it signed in here, and signs in a
/// saved one (by ID) or opens the browser for a new one (no ID).
#[tauri::command]
fn switch_account(
    id: Option<String>,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    let result = || -> Result<()> {
        let mut snapshot = lock(&state.0.snapshot)?;
        ensure!(!snapshot.login_pending, "Sign-in already active");
        if let Some(id) = &id {
            ensure!(
                snapshot
                    .profile
                    .as_ref()
                    .is_none_or(|profile| &profile.id != id),
                "Already using this account"
            );
            let profile = crate::native::saved_accounts()
                .into_iter()
                .find(|account| &account.id == id)
                .context("That account is no longer signed in here")?;
            crate::native::set_active(&profile)?;
        }
        state.0.dj_requests.cancel_all();
        state.0.dj_voice.cancel_all();
        let mut cancelled = lock(&state.0.login_cancelled)?;
        cancelled.store(true, Ordering::Release);
        *cancelled = Arc::new(AtomicBool::new(false));
        crate::auth::PICK_ACCOUNT.store(id.is_none(), Ordering::Release);
        let restoring = id.is_some();
        state
            .0
            .commands
            .send(Command::SwitchAccount { restoring })?;
        state.0.commands.send(Command::NativeLogin {
            restoring,
            cancelled: cancelled.clone(),
        })?;
        snapshot.login_pending = true;
        snapshot.login_issue = None;
        state
            .0
            .restoring_spotify
            .store(restoring, Ordering::Release);
        Ok(())
    };
    result().map_err(error)
}
/// Forgets an account that isn't in use; its login leaves the credential store.
#[tauri::command]
fn remove_account(id: String, state: State<'_, Desktop>) -> std::result::Result<(), String> {
    let result = || -> Result<()> {
        ensure!(
            lock(&state.0.snapshot)?
                .profile
                .as_ref()
                .is_none_or(|profile| profile.id != id),
            "Log out to remove the account you're using"
        );
        crate::native::forget_credentials(&id)
    };
    result().map_err(error)
}
#[tauri::command]
async fn connect_provider(
    app: tauri::AppHandle,
    provider: crate::providers::ProviderId,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    let result = || -> Result<()> {
        match provider {
            crate::providers::ProviderId::Spotify => {
                let mut snapshot = lock(&state.0.snapshot)?;
                snapshot.login_pending = true;
                snapshot.login_issue = None;
                state.0.restoring_spotify.store(false, Ordering::Release);
                let mut old = lock(&state.0.login_cancelled)?;
                old.store(true, Ordering::Relaxed);
                *old = Arc::new(AtomicBool::new(false));
                let ps = state
                    .0
                    .providers
                    .set_connecting(crate::providers::ProviderId::Spotify);
                apply_providers_snapshot(&mut snapshot, ps, &app);
                state.0.commands.send(Command::NativeLogin {
                    restoring: false,
                    cancelled: old.clone(),
                })?;
            }
            crate::providers::ProviderId::YouTubeMusic => {
                state.0.restoring_ytm.store(false, Ordering::Release);
                let ps = state
                    .0
                    .providers
                    .set_connecting(crate::providers::ProviderId::YouTubeMusic);
                if let Ok(mut snapshot) = state.0.snapshot.lock() {
                    apply_providers_snapshot(&mut snapshot, ps, &app);
                }
                state.0.ytm_webview.show_login()?;
            }
        }
        Ok(())
    };
    result().map_err(error)
}

#[tauri::command]
async fn disconnect_provider(
    app: tauri::AppHandle,
    provider: crate::providers::ProviderId,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    let result = || -> Result<()> {
        match provider {
            crate::providers::ProviderId::Spotify => {
                state.0.dj_requests.cancel_all();
                state.0.dj_voice.cancel_all();
                if let Ok(cancelled) = state.0.login_cancelled.lock() {
                    cancelled.store(true, Ordering::Relaxed);
                }
                let _ = crate::offline_sync::forget_all();
                state.0.commands.send(Command::Logout)?;
            }
            crate::providers::ProviderId::YouTubeMusic => {
                state.0.ytm_webview.shutdown();
                let _ = crate::providers::ytm::webview::clear_ytm_data_dir();
                let ps = state
                    .0
                    .providers
                    .set_disconnected(crate::providers::ProviderId::YouTubeMusic);
                let mut snapshot = lock(&state.0.snapshot)?;
                snapshot.settings.ytm_connected = false;
                if snapshot.settings.preferred_provider
                    == Some(crate::providers::ProviderId::YouTubeMusic)
                {
                    snapshot.settings.preferred_provider = ps.preferred_provider;
                }
                let _ = snapshot.settings.save();
                let remaining = ps
                    .connected_providers
                    .iter()
                    .find(|s| s.is_connected())
                    .and_then(|s| s.profile.clone());
                apply_providers_snapshot(&mut snapshot, ps, &app);
                if snapshot
                    .profile
                    .as_ref()
                    .is_some_and(|p| p.provider == Some(crate::providers::ProviderId::YouTubeMusic))
                {
                    if let Some(other) = remaining {
                        snapshot.profile = Some(other.clone());
                        let _ = app.emit(
                            "lyssna",
                            json!({"type":"session","profile":other,"can_follow":snapshot.can_follow}),
                        );
                    } else {
                        snapshot.profile = None;
                        let _ = app.emit(
                            "lyssna",
                            json!({"type":"signed_out","switching":false,"restoring":false}),
                        );
                    }
                }
            }
        }
        Ok(())
    };
    result().map_err(error)
}

/// Connects the window to the hidden YouTube Music player's own video: the
/// offer and answer of a local WebRTC connection, passed through the bridge.
#[tauri::command]
async fn ytm_rtc_offer(
    sdp: String,
    mirror: Option<bool>,
    state: State<'_, Desktop>,
) -> std::result::Result<Value, String> {
    if sdp.len() > 64 * 1024 || !sdp.starts_with("v=0") {
        return Err("Invalid offer".into());
    }
    let bridge = state.0.ytm_bridge.clone();
    let args = json!({ "sdp": sdp, "mirror": mirror.unwrap_or(false) });
    let answer = tauri::async_runtime::spawn_blocking(move || {
        bridge.rpc("rtcOffer", args, Duration::from_secs(10))
    })
    .await
    .map_err(error)?
    .map_err(error)?;
    let sdp = answer
        .get("sdp")
        .and_then(Value::as_str)
        .filter(|sdp| sdp.starts_with("v=0"))
        .ok_or("No answer from YouTube Music")?;
    let mirrored = answer.get("mode").and_then(Value::as_str) == Some("mirror");
    let session = answer.get("session").and_then(Value::as_u64).unwrap_or(0);
    // A mirrored video plays from its own data in this window; only the
    // re-encoded fallback needs the hidden player painting.
    state.0.ytm_webview.keep_painting(!mirrored);
    Ok(json!({
        "sdp": sdp,
        "mode": if mirrored { "mirror" } else { "track" },
        "session": session,
    }))
}

#[tauri::command]
fn ytm_rtc_close(session: Option<u64>, state: State<'_, Desktop>) {
    let inner = state.0.clone();
    thread::spawn(move || {
        let closed = inner
            .ytm_bridge
            .rpc(
                "rtcClose",
                json!({ "session": session.unwrap_or(0) }),
                Duration::from_secs(2),
            )
            .ok()
            .and_then(|answer| answer.get("closed").and_then(Value::as_bool))
            .unwrap_or(true);
        if closed {
            inner.ytm_webview.keep_painting(false);
        }
    });
}

/// A YouTube Music song's music video. The signed-in player's answer counts
/// (it sees age-restricted videos), but the public lookup often answers first,
/// so for a song's audio track whichever finds one first wins. An upload's
/// public counterpart can be the audio track itself, so only the player is
/// asked about those.
fn ytm_counterpart(
    bridge: &crate::providers::ytm::YtmBridge,
    video_id: &str,
    public_too: bool,
) -> Option<String> {
    let (tx, rx) = mpsc::channel();
    {
        let tx = tx.clone();
        let bridge = bridge.clone();
        let id = video_id.to_owned();
        thread::spawn(move || {
            let found = bridge
                .rpc(
                    "getMusicVideo",
                    json!({ "videoId": id }),
                    Duration::from_secs(6),
                )
                .ok()
                .and_then(|d| d.get("videoId").and_then(Value::as_str).map(str::to_owned));
            let _ = tx.send(found);
        });
    }
    if public_too {
        let id = video_id.to_owned();
        thread::spawn(move || {
            let _ = tx.send(crate::providers::ytm::innertube::public_music_video_counterpart(&id));
        });
    } else {
        drop(tx);
    }
    rx.iter().flatten().next()
}

/// Streams the hidden YouTube Music player's picture while an embed refuses
/// the video, as YouTube does for age-restricted ones.
#[tauri::command]
fn ytm_video_frames(on: bool, state: State<'_, Desktop>) {
    let inner = state.0.clone();
    thread::spawn(move || {
        let _ = inner
            .ytm_bridge
            .rpc("streamVideo", json!({ "on": on }), Duration::from_secs(2));
    });
}

#[tauri::command]
fn set_preferred_provider(
    app: tauri::AppHandle,
    provider: crate::providers::ProviderId,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    let result = || -> Result<()> {
        let ps = state.0.providers.set_preferred(Some(provider));
        let mut snapshot = lock(&state.0.snapshot)?;
        snapshot.settings.preferred_provider = Some(provider);
        snapshot.settings.save()?;
        // The windows send back whole settings, so they need the new choice.
        let _ = app.emit(
            "lyssna",
            json!({"type":"settings","settings":&snapshot.settings}),
        );
        apply_providers_snapshot(&mut snapshot, ps, &app);
        Ok(())
    };
    result().map_err(error)
}

#[tauri::command]
fn release_ytm_ad(
    app: tauri::AppHandle,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    let inner = &state.0;
    if !inner
        .providers
        .is_connected(crate::providers::ProviderId::Spotify)
    {
        return Ok(());
    }
    let mut snapshot = lock(&inner.snapshot).map_err(error)?;
    if snapshot.playback.ad.is_none() && !inner.ytm_bridge.snapshot().ad_playing {
        return Ok(());
    }
    let _ = inner.ytm_bridge.send_command("stopAd", vec![]);
    if let Ok(mut coord) = inner.coordinator.lock() {
        coord.set_active_provider(Some(crate::providers::ProviderId::Spotify));
    }
    crate::audio::clear_external_meters();
    snapshot.playback.ad = None;
    snapshot.playback.is_playing = false;
    if snapshot
        .playback
        .item
        .as_ref()
        .is_some_and(|t| !t.uri.starts_with("spotify:"))
    {
        snapshot.playback.item = None;
        snapshot.playback.progress_ms = None;
        snapshot.playback.context = None;
    }
    snapshot.observed_at = now_ms();
    let _ = app.emit(
        "lyssna",
        json!({
            "type": "playback",
            "playback": snapshot.playback,
            "observed_at": snapshot.observed_at,
            "changed": true,
        }),
    );
    drop(snapshot);
    inner.commands.send(Command::Refresh).map_err(error)
}

#[tauri::command]
fn dismiss_default_provider_prompt(
    app: tauri::AppHandle,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    let result = || -> Result<()> {
        let ps = state.0.providers.dismiss_prompt();
        let mut snapshot = lock(&state.0.snapshot)?;
        apply_providers_snapshot(&mut snapshot, ps, &app);
        Ok(())
    };
    result().map_err(error)
}

#[tauri::command]
async fn sign_out(
    app: tauri::AppHandle,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    state.0.dj_requests.cancel_all();
    state.0.dj_voice.cancel_all();
    if let Ok(cancelled) = state.0.login_cancelled.lock() {
        cancelled.store(true, Ordering::Relaxed);
    }
    state.0.ytm_webview.shutdown();
    let _ = crate::providers::ytm::webview::clear_ytm_data_dir();
    if let Ok(mut ytm) = state.0.ytm_playlists.lock() {
        ytm.clear();
    }
    let ps = state
        .0
        .providers
        .set_disconnected(crate::providers::ProviderId::YouTubeMusic);
    if let Ok(mut snapshot) = state.0.snapshot.lock() {
        snapshot.settings.ytm_connected = false;
        let _ = snapshot.settings.save();
        snapshot.profile = None;
        snapshot.login_pending = false;
        apply_providers_snapshot(&mut snapshot, ps, &app);
    }
    if let Err(failure) = crate::offline_sync::forget_all() {
        crate::native::diagnostic(&format!("event downloads not removed: {failure:#}"));
    }
    let _ = app.emit("lyssna", json!({ "type": "signed_out" }));
    state.0.commands.send(Command::Logout).map_err(error)
}
fn valid_route(key: &str) -> bool {
    if [
        "home",
        "liked",
        "local",
        "queue",
        "recent",
        "whats-new",
        "browse",
    ]
    .contains(&key)
    {
        return true;
    }
    if let Some(id) = key.strip_prefix("browse:") {
        if let Some(raw) = id.strip_prefix("ytm:") {
            return !raw.is_empty()
                && raw.len() <= 128
                && raw.bytes().all(|byte| {
                    byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'=')
                });
        }
        return !id.is_empty()
            && id.len() <= 64
            && id.bytes().all(|byte| byte.is_ascii_alphanumeric());
    }
    if let Some(query) = key.strip_prefix("search:") {
        return !query.trim().is_empty() && query.len() <= 500;
    }
    // An artist page's shelf by its place on the page.
    if let Some((id, index)) = key
        .strip_prefix("artist-shelf:")
        .and_then(|rest| rest.rsplit_once(':'))
    {
        return crate::providers::valid_route_entity_id(id)
            && !index.is_empty()
            && index.len() <= 2
            && index.bytes().all(|byte| byte.is_ascii_digit());
    }
    [
        "album:",
        "artist:",
        "playlist:",
        "liked-artist:",
        "discography:",
    ]
    .into_iter()
    .any(|prefix| {
        key.strip_prefix(prefix)
            .is_some_and(crate::providers::valid_route_entity_id)
    })
}
#[tauri::command]
async fn motion_cover(
    uri: String,
    album_id: Option<String>,
    album_name: String,
    state: State<'_, Desktop>,
) -> std::result::Result<Option<crate::motion_cover::MotionCover>, String> {
    let valid_id = |id: &str| id.len() == 22 && id.bytes().all(|byte| byte.is_ascii_alphanumeric());
    if !uri.strip_prefix("spotify:track:").is_some_and(valid_id)
        || album_id.as_deref().is_some_and(|id| !valid_id(id))
        || album_name.len() > 400
    {
        return Err("Invalid track".into());
    }
    let inner = state.0.clone();
    let account = {
        let snapshot = lock(&inner.snapshot).map_err(error)?;
        if !snapshot.native_ready {
            return Err("Spotify is still connecting".into());
        }
        snapshot
            .profile
            .as_ref()
            .context("Sign in first")
            .map_err(error)?
            .id
            .clone()
    };
    let controls = inner.controls.scoped(&account).map_err(error)?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::motion_cover::resolve(&controls, &uri, album_id.as_deref(), &album_name)
    })
    .await
    .map_err(error)?
    .map_err(error)
}
fn selected_browse_provider(snapshot: &Snapshot) -> crate::providers::ProviderId {
    snapshot
        .settings
        .browse_provider
        .or(snapshot.settings.preferred_provider)
        .unwrap_or(crate::providers::ProviderId::Spotify)
}

fn home_matches_provider(
    page: &crate::home::HomePage,
    provider: crate::providers::ProviderId,
) -> bool {
    let Some(first) = page.sections.iter().flat_map(|s| s.items.iter()).next() else {
        return true;
    };
    let is_ytm = first.uri.starts_with("ytm:") || first.route.starts_with("ytm:");
    (provider == crate::providers::ProviderId::YouTubeMusic) == is_ytm
}

#[tauri::command]
async fn home(
    timezone: String,
    browse: Option<crate::providers::ProviderId>,
    app: tauri::AppHandle,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    let inner = state.0.clone();
    let (account, generation, has_spotify, has_ytm, only, save_cache) = {
        let mut snapshot = lock(&inner.snapshot).map_err(error)?;
        let account = snapshot
            .profile
            .as_ref()
            .context("Sign in first")
            .map_err(error)?
            .id
            .clone();
        let spotify_connected = inner
            .providers
            .is_connected(crate::providers::ProviderId::Spotify);
        let spotify_ready = spotify_connected && snapshot.native_ready;
        let has_ytm = inner
            .providers
            .is_connected(crate::providers::ProviderId::YouTubeMusic);
        let shown = selected_browse_provider(&snapshot);
        let target = browse.unwrap_or(shown);
        native::diagnostic(&format!(
            "home asked {target:?} (shown {shown:?}): spotify connected {spotify_connected}, ready {}, ytm {has_ytm}",
            snapshot.native_ready
        ));
        // Never substitute YouTube Music while Spotify is selected and still connecting.
        let (only, has_spotify, has_ytm) = if spotify_connected && has_ytm {
            match target {
                crate::providers::ProviderId::Spotify => {
                    if !spotify_ready {
                        native::diagnostic("home skipped: Spotify not ready");
                        return Ok(());
                    }
                    (Some(crate::providers::ProviderId::Spotify), true, false)
                }
                crate::providers::ProviderId::YouTubeMusic => (
                    Some(crate::providers::ProviderId::YouTubeMusic),
                    false,
                    true,
                ),
            }
        } else if let Some(requested) = browse {
            match requested {
                crate::providers::ProviderId::Spotify => {
                    if !spotify_ready {
                        native::diagnostic("home skipped: Spotify not ready");
                        return Ok(());
                    }
                    (Some(crate::providers::ProviderId::Spotify), true, false)
                }
                crate::providers::ProviderId::YouTubeMusic => {
                    if !has_ytm {
                        return Ok(());
                    }
                    (
                        Some(crate::providers::ProviderId::YouTubeMusic),
                        false,
                        true,
                    )
                }
            }
        } else if spotify_ready {
            (Some(crate::providers::ProviderId::Spotify), true, false)
        } else if has_ytm {
            (
                Some(crate::providers::ProviderId::YouTubeMusic),
                false,
                true,
            )
        } else {
            // The frontend retries Home when a provider becomes ready.
            return Ok(());
        };
        if timezone.len() > 100 || timezone.chars().any(char::is_control) {
            return Err("Invalid time zone".into());
        }
        snapshot.home_loading = true;
        snapshot.home_error.clear();
        (
            account,
            home_generation(&inner, only).fetch_add(1, Ordering::SeqCst) + 1,
            has_spotify,
            has_ytm,
            only,
            only == Some(shown),
        )
    };
    let _ = app.emit(
        "lyssna",
        json!({"type":"home_loading","account":account,"provider":only}),
    );
    let controls = if has_spotify {
        inner.controls.scoped(&account).ok()
    } else {
        None
    };
    let ytm_bridge = inner.ytm_bridge.clone();
    let preferred = inner.providers.effective_preferred();
    let acc_for_task = account.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut pages = Vec::new();
        let mut last_err = None;
        if let Some(controls) = controls {
            match controls.home(&timezone) {
                Ok(page) => pages.push((crate::providers::ProviderId::Spotify, page)),
                Err(err) => last_err = Some(err),
            }
        }
        if has_ytm {
            match crate::providers::ytm::innertube::home_feed(&ytm_bridge, &acc_for_task) {
                Ok(page) => pages.push((crate::providers::ProviderId::YouTubeMusic, page)),
                Err(err) => last_err = Some(err),
            }
        }
        if let Some(merged) =
            crate::providers::aggregate::merge_home_pages(pages, preferred, &acc_for_task)
        {
            if save_cache {
                crate::library_cache::save_home(&merged);
            }
            Ok(merged)
        } else {
            Err(last_err.unwrap_or_else(|| anyhow::anyhow!("Personalized Home unavailable")))
        }
    })
    .await;
    native::diagnostic(&format!(
        "home {only:?} finished: {}",
        match &result {
            Ok(Ok(page)) => format!("{} sections", page.sections.len()),
            Ok(Err(err)) => format!("error {err}"),
            Err(_) => "worker failed".into(),
        }
    ));
    let mut snapshot = lock(&inner.snapshot).map_err(error)?;
    if home_generation(&inner, only).load(Ordering::SeqCst) != generation
        || snapshot.profile.as_ref().map(|profile| &profile.id) != Some(&account)
    {
        return Ok(());
    }
    snapshot.home_loading = false;
    match result {
        Ok(Ok(page)) if page.account == account => {
            let shown = snapshot
                .settings
                .browse_provider
                .or(snapshot.settings.preferred_provider)
                .unwrap_or(crate::providers::ProviderId::Spotify);
            if only.is_none_or(|provider| provider == shown) {
                snapshot.home = Some(page.clone());
            }
            let _ = app.emit("lyssna", json!({"type":"home","page":page,"provider":only}));
        }
        _ => {
            snapshot.home_error = "Personalized Home could not load. Try refreshing.".into();
            let _ = app.emit(
                "lyssna",
                json!({"type":"home_error","account":account,"message":snapshot.home_error,"provider":only}),
            );
        }
    }
    Ok(())
}

fn home_generation(
    inner: &Inner,
    only: Option<crate::providers::ProviderId>,
) -> &std::sync::atomic::AtomicU64 {
    if only == Some(crate::providers::ProviderId::YouTubeMusic) {
        &inner.home_generation_ytm
    } else {
        &inner.home_generation
    }
}
#[tauri::command]
fn browse(
    key: String,
    generation: u64,
    offset: usize,
    browse: Option<crate::providers::ProviderId>,
    state: State<'_, Desktop>,
    app: tauri::AppHandle,
) -> std::result::Result<(), String> {
    let result = || -> Result<()> {
        ensure!(valid_route(&key), "Unknown page");
        ensure!(offset <= 100_000, "Page offset too large");
        let mut snapshot = lock(&state.0.snapshot)?;
        ensure!(snapshot.profile.is_some(), "Sign in first");
        if offset > 0 && (snapshot.loading || offset != snapshot.tracks.len()) {
            return Ok(());
        }
        if offset == 0 {
            if let Ok(mut asked) = ASKED.lock() {
                *asked = Some((generation, Instant::now()));
            }
            snapshot.route = key.clone();
            snapshot.generation = generation;
            snapshot.tracks.clear();
            snapshot.search_playlists.clear();
            snapshot.search_artists.clear();
            snapshot.search_albums.clear();
            snapshot.search_top_results.clear();
            snapshot.search_users.clear();
            snapshot.search_playlists_loading = key.starts_with("search:");
            snapshot.search_playlists_error.clear();
            snapshot.browse_info = snapshot
                .profile
                .as_ref()
                .and_then(|profile| crate::library_cache::info(&profile.id, &key));
            if let Some(info) = snapshot.browse_info.as_ref() {
                let _ = app.emit(
                    "lyssna",
                    json!({"type":"browse_info","generation":generation,"info":info}),
                );
                if info
                    .overview
                    .as_ref()
                    .is_some_and(|overview| !overview.details_loaded)
                {
                    state.0.commands.send(Command::ArtistTracks {
                        account: snapshot
                            .profile
                            .as_ref()
                            .context("Sign in first")?
                            .id
                            .clone(),
                        generation,
                        info: Box::new(info.clone()),
                    })?;
                }
            }
            snapshot.settings.last_view = key.clone();
            snapshot.settings.save()?;
        }
        ensure!(
            snapshot.route == key && snapshot.generation == generation,
            "Page changed"
        );
        snapshot.loading = true;
        // These pages load their own content.
        if key == "home"
            || key == "whats-new"
            || key == "browse"
            || key.starts_with("browse:")
            || key.starts_with("discography:")
            || key.starts_with("artist-shelf:")
        {
            snapshot.loading = false;
            snapshot.more = false;
            return Ok(());
        }
        // Route YouTube Music playlists, albums, and artists directly to InnerTube.
        if let Some((kind, raw_id)) = key
            .strip_prefix("playlist:")
            .and_then(crate::providers::strip_ytm_id)
            .map(|id| ("playlist", id.to_owned()))
            .or_else(|| {
                key.strip_prefix("album:")
                    .and_then(crate::providers::strip_ytm_id)
                    .map(|id| ("album", id.to_owned()))
            })
            .or_else(|| {
                key.strip_prefix("artist:")
                    .and_then(crate::providers::strip_ytm_id)
                    .map(|id| ("artist", id.to_owned()))
            })
        {
            // Continuation batches for YTM playlists stream automatically from the offset==0
            // loader; never fall through to Spotify for `offset > 0` scroll events.
            if offset > 0 {
                snapshot.loading = false;
                return Ok(());
            }
            let inner = state.0.clone();
            let app = app.clone();
            let route_key = key.clone();
            thread::spawn(move || {
                if kind == "playlist" {
                    let report_failure = |err: anyhow::Error| {
                        if let Ok(mut snap) = inner.snapshot.lock()
                            && snap.generation == generation
                        {
                            snap.loading = false;
                            let _ = app.emit(
                                "lyssna",
                                json!({ "type": "tracks_failed", "generation": generation, "message": err.to_string() }),
                            );
                        }
                    };
                    match wait_for_ytm_playlist_session(&inner, generation) {
                        Ok(true) => {}
                        Ok(false) => return,
                        Err(error) => {
                            report_failure(error);
                            return;
                        }
                    }
                    let streamed = crate::providers::ytm::innertube::browse_playlist_streaming(
                        &inner.ytm_bridge,
                        &raw_id,
                        |maybe_info, batch, plays, has_more| {
                            let Ok(mut snap) = inner.snapshot.lock() else {
                                return false;
                            };
                            if snap.generation != generation || snap.route != route_key {
                                return false;
                            }
                            if let Some(info) = maybe_info {
                                if let Some(account) = snap.profile.as_ref().map(|p| p.id.clone()) {
                                    crate::library_cache::save_info(&account, info.clone());
                                }
                                snap.browse_info = Some(info.clone());
                                snap.tracks = batch.clone();
                                snap.loading = false;
                                snap.more = has_more;
                                let _ = app.emit(
                                    "lyssna",
                                    json!({ "type": "browse_info", "generation": generation, "info": info }),
                                );
                                let _ = app.emit(
                                    "lyssna",
                                    json!({
                                        "type": "tracks",
                                        "key": route_key,
                                        "generation": generation,
                                        "offset": 0,
                                        "tracks": batch,
                                        "more": has_more,
                                    }),
                                );
                            } else {
                                let batch_offset = snap.tracks.len();
                                snap.tracks.extend(batch.iter().cloned());
                                let loaded_len = snap.tracks.len();
                                snap.more = has_more;
                                if let Some(info) = snap.browse_info.as_mut()
                                    && let Some(details) = info.playlist.as_mut()
                                    && (!has_more
                                        || details.total_tracks.is_none_or(|t| loaded_len > t))
                                {
                                    details.total_tracks = Some(loaded_len);
                                    let updated = info.clone();
                                    let _ = app.emit(
                                        "lyssna",
                                        json!({ "type": "browse_info", "generation": generation, "info": updated }),
                                    );
                                }
                                let _ = app.emit(
                                    "lyssna",
                                    json!({
                                        "type": "tracks",
                                        "key": route_key,
                                        "generation": generation,
                                        "offset": batch_offset,
                                        "tracks": batch,
                                        "more": has_more,
                                    }),
                                );
                            }
                            drop(snap);
                            emit_ytm_play_facts(&app, &plays);
                            true
                        },
                    );
                    if let Err(err) = streamed {
                        report_failure(err);
                    }
                    return;
                }
                let loaded = match kind {
                    "album" => crate::providers::ytm::innertube::album_page_with_saved(
                        &inner.ytm_bridge,
                        &raw_id,
                    ),
                    _ => crate::providers::ytm::innertube::artist_page_with_subscribed(
                        &inner.ytm_bridge,
                        &raw_id,
                    ),
                };
                match loaded {
                    Ok((info, tracks, in_library)) => {
                        let mut plays = std::collections::HashMap::new();
                        if let Some(details) = info.album_details.as_ref() {
                            plays.extend(details.streams.iter().map(|(k, &v)| (k.clone(), v)));
                        }
                        if let Some(overview) = info.overview.as_ref() {
                            for pop in &overview.popular {
                                if let Some(count) = pop.streams {
                                    plays.insert(pop.track.uri.clone(), count);
                                }
                            }
                        }
                        let page_uri = info
                            .artist
                            .as_ref()
                            .map(|a| a.uri.clone())
                            .or_else(|| info.album.as_ref().map(|a| a.uri.clone()));
                        if let Ok(mut snap) = inner.snapshot.lock() {
                            if snap.generation != generation || snap.route != route_key {
                                return;
                            }
                            if let Some(account) = snap.profile.as_ref().map(|p| p.id.clone()) {
                                crate::library_cache::save_info(&account, info.clone());
                            }
                            snap.browse_info = Some(info.clone());
                            snap.tracks = tracks.clone();
                            snap.loading = false;
                            snap.more = false;
                            let _ = app.emit(
                                "lyssna",
                                json!({ "type": "browse_info", "generation": generation, "info": info }),
                            );
                            let _ = app.emit(
                                "lyssna",
                                json!({
                                    "type": "tracks",
                                    "key": route_key,
                                    "generation": generation,
                                    "offset": 0,
                                    "tracks": tracks,
                                    "more": false,
                                }),
                            );
                        }
                        if let (Some(uri), Some(saved)) = (page_uri, in_library)
                            && !uri.is_empty()
                        {
                            let _ = app.emit(
                                "lyssna",
                                json!({ "type": "saved", "uri": uri, "saved": saved }),
                            );
                        }
                        emit_ytm_play_facts(&app, &plays);
                    }
                    Err(err) => {
                        if let Ok(mut snap) = inner.snapshot.lock()
                            && snap.generation == generation
                        {
                            snap.loading = false;
                            let _ = app.emit(
                                "lyssna",
                                json!({ "type": "tracks_failed", "generation": generation, "message": err.to_string() }),
                            );
                        }
                    }
                }
            });
            return Ok(());
        }
        // Queue page when only YouTube Music is connected: serve the active YTM queue directly.
        if offset == 0
            && key == "queue"
            && !state
                .0
                .providers
                .is_connected(crate::providers::ProviderId::Spotify)
            && state
                .0
                .providers
                .is_connected(crate::providers::ProviderId::YouTubeMusic)
        {
            let tracks = snapshot.details.queue.clone();
            snapshot.tracks = tracks.clone();
            snapshot.loading = false;
            snapshot.more = false;
            let _ = app.emit(
                "lyssna",
                json!({
                    "type": "tracks",
                    "key": "queue",
                    "generation": generation,
                    "offset": 0,
                    "tracks": tracks,
                    "more": false,
                }),
            );
            return Ok(());
        }
        // Unified Recently Played across Spotify + YouTube Music (or YTM-only).
        if offset == 0 && key == "recent" {
            let has_spotify = state
                .0
                .providers
                .is_connected(crate::providers::ProviderId::Spotify);
            let has_ytm = state
                .0
                .providers
                .is_connected(crate::providers::ProviderId::YouTubeMusic);
            if has_ytm {
                let inner = state.0.clone();
                let app = app.clone();
                thread::spawn(move || {
                    let local_recent: Vec<Track> = inner
                        .ytm_recent
                        .lock()
                        .map(|q| q.iter().cloned().collect())
                        .unwrap_or_default();
                    match crate::providers::ytm::innertube::history_tracks(&inner.ytm_bridge) {
                        Ok(tracks) => {
                            let combined = merge_ytm_recent_with_history(local_recent, tracks);
                            apply_merged_recent(
                                &inner,
                                &app,
                                generation,
                                crate::providers::ProviderId::YouTubeMusic,
                                combined,
                                false,
                            );
                        }
                        Err(err) if !local_recent.is_empty() => {
                            log::warn!(
                                "YouTube Music history failed, using session recents: {err:#}"
                            );
                            apply_merged_recent(
                                &inner,
                                &app,
                                generation,
                                crate::providers::ProviderId::YouTubeMusic,
                                local_recent,
                                false,
                            );
                        }
                        Err(err) if !has_spotify => {
                            if let Ok(mut snap) = inner.snapshot.lock()
                                && snap.generation == generation
                            {
                                snap.loading = false;
                                let _ = app.emit(
                                    "lyssna",
                                    json!({ "type": "tracks_failed", "generation": generation, "message": err.to_string() }),
                                );
                            }
                        }
                        Err(err) => {
                            log::warn!("YouTube Music history failed: {err:#}");
                        }
                    }
                });
            }
            if !has_spotify {
                return Ok(());
            }
        }
        // Aggregated Search across Spotify + YouTube Music (or YTM-only).
        if offset == 0
            && let Some(query) = key.strip_prefix("search:")
        {
            let has_spotify = state
                .0
                .providers
                .is_connected(crate::providers::ProviderId::Spotify);
            let has_ytm = state
                .0
                .providers
                .is_connected(crate::providers::ProviderId::YouTubeMusic);
            if has_ytm {
                let inner = state.0.clone();
                let app = app.clone();
                let q = query.to_owned();
                let route_key = key.clone();
                thread::spawn(move || {
                    match crate::providers::ytm::innertube::search_catalogue_with_plays(
                        &inner.ytm_bridge,
                        &q,
                    ) {
                        Ok((results, plays)) => {
                            apply_merged_search(
                                &inner,
                                &app,
                                generation,
                                &route_key,
                                crate::providers::ProviderId::YouTubeMusic,
                                results,
                                String::new(),
                            );
                            emit_ytm_play_facts(&app, &plays);
                        }
                        Err(err) if !has_spotify => {
                            apply_merged_search(
                                &inner,
                                &app,
                                generation,
                                &route_key,
                                crate::providers::ProviderId::YouTubeMusic,
                                crate::search::SearchResults::default(),
                                format!("YouTube Music search failed: {err}"),
                            );
                        }
                        Err(err) => {
                            log::warn!("YouTube Music search failed while Spotify active: {err:#}");
                        }
                    }
                });
            }
            if !has_spotify {
                return Ok(());
            }
        }
        // Liked Songs follows the selected browse service when both are connected.
        if key == "liked" {
            let has_spotify = state
                .0
                .providers
                .is_connected(crate::providers::ProviderId::Spotify);
            let has_ytm = state
                .0
                .providers
                .is_connected(crate::providers::ProviderId::YouTubeMusic);
            let target = browse.unwrap_or_else(|| selected_browse_provider(&snapshot));
            let use_ytm =
                has_ytm && (!has_spotify || target == crate::providers::ProviderId::YouTubeMusic);
            if use_ytm {
                if offset > 0 {
                    snapshot.loading = false;
                    return Ok(());
                }
                let inner = state.0.clone();
                let app = app.clone();
                thread::spawn(move || {
                    let streamed = crate::providers::ytm::innertube::browse_liked_streaming(
                        &inner.ytm_bridge,
                        |maybe_info, batch, plays, has_more| {
                            let saved_map: std::collections::HashMap<String, bool> =
                                batch.iter().map(|t| (t.uri.clone(), true)).collect();
                            let Ok(mut snap) = inner.snapshot.lock() else {
                                return false;
                            };
                            if snap.generation != generation || snap.route != "liked" {
                                return false;
                            }
                            let batch_offset = if maybe_info.is_some() {
                                snap.tracks = batch.clone();
                                snap.loading = false;
                                0
                            } else {
                                let off = snap.tracks.len();
                                snap.tracks.extend(batch.iter().cloned());
                                off
                            };
                            snap.more = has_more;
                            let _ = app.emit(
                                "lyssna",
                                json!({
                                    "type": "tracks",
                                    "key": "liked",
                                    "generation": generation,
                                    "offset": batch_offset,
                                    "tracks": batch,
                                    "more": has_more,
                                }),
                            );
                            drop(snap);
                            if !saved_map.is_empty() {
                                let _ = app.emit(
                                    "lyssna",
                                    json!({ "type": "saved_many", "items": saved_map }),
                                );
                            }
                            emit_ytm_play_facts(&app, &plays);
                            true
                        },
                    );
                    if let Err(err) = streamed
                        && let Ok(mut snap) = inner.snapshot.lock()
                        && snap.generation == generation
                    {
                        snap.loading = false;
                        let _ = app.emit(
                            "lyssna",
                            json!({ "type": "tracks_failed", "generation": generation, "message": err.to_string() }),
                        );
                    }
                });
                return Ok(());
            }
        }
        if offset == 0
            && (key.starts_with("album:")
                || key.starts_with("artist:")
                || key.starts_with("playlist:"))
        {
            if snapshot.native_ready && (key.starts_with("artist:") || key.starts_with("album:")) {
                let account = snapshot
                    .profile
                    .as_ref()
                    .context("Sign in first")?
                    .id
                    .clone();
                load_native_catalogue(
                    state.0.clone(),
                    app.clone(),
                    account,
                    key.clone(),
                    Some(generation),
                );
            }
            if !snapshot.native_ready || key.starts_with("playlist:") {
                state.0.commands.send(Command::BrowseInfo {
                    key: key.clone(),
                    generation,
                })?;
            }
        }
        state.0.commands.send(Command::Tracks {
            key,
            generation,
            offset,
        })?;
        Ok(())
    };
    result().map_err(error)
}
/// The interface's click-to-screen time for a list, for the local
/// diagnostics log. Only the kind of page is written.
#[tauri::command]
fn page_shown(kind: String, songs: usize, ms: u64) {
    crate::native::diagnostic(&format!(
        "browse shown {} {songs} songs {ms}ms after clicking",
        page_kind(&kind)
    ));
}
/// When the open page asked for its songs, by generation, to log how long
/// they took to come back.
static ASKED: Mutex<Option<(u64, Instant)>> = Mutex::new(None);

/// Page kinds for start timing; never the page's ID or search text.
fn page_kind(route: &str) -> &'static str {
    match route.split_once(':').map_or(route, |(kind, _)| kind) {
        "search" => "search",
        "playlist" => "playlist",
        "album" => "album",
        "artist" => "artist",
        "liked" | "liked-artist" => "liked",
        "local" => "local",
        "recent" => "recent",
        "queue" => "queue",
        "home" => "home",
        _ => "other",
    }
}

/// Append one click-to-audio time to a small local diagnostics log.
fn record_start_time(kind: &str, elapsed: Duration) {
    use std::io::Write;
    if !crate::diagnostic_log::kept() {
        return;
    }
    let Ok(dir) = crate::config::data_dir().map(|dir| dir.join("diagnostics")) else {
        return;
    };
    let path = dir.join("start-times.log");
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    if std::fs::metadata(&path).is_ok_and(|meta| meta.len() > 64 * 1024) {
        let _ = std::fs::remove_file(&path);
    }
    let when = time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_default();
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        let _ = writeln!(file, "{when} {kind} {}ms", elapsed.as_millis());
    }
}

/// Most songs a locally played context carries; Spotify caps playlists at
/// 10,000.
const LISTED_CONTEXT_LIMIT: usize = 10_000;

/// Playing a page's context on this computer uses the songs the page already
/// loaded, under that context, instead of waiting for Spotify to resolve it.
fn local_load(action: PlayerAction, tracks: &[Track]) -> Result<PlayerAction> {
    if matches!(&action,PlayerAction::PlayContext{context,..} if context==crate::home::DJ_URI) {
        return Ok(action);
    }
    if let PlayerAction::PlayContext { context, offset } = &action {
        let uris: Vec<_> = tracks
            .iter()
            .filter(|track| (!track.is_local || track.on_disk) && !track.unavailable)
            .map(|track| track.uri.clone())
            .take(LISTED_CONTEXT_LIMIT)
            .collect();
        ensure!(!uris.is_empty(), "Wait for the playlist tracks to load");
        let index = offset.as_ref().map_or(Ok(0), |uri| {
            uris.iter()
                .position(|track| track == uri)
                .context("Selected track is not loaded")
        })?;
        return Ok(PlayerAction::PlayUris {
            uris,
            offset: index,
            context: Some(context.clone()),
        });
    }
    Ok(action)
}

/// The context a `play_uris` request names when its songs are Liked Songs.
const LIKED_SONGS: &str = "liked";

/// Name the collection for Connect without replacing the displayed queue.
/// The interface supplies every playable row in its current sort/filter order.
fn liked_from_collection(action: PlayerAction, context: Option<&str>, user: &str) -> PlayerAction {
    match action {
        PlayerAction::PlayUris { uris, offset, .. } if context == Some(LIKED_SONGS) => {
            PlayerAction::PlayUris {
                uris,
                offset,
                context: Some(format!("spotify:user:{user}:collection")),
            }
        }
        action => action,
    }
}

thread_local! {
    /// Set while a local control client's own request runs through `player`.
    static LOCAL_CONTROL: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}
/// `player` for a local control client, whose own songs keep its quiet output.
fn player_for_local_control(
    app: tauri::AppHandle,
    request: PlayerRequest,
    target: Option<String>,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    LOCAL_CONTROL.set(true);
    let result = player(app, request, target, state);
    LOCAL_CONTROL.set(false);
    result
}
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PlayerRequest {
    command: String,
    uri: Option<String>,
    uris: Option<Vec<String>>,
    context: Option<String>,
    offset: Option<usize>,
    position_ms: Option<u64>,
    volume: Option<u8>,
    enabled: Option<bool>,
    repeat: Option<String>,
    track: Option<Track>,
}
fn validate_queue_uri(uri: &str) -> Result<()> {
    if crate::providers::strip_ytm_track_uri(uri).is_some() {
        return Ok(());
    }
    native::queue_uri(uri).map(|_| ())
}

impl PlayerRequest {
    fn action(&self) -> Result<PlayerAction> {
        Ok(match self.command.as_str() {
            "play" => match (&self.uri, self.position_ms) {
                (Some(uri), Some(position)) => {
                    ensure!(
                        uri.starts_with("spotify:track:") || uri.starts_with("ytm:track:"),
                        "Invalid track URI"
                    );
                    validate_queue_uri(uri)?;
                    crate::resume::restore_action(uri, &[], position)
                }
                _ => PlayerAction::Play(self.uri.clone()),
            },
            "dj" => PlayerAction::PlayContext {
                context: crate::home::DJ_URI.into(),
                offset: None,
            },
            "play_home" => {
                let context = self.context.clone().context("Playback context missing")?;
                let route = crate::home::route(&context).context("Invalid music context")?;
                if route.starts_with("track:") {
                    PlayerAction::Play(Some(context))
                } else {
                    ensure!(route != "liked", "Open Liked Songs first");
                    // A song picked from a release's list starts there.
                    let offset = self.uri.clone();
                    if let Some(uri) = &offset {
                        validate_queue_uri(uri)?;
                    }
                    PlayerAction::PlayContext { context, offset }
                }
            }
            "radio" => {
                let context = self.context.clone().context("Playback context missing")?;
                ensure!(
                    ["ytm:artist:", "ytm:album:", "ytm:playlist:"]
                        .iter()
                        .filter_map(|kind| context.strip_prefix(kind))
                        .any(crate::providers::is_valid_ytm_entity_id),
                    "Only YouTube Music artists, albums and playlists have a radio"
                );
                PlayerAction::PlayContext {
                    context,
                    offset: None,
                }
            }
            "pause" => PlayerAction::Pause,
            "next" => PlayerAction::Next,
            "skip_to" => {
                let uri = self.uri.clone().context("Track URI missing")?;
                validate_queue_uri(&uri)?;
                PlayerAction::SkipTo(uri)
            }
            "previous" => PlayerAction::Previous,
            "play_context" => PlayerAction::PlayContext {
                context: self.context.clone().context("Playback context missing")?,
                offset: self.uri.clone(),
            },
            "play_uris" => {
                let uris = self.uris.clone().context("Track list missing")?;
                ensure!(
                    !uris.is_empty() && uris.len() <= LISTED_CONTEXT_LIMIT,
                    "Choose between 1 and 10000 tracks"
                );
                let offset = self.offset.unwrap_or(0);
                ensure!(offset < uris.len(), "Track offset out of range");
                let context = self.context.as_ref().filter(|value| *value != LIKED_SONGS);
                if let Some(context) = context {
                    ensure!(
                        crate::home::route(context).is_some_and(|route| {
                            route.starts_with("playlist:") || route.starts_with("album:")
                        }),
                        "Invalid listed playback context"
                    );
                }
                PlayerAction::PlayUris {
                    uris,
                    offset,
                    context: context.cloned(),
                }
            }
            "seek" => PlayerAction::Seek(self.position_ms.context("Seek position missing")?),
            "volume" => PlayerAction::Volume(self.volume.context("Volume missing")?.min(100)),
            "shuffle" => PlayerAction::Shuffle(self.enabled.context("Shuffle state missing")?),
            "repeat" => {
                let repeat = self.repeat.clone().context("Repeat state missing")?;
                ensure!(
                    ["off", "context", "track"].contains(&repeat.as_str()),
                    "Invalid repeat state"
                );
                PlayerAction::Repeat(repeat)
            }
            "enqueue" => {
                let uri = self.uri.clone().context("Track URI missing")?;
                validate_queue_uri(&uri)?;
                PlayerAction::Enqueue(uri)
            }
            "play_next" => {
                let uri = self.uri.clone().context("Track URI missing")?;
                validate_queue_uri(&uri)?;
                PlayerAction::PlayNext(uri)
            }
            "remove_from_queue" => {
                let uri = self.uri.clone().context("Track URI missing")?;
                validate_queue_uri(&uri)?;
                PlayerAction::RemoveFromQueue(uri)
            }
            "clear_queue" => PlayerAction::ClearQueue,
            "transfer" => PlayerAction::Transfer(self.uri.clone().context("Device missing")?),
            _ => anyhow::bail!("Unknown playback command"),
        })
    }
}
#[tauri::command]
fn player(
    app: tauri::AppHandle,
    request: PlayerRequest,
    target: Option<String>,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    if !matches!(request.command.as_str(), "volume" | "shuffle" | "repeat") {
        state.0.dj_requests.cancel_all();
    }
    let result = || -> Result<()> {
        let mut snapshot = lock(&state.0.snapshot)?;
        ensure!(snapshot.profile.is_some(), "Sign in first");
        if request.command == "skip_ad" {
            let inner = state.0.clone();
            thread::spawn(move || {
                if let Ok(point) =
                    inner
                        .ytm_bridge
                        .rpc("getSkipAdPoint", json!({}), Duration::from_secs(2))
                    && let (Some(x), Some(y)) = (
                        point.get("x").and_then(Value::as_f64),
                        point.get("y").and_then(Value::as_f64),
                    )
                {
                    inner.ytm_webview.click_at(x, y);
                }
                let _ = inner.ytm_bridge.send_command("skipAd", vec![]);
            });
            return Ok(());
        }
        if request.command == "dj"
            && !state
                .0
                .providers
                .is_connected(crate::providers::ProviderId::Spotify)
        {
            anyhow::bail!("Connect Spotify in Settings to use Spotify DJ.");
        }
        let mut action = request.action()?;
        if let PlayerAction::Volume(volume) = action {
            crate::video_audio::set_volume(volume);
        }
        // Skipping can itself change repeat, so reports count again.
        if !matches!(
            action,
            PlayerAction::Volume(_) | PlayerAction::Shuffle(_) | PlayerAction::Repeat(_)
        ) {
            *lock(&state.0.chosen_modes)? = ChosenModes::default();
        }
        if state
            .0
            .live_video_id
            .lock()
            .ok()
            .is_some_and(|l| l.is_some())
        {
            match action {
                PlayerAction::Pause => {
                    let _ = state.0.ytm_bridge.send_command("pause", vec![]);
                    return Ok(());
                }
                PlayerAction::Play(None) => {
                    let _ = state.0.ytm_bridge.send_command("play", vec![]);
                    return Ok(());
                }
                PlayerAction::Seek(position_ms) => {
                    let _ = state
                        .0
                        .ytm_bridge
                        .send_command("seekTo", vec![json!(position_ms as f64 / 1000.0)]);
                    if let Ok(live) = state.0.live_video_id.lock()
                        && let Some(ref vid) = *live
                    {
                        let snap = state.0.ytm_bridge.snapshot();
                        let dur_ms = snap
                            .video
                            .as_ref()
                            .map(|v| (v.length_seconds.max(0.0) * 1000.0).round() as u64)
                            .unwrap_or(0);
                        let playing = snap.state.is_playing();
                        let _ = app.emit(
                            "lyssna",
                            json!({
                                "type": "video_audio",
                                "video_id": vid,
                                "playing": playing,
                                "position_ms": position_ms,
                                "duration_ms": dur_ms,
                                "observed_at": now_ms(),
                                "seeked": true,
                            }),
                        );
                    }
                    return Ok(());
                }
                PlayerAction::Volume(vol) => {
                    let v = vol.min(100);
                    let _ = state.0.ytm_bridge.send_command("setVolume", vec![json!(v)]);
                    let _ = state
                        .0
                        .ytm_bridge
                        .send_command(if v > 0 { "unmute" } else { "mute" }, vec![]);
                    snapshot.settings.volume_percent = v;
                    snapshot.playback.device.volume_percent = Some(v);
                    crate::soloist_link::remember_volume(v);
                    let _ = snapshot.settings.save();
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "playback",
                            "playback": snapshot.playback,
                            "observed_at": snapshot.observed_at,
                            "changed": false,
                        }),
                    );
                    return Ok(());
                }
                PlayerAction::Shuffle(_) | PlayerAction::Repeat(_) => {}
                _ => {
                    if let Ok(mut live) = state.0.live_video_id.lock() {
                        *live = None;
                    }
                    let _ = state.0.ytm_bridge.send_command("pause", vec![]);
                    if let Ok(output) = state.0.controls.audio_buffer() {
                        output.set_temporary_volume(None);
                    }
                }
            }
        }
        if state.0.video_audio.is_active() {
            match action {
                PlayerAction::Pause => {
                    state.0.video_audio.set_playing(false);
                    return Ok(());
                }
                PlayerAction::Play(None) => {
                    state.0.video_audio.set_playing(true);
                    return Ok(());
                }
                PlayerAction::Seek(position_ms) => {
                    state.0.video_audio.seek(position_ms);
                    return Ok(());
                }
                PlayerAction::Volume(_) | PlayerAction::Shuffle(_) | PlayerAction::Repeat(_) => {}
                _ => {
                    state.0.video_audio.stop();
                    if let Ok(output) = state.0.controls.audio_buffer() {
                        output.set_temporary_volume(None);
                    }
                }
            }
        }
        // If the user hits Play on a restored YTM track before `ytm-engine` has loaded any video,
        // start that track (with its saved playlist context if available) instead of sending a
        // no-op `playVideo()` to an empty player.
        if matches!(action, PlayerAction::Play(None))
            && state.0.ytm_bridge.snapshot().video.is_none()
            && let Some(track) = snapshot.playback.item.as_ref()
            && track.uri.starts_with("ytm:track:")
        {
            action = if let Some(ctx) = snapshot
                .playback
                .context
                .as_ref()
                .filter(|c| c.starts_with("ytm:playlist:"))
            {
                PlayerAction::PlayContext {
                    context: ctx.clone(),
                    offset: Some(track.uri.clone()),
                }
            } else {
                PlayerAction::Play(Some(track.uri.clone()))
            };
        }
        if request.command == "radio"
            && let PlayerAction::PlayContext { context, .. } = action
        {
            let inner = state.0.clone();
            thread::spawn(move || {
                let started =
                    crate::providers::ytm::innertube::context_radio(&inner.ytm_bridge, &context)
                        .and_then(|(playlist, video)| {
                            let planned = lock(&inner.coordinator)?.play_radio(playlist, video);
                            execute_ytm_plan_commands(&inner, &planned)
                        });
                if let Err(err) = started {
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": format!("Couldn't start the radio: {err}"),
                            "error": true,
                        }),
                    );
                }
            });
            return Ok(());
        }
        // Resolve bare YTM album/artist context plays (`play_home`) into track URIs
        // because YTM's `watchEndpoint` takes a videoId/playlistId rather than `MPREb_`/`UC` browseIds.
        if let PlayerAction::PlayContext {
            ref context,
            ref offset,
        } = action
            && context.starts_with("ytm:album:")
            && let Some(offset_uri) = offset.as_deref()
            && !snapshot.tracks.is_empty()
            && let Some(idx) = snapshot.tracks.iter().position(|t| t.uri == offset_uri)
        {
            action = PlayerAction::PlayUris {
                uris: snapshot.tracks.iter().map(|t| t.uri.clone()).collect(),
                offset: idx,
                context: Some(context.clone()),
            };
        }
        if let PlayerAction::PlayContext {
            ref context,
            offset: None,
        } = action
            && (context.starts_with("ytm:album:") || context.starts_with("ytm:artist:"))
        {
            let ctx = context.clone();
            let inner = state.0.clone();
            let app = app.clone();
            thread::spawn(move || {
                let tracks = if let Some(raw) = ctx.strip_prefix("ytm:album:") {
                    crate::providers::ytm::innertube::album_page(&inner.ytm_bridge, raw)
                        .map(|(_, tracks)| tracks)
                } else if let Some(raw) = ctx.strip_prefix("ytm:artist:") {
                    crate::providers::ytm::innertube::artist_page(&inner.ytm_bridge, raw)
                        .map(|(_, tracks)| tracks)
                } else {
                    return;
                };
                if let Ok(tracks) = tracks {
                    let uris: Vec<String> = tracks.iter().map(|t| t.uri.clone()).collect();
                    if uris.is_empty() {
                        return;
                    }
                    let play_action = PlayerAction::PlayUris {
                        uris,
                        offset: 0,
                        context: Some(ctx),
                    };
                    if let Ok(mut coord) = inner.coordinator.lock() {
                        let planned = coord.plan_action(&play_action, None);
                        drop(coord);
                        let _ = execute_ytm_plan_commands(&inner, &planned);
                        sync_mixed_queue_details(&inner, &app, &tracks);
                    }
                }
            });
            return Ok(());
        }
        // Coordinate cross-provider handoff & mixed-provider queues cleanly before
        // Spotify-specific playback guards run.
        let current_uri = snapshot
            .playback
            .item
            .as_ref()
            .map(|track| track.uri.clone());
        let planned = {
            let mut coord = lock(&state.0.coordinator)?;
            if current_uri
                .as_deref()
                .is_some_and(|u| u.starts_with("spotify:"))
                && coord.active_provider() == Some(crate::providers::ProviderId::YouTubeMusic)
                && !state.0.ytm_bridge.snapshot().state.is_playing()
            {
                coord.set_active_provider(Some(crate::providers::ProviderId::Spotify));
            }
            coord.plan_action(&action, current_uri.as_deref())
        };
        let has_ytm_cmd = planned
            .iter()
            .any(|c| matches!(c, crate::playback_coordinator::ProviderCommand::Ytm(_)));
        let mixed_handled = planned.is_empty()
            && lock(&state.0.coordinator)?.is_mixed_queue_active()
            && matches!(
                action,
                PlayerAction::Enqueue(_)
                    | PlayerAction::PlayNext(_)
                    | PlayerAction::RemoveFromQueue(_)
                    | PlayerAction::ClearQueue
            );
        let queued_notice = match action {
            PlayerAction::Enqueue(_) => Some("Added to queue"),
            PlayerAction::PlayNext(_) => Some("Playing next"),
            _ => None,
        };
        if (mixed_handled || has_ytm_cmd)
            && let Some(message) = queued_notice
        {
            let _ = app.emit(
                "lyssna",
                json!({"type":"notice","message":message,"error":false}),
            );
        }
        if mixed_handled {
            sync_mixed_queue_in_snapshot(&state.0, &mut snapshot, &app, &[]);
            return Ok(());
        }
        // Spotify can only add to the end of its queue.
        if !has_ytm_cmd && let PlayerAction::PlayNext(uri) = action {
            action = PlayerAction::Enqueue(uri);
        }
        if has_ytm_cmd {
            // Execute handoff (pausing Spotify if active) + YTM transport command.
            execute_ytm_plan_commands(&state.0, &planned)?;
            sync_mixed_queue_in_snapshot(&state.0, &mut snapshot, &app, &[]);
            match action {
                PlayerAction::Play(None) => {
                    snapshot.playback.is_playing = true;
                    snapshot.observed_at = now_ms();
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "playback",
                            "playback": snapshot.playback,
                            "observed_at": snapshot.observed_at,
                            "changed": false,
                        }),
                    );
                }
                PlayerAction::Pause => {
                    snapshot.playback.is_playing = false;
                    snapshot.observed_at = now_ms();
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "playback",
                            "playback": snapshot.playback,
                            "observed_at": snapshot.observed_at,
                            "changed": false,
                        }),
                    );
                }
                PlayerAction::Seek(position_ms) => {
                    snapshot.playback.progress_ms = Some(position_ms);
                    snapshot.observed_at = now_ms();
                    if let Some(track) = snapshot.playback.item.as_ref() {
                        let _ = app.emit(
                            "lyssna",
                            json!({
                                "type": "native_position",
                                "uri": track.uri,
                                "position_ms": position_ms,
                                "observed_at": snapshot.observed_at,
                                "playing": snapshot.playback.is_playing,
                                "seeked": true,
                            }),
                        );
                    }
                }
                PlayerAction::Volume(vol) => {
                    snapshot.settings.volume_percent = vol.min(100);
                    snapshot.playback.device.volume_percent = Some(vol.min(100));
                    crate::soloist_link::remember_volume(vol);
                    let _ = snapshot.settings.save();
                }
                // The window shows the new mode at once, so the next press of
                // the button moves on from it rather than asking for it again.
                PlayerAction::Repeat(ref mode) => {
                    snapshot.settings.repeat = mode.clone();
                    snapshot.playback.repeat_state = mode.clone();
                    let _ = snapshot.settings.save();
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "playback",
                            "playback": snapshot.playback,
                            "observed_at": snapshot.observed_at,
                            "changed": false,
                        }),
                    );
                }
                PlayerAction::Shuffle(enabled) => {
                    snapshot.settings.shuffle = enabled;
                    snapshot.playback.shuffle_state = enabled;
                    let _ = snapshot.settings.save();
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "playback",
                            "playback": snapshot.playback,
                            "observed_at": snapshot.observed_at,
                            "changed": false,
                        }),
                    );
                }
                _ => {}
            }
            return Ok(());
        }
        // When Spotify is disconnected and YouTube Music is connected, resolve any
        // Spotify track URI (e.g. from cached views or cross-service links) to its
        // YouTube Music equivalent instead of failing with a Spotify sign-in error.
        let has_spotify = state
            .0
            .providers
            .is_connected(crate::providers::ProviderId::Spotify);
        let has_ytm = state
            .0
            .providers
            .is_connected(crate::providers::ProviderId::YouTubeMusic);
        if !has_spotify && has_ytm {
            let requested_sp_uri = match &action {
                PlayerAction::Play(Some(uri)) if uri.starts_with("spotify:track:") => {
                    Some(uri.clone())
                }
                PlayerAction::Resume { uris, offset, .. } => uris
                    .get(*offset)
                    .filter(|u| u.starts_with("spotify:track:"))
                    .cloned(),
                PlayerAction::PlayUris { uris, offset, .. } => uris
                    .get(*offset)
                    .filter(|u| u.starts_with("spotify:track:"))
                    .cloned(),
                PlayerAction::PlayContext {
                    offset: Some(uri), ..
                } if uri.starts_with("spotify:track:") => Some(uri.clone()),
                _ => None,
            };
            let requested_sp_context = match &action {
                PlayerAction::PlayContext {
                    context,
                    offset: None,
                } if context.starts_with("spotify:") => Some(context.clone()),
                _ => None,
            };
            let candidate_query = if let Some(ref sp_uri) = requested_sp_uri {
                let candidate = request
                    .track
                    .clone()
                    .filter(|t| !t.name.trim().is_empty())
                    .or_else(|| {
                        snapshot
                            .tracks
                            .iter()
                            .chain(snapshot.playback.item.iter())
                            .chain(snapshot.details.queue.iter())
                            .find(|t| t.uri == *sp_uri)
                            .cloned()
                    });
                candidate
                    .map(|sp_track| {
                        format!(
                            "{} {}",
                            sp_track.name,
                            sp_track
                                .artists
                                .first()
                                .map(|a| a.name.as_str())
                                .unwrap_or_default()
                        )
                        .trim()
                        .to_owned()
                    })
                    .filter(|q| !q.is_empty())
            } else if requested_sp_context.is_some() {
                snapshot
                    .browse_info
                    .as_ref()
                    .map(|info| {
                        let artist = info
                            .album
                            .as_ref()
                            .and_then(|a| a.artists.first())
                            .map(|a| a.name.as_str())
                            .unwrap_or_default();
                        format!("{} {artist}", info.title).trim().to_owned()
                    })
                    .filter(|q| !q.is_empty())
            } else {
                None
            };
            if requested_sp_uri.is_some() || candidate_query.is_some() {
                let sp_uri_fallback = requested_sp_uri.clone();
                let inner = state.0.clone();
                let app = app.clone();
                thread::spawn(move || {
                    let query = candidate_query.or_else(|| {
                        let sp_id = sp_uri_fallback
                            .as_deref()
                            .and_then(|u| u.strip_prefix("spotify:track:"))?;
                        // Public unauthenticated Spotify oEmbed fallback for bare Spotify track URIs.
                        let client = crate::auth::http_client().ok()?;
                        let resp: serde_json::Value = client
                            .get("https://open.spotify.com/oembed")
                            .query(&[("url", format!("https://open.spotify.com/track/{sp_id}"))])
                            .timeout(std::time::Duration::from_secs(5))
                            .send()
                            .ok()?
                            .json()
                            .ok()?;
                        resp.get("title")
                            .and_then(serde_json::Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_owned)
                    });
                    let matched = query.and_then(|q| {
                        crate::providers::ytm::innertube::search_catalogue(&inner.ytm_bridge, &q)
                            .ok()
                            .and_then(|res| res.tracks.into_iter().next())
                    });
                    if let Some(ytm_track) = matched {
                        let play_action = PlayerAction::Play(Some(ytm_track.uri));
                        if let Ok(mut coord) = inner.coordinator.lock() {
                            let planned = coord.plan_action(&play_action, None);
                            drop(coord);
                            let _ = execute_ytm_plan_commands(&inner, &planned);
                        }
                    } else {
                        let _ = app.emit("lyssna", json!({ "type": "play_failed" }));
                        let _ = app.emit(
                            "lyssna",
                            json!({
                                "type": "notice",
                                "message": "No YouTube Music match found for that song.",
                                "error": true,
                            }),
                        );
                    }
                });
                return Ok(());
            }
            anyhow::bail!("Connect Spotify in Settings to use this Spotify-only action.");
        }
        // If switching back to Spotify from YouTube Music, pause YTM first and continue
        // down the native Spotify playback path.
        for cmd in &planned {
            if matches!(
                cmd,
                crate::playback_coordinator::ProviderCommand::PauseProvider(
                    crate::providers::ProviderId::YouTubeMusic
                )
            ) {
                let _ = crate::playback_coordinator::execute_ytm_command(
                    &state.0.ytm_bridge,
                    &crate::playback_coordinator::YtmCommand::Pause,
                );
            }
        }
        if let Some(crate::playback_coordinator::ProviderCommand::Spotify(rewritten)) = planned
            .into_iter()
            .find(|c| matches!(c, crate::playback_coordinator::ProviderCommand::Spotify(_)))
        {
            action = rewritten;
        }
        // A song picked here outranks a local client's silent playback.
        if !LOCAL_CONTROL.get()
            && matches!(
                action,
                PlayerAction::Play(Some(_))
                    | PlayerAction::Resume { .. }
                    | PlayerAction::PlayContext { .. }
                    | PlayerAction::PlayUris { .. }
                    | PlayerAction::Next
                    | PlayerAction::Previous
                    | PlayerAction::SkipTo(_)
            )
            && state
                .0
                .controls
                .audio_buffer()
                .is_ok_and(|output| output.clear_temporary_volume())
        {
            native::diagnostic("a song picked in Lyssna ended a local client's quiet playback");
        }
        // Before Spotify signs in at startup, YouTube Music stands in as the
        // only device and can stay picked; a Spotify song is never on it.
        let target = target.filter(|id| {
            id != YTM_DEVICE
                || !state
                    .0
                    .providers
                    .is_connected(crate::providers::ProviderId::Spotify)
                || snapshot
                    .playback
                    .item
                    .as_ref()
                    .is_none_or(|track| track.uri.starts_with("ytm:"))
        });
        let native_context = matches!(request.command.as_str(), "dj" | "play_home");
        let local = plays_locally(
            &request.command,
            target.as_deref(),
            lock(&state.0.native_id)?.as_deref(),
            &snapshot.playback.device,
        ) || earlier_session_of_this_computer(
            target.as_deref(),
            &state.0.controls.devices().unwrap_or_default(),
            &native::device_name(),
        );
        // With Soloist on, Soloist is this computer's player. Spotify can
        // show Soloist active, under another name, while Soloist itself
        // still reports idle; the Web API refuses it either way.
        let soloist_id = lock(&state.0.soloist_device)?.clone();
        let shown_is_soloist = snapshot.playback.device.name == crate::soloist::DEVICE_NAME;
        let on_soloist = snapshot.settings.soloist
            && (soloist_for(
                &request.command,
                target.as_deref(),
                soloist_id.as_deref(),
                snapshot.playback.device.id.as_deref(),
            ) || (request.command != "transfer"
                && shown_is_soloist
                && target
                    .as_deref()
                    .is_none_or(|id| snapshot.playback.device.id.as_deref() == Some(id))));
        let native_busy =
            snapshot.playback.device.name == native::device_name() && state.0.controls.has_track();
        // Spotify Free has no Connect device of its own; Soloist plays all.
        let free = FREE_ACCOUNT.load(Ordering::Acquire);
        ensure!(!free || snapshot.settings.soloist, native::FREE_PLAYBACK);
        let soloist = free
            || snapshot.settings.soloist
                && routes_to_soloist(&request.command, local || on_soloist, native_busy);
        let resume_from = snapshot.playback.item.as_ref().map(|track| {
            (
                track.uri.clone(),
                snapshot.playback.progress_ms.unwrap_or(0),
            )
        });
        // Lyssna's own player remembers these from its queue events;
        // Soloist sends none.
        if soloist && let Some(profile) = snapshot.profile.as_ref() {
            crate::resume::remember_queue(&profile.id, &action);
        }
        // An idle Soloist after a restart carries on through the saved
        // playlist or list from the saved position, as Lyssna's own
        // player does.
        if soloist
            && matches!(action, PlayerAction::Play(None))
            && !lock(&state.0.soloist_link)?
                .as_ref()
                .is_some_and(|link| link.active() && link.loaded())
            && let Some(profile) = snapshot.profile.as_ref()
            && let Some((uri, position)) = resume_from.as_ref()
            && let Some(saved) = crate::resume::load(&profile.id)
            && saved.track.uri == *uri
        {
            action = crate::resume::in_context(
                &profile.id,
                crate::resume::restore_action(uri, &saved.queue, *position),
                false,
            );
        }
        // After a restart the saved song is only shown, not loaded, and the
        // player drops seeks until it plays. Play resumes from the shown
        // position, so moving that is the seek.
        if let PlayerAction::Seek(position) = action
            && (local || on_soloist)
            && !state.0.controls.has_track()
            && !lock(&state.0.soloist_link)?
                .as_ref()
                .is_some_and(|link| link.active() && link.loaded())
            && let Some(track) = snapshot.playback.item.as_ref()
        {
            snapshot.playback.progress_ms = Some(position.min(track.duration_ms));
            snapshot.playback.is_playing = false;
            snapshot.observed_at = now_ms();
            let _ = app.emit(
                "lyssna",
                json!({
                    "type": "playback",
                    "playback": snapshot.playback,
                    "observed_at": snapshot.observed_at,
                    "changed": false,
                }),
            );
            return Ok(());
        }
        // Explicit lists (including filtered playlists) use an empty context
        // over Connect. Soloist accepts that request but drops playback.
        let soloist_list = if soloist && !free && lock(&state.0.jam_commands)?.is_none() {
            crate::soloist_link::ListStart::for_action(&action)
        } else {
            None
        };
        if let Some(start) = soloist_list {
            let context = match &action {
                PlayerAction::PlayUris { context, .. } => context.clone().or_else(|| {
                    (request.context.as_deref() == Some(LIKED_SONGS))
                        .then(|| snapshot.profile.as_ref())
                        .flatten()
                        .map(|profile| format!("spotify:user:{}:collection", profile.id))
                }),
                PlayerAction::Resume { context, .. } => context.clone(),
                _ => None,
            };
            let listed = match &action {
                PlayerAction::PlayUris { uris, offset, .. } => {
                    crate::native_remote::soloist_listed_play(uris, *offset, context.as_deref(), 0)
                }
                PlayerAction::Resume {
                    uris,
                    offset,
                    position_ms,
                    ..
                } => crate::native_remote::soloist_listed_play(
                    uris,
                    *offset,
                    context.as_deref(),
                    *position_ms,
                ),
                _ => None,
            };
            let device = lock(&state.0.soloist_device)?.clone().or_else(|| {
                shown_is_soloist
                    .then(|| snapshot.playback.device.id.clone())
                    .flatten()
            });
            if let (Some(command), Some(device)) = (listed, device) {
                native::diagnostic(&format!(
                    "starting {} in its list through Connect",
                    start.uri()
                ));
                let controls = state.0.controls.clone();
                let events = state.0.events_in.clone();
                std::thread::spawn(move || {
                    if let Err(error) = controls.remote_command(command, &device) {
                        native::diagnostic(&format!("listed start failed: {error}"));
                        let _ = events.send(Event::Error(error.to_string()));
                    }
                });
                return Ok(());
            }
            native::diagnostic(&format!("starting only {} through Connect", start.uri()));
            action = start.connect_fallback();
        }
        if soloist
            && lock(&state.0.soloist_link)?.as_ref().is_some_and(|link| {
                if free && link.live() {
                    match &action {
                        PlayerAction::Play(None) if !(link.active() && link.loaded()) => {
                            resume_from
                                .as_ref()
                                .is_some_and(|(uri, position)| link.resume(uri, *position))
                        }
                        PlayerAction::Transfer(_) => link.activate(),
                        _ => link.send(&action) || link.start_free(&action),
                    }
                } else if link.active() && link.loaded() || on_soloist && link.live() {
                    link.send(&action)
                } else if matches!(action, PlayerAction::Play(None))
                    && let Some((uri, position)) = resume_from.as_ref()
                {
                    // An idle Soloist has nothing to resume; Spotify refuses
                    // a bare Play with "Permission denied". It takes over the
                    // account's last playback first, queue and all.
                    link.resume(uri, *position)
                } else {
                    false
                }
            })
        {
            if let PlayerAction::Volume(volume) = action {
                snapshot.settings.volume_percent = volume;
                snapshot.playback.device.volume_percent = Some(volume);
                crate::soloist_link::remember_volume(volume);
                save_volume_soon(&state.0);
                let _ = app.emit(
                    "lyssna",
                    json!({
                        "type": "playback",
                        "playback": snapshot.playback,
                        "observed_at": snapshot.observed_at,
                        "changed": false,
                    }),
                );
            }
            show_modes(&app, &state.0, &mut snapshot, &action)?;
            if matches!(action, PlayerAction::Enqueue(_)) {
                let _ = app.emit(
                    "lyssna",
                    json!({"type":"notice","message":"Added to queue","error":false}),
                );
            }
            return Ok(());
        }
        let (local, target) = if soloist {
            let status = lock(&state.0.soloist)?
                .as_ref()
                .map(|supervisor| supervisor.status());
            let id = lock(&state.0.soloist_device)?
                .clone()
                .or_else(|| {
                    shown_is_soloist
                        .then(|| snapshot.playback.device.id.clone())
                        .flatten()
                })
                .with_context(|| soloist_not_ready(status.as_ref()))?;
            if matches!(action, PlayerAction::Transfer(_)) {
                action = PlayerAction::Transfer(id.clone());
            }
            (false, Some(id))
        } else {
            (local, target)
        };
        if request.command != "volume" {
            native::diagnostic(&format!(
                "click {}: {}",
                request.command,
                if local {
                    format!(
                        "this computer, audio {}",
                        native::status_label(
                            state
                                .0
                                .controls
                                .connection_event(
                                    snapshot.profile.as_ref().map(|profile| profile.id.as_str())
                                )
                                .as_ref()
                        )
                    )
                } else {
                    format!(
                        "other device {:?} (shown device {:?})",
                        target.as_deref().unwrap_or("none"),
                        snapshot.playback.device.name
                    )
                }
            ));
        }
        if local && let Some(profile) = snapshot.profile.as_ref() {
            action = liked_from_collection(action, request.context.as_deref(), &profile.id);
        }
        // In a Jam that asks for them, commands go to the Jam, which passes
        // them on to everyone in it, this computer included, as Spotify's
        // apps do. Played here alone, no one else would hear them.
        if request.command != "dj"
            && let Some(jam) = lock(&state.0.jam_commands)?.clone()
            && let Some(command) = crate::native_remote::jam_command(&action)
        {
            drop(snapshot);
            let inner = state.0.clone();
            tauri::async_runtime::spawn_blocking(move || {
                send_to_jam(&app, &inner, &jam, &command, action);
            });
            return Ok(());
        }
        // After Spotify's app took playback from here, Play takes it back
        // with Spotify's own queue and place, as its device picker would.
        // Restoring Lyssna's saved list instead lost the queue and stopped
        // at the end of the song.
        if local
            && matches!(action, PlayerAction::Play(None))
            && !state.0.controls.has_track()
            && let Some(item) = snapshot.playback.item.as_ref()
            && state.0.controls.playing_elsewhere().as_deref() == Some(item.uri.as_str())
        {
            native::diagnostic("play takes the session back from Spotify's app");
            state.0.commands.send(Command::Player {
                action: PlayerAction::Transfer("native".into()),
                device: None,
            })?;
            state.0.commands.send(Command::Player {
                action: PlayerAction::Play(None),
                device: Some("native".into()),
            })?;
            return Ok(());
        }
        if local
            && matches!(action, PlayerAction::Play(None))
            && !state.0.controls.has_track()
            && snapshot.playback.item.is_none()
        {
            if let Some(saved) = snapshot
                .profile
                .as_ref()
                .and_then(|profile| crate::resume::load(&profile.id))
            {
                restore_playback(&mut snapshot, saved);
            } else if let Some(track) = snapshot
                .tracks
                .iter()
                .find(|track| !track.is_local)
                .cloned()
            {
                snapshot.playback.item = Some(track);
                snapshot.playback.progress_ms = Some(0);
            } else {
                anyhow::bail!("Choose a song to start playback");
            }
        }
        if local
            && !state.0.controls.has_track()
            && let (Some(profile), Some(track)) =
                (snapshot.profile.as_ref(), snapshot.playback.item.as_ref())
            && let Some(restored) = crate::resume::restore_dj_action(
                &profile.id,
                &track.uri,
                snapshot.playback.progress_ms.unwrap_or_default(),
                &action,
            )
        {
            action = restored;
        }
        // A song that played to its end is stopped, not paused, so the
        // player cannot resume it; Play loads it again from the start.
        let finished = snapshot.playback.finished();
        if local
            && matches!(action, PlayerAction::Play(None))
            && (!state.0.controls.has_track() || finished)
            && let Some(track) = snapshot.playback.item.as_ref()
        {
            let queue = snapshot
                .profile
                .as_ref()
                .map(|profile| crate::resume::queue(&profile.id))
                .filter(|queue| !queue.is_empty())
                .unwrap_or_else(|| {
                    snapshot
                        .tracks
                        .iter()
                        .filter(|item| !item.is_local)
                        .take(100)
                        .map(|item| item.uri.clone())
                        .collect()
                });
            action = crate::resume::restore_action(
                &track.uri,
                &queue,
                if finished {
                    0
                } else {
                    snapshot.playback.progress_ms.unwrap_or_default()
                },
            );
            if let Some(profile) = snapshot.profile.as_ref() {
                action = crate::resume::in_context(&profile.id, action, !finished);
            }
        }
        // Skipping to a queued song needs it coming up on this computer.
        // Otherwise, as after a restart, start the saved queue at it, or play
        // the song alone.
        if local
            && let PlayerAction::SkipTo(uri) = &action
            && !(state.0.controls.has_track() && state.0.controls.coming_up(uri))
        {
            let uri = uri.clone();
            let saved = snapshot
                .profile
                .as_ref()
                .map(|profile| crate::resume::queue(&profile.id))
                .unwrap_or_default();
            action = match saved.iter().position(|item| *item == uri) {
                Some(offset) => PlayerAction::PlayUris {
                    uris: saved,
                    offset,
                    context: None,
                },
                None => PlayerAction::Play(Some(uri)),
            };
        }
        // After a restart the player shows the saved song without loading it;
        // skipping starts the saved queue one song on or back.
        if local
            && matches!(action, PlayerAction::Next | PlayerAction::Previous)
            && !state.0.controls.has_track()
        {
            if snapshot.playback.item.is_none()
                && let Some(saved) = snapshot
                    .profile
                    .as_ref()
                    .and_then(|profile| crate::resume::load(&profile.id))
            {
                restore_playback(&mut snapshot, saved);
            }
            let track = snapshot
                .playback
                .item
                .clone()
                .context("Choose a song to start playback")?;
            let queue = snapshot
                .profile
                .as_ref()
                .map(|profile| crate::resume::queue(&profile.id))
                .filter(|queue| queue.contains(&track.uri))
                .unwrap_or_else(|| {
                    snapshot
                        .tracks
                        .iter()
                        .filter(|item| !item.is_local)
                        .take(100)
                        .map(|item| item.uri.clone())
                        .collect()
                });
            action = crate::resume::skip_action(
                &track.uri,
                &queue,
                snapshot.playback.progress_ms.unwrap_or_default(),
                matches!(action, PlayerAction::Next),
            )
            .context(if matches!(action, PlayerAction::Next) {
                "No next song in the saved queue"
            } else {
                "No previous song in the saved queue"
            })?;
            if let Some(profile) = snapshot.profile.as_ref() {
                action = crate::resume::in_context(&profile.id, action, true);
            }
        }
        if local && action.supports_native() {
            if matches!(action, PlayerAction::Enqueue(_)) {
                ensure!(
                    state.0.controls.has_track(),
                    "Play a song on this computer before adding to its queue."
                );
            }
            if matches!(
                action,
                PlayerAction::Next | PlayerAction::SkipTo(_) | PlayerAction::Previous
            ) {
                *lock(&state.0.pending_track)? = None;
            }
            if !native_context {
                action = local_load(action, &snapshot.tracks)?;
            }
            if let Some(NativeEvent::Ready(id)) = state
                .0
                .controls
                .connection_event(snapshot.profile.as_ref().map(|profile| profile.id.as_str()))
            {
                snapshot.native_ready = true;
                snapshot.native_status = ready_status(&id);
                *lock(&state.0.native_id)? = Some(id);
                state.0.controls.send(action.clone()).map_err(|_| {
                    anyhow::anyhow!(
                        "Native audio disconnected. Reconnect native audio in Settings."
                    )
                })?;
                if matches!(action, PlayerAction::Enqueue(_)) {
                    let _ = app.emit(
                        "lyssna",
                        json!({"type":"notice","message":"Added to queue","error":false}),
                    );
                    return Ok(());
                }
                let _ = app.emit(
                    "lyssna",
                    json!({"type":"native","ready":true,"status":snapshot.native_status}),
                );
            } else if matches!(action, PlayerAction::Pause) {
                *lock(&state.0.queued_native)? = None;
                *lock(&state.0.resume_on_ready)? = None;
                if state.0.controls.pause_carried() {
                    snapshot.playback = playback_now(&snapshot);
                    snapshot.playback.is_playing = false;
                    snapshot.observed_at = now_ms();
                    let _ = app.emit(
                        "lyssna",
                        json!({"type":"playback","playback":snapshot.playback,"observed_at":snapshot.observed_at,"changed":false}),
                    );
                }
                return Ok(());
            } else {
                if matches!(
                    state.0.controls.connection_event(
                        snapshot.profile.as_ref().map(|profile| profile.id.as_str())
                    ),
                    Some(NativeEvent::Error(_)) | None
                ) {
                    state.0.commands.send(Command::EnsureAudio)?;
                }
                ensure!(
                    matches!(
                        action,
                        PlayerAction::Play(_)
                            | PlayerAction::Resume { .. }
                            | PlayerAction::PlayUris { .. }
                            | PlayerAction::PlayContext { .. }
                            | PlayerAction::RestoreDJ { .. }
                    ),
                    "Native audio is connecting. Try again when ready."
                );
                *lock(&state.0.queued_native)? = Some((action.clone(), Instant::now()));
            }
            if let Some(profile) = snapshot.profile.as_ref() {
                crate::resume::remember_queue(&profile.id, &action);
            }
            if let Some(track) = request.track {
                if let Ok(mut pending) = state.0.pending_track.lock() {
                    *pending = Some((track.uri.clone(), Instant::now()));
                }
                if let Ok(mut timing) = state.0.start_timing.lock() {
                    *timing = Some((
                        track.uri.clone(),
                        Instant::now(),
                        page_kind(&snapshot.route),
                    ));
                }
                snapshot.playback.item = Some(track.clone());
                snapshot.playback.progress_ms = Some(0);
                snapshot.playback.is_playing = false;
                snapshot.lyrics = None;
                snapshot.canvas_url = None;
                snapshot.lyric_error.clear();
                snapshot.details = PlayingDetails::default();
                snapshot.observed_at = now_ms();
                let _ = state.0.commands.send(Command::FetchLyrics(track.clone()));
                let _ = state.0.commands.send(Command::PlayingDetails(track));
            }
            snapshot.playback.device.name = native::device_name();
            snapshot.playback.device.id = lock(&state.0.native_id)?.clone();
            snapshot.playback.device.is_active = true;
            if let Ok(mut last) = state.0.last_native.lock() {
                *last = Some(Instant::now());
            }
            return Ok(());
        }
        let device = if local {
            lock(&state.0.native_id)?.clone()
        } else {
            target
        };
        if soloist && let PlayerAction::Volume(volume) = action {
            snapshot.settings.volume_percent = volume;
            snapshot.playback.device.volume_percent = Some(volume);
            save_volume_soon(&state.0);
            let _ = app.emit(
                "lyssna",
                json!({
                    "type": "playback",
                    "playback": snapshot.playback,
                    "observed_at": snapshot.observed_at,
                    "changed": false,
                }),
            );
        }
        show_modes(&app, &state.0, &mut snapshot, &action)?;
        state.0.commands.send(Command::Player { action, device })?;
        Ok(())
    };
    result().map_err(error)
}
/// Shuffle and repeat just picked here for another player, kept over its
/// reports from before it took the change.
#[derive(Default)]
struct ChosenModes {
    shuffle: Option<(bool, Instant)>,
    repeat: Option<(String, Instant)>,
}

impl ChosenModes {
    const HOLD: Duration = Duration::from_secs(3);

    fn choose(&mut self, action: &PlayerAction) -> bool {
        match action {
            PlayerAction::Shuffle(enabled) => self.shuffle = Some((*enabled, Instant::now())),
            PlayerAction::Repeat(mode) => self.repeat = Some((mode.clone(), Instant::now())),
            _ => return false,
        }
        true
    }

    fn hold(&mut self, playback: &mut crate::model::Playback) {
        self.shuffle.take_if(|(_, at)| at.elapsed() >= Self::HOLD);
        self.repeat.take_if(|(_, at)| at.elapsed() >= Self::HOLD);
        if let Some((shuffle, _)) = &self.shuffle {
            playback.shuffle_state = *shuffle;
        }
        if let Some((repeat, _)) = &self.repeat {
            playback.repeat_state.clone_from(repeat);
        }
    }
}

/// Shows a shuffle or repeat press at once. Soloist reports neither until
/// its song, position or play state next changes.
fn show_modes(
    app: &tauri::AppHandle,
    inner: &Inner,
    snapshot: &mut Snapshot,
    action: &PlayerAction,
) -> Result<()> {
    let mut chosen = lock(&inner.chosen_modes)?;
    if chosen.choose(action) {
        chosen.hold(&mut snapshot.playback);
        let _ = app.emit(
            "lyssna",
            json!({
                "type": "playback",
                "playback": snapshot.playback,
                "observed_at": snapshot.observed_at,
                "changed": false,
            }),
        );
    }
    Ok(())
}
/// Sends a playback command to the Jam. Refused, or with the Jam gone, it
/// plays on this computer instead.
fn send_to_jam(
    app: &tauri::AppHandle,
    inner: &Inner,
    jam: &str,
    command: &serde_json::Value,
    action: PlayerAction,
) {
    let endpoint = command["endpoint"].as_str().unwrap_or_default();
    let sent = inner
        .controls
        .run(async |session| crate::jam::redirect(session, jam, command).await);
    crate::native::diagnostic(&format!(
        "jam command {endpoint}: {}",
        match &sent {
            Ok(true) => "sent".to_owned(),
            Ok(false) => "the Jam has ended".to_owned(),
            Err(error) => format!("{error}"),
        }
    ));
    if matches!(sent, Ok(true)) {
        return;
    }
    if matches!(sent, Ok(false))
        && let Ok(mut current) = inner.jam_commands.lock()
        && current.as_deref() == Some(jam)
    {
        *current = None;
    }
    let message = if inner.controls.send(action).is_ok() {
        "The Jam didn't take that, so it played only here."
    } else {
        "The Jam didn't take that. Try again."
    };
    let _ = app.emit(
        "lyssna",
        json!({"type":"notice","message":message,"error":true}),
    );
}
/// Runs `work` again on the new connection when Spotify closed the one it
/// started on.
fn on_session<T>(
    controls: &NativeControls,
    work: impl Fn(&librespot_core::Session) -> Result<T>,
) -> Result<T> {
    let session = controls.session()?;
    match work(&session) {
        Err(_) if session.is_invalid() => work(&controls.session()?),
        done => done,
    }
}
#[tauri::command]
async fn track_waveform(
    uri: String,
    buckets: usize,
    audio_id: Option<u32>,
    state: State<'_, Desktop>,
) -> std::result::Result<Vec<u8>, String> {
    if let Some(id) = audio_id {
        let pcm = state.0.creator_files.pcm(id).map_err(error)?;
        return tauri::async_runtime::spawn_blocking(move || {
            crate::waveform::with_pcm!(&pcm, |stereo| crate::waveform::pcm_peaks(stereo, buckets))
        })
        .await
        .map_err(|_| "Waveform worker unavailable".to_owned());
    }
    if let Some(video_id) = crate::providers::strip_ytm_track_uri(&uri).map(str::to_owned) {
        let bridge = state.0.ytm_bridge.clone();
        let buckets = buckets.clamp(1, 8000);
        return tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>> {
            let value = bridge.rpc(
                "getTrackPeaks",
                json!({ "videoId": video_id, "buckets": buckets }),
                Duration::from_secs(30),
            )?;
            let arr = value
                .as_array()
                .context("YouTube Music waveform returned invalid data")?;
            Ok(arr
                .iter()
                .map(|v| v.as_u64().unwrap_or(0).min(255) as u8)
                .collect())
        })
        .await
        .map_err(|_| "Waveform worker unavailable".to_owned())?
        .map_err(error);
    }
    let controls = state.0.controls.clone();
    tauri::async_runtime::spawn_blocking(move || {
        on_session(&controls, |session| {
            crate::waveform::track_peaks(session, &uri, buckets)
        })
        .map(|peaks| peaks.to_vec())
        .inspect_err(|failure| {
            if !crate::waveform::is_audio_key_refusal(failure) {
                crate::native::diagnostic(&format!("waveform {uri} failed: {failure:#}"));
            }
        })
    })
    .await
    .map_err(|_| "Waveform worker unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
async fn wrapped(
    state: State<'_, Desktop>,
) -> std::result::Result<crate::wrapped::Wrapped, String> {
    let controls = state.0.controls.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let session = controls.session()?;
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?
            .block_on(crate::wrapped::load(&session))
    })
    .await
    .map_err(|_| "Wrapped worker unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
async fn wrapped_image(url: String) -> std::result::Result<String, String> {
    if !crate::wrapped::is_spotify_image(&url) {
        return Err("Invalid Wrapped picture".into());
    }
    tauri::async_runtime::spawn_blocking(move || crate::wrapped::image_data_url(&url))
        .await
        .map_err(|_| "Wrapped worker unavailable".to_owned())?
        .map_err(error)
}
#[derive(Serialize)]
struct WrappedPlaylist {
    name: String,
    image: Option<String>,
}
#[tauri::command]
async fn wrapped_playlist(
    id: String,
    state: State<'_, Desktop>,
) -> std::result::Result<WrappedPlaylist, String> {
    if id.len() != 22 || !id.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
        return Err("Invalid playlist ID".into());
    }
    let controls = state.0.controls.clone();
    tauri::async_runtime::spawn_blocking(move || controls.playlist_info(&id))
        .await
        .map_err(|_| "Wrapped worker unavailable".to_owned())?
        .map(|info| WrappedPlaylist {
            name: info.title,
            image: info.images.first().map(|image| image.url.clone()),
        })
        .map_err(error)
}
/// Adds a playlist to Your Library, answering once Spotify has.
#[tauri::command]
async fn wrapped_save_playlist(
    id: String,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    let controls = signed_in_controls(&state)?;
    tauri::async_runtime::spawn_blocking(move || controls.follow_playlist(&id))
        .await
        .map_err(error)?
        .map_err(error)?;
    state.0.commands.send(Command::Library).map_err(error)
}
#[tauri::command]
async fn wrapped_video(
    id: String,
    state: State<'_, Desktop>,
) -> std::result::Result<crate::wrapped::VideoFiles, String> {
    let controls = state.0.controls.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let manifest =
            controls.run(async |session| crate::wrapped::video_manifest(session, &id).await)?;
        crate::wrapped::video_files(&id, &manifest)
    })
    .await
    .map_err(|_| "Wrapped worker unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
async fn wrapped_sound(url: String) -> std::result::Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || crate::wrapped::story_sound(&url))
        .await
        .map_err(|_| "Wrapped worker unavailable".to_owned())?
        .map_err(error)
}
#[tauri::command]
async fn wrapped_scene_clip(url: String) -> std::result::Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || crate::wrapped::scene_clip(&url))
        .await
        .map_err(|_| "Wrapped worker unavailable".to_owned())?
        .map_err(error)
}
#[tauri::command]
async fn save_wrapped_card(name: String, png: String) -> std::result::Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || crate::wrapped::save_card(&name, &png))
        .await
        .map_err(|_| "Wrapped worker unavailable".to_owned())?
        .map(|path| path.display().to_string())
        .map_err(error)
}
#[tauri::command]
async fn wrapped_clip_start(
    uri: String,
    preview: String,
    state: State<'_, Desktop>,
) -> std::result::Result<Option<u32>, String> {
    let valid_id = |id: &str| id.len() == 22 && id.bytes().all(|byte| byte.is_ascii_alphanumeric());
    if !uri.strip_prefix("spotify:track:").is_some_and(valid_id)
        || !crate::wrapped::is_preview(&preview)
    {
        return Err("Invalid Wrapped clip".into());
    }
    // Soloist plays for accounts whose audio keys Lyssna's engine is refused,
    // so the song can't be opened to line the clip up.
    if lock(&state.0.snapshot).is_ok_and(|snapshot| snapshot.settings.soloist) {
        return Ok(None);
    }
    let controls = state.0.controls.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let session = controls.session()?;
        crate::wrapped::clip_start(&session, &uri, &preview)
    })
    .await
    .map_err(|_| "Wrapped worker unavailable".to_owned())?
    .map_err(error)
}
fn sync_ytm_discord_presence(snapshot: &Snapshot, bridge: &crate::providers::ytm::YtmBridge) {
    let presence = if snapshot.settings.ytm_discord_presence
        && snapshot.playback.is_playing
        && snapshot.playback.ad.is_none()
        && let Some(track) = snapshot.playback.item.as_ref()
        && let Some(video_id) = crate::providers::strip_ytm_track_uri(&track.uri)
    {
        let artists = track
            .artists
            .iter()
            .map(|a| a.name.as_str())
            .filter(|n| !n.is_empty())
            .collect::<Vec<_>>()
            .join(", ");
        let progress = snapshot.playback.progress_ms.unwrap_or(0);
        let start = now_ms().saturating_sub(progress) as i64;
        let end = (track.duration_ms > 0).then(|| start.saturating_add(track.duration_ms as i64));
        Some(crate::ttml_presence::ListeningPresence {
            song: track.name.clone(),
            artists,
            album: track.album.name.clone(),
            artwork: crate::ttml_presence::YtmArtwork::new(video_id, &track.album),
            start_ms: Some(start),
            end_ms: end,
        })
    } else {
        None
    };
    crate::ttml_presence::set_listening(presence, bridge);
}

#[tauri::command]
fn ttml_presence(
    presence: Option<crate::ttml_presence::Presence>,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    let enabled = lock(&state.0.snapshot)
        .map_err(error)?
        .settings
        .ttml_discord_presence;
    crate::ttml_presence::set(presence.filter(|_| enabled));
    Ok(())
}
static YTM_METERS_ON: AtomicBool = AtomicBool::new(false);

fn ensure_ytm_meters_on(state: &Desktop) {
    if state
        .0
        .providers
        .is_connected(crate::providers::ProviderId::YouTubeMusic)
        && !YTM_METERS_ON.swap(true, Ordering::AcqRel)
    {
        let _ = state
            .0
            .ytm_bridge
            .send_command("setMetersEnabled", vec![json!(true)]);
    }
}

#[tauri::command]
fn audio_levels(state: State<'_, Desktop>) -> [u8; 3] {
    ensure_ytm_meters_on(&state);
    crate::audio::levels()
}
#[tauri::command]
fn audio_spectrum(state: State<'_, Desktop>) -> Vec<u8> {
    ensure_ytm_meters_on(&state);
    crate::audio::spectrum().to_vec()
}
#[tauri::command]
async fn unison_profile(key: String) -> std::result::Result<crate::unison::Profile, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::unison::profile(&crate::auth::http_client()?, &key)
    })
    .await
    .map_err(error)?
    .map_err(error)
}
#[tauri::command]
async fn unison_submissions(
    key: String,
) -> std::result::Result<Vec<crate::unison::Submission>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::unison::submissions(&crate::auth::http_client()?, &key)
    })
    .await
    .map_err(error)?
    .map_err(error)
}
/// Plays a Unison submission: its own video on YouTube Music, else Spotify's
/// copy of the song.
#[tauri::command]
async fn unison_play(
    app: tauri::AppHandle,
    song: crate::unison::Submission,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    let youtube = lock(&state.0.snapshot)
        .map_err(error)?
        .playback
        .item
        .as_ref()
        .is_some_and(|track| track.uri.starts_with("ytm:"));
    let uri = if youtube {
        song.video_uri().map_err(error)?
    } else {
        let controls = signed_in_controls(&state)?;
        tauri::async_runtime::spawn_blocking(move || {
            unison_song_on_spotify(&crate::auth::http_client()?, &controls, &song)
        })
        .await
        .map_err(error)?
        .map_err(error)?
    };
    app.emit("lyssna", json!({"type":"play_uri","uri":uri}))
        .map_err(error)
}
fn unison_song_on_spotify(
    client: &reqwest::blocking::Client,
    controls: &native::NativeControls,
    song: &crate::unison::Submission,
) -> Result<String> {
    if let Some(isrc) = crate::unison::submission_isrc(client, song)
        && let Some(found) = spotify_by_isrc(controls, &[isrc], song.duration_ms)
    {
        return Ok(found.uri);
    }
    for recording in song.recordings() {
        let query = counterpart_query(&recording);
        let results =
            controls.run(async move |session| crate::search::catalogue(session, &query).await)?;
        if let Some(uri) = crate::local_isrc::match_recording(
            &recording,
            &[],
            &results.tracks,
            "spotify:track:",
            |_| Vec::new(),
        ) {
            return Ok(uri);
        }
    }
    anyhow::bail!("Couldn't find this song on Spotify")
}
#[tauri::command]
async fn song_analysis(
    uri: String,
    state: State<'_, Desktop>,
) -> std::result::Result<std::sync::Arc<crate::song_analysis::Analysis>, String> {
    let session = state.0.controls.session().map_err(error)?;
    crate::song_analysis::load(&session, &uri)
        .await
        .map_err(error)
}
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn track_spectrogram(
    uri: String,
    from_ms: f64,
    to_ms: f64,
    columns: usize,
    rows: usize,
    audio_id: Option<u32>,
    pitch_scale: Option<crate::waveform::PitchScale>,
    volume_scale: Option<crate::waveform::VolumeScale>,
    state: State<'_, Desktop>,
) -> std::result::Result<tauri::ipc::Response, String> {
    let scales = crate::waveform::SpectrogramScales {
        pitch: pitch_scale.unwrap_or_default(),
        volume: volume_scale.unwrap_or_default(),
    };
    if let Some(id) = audio_id {
        let pcm = state.0.creator_files.pcm(id).map_err(error)?;
        return tauri::async_runtime::spawn_blocking(move || {
            // Copy only the 5s mono slice while holding Recording's read lock
            // so live Soloist capture writes are not stalled by FFT work.
            crate::waveform::with_pcm!(&pcm, |stereo| {
                crate::waveform::TileAudio::of_file(stereo, from_ms, to_ms, scales.pitch)
            })
            .draw(columns, rows, scales)
        })
        .await
        .map(tauri::ipc::Response::new)
        .map_err(|_| "Spectrogram worker unavailable".to_owned());
    }
    if let Some(video_id) = crate::providers::strip_ytm_track_uri(&uri).map(str::to_owned) {
        let bridge = state.0.ytm_bridge.clone();
        return tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>> {
            let voice = scales.pitch == crate::waveform::PitchScale::Voice;
            let starts_ms = if voice {
                (from_ms - crate::waveform::VOICE_LEAD_MS).max(0.0)
            } else {
                from_ms
            };
            let (mono, _) = ytm_pcm_slice(&bridge, &video_id, starts_ms, to_ms)?;
            let audio = if voice {
                crate::waveform::TileAudio::Voice(crate::waveform::VoiceAudio::of_mono(
                    mono, starts_ms, from_ms, to_ms,
                ))
            } else {
                crate::waveform::TileAudio::Mono(mono)
            };
            Ok(audio.draw(columns, rows, scales))
        })
        .await
        .map_err(|_| "Spectrogram worker unavailable".to_owned())?
        .map(tauri::ipc::Response::new)
        .map_err(error);
    }
    let controls = state.0.controls.clone();
    tauri::async_runtime::spawn_blocking(move || {
        on_session(&controls, |session| {
            crate::waveform::track_spectrogram(session, &uri, from_ms, to_ms, columns, rows, scales)
        })
        .inspect_err(|failure| {
            if !crate::waveform::is_audio_key_refusal(failure) {
                crate::native::diagnostic(&format!("spectrogram {uri} failed: {failure:#}"));
            }
        })
    })
    .await
    .map_err(|_| "Spectrogram worker unavailable".to_owned())?
    .map(tauri::ipc::Response::new)
    .map_err(error)
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TrackOnsets {
    /// Each onset's time in milliseconds and strength, one after the other.
    onsets: Vec<f64>,
    audio_ms: u64,
}

/// Keeps the visualiser moving while a music video, not Lyssna, plays the
/// song's sound.
#[tauri::command]
async fn video_meters(
    uri: String,
    position_ms: f64,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    if !uri.starts_with("spotify:track:") || !crate::audio::meters_wanted() {
        return Ok(());
    }
    let controls = state.0.controls.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::waveform::meter_track(&controls.session()?, &uri, position_ms)
    })
    .await
    .map_err(|_| "Meter worker unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
fn clear_video_meters() {
    crate::audio::clear_external_meters();
}
/// Part of a YouTube Music song's audio, as one channel, and its sample rate.
/// The player hands over at most 60 seconds at a time.
fn ytm_pcm_slice(
    bridge: &crate::providers::ytm::YtmBridge,
    video_id: &str,
    from_ms: f64,
    to_ms: f64,
) -> Result<(Vec<f32>, u32)> {
    use base64::Engine;
    let value = bridge.rpc(
        "getTrackPcmSlice",
        json!({ "videoId": video_id, "fromMs": from_ms, "toMs": to_ms }),
        Duration::from_secs(30),
    )?;
    let b64 = value
        .get("pcmBase64")
        .and_then(Value::as_str)
        .context("YouTube Music's audio is unavailable")?;
    let raw = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .context("Invalid YouTube Music audio slice")?;
    let mono = raw
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&pair| f32::from(i16::from_le_bytes(pair)) / 32768.0)
        .collect();
    let rate = value
        .get("sampleRate")
        .and_then(Value::as_f64)
        .filter(|rate| *rate >= 1.0)
        .map_or(44_100, |rate| rate.round() as u32);
    Ok((mono, rate))
}
/// A YouTube Music song's audio from the start, as much as Find BPM reads.
fn ytm_pcm(bridge: &crate::providers::ytm::YtmBridge, video_id: &str) -> Result<(Vec<f32>, u32)> {
    const SLICE_SECONDS: usize = 60;
    let (mut mono, mut rate) = (Vec::new(), 44_100);
    for from in (0..crate::beat::LONGEST_SECONDS).step_by(SLICE_SECONDS) {
        let to = from + SLICE_SECONDS;
        let (slice, slice_rate) =
            ytm_pcm_slice(bridge, video_id, from as f64 * 1000.0, to as f64 * 1000.0)?;
        rate = slice_rate;
        let ended = slice.len() < SLICE_SECONDS * rate as usize;
        mono.extend(slice);
        if ended {
            break;
        }
    }
    Ok((mono, rate))
}
/// Note onsets for the TTML Creator's Find BPM.
#[tauri::command]
async fn track_onsets(
    uri: String,
    audio_id: Option<u32>,
    state: State<'_, Desktop>,
) -> std::result::Result<TrackOnsets, String> {
    let file = audio_id
        .map(|id| state.0.creator_files.pcm(id))
        .transpose()
        .map_err(error)?;
    let ytm = crate::providers::strip_ytm_track_uri(&uri)
        .map(|video_id| (state.0.ytm_bridge.clone(), video_id.to_owned()));
    let controls = state.0.controls.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (onsets, audio_ms) = match (file, ytm) {
            (Some(pcm), _) => {
                crate::waveform::with_pcm!(&pcm, |stereo| crate::waveform::pcm_onsets(stereo))
            }
            (None, Some((bridge, video_id))) => {
                // The player holds what it has buffered, and only of songs
                // played lately.
                let (mono, rate) = ytm_pcm(&bridge, &video_id)
                    .context("Play this song for a few seconds, then find its BPM")?;
                (
                    crate::beat::onsets(&mono, rate),
                    crate::beat::read_ms(&mono, rate),
                )
            }
            (None, None) => on_session(&controls, |session| {
                crate::waveform::track_onsets(session, &uri)
            })?,
        };
        Ok::<_, anyhow::Error>(TrackOnsets {
            onsets: onsets
                .iter()
                .flat_map(|onset| [onset.at, onset.strength])
                .collect(),
            audio_ms,
        })
    })
    .await
    .map_err(|_| "Tempo worker unavailable".to_owned())?
    .map_err(error)
}
/// Plays exactly `from_ms..to_ms` of a song through Lyssna's own output,
/// at the player's volume, without moving the player. Given `volume`, the clip
/// plays at that level instead: over Soloist, Lyssna's own player keeps a
/// volume nobody sees.
#[tauri::command]
async fn play_clip(
    uri: String,
    from_ms: f64,
    to_ms: f64,
    audio_id: Option<u32>,
    volume: Option<u8>,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    if let Some(volume) = volume
        && crate::providers::strip_ytm_track_uri(&uri).is_none()
    {
        let controls = state.0.controls.clone();
        let file = match audio_id {
            Some(id) => Some((
                state.0.creator_files.pcm(id).map_err(error)?,
                creator_output(&state)?,
            )),
            None => None,
        };
        let epoch = crate::creator_stream::supersede();
        return tauri::async_runtime::spawn_blocking(move || {
            let (pcm, output) = match file {
                Some(file) => file,
                None => (
                    crate::waveform::Pcm::Decoded(on_session(&controls, |session| {
                        crate::waveform::track_pcm(session, &uri)
                    })?),
                    controls.audio_buffer()?,
                ),
            };
            crate::creator_stream::set_volume(volume);
            let loaded = audio_id.is_some() && matches!(pcm, crate::waveform::Pcm::Decoded(_));
            let stream = crate::creator_stream::CreatorStream::new(pcm, from_ms, Some(to_ms), 1.0)
                .boosted(loaded);
            output
                .play_source_if(Box::new(stream), || crate::creator_stream::current(epoch))
                .map_err(|error| anyhow::anyhow!("{error}"))
        })
        .await
        .map_err(|_| "Clip worker unavailable".to_owned())?
        .map_err(error);
    }
    if let Some(id) = audio_id {
        let pcm = state.0.creator_files.pcm(id).map_err(error)?;
        let output = creator_output(&state)?;
        return tauri::async_runtime::spawn_blocking(move || {
            let samples = crate::waveform::with_pcm!(pcm, |stereo| {
                crate::waveform::pcm_clip(stereo, from_ms, to_ms)
            });
            output
                .play_clip(samples)
                .map_err(|error| anyhow::anyhow!("{error}"))
        })
        .await
        .map_err(|_| "Clip worker unavailable".to_owned())?
        .map_err(error);
    }
    if let Some(video_id) = crate::providers::strip_ytm_track_uri(&uri).map(str::to_owned) {
        let bridge = state.0.ytm_bridge.clone();
        return tauri::async_runtime::spawn_blocking(move || -> Result<()> {
            bridge.rpc(
                "playClip",
                json!({ "videoId": video_id, "fromMs": from_ms, "toMs": to_ms }),
                Duration::from_secs(30),
            )?;
            Ok(())
        })
        .await
        .map_err(|_| "Clip worker unavailable".to_owned())?
        .map_err(error);
    }
    let controls = state.0.controls.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let session = controls.session()?;
        let samples = crate::waveform::track_clip(&session, &uri, from_ms, to_ms)?;
        controls
            .audio_buffer()?
            .play_clip(samples)
            .map_err(|error| anyhow::anyhow!("{error}"))
    })
    .await
    .map_err(|_| "Clip worker unavailable".to_owned())?
    .map_err(error)
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CreatorFile {
    audio_id: u32,
    duration_ms: f64,
}

#[tauri::command]
async fn creator_load_audio(
    request: tauri::ipc::Request<'_>,
    state: State<'_, Desktop>,
) -> std::result::Result<CreatorFile, String> {
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.clone(),
        tauri::ipc::InvokeBody::Json(value) => serde_json::from_value::<Vec<u8>>(value.clone())
            .map_err(|_| "Invalid audio file data".to_owned())?,
    };
    let pcm =
        tauri::async_runtime::spawn_blocking(move || crate::waveform::decode_creator_file(bytes))
            .await
            .map_err(|_| "Audio decoder unavailable".to_owned())?
            .map_err(error)?;
    let duration_ms = crate::waveform::pcm_duration(&pcm);
    let files = &state.0.creator_files;
    let audio_id = files.next_id.fetch_add(1, Ordering::Relaxed);
    lock(&files.samples)
        .map_err(error)?
        .insert(audio_id, crate::waveform::Pcm::Decoded(Arc::new(pcm)));
    Ok(CreatorFile {
        audio_id,
        duration_ms,
    })
}

#[tauri::command]
fn creator_release_audio(
    audio_id: u32,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    let removed = lock(&state.0.creator_files.samples)
        .map_err(error)?
        .remove(&audio_id);
    #[cfg(windows)]
    if let Some(crate::waveform::Pcm::Recorded(recording)) = removed {
        crate::soloist_capture::stop(&recording);
    }
    #[cfg(not(windows))]
    drop(removed);
    Ok(())
}

/// Lyssna's player output, or the editor's own one while Soloist plays.
fn creator_output(
    state: &State<'_, Desktop>,
) -> std::result::Result<crate::audio::AudioBuffer, String> {
    if let Ok(output) = state.0.controls.audio_buffer() {
        return Ok(output);
    }
    let output = state.0.creator_files.output.clone();
    output.output.request(
        lock(&state.0.snapshot)
            .map_err(error)?
            .settings
            .audio_output
            .clone(),
    );
    Ok(output)
}

#[tauri::command]
async fn creator_record_soloist(
    uri: String,
    duration_ms: f64,
    state: State<'_, Desktop>,
) -> std::result::Result<CreatorFile, String> {
    #[cfg(windows)]
    {
        let inner = state.0.clone();
        tauri::async_runtime::spawn_blocking(move || -> Result<CreatorFile> {
            let recording = crate::recording::kept(&uri, duration_ms);
            let files = &inner.creator_files;
            let audio_id = files.next_id.fetch_add(1, Ordering::Relaxed);
            lock(&files.samples)?
                .insert(audio_id, crate::waveform::Pcm::Recorded(recording.clone()));
            crate::soloist_capture::record(Some(recording));
            Ok(CreatorFile {
                audio_id,
                duration_ms,
            })
        })
        .await
        .map_err(|_| "Recording worker unavailable".to_owned())?
        .map_err(error)
    }
    #[cfg(not(windows))]
    {
        let _ = (uri, duration_ms, state);
        Err("Recording Soloist needs Windows".to_owned())
    }
}

#[derive(Serialize)]
struct CreatorRecording {
    revision: u64,
    covered: Vec<[f64; 2]>,
    shift_ms: i64,
    /// How far a running Sync has got, 0 to 1.
    sync: Option<f32>,
}

#[tauri::command]
fn creator_recording(
    audio_id: u32,
    state: State<'_, Desktop>,
) -> std::result::Result<CreatorRecording, String> {
    match state.0.creator_files.pcm(audio_id).map_err(error)? {
        crate::waveform::Pcm::Recorded(recording) => Ok(CreatorRecording {
            revision: recording.revision(),
            covered: recording.covered_ms(),
            shift_ms: recording.shift_ms(),
            #[cfg(windows)]
            sync: crate::soloist_capture::sync_progress(),
            #[cfg(not(windows))]
            sync: None,
        }),
        crate::waveform::Pcm::Decoded(pcm) => Ok(CreatorRecording {
            revision: 0,
            covered: vec![[0.0, crate::waveform::pcm_duration(pcm.as_slice())]],
            shift_ms: 0,
            sync: None,
        }),
    }
}

/// Records the song again through Soloist and checks its timing; true
/// when the check confirmed it.
#[tauri::command]
async fn creator_sync(
    audio_id: u32,
    state: State<'_, Desktop>,
) -> std::result::Result<bool, String> {
    #[cfg(windows)]
    {
        let crate::waveform::Pcm::Recorded(recording) =
            state.0.creator_files.pcm(audio_id).map_err(error)?
        else {
            return Err("sync works while Spotify Soloist plays the song.".to_owned());
        };
        let inner = state.0.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let send = |action: PlayerAction| {
                lock(&inner.soloist_link)
                    .ok()
                    .and_then(|link| link.as_ref().map(|link| link.send(&action)))
                    .unwrap_or(false)
            };
            crate::soloist_capture::sync(&recording, &send)
        })
        .await
        .map_err(|_| "the sync worker stopped.".to_owned())?
    }
    #[cfg(not(windows))]
    {
        let _ = (audio_id, state);
        Err("sync needs Windows.".to_owned())
    }
}

#[tauri::command]
fn creator_sync_cancel() {
    #[cfg(windows)]
    crate::soloist_capture::cancel_sync();
}

/// Plays decoded audio through Lyssna's own output with pitch-preserving speed.
#[tauri::command]
async fn creator_play(
    uri: String,
    from_ms: f64,
    to_ms: Option<f64>,
    speed: u32,
    volume: u8,
    audio_id: Option<u32>,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    let controls = state.0.controls.clone();
    let file = if let Some(id) = audio_id {
        let pcm = state.0.creator_files.pcm(id).map_err(error)?;
        Some((pcm, creator_output(&state)?))
    } else {
        None
    };
    let epoch = crate::creator_stream::supersede();
    tauri::async_runtime::spawn_blocking(move || {
        let (pcm, output) = match file {
            Some(file) => file,
            None => (
                crate::waveform::Pcm::Decoded(on_session(&controls, |session| {
                    crate::waveform::track_pcm(session, &uri)
                })?),
                controls.audio_buffer()?,
            ),
        };
        if !crate::creator_stream::current(epoch) {
            return Ok(());
        }
        crate::creator_stream::set_volume(volume);
        let speed = f64::from(speed.clamp(25, 200)) / 100.0;
        let loaded = audio_id.is_some() && matches!(pcm, crate::waveform::Pcm::Decoded(_));
        let stream =
            crate::creator_stream::CreatorStream::new(pcm, from_ms, to_ms, speed).boosted(loaded);
        output
            .play_source_if(Box::new(stream), || crate::creator_stream::current(epoch))
            .map_err(|error| anyhow::anyhow!("{error}"))
    })
    .await
    .map_err(|_| "Creator player unavailable".to_owned())?
    .map_err(error)
}
/// Decodes the song and opens the output before the creator takes over from
/// Soloist, so Soloist pauses only once Lyssna can start at once.
#[tauri::command]
async fn creator_prepare(
    uri: String,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    let controls = state.0.controls.clone();
    let epoch = crate::creator_stream::current_epoch();
    tauri::async_runtime::spawn_blocking(move || {
        let session = controls.session()?;
        crate::waveform::track_pcm(&session, &uri)?;
        controls
            .audio_buffer()?
            .play_source_if(Box::new(rodio::source::Empty::new()), || {
                crate::creator_stream::current(epoch)
            })
            .map_err(|error| anyhow::anyhow!("{error}"))
    })
    .await
    .map_err(|_| "Creator player unavailable".to_owned())?
    .map_err(error)
}
/// The playing YouTube Music video and the Lyssna song its lyrics come from.
/// The playing song's Lyssna id, its video and its lyrics' offset. A Spotify
/// song shown with its music video names that video.
fn playing_ytm_song(
    state: &State<'_, Desktop>,
    video_id: Option<String>,
) -> std::result::Result<(String, String, i64), String> {
    let snapshot = lock(&state.0.snapshot).map_err(error)?;
    let video = snapshot
        .playback
        .item
        .as_ref()
        .and_then(|track| track.uri.strip_prefix("ytm:track:"))
        .map(str::to_owned)
        .or(video_id.filter(|id| crate::providers::ytm::innertube::ytm_embed_url(id).is_some()))
        .ok_or("Play a YouTube Music song first")?;
    let song = snapshot
        .lyrics
        .as_ref()
        .and_then(|lyrics| lyrics.song_id.clone())
        .ok_or("This song has no Lyssna lyrics to time")?;
    let playing = snapshot
        .lyrics
        .as_ref()
        .map_or(0, |lyrics| lyrics.offset_ms);
    Ok((song, video, playing))
}
#[tauri::command]
async fn ytm_timing(
    video_id: Option<String>,
    state: State<'_, Desktop>,
) -> std::result::Result<Value, String> {
    let (song, video, playing) = playing_ytm_song(&state, video_id)?;
    let timing = tauri::async_runtime::spawn_blocking(move || {
        crate::lyssna_account::youtube_music_timing(&crate::auth::http_client()?, &song, &video)
    })
    .await
    .map_err(|_| "Lyssna account worker unavailable".to_owned())?
    .map_err(error)?;
    Ok(json!({
        "signed_in": timing.signed_in,
        "linked": timing.linked_offset_ms.is_some(),
        "offset_ms": timing.linked_offset_ms.unwrap_or(playing),
        "applies_at_once": timing.applies_at_once,
    }))
}
/// Saves the video's timing on Lyssna and, when it applies at once, reloads
/// the lyrics with it.
#[tauri::command]
async fn set_ytm_timing(
    offset_ms: i64,
    video_id: Option<String>,
    state: State<'_, Desktop>,
) -> std::result::Result<bool, String> {
    let spotify_video = video_id.is_some();
    let (song, video, _) = playing_ytm_song(&state, video_id)?;
    let offset_ms = offset_ms.clamp(-60_000, 60_000);
    let applied = tauri::async_runtime::spawn_blocking(move || {
        crate::lyssna_account::set_youtube_music_offset(
            &crate::auth::http_client()?,
            &song,
            &video,
            offset_ms,
        )
    })
    .await
    .map_err(|_| "Lyssna account worker unavailable".to_owned())?
    .map_err(error)?;
    // A Spotify song's lyrics keep Spotify's timing; only its video moves.
    if applied && !spotify_video {
        refresh_lyrics(None, state)?;
    }
    Ok(applied)
}
/// Starts playing a YouTube music video's own audio natively through Lyssna's
/// Spotify audio output, measuring Spotify's live position after download so
/// the handoff never replays audio.
#[tauri::command]
async fn video_audio_start(
    video_id: String,
    shift_ms: i64,
    playing: bool,
    live_ytm: Option<bool>,
    app: tauri::AppHandle,
    state: State<'_, Desktop>,
) -> std::result::Result<u64, String> {
    let inner = state.0.clone();
    native::diagnostic(if live_ytm.unwrap_or(false) {
        "music video sound: YouTube Music player"
    } else {
        "music video sound: Lyssna player"
    });
    if live_ytm.unwrap_or(false) {
        let (live_spotify_ms, is_playing, volume) = {
            let snapshot = lock(&inner.snapshot).map_err(error)?;
            if !snapshot.playback.device.name.is_empty()
                && snapshot.playback.device.name != native::device_name()
            {
                return Err("Playback is on another device".into());
            }
            let elapsed = if snapshot.playback.is_playing {
                now_ms().saturating_sub(snapshot.observed_at)
            } else {
                0
            };
            let pos = snapshot
                .playback
                .progress_ms
                .unwrap_or(0)
                .saturating_add(elapsed);
            (
                pos,
                playing || snapshot.playback.is_playing,
                snapshot.settings.volume_percent.min(100),
            )
        };
        let start_ms = (live_spotify_ms as i64 + shift_ms).max(0) as u64;
        if let Ok(output) = inner.controls.audio_buffer() {
            output.set_temporary_volume(Some(0));
        }
        let _ = inner.controls.send(PlayerAction::Pause);
        let _ = inner.commands.send(Command::Player {
            action: PlayerAction::Pause,
            device: None,
        });
        inner.video_audio.stop();
        if let Ok(mut live) = inner.live_video_id.lock() {
            *live = Some(video_id.clone());
        }
        let _ = inner
            .ytm_bridge
            .send_command("setVolume", vec![json!(volume)]);
        if volume > 0 {
            let _ = inner.ytm_bridge.send_command("unmute", vec![]);
        }
        crate::playback_coordinator::execute_ytm_command(
            &inner.ytm_bridge,
            &crate::playback_coordinator::YtmCommand::PlayVideo {
                video_id: video_id.clone(),
                playlist_id: None,
            },
        )
        .map_err(error)?;
        if start_ms > 0 {
            let bridge = inner.ytm_bridge.clone();
            let seek_s = start_ms as f64 / 1000.0;
            thread::spawn(move || {
                thread::sleep(Duration::from_millis(700));
                let _ = bridge.send_command("seekTo", vec![json!(seek_s)]);
                if !is_playing {
                    let _ = bridge.send_command("pause", vec![]);
                }
            });
        } else if !is_playing {
            let _ = inner.ytm_bridge.send_command("pause", vec![]);
        }
        return Ok(0);
    }
    let vid = video_id.clone();
    let bridge = inner.ytm_bridge.clone();
    let (bytes, duration_ms) = tauri::async_runtime::spawn_blocking(move || {
        crate::video_audio::cached_or_download_with_bridge(&vid, Some(&bridge))
    })
    .await
    .map_err(|_| "Video audio worker unavailable".to_owned())?
    .map_err(error)?;
    let (song_uri, target_lufs) = {
        let snapshot = lock(&inner.snapshot).map_err(error)?;
        if !snapshot.playback.device.name.is_empty()
            && snapshot.playback.device.name != native::device_name()
        {
            return Err("Playback is on another device".into());
        }
        let song_uri = snapshot
            .playback
            .item
            .as_ref()
            .map(|track| track.uri.clone());
        // Spotify's stored gain brings a song to -14 LUFS, so the song
        // itself sits at -14 minus that gain.
        let target_lufs = song_uri
            .as_deref()
            .and_then(librespot_playback::track_gain_db)
            .map(|gain| -14.0 - gain);
        crate::video_audio::set_volume(snapshot.settings.volume_percent);
        (song_uri, target_lufs)
    };
    let buffer = inner.controls.audio_buffer().map_err(error)?;
    let live = inner.clone();
    let live_start = move || {
        let snapshot = live.snapshot.lock().ok()?;
        let playback = &snapshot.playback;
        if playback.item.as_ref().map(|track| &track.uri) != song_uri.as_ref()
            || (!playback.device.name.is_empty() && playback.device.name != native::device_name())
        {
            return None;
        }
        let elapsed = if playback.is_playing {
            now_ms().saturating_sub(snapshot.observed_at)
        } else {
            0
        };
        let pos = playback.progress_ms.unwrap_or(0).saturating_add(elapsed);
        Some((
            (pos as i64 + shift_ms).max(0) as u64,
            playing || playback.is_playing,
        ))
    };
    let pausing = inner.clone();
    let pause_spotify = move || {
        let _ = pausing.controls.send(PlayerAction::Pause);
        let _ = pausing.commands.send(Command::Player {
            action: PlayerAction::Pause,
            device: None,
        });
    };
    inner.video_audio.play(crate::video_audio::PlayRequest {
        video_id,
        bytes,
        duration_ms,
        live_start: Box::new(live_start),
        pause_spotify: Box::new(pause_spotify),
        target_lufs,
        buffer,
        app,
    });
    Ok(duration_ms)
}
#[tauri::command]
fn video_audio_pause(state: State<'_, Desktop>) {
    state.0.video_audio.set_playing(false);
}
#[tauri::command]
fn video_audio_resume(state: State<'_, Desktop>) {
    state.0.video_audio.set_playing(true);
}
#[tauri::command]
fn video_audio_seek(position_ms: u64, state: State<'_, Desktop>) {
    state.0.video_audio.seek(position_ms);
}
#[tauri::command]
fn video_audio_stop(state: State<'_, Desktop>) {
    state.0.video_audio.stop();
    if let Ok(mut live) = state.0.live_video_id.lock()
        && live.take().is_some()
    {
        let _ = state.0.ytm_bridge.send_command("pause", vec![]);
    }
    if let Ok(output) = state.0.controls.audio_buffer() {
        output.set_temporary_volume(None);
    }
}
/// Silences or restores Spotify's local audio output while an embedded music
/// video plays its own audio in sync with Spotify's clock.
#[tauri::command]
fn set_video_audio_mute(muted: bool, state: State<'_, Desktop>) -> std::result::Result<(), String> {
    if muted {
        native::diagnostic("music video sound: YouTube embed");
    }
    if let Ok(output) = state.0.controls.audio_buffer() {
        output.set_temporary_volume(muted.then_some(0));
    }
    Ok(())
}
/// Finds the music video to show with a Spotify song: the YouTube Music video
/// linked to it on Lyssna, else the best match from a YouTube Music search.
/// The song's own audio track is swapped for its music video counterpart.
#[tauri::command]
async fn spotify_music_video(
    song_id: Option<String>,
    state: State<'_, Desktop>,
) -> std::result::Result<Option<Value>, String> {
    let (track_uri, title, artist, artists, duration_ms, song_offset) = {
        let snapshot = lock(&state.0.snapshot).map_err(error)?;
        let Some(track) = snapshot.playback.item.as_ref() else {
            return Ok(None);
        };
        if track.uri.starts_with("ytm:") {
            return Ok(None);
        }
        (
            track.uri.clone(),
            track.name.clone(),
            track
                .artists
                .first()
                .map(|a| a.name.clone())
                .unwrap_or_default(),
            track
                .artists
                .iter()
                .map(|a| plain_words(&a.name).replace(' ', ""))
                .filter(|a| !a.is_empty())
                .collect::<Vec<_>>(),
            track.duration_ms,
            snapshot
                .lyrics
                .as_ref()
                .map_or(0, |lyrics| lyrics.offset_ms),
        )
    };
    let inner = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Only the offset lookup at the end needs the ISRC, so it loads while
        // the video is found.
        let isrc = {
            let inner = inner.clone();
            let uri = track_uri.clone();
            thread::spawn(move || inner.controls.isrc(&uri).ok().flatten())
        };
        let bridge_ready = inner.ytm_bridge.is_ready();
        // A song's counterpart can be a fan upload when its official video is
        // restricted, so reject known non-OMV types while keeping age-restricted
        // videos whose type is hidden from unauthenticated /next.
        let counterpart = |id: &str| {
            let official = |found: String| {
                let is_non_omv = crate::providers::ytm::innertube::public_music_video_type(&found)
                    .is_some_and(|kind| kind != "MUSIC_VIDEO_TYPE_OMV");
                (!is_non_omv).then_some(found)
            };
            if bridge_ready
                && let Some(found) = inner
                    .ytm_bridge
                    .rpc(
                        "getMusicVideo",
                        json!({ "videoId": id }),
                        Duration::from_secs(6),
                    )
                    .ok()
                    .and_then(|d| d.get("videoId").and_then(Value::as_str).map(str::to_owned))
            {
                return official(found);
            }
            crate::providers::ytm::innertube::public_music_video_counterpart(id).and_then(official)
        };
        let links = match song_id.as_deref() {
            Some(id) => crate::auth::http_client()
                .and_then(|client| crate::lyssna_account::youtube_music_links(&client, id))
                .unwrap_or_default(),
            None => Vec::new(),
        };
        let offset_of = |video: &str| {
            links
                .iter()
                .find(|(id, _)| id == video)
                .map(|(_, offset)| *offset)
        };
        // A linked music video is used as is; a linked audio track stands in
        // for its music video.
        let mut video = links
            .iter()
            .find(|(id, _)| {
                crate::providers::ytm::innertube::public_is_music_video(id) == Some(true)
            })
            .map(|(id, _)| id.clone());
        if video.is_none() {
            video = links
                .iter()
                .filter(|(id, _)| {
                    crate::providers::ytm::innertube::public_is_music_video(id) != Some(true)
                })
                .find_map(|(id, _)| counterpart(id));
        }
        if video.is_none()
            && let Some((id, _)) = links.first()
        {
            video = Some(id.clone());
        }
        if video.is_none() {
            let core = core_title(&title);
            let query = format!("{core} {artist}");
            let wanted = plain_words(&title);
            let core_wanted = plain_words(&core);
            let title_matches = |name: &str| {
                name.contains(&wanted)
                    || wanted.contains(name)
                    || (!core_wanted.is_empty() && name.contains(&core_wanted))
            };
            let artist_matches = |t: &Track| {
                t.artists.iter().any(|a| {
                    let clean =
                        plain_words(&crate::local_isrc::clean_ytm_artist(&a.name)).replace(' ', "");
                    !clean.is_empty() && artists.contains(&clean)
                })
            };
            let matches_song = |t: &Track| {
                let name = plain_words(&t.name);
                title_matches(&name)
                    && artist_matches(t)
                    && t.duration_ms.abs_diff(duration_ms) <= 20_000
            };
            // Official videos often run longer than the song (intros, skits), so
            // videos get a wider window than catalogue songs. Use the signed-in
            // bridge when available so age-restricted official videos appear.
            let video_search = if bridge_ready {
                crate::providers::ytm::innertube::search_videos(&inner.ytm_bridge, &query)
                    .or_else(|_| crate::providers::ytm::innertube::public_search_videos(&query))
            } else {
                crate::providers::ytm::innertube::public_search_videos(&query)
            };
            let video_search = video_search.ok();
            let ranked_videos = video_search
                .as_ref()
                .map(|found| {
                    let mut ranked = found
                        .tracks
                        .iter()
                        .filter_map(|t| {
                            let name = plain_words(&t.name);
                            let title_ok = name.contains(&wanted)
                                || (!core_wanted.is_empty() && name.contains(&core_wanted));
                            // Only one of the song's artists (or their VEVO channel) counts.
                            let artist_ok = artist_matches(t);
                            let long_enough = t.duration_ms + 20_000 >= duration_ms
                                && t.duration_ms <= duration_ms + 180_000;
                            if !title_ok || !artist_ok || !long_enough {
                                return None;
                            }
                            let rank = music_video_rank(&t.name, &title)?;
                            let id = t.uri.strip_prefix("ytm:track:")?.to_owned();
                            Some((rank, id))
                        })
                        .collect::<Vec<_>>();
                    ranked.sort_by_key(|(rank, _)| *rank);
                    ranked
                })
                .unwrap_or_default();
            video = ranked_videos
                .iter()
                .find(|(rank, _)| *rank == 0)
                .map(|(_, id)| id.clone());
            if video.is_none() {
                let search = if bridge_ready {
                    crate::providers::ytm::innertube::search_catalogue(&inner.ytm_bridge, &query)
                        .or_else(|_| {
                            crate::providers::ytm::innertube::public_search_catalogue(&query)
                        })
                } else {
                    crate::providers::ytm::innertube::public_search_catalogue(&query)
                };
                if let Ok(found) = search {
                    video = found
                        .tracks
                        .iter()
                        .filter(|t| matches_song(t))
                        .take(3)
                        .find_map(|t| t.uri.strip_prefix("ytm:track:").and_then(counterpart));
                }
            }
            if video.is_none() {
                video = ranked_videos.first().map(|(_, id)| id.clone());
            }
            // An official video can carry the song's title in another
            // language (ループザルーム for Looping the Rooms), so the artist's
            // own official video of the same length counts too.
            if video.is_none() {
                video = video_search
                    .iter()
                    .flat_map(|found| &found.tracks)
                    .find_map(|t| {
                        let id = t.uri.strip_prefix("ytm:track:")?;
                        (artist_matches(t)
                            && t.duration_ms.abs_diff(duration_ms) <= 4_000
                            && music_video_rank(&t.name, &title).is_some()
                            && crate::providers::ytm::innertube::public_music_video_type(id)
                                .as_deref()
                                == Some("MUSIC_VIDEO_TYPE_OMV"))
                        .then(|| id.to_owned())
                    });
            }
        }
        let video =
            video.filter(|id| crate::providers::ytm::innertube::ytm_embed_url(id).is_some());
        Ok(video.map(|id| {
            let (video_duration_ms, signed_video_url, live_ytm, age_restricted) =
                match crate::video_audio::resolve_youtube_audio_status(&id) {
                    crate::video_audio::AudioResolve::Ready(meta) => {
                        let dur = if meta.duration_ms > 0 {
                            meta.duration_ms
                        } else {
                            duration_ms
                        };
                        crate::video_audio::prewarm_meta(id.clone(), meta);
                        (dur, None, false, false)
                    }
                    crate::video_audio::AudioResolve::AgeRestricted => {
                        if inner.ytm_bridge.snapshot().signed_in {
                            // Use the signed-in YouTube Music WebView player + WebRTC #live mirror.
                            let live_url =
                                format!("https://www.youtube-nocookie.com/embed/{id}#live");
                            (duration_ms, Some(live_url), true, false)
                        } else {
                            (duration_ms, None, false, true)
                        }
                    }
                    crate::video_audio::AudioResolve::Unavailable => {
                        (duration_ms, None, false, false)
                    }
                };
            let linked_offset = offset_of(&id);
            let spotify_isrc = isrc.join().ok().flatten();
            let ytm_offset = linked_offset
                .or_else(|| {
                    crate::auth::http_client().ok().and_then(|client| {
                        crate::lyssna_lyrics::youtube_music_offset(
                            &client,
                            &id,
                            spotify_isrc.as_deref(),
                            video_duration_ms,
                        )
                    })
                })
                .unwrap_or(song_offset);
            json!({
                "video_id": id,
                "offset_ms": ytm_offset,
                "linked": linked_offset.is_some(),
                "song_offset_ms": song_offset,
                "duration_ms": video_duration_ms,
                "video_url": signed_video_url,
                "live_ytm": live_ytm,
                "age_restricted": age_restricted,
            })
        }))
    })
    .await
    .map_err(|_| "Video lookup worker unavailable".to_owned())?
}
/// How good a YouTube video title is as the song's music video: 0 for an
/// official video, then other music videos, untagged uploads, lyric videos and
/// visualizers or audio. None for live takes, covers and edits the song's own
/// title doesn't name.
fn music_video_rank(video_title: &str, song_title: &str) -> Option<u8> {
    let name = format!(" {} ", plain_words(video_title));
    let song = format!(" {} ", plain_words(song_title));
    let has = |tag: &str| name.contains(&format!(" {tag} "));
    const OTHER_TAKES: &[&str] = &[
        "live",
        "cover",
        "remix",
        "sped up",
        "slowed",
        "nightcore",
        "karaoke",
        "reaction",
        "instrumental",
        "acoustic",
        "8d",
        "reverb",
        "tutorial",
        "lesson",
        "fan made",
        "bts",
        "behind the scenes",
        "making of",
        "teaser",
        "trailer",
        "legendado",
        "samples",
        "keys track",
        "stems",
        "backing track",
        "drum cover",
        "vocal chop",
        "subtitulado",
    ];
    if OTHER_TAKES
        .iter()
        .any(|tag| has(tag) && !song.contains(&format!(" {tag} ")))
    {
        return None;
    }
    Some(if has("official music video") || has("official video") {
        0
    } else if has("music video") || has("mv") || has("m v") {
        1
    } else if has("lyric video") || has("lyrics video") || has("lyrics") || has("lyric") {
        3
    } else if has("visualizer") || has("visualiser") || has("audio") {
        4
    } else {
        2
    })
}
fn core_title(title: &str) -> String {
    let base = title.split(" - ").next().unwrap_or(title).trim();
    let lower = base.to_lowercase();
    for marker in [" (feat.", " (ft.", " [feat.", " [ft."] {
        if let Some(pos) = lower.find(marker) {
            let stripped = base[..pos].trim();
            if !stripped.is_empty() {
                return stripped.to_owned();
            }
        }
    }
    base.to_owned()
}
fn plain_words(text: &str) -> String {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}
static LYSSNA_SIGN_IN_CANCELLED: AtomicBool = AtomicBool::new(false);
#[tauri::command]
async fn lyssna_pulled_syncs() -> std::result::Result<Option<String>, String> {
    if !crate::lyssna_account::signed_in() {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(|| {
        crate::lyssna_account::pulled_syncs(&crate::auth::http_client()?)
    })
    .await
    .map_err(|_| "Lyssna account worker unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
async fn lyssna_account() -> std::result::Result<Option<crate::lyssna_account::Account>, String> {
    if !crate::lyssna_account::signed_in() {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(|| {
        crate::lyssna_account::account(&crate::auth::http_client()?)
    })
    .await
    .map_err(|_| "Lyssna account worker unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
async fn lyssna_sign_in(
    app: tauri::AppHandle,
    register: Option<bool>,
) -> std::result::Result<crate::lyssna_account::Account, String> {
    LYSSNA_SIGN_IN_CANCELLED.store(false, Ordering::Relaxed);
    let account = tauri::async_runtime::spawn_blocking(move || {
        crate::lyssna_account::sign_in(
            &crate::auth::http_client()?,
            &LYSSNA_SIGN_IN_CANCELLED,
            register.unwrap_or_default(),
        )
    })
    .await
    .map_err(|_| "Lyssna sign-in worker unavailable".to_owned())?
    .map_err(error)?;
    let _ = app.emit("lyssna", json!({"type":"lyssna_account"}));
    Ok(account)
}
#[tauri::command]
async fn connection_check() -> std::result::Result<crate::connection_check::Report, String> {
    tauri::async_runtime::spawn_blocking(|| {
        crate::auth::http_client().map(|client| crate::connection_check::run(&client))
    })
    .await
    .map_err(|_| "Connection check worker unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
async fn connection_ping() -> std::result::Result<crate::connection_check::Probe, String> {
    tauri::async_runtime::spawn_blocking(|| {
        crate::auth::http_client().map(|client| crate::connection_check::ping(&client))
    })
    .await
    .map_err(|_| "Connection check worker unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
fn lyssna_cancel_sign_in() {
    LYSSNA_SIGN_IN_CANCELLED.store(true, Ordering::Relaxed);
}
#[tauri::command]
async fn lyssna_sign_out(app: tauri::AppHandle) -> std::result::Result<(), String> {
    let signed_out = tauri::async_runtime::spawn_blocking(|| {
        crate::lyssna_account::sign_out(&crate::auth::http_client()?)
    })
    .await
    .map_err(|_| "Lyssna account worker unavailable".to_owned())?
    .map_err(error);
    let _ = app.emit("lyssna", json!({"type":"lyssna_account"}));
    signed_out
}
#[tauri::command]
fn lyssna_act_as() -> Option<crate::lyssna_account::ActAs> {
    crate::lyssna_account::act_as()
}
#[tauri::command]
async fn lyssna_act_as_find(
    query: String,
) -> std::result::Result<Vec<crate::lyssna_account::ActAsMatch>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::lyssna_account::find_act_as(&crate::auth::http_client()?, &query)
    })
    .await
    .map_err(|_| "Lyssna account worker unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
fn lyssna_act_as_set(
    app: tauri::AppHandle,
    id: String,
    username: String,
) -> std::result::Result<crate::lyssna_account::ActAs, String> {
    let chosen = crate::lyssna_account::set_act_as(&id, &username).map_err(error)?;
    let _ = app.emit("lyssna", json!({"type":"lyssna_account"}));
    Ok(chosen)
}
#[tauri::command]
fn lyssna_act_as_clear(app: tauri::AppHandle) {
    crate::lyssna_account::clear_act_as();
    let _ = app.emit("lyssna", json!({"type":"lyssna_account"}));
}
#[tauri::command]
async fn local_track_isrc(track: Track) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::local_isrc::isrc(&crate::auth::http_client().ok()?, &track)
    })
    .await
    .ok()
    .flatten()
}
/// Local files that can play in place of songs Spotify won't.
#[tauri::command]
async fn stand_ins(
    tracks: Vec<Track>,
    state: State<'_, Desktop>,
) -> std::result::Result<HashMap<String, Track>, String> {
    if tracks.len() > LISTED_CONTEXT_LIMIT {
        return Err("Too many songs at once".into());
    }
    let files = crate::local_files::tracks();
    if files.is_empty() {
        return Ok(HashMap::new());
    }
    let controls = signed_in_controls(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::stand_ins::find(&tracks, &files, |uri| controls.stand_in_isrc(uri))
    })
    .await
    .map_err(|_| "Local Files are unavailable".to_owned())
}
/// The recording's ISRC: its own tag, Spotify's, or a confident match.
#[tauri::command]
async fn track_isrc(
    track: Track,
    state: State<'_, Desktop>,
) -> std::result::Result<Option<String>, String> {
    if let Some(isrc) = track.isrc.as_deref().and_then(crate::local_isrc::normalize) {
        return Ok(Some(isrc));
    }
    let controls = (!track.is_local && track.uri.starts_with("spotify:"))
        .then(|| signed_in_controls(&state))
        .transpose()?;
    tauri::async_runtime::spawn_blocking(move || match controls {
        Some(controls) => controls.isrc(&track.uri),
        None if track.is_local => Ok(crate::local_isrc::isrc(
            &crate::auth::http_client()?,
            &track,
        )),
        None => Ok(crate::local_isrc::ytm_submission_isrc(
            &crate::auth::http_client()?,
            &track,
        )),
    })
    .await
    .map_err(|_| "ISRC lookup unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
async fn release_fields(
    uri: String,
    state: State<'_, Desktop>,
) -> std::result::Result<Vec<crate::release_meta::Field>, String> {
    let controls = signed_in_controls(&state)?;
    tauri::async_runtime::spawn_blocking(move || controls.release_fields(&uri))
        .await
        .map_err(|_| "Release details unavailable".to_owned())?
        .map_err(error)
}
#[tauri::command]
async fn local_match_isrc(
    track: Track,
    value: String,
    state: State<'_, Desktop>,
) -> std::result::Result<String, String> {
    let matched = track.clone();
    let isrc = tauri::async_runtime::spawn_blocking(move || {
        crate::local_isrc::match_by_hand(&crate::auth::http_client()?, &matched, &value)
    })
    .await
    .map_err(|_| "Lyssna account worker unavailable".to_owned())?
    .map_err(error)?;
    lyssna_changed(&state, &track);
    Ok(isrc)
}
#[tauri::command]
async fn local_suggest_isrc(
    track: Track,
) -> std::result::Result<Option<crate::local_isrc::Suggestion>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::local_isrc::suggest(&crate::auth::http_client()?, &track)
    })
    .await
    .map_err(|_| "Lyssna account worker unavailable".to_owned())?
    .map_err(error)
}
#[derive(Serialize)]
struct RecordingMatch {
    isrc: String,
    /// False when nothing confirmed the code, so nothing was saved.
    verified: bool,
}
/// Matches a local file by an ISRC, a song link or an album link.
#[tauri::command]
async fn local_match_recording(
    track: Track,
    value: String,
    state: State<'_, Desktop>,
) -> std::result::Result<RecordingMatch, String> {
    let controls = signed_in_controls(&state).ok();
    let matched = track.clone();
    let found = tauri::async_runtime::spawn_blocking(move || -> Result<RecordingMatch> {
        let isrcs_of = |song: &Track| {
            controls
                .as_ref()
                .and_then(|controls| controls.isrcs(&song.uri).ok())
                .unwrap_or_default()
        };
        let known = |isrc| RecordingMatch {
            isrc,
            verified: true,
        };
        if let Some(album) = crate::local_isrc::spotify_album_id(&value) {
            let controls = controls
                .as_ref()
                .context("Sign in to Spotify to use an album link")?;
            let (songs, _) = release_songs(controls, &album)?;
            return crate::local_isrc::match_among(&matched, &songs, isrcs_of).map(known);
        }
        crate::local_isrc::match_by_hand(&crate::auth::http_client()?, &matched, &value)
            .map(known)
            .or_else(|problem| {
                crate::local_isrc::normalize(&value)
                    .map(|isrc| RecordingMatch {
                        isrc,
                        verified: false,
                    })
                    .ok_or(problem)
            })
    })
    .await
    .map_err(|_| "Lyssna account worker unavailable".to_owned())?
    .map_err(error)?;
    if found.verified {
        lyssna_changed(&state, &track);
    }
    Ok(found)
}
#[tauri::command]
async fn local_confirm_isrc(
    track: Track,
    value: String,
    state: State<'_, Desktop>,
) -> std::result::Result<String, String> {
    let matched = track.clone();
    let isrc = tauri::async_runtime::spawn_blocking(move || {
        crate::local_isrc::confirm_by_hand(&matched, &value)
    })
    .await
    .map_err(|_| "Lyssna account worker unavailable".to_owned())?
    .map_err(error)?;
    lyssna_changed(&state, &track);
    Ok(isrc)
}
#[tauri::command]
async fn lyssna_review(
    method: crate::lyssna_account::ReviewMethod,
    path: String,
    body: Option<serde_json::Value>,
) -> std::result::Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::lyssna_account::review(&crate::auth::http_client()?, method, &path, body)
    })
    .await
    .map_err(|_| "Lyssna account worker unavailable".to_owned())?
    .map_err(error)
}
/// Follows a review event stream, passing its events to the window as
/// `review_event`s under the given name.
#[tauri::command]
fn lyssna_review_watch(
    app: tauri::AppHandle,
    stream: String,
    path: String,
) -> std::result::Result<(), String> {
    let name = stream.clone();
    crate::lyssna_account::watch_review(stream, &path, move |event, data| {
        let _ = app.emit(
            "lyssna",
            json!({"type":"review_event","stream":name,"event":event,"data":data}),
        );
    })
    .map_err(error)
}
#[tauri::command]
fn lyssna_review_unwatch(stream: String) {
    crate::lyssna_account::unwatch_review(&stream);
}

#[tauri::command]
async fn lyssna_check_submission_track(
    uri: String,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    let Some(video_id) = crate::providers::strip_ytm_track_uri(&uri).map(str::to_owned) else {
        return Ok(());
    };
    let bridge = state.0.ytm_bridge.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::providers::ytm::innertube::require_audio_for_submission(&bridge, &video_id)
    })
    .await
    .map_err(error)?
    .map_err(error)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn lyssna_submit(
    ttml: Option<String>,
    authored_at: Option<String>,
    apple_original: Option<crate::lyrics::AppleOriginal>,
    format: Option<crate::lyssna_account::FormatChoice>,
    assist: Option<serde_json::Value>,
    track: Track,
    review_isrc: Option<String>,
    spotify_uri: Option<String>,
    resend: Option<crate::lyssna_account::Resend>,
    app: tauri::AppHandle,
    state: State<'_, Desktop>,
) -> std::result::Result<crate::lyssna_account::Submission, String> {
    let controls = state.0.controls.clone();
    let bridge = state.0.ytm_bridge.clone();
    let mut submitted = track.clone();
    let upload = crate::lyssna_account::Upload {
        ttml,
        authored_at,
        apple_original,
        format,
        assist,
    };
    let acting = crate::lyssna_account::act_as();
    let (result, isrc) = tauri::async_runtime::spawn_blocking(move || {
        let client = crate::auth::http_client()?;
        if is_youtube_music(&track) {
            let video_id = crate::providers::strip_ytm_track_uri(&track.uri)
                .context("Invalid YouTube Music track")?;
            crate::providers::ytm::innertube::require_audio_for_submission(&bridge, video_id)?;
        }
        let recording = submission_recording(&client, &controls, &track, review_isrc, spotify_uri)?;
        let submission = crate::lyssna_account::submit(
            &client,
            &upload,
            &track,
            &recording,
            resend.as_ref(),
            acting.as_ref(),
        )?;
        // A file not on Spotify has no cover the website can find, so the
        // one in its tags goes along.
        if track.is_local
            && recording.spotify_id.is_none()
            && let Some(song) = submission.song_id.as_deref()
            && let Some((picture, mime)) = crate::local_files::track_cover(&track)
            && let Err(failure) = crate::lyssna_account::upload_cover(&client, song, picture, mime)
        {
            crate::native::diagnostic(&format!("cover upload for {song} failed: {failure:#}"));
        }
        let isrc = recording
            .isrcs
            .iter()
            .find_map(|code| crate::local_isrc::normalize(code));
        Ok::<_, anyhow::Error>((submission, isrc))
    })
    .await
    .map_err(|_| "Lyssna account worker unavailable".to_owned())?
    .map_err(error)?;
    submitted.isrc = isrc.or(submitted.isrc);
    follow_source_order(&submitted);
    let shown = result.status == "approved"
        || lock(&state.0.snapshot).is_ok_and(|snapshot| snapshot.settings.lyrics_display_uncurated);
    let revision = result.head_revision_id.clone().filter(|_| shown);
    lyssna_changed(&state, &submitted);
    if let Some(revision) = revision {
        await_published(&app, submitted, revision);
    }
    Ok(result)
}

/// The credit these lyrics would earn, asked before they are submitted.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn lyssna_credit_preview(
    ttml: Option<String>,
    authored_at: Option<String>,
    apple_original: Option<crate::lyrics::AppleOriginal>,
    format: Option<crate::lyssna_account::FormatChoice>,
    assist: Option<serde_json::Value>,
    track: Track,
    review_isrc: Option<String>,
    spotify_uri: Option<String>,
    state: State<'_, Desktop>,
) -> std::result::Result<Option<serde_json::Value>, String> {
    let controls = state.0.controls.clone();
    let upload = crate::lyssna_account::Upload {
        ttml,
        authored_at,
        apple_original,
        format,
        assist,
    };
    let acting = crate::lyssna_account::act_as();
    tauri::async_runtime::spawn_blocking(move || {
        let client = crate::auth::http_client()?;
        let recording = submission_recording(&client, &controls, &track, review_isrc, spotify_uri)?;
        crate::lyssna_account::credit_preview(&client, &upload, &track, &recording, acting.as_ref())
    })
    .await
    .map_err(|_| "Lyssna account worker unavailable".to_owned())?
    .map_err(error)
}

fn submission_recording(
    client: &reqwest::blocking::Client,
    controls: &native::NativeControls,
    track: &Track,
    review_isrc: Option<String>,
    spotify_uri: Option<String>,
) -> anyhow::Result<crate::lyssna_account::Recording> {
    let isrcs = submission_isrcs(client, controls, track, review_isrc, spotify_uri.clone())?;
    Ok(crate::lyssna_account::Recording {
        spotify_id: submission_spotify_id(controls, track, &isrcs, spotify_uri.as_deref()),
        isrcs,
    })
}

fn is_youtube_music(track: &Track) -> bool {
    track.provider_id() == crate::providers::ProviderId::YouTubeMusic
        || track.uri.starts_with("ytm:track:")
}

fn submission_isrcs(
    client: &reqwest::blocking::Client,
    controls: &native::NativeControls,
    track: &Track,
    review_isrc: Option<String>,
    spotify_uri: Option<String>,
) -> anyhow::Result<Vec<String>> {
    Ok(if let Some(isrc) = review_isrc {
        vec![crate::local_isrc::normalize(&isrc).context("Invalid ISRC for this review")?]
    } else if let Some(uri) = spotify_uri {
        spotify_upload_isrcs(client, controls, &uri, None)
    } else if is_youtube_music(track) {
        crate::local_isrc::ytm_submission_isrc(client, track)
            .into_iter()
            .collect()
    } else if track.is_local {
        crate::local_isrc::isrc(client, track).into_iter().collect()
    } else {
        spotify_upload_isrcs(client, controls, &track.uri, track.isrc.as_deref())
    })
}

/// The song's own Spotify ID, or for a YouTube Music song or local file the
/// one its ISRC leads to.
fn submission_spotify_id(
    controls: &native::NativeControls,
    track: &Track,
    isrcs: &[String],
    spotify_uri: Option<&str>,
) -> Option<String> {
    [spotify_uri, Some(track.uri.as_str())]
        .into_iter()
        .flatten()
        .find_map(spotify_track_id)
        .map(str::to_owned)
        .or_else(|| {
            let found = spotify_by_isrc(controls, isrcs, track.duration_ms)?;
            spotify_track_id(&found.uri).map(str::to_owned)
        })
}

fn spotify_track_id(uri: &str) -> Option<&str> {
    uri.strip_prefix("spotify:track:")
        .filter(|id| crate::providers::is_valid_spotify_id(id))
}

/// Spotify's search is ranked rather than exact, so a result counts only when
/// its own metadata carries the ISRC.
fn spotify_by_isrc(
    controls: &native::NativeControls,
    isrcs: &[String],
    duration_ms: u64,
) -> Option<Track> {
    isrcs
        .iter()
        .filter_map(|isrc| crate::local_isrc::normalize(isrc))
        .take(2)
        .find_map(|code| {
            let query = format!("isrc:{code}");
            let results = controls
                .run(async move |session| crate::search::catalogue(session, &query).await)
                .inspect_err(|failure| {
                    crate::native::diagnostic(&format!("spotify search {code} failed: {failure:#}"))
                })
                .ok()?;
            let apart = |found: &Track| match (found.duration_ms, duration_ms) {
                (0, _) | (_, 0) => 0,
                (found, wanted) => found.abs_diff(wanted),
            };
            let matches = results
                .tracks
                .into_iter()
                .filter(|found| spotify_track_id(&found.uri).is_some() && apart(found) <= 5_000)
                .take(5)
                .filter(|found| {
                    controls
                        .isrcs(&found.uri)
                        .unwrap_or_default()
                        .iter()
                        .any(|isrc| crate::local_isrc::normalize(isrc).as_ref() == Some(&code))
                })
                .collect();
            closest_playable(Some(controls), matches, duration_ms)
        })
}

/// Spotify often lists one recording on several releases, some of them gone or
/// closed to this account.
fn closest_playable(
    controls: Option<&native::NativeControls>,
    mut tracks: Vec<Track>,
    duration_ms: u64,
) -> Option<Track> {
    if duration_ms > 0 {
        tracks.sort_by_key(|track| track.duration_ms.abs_diff(duration_ms));
    }
    let plays = |track: &Track| {
        controls.is_some_and(|controls| matches!(controls.restriction(&track.uri), Ok(None)))
    };
    let at = if tracks.len() > 1 {
        tracks.iter().take(5).position(plays).unwrap_or(0)
    } else {
        0
    };
    (at < tracks.len()).then(|| tracks.swap_remove(at))
}

// The creator re-checks the draft after each edit; the recording's ISRCs
// stay the same, so they are looked up once per song.
static FORMAT_CHECK_ISRCS: std::sync::Mutex<Option<(String, Vec<String>)>> =
    std::sync::Mutex::new(None);

#[tauri::command]
async fn lyssna_syllables(
    etag: Option<String>,
) -> std::result::Result<Option<(String, String)>, String> {
    lyssna_guide("syllables", etag).await
}

#[tauri::command]
async fn lyssna_capitals(
    etag: Option<String>,
) -> std::result::Result<Option<(String, String)>, String> {
    lyssna_guide("capitals", etag).await
}

async fn lyssna_guide(
    name: &'static str,
    etag: Option<String>,
) -> std::result::Result<Option<(String, String)>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::lyssna_account::guide(&crate::auth::http_client()?, name, etag)
    })
    .await
    .map_err(|_| "Lyssna guide worker unavailable".to_owned())?
    .map_err(error)
}

#[tauri::command]
async fn lyssna_format_check(
    ttml: String,
    track: Track,
    review_isrc: Option<String>,
    spotify_uri: Option<String>,
    format: Option<crate::lyssna_account::FormatChoice>,
    state: State<'_, Desktop>,
) -> std::result::Result<Option<serde_json::Value>, String> {
    let controls = state.0.controls.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let client = crate::auth::http_client()?;
        let key = format!("{}|{review_isrc:?}|{spotify_uri:?}", track.uri);
        let cached = FORMAT_CHECK_ISRCS
            .lock()
            .ok()
            .and_then(|cache| cache.clone())
            .filter(|(known, _)| *known == key)
            .map(|(_, isrcs)| isrcs);
        let isrcs = match cached {
            Some(isrcs) => isrcs,
            None => {
                let isrcs = submission_isrcs(&client, &controls, &track, review_isrc, spotify_uri)
                    .unwrap_or_default();
                if !isrcs.is_empty()
                    && let Ok(mut cache) = FORMAT_CHECK_ISRCS.lock()
                {
                    *cache = Some((key, isrcs.clone()));
                }
                isrcs
            }
        };
        let artists: Vec<String> = track
            .artists
            .iter()
            .map(|artist| artist.name.clone())
            .collect();
        crate::lyssna_account::format_check(
            &client,
            &ttml,
            &isrcs,
            &track.name,
            &artists,
            track
                .uri
                .starts_with("spotify:track:")
                .then(|| track.album.uri.strip_prefix("spotify:album:"))
                .flatten(),
            &format.unwrap_or_default(),
        )
    })
    .await
    .map_err(|_| "Lyssna account worker unavailable".to_owned())?
    .map_err(error)
}

fn spotify_upload_isrcs(
    client: &reqwest::blocking::Client,
    controls: &native::NativeControls,
    uri: &str,
    known_isrc: Option<&str>,
) -> Vec<String> {
    let codes: Vec<_> = controls
        .isrcs(uri)
        .inspect_err(|failure| {
            crate::native::diagnostic(&format!("isrc lookup {uri} failed: {failure:#}"))
        })
        .unwrap_or_default()
        .into_iter()
        .filter_map(|isrc| crate::local_isrc::normalize(&isrc))
        .collect();
    if !codes.is_empty() {
        return codes;
    }
    if let Some(isrc) = known_isrc.and_then(crate::local_isrc::normalize) {
        return vec![isrc];
    }
    crate::local_isrc::spotify_catalogue_track(client, uri)
        .ok()
        .flatten()
        .map_or_else(Vec::new, |entry| entry.isrcs)
}
/// A source chosen for the song would hide what was just published.
fn follow_source_order(track: &Track) {
    if crate::lyric_sources::song_source(&track.uri).is_some_and(|source| source != "lyssna") {
        let _ = crate::lyric_sources::set_song_source(&track.uri, None);
    }
}
/// Drops a song's saved lyrics answers so newly published Lyssna lyrics show
/// without a manual refresh, refetching at once if the song is playing.
fn lyssna_changed(state: &State<'_, Desktop>, track: &Track) {
    crate::lyssna_lyrics::mark_changed(track);
    let _ = state
        .0
        .lyrics
        .send(LyricCommand::ForgetCached(track.clone()));
    let playing = lock(&state.0.snapshot)
        .ok()
        .and_then(|snapshot| snapshot.playback.item.clone())
        .filter(|item| item.uri == track.uri);
    if let Some(mut item) = playing {
        item.isrc = track.isrc.clone().or(item.isrc);
        let _ = state.0.commands.send(Command::FetchLyrics(item));
    }
}
/// Lyssna can answer with the old lyrics for a few seconds after new ones go
/// in, so the song is asked for again until they arrive.
fn await_published(app: &tauri::AppHandle, track: Track, revision: String) {
    crate::lyssna_lyrics::await_revision(&revision);
    let app = app.clone();
    std::thread::spawn(move || {
        for wait in [1_500, 5_000, 15_000] {
            std::thread::sleep(Duration::from_millis(wait));
            if !crate::lyssna_lyrics::awaits_revision(&revision) {
                return;
            }
            lyssna_changed(&app.state::<Desktop>(), &track);
        }
    });
}
#[tauri::command]
async fn lyssna_mark_instrumental(
    track: Track,
    instrumental: Option<bool>,
    state: State<'_, Desktop>,
) -> std::result::Result<serde_json::Value, String> {
    if track.is_local {
        return Err("Only Spotify songs can be marked instrumental".into());
    }
    let controls = state.0.controls.clone();
    let uri = track.uri.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let isrcs = controls.isrcs(&uri)?;
        crate::lyssna_account::set_instrumental(&crate::auth::http_client()?, &isrcs, instrumental)
    })
    .await
    .map_err(|_| "Lyssna account worker unavailable".to_owned())?
    .map_err(error)?;
    lyssna_changed(&state, &track);
    Ok(result)
}
/// Lyssna's seasonal calendar, so songs with lyrics from elsewhere get
/// the effects too.
#[tauri::command]
async fn lyssna_gimmicks() -> std::result::Result<Option<serde_json::Value>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        crate::lyssna_lyrics::seasonal_calendar(&crate::auth::http_client()?)
    })
    .await
    .map_err(|_| "Lyssna worker unavailable".to_owned())?
    .map_err(error)
}
/// An admin's decision that a song is a winter song (`true`), never one
/// (`false`), or back to automatic (`None`). Marks the Lyssna song when
/// there is one, else every ISRC of the recording.
#[tauri::command]
async fn lyssna_mark_winter(
    track: Track,
    song_id: Option<String>,
    fits: Option<bool>,
    state: State<'_, Desktop>,
) -> std::result::Result<serde_json::Value, String> {
    if track.is_local && song_id.is_none() {
        return Err("Only Spotify songs can be marked as winter songs".into());
    }
    let controls = state.0.controls.clone();
    let uri = track.uri.clone();
    let known = track.isrc.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let client = crate::auth::http_client()?;
        let isrcs = if song_id.is_some() {
            Vec::new()
        } else {
            spotify_upload_isrcs(&client, &controls, &uri, known.as_deref())
        };
        crate::lyssna_account::mark_winter(&client, song_id.as_deref(), &isrcs, fits)
    })
    .await
    .map_err(|_| "Lyssna account worker unavailable".to_owned())?
    .map_err(error)?;
    lyssna_changed(&state, &track);
    Ok(result)
}
/// A search query for the other service: drops a remaster note, which
/// finds nothing there, but keeps versions such as "- DJ Edit".
fn counterpart_query(track: &Track) -> String {
    let title = match track.name.split_once(" - ") {
        Some((head, tail)) if tail.to_lowercase().contains("remaster") => head,
        _ => track.name.as_str(),
    };
    let artist = track
        .artists
        .first()
        .map_or("", |artist| artist.name.trim_end_matches(" - Topic"));
    format!("{title} {artist}")
}
/// The YouTube Music copy of a Spotify song, so a song picked outside the
/// app keeps playing on YouTube Music while that is the service in use, and
/// search can offer it in the service dropdown.
#[tauri::command]
async fn ytm_match_spotify(
    uri: String,
    state: State<'_, Desktop>,
) -> std::result::Result<Track, String> {
    if !uri.starts_with("spotify:track:") {
        return Err("Not a Spotify song".into());
    }
    let controls = state.0.controls.clone();
    let bridge = state.0.ytm_bridge.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Track> {
        let client = crate::auth::http_client()?;
        let catalogue = crate::local_isrc::spotify_catalogue_track(&client, &uri)
            .ok()
            .flatten();
        let recording = controls.track(&uri).or_else(|_| {
            catalogue
                .as_ref()
                .map(|entry| entry.track.clone())
                .context("Spotify track metadata unavailable")
        })?;
        let mut isrcs = spotify_upload_isrcs(&client, &controls, &uri, recording.isrc.as_deref());
        if let Some(entry) = &catalogue {
            for isrc in &entry.isrcs {
                if !isrcs.contains(isrc) {
                    isrcs.push(isrc.clone());
                }
            }
        }
        let results = crate::providers::ytm::innertube::search_catalogue(
            &bridge,
            &counterpart_query(&recording),
        )?;
        let found = crate::local_isrc::match_recording(
            &recording,
            &isrcs,
            &results.tracks,
            "ytm:track:",
            |candidate| crate::local_isrc::resolve_non_spotify_all(&client, candidate),
        );
        found
            .and_then(|uri| results.tracks.into_iter().find(|track| track.uri == uri))
            .with_context(|| format!("“{}” isn't on YouTube Music", recording.name))
    })
    .await
    .map_err(|_| "YouTube Music worker unavailable".to_owned())?
    .map_err(error)
}
/// The Spotify copy of a YouTube Music song: found by its ISRC when Lyssna
/// can tell it, else by title and artist.
#[tauri::command]
async fn spotify_match_ytm(
    track: Track,
    state: State<'_, Desktop>,
) -> std::result::Result<Track, String> {
    if !track.uri.starts_with("ytm:track:") {
        return Err("Not a YouTube Music song".into());
    }
    let controls = signed_in_controls(&state)?;
    tauri::async_runtime::spawn_blocking(move || -> Result<Track> {
        let client = crate::auth::http_client()?;
        let isrcs = crate::local_isrc::resolve_non_spotify_all(&client, &track);
        let search = |query: String| {
            controls.run(async move |session| crate::search::catalogue(session, &query).await)
        };
        let no_isrcs = |_: &Track| Vec::new();
        for code in isrcs.iter().take(2) {
            let results = search(format!("isrc:{code}"))?;
            if let Some(uri) = crate::local_isrc::match_recording(
                &track,
                &[],
                &results.tracks,
                "spotify:track:",
                no_isrcs,
            ) {
                return results
                    .tracks
                    .into_iter()
                    .find(|found| found.uri == uri)
                    .context("Spotify match vanished");
            }
        }
        let results = search(counterpart_query(&track))?;
        let found = crate::local_isrc::match_recording(
            &track,
            &isrcs,
            &results.tracks,
            "spotify:track:",
            |candidate| controls.isrcs(&candidate.uri).unwrap_or_default(),
        );
        found
            .and_then(|uri| results.tracks.into_iter().find(|found| found.uri == uri))
            .with_context(|| format!("“{}” isn't on Spotify", track.name))
    })
    .await
    .map_err(|_| "Spotify worker unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
async fn lyssna_request_lyrics(track: Track) -> std::result::Result<i64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::lyssna_account::request_lyrics(&crate::auth::http_client()?, &track)
    })
    .await
    .map_err(|_| "Lyssna account worker unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
fn lyssna_published(
    app: tauri::AppHandle,
    track: Track,
    revision: Option<String>,
    state: State<'_, Desktop>,
) {
    // A loaded TTML outranks every source, so it would hide what was approved.
    let _ = state.0.lyrics.send(LyricCommand::Forget(track.clone()));
    follow_source_order(&track);
    lyssna_changed(&state, &track);
    if let Some(revision) = revision {
        await_published(&app, track, revision);
    }
}
#[tauri::command]
async fn lyssna_backfill_isrc(
    app: tauri::AppHandle,
    state: State<'_, Desktop>,
) -> std::result::Result<crate::lyssna_account::IsrcBackfill, String> {
    let controls = state.0.controls.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::lyssna_account::backfill_isrc(
            &crate::auth::http_client()?,
            |spotify| {
                controls
                    .isrc(&format!("spotify:track:{spotify}"))
                    .inspect_err(|failure| {
                        crate::native::diagnostic(&format!(
                            "isrc lookup {spotify} failed: {failure:#}"
                        ))
                    })
                    .ok()
                    .flatten()
            },
            |done, total| {
                let _ = app.emit(
                    "lyssna",
                    json!({"type":"lyssna_backfill","done":done,"total":total}),
                );
            },
        )
    })
    .await
    .map_err(|_| "Lyssna account worker unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
async fn lyssna_voice_colors(names: Vec<String>) -> std::result::Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::lyssna_account::voice_colors(&crate::auth::http_client()?, &names)
    })
    .await
    .map_err(|_| "Singer colours unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
async fn genius_lyrics(
    track: Track,
    link: Option<crate::genius::Link>,
    state: State<'_, Desktop>,
) -> std::result::Result<serde_json::Value, String> {
    let controls = state.0.controls.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let client = crate::auth::http_client()?;
        let track = with_recording(&client, &controls, track);
        crate::genius::lyrics(&client, &track, link.as_ref())
    })
    .await
    .map_err(|_| "Genius lookup unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
async fn genius_align(
    track: Track,
    link: Option<crate::genius::Link>,
    request: serde_json::Value,
    state: State<'_, Desktop>,
) -> std::result::Result<serde_json::Value, String> {
    let controls = state.0.controls.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let client = crate::auth::http_client()?;
        let track = if request.get("genius_text").is_some() {
            track
        } else {
            with_recording(&client, &controls, track)
        };
        crate::genius::align(&client, &track, link.as_ref(), request)
    })
    .await
    .map_err(|_| "Genius lookup unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
async fn genius_romanized(
    track: Track,
    state: State<'_, Desktop>,
) -> std::result::Result<String, String> {
    let controls = state.0.controls.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let client = crate::auth::http_client()?;
        let track = with_recording(&client, &controls, track);
        crate::genius::romanized(&client, &track)
    })
    .await
    .map_err(|_| "Genius lookup unavailable".to_owned())?
    .map_err(error)
}
/// The song with its recording's ISRC, which Lyssna keeps Genius pages under.
fn with_recording(
    client: &reqwest::blocking::Client,
    controls: &native::NativeControls,
    mut track: Track,
) -> Track {
    if let Ok(isrcs) = submission_isrcs(client, controls, &track, None, None) {
        track.isrc = isrcs.into_iter().next().or(track.isrc);
    }
    track
}
#[derive(serde::Serialize)]
struct GeniusMatch {
    /// Missing when Lyssna can't tell which recording this is.
    isrc: Option<String>,
    page: Option<serde_json::Value>,
    acting: bool,
}
#[tauri::command]
async fn genius_match(
    track: Track,
    state: State<'_, Desktop>,
) -> std::result::Result<GeniusMatch, String> {
    let controls = state.0.controls.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let client = crate::auth::http_client()?;
        let isrc = with_recording(&client, &controls, track)
            .isrc
            .as_deref()
            .and_then(crate::local_isrc::normalize);
        let page = match &isrc {
            Some(isrc) => crate::lyssna_account::genius_match(&client, isrc)?,
            None => None,
        };
        Ok::<_, anyhow::Error>(GeniusMatch {
            isrc,
            page,
            acting: crate::lyssna_account::act_as().is_some(),
        })
    })
    .await
    .map_err(|_| "Genius lookup unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
async fn set_genius_match(
    isrc: String,
    link: Option<crate::genius::Link>,
    none: bool,
) -> std::result::Result<(), String> {
    if crate::lyssna_account::act_as().is_some() {
        return Err("Stop acting as another account to change Genius links".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let page = if none {
            Some(serde_json::json!({ "none": true }))
        } else {
            link.map(serde_json::to_value).transpose()?
        };
        crate::lyssna_account::set_genius_match(&crate::auth::http_client()?, &isrc, page)
    })
    .await
    .map_err(|_| "Genius lookup unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
async fn translate_english(
    track: Option<Track>,
    link: Option<crate::genius::Link>,
    lines: Vec<String>,
    state: State<'_, Desktop>,
) -> std::result::Result<crate::translate::Translated, String> {
    let controls = state.0.controls.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let client = crate::auth::http_client()?;
        let track = track.map(|track| with_recording(&client, &controls, track));
        crate::translate::english(&client, track.as_ref(), link.as_ref(), &lines)
    })
    .await
    .map_err(|_| "Translation unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
async fn translate_lyrics(
    lines: Vec<String>,
    language: String,
) -> std::result::Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::translate::lyrics(&crate::auth::http_client()?, &lines, &language)
    })
    .await
    .map_err(|_| "Translation unavailable".to_owned())?
    .map_err(error)
}
/// Plays the 32-bit float samples in the body, headed by their group and the
/// clock time they start at.
#[tauri::command]
fn play_effect(
    request: tauri::ipc::Request<'_>,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    let invalid = || "Invalid sound".to_owned();
    let header = |name: &str| request.headers().get(name)?.to_str().ok();
    let id = header("effect-id")
        .and_then(|id| id.parse().ok())
        .ok_or_else(invalid)?;
    let at = header("effect-at")
        .and_then(|at| at.parse::<f64>().ok())
        .filter(|at| at.is_finite())
        .ok_or_else(invalid)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(invalid());
    };
    let samples = bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|sample| f32::from_le_bytes(*sample))
        .collect();
    let output = creator_output(&state)?.output_choice();
    state.0.effects.play(output, id, samples, at);
    Ok(())
}
#[tauri::command]
fn effect_level(id: u32, level: f32, state: State<'_, Desktop>) {
    state.0.effects.set_level(id, level);
}
#[tauri::command]
fn stop_effect(id: u32, state: State<'_, Desktop>) {
    state.0.effects.stop(id);
}
#[tauri::command]
fn creator_volume(volume: u8) {
    crate::creator_stream::set_volume(volume);
}
#[tauri::command]
fn stop_clip(state: State<'_, Desktop>) -> std::result::Result<(), String> {
    crate::creator_stream::supersede();
    if let Ok(buffer) = state.0.controls.audio_buffer() {
        buffer.stop_clip();
    }
    state.0.creator_files.output.stop_clip();
    let _ = state.0.ytm_bridge.send_command("stopClip", vec![]);
    Ok(())
}
/// Spotify Free plays up to High and has no crossfade. The chosen settings
/// stay saved and apply again on a Premium account.
static FREE_ACCOUNT: AtomicBool = AtomicBool::new(false);
fn apply_quality(settings: &crate::config::Settings) {
    let free = FREE_ACCOUNT.load(Ordering::Acquire);
    let playing = if free {
        settings.audio_quality.for_free()
    } else {
        settings.audio_quality
    };
    librespot_playback::player::BITRATE_KBPS.store(playing.kbps(), Ordering::Relaxed);
    crate::soloist::set_quality(playing.spotify_level());
    crate::offline_sync::set_quality(settings.download_quality.kbps());
}
/// TTML Creator repeats one song and stops at its end; a crossfade would
/// fade out its last seconds into its own start.
static CROSSFADE_HELD: AtomicBool = AtomicBool::new(false);
fn apply_crossfade(
    controls: &crate::native::NativeControls,
    account: &str,
    settings: &crate::config::Settings,
) {
    let seconds = if CROSSFADE_HELD.load(Ordering::Acquire) {
        0
    } else {
        settings.active_crossfade_seconds()
    };
    controls.set_crossfade(account, seconds, settings.crossfade_picked);
}
#[tauri::command]
fn hold_crossfade(held: bool, state: State<'_, Desktop>) -> std::result::Result<(), String> {
    CROSSFADE_HELD.store(held, Ordering::Release);
    let snapshot = lock(&state.0.snapshot).map_err(error)?;
    if let Some(profile) = snapshot.profile.as_ref() {
        apply_crossfade(&state.0.controls, &profile.id, &snapshot.settings);
    }
    Ok(())
}
#[tauri::command]
fn playback_speed(percent: u32, state: State<'_, Desktop>) -> std::result::Result<u32, String> {
    if percent != 100 && lock(&state.0.jam_commands).map_err(error)?.is_some() {
        return Err("Leave the Jam to change the speed".into());
    }
    let applied = crate::audio::set_playback_speed(percent);
    if state
        .0
        .providers
        .is_connected(crate::providers::ProviderId::YouTubeMusic)
    {
        let _ = state
            .0
            .ytm_bridge
            .send_command("setPlaybackRate", vec![json!(f64::from(applied) / 100.0)]);
    }
    crate::native::diagnostic(&format!("playback speed {applied}%"));
    Ok(applied)
}
#[tauri::command]
fn retry_audio(state: State<'_, Desktop>) -> std::result::Result<(), String> {
    state.0.commands.send(Command::RetryAudio).map_err(error)
}
#[tauri::command]
async fn test_audio_output(state: State<'_, Desktop>) -> std::result::Result<bool, String> {
    let name = {
        let snapshot = lock(&state.0.snapshot).map_err(error)?;
        snapshot
            .profile
            .as_ref()
            .context("Sign in first")
            .map_err(error)?;
        snapshot.settings.audio_output.clone()
    };
    tauri::async_runtime::spawn_blocking(move || crate::audio_output::test_sound(name))
        .await
        .map_err(error)?
        .map_err(error)?;
    Ok(true)
}
#[tauri::command]
fn refresh(app: tauri::AppHandle, state: State<'_, Desktop>) -> std::result::Result<(), String> {
    if lock(&state.0.snapshot).map_err(error)?.profile.is_none() {
        return Err("Sign in first".into());
    }
    let has_spotify = state
        .0
        .providers
        .is_connected(crate::providers::ProviderId::Spotify);
    let has_ytm = state
        .0
        .providers
        .is_connected(crate::providers::ProviderId::YouTubeMusic);
    if has_ytm {
        refresh_ytm_library(state.0.clone(), app.clone());
    }
    if !has_spotify {
        if has_ytm {
            let saved_vol = lock(&state.0.snapshot)
                .map(|s| s.settings.volume_percent.min(100))
                .unwrap_or(100);
            let ytm_device = Device {
                id: Some("ytm".into()),
                name: "YouTube Music".into(),
                is_active: true,
                volume_percent: Some(saved_vol),
                kind: "Computer".into(),
                platform: "YouTube Music".into(),
                ..Device::default()
            };
            let _ = app.emit(
                "lyssna",
                json!({ "type": "devices", "devices": [ytm_device] }),
            );
        }
        return Ok(());
    }
    state.0.commands.send(Command::Refresh).map_err(error)
}
#[tauri::command]
fn dislike_song(
    app: tauri::AppHandle,
    uri: String,
    disliked: bool,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    let video_id = crate::providers::strip_ytm_track_uri(&uri)
        .map(str::to_owned)
        .ok_or("Only YouTube Music songs can be disliked")?;
    let inner = state.0.clone();
    thread::spawn(move || {
        let outcome =
            crate::providers::ytm::innertube::set_disliked(&inner.ytm_bridge, &video_id, disliked);
        let _ = app.emit(
            "lyssna",
            json!({ "type": "disliked", "uri": uri, "disliked": disliked == outcome.is_ok() }),
        );
        let (message, failed) = match outcome {
            Ok(()) if disliked => (
                "YouTube Music will recommend this song less".to_owned(),
                false,
            ),
            Ok(()) => ("Dislike removed".to_owned(), false),
            Err(err) => (format!("Couldn't update the dislike: {err}"), true),
        };
        let _ = app.emit(
            "lyssna",
            json!({ "type": "notice", "message": message, "error": failed }),
        );
    });
    Ok(())
}
#[tauri::command]
fn save_item(
    app: tauri::AppHandle,
    uri: String,
    saved: bool,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    if let Some(video_id) = crate::providers::strip_ytm_track_uri(&uri).map(str::to_owned) {
        let inner = state.0.clone();
        let uri_clone = uri.clone();
        thread::spawn(move || {
            match crate::providers::ytm::innertube::set_like_status(
                &inner.ytm_bridge,
                &video_id,
                saved,
            ) {
                Ok(()) => {
                    let _ = app.emit(
                        "lyssna",
                        json!({ "type": "saved", "uri": uri_clone, "saved": saved }),
                    );
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": if saved { "Saved to Liked Songs" } else { "Removed from Liked Songs" },
                            "error": false,
                        }),
                    );
                    // Refresh open Liked Songs page if YouTube Music is the active view.
                    let reload_gen = inner.snapshot.lock().ok().and_then(|snap| {
                        let ytm_view = !inner
                            .providers
                            .is_connected(crate::providers::ProviderId::Spotify)
                            || selected_browse_provider(&snap)
                                == crate::providers::ProviderId::YouTubeMusic;
                        (snap.route == "liked" && ytm_view).then_some(snap.generation)
                    });
                    if let Some(generation) = reload_gen
                        && let Ok(tracks) =
                            crate::providers::ytm::innertube::liked_tracks(&inner.ytm_bridge)
                        && let Ok(mut snap) = inner.snapshot.lock()
                        && snap.generation == generation
                        && snap.route == "liked"
                    {
                        snap.loading = false;
                        snap.more = false;
                        snap.tracks = tracks.clone();
                        let _ = app.emit(
                            "lyssna",
                            json!({
                                "type": "tracks",
                                "key": "liked",
                                "generation": generation,
                                "offset": 0,
                                "tracks": tracks,
                                "more": false,
                            }),
                        );
                    }
                }
                Err(err) => {
                    crate::native::diagnostic(&format!(
                        "ytm save_item {uri_clone} failed: {err:#}"
                    ));
                    let _ = app.emit(
                        "lyssna",
                        json!({ "type": "saved", "uri": uri_clone, "saved": !saved }),
                    );
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": format!("Couldn't update YouTube Music likes: {err}"),
                            "error": true,
                        }),
                    );
                }
            }
        });
        return Ok(());
    }
    // Save/remove a YouTube Music playlist in Your Library (falling back to cloning tracks
    // into a personal playlist if YTM refuses to bookmark an auto-generated mix).
    if let Some(raw_playlist) = uri
        .strip_prefix("ytm:playlist:")
        .or_else(|| uri.strip_prefix("spotify:playlist:ytm:"))
        .filter(|raw| crate::providers::is_valid_ytm_entity_id(raw))
        .map(str::to_owned)
    {
        let fallback_title = lock(&state.0.snapshot)
            .ok()
            .and_then(|s| s.browse_info.as_ref().map(|i| i.title.clone()))
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| "Saved Playlist".to_owned());
        let fallback_tracks = lock(&state.0.snapshot)
            .ok()
            .map(|s| s.tracks.clone())
            .unwrap_or_default();
        let inner = state.0.clone();
        let uri_clone = uri.clone();
        thread::spawn(move || {
            let outcome = crate::providers::ytm::innertube::set_playlist_saved(
                &inner.ytm_bridge,
                &raw_playlist,
                saved,
            )
            .or_else(|err| {
                if saved && !fallback_tracks.is_empty() {
                    let vids = crate::providers::ytm::innertube::resolve_tracks_to_ytm_video_ids(
                        &inner.ytm_bridge,
                        &fallback_tracks,
                    );
                    if !vids.is_empty() {
                        crate::providers::ytm::innertube::create_playlist(
                            &inner.ytm_bridge,
                            &fallback_title,
                            &vids,
                        )
                        .map(|_| ())
                    } else {
                        Err(err)
                    }
                } else {
                    Err(err)
                }
            });
            match outcome {
                Ok(()) => {
                    let _ = app.emit(
                        "lyssna",
                        json!({ "type": "saved", "uri": uri_clone, "saved": saved }),
                    );
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": if saved { "Added to Your Library" } else { "Removed from Your Library" },
                            "error": false,
                        }),
                    );
                    refresh_ytm_library(inner, app);
                }
                Err(err) => {
                    crate::native::diagnostic(&format!(
                        "ytm save playlist {uri_clone} failed: {err:#}"
                    ));
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": format!("Couldn't update Your Library: {err}"),
                            "error": true,
                        }),
                    );
                }
            }
        });
        return Ok(());
    }
    if let Some(raw_album) = uri
        .strip_prefix("ytm:album:")
        .filter(|raw| crate::providers::is_valid_ytm_entity_id(raw))
        .map(str::to_owned)
    {
        let inner = state.0.clone();
        thread::spawn(move || {
            let outcome = crate::providers::ytm::innertube::set_album_saved(
                &inner.ytm_bridge,
                &raw_album,
                saved,
            );
            let _ = app.emit(
                "lyssna",
                json!({ "type": "saved", "uri": uri, "saved": saved == outcome.is_ok() }),
            );
            let (message, failed) = match outcome {
                Ok(()) if saved => ("Added to Your Library".to_owned(), false),
                Ok(()) => ("Removed from Your Library".to_owned(), false),
                Err(err) => {
                    crate::native::diagnostic(&format!("ytm save album {uri} failed: {err:#}"));
                    (format!("Couldn't update Your Library: {err}"), true)
                }
            };
            let _ = app.emit(
                "lyssna",
                json!({ "type": "notice", "message": message, "error": failed }),
            );
        });
        return Ok(());
    }
    // Follow / unfollow a YouTube Music artist channel.
    if let Some(raw_channel) = uri
        .strip_prefix("ytm:artist:")
        .or_else(|| uri.strip_prefix("spotify:artist:ytm:"))
        .filter(|raw| crate::providers::is_valid_ytm_entity_id(raw))
        .map(str::to_owned)
    {
        let inner = state.0.clone();
        let uri_clone = uri.clone();
        thread::spawn(move || {
            match crate::providers::ytm::innertube::set_channel_subscription(
                &inner.ytm_bridge,
                &raw_channel,
                saved,
            ) {
                Ok(()) => {
                    let _ = app.emit(
                        "lyssna",
                        json!({ "type": "saved", "uri": uri_clone, "saved": saved }),
                    );
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": if saved { "Following artist" } else { "Unfollowed artist" },
                            "error": false,
                        }),
                    );
                }
                Err(err) => {
                    let _ = app.emit(
                        "lyssna",
                        json!({ "type": "saved", "uri": uri_clone, "saved": !saved }),
                    );
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": format!("Couldn't update artist subscription: {err}"),
                            "error": true,
                        }),
                    );
                }
            }
        });
        return Ok(());
    }
    let has_spotify = state
        .0
        .providers
        .is_connected(crate::providers::ProviderId::Spotify);
    let has_ytm = state
        .0
        .providers
        .is_connected(crate::providers::ProviderId::YouTubeMusic);
    // Saving a Spotify playlist while only YouTube Music is connected: auto-match its songs
    // and create a matching playlist in YouTube Music so any playlist works seamlessly.
    if !has_spotify && has_ytm && uri.starts_with("spotify:playlist:") && saved {
        let (title, tracks) = lock(&state.0.snapshot)
            .map(|s| {
                let title = s
                    .browse_info
                    .as_ref()
                    .map(|i| i.title.clone())
                    .filter(|t| !t.trim().is_empty())
                    .unwrap_or_else(|| "Saved Playlist".to_owned());
                (title, s.tracks.clone())
            })
            .unwrap_or_else(|_| ("Saved Playlist".to_owned(), Vec::new()));
        let inner = state.0.clone();
        thread::spawn(move || {
            let vids = crate::providers::ytm::innertube::resolve_tracks_to_ytm_video_ids(
                &inner.ytm_bridge,
                &tracks,
            );
            match crate::providers::ytm::innertube::create_playlist(
                &inner.ytm_bridge,
                &title,
                &vids,
            ) {
                Ok(_) => {
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": format!("Added \"{title}\" to Your Library"),
                            "error": false,
                        }),
                    );
                    refresh_ytm_library(inner, app);
                }
                Err(err) => {
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": format!("Couldn't save playlist: {err}"),
                            "error": true,
                        }),
                    );
                }
            }
        });
        return Ok(());
    }
    if !has_spotify && has_ytm && uri.starts_with("spotify:track:") {
        let query = lock(&state.0.snapshot).ok().and_then(|snap| {
            snap.tracks
                .iter()
                .chain(snap.playback.item.iter())
                .find(|t| t.uri == uri)
                .map(|t| {
                    format!(
                        "{} {}",
                        t.name,
                        t.artists
                            .first()
                            .map(|a| a.name.as_str())
                            .unwrap_or_default()
                    )
                    .trim()
                    .to_owned()
                })
                .filter(|q| !q.is_empty())
        });
        if let Some(q) = query {
            let inner = state.0.clone();
            let uri_clone = uri.clone();
            thread::spawn(move || {
                let matched_vid =
                    crate::providers::ytm::innertube::search_catalogue(&inner.ytm_bridge, &q)
                        .ok()
                        .and_then(|res| res.tracks.into_iter().next())
                        .and_then(|t| {
                            crate::providers::strip_ytm_track_uri(&t.uri).map(str::to_owned)
                        });
                let Some(video_id) = matched_vid else {
                    let _ = app.emit(
                        "lyssna",
                        json!({ "type": "saved", "uri": uri_clone, "saved": !saved }),
                    );
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": "No YouTube Music match found to save.",
                            "error": true,
                        }),
                    );
                    return;
                };
                match crate::providers::ytm::innertube::set_like_status(
                    &inner.ytm_bridge,
                    &video_id,
                    saved,
                ) {
                    Ok(()) => {
                        let ytm_uri = crate::providers::ytm_track_uri(&video_id);
                        let _ = app.emit(
                            "lyssna",
                            json!({ "type": "saved", "uri": uri_clone, "saved": saved }),
                        );
                        let _ = app.emit(
                            "lyssna",
                            json!({ "type": "saved", "uri": ytm_uri, "saved": saved }),
                        );
                        let _ = app.emit(
                            "lyssna",
                            json!({
                                "type": "notice",
                                "message": if saved { "Saved to Liked Songs" } else { "Removed from Liked Songs" },
                                "error": false,
                            }),
                        );
                    }
                    Err(err) => {
                        crate::native::diagnostic(&format!(
                            "ytm save_item (from spotify) {uri_clone} failed: {err:#}"
                        ));
                        let _ = app.emit(
                            "lyssna",
                            json!({ "type": "saved", "uri": uri_clone, "saved": !saved }),
                        );
                        let _ = app.emit(
                            "lyssna",
                            json!({
                                "type": "notice",
                                "message": format!("Couldn't update YouTube Music likes: {err}"),
                                "error": true,
                            }),
                        );
                    }
                }
            });
            return Ok(());
        }
    }
    if !crate::collection::supports(&uri) {
        return Err("Choose a song, album or artist".into());
    }
    state
        .0
        .commands
        .send(Command::SetSaved { uri, saved })
        .map_err(error)
}
#[tauri::command]
async fn audio_outputs(state: State<'_, Desktop>) -> std::result::Result<Vec<String>, String> {
    if lock(&state.0.snapshot).map_err(error)?.profile.is_none() {
        return Err("Sign in first".to_owned());
    }
    tauri::async_runtime::spawn_blocking(crate::audio_output::devices)
        .await
        .map_err(|_| "Audio output worker unavailable".to_owned())?
        .map_err(error)
}
#[tauri::command]
fn default_settings() -> Settings {
    Settings::default()
}
#[tauri::command]
fn save_settings(
    settings: Settings,
    state: State<'_, Desktop>,
    app: tauri::AppHandle,
) -> std::result::Result<(), String> {
    apply_settings(settings, &state, &app)
}

/// Settings the native side changes by itself. A window that saves may hold
/// old copies, so the current values stay.
fn keep_native_settings(settings: &mut Settings, current: &Settings) {
    settings.client_id = current.client_id.clone();
    settings.volume_percent = current.volume_percent;
    settings.webview_mixer_volume = current.webview_mixer_volume;
    settings.offline_location = current.offline_location.clone();
    settings.shuffle = current.shuffle;
    settings.repeat = current.repeat.clone();
    // Set when YouTube Music signs in, which no window is told about. Saving
    // an old `false` kept the next launch from reconnecting.
    settings.ytm_connected = current.ytm_connected;
}

fn apply_settings(
    settings: Settings,
    state: &Desktop,
    app: &tauri::AppHandle,
) -> std::result::Result<(), String> {
    let result = || -> Result<()> {
        let mut snapshot = lock(&state.0.snapshot)?;
        let mut settings = settings;
        settings.lyrics_sources_layout = crate::lyric_sources::LAYOUT;
        settings.lyrics_pinned_footer_chosen = true;
        let output_changed = settings.audio_output != snapshot.settings.audio_output;
        if !["stable", "nightly"].contains(&settings.update_channel.as_str()) {
            settings.update_channel = "stable".into();
        }
        let channel_changed = settings.update_channel != snapshot.settings.update_channel;
        let podcasts_changed = settings.ytm_podcasts != snapshot.settings.ytm_podcasts;
        let local_changed = settings.show_local_files != snapshot.settings.show_local_files
            || settings.local_sources != snapshot.settings.local_sources;
        let sources_changed = settings.lyrics_source_order != snapshot.settings.lyrics_source_order
            || settings.lyrics_sources_disabled != snapshot.settings.lyrics_sources_disabled
            || settings.unison_spotify != snapshot.settings.unison_spotify
            || settings.lyrics_display_uncurated != snapshot.settings.lyrics_display_uncurated
            || settings.lyrics_apple_sync_preference
                != snapshot.settings.lyrics_apple_sync_preference;
        if output_changed {
            ensure!(snapshot.profile.is_some(), "Sign in first");
            ensure!(
                settings
                    .audio_output
                    .as_deref()
                    .is_none_or(crate::audio_output::valid_name),
                "Choose a valid audio output"
            );
        }
        keep_native_settings(&mut settings, &snapshot.settings);
        settings.last_view = snapshot.route.clone();
        settings.lyric_size = settings.lyric_size.clamp(18.0, 72.0);
        // 0 came from the earlier slider, where it meant off.
        settings.crossfade_seconds = match settings.crossfade_seconds {
            0 => 5,
            seconds => seconds.min(12),
        };
        settings.ui_zoom_percent = settings.ui_zoom_percent.clamp(75, 200);
        settings.lyric_offset_ms = settings.lyric_offset_ms.clamp(-10_000, 10_000);
        settings.clean_lyrics_options();
        settings.lyrics_source_order =
            crate::lyric_sources::normalize_order(&settings.lyrics_source_order);
        crate::config::clean_song_sorts(&mut settings.song_sorts);
        settings.lyrics_animator.clean();
        settings.local_sources.dedup_by(|a, b| a.path == b.path);
        settings.save()?;
        if local_changed {
            crate::local_files::rescan(&settings);
        }
        // A new channel is checked at once.
        if channel_changed {
            updater::set_channel(&settings.update_channel);
            if updater::DISABLED.is_none() {
                let _ = state.0.update_commands.send(updater::Command::Check);
            }
        }
        crate::lyric_sources::configure(
            &settings.lyrics_source_order,
            &settings.lyrics_sources_disabled,
            settings.lrcred_allow_ai_syncs,
            settings.unison_spotify,
        );
        crate::lyric_sources::set_apple_sync(&settings.lyrics_apple_sync_preference);
        crate::lyric_sources::UNCURATED.store(
            settings.lyrics_display_uncurated,
            std::sync::atomic::Ordering::Relaxed,
        );
        apply_quality(&settings);
        crate::providers::ytm::innertube::set_podcasts(settings.ytm_podcasts);
        if podcasts_changed {
            refresh_ytm_library(state.0.clone(), app.clone());
        }
        // Reload the playing song's lyrics so a source change shows at once;
        // each source keeps its own cache, so this is cheap.
        if sources_changed && let Some(track) = snapshot.playback.item.clone() {
            let _ = state.0.commands.send(Command::FetchLyrics(track));
        }
        if output_changed && let Some(profile) = snapshot.profile.as_ref() {
            state
                .0
                .controls
                .set_audio_output(&profile.id, settings.audio_output.clone());
        }
        if let Some(profile) = snapshot.profile.as_ref() {
            apply_crossfade(&state.0.controls, &profile.id, &settings);
        }
        if let Some(tray) = app.tray_by_id("main") {
            let _ = tray.set_visible(settings.keep_playing_on_close);
        }
        // Every window shows the same settings, so a change made in the
        // Cinema or popout window reaches the main one and the reverse.
        let _ = app.emit("lyssna", json!({"type":"settings","settings":&settings}));
        let soloist = settings.soloist;
        // Turning Soloist on makes it this computer's player, so what plays
        // here moves to it.
        let here = snapshot.playback.item.is_some()
            && snapshot.playback.device.name == native::device_name();
        let takeover = soloist && !snapshot.settings.soloist && (snapshot.keys_refused || here);
        let carry = takeover && !snapshot.keys_refused;
        let leaving = !soloist && snapshot.settings.soloist;
        snapshot.settings = settings;
        sync_ytm_discord_presence(&snapshot, &state.0.ytm_bridge);
        if leaving {
            keep_soloist_song(&mut snapshot, app);
        }
        drop(snapshot);
        set_soloist(&state.0, soloist);
        if takeover {
            state.0.soloist_carry.store(carry, Ordering::Release);
            state.0.soloist_takeover.store(true, Ordering::Release);
        }
        Ok(())
    };
    result().map_err(error)
}
#[tauri::command]
async fn export_settings_transfer(
    state: State<'_, Desktop>,
) -> std::result::Result<crate::settings_transfer::NativeExport, String> {
    let inner = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = crate::settings_transfer::TRANSFER_LOCK
            .lock()
            .map_err(|_| "Settings transfer is unavailable".to_owned())?;
        let settings = lock(&inner.snapshot).map_err(error)?.settings.clone();
        crate::settings_transfer::export(settings).map_err(error)
    })
    .await
    .map_err(|_| "Settings export worker failed".to_owned())?
}

#[tauri::command]
async fn previous_settings_backup()
-> std::result::Result<Option<crate::settings_transfer::NativeExport>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let _guard = crate::settings_transfer::TRANSFER_LOCK
            .lock()
            .map_err(|_| "Settings transfer is unavailable".to_owned())?;
        crate::settings_transfer::backup().map_err(error)
    })
    .await
    .map_err(|_| "Settings backup worker failed".to_owned())?
}

#[tauri::command]
fn has_settings_backup() -> bool {
    crate::config::data_dir()
        .is_ok_and(|directory| directory.join("transfer-backup.json").is_file())
}

#[tauri::command]
async fn import_settings_transfer(
    settings: Settings,
    lyrics: Vec<crate::settings_transfer::TransferLyrics>,
    preserved: serde_json::Value,
    window_preferences: std::collections::BTreeMap<String, String>,
    state: State<'_, Desktop>,
    app: tauri::AppHandle,
) -> std::result::Result<usize, String> {
    let inner = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = crate::settings_transfer::TRANSFER_LOCK
            .lock()
            .map_err(|_| "Settings transfer is unavailable".to_owned())?;
        let before = lock(&inner.snapshot).map_err(error)?.settings.clone();
        let count = lyrics.len();
        let mut transaction = crate::settings_transfer::ImportTransaction::begin(
            before,
            lyrics,
            preserved,
            window_preferences,
        )
        .map_err(error)?;
        if let Err(message) = apply_settings(settings, &Desktop(inner.clone()), &app) {
            transaction.rollback().map_err(|failure| {
                format!("{message}. Recovery failed: {failure}. Download the previous backup.")
            })?;
            return Err(message);
        }
        transaction.commit();
        if let Ok(snapshot) = lock(&inner.snapshot)
            && let Some(track) = snapshot.playback.item.clone()
        {
            let _ = inner.commands.send(Command::FetchLyrics(track));
        }
        Ok(count)
    })
    .await
    .map_err(|_| "Settings import worker failed".to_owned())?
}
#[tauri::command]
fn soloist_key(key: String) -> std::result::Result<bool, String> {
    crate::soloist::set_api_key(&key)
        .map(|()| true)
        .map_err(error)
}
#[tauri::command]
fn soloist_supported() -> bool {
    crate::soloist::supported()
}

#[tauri::command]
fn soloist_has_key() -> bool {
    crate::soloist::api_key().is_ok_and(|key| key.is_some())
}

#[tauri::command]
fn spotify_app_installed() -> bool {
    crate::soloist::spotify_app_installed()
}

#[tauri::command]
fn open_spotify_app() -> std::result::Result<(), String> {
    crate::soloist::open_spotify_app().map_err(error)
}
#[tauri::command]
fn configure_provider(
    host: String,
    consent: bool,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    state
        .0
        .lyrics
        .send(LyricCommand::Configure { host, consent })
        .map_err(error)
}
#[tauri::command]
fn retry_lyrics(state: State<'_, Desktop>) -> std::result::Result<(), String> {
    let track = lock(&state.0.snapshot)
        .map_err(error)?
        .playback
        .item
        .clone()
        .ok_or("Play a track first")?;
    state
        .0
        .commands
        .send(Command::FetchLyrics(track))
        .map_err(error)
}
/// Ask every source again for the current song, skipping saved answers,
/// so lyrics uploaded since show without waiting for the cache to expire.
#[tauri::command]
fn refresh_lyrics(
    keep_saved: Option<bool>,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    let track = lock(&state.0.snapshot)
        .map_err(error)?
        .playback
        .item
        .clone()
        .ok_or("Play a track first")?;
    // The lyrics thread runs commands in order: the purge lands before the
    // fetch. Keeping the saved copy only reloads the song's lyrics.
    if !keep_saved.unwrap_or(false) {
        state
            .0
            .lyrics
            .send(LyricCommand::ForgetCached(track.clone()))
            .map_err(error)?;
    }
    state
        .0
        .commands
        .send(Command::FetchLyrics(track))
        .map_err(error)
}
#[tauri::command]
fn clear_lyrics_cache(state: State<'_, Desktop>) -> std::result::Result<(), String> {
    state
        .0
        .lyrics
        .send(LyricCommand::ClearCache)
        .map_err(error)?;
    // The playing song's lyrics are fetched again, after the purge.
    if let Some(track) = lock(&state.0.snapshot)
        .map_err(error)?
        .playback
        .item
        .clone()
    {
        state
            .0
            .commands
            .send(Command::FetchLyrics(track))
            .map_err(error)?;
    }
    Ok(())
}
#[tauri::command]
fn import_lyrics(
    filename: String,
    contents: String,
    mode: Option<crate::lyrics::ImportMode>,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    if contents.len() > 2_000_000 {
        return Err("Lyric file exceeds 2 MB".into());
    }
    let track = lock(&state.0.snapshot)
        .map_err(error)?
        .playback
        .item
        .clone()
        .ok_or("Play a track first")?;
    state
        .0
        .lyrics
        .send(LyricCommand::ImportText {
            track,
            filename,
            contents,
            mode: mode.unwrap_or_default(),
        })
        .map_err(error)
}
#[derive(Deserialize)]
struct LyricFile {
    filename: String,
    contents: String,
}
#[derive(Serialize)]
struct BulkLyric {
    filename: String,
    /// The song it was saved for; none when it names no song to look up.
    song: Option<Track>,
    /// Words to search for its song by.
    query: String,
    error: Option<String>,
    /// Not a lyric file that can be opened, so no song is asked for.
    unreadable: bool,
}
/// Saves a lyric file persistently for `track`, recording the song's
/// Spotify ID in a TTML file so it matches itself if loaded again.
fn save_lyrics_for(inner: &Inner, filename: &str, contents: &str, track: &Track) -> Result<()> {
    let id = track
        .uri
        .strip_prefix("spotify:track:")
        .context("Choose a Spotify song")?;
    crate::lyrics::import_text(
        filename,
        &crate::lyric_bulk::with_spotify_id(contents, id),
        track,
    )?;
    if lock(&inner.snapshot)?
        .playback
        .item
        .as_ref()
        .is_some_and(|playing| playing.uri == track.uri)
    {
        let _ = inner.commands.send(Command::FetchLyrics(track.clone()));
    }
    Ok(())
}
/// Looks a song up through the Web API worker, by URI or by search.
fn look_up_song(inner: &Inner, uri: Option<String>, search: Option<String>) -> Option<Track> {
    let (reply, response) = std::sync::mpsc::channel();
    let command = match (uri, search) {
        (Some(uri), _) => Command::LocalTrack { uri, reply },
        (None, Some(query)) => Command::LocalSearch {
            query,
            limit: 1,
            reply,
        },
        (None, None) => return None,
    };
    inner.commands.send(command).ok()?;
    response
        .recv_timeout(Duration::from_secs(15))
        .ok()?
        .ok()?
        .into_iter()
        .next()
}
/// Saves each lyric file for the song its Spotify ID or ISRC names. Files
/// naming none come back with words to search for their song by.
#[tauri::command]
async fn bulk_lyrics(
    files: Vec<LyricFile>,
    state: State<'_, Desktop>,
) -> std::result::Result<Vec<BulkLyric>, String> {
    if files.len() > 500 {
        return Err("Load up to 500 lyric files at once".into());
    }
    let inner = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        files
            .into_iter()
            .map(|file| {
                let hint = crate::lyric_bulk::hint(&file.filename, &file.contents);
                let names_song = hint.spotify_id.is_some() || hint.isrc.is_some();
                let mut item = BulkLyric {
                    filename: file.filename.clone(),
                    song: None,
                    query: hint.query.clone(),
                    error: None,
                    unreadable: false,
                };
                if let Err(why) = crate::lyrics::check_import(&file.filename, &file.contents) {
                    item.error = Some(format!("{why:#}"));
                    item.unreadable = true;
                    return item;
                }
                let song = look_up_song(
                    &inner,
                    hint.spotify_id.map(|id| format!("spotify:track:{id}")),
                    hint.isrc.map(|isrc| format!("isrc:{isrc}")),
                );
                match song {
                    Some(song) => {
                        match save_lyrics_for(&inner, &file.filename, &file.contents, &song) {
                            Ok(()) => item.song = Some(song),
                            Err(why) => item.error = Some(why.to_string()),
                        }
                    }
                    None if names_song => {
                        item.error = Some("Spotify didn't find the song this file names".into())
                    }
                    None => {}
                }
                item
            })
            .collect()
    })
    .await
    .map_err(error)
}
/// Saves a lyric file for the song picked for it.
#[tauri::command]
async fn attach_lyrics(
    filename: String,
    contents: String,
    track: Track,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    if contents.len() > 2_000_000 {
        return Err("Lyric file exceeds 2 MB".into());
    }
    let inner = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        save_lyrics_for(&inner, &filename, &contents, &track).map_err(error)
    })
    .await
    .map_err(error)?
}
#[tauri::command]
fn parse_lyric_file(
    filename: String,
    contents: String,
    duration_ms: u64,
) -> std::result::Result<crate::lyrics::Lyrics, String> {
    if contents.len() > 2_000_000 {
        return Err("Lyric file exceeds 2 MB".into());
    }
    let lower = filename.to_ascii_lowercase();
    if lower.ends_with(".lrc") {
        crate::lyrics::parse_lrc(&contents, duration_ms)
    } else {
        crate::lyrics::parse_ttml(&contents, duration_ms)
    }
    .map_err(|problem| format!("{problem:#}"))
}
/// Drop any imported lyrics for the playing song and load the provider's.
/// The best lyrics from the sources for a track, for the TTML Creator's
/// Reset to source.
#[tauri::command]
async fn source_lyrics(
    track: Track,
    state: State<'_, Desktop>,
) -> std::result::Result<crate::lyrics::Lyrics, String> {
    let (reply, answer) = std::sync::mpsc::channel();
    state
        .0
        .commands
        .send(Command::SourceLyrics(track, reply))
        .map_err(error)?;
    tauri::async_runtime::spawn_blocking(move || {
        answer
            .recv_timeout(std::time::Duration::from_secs(30))
            .map_err(|_| "No lyrics source answered".to_owned())?
            .map_err(error)
    })
    .await
    .map_err(|_| "Lyrics worker unavailable".to_owned())?
}
#[tauri::command]
fn lyrics_song_source(uri: String) -> Option<String> {
    crate::lyric_sources::song_source(&uri)
}
/// Chooses the lyrics source for the playing song, or `None` for the usual
/// order, and shows its lyrics.
#[tauri::command]
fn set_lyrics_song_source(
    source: Option<String>,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    let track = lock(&state.0.snapshot)
        .map_err(error)?
        .playback
        .item
        .clone()
        .ok_or("Play a track first")?;
    crate::lyric_sources::set_song_source(&track.uri, source.as_deref()).map_err(error)?;
    state
        .0
        .commands
        .send(Command::FetchLyrics(track))
        .map_err(error)
}
#[tauri::command]
fn reset_lyrics(state: State<'_, Desktop>) -> std::result::Result<(), String> {
    let track = lock(&state.0.snapshot)
        .map_err(error)?
        .playback
        .item
        .clone()
        .ok_or("Play a track first")?;
    state
        .0
        .lyrics
        .send(LyricCommand::Forget(track.clone()))
        .map_err(error)?;
    state
        .0
        .commands
        .send(Command::FetchLyrics(track))
        .map_err(error)
}
/// Host or join a Spotify Jam from this computer: `current`, `start`,
/// `join` (with a `link`), `end`, `leave`, or `control` (whether guests may change what's playing).
#[tauri::command]
async fn jam(
    action: String,
    id: Option<String>,
    allowed: Option<bool>,
    link: Option<String>,
    state: State<'_, Desktop>,
) -> std::result::Result<Option<crate::jam::Jam>, String> {
    let account = signed_in_account(&state).map_err(error)?;
    let controls = state.0.controls.scoped(&account).map_err(error)?;
    let inner = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // A Jam link from Spotify or Lyssna, short or long.
        let join = match (action.as_str(), link.as_deref()) {
            ("join", Some(link)) => Some(match crate::jam::short_link_code(link) {
                Some(code) => crate::jam::resolve_short_link(code)?,
                None => crate::jam::link_token(link).context("That link isn't a Jam")?,
            }),
            _ => None,
        };
        // Leaving stops this computer following the Jam's song changes at
        // once; joining lets them drive playback again.
        match action.as_str() {
            // A Jam ended here earlier left this computer ignoring Jam
            // transfers; a new one, hosted or joined, follows them again.
            "join" | "start" => controls.follow_jam(true),
            "leave" => controls.follow_jam(false),
            _ => {}
        }
        // With Soloist on, Soloist is this computer's player, so it hosts.
        let soloist = soloist_in_use(&inner);
        // Spotify ties a new Jam to the host's active device. Started while
        // Lyssna isn't the one playing, the Jam would follow another
        // device and songs changed here would never reach the guests.
        if action == "start"
            && let Some(id) = soloist.as_deref()
        {
            let active = controls.devices().ok().and_then(|devices| {
                devices
                    .into_iter()
                    .find(|device| device.is_active)
                    .and_then(|device| device.id)
            });
            if active.as_deref() != Some(id) {
                let resume = inner.snapshot.lock().ok().and_then(|snapshot| {
                    let track = snapshot.playback.item.as_ref()?;
                    Some((
                        track.uri.clone(),
                        snapshot.playback.progress_ms.unwrap_or(0),
                    ))
                });
                let moved = lock(&inner.soloist_link).is_ok_and(|link| {
                    link.as_ref().is_some_and(|link| match resume.as_ref() {
                        Some((uri, position)) => link.play_from(uri, *position),
                        None => link.activate(),
                    })
                });
                crate::native::diagnostic(&format!("jam start: playback moved to Soloist={moved}"));
            }
        } else if action == "start" {
            let local = controls
                .session()
                .map(|session| session.device_id().to_owned());
            let active = controls.devices().ok().and_then(|devices| {
                devices
                    .into_iter()
                    .find(|device| device.is_active)
                    .and_then(|device| device.id)
            });
            if local.is_ok_and(|local| active.as_deref() != Some(local.as_str())) {
                let moved = controls.transfer("native").is_ok();
                crate::native::diagnostic(&format!("jam start: playback moved here={moved}"));
            }
        }
        let resume = soloist.as_ref().filter(|_| action == "end").and_then(|_| {
            let snapshot = inner.snapshot.lock().ok()?;
            let track = snapshot.playback.item.as_ref()?;
            Some((
                track.uri.clone(),
                snapshot.playback.progress_ms.unwrap_or(0),
                snapshot.playback.is_playing,
            ))
        });
        if soloist.is_some() && action == "end" {
            let left = lock(&inner.soloist_link)
                .is_ok_and(|link| link.as_ref().is_some_and(|link| link.deactivate()));
            crate::native::diagnostic(&format!("jam end: Soloist gave up playing={left}"));
        }
        let result = controls.run(async |session| match action.as_str() {
            "current" => crate::jam::current(session, soloist.as_deref()).await,
            "join" => crate::jam::join(session, join.as_deref().unwrap_or_default())
                .await
                .map(Some),
            "start" => crate::jam::start(session, soloist.as_deref())
                .await
                .map(Some),
            "end" => {
                let mut ending = id.clone().unwrap_or_default();
                for attempt in 1..=3 {
                    crate::jam::end(session, &ending).await?;
                    if soloist.is_none() {
                        break;
                    }
                    // Soloist starts a new Jam of its own moments after
                    // its Jam ends while it is still the active device.
                    tokio::time::sleep(Duration::from_millis(800)).await;
                    match crate::jam::current(session, soloist.as_deref()).await {
                        Ok(Some(jam)) if jam.session_id != ending && jam.is_owner => {
                            crate::native::diagnostic(&format!(
                                "jam end: Soloist started another Jam, ending it too ({attempt})"
                            ));
                            ending = jam.session_id;
                        }
                        after => {
                            crate::native::diagnostic(&format!(
                                "jam end: still in a Jam={:?}",
                                after.as_ref().map(Option::is_some)
                            ));
                            break;
                        }
                    }
                }
                Ok(None)
            }
            "leave" => crate::jam::leave(session, id.as_deref().unwrap_or_default())
                .await
                .map(|()| None),
            "control" => crate::jam::let_others_control(session, allowed.unwrap_or(true)).await,
            _ => anyhow::bail!("Unknown Jam action"),
        });
        if let Some((uri, position, true)) = resume.as_ref() {
            let resumed = lock(&inner.soloist_link).is_ok_and(|link| {
                link.as_ref()
                    .is_some_and(|link| link.play_from(uri, *position))
            });
            crate::native::diagnostic(&format!("jam end: Soloist resumed={resumed}"));
        }
        // Still in the Jam if leaving failed.
        if action == "leave" && result.is_err() {
            controls.follow_jam(true);
        }
        // The host's player plays inside the Jam's session, so the Jam
        // service passes what it plays on to the guests.
        let hosted = match (action.as_str(), &result) {
            ("start" | "current", Ok(Some(jam))) if jam.is_owner => {
                Some(Some(jam.session_id.clone()))
            }
            ("current", Ok(None)) | ("end", Ok(_)) => Some(None),
            _ => None,
        };
        if let Some(session_id) = hosted.filter(|id| id.is_none() || soloist.is_none()) {
            let hosting = session_id.is_some();
            let sent = controls.send(PlayerAction::HostJam(session_id)).is_ok();
            if action != "current" {
                crate::native::diagnostic(&format!("jam host: hosting={hosting} sent={sent}"));
            }
        }
        // Where play, pause, skips and song picks go while in the Jam.
        let route = match (action.as_str(), &result) {
            ("start" | "join" | "current" | "control", Ok(Some(jam))) => {
                Some((jam.redirects_commands(), Some(jam)))
            }
            ("current", Ok(None)) | ("end" | "leave", Ok(_)) => Some((false, None)),
            _ => None,
        };
        if let Some((redirect, jam)) = route
            && let Ok(mut current) = inner.jam_commands.lock()
        {
            let next = jam.filter(|_| redirect).map(|jam| jam.session_id.clone());
            if *current != next {
                let said = match jam.and_then(|jam| jam.redirect_commands) {
                    Some(true) => "yes",
                    Some(false) => "no",
                    None => "nothing",
                };
                crate::native::diagnostic(&format!(
                    "jam commands: through the Jam={} (Spotify said {said})",
                    next.is_some()
                ));
                *current = next;
            }
        }
        // Jam songs come from the host, so they never end a local client's quiet output.
        if matches!(action.as_str(), "start" | "join")
            && matches!(result, Ok(Some(_)))
            && inner
                .controls
                .audio_buffer()
                .is_ok_and(|output| output.clear_temporary_volume())
        {
            crate::native::diagnostic("joining a Jam ended a local client's quiet playback");
        }
        // Everyone in a Jam hears the song at its own speed.
        if matches!(action.as_str(), "start" | "join")
            && matches!(result, Ok(Some(_)))
            && crate::audio::playback_speed() != 100
        {
            crate::audio::set_playback_speed(100);
            crate::native::diagnostic("joining a Jam returned playback to normal speed");
        }
        result
    })
    .await
    .map_err(|_| "Jam worker unavailable".to_owned())?
    .map_err(error)
}
/// A song's full credits, for the Credits dialog.
#[tauri::command]
async fn track_credits(
    id: String,
    state: State<'_, Desktop>,
) -> std::result::Result<crate::catalogue::TrackCredits, String> {
    if let Some(video_id) = crate::providers::strip_ytm_id(&id).map(str::to_owned) {
        let bridge = state.0.ytm_bridge.clone();
        return tauri::async_runtime::spawn_blocking(move || {
            crate::providers::ytm::innertube::track_credits(&bridge, &video_id)
        })
        .await
        .map_err(|_| "Credits worker unavailable".to_owned())?
        .map_err(error);
    }
    let account = signed_in_account(&state).map_err(error)?;
    let controls = state.0.controls.scoped(&account).map_err(error)?;
    tauri::async_runtime::spawn_blocking(move || {
        controls.run(async |session| crate::catalogue::credits(session, &id).await)
    })
    .await
    .map_err(|_| "Credits worker unavailable".to_owned())?
    .map_err(error)
}
/// Every release of an artist, for the Discography page.
#[tauri::command]
async fn artist_discography(
    id: String,
    state: State<'_, Desktop>,
) -> std::result::Result<Vec<crate::model::Album>, String> {
    let account = signed_in_account(&state).map_err(error)?;
    let controls = state.0.controls.scoped(&account).map_err(error)?;
    tauri::async_runtime::spawn_blocking(move || controls.discography(&id))
        .await
        .map_err(|_| "Library worker unavailable".to_owned())?
        .map_err(error)
}
/// A release's songs and their play counts, for the Discography page.
#[tauri::command]
async fn release_tracks(
    id: String,
    state: State<'_, Desktop>,
) -> std::result::Result<(Vec<Track>, std::collections::HashMap<String, u64>), String> {
    let account = signed_in_account(&state).map_err(error)?;
    let controls = state.0.controls.scoped(&account).map_err(error)?;
    tauri::async_runtime::spawn_blocking(move || release_songs(&controls, &id))
        .await
        .map_err(|_| "Library worker unavailable".to_owned())?
        .map_err(error)
}
fn release_songs(
    controls: &native::NativeControls,
    id: &str,
) -> Result<(Vec<Track>, std::collections::HashMap<String, u64>)> {
    ensure!(
        id.len() == 22 && id.bytes().all(|byte| byte.is_ascii_alphanumeric()),
        "Invalid album ID"
    );
    // One request: the album's metadata carries its songs and plays.
    let entity = controls.catalogue("album", id, 0)?;
    let streams = crate::album::parse(&entity).streams;
    let tracks = album_songs(&entity, id);
    let total = entity["tracksV2"]["totalCount"]
        .as_u64()
        .unwrap_or_default() as usize;
    // Longer albums page their songs; the song list has them all.
    if tracks.is_empty() || tracks.len() < total {
        return Ok((
            controls.playlist_tracks(&format!("album:{id}"), 0)?,
            streams,
        ));
    }
    Ok((tracks, streams))
}
/// An album's songs from its metadata, each carrying the album.
fn album_songs(entity: &Value, id: &str) -> Vec<Track> {
    let album = crate::catalogue::base_info(entity, "album", id)
        .ok()
        .and_then(|info| info.album)
        .unwrap_or_default();
    entity["tracksV2"]["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| crate::search::native_track(&item["track"]))
        .map(|mut track| {
            track.album = album.clone();
            track
        })
        .collect()
}
fn signed_in_account(state: &State<'_, Desktop>) -> Result<String> {
    Ok(lock(&state.0.snapshot)?
        .profile
        .as_ref()
        .context("Sign in first")?
        .id
        .clone())
}
/// Build the latest Nightly from source; once it is installed Lyssna
/// follows Nightly and restarts into it. True once the build has started.
#[tauri::command]
fn nightly_build(
    state: State<'_, Desktop>,
    app: tauri::AppHandle,
) -> std::result::Result<bool, String> {
    let events = app.clone();
    let inner = state.0.clone();
    crate::nightly::start(
        crate::nightly::Mode::Install,
        None,
        move |report| {
            let _ = events.emit("lyssna", json!({"type":"nightly","report":report}));
        },
        move |outcome| {
            let Ok(crate::nightly::Outcome::Installed(executable)) = outcome else {
                return;
            };
            // The new copy follows Nightly from its first start.
            if let Ok(mut snapshot) = inner.snapshot.lock() {
                snapshot.settings.update_channel = "nightly".into();
                if let Err(error) = snapshot.settings.save() {
                    log::warn!("Cannot save the Nightly channel: {error:#}");
                }
            }
            hand_over_playback(&inner);
            match updater::relaunch(&executable) {
                Ok(()) => exit_cleanly(&app),
                Err(error) => {
                    log::warn!("Nightly installed; restart Lyssna to use it: {error:#}")
                }
            }
        },
    )
    .map(|()| true)
    .map_err(error)
}
/// Before an update restarts Lyssna: save exactly where the song is, and
/// whether it is playing here, so the new copy carries on from that spot.
/// Saves the settings a second after the volume last moved, so a slider
/// drag writes once and a copy killed before it quits keeps the level.
fn save_volume_soon(inner: &Arc<Inner>) {
    static PENDING: AtomicBool = AtomicBool::new(false);
    if PENDING.swap(true, Ordering::AcqRel) {
        return;
    }
    let inner = inner.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_secs(1));
        PENDING.store(false, Ordering::Release);
        if let Ok(snapshot) = inner.snapshot.lock() {
            let _ = snapshot.settings.save();
        }
    });
}
fn hand_over_playback(inner: &Inner) {
    let Ok(snapshot) = inner.snapshot.lock() else {
        return;
    };
    let Some(profile) = snapshot.profile.as_ref() else {
        return;
    };
    let playback = playback_now(&snapshot);
    let playing = playback.is_playing
        && playback.device.name == native::device_name()
        && playback.item.as_ref().is_some_and(|track| !track.is_local);
    if let Err(error) = crate::resume::save(&profile.id, &playback, now_ms(), true) {
        log::warn!("Cannot save the song before restarting: {error:#}");
    }
    updater::keep_playing(playing);
}
/// Playback with its position brought up to now: this computer's player
/// reports its position on changes, not continuously.
/// Stopping Soloist leaves no device playing, and the next poll would show
/// nothing; the song stays, paused where it was, on this computer.
/// When Soloist was last turned off. Its queued reports, and Spotify's
/// listing of its device as playing, outlive it for a while; meanwhile they
/// would put the song back on a device that is gone.
static SOLOIST_LEFT_AT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
const SOLOIST_GHOST_MS: u64 = 120_000;

fn soloist_ghost(playback: &crate::model::Playback) -> bool {
    playback.device.name == crate::soloist::DEVICE_NAME
        && now_ms().saturating_sub(SOLOIST_LEFT_AT.load(Ordering::Acquire)) < SOLOIST_GHOST_MS
}

fn keep_soloist_song(snapshot: &mut Snapshot, app: &tauri::AppHandle) {
    SOLOIST_LEFT_AT.store(now_ms(), Ordering::Release);
    let device = snapshot.playback.device.name.clone();
    if snapshot.playback.item.is_none()
        || (device != crate::soloist::DEVICE_NAME && device != native::device_name())
    {
        return;
    }
    let mut playback = playback_now(snapshot);
    playback.is_playing = false;
    playback.device = Device {
        name: native::device_name(),
        volume_percent: Some(snapshot.settings.volume_percent.min(100)),
        ..Device::default()
    };
    snapshot.playback = playback;
    snapshot.observed_at = now_ms();
    if let Some(profile) = &snapshot.profile {
        let _ = crate::resume::save(&profile.id, &snapshot.playback, snapshot.observed_at, true);
    }
    let _ = app.emit(
        "lyssna",
        json!({"type":"playback","playback":snapshot.playback,"observed_at":snapshot.observed_at,"changed":false}),
    );
}
fn playback_now(snapshot: &Snapshot) -> crate::model::Playback {
    playback_at(&snapshot.playback, snapshot.observed_at, now_ms())
}
fn playback_at(
    playback: &crate::model::Playback,
    observed_at: u64,
    now: u64,
) -> crate::model::Playback {
    let mut playback = playback.clone();
    if playback.is_playing
        && (playback.device.name == native::device_name()
            || playback.device.name == crate::soloist::DEVICE_NAME)
    {
        playback.progress_ms =
            Some(playback.progress_ms.unwrap_or_default() + now.saturating_sub(observed_at));
    }
    playback
}
/// Whether this copy was restarted by an update mid-song and should play on,
/// once the song is restored; answers true only once.
#[tauri::command]
fn resume_after_restart(state: State<'_, Desktop>) -> bool {
    lock(&state.0.snapshot).is_ok_and(|snapshot| snapshot.playback.item.is_some())
        && updater::resumes_playing()
}
/// The commits a new Nightly brings, one per line.
fn nightly_notes() -> String {
    let changes = crate::nightly::changes();
    if changes.is_empty() {
        "New changes on main.".into()
    } else {
        changes
    }
}
/// Show what the Nightly watcher found as the update status, so the
/// update prompt opens for a new Nightly.
fn nightly_update_status(inner: &Inner, app: &tauri::AppHandle, status: crate::nightly::Status) {
    use crate::nightly::Status;
    let Ok(mut snapshot) = inner.snapshot.lock() else {
        return;
    };
    let name = |commit: &str| format!("Nightly {}", &commit[..7.min(commit.len())]);
    match status {
        Status::Current => {
            snapshot.update_status = "Up to date".into();
            snapshot.update_version = None;
            snapshot.update_notes.clear();
        }
        Status::Available(commit) => {
            snapshot.update_status = "Update available".into();
            snapshot.update_version = Some(name(&commit));
            snapshot.update_notes = nightly_notes();
        }
        Status::Building => snapshot.update_status = "Building update…".into(),
        Status::Ready(commit) => {
            snapshot.update_status = "Ready to install".into();
            snapshot.update_version = Some(name(&commit));
            snapshot.update_notes = nightly_notes();
        }
        Status::Message(message) => {
            snapshot.update_status = message;
            snapshot.update_version = None;
        }
    }
    let _ = app.emit(
        "lyssna",
        json!({"type":"update","status":snapshot.update_status,"version":snapshot.update_version,"notes":snapshot.update_notes}),
    );
}
/// Look for a newer Nightly now: "current", "available", "building" or
/// "ready", or why it couldn't look.
#[tauri::command]
async fn nightly_check() -> std::result::Result<String, String> {
    use crate::nightly::Status;
    let status = tauri::async_runtime::spawn_blocking(|| crate::nightly::check(false))
        .await
        .map_err(error)?
        .map_err(error)?;
    Ok(match status {
        Status::Current => "current".into(),
        Status::Available(_) => "available".into(),
        Status::Building => "building".into(),
        Status::Ready(_) => "ready".into(),
        Status::Message(message) => message,
    })
}
/// Free the space Nightly's builds take. Off the main thread: a build
/// folder holds many thousands of files.
#[tauri::command]
async fn nightly_clear_cache() -> std::result::Result<u64, String> {
    tauri::async_runtime::spawn_blocking(crate::nightly::clear_cache)
        .await
        .map_err(error)?
        .map_err(|error| format!("{error:#}"))
}
#[tauri::command]
fn nightly_cancel() {
    crate::nightly::cancel();
}
/// The commit this copy was built from, if it is Nightly, and the latest
/// build's progress.
#[tauri::command]
fn nightly_status() -> serde_json::Value {
    json!({"commit": crate::nightly::COMMIT, "report": crate::nightly::last()})
}
/// Open the latest Nightly build's full output.
#[tauri::command]
fn nightly_log() -> std::result::Result<(), String> {
    let path = crate::nightly::last()
        .and_then(|report| report.log)
        .ok_or_else(|| "No Nightly build has run yet".to_owned())?;
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = std::process::Command::new("open");
        command.arg("-t");
        command
    };
    #[cfg(not(target_os = "macos"))]
    let mut command = std::process::Command::new("notepad");
    command.arg(path).spawn().map(|_| ()).map_err(error)
}
/// Songs in Local Files, for Your Library's row.
#[tauri::command]
fn local_files_count() -> usize {
    crate::local_files::count()
}
/// A folder for Local Files, chosen in the system's folder picker; `None`
/// when the picker was closed.
#[tauri::command]
async fn pick_local_folder(
    window: tauri::WebviewWindow,
) -> std::result::Result<Option<String>, String> {
    // The picker sits on Lyssna's window, so it opens in front of it.
    #[cfg(windows)]
    let owner = window
        .hwnd()
        .map(|hwnd| hwnd.0 as isize)
        .unwrap_or_default();
    #[cfg(not(windows))]
    let owner = {
        let _ = window;
        0
    };
    tauri::async_runtime::spawn_blocking(move || pick_folder(owner))
        .await
        .map_err(|_| "Folder picker unavailable".to_owned())?
        .map(|path| path.map(|path| path.display().to_string()))
        .map_err(error)
}
#[cfg(windows)]
fn pick_folder(owner: isize) -> Result<Option<std::path::PathBuf>> {
    use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize};
    let initialized = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok();
    let result = show_folder_picker(owner);
    if initialized {
        unsafe { CoUninitialize() };
    }
    result
}
#[cfg(windows)]
fn show_folder_picker(owner: isize) -> Result<Option<std::path::PathBuf>> {
    use windows::Win32::{
        Foundation::HWND,
        System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemFree},
        UI::Shell::{
            FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, FileOpenDialog, IFileOpenDialog,
            SIGDN_FILESYSPATH,
        },
    };
    unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
        dialog.SetOptions(dialog.GetOptions()? | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM)?;
        // Closing the picker is an error from Show; it chose nothing.
        if dialog.Show(Some(HWND(owner as *mut _))).is_err() {
            return Ok(None);
        }
        let name = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
        let path = name.to_string();
        CoTaskMemFree(Some(name.0 as *const _));
        Ok(Some(path?.into()))
    }
}
#[cfg(target_os = "macos")]
fn pick_folder(_owner: isize) -> Result<Option<std::path::PathBuf>> {
    let output = std::process::Command::new("osascript")
        .args([
            "-e",
            "POSIX path of (choose folder with prompt \"Add a source\")",
        ])
        .output()?;
    let path = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    Ok((output.status.success() && !path.is_empty()).then(|| path.into()))
}
#[cfg(not(any(windows, target_os = "macos")))]
fn pick_folder(_owner: isize) -> Result<Option<std::path::PathBuf>> {
    anyhow::bail!("Folder picking is not available on this system")
}
/// Songs in Liked Songs, for its header count and total length.
#[tauri::command]
async fn liked_songs_count(state: State<'_, Desktop>) -> std::result::Result<usize, String> {
    if !state
        .0
        .providers
        .is_connected(crate::providers::ProviderId::Spotify)
    {
        return Ok(0);
    }
    let account = lock(&state.0.snapshot)
        .map_err(error)?
        .profile
        .as_ref()
        .context("Sign in first")
        .map_err(error)?
        .id
        .clone();
    let controls = state.0.controls.scoped(&account).map_err(error)?;
    tauri::async_runtime::spawn_blocking(move || controls.liked_count())
        .await
        .map_err(|_| "Library worker unavailable".to_owned())?
        .map_err(error)
}
/// Clipboard text, read natively: the webview refuses clipboard reads
/// unless its document has focus.
#[tauri::command]
async fn read_clipboard() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        arboard::Clipboard::new()
            .and_then(|mut clipboard| clipboard.get_text())
            .map_err(|_| "Clipboard has no preset code.".to_owned())
    })
    .await
    .map_err(|error| error.to_string())?
}
/// Exact song count and total length of a playlist or Liked Songs.
#[tauri::command]
async fn list_duration(
    key: String,
    state: State<'_, Desktop>,
) -> std::result::Result<(usize, u64), String> {
    let account = lock(&state.0.snapshot)
        .map_err(error)?
        .profile
        .as_ref()
        .context("Sign in first")
        .map_err(error)?
        .id
        .clone();
    let controls = state.0.controls.scoped(&account).map_err(error)?;
    tauri::async_runtime::spawn_blocking(move || controls.list_duration(&key))
        .await
        .map_err(|_| "Library worker unavailable".to_owned())?
        .map_err(error)
}
/// Songs the user liked by an artist, for the artist page's "You Liked".
#[tauri::command]
async fn artist_liked_count(
    id: String,
    state: State<'_, Desktop>,
) -> std::result::Result<usize, String> {
    let account = lock(&state.0.snapshot)
        .map_err(error)?
        .profile
        .as_ref()
        .context("Sign in first")
        .map_err(error)?
        .id
        .clone();
    let controls = state.0.controls.scoped(&account).map_err(error)?;
    tauri::async_runtime::spawn_blocking(move || controls.liked_by_artist(&id))
        .await
        .map_err(|_| "Library worker unavailable".to_owned())?
        .map_err(error)
}
#[tauri::command]
async fn saved_lyrics(
    state: State<'_, Desktop>,
) -> std::result::Result<Vec<crate::lyrics::SavedLyrics>, String> {
    let account = lock(&state.0.snapshot)
        .map_err(error)?
        .profile
        .as_ref()
        .context("Sign in first")
        .map_err(error)?
        .id
        .clone();
    let controls = state.0.controls.scoped(&account).map_err(error)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut saved = crate::lyrics::saved_imports()?;
        // Older imports lack album art; look their songs up once and keep it.
        let missing: Vec<String> = saved
            .iter()
            .filter(|item| item.image.is_empty() && item.uri.starts_with("spotify:track:"))
            .map(|item| item.uri.clone())
            .take(50)
            .collect();
        if !missing.is_empty()
            && let Ok(tracks) = controls.resolve(&missing)
        {
            crate::lyrics::complete_saved(&mut saved, &tracks);
        }
        Ok::<_, anyhow::Error>(saved)
    })
    .await
    .map_err(|_| "Saved lyrics are unavailable".to_owned())?
    .map_err(error)
}
/// A saved lyric file and its download name.
#[tauri::command]
async fn saved_lyrics_file(key: String) -> std::result::Result<(String, String), String> {
    tauri::async_runtime::spawn_blocking(move || crate::lyrics::saved_file(&key))
        .await
        .map_err(|_| "Saved lyrics are unavailable".to_owned())?
        .map_err(error)
}
#[tauri::command]
fn delete_saved_lyrics(key: String, state: State<'_, Desktop>) -> std::result::Result<(), String> {
    crate::lyrics::delete_saved(&key).map_err(error)?;
    // Reload the playing song's lyrics if its import was the one removed.
    if let Some(track) = lock(&state.0.snapshot)
        .map_err(error)?
        .playback
        .item
        .clone()
    {
        let _ = state.0.commands.send(Command::FetchLyrics(track));
    }
    Ok(())
}
#[tauri::command]
fn add_tracks(
    app: tauri::AppHandle,
    playlist: Playlist,
    tracks: Vec<Track>,
    again: Option<bool>,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    if let Some(raw_playlist) = crate::providers::strip_ytm_id(&playlist.id).map(str::to_owned) {
        let inner = state.0.clone();
        let name = playlist.name.clone();
        let route_key = format!("playlist:{}", playlist.id);
        thread::spawn(move || {
            let vids = crate::providers::ytm::innertube::resolve_tracks_to_ytm_video_ids(
                &inner.ytm_bridge,
                &tracks,
            );
            if vids.is_empty() {
                let _ = app.emit(
                    "lyssna",
                    json!({
                        "type": "notice",
                        "message": "No YouTube Music match found for those songs.",
                        "error": true,
                    }),
                );
                return;
            }
            match crate::providers::ytm::innertube::add_playlist_videos(
                &inner.ytm_bridge,
                &raw_playlist,
                &vids,
            ) {
                Ok(()) => {
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": format!("Added to {name}"),
                            "error": false,
                        }),
                    );
                    let open_gen = inner
                        .snapshot
                        .lock()
                        .ok()
                        .and_then(|s| (s.route == route_key).then_some(s.generation));
                    if let Some(generation) = open_gen
                        && let Ok((info, updated_tracks)) =
                            crate::providers::ytm::innertube::playlist_tracks(
                                &inner.ytm_bridge,
                                &raw_playlist,
                            )
                        && let Ok(mut snap) = inner.snapshot.lock()
                        && snap.generation == generation
                        && snap.route == route_key
                    {
                        snap.browse_info = Some(info.clone());
                        snap.tracks = updated_tracks.clone();
                        let _ = app.emit(
                            "lyssna",
                            json!({ "type": "browse_info", "generation": generation, "info": info }),
                        );
                        let _ = app.emit(
                            "lyssna",
                            json!({
                                "type": "tracks",
                                "key": route_key,
                                "generation": generation,
                                "offset": 0,
                                "tracks": updated_tracks,
                                "more": false,
                            }),
                        );
                    }
                }
                Err(err) => {
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": format!("Couldn't add to {name}: {err}"),
                            "error": true,
                        }),
                    );
                }
            }
        });
        return Ok(());
    }
    state
        .0
        .commands
        .send(Command::Add {
            playlist,
            tracks,
            again: again.unwrap_or(false),
        })
        .map_err(error)
}
#[tauri::command]
async fn playlists_holding(
    state: State<'_, Desktop>,
    playlists: Vec<String>,
    uris: Vec<String>,
) -> std::result::Result<Vec<String>, String> {
    if playlists.len() > 1000 || uris.len() > 500 {
        return Err("Too many songs or playlists".into());
    }
    if !state
        .0
        .providers
        .is_connected(crate::providers::ProviderId::Spotify)
    {
        return Ok(Vec::new());
    }
    let sp_playlists: Vec<String> = playlists
        .into_iter()
        .filter(|id| !id.starts_with("ytm:"))
        .collect();
    let sp_uris: Vec<String> = uris
        .into_iter()
        .filter(|uri| uri.starts_with("spotify:track:"))
        .collect();
    if sp_playlists.is_empty() || sp_uris.is_empty() {
        return Ok(Vec::new());
    }
    let account = lock(&state.0.snapshot)
        .map_err(error)?
        .profile
        .as_ref()
        .context("Sign in first")
        .map_err(error)?
        .id
        .clone();
    let controls = state.0.controls.scoped(&account).map_err(error)?;
    tauri::async_runtime::spawn_blocking(move || {
        controls.playlists_holding(&sp_playlists, &sp_uris)
    })
    .await
    .map_err(error)?
    .map_err(error)
}
#[tauri::command]
fn saved_status(uris: Vec<String>, state: State<'_, Desktop>) -> std::result::Result<(), String> {
    if uris.len() > 500 {
        return Err("Too many library items".into());
    }
    if !state
        .0
        .providers
        .is_connected(crate::providers::ProviderId::Spotify)
    {
        return Ok(());
    }
    state
        .0
        .commands
        .send(Command::SavedStatus(uris))
        .map_err(error)
}
#[tauri::command]
fn create_folder(name: String, state: State<'_, Desktop>) -> std::result::Result<(), String> {
    if lock(&state.0.snapshot).map_err(error)?.profile.is_none() {
        return Err("Sign in first".into());
    }
    state
        .0
        .commands
        .send(Command::CreateFolder(name))
        .map_err(error)
}
#[tauri::command]
fn move_to_folder(
    playlist: String,
    folder: Option<String>,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    if lock(&state.0.snapshot).map_err(error)?.profile.is_none() {
        return Err("Sign in first".into());
    }
    state
        .0
        .commands
        .send(Command::MoveToFolder { playlist, folder })
        .map_err(error)
}
#[tauri::command]
fn rename_folder(
    id: String,
    name: String,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    if lock(&state.0.snapshot).map_err(error)?.profile.is_none() {
        return Err("Sign in first".into());
    }
    state
        .0
        .commands
        .send(Command::RenameFolder { id, name })
        .map_err(error)
}
#[tauri::command]
fn delete_folder(id: String, state: State<'_, Desktop>) -> std::result::Result<(), String> {
    if lock(&state.0.snapshot).map_err(error)?.profile.is_none() {
        return Err("Sign in first".into());
    }
    state
        .0
        .commands
        .send(Command::DeleteFolder(id))
        .map_err(error)
}
#[tauri::command]
fn edit_playlist(
    app: tauri::AppHandle,
    playlist: Playlist,
    name: String,
    description: String,
    cover: Option<String>,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    if lock(&state.0.snapshot).map_err(error)?.profile.is_none() {
        return Err("Sign in first".into());
    }
    if let Some(raw_playlist) = crate::providers::strip_ytm_id(&playlist.id).map(str::to_owned) {
        let inner = state.0.clone();
        thread::spawn(move || {
            match crate::providers::ytm::innertube::edit_playlist_metadata(
                &inner.ytm_bridge,
                &raw_playlist,
                &name,
                &description,
            ) {
                Ok(()) => {
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": "Updated playlist details",
                            "error": false,
                        }),
                    );
                    refresh_ytm_library(inner, app);
                }
                Err(err) => {
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": format!("Couldn't update playlist: {err}"),
                            "error": true,
                        }),
                    );
                }
            }
        });
        return Ok(());
    }
    // The window sends the cropped JPEG as base64; 4 MB of image at most.
    let cover = cover
        .map(|data| {
            (data.len() <= 6 * 1024 * 1024)
                .then(|| STANDARD.decode(data).ok())
                .flatten()
                .ok_or("Choose a smaller image")
        })
        .transpose()?;
    state
        .0
        .commands
        .send(Command::EditPlaylist {
            playlist,
            name,
            description,
            cover,
        })
        .map_err(error)
}
/// Runs one write of a Lyssna playlist, then shows the playlist as it is now,
/// also after a failure: Spotify may have applied part of it.
async fn lyssna_playlist_write<T: Send + 'static>(
    state: State<'_, Desktop>,
    id: Option<String>,
    write: impl FnOnce(&crate::native::NativeControls) -> anyhow::Result<T> + Send + 'static,
    changed: impl FnOnce(&anyhow::Result<T>) -> Option<String>,
) -> std::result::Result<T, String> {
    let controls = signed_in_controls(&state)?;
    let answer = tauri::async_runtime::spawn_blocking(move || write(&controls))
        .await
        .map_err(|_| "Playlist worker unavailable".to_owned())?;
    if let Some(id) = changed(&answer).or(id.filter(|_| answer.is_err())) {
        let _ = state.0.commands.send(Command::PlaylistChanged(id));
    }
    answer.map_err(error)
}
#[tauri::command]
async fn lyssna_playlist_create(
    name: String,
    state: State<'_, Desktop>,
) -> std::result::Result<String, String> {
    lyssna_playlist_write(
        state,
        None,
        move |controls| controls.create_playlist(&name),
        |answer| answer.as_ref().ok().cloned(),
    )
    .await
}
#[tauri::command]
async fn lyssna_playlist_sync(
    id: String,
    managed: std::collections::HashSet<String>,
    tracks: Vec<String>,
    state: State<'_, Desktop>,
) -> std::result::Result<crate::native_browse::Synced, String> {
    let playlist = id.clone();
    lyssna_playlist_write(
        state,
        Some(id.clone()),
        move |controls| controls.sync_playlist(&id, &managed, &tracks),
        |answer| {
            answer
                .as_ref()
                .is_ok_and(|synced| synced.added + synced.removed > 0)
                .then_some(playlist)
        },
    )
    .await
}
#[tauri::command]
async fn lyssna_playlist_rename(
    id: String,
    from: String,
    to: String,
    state: State<'_, Desktop>,
) -> std::result::Result<String, String> {
    let (playlist, renamed) = (id.clone(), to.clone());
    lyssna_playlist_write(
        state,
        None,
        move |controls| controls.rename_playlist(&id, &from, &to),
        |answer| {
            answer
                .as_ref()
                .is_ok_and(|name| *name == renamed)
                .then_some(playlist)
        },
    )
    .await
}
#[tauri::command]
async fn lyssna_playlist_cover(
    id: String,
    cover: String,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let jpeg = (cover.len() <= 6 * 1024 * 1024)
        .then(|| STANDARD.decode(cover).ok())
        .flatten()
        .ok_or("Couldn't read the playlist cover")?;
    let playlist = id.clone();
    lyssna_playlist_write(
        state,
        None,
        move |controls| controls.set_playlist_cover(&id, &jpeg).map(drop),
        |answer| answer.is_ok().then_some(playlist),
    )
    .await
}
#[tauri::command]
fn move_playlist_song(
    app: tauri::AppHandle,
    playlist: Playlist,
    from: usize,
    uri: String,
    to: usize,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    if lock(&state.0.snapshot).map_err(error)?.profile.is_none() {
        return Err("Sign in first".into());
    }
    if let Some(raw_playlist) = crate::providers::strip_ytm_id(&playlist.id).map(str::to_owned) {
        let video_id = crate::providers::strip_ytm_track_uri(&uri)
            .map(str::to_owned)
            .ok_or("Invalid YouTube Music track URI")?;
        let inner = state.0.clone();
        let route = format!("playlist:{}", playlist.id);
        let generation = lock(&inner.snapshot).map_err(error)?.generation;
        // One at a time: each move counts places in the order the last one left.
        let turn = inner.ytm_playlist_moves.clone();
        thread::spawn(move || {
            let _turn = turn
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let outcome = crate::providers::ytm::innertube::move_playlist_video(
                &inner.ytm_bridge,
                &raw_playlist,
                &video_id,
                from,
                to,
            );
            let Ok(mut snapshot) = inner.snapshot.lock() else {
                return;
            };
            let open = snapshot.route == route && snapshot.generation == generation;
            match outcome {
                Ok(()) => {
                    if open && from < snapshot.tracks.len() && to < snapshot.tracks.len() {
                        let track = snapshot.tracks.remove(from);
                        snapshot.tracks.insert(to, track);
                    }
                }
                Err(err) => {
                    // The window already moved the row; put it back.
                    if open {
                        let _ = app.emit(
                            "lyssna",
                            json!({
                                "type": "tracks",
                                "key": route,
                                "generation": generation,
                                "offset": 0,
                                "tracks": snapshot.tracks,
                                "more": snapshot.more,
                            }),
                        );
                    }
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": format!("Couldn't move the song in {}: {err}", playlist.name),
                            "error": true,
                        }),
                    );
                }
            }
        });
        return Ok(());
    }
    state
        .0
        .commands
        .send(Command::MovePlaylistSong {
            playlist,
            from,
            uri,
            to,
        })
        .map_err(error)
}
#[tauri::command]
fn remove_from_playlist(
    app: tauri::AppHandle,
    playlist: Playlist,
    index: usize,
    uri: String,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    if lock(&state.0.snapshot).map_err(error)?.profile.is_none() {
        return Err("Sign in first".into());
    }
    if let Some(raw_playlist) = crate::providers::strip_ytm_id(&playlist.id).map(str::to_owned) {
        let Some(video_id) = crate::providers::strip_ytm_track_uri(&uri).map(str::to_owned) else {
            return Err("Invalid YouTube Music track URI".into());
        };
        let inner = state.0.clone();
        let name = playlist.name.clone();
        thread::spawn(move || {
            match crate::providers::ytm::innertube::remove_playlist_video(
                &inner.ytm_bridge,
                &raw_playlist,
                &video_id,
                index,
            ) {
                Ok(()) => {
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": format!("Removed from {name}"),
                            "error": false,
                        }),
                    );
                }
                Err(err) => {
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": format!("Couldn't remove song from {name}: {err}"),
                            "error": true,
                        }),
                    );
                }
            }
        });
        return Ok(());
    }
    state
        .0
        .commands
        .send(Command::RemoveFromPlaylist {
            playlist,
            index,
            uri,
        })
        .map_err(error)
}
#[tauri::command]
fn remove_playlist(
    app: tauri::AppHandle,
    id: String,
    name: String,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    if lock(&state.0.snapshot).map_err(error)?.profile.is_none() {
        return Err("Sign in first".into());
    }
    if let Some(raw_playlist) = crate::providers::strip_ytm_id(&id).map(str::to_owned) {
        let inner = state.0.clone();
        let full_id = id.clone();
        thread::spawn(move || {
            match crate::providers::ytm::innertube::delete_or_unsave_playlist(
                &inner.ytm_bridge,
                &raw_playlist,
            ) {
                Ok(deleted) => {
                    if let Ok(mut ytm) = inner.ytm_playlists.lock() {
                        ytm.retain(|p| p.id != full_id);
                    }
                    publish_unified_library(&inner, &app);
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": if deleted {
                                format!("Deleted {name}")
                            } else {
                                format!("Removed {name} from Your Library")
                            },
                            "error": false,
                        }),
                    );
                }
                Err(err) => {
                    crate::native::diagnostic(&format!(
                        "ytm remove_playlist {full_id} failed: {err:#}"
                    ));
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": format!("Couldn't remove {name}: {err}"),
                            "error": true,
                        }),
                    );
                }
            }
        });
        return Ok(());
    }
    state
        .0
        .commands
        .send(Command::RemovePlaylist { id, name })
        .map_err(error)
}
#[tauri::command]
fn create_playlist(
    app: tauri::AppHandle,
    name: String,
    tracks: Vec<Track>,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    if lock(&state.0.snapshot).map_err(error)?.profile.is_none() {
        return Err("Sign in first".into());
    }
    if tracks.len() > 10_000 {
        return Err("Choose fewer songs".into());
    }
    let has_spotify = state
        .0
        .providers
        .is_connected(crate::providers::ProviderId::Spotify);
    let has_ytm = state
        .0
        .providers
        .is_connected(crate::providers::ProviderId::YouTubeMusic);
    let preferred = state.0.providers.effective_preferred();
    let create_on_ytm =
        has_ytm && (!has_spotify || preferred == Some(crate::providers::ProviderId::YouTubeMusic));
    if create_on_ytm {
        let inner = state.0.clone();
        thread::spawn(move || {
            let vids = crate::providers::ytm::innertube::resolve_tracks_to_ytm_video_ids(
                &inner.ytm_bridge,
                &tracks,
            );
            match crate::providers::ytm::innertube::create_playlist(&inner.ytm_bridge, &name, &vids)
            {
                Ok(_) => {
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": format!("Created {name}"),
                            "error": false,
                        }),
                    );
                    refresh_ytm_library(inner, app);
                }
                Err(err) => {
                    let _ = app.emit(
                        "lyssna",
                        json!({
                            "type": "notice",
                            "message": format!("Couldn't create playlist: {err}"),
                            "error": true,
                        }),
                    );
                }
            }
        });
        return Ok(());
    }
    state
        .0
        .commands
        .send(Command::CreatePlaylist { name, tracks })
        .map_err(error)
}
/// WebView2 switches, the same for every window since they share one
/// browser. wry's defaults, plus: after three GPU process crashes, as a
/// driver reset during a game causes, Chromium falls back to software
/// rendering until restart, dropping lyrics to a few dozen frames a
/// second. Without the limit it brings hardware rendering back each time.
// WebRtcHideLocalIpsWithMdns is off so the music video's local connection to
// the YouTube Music window finds it by address, not by an mDNS name.
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,WebRtcHideLocalIpsWithMdns --disable-gpu-process-crash-limit";

/// Safari's user agent for the installed Safari; WKWebView's own leaves out
/// the version and Safari tokens.
#[cfg(target_os = "macos")]
pub(crate) fn safari_user_agent() -> String {
    let version = std::process::Command::new("defaults")
        .args([
            "read",
            "/Applications/Safari.app/Contents/Info",
            "CFBundleShortVersionString",
        ])
        .output()
        .ok()
        .and_then(|output| String::from_utf8(output.stdout).ok())
        .map(|version| version.trim().to_owned())
        .filter(|version| {
            !version.is_empty() && version.chars().all(|c| c.is_ascii_digit() || c == '.')
        })
        .unwrap_or_else(|| "26.0".into());
    format!(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/{version} Safari/605.1.15"
    )
}
/// Rounds a borderless window's corners wider than Windows' own 8 px.
#[cfg(windows)]
fn round_corners(
    window: &tauri::WebviewWindow,
    width: i32,
    height: i32,
    radius: i32,
) -> Result<()> {
    use windows::Win32::{
        Foundation::HWND,
        Graphics::Gdi::{CreateRoundRectRgn, SetWindowRgn},
    };
    let hwnd = HWND(window.hwnd()?.0 as _);
    // The window owns the region once set.
    unsafe {
        let region = CreateRoundRectRgn(0, 0, width + 1, height + 1, radius * 2, radius * 2);
        if SetWindowRgn(hwnd, Some(region), true) == 0 {
            anyhow::bail!("Could not round the window's corners");
        }
    }
    Ok(())
}

#[cfg(windows)]
struct WebviewProfile(std::path::PathBuf);

fn webview_window<'a>(
    app: &'a tauri::AppHandle,
    label: &str,
    url: tauri::WebviewUrl,
) -> tauri::WebviewWindowBuilder<'a, tauri::Wry, tauri::AppHandle> {
    let builder = tauri::WebviewWindowBuilder::new(app, label, url);
    #[cfg(windows)]
    let builder = builder.data_directory(app.state::<WebviewProfile>().0.clone());
    builder
}

/// Cinema Lyrics, as the pixels-spicy-lyrics fork's: the full screen lyrics
/// in a normal window of their own, framed so it moves, resizes and maximizes
/// like any other, and remembered where it was last left. The button toggles
/// it, as the fork's does.
#[tauri::command]
async fn toggle_cinema_lyrics(app: tauri::AppHandle) -> std::result::Result<(), String> {
    const LABEL: &str = "cinema";
    let result = || -> Result<()> {
        if let Some(window) = app.get_webview_window(LABEL) {
            window.close()?;
            return Ok(());
        }
        webview_window(
            &app,
            LABEL,
            tauri::WebviewUrl::App("index.html?view=cinema".into()),
        )
        .title("Lyssna Cinema")
        .inner_size(1280.0, 720.0)
        .min_inner_size(640.0, 360.0)
        .theme(Some(tauri::Theme::Dark))
        .background_color(tauri::window::Color(0, 0, 0, 0xff))
        .additional_browser_args(BROWSER_ARGS)
        .build()?;
        Ok(())
    };
    result().map_err(error)
}
/// Spicy Lyrics' popup lyrics: the lyrics in their own small window that
/// stays above others, opened again from where it was last closed. The page
/// is Lyssna's own, in its lyrics popout view. Its button also closes it.
#[tauri::command]
async fn toggle_lyrics_popout(app: tauri::AppHandle) -> std::result::Result<(), String> {
    const LABEL: &str = "lyrics-popout";
    let result = || -> Result<()> {
        if let Some(window) = app.get_webview_window(LABEL) {
            if window.is_minimized()? {
                window.unminimize()?;
                window.set_focus()?;
            } else {
                window.close()?;
            }
            return Ok(());
        }
        webview_window(
            &app,
            LABEL,
            tauri::WebviewUrl::App("index.html?view=lyrics-popout".into()),
        )
        .title("Lyssna Lyrics")
        // Frameless like Spicy Lyrics' popup; the page draws its own close
        // button and drags the window.
        .decorations(false)
        .shadow(true)
        .inner_size(900.0, 640.0)
        .min_inner_size(360.0, 260.0)
        .always_on_top(true)
        .theme(Some(tauri::Theme::Dark))
        .background_color(tauri::window::Color(0x12, 0x12, 0x12, 0xff))
        .additional_browser_args(BROWSER_ARGS)
        .build()?;
        Ok(())
    };
    result().map_err(error)
}
/// Centres a sheet over the window that opened it, at most `max_width` by
/// `max_height` logical pixels.
fn place_sheet(
    main: &tauri::WebviewWindow,
    window: &tauri::WebviewWindow,
    max_width: f64,
    max_height: f64,
) -> Result<()> {
    let (origin, size, scale) = (
        main.inner_position()?,
        main.inner_size()?,
        main.scale_factor()?,
    );
    let width = (f64::from(size.width) * 0.9).min(max_width * scale);
    let height = (f64::from(size.height) * 0.9).min(max_height * scale);
    window.set_size(tauri::PhysicalSize::new(width, height))?;
    #[cfg(windows)]
    round_corners(window, width as i32, height as i32, (18. * scale) as i32)?;
    window.set_position(tauri::PhysicalPosition::new(
        f64::from(origin.x) + (f64::from(size.width) - width) / 2.,
        f64::from(origin.y) + (f64::from(size.height) - height) / 2.,
    ))?;
    Ok(())
}
fn profile_page_url(user: &str) -> Result<url::Url> {
    let name = user.trim().trim_start_matches('@');
    let path = format!("/{name}");
    ensure!(is_profile_path(&path) && name != "me", "Invalid profile");
    let opened = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_millis());
    Ok(url::Url::parse(&format!(
        "https://lyssna.org{path}?embed&opened={opened}"
    ))?)
}
fn song_page_url(song_id: &str) -> Result<url::Url> {
    ensure!(
        song_id.len() == 36 && song_id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'),
        "Invalid song"
    );
    // A fresh query each open: WebView2 reused a cached page from before a
    // site deploy, whose stylesheets no longer existed.
    let opened = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_millis());
    Ok(url::Url::parse(&format!(
        "https://lyssna.org/song/{song_id}?embed&opened={opened}"
    ))?)
}
/// Marks a sheet navigation that should open in the browser instead.
const OPEN_IN_BROWSER: &str = "lyssna-browser";
/// Marks a sheet navigation that asks for the sheet to close.
const CLOSE_SHEET: &str = "lyssna-close";
/// The song sheet's top bar, as in Lyssna Lyrics: "Open in browser" and a
/// close button over the page's top right. The page is told how far the bar
/// reaches in from the right, so a profile's search docks beside it. The
/// sheet is its own window, so both buttons navigate to a marked URL that
/// its navigation handler acts on instead.
const SONG_SHEET_SCRIPT: &str = r##"(() => {
  if (window.top !== window) return;
  const local = location.origin !== "https://lyssna.org";
  const shown = () => new URL((local && new URLSearchParams(location.search).get("page")) || location.href);
  const go = (marker) => {
    const page = shown();
    page.searchParams.set(marker, "1");
    location.href = page.href;
  };
  const icon = (paths, size = 15) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const add = () => {
    if (document.getElementById("lyssna-sheet-actions")) return;
    const kind = shown().pathname.startsWith("/song/") ? "song page" : "profile";
    const bar = document.createElement("div");
    bar.id = "lyssna-sheet-actions";
    bar.style.cssText = "position:fixed;top:12px;right:12px;z-index:2147483647;display:flex;align-items:center;gap:8px";
    const button = (label, html, marker) => {
      const element = document.createElement("button");
      element.type = "button";
      element.innerHTML = html;
      element.setAttribute("aria-label", label);
      element.style.cssText = `box-sizing:border-box;display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 10px;border:1px solid #ffffff24;border-radius:999px;background:#101014b8;color:#fff;font:600 13px/1 ${getComputedStyle(document.body).fontFamily};cursor:pointer;-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px)`;
      element.addEventListener("mouseenter", () => { element.style.background = "#28282ee8"; });
      element.addEventListener("mouseleave", () => { element.style.background = "#101014b8"; });
      element.addEventListener("click", () => go(marker));
      return element;
    };
    bar.append(
      button("Open in browser", `${icon('<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>')} Open in browser`, "lyssna-browser"),
      button(`Close Lyssna ${kind}`, icon('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', 18), "lyssna-close"),
    );
    document.body.append(bar);
    const edge = () => document.documentElement.style.setProperty(
      "--spotify-sheet-actions-edge", `${Math.ceil(innerWidth - bar.getBoundingClientRect().left)}px`);
    new ResizeObserver(edge).observe(bar);
    addEventListener("resize", edge);
    edge();
  };
  addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog[open]")) go("lyssna-close");
  });
  if (document.body) add();
  else document.addEventListener("DOMContentLoaded", add);
})();"##;
/// lyssna.org pages that share the top level with profiles, which live at
/// lyssna.org/<username>.
const SITE_PAGES: [&str; 28] = [
    "aboutus",
    "account",
    "add",
    "admin",
    "album",
    "authorize",
    "connect",
    "developers",
    "device",
    "guides",
    "import",
    "login",
    "lyssens",
    "metrics",
    "notifications",
    "privacy",
    "profile",
    "register",
    "reset",
    "search",
    "song",
    "songs",
    "stats",
    "status",
    "submission",
    "terms",
    "verify",
    "wanted",
];
/// A lyssna.org profile: /<username>, /me, an account id, or the old /u/<name>.
fn is_profile_path(path: &str) -> bool {
    if path.starts_with("/u/") {
        return true;
    }
    let Some(name) = path
        .strip_prefix('/')
        .map(|rest| rest.trim_end_matches('/'))
    else {
        return false;
    };
    if name.contains('/') || SITE_PAGES.contains(&name.to_ascii_lowercase().as_str()) {
        return false;
    }
    name == "me"
        || (name.len() == 36
            && name.char_indices().all(|(at, c)| {
                if matches!(at, 8 | 13 | 18 | 23) {
                    c == '-'
                } else {
                    c.is_ascii_hexdigit()
                }
            }))
        || ((3..=24).contains(&name.len())
            && name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-')))
}
fn closes_sheet(url: &url::Url) -> bool {
    url.query_pairs().any(|(key, _)| key == CLOSE_SHEET)
}
/// The page a sheet's "Open in browser" asked for, without the sheet's own
/// query parameters.
fn browser_page(url: &url::Url) -> Option<url::Url> {
    if !url.query_pairs().any(|(key, _)| key == OPEN_IN_BROWSER) {
        return None;
    }
    let mut page = url.clone();
    let kept: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(key, _)| !matches!(key.as_ref(), OPEN_IN_BROWSER | "embed" | "opened"))
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    page.set_query(None);
    if !kept.is_empty() {
        page.query_pairs_mut().extend_pairs(kept);
    }
    Some(page)
}
/// The song's lyrics page from lyssna.org in a sheet over the window that
/// asked, like the creator profile sheet. Song and profile links stay in
/// the sheet; the rest of the site and other sites open in the browser.
#[tauri::command]
async fn open_song_page(
    app: tauri::AppHandle,
    caller: tauri::WebviewWindow,
    song_id: String,
) -> std::result::Result<(), String> {
    open_site_sheet(app, caller, song_page_url(&song_id))
}
/// A Lyssna account's lyssna.org profile in the same sheet as song pages.
#[tauri::command]
async fn open_profile_page(
    app: tauri::AppHandle,
    caller: tauri::WebviewWindow,
    user: String,
) -> std::result::Result<(), String> {
    open_site_sheet(app, caller, profile_page_url(&user))
}
/// The app's own page a sheet opens on: a skeleton until lyssna.org answers,
/// or a message when it can't be reached.
const SHEET_PAGE: &str = "site-sheet.html";
struct SheetPages {
    local: Option<url::Url>,
    site: url::Url,
}
fn is_sheet_page(url: &url::Url) -> bool {
    url.path().trim_start_matches('/') == SHEET_PAGE
        && matches!(
            url.host_str(),
            Some("tauri.localhost" | "localhost" | "127.0.0.1")
        )
}
/// Swaps the browser's own error page, or a skeleton that has waited too
/// long, for the sheet's message.
fn show_sheet_failure(window: &tauri::WebviewWindow, pages: &Arc<Mutex<SheetPages>>, late: bool) {
    let pages = pages.clone();
    let sheet = window.clone();
    let _ = window.eval_with_callback("location.href", move |found| {
        let shown = serde_json::from_str::<String>(&found)
            .ok()
            .and_then(|href| url::Url::parse(&href).ok());
        // Released before navigating, whose handler takes the lock again.
        let Ok((local, site)) = pages
            .lock()
            .map(|pages| (pages.local.clone(), pages.site.clone()))
        else {
            return;
        };
        let waiting = shown.as_ref().is_some_and(is_sheet_page);
        let failed = shown.is_some_and(|url| {
            url.scheme() == "chrome-error"
                || (late && waiting && !url.query_pairs().any(|(key, _)| key == "failed"))
        });
        if let (true, Some(mut target)) = (failed, local) {
            target
                .query_pairs_mut()
                .clear()
                .append_pair("page", site.as_str())
                .append_pair("failed", "");
            let _ = sheet.navigate(target);
        }
    });
}
/// Whether another window is in front, or `None` while none is.
#[cfg(windows)]
fn window_left(window: &tauri::WebviewWindow) -> Option<bool> {
    let Ok(own) = window.hwnd() else {
        return Some(false);
    };
    let front = unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
    (!front.is_invalid()).then_some(front.0 != own.0)
}
#[cfg(not(windows))]
fn window_left(window: &tauri::WebviewWindow) -> Option<bool> {
    Some(!window.is_focused().unwrap_or(true))
}
/// Closes a sheet once another window is in front. The focus event alone
/// comes from the page, which also loses focus while moving between the
/// app's own page and the site.
fn close_once_left(window: &tauri::WebviewWindow) {
    let window = window.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_millis(120)).await;
            match window_left(&window) {
                Some(true) => {
                    let _ = window.close();
                    return;
                }
                Some(false) => return,
                None => {}
            }
        }
    });
}
fn open_site_sheet(
    app: tauri::AppHandle,
    caller: tauri::WebviewWindow,
    url: Result<url::Url>,
) -> std::result::Result<(), String> {
    const LABEL: &str = "song-page";
    let result = || -> Result<()> {
        let url = url?;
        if let Some(window) = app.get_webview_window(LABEL) {
            let _ = window.close();
        }
        let main = caller;
        let listens = app.clone();
        let still = lock(&app.state::<Desktop>().0.snapshot)?
            .settings
            .reduce_motion;
        let local = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("page", url.as_str())
            .extend_pairs(still.then_some(("still", "")))
            .finish();
        let asked = Arc::new(Mutex::new(SheetPages {
            local: None,
            site: url,
        }));
        let visits = asked.clone();
        let loads = asked.clone();
        let start = tauri::WebviewUrl::App(format!("{SHEET_PAGE}?{local}").into());
        let window = webview_window(&app, LABEL, start)
            .title("Lyssna lyrics")
            .decorations(false)
            .resizable(false)
            .skip_taskbar(true)
            .shadow(false)
            .visible(false)
            .theme(Some(tauri::Theme::Dark))
            .background_color(tauri::window::Color(0x0a, 0x0a, 0x0b, 0xff))
            .parent(&main)?
            .additional_browser_args(BROWSER_ARGS)
            .initialization_script(SONG_SHEET_SCRIPT)
            .on_navigation(move |url| {
                if let Some(uri) = listen_uri(url) {
                    let _ = listens.emit("lyssna", json!({"type":"play_uri","uri":uri}));
                    return false;
                }
                if closes_sheet(url) {
                    let app = listens.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Some(window) = app.get_webview_window(LABEL) {
                            let _ = window.close();
                        }
                    });
                    return false;
                }
                if let Some(page) = browser_page(url) {
                    if page.scheme() == "https" {
                        let _ = webbrowser::open(page.as_str());
                    }
                    return false;
                }
                if url.scheme() == "https"
                    && url.host_str() == Some("lyssna.org")
                    && (url.path().starts_with("/song/") || is_profile_path(url.path()))
                {
                    if let Ok(mut pages) = visits.lock() {
                        pages.site = url.clone();
                    }
                    return true;
                }
                if is_sheet_page(url) {
                    if let Ok(mut pages) = visits.lock() {
                        pages.local.get_or_insert_with(|| url.clone());
                    }
                    return true;
                }
                if url.scheme() == "https" {
                    let _ = webbrowser::open(url.as_str());
                }
                false
            })
            .on_page_load(move |window, load| {
                if matches!(load.event(), tauri::webview::PageLoadEvent::Finished) {
                    show_sheet_failure(&window, &loads, false);
                }
            })
            .build()?;
        let late = window.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(8)).await;
            show_sheet_failure(&late, &asked, true);
        });
        if let Err(problem) = place_sheet(&main, &window, 1200., 860.) {
            let _ = window.close();
            return Err(problem);
        }
        let _ = app.emit("lyssna", json!({"type":"creator_profile","open":true}));
        let events = app.clone();
        let sheet = window.clone();
        window.on_window_event(move |event| match event {
            tauri::WindowEvent::Focused(false) => close_once_left(&sheet),
            tauri::WindowEvent::Destroyed => {
                let _ = events.emit("lyssna", json!({"type":"creator_profile","open":false}));
            }
            _ => {}
        });
        window.show()?;
        window.set_focus()?;
        Ok(())
    };
    result().map_err(|problem| {
        crate::native::diagnostic(&format!("song page failed: {problem}"));
        error(problem)
    })
}
/// A Spotify user's profile page, read through this account's native session.
#[tauri::command]
async fn user_profile(
    state: State<'_, Desktop>,
    user: String,
) -> std::result::Result<crate::user_profile::UserProfilePage, String> {
    if !crate::user_profile::valid_user(&user) {
        return Err("Invalid Spotify profile".into());
    }
    let account = lock(&state.0.snapshot)
        .map_err(error)?
        .profile
        .as_ref()
        .context("Sign in first")
        .map_err(error)?
        .id
        .clone();
    let controls = state.0.controls.scoped(&account).map_err(error)?;
    tauri::async_runtime::spawn_blocking(move || {
        controls.run(async |session| crate::user_profile::fetch(session, &user).await)
    })
    .await
    .map_err(error)?
    .map_err(|_| "Profile unavailable. Try again shortly.".to_owned())
}
fn session_controls(
    state: &State<'_, Desktop>,
) -> std::result::Result<crate::native::NativeControls, String> {
    let account = lock(&state.0.snapshot)
        .map_err(error)?
        .profile
        .as_ref()
        .context("Sign in first")
        .map_err(error)?
        .id
        .clone();
    state.0.controls.scoped(&account).map_err(error)
}
#[tauri::command]
async fn playlist_privacy(
    state: State<'_, Desktop>,
    id: String,
) -> std::result::Result<crate::native_browse::Privacy, String> {
    let controls = session_controls(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        controls.run(async |session| crate::native_browse::privacy(session, &id).await)
    })
    .await
    .map_err(error)?
    .map_err(|error| format!("{error:#}"))
}
#[tauri::command]
async fn set_playlist_private(
    state: State<'_, Desktop>,
    id: String,
    private: bool,
) -> std::result::Result<crate::native_browse::Privacy, String> {
    let controls = session_controls(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        controls.run(async |session| crate::native_browse::set_private(session, &id, private).await)
    })
    .await
    .map_err(error)?
    .map_err(|error| format!("{error:#}"))
}
#[tauri::command]
async fn set_playlist_on_profile(
    state: State<'_, Desktop>,
    id: String,
    shown: bool,
) -> std::result::Result<crate::native_browse::Privacy, String> {
    let controls = session_controls(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        controls
            .run(async |session| crate::native_browse::set_on_profile(session, &id, shown).await)
    })
    .await
    .map_err(error)?
    .map_err(|error| format!("{error:#}"))
}
/// Saved albums and followed artists, newest first, for Your Library across connected providers.
#[tauri::command]
async fn library_items(
    state: State<'_, Desktop>,
) -> std::result::Result<crate::library_items::LibraryItems, String> {
    let inner = state.0.clone();
    let (account, has_spotify, has_ytm) = {
        let snapshot = lock(&inner.snapshot).map_err(error)?;
        let account = snapshot
            .profile
            .as_ref()
            .context("Sign in first")
            .map_err(error)?
            .id
            .clone();
        let has_spotify = inner
            .providers
            .is_connected(crate::providers::ProviderId::Spotify)
            && snapshot.native_ready;
        let has_ytm = inner
            .providers
            .is_connected(crate::providers::ProviderId::YouTubeMusic);
        (account, has_spotify, has_ytm)
    };
    let controls = if has_spotify {
        inner.controls.scoped(&account).ok()
    } else {
        None
    };
    let ytm_bridge = inner.ytm_bridge.clone();
    let preferred = inner.providers.effective_preferred();
    tauri::async_runtime::spawn_blocking(move || {
        let mut album_buckets = Vec::new();
        let mut artist_buckets = Vec::new();
        let mut recency = std::collections::HashMap::new();
        let mut any_ok = false;

        if let Some(controls) = controls
            && let Ok(sp) = controls.run(crate::library_items::fetch)
        {
            any_ok = true;
            recency.extend(sp.recency);
            album_buckets.push((crate::providers::ProviderId::Spotify, sp.albums));
            artist_buckets.push((crate::providers::ProviderId::Spotify, sp.artists));
        }

        if has_ytm {
            if let Ok(ytm_albums) = crate::providers::ytm::innertube::library_albums(&ytm_bridge) {
                any_ok = true;
                album_buckets.push((crate::providers::ProviderId::YouTubeMusic, ytm_albums));
            }
            if let Ok(ytm_artists) = crate::providers::ytm::innertube::library_artists(&ytm_bridge)
            {
                any_ok = true;
                artist_buckets.push((crate::providers::ProviderId::YouTubeMusic, ytm_artists));
            }
        }

        if !any_ok && (has_spotify || has_ytm) {
            return Err(anyhow::anyhow!(
                "Albums and artists are unavailable. Try again shortly."
            ));
        }
        Ok(crate::library_items::LibraryItems {
            albums: crate::providers::aggregate::aggregate_albums(album_buckets, preferred),
            artists: crate::providers::aggregate::aggregate_artists(artist_buckets, preferred),
            recency,
        })
    })
    .await
    .map_err(error)?
    .map_err(|_| "Albums and artists are unavailable. Try again shortly.".to_owned())
}
/// New releases from followed artists, as Spotify's What's New panel.
#[tauri::command]
async fn whats_new(
    kind: String,
    offset: u64,
    limit: u64,
    state: State<'_, Desktop>,
) -> std::result::Result<crate::whats_new::Page, String> {
    let controls = signed_in_controls(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        controls.run(async |session| crate::whats_new::fetch(session, &kind, offset, limit).await)
    })
    .await
    .map_err(error)?
    .map_err(|_| "What's New is unavailable. Try again shortly.".to_owned())
}
#[tauri::command]
async fn whats_new_seen(
    ids: Vec<String>,
    state: State<'_, Desktop>,
) -> std::result::Result<(), String> {
    if ids.len() > 100 {
        return Err("Too many releases".into());
    }
    let controls = signed_in_controls(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        controls.run(async |session| crate::whats_new::mark_seen(session, &ids).await)
    })
    .await
    .map_err(error)?
    .map_err(error)
}
/// Follow or unfollow a Spotify user; returns the confirmed state.
#[tauri::command]
async fn follow_user(
    state: State<'_, Desktop>,
    user: String,
    follow: bool,
) -> std::result::Result<bool, String> {
    if !crate::user_profile::valid_user(&user) {
        return Err("Invalid Spotify profile".into());
    }
    let account = lock(&state.0.snapshot)
        .map_err(error)?
        .profile
        .as_ref()
        .context("Sign in first")
        .map_err(error)?
        .id
        .clone();
    let controls = state.0.controls.scoped(&account).map_err(error)?;
    tauri::async_runtime::spawn_blocking(move || {
        controls
            .run(async |session| crate::user_profile::set_following(session, &user, follow).await)
    })
    .await
    .map_err(error)?
    .map_err(|_| {
        if follow {
            "Could not follow this profile. Try again shortly.".to_owned()
        } else {
            "Could not unfollow this profile. Try again shortly.".to_owned()
        }
    })
}
/// The next page of one search category, for "Load more".
#[tauri::command]
async fn search_page(
    state: State<'_, Desktop>,
    query: String,
    kind: String,
    offset: usize,
) -> std::result::Result<crate::search::SearchPage, String> {
    let has_spotify = state
        .0
        .providers
        .is_connected(crate::providers::ProviderId::Spotify);
    if !has_spotify {
        return Ok(crate::search::SearchPage {
            results: crate::search::SearchResults::default(),
            more: false,
        });
    }
    let account = lock(&state.0.snapshot)
        .map_err(error)?
        .profile
        .as_ref()
        .context("Sign in first")
        .map_err(error)?
        .id
        .clone();
    let controls = state.0.controls.scoped(&account).map_err(error)?;
    tauri::async_runtime::spawn_blocking(move || {
        controls.run(async |session| crate::search::page(session, &query, &kind, offset).await)
    })
    .await
    .map_err(error)?
    .map_err(|_| "More results are unavailable right now. Try again shortly.".to_owned())
}
use crate::native::OFFLINE_DEVICE;
/// The offline status line is how the window knows to show its banner.
fn ready_status(device: &str) -> String {
    if device == OFFLINE_DEVICE {
        "Offline · playing downloads".into()
    } else {
        "Ready · this computer".into()
    }
}
fn signed_in_controls(
    state: &State<'_, Desktop>,
) -> std::result::Result<crate::native::NativeControls, String> {
    let account = lock(&state.0.snapshot)
        .map_err(error)?
        .profile
        .as_ref()
        .context("Sign in first")
        .map_err(error)?
        .id
        .clone();
    state.0.controls.scoped(&account).map_err(error)
}
fn downloadable_collection(uri: &str) -> bool {
    ["spotify:playlist:", "spotify:album:"]
        .iter()
        .any(|prefix| uri.starts_with(prefix))
        || (uri.starts_with("spotify:user:") && uri.ends_with(":collection"))
}
fn emit_downloads(app: &tauri::AppHandle, account: &str) {
    if let Ok(status) = crate::offline_sync::status(account) {
        let _ = app.emit("lyssna", json!({"type":"downloads","status":status}));
    }
}
#[tauri::command]
fn offline_status(
    state: State<'_, Desktop>,
) -> std::result::Result<crate::offline_sync::Status, String> {
    crate::offline_sync::status(&signed_in_account(&state).map_err(error)?).map_err(error)
}
#[tauri::command]
fn offline_remove(
    app: tauri::AppHandle,
    state: State<'_, Desktop>,
    uri: String,
) -> std::result::Result<(), String> {
    let account = signed_in_account(&state).map_err(error)?;
    crate::offline_sync::remove(&account, &uri).map_err(error)?;
    emit_downloads(&app, &account);
    Ok(())
}
#[tauri::command]
fn offline_download(
    app: tauri::AppHandle,
    state: State<'_, Desktop>,
    uri: String,
    name: String,
    image: Option<String>,
    tracks: Vec<String>,
) -> std::result::Result<(), String> {
    if !downloadable_collection(&uri) {
        return Err("Only playlists, albums and Liked Songs download".into());
    }
    let account = signed_in_account(&state).map_err(error)?;
    let session = state
        .0
        .controls
        .scoped(&account)
        .and_then(|controls| controls.session())
        .map_err(|failure| {
            crate::native::diagnostic(&format!(
                "event download refused {uri}: no Spotify session: {failure:#}"
            ));
            "Downloads need a connection to Spotify".to_owned()
        })?;
    let mut seen = std::collections::HashSet::new();
    let tracks = tracks
        .into_iter()
        .filter(|track| track.starts_with("spotify:track:") && seen.insert(track.clone()))
        .collect();
    let collection = crate::offline::Collection {
        uri,
        name,
        image,
        tracks,
    };
    start_download(app, session, account, collection);
    Ok(())
}
fn start_download(
    app: tauri::AppHandle,
    session: librespot_core::Session,
    account: String,
    collection: crate::offline::Collection,
) {
    let _ = std::thread::Builder::new()
        .name("lyssna-downloads".into())
        .spawn(move || {
            let uri = collection.uri.clone();
            crate::native::diagnostic(&format!(
                "event download start {uri}: {} songs",
                collection.tracks.len()
            ));
            let result = crate::offline_sync::download(&session, collection, || {
                emit_downloads(&app, &account)
            });
            emit_downloads(&app, &account);
            if let Err(failure) = result {
                crate::native::diagnostic(&format!("event download failed {uri}: {failure:#}"));
                let _ = app.emit(
                    "lyssna",
                    json!({"type":"notice","message":format!("{failure:#}"),"error":true}),
                );
            }
        });
}
/// Brings downloads up to date with Spotify, as its client does: songs
/// added to a downloaded list download, removed ones are deleted, and
/// unfinished downloads carry on.
fn resume_downloads(
    app: &tauri::AppHandle,
    controls: &crate::native::NativeControls,
    account: &str,
) {
    sync_downloads(app, controls, account, None);
}
fn sync_downloads(
    app: &tauri::AppHandle,
    controls: &crate::native::NativeControls,
    account: &str,
    only: Option<String>,
) {
    let collections: Vec<_> = crate::offline_sync::collections(account)
        .into_iter()
        .filter(|collection| only.as_ref().is_none_or(|uri| &collection.uri == uri))
        .collect();
    if collections.is_empty() {
        return;
    }
    let Ok(session) = controls
        .scoped(account)
        .and_then(|controls| controls.session())
    else {
        return;
    };
    let app = app.clone();
    let account = account.to_owned();
    let _ = std::thread::Builder::new()
        .name("lyssna-download-sync".into())
        .spawn(move || {
            for collection in collections {
                let collection = match crate::offline_sync::refreshed(&session, collection.clone())
                {
                    Ok(current) => current,
                    Err(failure) => {
                        crate::native::diagnostic(&format!(
                            "event download list not refreshed {}: {failure:#}",
                            collection.uri
                        ));
                        collection
                    }
                };
                start_download(app.clone(), session.clone(), account.clone(), collection);
            }
        });
}
#[tauri::command]
fn offline_refresh(state: State<'_, Desktop>, app: tauri::AppHandle, uri: String) {
    if let Ok(account) = signed_in_account(&state) {
        sync_downloads(&app, &state.0.controls, &account, Some(uri));
    }
}
#[tauri::command]
fn offline_location() -> std::result::Result<String, String> {
    crate::offline::base_directory()
        .map(|path| path.display().to_string())
        .map_err(error)
}
/// Spotify's "Change location": downloads move to the chosen folder.
#[tauri::command]
async fn offline_move(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: State<'_, Desktop>,
) -> std::result::Result<Option<String>, String> {
    #[cfg(windows)]
    let owner = window
        .hwnd()
        .map(|hwnd| hwnd.0 as isize)
        .unwrap_or_default();
    #[cfg(not(windows))]
    let owner = {
        let _ = window;
        0
    };
    let inner = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Option<String>> {
        let Some(folder) = pick_folder(owner)? else {
            return Ok(None);
        };
        let moved = crate::offline_sync::relocate(&folder, || {
            let mut snapshot = lock(&inner.snapshot)?;
            snapshot.settings.offline_location = Some(folder.display().to_string());
            snapshot.settings.save()
        })?;
        let account = lock(&inner.snapshot)?
            .profile
            .as_ref()
            .map(|profile| profile.id.clone());
        if let Some(account) = account {
            crate::offline_sync::publish(&account);
            emit_downloads(&app, &account);
            resume_downloads(&app, &inner.controls, &account);
        }
        Ok(Some(moved.display().to_string()))
    })
    .await
    .map_err(|_| "Folder picker unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
fn offline_remove_all(
    app: tauri::AppHandle,
    state: State<'_, Desktop>,
) -> std::result::Result<bool, String> {
    let account = signed_in_account(&state).map_err(error)?;
    crate::offline_sync::forget_all().map_err(error)?;
    emit_downloads(&app, &account);
    Ok(true)
}
#[tauri::command]
fn offline_songs(state: State<'_, Desktop>) -> std::result::Result<Vec<String>, String> {
    crate::offline_sync::downloaded_songs(&signed_in_account(&state).map_err(error)?).map_err(error)
}
#[tauri::command]
async fn search_warm(state: State<'_, Desktop>, query: String) -> std::result::Result<(), String> {
    if !state
        .0
        .providers
        .is_connected(crate::providers::ProviderId::Spotify)
    {
        return Ok(());
    }
    let controls = signed_in_controls(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        controls.run(async |session| crate::search::catalogue(session, &query).await)
    })
    .await
    .map_err(error)?
    .map(|_| ())
    .map_err(|_| "Search is unavailable right now.".to_owned())
}
#[tauri::command]
async fn search_suggestions(
    state: State<'_, Desktop>,
    query: String,
) -> std::result::Result<crate::search::Suggestions, String> {
    let has_spotify = state
        .0
        .providers
        .is_connected(crate::providers::ProviderId::Spotify);
    let has_ytm = state
        .0
        .providers
        .is_connected(crate::providers::ProviderId::YouTubeMusic);
    if !has_spotify && has_ytm {
        let bridge = state.0.ytm_bridge.clone();
        return tauri::async_runtime::spawn_blocking(move || {
            crate::providers::ytm::innertube::search_suggestions(&bridge, &query)
        })
        .await
        .map_err(error)?
        .map_err(|_| "Search suggestions are unavailable right now.".to_owned());
    }
    let controls = signed_in_controls(&state)?;
    let ytm_bridge = has_ytm.then(|| state.0.ytm_bridge.clone());
    let preferred = search_preference(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let mut sp = controls.run(async |session| crate::search::suggest(session, &query).await)?;
        if let Some(bridge) = ytm_bridge
            && let Ok(ytm) = crate::providers::ytm::innertube::search_suggestions(&bridge, &query)
        {
            for term in ytm.terms {
                if !sp.terms.iter().any(|t| t.eq_ignore_ascii_case(&term)) {
                    sp.terms.push(term);
                }
            }
            sp.results = crate::providers::aggregate::aggregate_search(
                vec![
                    (crate::providers::ProviderId::Spotify, sp.results),
                    (crate::providers::ProviderId::YouTubeMusic, ytm.results),
                ],
                preferred,
                &query,
            );
        }
        Ok::<_, anyhow::Error>(sp)
    })
    .await
    .map_err(error)?
    .map_err(|_| "Search suggestions are unavailable right now.".to_owned())
}
#[tauri::command]
async fn browse_categories(
    state: State<'_, Desktop>,
) -> std::result::Result<Vec<crate::browse::Category>, String> {
    let has_spotify = state
        .0
        .providers
        .is_connected(crate::providers::ProviderId::Spotify);
    let has_ytm = state
        .0
        .providers
        .is_connected(crate::providers::ProviderId::YouTubeMusic);
    if !has_spotify && has_ytm {
        let bridge = state.0.ytm_bridge.clone();
        return tauri::async_runtime::spawn_blocking(move || {
            crate::providers::ytm::innertube::moods_and_genres(&bridge)
        })
        .await
        .map_err(error)?
        .map_err(|_| "Browse is unavailable right now. Try again shortly.".to_owned());
    }
    let controls = signed_in_controls(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        controls.run(async |session| crate::browse::all(session).await)
    })
    .await
    .map_err(error)?
    .map_err(|_| "Browse is unavailable right now. Try again shortly.".to_owned())
}
#[tauri::command]
async fn browse_page(
    state: State<'_, Desktop>,
    id: String,
    offset: usize,
) -> std::result::Result<crate::browse::BrowsePage, String> {
    if let Some(params) = id.strip_prefix("ytm:") {
        let params = params.to_owned();
        let bridge = state.0.ytm_bridge.clone();
        return tauri::async_runtime::spawn_blocking(move || {
            crate::providers::ytm::innertube::browse_category_page(&bridge, &params)
        })
        .await
        .map_err(error)?
        .map_err(|_| "This category is unavailable right now. Try again shortly.".to_owned());
    }
    let controls = signed_in_controls(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        controls.run(async |session| crate::browse::page(session, &id, offset).await)
    })
    .await
    .map_err(error)?
    .map_err(|_| "This category is unavailable right now. Try again shortly.".to_owned())
}
#[tauri::command]
async fn resolve_track(
    state: State<'_, Desktop>,
    uri: Option<String>,
    isrc: Option<String>,
    duration_ms: Option<u64>,
) -> std::result::Result<crate::model::Track, String> {
    let uri = uri.filter(|uri| {
        uri.strip_prefix("spotify:track:")
            .is_some_and(crate::providers::is_valid_spotify_id)
    });
    let isrc = isrc.as_deref().and_then(crate::local_isrc::normalize);
    let account = lock(&state.0.snapshot)
        .map_err(error)?
        .profile
        .as_ref()
        .map(|profile| profile.id.clone());
    let controls = account.and_then(|account| state.0.controls.scoped(&account).ok());
    tauri::async_runtime::spawn_blocking(move || {
        let client = crate::auth::http_client()?;
        if let Some(uri) = uri {
            if let Some(controls) = &controls
                && let Ok(track) = controls.track(&uri)
            {
                return Ok(track);
            }
            if let Ok(Some(entry)) = crate::local_isrc::spotify_catalogue_track(&client, &uri) {
                return Ok(entry.track);
            }
        }
        let isrc = isrc.context("No ISRC available for this song")?;
        let found = crate::local_isrc::spotify_catalogue(&client, &isrc)
            .unwrap_or_default()
            .into_iter()
            .filter(|entry| entry.isrcs.contains(&isrc))
            .map(|entry| entry.track)
            .collect::<Vec<_>>();
        closest_playable(controls.as_ref(), found, duration_ms.unwrap_or_default())
            .or_else(|| {
                spotify_by_isrc(
                    controls.as_ref()?,
                    std::slice::from_ref(&isrc),
                    duration_ms.unwrap_or_default(),
                )
            })
            .map(|mut track| {
                track.isrc = Some(isrc);
                track
            })
            .context("Song details unavailable")
    })
    .await
    .map_err(error)?
    .map_err(|_| "Song details unavailable. Try again shortly.".to_owned())
}

/// What keeps a Spotify song from playing on this account: `null` when nothing
/// does. Fails when Spotify can't say.
#[tauri::command]
async fn track_restriction(
    state: State<'_, Desktop>,
    uri: String,
) -> std::result::Result<Option<native::Restriction>, String> {
    let controls = signed_in_controls(&state)?;
    tauri::async_runtime::spawn_blocking(move || controls.restriction(&uri))
        .await
        .map_err(error)?
        .map_err(error)
}

/// Downloads a song about to be played so it starts at once.
#[tauri::command]
fn prepare_song(state: State<'_, Desktop>, uri: String) -> std::result::Result<(), String> {
    if !uri.starts_with("spotify:track:") || lock(&state.0.soloist_device).map_err(error)?.is_some()
    {
        return Ok(());
    }
    let _ = signed_in_controls(&state)?.send(PlayerAction::Prepare(uri));
    Ok(())
}

#[tauri::command]
async fn resolve_review_youtube_music(
    track: Track,
    state: State<'_, Desktop>,
) -> std::result::Result<Option<String>, String> {
    if !state
        .0
        .providers
        .is_connected(crate::providers::ProviderId::YouTubeMusic)
    {
        return Err("Connect YouTube Music in Settings to review with it".into());
    }
    let bridge = state.0.ytm_bridge.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(artist) = track
            .artists
            .first()
            .filter(|artist| !artist.name.trim().is_empty())
        else {
            return Ok(None);
        };
        let search_title: String = track
            .name
            .chars()
            .map(|ch| if ch.is_alphanumeric() { ch } else { ' ' })
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let mut queries = vec![
            format!("{} {}", track.name, artist.name),
            track.name.clone(),
            format!("{search_title} {}", artist.name),
            search_title,
        ];
        if track.artists.len() > 1 {
            let artists = track
                .artists
                .iter()
                .map(|artist| artist.name.trim())
                .filter(|name| !name.is_empty())
                .collect::<Vec<_>>()
                .join(" ");
            if !artists.is_empty() {
                queries.push(format!("{} {artists}", track.name));
            }
        }
        queries.dedup();

        let mut candidates = Vec::new();
        for query in queries {
            if let Ok(results) = crate::providers::ytm::innertube::search_catalogue(&bridge, &query)
            {
                candidates.extend(results.tracks);
            }
            if let Ok(results) = crate::providers::ytm::innertube::search_videos(&bridge, &query) {
                candidates.extend(results.tracks);
            }
            if let Ok(results) = crate::providers::ytm::innertube::public_search_catalogue(&query) {
                candidates.extend(results.tracks);
            }
            if let Ok(results) = crate::providers::ytm::innertube::public_search_videos(&query) {
                candidates.extend(results.tracks);
            }
        }
        let candidates = candidates
            .iter()
            .filter(|candidate| crate::providers::strip_ytm_track_uri(&candidate.uri).is_some());
        Ok::<_, anyhow::Error>(
            crate::providers::aggregate::sync_match(&track, candidates)
                .map(|track| track.uri.clone()),
        )
    })
    .await
    .map_err(error)?
    .map_err(error)
}
#[tauri::command]
async fn resolve_album(
    state: State<'_, Desktop>,
    uri: String,
) -> std::result::Result<crate::model::Album, String> {
    if let Some(video_id) = crate::providers::strip_ytm_track_uri(&uri).map(str::to_owned) {
        if !state
            .0
            .providers
            .is_connected(crate::providers::ProviderId::YouTubeMusic)
        {
            return Ok(crate::model::Album::default());
        }
        let bridge = state.0.ytm_bridge.clone();
        let resolved = tauri::async_runtime::spawn_blocking(move || {
            crate::providers::ytm::innertube::resolve_track_album(&bridge, &video_id)
        })
        .await
        .map_err(error)?
        .ok()
        .flatten()
        .unwrap_or_default();
        if resolved.id.is_some()
            && let Ok(mut snap) = state.0.snapshot.lock()
            && let Some(item) = snap.playback.item.as_mut()
            && item.uri == uri
            && item.album.id.is_none()
        {
            item.album.id = resolved.id.clone();
            item.album.uri = resolved.uri.clone();
            if !resolved.name.is_empty() {
                item.album.name = resolved.name.clone();
            }
            if item.album.images.is_empty() {
                item.album.images = resolved.images.clone();
            }
        }
        return Ok(resolved);
    }
    if !state
        .0
        .providers
        .is_connected(crate::providers::ProviderId::Spotify)
    {
        return Ok(crate::model::Album::default());
    }
    let account = lock(&state.0.snapshot)
        .map_err(error)?
        .profile
        .as_ref()
        .context("Sign in first")
        .map_err(error)?
        .id
        .clone();
    let controls = state.0.controls.scoped(&account).map_err(error)?;
    if lock(&state.0.snapshot).map_err(error)?.profile.is_none() {
        return Err("Sign in first".into());
    }
    tauri::async_runtime::spawn_blocking(move || controls.track(&uri).map(|track| track.album))
        .await
        .map_err(error)?
        .map_err(|_| "Album metadata unavailable. Try again shortly.".to_owned())
}
/// The Spotify song a profile's Listen button opens, as a track URI.
fn listen_uri(url: &url::Url) -> Option<String> {
    let id = match url.scheme() {
        "spotify" => url.path().strip_prefix("track:")?,
        "https" if url.host_str() == Some("open.spotify.com") => {
            url.path().strip_prefix("/track/")?.trim_end_matches('/')
        }
        _ => return None,
    };
    (id.len() == 22 && id.bytes().all(|byte| byte.is_ascii_alphanumeric()))
        .then(|| format!("spotify:track:{id}"))
}
/// Spotify and lyrics pages, plus the credited projects' repositories.
fn allowed_link(url: &url::Url) -> bool {
    /// Profiles and repositories named in Settings > Credits and licences.
    const CREDITED: [&str; 7] = [
        "/Stormanzanii",
        "/iPixelGalaxy",
        "/iPixelGalaxy/spotify-plus",
        "/iPixelGalaxy/spicy-lyrics",
        "/librespot-org/librespot",
        "/Fraktality/spr",
        "/LyssnaHQ/lyssna-app",
    ];
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && match url.host_str() {
            Some(
                "open.spotify.com"
                | "www.spotify.com"
                | "developer.spotify.com"
                | "music.youtube.com"
                | "lrc.red"
                | "lyssna.org"
                | "unison.betterlyrics.org",
            ) => true,
            Some("support.spotify.com") => url.path() == "/article/spotify-connect/",
            Some("github.com") => {
                CREDITED.contains(&url.path()) && url.query().is_none() && url.fragment().is_none()
            }
            // Lyssna's community server invite and Ko-fi page.
            Some("discord.gg") => url.path() == "/qfYAsFQawp" && url.query().is_none(),
            Some("ko-fi.com") => url.path() == "/lyssna" && url.query().is_none(),
            _ => false,
        }
}
/// Links in review comments: Lyssna, Spotify, Genius, Apple Music and
/// YouTube pages only, so a comment can't send a reviewer anywhere else.
#[tauri::command]
async fn lyssna_link_policy() -> std::result::Result<crate::link_policy::LinkPolicy, String> {
    tauri::async_runtime::spawn_blocking(|| {
        crate::lyssna_account::link_policy(&crate::auth::http_client()?)
    })
    .await
    .map_err(|_| "Link list worker unavailable".to_owned())?
    .map_err(error)
}
#[tauri::command]
fn open_review_link(url: String) -> std::result::Result<(), String> {
    let parsed = url::Url::parse(&url).map_err(|_| "Invalid link")?;
    if !crate::link_policy::current().allows(&parsed) {
        return Err("Link is not an allowed review page".into());
    }
    webbrowser::open(parsed.as_str())
        .map(|_| ())
        .map_err(|_| "Cannot open browser".into())
}
#[tauri::command]
fn open_link(url: String) -> std::result::Result<(), String> {
    let parsed = url::Url::parse(&url).map_err(|_| "Invalid link")?;
    if !allowed_link(&parsed) {
        return Err("Link is not an allowed Spotify or lyrics page".into());
    }
    webbrowser::open(parsed.as_str())
        .map(|_| ())
        .map_err(|_| "Cannot open browser".into())
}
/// The window's restore rectangle from before full screen, when it was
/// maximized; `Some(None)` off Windows. `None` when full screen did not start
/// from a maximized window.
static FULLSCREEN_RESTORE: Mutex<Option<Option<[i32; 4]>>> = Mutex::new(None);

/// Enters or leaves full screen. tao keeps a maximized borderless window
/// inside the work area, so a maximized window has to be restored first,
/// which shrank it to its restore size and grew it again. On Windows the
/// restore rectangle is set to the work area for the switch, so restoring
/// and maximizing do not move the window; it only grows over the taskbar.
/// Opens the WebView's developer tools, only while Developer mode is on.
#[tauri::command]
fn open_devtools(
    state: State<'_, Desktop>,
    window: tauri::WebviewWindow,
) -> std::result::Result<(), String> {
    if !lock(&state.0.snapshot)
        .map_err(error)?
        .settings
        .developer_mode
    {
        return Err("Turn on Developer mode in Settings > Advanced first".into());
    }
    window.open_devtools();
    Ok(())
}
#[tauri::command]
async fn window_fullscreen(
    enabled: bool,
    window: tauri::WebviewWindow,
) -> std::result::Result<(), String> {
    let result = || -> Result<()> {
        if enabled == window.is_fullscreen()? {
            return Ok(());
        }
        if enabled {
            let restore = if window.is_maximized()? {
                #[cfg(windows)]
                let previous = Some(fullscreen_placement::restore_to_work_area(&window)?);
                #[cfg(not(windows))]
                let previous = None;
                window.unmaximize()?;
                Some(previous)
            } else {
                None
            };
            *lock(&FULLSCREEN_RESTORE)? = restore;
            window.set_fullscreen(true)?;
        } else {
            window.set_fullscreen(false)?;
            if let Some(previous) = lock(&FULLSCREEN_RESTORE)?.take() {
                window.maximize()?;
                #[cfg(windows)]
                if let Some(rect) = previous {
                    // Queued behind the maximize, so it lands once the window
                    // is maximized again and only changes where Restore goes.
                    let target = window.clone();
                    window.run_on_main_thread(move || {
                        let _ = fullscreen_placement::set_restore(&target, rect);
                    })?;
                }
                #[cfg(not(windows))]
                let _ = previous;
            }
        }
        Ok(())
    };
    result().map_err(error)
}

#[path = "stream_deck.rs"]
mod stream_deck;

#[cfg(windows)]
mod fullscreen_placement {
    use anyhow::Result;
    use windows::Win32::{
        Foundation::{HWND, RECT},
        Graphics::Gdi::{
            GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow,
        },
        UI::WindowsAndMessaging::{GetWindowPlacement, SetWindowPlacement, WINDOWPLACEMENT},
    };

    fn placement(window: &tauri::WebviewWindow) -> Result<(HWND, WINDOWPLACEMENT)> {
        let hwnd = HWND(window.hwnd()?.0 as _);
        let mut placement = WINDOWPLACEMENT {
            length: size_of::<WINDOWPLACEMENT>() as u32,
            ..Default::default()
        };
        unsafe { GetWindowPlacement(hwnd, &mut placement)? };
        Ok((hwnd, placement))
    }

    /// Makes the work area the restore rectangle; returns the previous one.
    pub fn restore_to_work_area(window: &tauri::WebviewWindow) -> Result<[i32; 4]> {
        let (hwnd, mut placement) = placement(window)?;
        let previous = placement.rcNormalPosition;
        let mut info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        unsafe {
            GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut info).ok()?
        };
        placement.rcNormalPosition = work_area_in_workspace(info.rcWork, info.rcMonitor);
        unsafe { SetWindowPlacement(hwnd, &placement)? };
        Ok([previous.left, previous.top, previous.right, previous.bottom])
    }

    pub fn set_restore(window: &tauri::WebviewWindow, rect: [i32; 4]) -> Result<()> {
        let (hwnd, mut placement) = placement(window)?;
        let [left, top, right, bottom] = rect;
        placement.rcNormalPosition = RECT {
            left,
            top,
            right,
            bottom,
        };
        unsafe { SetWindowPlacement(hwnd, &placement)? };
        Ok(())
    }

    /// Window placements use workspace coordinates, which are screen
    /// coordinates shifted by the space toolbars take from the monitor's
    /// top-left corner.
    pub(super) fn work_area_in_workspace(work: RECT, monitor: RECT) -> RECT {
        let (dx, dy) = (work.left - monitor.left, work.top - monitor.top);
        RECT {
            left: work.left - dx,
            top: work.top - dy,
            right: work.right - dx,
            bottom: work.bottom - dy,
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn work_area_converts_to_workspace_coordinates() {
            let rect = |left, top, right, bottom| RECT {
                left,
                top,
                right,
                bottom,
            };
            // Bottom taskbar: workspace and screen coordinates agree.
            assert_eq!(
                work_area_in_workspace(rect(0, 0, 2560, 1392), rect(0, 0, 2560, 1440)),
                rect(0, 0, 2560, 1392)
            );
            // Top taskbar on a second monitor: the toolbar offset is removed.
            assert_eq!(
                work_area_in_workspace(rect(2560, 48, 4480, 1080), rect(2560, 0, 4480, 1080)),
                rect(2560, 0, 4480, 1032)
            );
        }
    }
}

#[tauri::command]
fn app_update(
    action: String,
    state: State<'_, Desktop>,
    app: tauri::AppHandle,
) -> std::result::Result<(), String> {
    let nightly = lock(&state.0.snapshot)
        .map(|snapshot| snapshot.settings.update_channel == "nightly")
        .map_err(error)?;
    // Nightly updates are built here rather than downloaded.
    if nightly {
        return match action.as_str() {
            "check" | "download" => {
                let build = action == "download";
                thread::spawn(move || {
                    if let Err(error) = crate::nightly::check(build) {
                        log::warn!("Cannot check for Nightly updates: {error:#}");
                    }
                });
                Ok(())
            }
            "install" => crate::nightly::install_ready()
                .and_then(|executable| {
                    hand_over_playback(&state.0);
                    updater::relaunch(&executable)
                })
                .map(|()| exit_cleanly(&app))
                .map_err(error),
            _ => Err("Unknown update action".into()),
        };
    }
    let result = || -> Result<()> {
        if let Some(message) = updater::DISABLED {
            anyhow::bail!(message);
        }
        let command = match action.as_str() {
            "check" => updater::Command::Check,
            "download" => updater::Command::Download(
                lock(&state.0.available)?
                    .clone()
                    .context("No update available")?,
            ),
            "install" => {
                let update = lock(&state.0.ready_update)?
                    .take()
                    .context("Update is not downloaded yet")?;
                hand_over_playback(&state.0);
                updater::Command::Install(update)
            }
            _ => anyhow::bail!("Unknown update action"),
        };
        state.0.update_commands.send(command)?;
        Ok(())
    };
    result().map_err(error)
}
/// Taskbar buttons and the system media session.
struct Media(crate::media::Session);
/// The frontend reports the current item so the taskbar buttons and the
/// system media session match what is playing.
#[tauri::command]
fn media_state(state: crate::media::MediaState, app: tauri::AppHandle, media: State<'_, Media>) {
    media.0.update(&app, state);
}
/// Ask WebView2 to hold little memory (it drops GPU textures, decoded images
/// and other caches, about half its footprint on a 4K screen) or to return
/// to normal. The page keeps rendering either way.
#[cfg(windows)]
fn memory_target(window: &tauri::WebviewWindow, low: bool) {
    let _ = window.with_webview(move |webview| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL, ICoreWebView2_19,
        };
        use windows::core::Interface;
        if let Ok(core) = webview.controller().CoreWebView2()
            && let Ok(core) = core.cast::<ICoreWebView2_19>()
        {
            let _ = core.SetMemoryUsageTargetLevel(if low {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
            } else {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
            });
        }
    });
}
#[cfg(not(windows))]
fn memory_target(_window: &tauri::WebviewWindow, _low: bool) {}
/// Hidden windows stop compositing like minimized ones; audio is native and
/// keeps playing.
/// Act on a `lyssna://` link: show Lyssna, and let the interface open
/// what it names once signed in and ready.
fn follow_link(app: &tauri::AppHandle, link: crate::links::Link) {
    if let Some(window) = app.get_webview_window("main") {
        set_window_shown(&window, true);
        let _ = window.set_focus();
    }
    if link != crate::links::Link::Show {
        crate::links::keep(link);
        let _ = app.emit("lyssna", json!({"type":"link"}));
    }
}
/// The `lyssna://` link waiting to be acted on, taken once. A song opens
/// its album with the song selected, so its album is looked up here.
#[tauri::command]
async fn take_link(
    state: State<'_, Desktop>,
) -> std::result::Result<Option<serde_json::Value>, String> {
    let Some(link) = crate::links::take().filter(|link| *link != crate::links::Link::Show) else {
        return Ok(None);
    };
    let crate::links::Link::Song(uri) = link else {
        return Ok(Some(json!(link)));
    };
    let account = lock(&state.0.snapshot)
        .map_err(error)?
        .profile
        .as_ref()
        .context("Sign in first")
        .map_err(error)?
        .id
        .clone();
    let controls = state.0.controls.scoped(&account).map_err(error)?;
    let song = uri.clone();
    let album = tauri::async_runtime::spawn_blocking(move || controls.resolve(&[song]))
        .await
        .map_err(error)?
        .map_err(error)?
        .into_iter()
        .next()
        .and_then(|track| track.album.id)
        .context("Spotify couldn't find that song")
        .map_err(error)?;
    Ok(Some(
        json!({"kind": "open", "value": format!("album:{album}"), "select": uri}),
    ))
}
fn set_window_shown(window: &tauri::WebviewWindow, shown: bool) {
    #[cfg(windows)]
    let _ = window.with_webview(move |webview| unsafe {
        let _ = webview.controller().SetIsVisible(shown);
    });
    memory_target(window, !shown);
    if shown {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    } else {
        let _ = window.hide();
    }
}
#[tauri::command]
async fn autostart() -> std::result::Result<crate::autostart::Launch, String> {
    tauri::async_runtime::spawn_blocking(crate::autostart::get)
        .await
        .map_err(|_| "Startup setting unavailable".to_owned())?
        .map_err(|error| error.to_string())
}
#[tauri::command]
async fn set_autostart(launch: crate::autostart::Launch) -> std::result::Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || crate::autostart::set(launch))
        .await
        .map_err(|_| "Startup setting unavailable".to_owned())?
        .map_err(|error| error.to_string())
}
/// Exit for real; the close button may only hide to the tray.
#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    exit_cleanly(&app);
}
/// Closes the YouTube Music browser and lets it finish before exiting.
/// Exiting with it still open killed it before it saved the cookies Google
/// had just rotated, and the next launch came up signed out.
fn exit_cleanly(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<Desktop>() {
        state.0.ytm_webview.shutdown();
    }
    let app = app.clone();
    thread::spawn(move || {
        crate::providers::ytm::webview::wait_for_profile(Duration::from_secs(8));
        app.exit(0);
    });
}
/// Notification-area icon, like Spotify's: click to show the window, or use
/// the menu to control playback or quit while the window is hidden.
#[cfg(not(target_os = "macos"))]
fn install_tray(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    let menu = MenuBuilder::new(app)
        .item(&MenuItemBuilder::with_id("show", "Show Lyssna").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("toggle", "Play/Pause").build(app)?)
        .item(&MenuItemBuilder::with_id("next", "Next").build(app)?)
        .item(&MenuItemBuilder::with_id("previous", "Previous").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("quit", "Quit Lyssna").build(app)?)
        .build()?;
    TrayIconBuilder::with_id("main")
        .icon(tauri::image::Image::new_owned(
            crate::app_icon::icon_rgba(32),
            32,
            32,
        ))
        .tooltip("Lyssna")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => {
                if let Some(window) = app.get_webview_window("main") {
                    set_window_shown(&window, true);
                }
            }
            "quit" => exit_cleanly(app),
            action @ ("toggle" | "next" | "previous") => {
                crate::native::diagnostic(&format!("media control {action} from the tray"));
                let _ = app.emit(
                    "lyssna",
                    json!({"type":"media_control","action":action,"position_ms":null}),
                );
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
                && let Some(window) = tray.app_handle().get_webview_window("main")
            {
                let shown =
                    window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false);
                set_window_shown(&window, !shown);
            }
        })
        .build(app)?;
    Ok(())
}
/// Disk space used by cached songs, in bytes.
#[tauri::command]
async fn audio_cache_size() -> u64 {
    tauri::async_runtime::spawn_blocking(crate::audio_cache::size)
        .await
        .unwrap_or_default()
}
/// Delete cached songs; returns the bytes freed.
#[tauri::command]
async fn clear_audio_cache() -> std::result::Result<u64, String> {
    tauri::async_runtime::spawn_blocking(crate::audio_cache::clear)
        .await
        .map_err(|_| "Cache cleanup was interrupted".to_owned())?
        .map_err(error)
}
/// The diagnostics log with private details taken out, to save and share.
#[tauri::command]
async fn export_diagnostics(state: State<'_, Desktop>) -> std::result::Result<String, String> {
    let settings = lock(&state.0.snapshot).map_err(error)?.settings.clone();
    tauri::async_runtime::spawn_blocking(move || crate::diagnostic_log::export(&settings))
        .await
        .map_err(|_| "Diagnostics worker unavailable".to_owned())?
        .map_err(error)
}
/// Reloads the main window, which finishes a data reset as it loads. The
/// other app windows close first so they cannot save a draft again.
#[tauri::command]
fn reload_for_reset(app: tauri::AppHandle) -> std::result::Result<(), String> {
    for label in ["cinema", "lyrics-popout"] {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.close();
        }
    }
    app.get_webview_window("main")
        .ok_or("The main window is closed")?
        .reload()
        .map_err(error)
}
/// Deletes saved lyrics, caches and logs for Reset all Lyssna data, then
/// fetches the playing song's lyrics again.
#[tauri::command]
async fn clear_saved_data(state: State<'_, Desktop>) -> std::result::Result<(), String> {
    let cleared = tauri::async_runtime::spawn_blocking(crate::data_reset::clear)
        .await
        .map_err(|_| "Data reset was interrupted".to_owned())?
        .map_err(error);
    clear_lyrics_cache(state)?;
    cleared
}
/// Drop WebView2 caches once after browsing, while the window stays usable.
#[tauri::command]
fn trim_memory(window: tauri::WebviewWindow) {
    memory_target(&window, true);
    thread::spawn(move || {
        thread::sleep(Duration::from_secs(2));
        if window.is_focused().unwrap_or(true) {
            memory_target(&window, false);
        }
    });
}
/// Asks a running Lyssna to exit instead of hiding to the tray.
pub const QUIT_ARG: &str = "--quit";

/// The music video embed draws its title, logo and play/pause flashes inside
/// YouTube's own frame, which the page's styles can't reach.
const YOUTUBE_EMBED_STYLE: &str = r#"(() => {
  if (location.hostname !== "www.youtube-nocookie.com" || !location.pathname.startsWith("/embed/")) return;
  // YouTube's controls, titles, captions and play/pause flashes move between
  // player versions; hiding everything but the video itself survives that.
  const css = "body *{visibility:hidden!important}video{visibility:visible!important}html,body{background:#000!important}";
  const add = () => {
    const style = document.createElement("style");
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  };
  if (document.documentElement) add();
  else document.addEventListener("DOMContentLoaded", add);
})();"#;

// One copy of the embedded interface, shared by the app and Windows setup.
fn context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

#[cfg(windows)]
#[tauri::command]
fn setup_defaults() -> crate::setup::Defaults {
    crate::setup::defaults()
}

#[cfg(windows)]
#[tauri::command]
async fn setup_pick_folder(window: tauri::WebviewWindow, start: String) -> Option<String> {
    let owner = window.hwnd().ok().map(|handle| handle.0 as isize);
    tauri::async_runtime::spawn_blocking(move || crate::setup::pick_folder(owner, &start))
        .await
        .ok()
        .flatten()
}

#[cfg(windows)]
#[tauri::command]
async fn setup_install(
    app: tauri::AppHandle,
    folder: String,
    start_menu: bool,
    desktop: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::setup::install(&folder, start_menu, desktop)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| format!("{error:#}"))?;
    app.exit(0);
    Ok(())
}

#[cfg(windows)]
#[tauri::command]
fn setup_skip(app: tauri::AppHandle) -> Result<(), String> {
    crate::setup::skip().map_err(|error| format!("{error:#}"))?;
    app.exit(0);
    Ok(())
}

/// Windows setup in its own small window. It ends by starting the installed
/// copy, or this one again past setup, since a process runs one event loop.
#[cfg(windows)]
pub fn run_setup() -> Result<(), Box<dyn std::error::Error>> {
    let mut context = context();
    for window in &mut context.config_mut().app.windows {
        window.create = false;
    }
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            setup_defaults,
            setup_pick_folder,
            setup_install,
            setup_skip
        ])
        .setup(|app| {
            tauri::WebviewWindowBuilder::new(
                app,
                "setup",
                tauri::WebviewUrl::App("index.html?view=setup".into()),
            )
            .title("Install Lyssna")
            .icon(tauri::image::Image::new_owned(
                crate::app_icon::icon_rgba(256),
                256,
                256,
            ))?
            .inner_size(520.0, 500.0)
            .resizable(false)
            .maximizable(false)
            .decorations(false)
            .background_color(tauri::window::Color(8, 8, 12, 255))
            // Its own profile: WebView2 refuses a second window on the app's
            // profile while the app runs with other browser settings.
            .data_directory(crate::rename::webview_directory()?.join("Setup"))
            .center()
            .build()?;
            Ok(())
        })
        .run(context)?;
    Ok(())
}

pub fn run() -> Result<(), Box<dyn std::error::Error>> {
    use tauri_plugin_window_state::StateFlags;
    let context = context();
    #[cfg(windows)]
    let context = {
        let mut context = context;
        let main = context
            .config_mut()
            .app
            .windows
            .iter_mut()
            .find(|window| window.label == "main")
            .context("Missing main window configuration")?;
        // Tauri normally creates the main window before the setup hook.
        main.create = false;
        context
    };
    let app = tauri::Builder::default()
        // Opening Lyssna again, as from the Start menu while it sits in
        // the tray, shows the running window instead of a second copy.
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            // `--quit` from the build script closes the running copy fully,
            // tray included, so the new build can take its place.
            if args.iter().any(|argument| argument == QUIT_ARG) {
                exit_cleanly(app);
                return;
            }
            // A `lyssna://` link opened while Lyssna runs.
            if let Some(link) = crate::links::from_args(&args) {
                follow_link(app, link);
            } else if let Some(window) = app.get_webview_window("main") {
                set_window_shown(&window, true);
            }
        }))
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
                .build(),
        )
        // Local Files covers, saved from the songs' own pictures.
        // Read off the interface's thread, so scrolling never waits on disk.
        .register_asynchronous_uri_scheme_protocol(
            crate::local_files::COVER_SCHEME,
            |_, request, responder| {
                let name = request.uri().path().trim_start_matches('/').to_owned();
                tauri::async_runtime::spawn_blocking(move || {
                    responder.respond(match crate::local_files::cover(&name) {
                        Some((bytes, mime)) => tauri::http::Response::builder()
                            .header("Content-Type", mime)
                            .header("Access-Control-Allow-Origin", "*")
                            .header("Cache-Control", "max-age=31536000, immutable")
                            .body(bytes)
                            .unwrap_or_default(),
                        None => tauri::http::Response::builder()
                            .status(404)
                            .body(Vec::new())
                            .unwrap_or_default(),
                    });
                });
            },
        )
        .setup(|app| {
            // Nothing was running to quit: this copy has nothing to do.
            if std::env::args().any(|argument| argument == QUIT_ARG) {
                std::process::exit(0);
            }
            // Lyssna opened by a `lyssna://` link: acted on once ready.
            if let Some(link) = crate::links::from_args(std::env::args()) {
                crate::links::keep(link);
            }
            #[cfg(windows)]
            {
                let directory = crate::rename::webview_directory()?;
                app.manage(WebviewProfile(directory.clone()));
                let main = app
                    .config()
                    .app
                    .windows
                    .iter()
                    .find(|window| window.label == "main")
                    .context("Missing main window configuration")?;
                tauri::WebviewWindowBuilder::from_config(app, main)?
                    .data_directory(directory)
                    .initialization_script_for_all_frames(YOUTUBE_EMBED_STYLE)
                    .build()?;
            }
            crate::lyssna_presence::start();
            // Installed copies open `lyssna://` links; a debug build from
            // `target` would take them from the installed one.
            #[cfg(windows)]
            if !cfg!(debug_assertions) {
                std::thread::spawn(|| {
                    if let Err(error) = crate::links::register() {
                        log::warn!("{error:#}");
                    }
                });
            }
            #[cfg(target_os = "macos")]
            app.set_menu(tauri::menu::Menu::default(app.handle())?)?;
            // In-app updates replace only the executable. Refresh its bundle
            // metadata and icons on startup.
            #[cfg(target_os = "macos")]
            crate::mac_bundle::refresh();
            if let Some(window) = app.get_webview_window("main") {
                window.set_icon(tauri::image::Image::new_owned(
                    crate::app_icon::icon_rgba(64),
                    64,
                    64,
                ))?;
                // WebView2 keeps rendering while minimized, so tell the page
                // when to suspend or throttle its GPU animations.
                let activity = window.clone();
                #[cfg(windows)]
                let was_minimized = AtomicBool::new(false);
                let was_lean = AtomicBool::new(false);
                window.on_window_event(move |event| {
                    // Signed in, the close button can keep music playing from
                    // the tray. Before sign-in it always quits.
                    // On macOS closing the window always hides it, as Mac apps do;
                    // the Dock icon brings it back.
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event
                        && let Some(state) = activity.app_handle().try_state::<Desktop>()
                        && lock(&state.0.snapshot).is_ok_and(|snapshot| {
                            (cfg!(target_os = "macos") || snapshot.settings.keep_playing_on_close)
                                && snapshot.profile.is_some()
                        })
                    {
                        api.prevent_close();
                        set_window_shown(&activity, false);
                        return;
                    }
                    // Space Gravity lyrics react to the window being dragged.
                    if let tauri::WindowEvent::Moved(position) = event {
                        static LAST_MOVE: std::sync::Mutex<Option<Instant>> =
                            std::sync::Mutex::new(None);
                        let due = LAST_MOVE.lock().is_ok_and(|mut last| {
                            let ok = last.is_none_or(|at| at.elapsed() >= Duration::from_millis(16));
                            if ok {
                                *last = Some(Instant::now());
                            }
                            ok
                        });
                        if due {
                            let scale = activity.scale_factor().unwrap_or(1.0);
                            let _ = activity.emit(
                                "lyssna",
                                json!({
                                    "type": "window_moved",
                                    "x": f64::from(position.x) / scale,
                                    "y": f64::from(position.y) / scale,
                                }),
                            );
                        }
                    }
                    if matches!(
                        event,
                        tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(_)
                    ) {
                        let minimized = activity.is_minimized().unwrap_or(false);
                        let focused = activity.is_focused().unwrap_or(true);
                        // Hiding the WebView2 controller makes Chromium stop
                        // compositing and throttle timers, so a minimized
                        // window uses no GPU. Audio runs natively and continues.
                        #[cfg(windows)]
                        if was_minimized.swap(minimized, Ordering::SeqCst) != minimized {
                            let _ = activity.with_webview(move |webview| unsafe {
                                let _ = webview.controller().SetIsVisible(!minimized);
                            });
                        }
                        // In the background (music playing behind other
                        // windows) the page needs few caches; keep it lean.
                        let lean = minimized || !focused;
                        if was_lean.swap(lean, Ordering::SeqCst) != lean {
                            memory_target(&activity, lean);
                        }
                        let _ = activity.emit(
                            "lyssna",
                            json!({"type":"window_activity","minimized":minimized,"focused":focused}),
                        );
                    }
                });
            }
            app.manage(Desktop::start(app.handle().clone())?);
            #[cfg(windows)]
            {
                let reader = app.state::<Desktop>().0.clone();
                let writer = reader.clone();
                crate::mixer::keep_webview_level(
                    move || {
                        reader
                            .snapshot
                            .lock()
                            .ok()
                            .and_then(|snapshot| snapshot.settings.webview_mixer_volume)
                    },
                    move |level| {
                        if let Ok(mut snapshot) = writer.snapshot.lock() {
                            snapshot.settings.webview_mixer_volume = Some(level);
                            let _ = snapshot.settings.save();
                        }
                    },
                );
            }
            // The Stream Deck plugin's local control; the app runs without it.
            if let Err(error) = stream_deck::start(app.handle().clone()) {
                eprintln!("Stream Deck control unavailable: {error}");
            }
            // macOS keeps Lyssna in the Dock instead of the menu bar.
            #[cfg(not(target_os = "macos"))]
            install_tray(app)?;
            // The tray icon shows only while closing keeps music playing.
            let keep_playing = app
                .state::<Desktop>()
                .0
                .snapshot
                .lock()
                .is_ok_and(|snapshot| snapshot.settings.keep_playing_on_close);
            if let Some(tray) = app.tray_by_id("main") {
                tray.set_visible(keep_playing)?;
            }
            // Opened at sign-in as "Minimized": to the tray when closing keeps
            // music playing, otherwise to the taskbar.
            if std::env::args().any(|argument| argument == crate::autostart::MINIMIZED_ARG)
                && let Some(window) = app.get_webview_window("main")
            {
                if keep_playing {
                    set_window_shown(&window, false);
                } else {
                    window.minimize()?;
                }
            }
            let handle = app.handle().clone();
            let session = crate::media::Session::start(app.handle(), move |action| {
                let position = match action {
                    crate::media::MediaAction::Seek(position) => Some(position),
                    _ => None,
                };
                // Media keys, headsets and the Windows flyout land here.
                crate::native::diagnostic(&format!("media control {}", action.name()));
                let _ = handle.emit(
                    "lyssna",
                    json!({"type":"media_control","action":action.name(),"position_ms":position}),
                );
            });
            app.manage(Media(session));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            romanize_lyrics,
            soloist_key,
            soloist_has_key,
            soloist_supported,
            spotify_app_installed,
            open_spotify_app,
            resume_after_restart,
            take_link,
            window_fullscreen,
            toggle_lyrics_popout,
            toggle_cinema_lyrics,
            artist_discography,
            jam,
            track_credits,
            release_tracks,
            read_clipboard,
            dj_request,
            dj_prepare,
            dj_voice,
            dj_release_voice,
            dj_cancel,
            home,
            bootstrap,
            sign_in,
            cancel_sign_in,
            retry_sign_in,
            prefetch_canvas,
            motion_cover,
            wrapped,
            wrapped_clip_start,
            wrapped_video,
            wrapped_sound,
            wrapped_scene_clip,
            wrapped_playlist,
            wrapped_save_playlist,
            wrapped_image,
            save_wrapped_card,
            prefetch_page,
            trim_memory,
            audio_cache_size,
            clear_audio_cache,
            clear_saved_data,
            reload_for_reset,
            export_diagnostics,
            prefetch_metadata,
            sign_out,
            connect_provider,
            disconnect_provider,
            set_preferred_provider,
            release_ytm_ad,
            ytm_video_frames,
            ytm_rtc_offer,
            ytm_rtc_close,
            dismiss_default_provider_prompt,
            saved_accounts,
            switch_account,
            remove_account,
            browse,
            player,
            retry_audio,
            playback_speed,
            track_waveform,
            audio_levels,
            audio_spectrum,
            song_analysis,
            unison_profile,
            unison_submissions,
            unison_play,
            bulk_lyrics,
            attach_lyrics,
            ttml_presence,
            track_spectrogram,
            track_onsets,
            video_meters,
            clear_video_meters,
            play_clip,
            stop_clip,
            creator_play,
            creator_prepare,
            creator_load_audio,
            creator_record_soloist,
            creator_recording,
            creator_sync,
            creator_sync_cancel,
            creator_release_audio,
            lyssna_voice_colors,
            genius_lyrics,
            genius_align,
            genius_romanized,
            genius_match,
            set_genius_match,
            translate_english,
            translate_lyrics,
            lyssna_account,
            lyssna_pulled_syncs,
            lyssna_sign_in,
            lyssna_cancel_sign_in,
            connection_check,
            connection_ping,
            lyssna_sign_out,
            lyssna_act_as,
            lyrics_song_source,
            source_lyrics,
            set_lyrics_song_source,
            local_track_isrc,
            track_isrc,
            stand_ins,
            release_fields,
            local_match_isrc,
            local_suggest_isrc,
            local_match_recording,
            local_confirm_isrc,
            lyssna_act_as_find,
            lyssna_act_as_set,
            lyssna_act_as_clear,
            lyssna_submit,
            lyssna_credit_preview,
            lyssna_syllables,
            lyssna_capitals,
            lyssna_format_check,
            lyssna_check_submission_track,
            lyssna_review,
            lyssna_review_watch,
            lyssna_review_unwatch,
            lyssna_mark_instrumental,
            lyssna_mark_winter,
            lyssna_gimmicks,
            lyssna_request_lyrics,
            ytm_match_spotify,
            spotify_match_ytm,
            lyssna_published,
            lyssna_backfill_isrc,
            lyssna_link_policy,
            creator_volume,
            play_effect,
            effect_level,
            stop_effect,
            test_audio_output,
            refresh,
            save_item,
            dislike_song,
            default_settings,
            save_settings,
            export_settings_transfer,
            import_settings_transfer,
            previous_settings_backup,
            has_settings_backup,
            audio_outputs,
            configure_provider,
            retry_lyrics,
            refresh_lyrics,
            ytm_timing,
            set_ytm_timing,
            spotify_music_video,
            set_video_audio_mute,
            video_audio_start,
            video_audio_pause,
            video_audio_resume,
            video_audio_seek,
            video_audio_stop,
            quit_app,
            autostart,
            set_autostart,
            whats_new,
            whats_new_seen,
            library_items,
            clear_lyrics_cache,
            open_devtools,
            import_lyrics,
            parse_lyric_file,
            reset_lyrics,
            saved_lyrics,
            saved_lyrics_file,
            artist_liked_count,
            list_duration,
            liked_songs_count,
            local_files_count,
            pick_local_folder,
            nightly_build,
            nightly_check,
            nightly_cancel,
            hold_crossfade,
            nightly_clear_cache,
            page_shown,
            nightly_status,
            nightly_log,
            delete_saved_lyrics,
            add_tracks,
            playlists_holding,
            create_playlist,
            remove_playlist,
            remove_from_playlist,
            edit_playlist,
            create_folder,
            rename_folder,
            delete_folder,
            move_to_folder,
            move_playlist_song,
            lyssna_playlist_create,
            lyssna_playlist_sync,
            lyssna_playlist_rename,
            lyssna_playlist_cover,
            saved_status,
            open_link,
            open_review_link,
            open_song_page,
        open_profile_page,
            resolve_album,
            resolve_track,
            resolve_review_youtube_music,
            track_restriction,
            prepare_song,
            user_profile,
            follow_user,
            playlist_privacy,
            set_playlist_private,
            set_playlist_on_profile,
            search_page,
            search_suggestions,
            search_warm,
            offline_status,
            offline_remove,
            offline_download,
            offline_songs,
            offline_refresh,
            offline_location,
            offline_move,
            offline_remove_all,
            browse_categories,
            browse_page,
            app_update,
            media_state
        ])
        .build(context)?;
    app.run(|app, event| {
        // macOS hands `lyssna://` links to the running app.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = &event
            && let Some(link) = urls.iter().find_map(|url| crate::links::parse(url.as_str()))
        {
            follow_link(app, link);
        }
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = &event
            && let Some(window) = app.get_webview_window("main")
        {
            set_window_shown(&window, true);
        }
        if matches!(&event,tauri::RunEvent::WindowEvent{label,event:tauri::WindowEvent::Destroyed,..}if label=="main"){app.exit(0);}
        if matches!(event, tauri::RunEvent::Exit)
            && let Some(state) = app.try_state::<Desktop>()
        {
            state.stop();
            crate::lyssna_presence::leave();
        }
    });
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saving_old_settings_keeps_the_youtube_music_sign_in() {
        let current = Settings {
            ytm_connected: true,
            shuffle: true,
            ..Settings::default()
        };
        let mut sent = Settings {
            ytm_podcasts: true,
            ..Settings::default()
        };
        super::keep_native_settings(&mut sent, &current);
        assert!(sent.ytm_connected);
        assert!(sent.shuffle);
        assert!(sent.ytm_podcasts);

        let mut sent = current;
        super::keep_native_settings(&mut sent, &Settings::default());
        assert!(!sent.ytm_connected);
    }

    #[test]
    fn find_bpm_reads_a_whole_youtube_music_song_in_slices() {
        use base64::Engine;
        const RATE: usize = 8_000;
        let bridge = crate::providers::ytm::YtmBridge::new();
        let host = bridge.clone();
        let asked = Arc::new(Mutex::new(Vec::new()));
        let log = asked.clone();
        // A 90 second song that clicks twice a second.
        bridge.attach_transport(Arc::new(move |payload: String| {
            let request: Value = serde_json::from_str(&payload)?;
            let frame = |key: &str| {
                let ms = request["params"][key].as_f64().unwrap() as usize;
                (ms * RATE / 1000).min(90 * RATE)
            };
            let (from, to) = (frame("fromMs"), frame("toMs"));
            log.lock().unwrap().push((from / RATE, to / RATE));
            let pcm: Vec<u8> = (from..to)
                .map(|at| if at % (RATE / 2) < 80 { 20_000i16 } else { 0 })
                .flat_map(i16::to_le_bytes)
                .collect();
            let response = json!({
                "type": "rpcResponse",
                "id": request["id"],
                "ok": true,
                "data": {
                    "pcmBase64": base64::engine::general_purpose::STANDARD.encode(pcm),
                    "sampleRate": RATE,
                },
            });
            host.on_message("https://music.youtube.com/", &response.to_string());
            Ok(())
        }));
        let (mono, rate) = ytm_pcm(&bridge, "dQw4w9WgXcQ").unwrap();
        assert_eq!(*asked.lock().unwrap(), [(0, 60), (60, 90)]);
        assert_eq!(crate::beat::read_ms(&mono, rate), 90_000);
        let onsets = crate::beat::onsets(&mono, rate);
        assert!(onsets.len() > 150, "{} onsets", onsets.len());
        assert!(
            onsets
                .windows(2)
                .all(|pair| (pair[1].at - pair[0].at - 500.0).abs() < 25.0)
        );
    }

    #[test]
    fn ytm_startup_retries_failed_and_empty_playlist_responses() {
        let playlist = Playlist {
            id: "ytm:PLroadtrip99".into(),
            ..Default::default()
        };
        let mut responses = [
            Err(anyhow::anyhow!("session not ready")),
            Ok(Vec::new()),
            Ok(vec![playlist]),
        ]
        .into_iter();
        let mut waits = Vec::new();
        let loaded = fetch_ytm_playlists(
            || responses.next().unwrap(),
            |delay| {
                waits.push(delay.as_millis());
                true
            },
        )
        .unwrap()
        .unwrap();
        assert_eq!(loaded[0].id, "ytm:PLroadtrip99");
        assert_eq!(waits, [0, 350, 1_000]);
    }

    #[test]
    fn ytm_library_confirms_empty_or_stops_when_superseded() {
        let mut attempts = 0;
        let loaded = fetch_ytm_playlists(
            || {
                attempts += 1;
                Ok(Vec::new())
            },
            |_| true,
        )
        .unwrap()
        .unwrap();
        assert!(loaded.is_empty());
        assert_eq!(attempts, 4);

        assert!(fetch_ytm_playlists(|| panic!("superseded fetch"), |_| false).is_none());
    }

    #[test]
    fn music_video_rank_prefers_official_video() {
        let rank = |t: &str| music_video_rank(t, "LosT");
        assert_eq!(
            rank("Bring Me The Horizon - LosT (Official Video)"),
            Some(0)
        );
        assert_eq!(
            rank("Bring Me The Horizon - LosT (Official Music Video)"),
            Some(0)
        );
        assert_eq!(rank("Bring Me The Horizon - LosT"), Some(2));
        assert_eq!(rank("Bring Me The Horizon - LosT (Lyric Video)"), Some(3));
        assert_eq!(rank("Bring Me The Horizon - LosT (Visualizer)"), Some(4));
        assert_eq!(rank("Bring Me The Horizon - LosT (Live at Wembley)"), None);
        assert_eq!(
            rank("Bring Me The Horizon - LosT (Official BTS Video)"),
            None
        );
        assert_eq!(
            music_video_rank("Song (Live) - Official Video", "Song (Live)"),
            Some(0)
        );
    }
    #[test]
    fn every_window_shares_the_browser_switches() {
        // WebView2 refuses a window whose switches differ from the browser
        // already running, and the main window's come from the config.
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(
            config["app"]["windows"][0]["additionalBrowserArgs"],
            BROWSER_ARGS
        );
        assert!(BROWSER_ARGS.contains("--disable-gpu-process-crash-limit"));
    }
    #[test]
    fn album_songs_come_from_album_metadata_with_the_album() {
        let id = "0123456789abcdefghijkl";
        let entity = json!({
            "uri": format!("spotify:album:{id}"),
            "name": "Vampire Bat",
            "type": "SINGLE",
            "tracksV2": {"totalCount": 1, "items": [{"track": {
                "uri": "spotify:track:abcdefghijklmnopqrstuv",
                "name": "Vampire Bat",
                "duration": {"totalMilliseconds": 206000},
                "contentRating": {"label": "EXPLICIT"},
                "artists": {"items": [{"uri": "spotify:artist:0123456789abcdefghij07", "profile": {"name": "Glass Animals"}}]}
            }}]}
        });
        let songs = album_songs(&entity, id);
        assert_eq!(songs.len(), 1);
        assert_eq!(songs[0].name, "Vampire Bat");
        assert_eq!(songs[0].duration_ms, 206000);
        assert!(songs[0].explicit);
        assert_eq!(songs[0].artists[0].name, "Glass Animals");
        assert_eq!(songs[0].album.uri, format!("spotify:album:{id}"));
    }
    #[test]
    fn ordered_liked_selection_keeps_requested_queue() {
        let loaded: Vec<_> = ["a", "b", "c"]
            .map(|id| Track {
                uri: format!("spotify:track:{id}"),
                ..Track::default()
            })
            .to_vec();
        for order in [[2, 1, 0], [1, 2, 0]] {
            let requested: Vec<_> = order.map(|index| loaded[index].uri.clone()).to_vec();
            let action = liked_from_collection(
                PlayerAction::PlayUris {
                    uris: requested.clone(),
                    offset: 0,
                    context: None,
                },
                Some("liked"),
                "me",
            );
            let PlayerAction::PlayUris { uris, offset, .. } = action else {
                panic!("Expected the sorted queue");
            };
            assert_eq!(
                &uris[offset..],
                requested,
                "Upcoming songs must follow visible order"
            );
        }
    }
    #[test]
    fn liked_songs_play_from_the_collection_only_when_named() {
        let list = || PlayerAction::PlayUris {
            uris: vec!["spotify:track:a".into(), "spotify:track:b".into()],
            offset: 1,
            context: None,
        };
        match liked_from_collection(list(), Some("liked"), "me") {
            PlayerAction::PlayUris {
                uris,
                offset,
                context,
            } => {
                assert_eq!(context.as_deref(), Some("spotify:user:me:collection"));
                assert_eq!(uris.len(), 2);
                assert_eq!(offset, 1);
                assert_eq!(uris[offset], "spotify:track:b");
            }
            _ => panic!("Liked Songs should play as the collection"),
        }
        assert!(matches!(
            liked_from_collection(list(), None, "me"),
            PlayerAction::PlayUris { context: None, .. }
        ));
    }
    #[test]
    fn listed_playback_preserves_full_queue_and_context() {
        let mut uris: Vec<_> = (0..804)
            .map(|index| format!("spotify:track:{index:022}"))
            .collect();
        // Selecting a later duplicate must keep that occurrence's offset.
        uris[400] = uris[0].clone();
        let context = "spotify:playlist:0123456789abcdefghijkl";
        let request: PlayerRequest = serde_json::from_value(json!({
            "command": "play_uris", "uris": uris, "offset": 400, "context": context
        }))
        .unwrap();
        let PlayerAction::PlayUris {
            uris: actual,
            offset,
            context: actual_context,
        } = local_load(request.action().unwrap(), &[]).unwrap()
        else {
            panic!("Expected the complete displayed queue");
        };
        assert_eq!(actual, uris);
        assert_eq!(offset, 400);
        assert_eq!(actual_context.as_deref(), Some(context));
    }
    #[test]
    fn early_play_requests_start_once_when_native_audio_is_ready() {
        for context in [
            "spotify:track:0123456789abcdefghijkl",
            "spotify:playlist:0123456789abcdefghijkl",
            crate::home::DJ_URI,
        ] {
            let request: PlayerRequest =
                serde_json::from_value(json!({"command":"play_home", "context":context})).unwrap();
            let queued = Mutex::new(Some((request.action().unwrap(), Instant::now())));
            let (controls, mut commands) = NativeControls::test_active("startup-listener");
            assert!(commands.try_recv().is_err());
            assert!(send_queued_native(&queued, &controls));
            match commands.try_recv().unwrap() {
                PlayerAction::Play(Some(uri)) | PlayerAction::PlayContext { context: uri, .. } => {
                    assert_eq!(uri, context)
                }
                _ => panic!("Expected the queued playback request"),
            }
            assert!(!send_queued_native(&queued, &controls));
            assert!(
                commands.try_recv().is_err(),
                "Readiness updates must not replay the request"
            );
        }
    }

    #[test]
    fn expired_or_cancelled_startup_requests_do_not_start_later() {
        let (controls, mut commands) = NativeControls::test_active("startup-listener");
        let queued = Mutex::new(Some((
            PlayerAction::Play(Some("spotify:track:0123456789abcdefghijkl".into())),
            Instant::now() - QUEUED_NATIVE_TTL,
        )));
        assert!(!send_queued_native(&queued, &controls));
        assert!(!send_queued_native(&Mutex::new(None), &controls));
        assert!(commands.try_recv().is_err());
    }

    #[test]
    fn dj_launch_keeps_session_context_without_playlist_tracks() {
        let request: PlayerRequest = serde_json::from_value(json!({"command":"dj"})).unwrap();
        let action = local_load(request.action().unwrap(), &[])
            .expect("DJ must resolve its session rather than a static playlist");
        assert!(
            matches!(action,PlayerAction::PlayContext{context,offset:None} if context==crate::home::DJ_URI)
        );
    }
    #[test]
    fn song_pages_take_only_song_ids() {
        assert!(
            song_page_url("0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44")
                .unwrap()
                .as_str()
                .starts_with(
                    "https://lyssna.org/song/0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44?embed&opened="
                )
        );
        assert!(song_page_url("../../account").is_err());
        assert!(song_page_url("0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c4/").is_err());
    }
    #[test]
    fn profile_pages_take_only_usernames() {
        assert!(
            profile_page_url("@Mandest")
                .unwrap()
                .as_str()
                .starts_with("https://lyssna.org/Mandest?embed&opened=")
        );
        for bad in ["", "admin", "me", "../account", "a/b", "x", "name?q=1"] {
            assert!(profile_page_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn only_the_apps_own_sheet_page_opens_beside_the_site() {
        for (address, own) in [
            ("http://tauri.localhost/site-sheet.html?page=x", true),
            ("tauri://localhost/site-sheet.html", true),
            ("http://127.0.0.1:1420/site-sheet.html", true),
            ("http://tauri.localhost/index.html", false),
            ("https://example.com/site-sheet.html", false),
        ] {
            assert_eq!(
                is_sheet_page(&url::Url::parse(address).unwrap()),
                own,
                "{address}"
            );
        }
    }

    #[test]
    fn open_in_browser_drops_the_sheets_own_query() {
        let asked = url::Url::parse(
            "https://lyssna.org/song/0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44?embed&opened=12&lyssna-browser=1",
        )
        .unwrap();
        assert_eq!(
            browser_page(&asked).unwrap().as_str(),
            "https://lyssna.org/song/0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44"
        );
        let profile =
            url::Url::parse("https://lyssna.org/Arashii?tab=created&lyssna-browser=1").unwrap();
        assert_eq!(
            browser_page(&profile).unwrap().as_str(),
            "https://lyssna.org/Arashii?tab=created"
        );
        assert!(
            browser_page(&url::Url::parse("https://lyssna.org/song/x?embed").unwrap()).is_none()
        );
        assert!(closes_sheet(
            &url::Url::parse("https://lyssna.org/Arashii?embed&lyssna-close=1").unwrap()
        ));
        assert!(!closes_sheet(
            &url::Url::parse("https://lyssna.org/Arashii?embed").unwrap()
        ));
    }
    #[test]
    fn profiles_sit_beside_the_sites_pages() {
        for path in [
            "/Arashii",
            "/i.Pixel-Galaxy/",
            "/me",
            "/u/Arashii",
            "/01a1f1aa-7f99-7e2b-a0f4-4dafbf6a43ca",
        ] {
            assert!(is_profile_path(path), "{path}");
        }
        for path in [
            "/songs",
            "/Stats",
            "/account",
            "/",
            "/ab",
            "/song/x",
            "/Arashii/x",
        ] {
            assert!(!is_profile_path(path), "{path}");
        }
    }
    #[test]
    fn listen_plays_only_spotify_tracks() {
        let uri = |link: &str| listen_uri(&url::Url::parse(link).unwrap());
        let track = Some("spotify:track:4uLU6hMCjMI75M1A2tKUQC".to_owned());
        assert_eq!(uri("spotify:track:4uLU6hMCjMI75M1A2tKUQC"), track);
        assert_eq!(
            uri("https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=x"),
            track
        );
        assert_eq!(uri("spotify:album:4uLU6hMCjMI75M1A2tKUQC"), None);
        assert_eq!(uri("spotify:track:short"), None);
        assert_eq!(
            uri("https://example.com/track/4uLU6hMCjMI75M1A2tKUQC"),
            None
        );
    }
    #[test]
    fn lyric_files_parse_by_extension_for_the_ttml_creator() {
        let lrc = parse_lyric_file("song.LRC".into(), "[00:01.00]Hello".into(), 5000).unwrap();
        assert_eq!(lrc.lines[0].text, "Hello");
        assert_eq!(lrc.lines[0].start_ms, 1000);
        let ttml = parse_lyric_file(
            "song.ttml".into(),
            r#"<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="00:02.000" end="00:03.000">Hi</p></div></body></tt>"#.into(),
            5000,
        )
        .unwrap();
        assert_eq!(ttml.lines[0].start_ms, 2000);
        assert!(parse_lyric_file("song.ttml".into(), "not xml".into(), 5000).is_err());
    }
    #[test]
    fn local_playlist_selection_uses_the_chosen_loaded_track() {
        let tracks: Vec<_> = (0..150)
            .map(|index| Track {
                uri: format!("spotify:track:{index}"),
                ..Track::default()
            })
            .collect();
        let action = local_load(
            PlayerAction::PlayContext {
                context: "spotify:playlist:other-owner".into(),
                offset: Some(tracks[110].uri.clone()),
            },
            &tracks,
        )
        .unwrap();
        let PlayerAction::PlayUris {
            uris,
            offset,
            context,
        } = action
        else {
            panic!("Local playback must not wait on remote playlist resolution")
        };
        assert_eq!(uris[offset], tracks[110].uri);
        // The whole loaded playlist plays, under its own context.
        assert_eq!(uris.len(), 150);
        assert_eq!(context.as_deref(), Some("spotify:playlist:other-owner"));
        assert!(
            local_load(
                PlayerAction::PlayContext {
                    context: "spotify:playlist:empty".into(),
                    offset: None
                },
                &[]
            )
            .is_err()
        );
    }
    #[test]
    fn local_device_ids_use_native_controls_without_redirecting_remote_devices() {
        let local = Device {
            id: Some("web-api-id".into()),
            name: native::device_name(),
            ..Device::default()
        };
        assert!(targets_local_device(
            Some("native"),
            Some("session-id"),
            &local
        ));
        assert!(targets_local_device(
            Some("session-id"),
            Some("session-id"),
            &local
        ));
        assert!(targets_local_device(
            Some("web-api-id"),
            Some("session-id"),
            &local
        ));
        assert!(targets_local_device(None, Some("session-id"), &local));
        assert!(!targets_local_device(
            Some("another-pc"),
            Some("session-id"),
            &local
        ));
        assert!(!targets_local_device(
            None,
            Some("session-id"),
            &Device::default()
        ));
    }
    #[test]
    fn an_earlier_session_of_this_computer_counts_as_this_computer() {
        let name = native::device_name();
        let devices = vec![
            Device {
                id: Some("old-session".into()),
                name: name.clone(),
                ..Device::default()
            },
            Device {
                id: Some("phone".into()),
                name: "Phone".into(),
                ..Device::default()
            },
        ];
        assert!(earlier_session_of_this_computer(
            Some("old-session"),
            &devices,
            &name
        ));
        assert!(!earlier_session_of_this_computer(
            Some("phone"),
            &devices,
            &name
        ));
        assert!(!earlier_session_of_this_computer(
            Some("gone"),
            &devices,
            &name
        ));
        assert!(!earlier_session_of_this_computer(None, &devices, &name));
    }
    #[test]
    fn page_play_follows_the_selected_speaker_and_dj_stays_local() {
        let speaker = Device {
            id: Some("echo".into()),
            name: "Gameroom".into(),
            ..Device::default()
        };
        // The album page's Play button sends play_home; it used to start on
        // this computer while a speaker was selected.
        assert!(!plays_locally(
            "play_home",
            Some("echo"),
            Some("session-id"),
            &speaker
        ));
        assert!(plays_locally(
            "play_home",
            Some("native"),
            Some("session-id"),
            &speaker
        ));
        assert!(plays_locally(
            "dj",
            Some("echo"),
            Some("session-id"),
            &speaker
        ));
    }
    #[test]
    fn switching_devices_while_soloist_plays_reaches_the_chosen_device() {
        let soloist = Some("soloist");
        assert!(!soloist_for("transfer", Some("phone"), soloist, soloist));
        assert!(soloist_for("transfer", soloist, soloist, Some("phone")));
        assert!(soloist_for("next", Some("phone"), soloist, soloist));
        assert!(!soloist_for("next", None, None, None));
    }
    #[test]
    fn soloists_position_moves_on_between_its_reports() {
        let mut playback = crate::model::Playback {
            is_playing: true,
            progress_ms: Some(10_000),
            ..Default::default()
        };
        playback.device.name = crate::soloist::DEVICE_NAME.into();
        assert_eq!(
            playback_at(&playback, 1_000, 31_000).progress_ms,
            Some(40_000)
        );
    }
    #[test]
    fn a_picked_repeat_outlasts_reports_from_before_it() {
        let mut chosen = ChosenModes::default();
        assert!(!chosen.choose(&PlayerAction::Pause));
        assert!(chosen.choose(&PlayerAction::Repeat("track".into())));
        let mut report = crate::model::Playback::default();
        chosen.hold(&mut report);
        assert_eq!(report.repeat_state, "track");
        assert!(!report.shuffle_state);

        chosen.repeat = Instant::now()
            .checked_sub(ChosenModes::HOLD)
            .map(|at| ("track".into(), at));
        let mut later = crate::model::Playback::default();
        chosen.hold(&mut later);
        assert_eq!(later.repeat_state, "off");
    }
    #[test]
    fn soloist_leaves_dj_controls_with_lyssnas_player() {
        assert!(!routes_to_soloist("dj", true, false));
        assert!(!routes_to_soloist("next", true, true));
        assert!(!routes_to_soloist("pause", true, true));
        assert!(routes_to_soloist("next", true, false));
        assert!(routes_to_soloist("play_uris", true, true));
        assert!(!routes_to_soloist("play_uris", false, false));
    }
    #[test]
    fn links_open_only_spotify_lyrics_and_credited_repositories() {
        let allowed = |url: &str| allowed_link(&url::Url::parse(url).unwrap());
        assert!(allowed("https://open.spotify.com/track/abc"));
        assert!(allowed("https://github.com/iPixelGalaxy/spotify-plus"));
        assert!(allowed("https://github.com/LyssnaHQ/lyssna-app"));
        assert!(allowed("https://lrc.red/"));
        assert!(allowed("https://discord.gg/qfYAsFQawp"));
        assert!(!allowed("https://discord.gg/another"));
        assert!(allowed("https://ko-fi.com/lyssna"));
        assert!(!allowed("https://ko-fi.com/someone"));
        assert!(!allowed("https://github.com/someone/else"));
        assert!(!allowed(
            "https://github.com/iPixelGalaxy/spotify-plus/releases"
        ));
        assert!(!allowed("http://github.com/iPixelGalaxy/spotify-plus"));
        assert!(!allowed(
            "https://user@github.com/iPixelGalaxy/spotify-plus"
        ));
        assert!(!allowed("https://example.com/"));
    }
    #[test]
    fn routes_reject_arbitrary_urls_and_malformed_ids() {
        assert!(valid_route("search:Petite Meller"));
        assert!(valid_route("recent"));
        assert!(valid_route("browse"));
        assert!(valid_route("browse:0JQ5DAqbMKFSi39LMRT0Cy"));
        assert!(!valid_route("browse:"));
        assert!(!valid_route("browse:../x"));
        assert!(valid_route("album:0123456789abcdefghijkl"));
        assert!(valid_route("liked-artist:0123456789abcdefghijkl"));
        assert!(valid_route("discography:0123456789abcdefghijkl"));
        assert!(!valid_route("discography:short"));
        assert!(valid_route("artist-shelf:0123456789abcdefghijkl:2"));
        assert!(!valid_route("artist-shelf:0123456789abcdefghijkl:x"));
        assert!(!valid_route("liked-artist:short"));
        assert!(!valid_route("https://example.com"));
        assert!(!valid_route("album:../secrets"));
        assert!(!valid_route("search:"));
    }
    #[test]
    fn playing_a_track_at_a_timestamp_loads_it_at_that_position() {
        let uri = "spotify:track:0123456789abcdefghijkl";
        let request: PlayerRequest =
            serde_json::from_value(json!({"command":"play", "uri":uri, "positionMs":62003}))
                .unwrap();
        assert!(matches!(
            request.action().unwrap(),
            PlayerAction::Resume { uris, offset: 0, position_ms: 62003, .. }
                if uris == [uri]
        ));
    }
    #[test]
    fn invalid_player_commands_never_reach_the_audio_worker() {
        let request: PlayerRequest = serde_json::from_value(
            json!({"command":"play_uris","uris":["spotify:track:one"],"offset":5}),
        )
        .unwrap();
        assert!(request.action().is_err());
        let request: PlayerRequest =
            serde_json::from_value(json!({"command":"repeat","repeat":"invalid"})).unwrap();
        assert!(request.action().is_err());
    }
}
