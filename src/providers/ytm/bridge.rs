//! Platform-independent bridge coordinating commands, correlated RPCs, and live
//! playback state between Rust and the injected YouTube Music WebView script.

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

use anyhow::{Context, Result, anyhow, bail, ensure};
use serde_json::{Value, json};

use crate::providers::ytm::protocol::{
    InboundMessage, OutboundMessage, YtmLikeStatus, YtmQueueSnapshot, YtmRepeatMode, YtmSignal,
    YtmVideoDetails, YtmVideoState, is_allowed_message_origin, is_valid_innertube_endpoint,
};

pub const DEFAULT_RPC_TIMEOUT: Duration = Duration::from_secs(15);

/// Transport callback delivering a serialized JSON message to the YTM WebView.
pub type HostTransport = Arc<dyn Fn(String) -> Result<()> + Send + Sync>;

/// Snapshot of the live YouTube Music player state reported by `script.js`.
#[derive(Clone, Debug, Default)]
pub struct YtmLiveState {
    pub ready: bool,
    pub signed_in: bool,
    pub state: YtmVideoState,
    pub progress_ms: u64,
    pub volume: u8,
    pub muted: bool,
    pub ad_playing: bool,
    pub like_status: YtmLikeStatus,
    pub repeat_mode: YtmRepeatMode,
    pub shuffle_enabled: bool,
    pub video: Option<YtmVideoDetails>,
    pub queue: YtmQueueSnapshot,
    pub last_updated: Option<Instant>,
}

/// High-level events broadcast from `YtmBridge` to backend/playback listeners.
#[derive(Clone, Debug)]
pub enum YtmBridgeEvent {
    Ready {
        signed_in: bool,
    },
    AuthChanged {
        signed_in: bool,
    },
    PlaybackChanged {
        state: YtmVideoState,
        progress_ms: u64,
    },
    Progress {
        progress_ms: u64,
    },
    VideoChanged(Box<YtmVideoDetails>),
    StoreChanged {
        queue: Box<YtmQueueSnapshot>,
        like_status: YtmLikeStatus,
        like_count: Option<u64>,
        volume: u8,
        muted: bool,
        ad_playing: bool,
    },
    Signal {
        signal: YtmSignal,
        message: Option<String>,
    },
    AudioMeters {
        levels: [u8; 3],
        spectrum: [u8; crate::audio::SPECTRUM_BARS],
    },
    AdChanged(Option<crate::model::AdInfo>),
    AdFrame(String),
    Disconnected,
}

#[derive(Clone)]
pub struct YtmBridge {
    inner: Arc<Inner>,
}

struct Inner {
    transport: Mutex<Option<HostTransport>>,
    pending: Mutex<HashMap<String, mpsc::Sender<Result<Value>>>>,
    listeners: Mutex<Vec<mpsc::Sender<YtmBridgeEvent>>>,
    state: Mutex<YtmLiveState>,
    next_id: AtomicU64,
    closed: AtomicBool,
}

impl Default for YtmBridge {
    fn default() -> Self {
        Self::new()
    }
}

impl YtmBridge {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Inner {
                transport: Mutex::new(None),
                pending: Mutex::new(HashMap::new()),
                listeners: Mutex::new(Vec::new()),
                state: Mutex::new(YtmLiveState::default()),
                next_id: AtomicU64::new(1),
                closed: AtomicBool::new(false),
            }),
        }
    }

    /// Attaches the active WebView host transport (or mock transport in tests).
    pub fn attach_transport(&self, transport: HostTransport) {
        self.inner.closed.store(false, Ordering::Release);
        if let Ok(mut slot) = self.inner.transport.lock() {
            *slot = Some(transport);
        }
    }

    /// Detaches the WebView transport, failing all in-flight RPCs and resetting ready state.
    pub fn detach(&self) {
        self.inner.closed.store(true, Ordering::Release);
        if let Ok(mut slot) = self.inner.transport.lock() {
            *slot = None;
        }
        if let Ok(mut state) = self.inner.state.lock() {
            state.ready = false;
            state.state = YtmVideoState::Unknown;
        }
        self.fail_pending("YouTube Music engine disconnected");
        self.broadcast(YtmBridgeEvent::Disconnected);
    }

    pub fn is_ready(&self) -> bool {
        self.inner
            .state
            .lock()
            .is_ok_and(|state| state.ready && !self.inner.closed.load(Ordering::Acquire))
    }

    pub fn is_signed_in(&self) -> bool {
        self.inner
            .state
            .lock()
            .is_ok_and(|state| state.signed_in && !self.inner.closed.load(Ordering::Acquire))
    }

    pub fn snapshot(&self) -> YtmLiveState {
        self.inner
            .state
            .lock()
            .map(|state| state.clone())
            .unwrap_or_default()
    }

    /// Registers a subscriber channel for live bridge events.
    pub fn subscribe(&self) -> mpsc::Receiver<YtmBridgeEvent> {
        let (tx, rx) = mpsc::channel();
        if let Ok(mut listeners) = self.inner.listeners.lock() {
            listeners.push(tx);
        }
        rx
    }

    /// Sends a fire-and-forget playback/remote command to `script.js`.
    pub fn send_command(&self, command: &str, args: Vec<Value>) -> Result<()> {
        ensure!(!command.is_empty(), "Empty YTM command");
        let payload = serde_json::to_string(&OutboundMessage::Command {
            command: command.to_owned(),
            args,
        })?;
        self.send_raw(payload)
    }

    /// Invokes a request/response RPC method inside the YTM WebView and waits for its reply.
    pub fn rpc(&self, method: &str, params: Value, timeout: Duration) -> Result<Value> {
        ensure!(
            !self.inner.closed.load(Ordering::Acquire),
            "YouTube Music engine is not running"
        );
        let id = self
            .inner
            .next_id
            .fetch_add(1, Ordering::Relaxed)
            .to_string();
        let (tx, rx) = mpsc::channel();
        {
            let mut pending = self
                .inner
                .pending
                .lock()
                .map_err(|_| anyhow!("YTM RPC table poisoned"))?;
            pending.insert(id.clone(), tx);
        }
        let payload = serde_json::to_string(&OutboundMessage::RpcRequest {
            id: id.clone(),
            method: method.to_owned(),
            params,
        })?;
        if let Err(error) = self.send_raw(payload) {
            if let Ok(mut pending) = self.inner.pending.lock() {
                pending.remove(&id);
            }
            return Err(error);
        }
        match rx.recv_timeout(timeout) {
            Ok(result) => result,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if let Ok(mut pending) = self.inner.pending.lock() {
                    pending.remove(&id);
                }
                bail!("YouTube Music RPC '{method}' timed out")
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                bail!("YouTube Music engine disconnected during '{method}'")
            }
        }
    }

    /// Executes an authenticated `/youtubei/v1/*` POST from inside the YTM WebView session.
    pub fn innertube(&self, endpoint: &str, body: Value) -> Result<Value> {
        ensure!(
            is_valid_innertube_endpoint(endpoint),
            "Rejected invalid InnerTube endpoint"
        );
        self.rpc(
            "innertube",
            json!({
                "endpoint": endpoint,
                "body": body,
            }),
            DEFAULT_RPC_TIMEOUT,
        )
    }

    /// Executes an InnerTube POST with an explicit client override (e.g. `ANDROID_MUSIC` for timed lyrics).
    pub fn innertube_with_client(
        &self,
        endpoint: &str,
        body: Value,
        client_name: &str,
        client_version: &str,
    ) -> Result<Value> {
        ensure!(
            is_valid_innertube_endpoint(endpoint),
            "Rejected invalid InnerTube endpoint"
        );
        self.rpc(
            "innertube",
            json!({
                "endpoint": endpoint,
                "body": body,
                "clientOverride": {
                    "clientName": client_name,
                    "clientVersion": client_version,
                },
            }),
            DEFAULT_RPC_TIMEOUT,
        )
    }

    /// Processes a raw host message coming from the WebView, enforcing origin allowlisting.
    pub fn on_message(&self, source_url: &str, raw_json: &str) {
        if !is_allowed_message_origin(source_url) {
            crate::native::diagnostic("ytm bridge ignored message from disallowed origin");
            log::warn!("YTM bridge ignored message from disallowed origin");
            return;
        }
        let message: InboundMessage = match serde_json::from_str(raw_json) {
            Ok(message) => message,
            Err(error) => {
                crate::native::diagnostic(&format!("ytm bridge parse error: {error}"));
                log::warn!("YTM bridge failed to parse message: {error}");
                return;
            }
        };
        self.handle_inbound(message);
    }

    fn handle_inbound(&self, message: InboundMessage) {
        match message {
            InboundMessage::Ready { signed_in } => {
                crate::native::diagnostic(&format!("ytm bridge ready signed_in={signed_in}"));
                if let Ok(mut state) = self.inner.state.lock() {
                    state.ready = true;
                    state.signed_in = signed_in;
                    state.last_updated = Some(Instant::now());
                }
                self.broadcast(YtmBridgeEvent::Ready { signed_in });
            }
            InboundMessage::AuthChanged { signed_in } => {
                crate::native::diagnostic(&format!(
                    "ytm bridge auth_changed signed_in={signed_in}"
                ));
                if let Ok(mut state) = self.inner.state.lock() {
                    state.signed_in = signed_in;
                    state.last_updated = Some(Instant::now());
                }
                self.broadcast(YtmBridgeEvent::AuthChanged { signed_in });
            }
            InboundMessage::PlayerState {
                state: video_state,
                progress_seconds,
            } => {
                let progress_ms = if let Ok(mut live) = self.inner.state.lock() {
                    live.state = video_state;
                    if let Some(secs) = progress_seconds.filter(|s| s.is_finite() && *s >= 0.0) {
                        live.progress_ms = (secs * 1000.0).round() as u64;
                    }
                    live.last_updated = Some(Instant::now());
                    live.progress_ms
                } else {
                    0
                };
                self.broadcast(YtmBridgeEvent::PlaybackChanged {
                    state: video_state,
                    progress_ms,
                });
            }
            InboundMessage::Progress { progress_seconds } => {
                if !progress_seconds.is_finite() || progress_seconds < 0.0 {
                    return;
                }
                let progress_ms = (progress_seconds * 1000.0).round() as u64;
                if let Ok(mut live) = self.inner.state.lock() {
                    live.progress_ms = progress_ms;
                    live.last_updated = Some(Instant::now());
                }
                self.broadcast(YtmBridgeEvent::Progress { progress_ms });
            }
            InboundMessage::StoreState {
                queue,
                like_status,
                like_count,
                volume,
                muted,
                ad_playing,
            } => {
                let volume = volume.min(100);
                if let Ok(mut live) = self.inner.state.lock() {
                    live.repeat_mode = queue.repeat_mode;
                    live.shuffle_enabled = queue.shuffle_enabled;
                    live.queue = queue.clone();
                    live.like_status = like_status;
                    live.volume = volume;
                    live.muted = muted;
                    live.ad_playing = ad_playing;
                    live.last_updated = Some(Instant::now());
                }
                self.broadcast(YtmBridgeEvent::StoreChanged {
                    queue: Box::new(queue),
                    like_status,
                    like_count,
                    volume,
                    muted,
                    ad_playing,
                });
            }
            InboundMessage::VideoDetails { details } => {
                if let Ok(mut live) = self.inner.state.lock() {
                    live.like_status = details.like_status;
                    live.video = Some(details.clone());
                    live.last_updated = Some(Instant::now());
                }
                self.broadcast(YtmBridgeEvent::VideoChanged(Box::new(details)));
            }
            InboundMessage::Signal { signal, message } => {
                self.broadcast(YtmBridgeEvent::Signal { signal, message });
            }
            InboundMessage::RpcResponse {
                id,
                ok,
                data,
                error,
            } => {
                let sender = self
                    .inner
                    .pending
                    .lock()
                    .ok()
                    .and_then(|mut pending| pending.remove(&id));
                if let Some(sender) = sender {
                    let result = if ok {
                        Ok(data.unwrap_or(Value::Null))
                    } else {
                        Err(anyhow!(
                            "{}",
                            error.unwrap_or_else(|| "YouTube Music RPC failed".into())
                        ))
                    };
                    let _ = sender.send(result);
                }
            }
            InboundMessage::Log { level, message } => {
                crate::native::diagnostic(&format!("ytm-script [{level}]: {message}"));
                match level.as_str() {
                    "error" => log::error!("ytm-webview: {message}"),
                    "warn" => log::warn!("ytm-webview: {message}"),
                    _ => log::debug!("ytm-webview: {message}"),
                }
            }
            InboundMessage::AudioMeters { levels, spectrum } => {
                let mut lvl = [0u8; 3];
                for (dst, src) in lvl.iter_mut().zip(levels.iter().copied()) {
                    *dst = src;
                }
                let mut spec = [0u8; crate::audio::SPECTRUM_BARS];
                for (dst, src) in spec.iter_mut().zip(spectrum.iter().copied()) {
                    *dst = src;
                }
                self.broadcast(YtmBridgeEvent::AudioMeters {
                    levels: lvl,
                    spectrum: spec,
                });
            }
            InboundMessage::AdState { ad } => {
                if let Ok(mut live) = self.inner.state.lock() {
                    live.ad_playing = ad.is_some();
                    live.last_updated = Some(Instant::now());
                }
                self.broadcast(YtmBridgeEvent::AdChanged(ad));
            }
            InboundMessage::AdFrame { frame } => {
                if frame.starts_with("data:image/jpeg;base64,") {
                    self.broadcast(YtmBridgeEvent::AdFrame(frame));
                }
            }
        }
    }

    fn send_raw(&self, payload: String) -> Result<()> {
        let transport = self
            .inner
            .transport
            .lock()
            .map_err(|_| anyhow!("YTM transport lock poisoned"))?
            .clone()
            .context("YouTube Music WebView is not connected")?;
        transport(payload)
    }

    fn fail_pending(&self, reason: &str) {
        if let Ok(mut pending) = self.inner.pending.lock() {
            for (_, sender) in pending.drain() {
                let _ = sender.send(Err(anyhow!("{reason}")));
            }
        }
    }

    /// Sends the current video and its state to listeners again, for when they
    /// ignored them while another service was playing.
    pub fn replay(&self) {
        let live = self.snapshot();
        if let Some(video) = live.video {
            self.broadcast(YtmBridgeEvent::VideoChanged(Box::new(video)));
        }
        self.broadcast(YtmBridgeEvent::PlaybackChanged {
            state: live.state,
            progress_ms: live.progress_ms,
        });
        self.broadcast(YtmBridgeEvent::StoreChanged {
            queue: Box::new(live.queue),
            like_status: live.like_status,
            like_count: None,
            volume: live.volume,
            muted: live.muted,
            ad_playing: live.ad_playing,
        });
    }

    fn broadcast(&self, event: YtmBridgeEvent) {
        if let Ok(mut listeners) = self.inner.listeners.lock() {
            listeners.retain(|sender| sender.send(event.clone()).is_ok());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;

    #[test]
    fn bridge_rejects_non_ytm_origins_and_updates_live_state_from_ytm() {
        let bridge = YtmBridge::new();
        let rx = bridge.subscribe();

        // Disallowed origin must be silently ignored.
        bridge.on_message(
            "https://evil.example/",
            r#"{"type":"ready","signed_in":true}"#,
        );
        assert!(!bridge.is_ready());
        assert!(rx.try_recv().is_err());

        // Valid music.youtube.com origin updates state and emits event.
        bridge.on_message(
            "https://music.youtube.com/",
            r#"{"type":"ready","signed_in":true}"#,
        );
        assert!(bridge.is_ready());
        assert!(bridge.is_signed_in());
        assert!(matches!(
            rx.try_recv(),
            Ok(YtmBridgeEvent::Ready { signed_in: true })
        ));

        bridge.on_message(
            "https://music.youtube.com/watch?v=dQw4w9WgXcQ",
            r#"{"type":"playerState","state":"PLAYING","progressSeconds":12.345}"#,
        );
        let snap = bridge.snapshot();
        assert_eq!(snap.state, YtmVideoState::Playing);
        assert_eq!(snap.progress_ms, 12_345);
    }

    #[test]
    fn bridge_correlates_rpc_requests_and_rejects_invalid_innertube_paths() {
        let bridge = YtmBridge::new();
        let responder = bridge.clone();
        bridge.attach_transport(Arc::new(move |raw| {
            let outbound: OutboundMessage = serde_json::from_str(&raw)?;
            if let OutboundMessage::RpcRequest { id, method, params } = outbound {
                let reply = responder.clone();
                thread::spawn(move || {
                    let msg = serde_json::to_string(&InboundMessage::RpcResponse {
                        id,
                        ok: true,
                        data: Some(json!({ "echoMethod": method, "params": params })),
                        error: None,
                    })
                    .unwrap();
                    reply.on_message("https://music.youtube.com/", &msg);
                });
            }
            Ok(())
        }));

        let response = bridge
            .innertube("/youtubei/v1/search", json!({"query": "daft punk"}))
            .unwrap();
        assert_eq!(response["echoMethod"], "innertube");
        assert_eq!(response["params"]["endpoint"], "/youtubei/v1/search");

        assert!(bridge.innertube("/etc/passwd", json!({})).is_err());
        assert!(
            bridge
                .innertube("https://evil.example/api", json!({}))
                .is_err()
        );
    }

    #[test]
    fn bridge_detach_fails_inflight_rpcs_cleanly() {
        let bridge = YtmBridge::new();
        bridge.attach_transport(Arc::new(|_| Ok(())));

        let caller = bridge.clone();
        let handle = thread::spawn(move || {
            caller.rpc("getAccountProfile", json!({}), Duration::from_secs(5))
        });
        thread::sleep(Duration::from_millis(40));
        bridge.detach();

        let err = handle.join().unwrap().unwrap_err();
        assert!(err.to_string().contains("disconnected"));
        assert!(!bridge.is_ready());
    }
}
