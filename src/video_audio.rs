//! Plays a YouTube music video's own `audio/mp4` stream natively through
//! Lyssna's configured WASAPI/CoreAudio output device and master volume mixer.

use std::{
    io::Cursor,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};

use anyhow::{Context, Result};
use librespot_playback::{
    SAMPLE_RATE,
    decoder::{AudioDecoder, AudioPacket, SymphoniaDecoder},
    mixer::VolumeGetter,
};
const CHANNELS: u16 = 2;
use rodio::Source;
use serde_json::{Value, json};
use symphonia::core::probe::Hint;
use tauri::Emitter;

use crate::{audio::AudioBuffer, audio_output::OutputStream};

const CHUNK_BYTES: u64 = 2 * 1024 * 1024;
const MAX_AUDIO_BYTES: u64 = 48 * 1024 * 1024;
const MAX_CACHED_VIDEOS: usize = 3;

type CachedAudio = (String, Arc<Vec<u8>>, u64);

fn audio_cache() -> &'static Mutex<Vec<CachedAudio>> {
    static CACHE: OnceLock<Mutex<Vec<CachedAudio>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(Vec::new()))
}

pub fn cached_or_download(video_id: &str) -> Result<(Arc<Vec<u8>>, u64)> {
    if let Ok(cache) = audio_cache().lock()
        && let Some((_, bytes, dur)) = cache.iter().find(|(id, _, _)| id == video_id)
    {
        return Ok((bytes.clone(), *dur));
    }
    let meta = resolve_youtube_audio(video_id).context("Music video audio unavailable")?;
    let duration_ms = meta.duration_ms;
    let bytes = Arc::new(download_audio_bytes(&meta)?);
    if let Ok(mut cache) = audio_cache().lock() {
        cache.retain(|(id, _, _)| id != video_id);
        if cache.len() >= MAX_CACHED_VIDEOS {
            cache.remove(0);
        }
        cache.push((video_id.to_owned(), bytes.clone(), duration_ms));
    }
    Ok((bytes, duration_ms))
}

pub fn prewarm(video_id: String) {
    if audio_cache()
        .lock()
        .ok()
        .is_some_and(|c| c.iter().any(|(id, _, _)| id == &video_id))
    {
        return;
    }
    thread::spawn(move || {
        let _ = cached_or_download(&video_id);
    });
}

pub struct VideoAudioMeta {
    pub url: String,
    pub user_agent: &'static str,
    pub duration_ms: u64,
    pub content_length: u64,
}

fn pick_mp4_audio_format(response: &Value) -> Option<(String, u64)> {
    let formats = response
        .pointer("/streamingData/adaptiveFormats")
        .and_then(Value::as_array)?;
    let mut best: Option<(i64, String, u64)> = None;
    for fmt in formats {
        let Some(url) = fmt.get("url").and_then(Value::as_str) else {
            continue;
        };
        let Some(mime) = fmt.get("mimeType").and_then(Value::as_str) else {
            continue;
        };
        if !url.starts_with("https://") || !mime.starts_with("audio/mp4") || url.contains("ump=1") {
            continue;
        }
        let Ok(parsed) = reqwest::Url::parse(url) else {
            continue;
        };
        let Some(host) = parsed.host_str() else {
            continue;
        };
        if host != "googlevideo.com" && !host.ends_with(".googlevideo.com") {
            continue;
        }
        let content_length = fmt
            .get("contentLength")
            .and_then(|v| {
                v.as_str()
                    .and_then(|s| s.parse::<u64>().ok())
                    .or_else(|| v.as_u64())
            })
            .unwrap_or(0);
        if content_length == 0 || content_length > MAX_AUDIO_BYTES {
            continue;
        }
        let bitrate = fmt.get("bitrate").and_then(Value::as_i64).unwrap_or(0);
        let aac_lc = if mime.contains("mp4a.40.2") {
            1_000_000
        } else {
            0
        };
        let score = aac_lc + bitrate;
        if best.as_ref().is_none_or(|(s, _, _)| score > *s) {
            best = Some((score, url.to_owned(), content_length));
        }
    }
    best.map(|(_, url, len)| (url, len))
}

/// Resolves a YouTube video's duration and direct ad-free `audio/mp4` URL
/// using YouTube's public mobile player API (no YouTube Music account needed).
pub fn resolve_youtube_audio(video_id: &str) -> Option<VideoAudioMeta> {
    let client = crate::auth::http_client().ok()?;
    let clients: [(&str, &str, &str, &str); 2] = [
        (
            "IOS",
            "20.10.4",
            "5",
            "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
        ),
        (
            "ANDROID_VR",
            "1.60.19",
            "28",
            "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
        ),
    ];
    for (name, version, id_num, ua) in clients {
        let body = json!({
            "videoId": video_id,
            "context": {
                "client": {
                    "clientName": name,
                    "clientVersion": version,
                    "hl": "en",
                    "gl": "US",
                }
            },
            "contentCheckOk": true,
            "racyCheckOk": true,
        });
        let Ok(resp) = client
            .post("https://www.youtube.com/youtubei/v1/player?prettyPrint=false")
            .header("User-Agent", ua)
            .header("X-YouTube-Client-Name", id_num)
            .header("X-YouTube-Client-Version", version)
            .json(&body)
            .send()
        else {
            continue;
        };
        if !resp.status().is_success() {
            continue;
        }
        let Ok(json_body) = resp.json::<Value>() else {
            continue;
        };
        let duration_ms = json_body
            .pointer("/videoDetails/lengthSeconds")
            .and_then(|v| {
                v.as_str()
                    .and_then(|s| s.parse::<u64>().ok())
                    .or_else(|| v.as_u64())
            })
            .unwrap_or(0)
            * 1000;
        if let Some((url, content_length)) = pick_mp4_audio_format(&json_body) {
            return Some(VideoAudioMeta {
                url,
                user_agent: ua,
                duration_ms,
                content_length,
            });
        }
    }
    None
}

/// Downloads a direct `googlevideo.com` audio stream in bounded 2 MB ranges
/// (googlevideo rejects unbounded `bytes=0-` requests with 403).
pub fn download_audio_bytes(meta: &VideoAudioMeta) -> Result<Vec<u8>> {
    let client = crate::auth::http_client()?;
    let total = meta.content_length;
    let mut out = Vec::with_capacity(total as usize);
    let mut offset: u64 = 0;
    while offset < total {
        let end = offset.saturating_add(CHUNK_BYTES - 1).min(total - 1);
        let resp = client
            .get(&meta.url)
            .header("User-Agent", meta.user_agent)
            .header("Range", format!("bytes={offset}-{end}"))
            .send()
            .context("Failed to fetch music video audio chunk")?;
        anyhow::ensure!(
            resp.status().is_success(),
            "Music video audio chunk returned {}",
            resp.status()
        );
        let bytes = resp.bytes().context("Failed reading music video audio")?;
        if bytes.is_empty() {
            break;
        }
        offset = offset.saturating_add(bytes.len() as u64);
        out.extend_from_slice(&bytes);
    }
    anyhow::ensure!(!out.is_empty(), "Music video audio stream was empty");
    Ok(out)
}

struct DecodedAudioSource {
    decoder: SymphoniaDecoder,
    pending: std::vec::IntoIter<f32>,
    volume: Box<dyn VolumeGetter + Send>,
    played_samples: Arc<AtomicU64>,
    finished: Arc<AtomicBool>,
}

impl DecodedAudioSource {
    fn new(
        bytes: Arc<Vec<u8>>,
        start_ms: u64,
        volume: Box<dyn VolumeGetter + Send>,
        played_samples: Arc<AtomicU64>,
        finished: Arc<AtomicBool>,
    ) -> Result<(Self, u64)> {
        let mut hint = Hint::new();
        hint.with_extension("mp4");
        let mut decoder =
            SymphoniaDecoder::new(Cursor::new(bytes.as_ref().clone()), hint).context("decode")?;
        let mut pending_samples: Vec<f32> = Vec::new();
        let actual_ms = if start_ms > 0 {
            let sought = decoder
                .seek(u32::try_from(start_ms).unwrap_or(u32::MAX))
                .ok()
                .map(u64::from);
            match sought {
                Some(ms) if ms.abs_diff(start_ms) <= 1500 => ms,
                _ => {
                    // Fragmented DASH MP4s from googlevideo may not support container seek;
                    // fast-skip decoded packets in memory for exact positioning.
                    let base = match sought {
                        Some(ms) if ms <= start_ms => ms,
                        _ => {
                            let mut h = Hint::new();
                            h.with_extension("mp4");
                            decoder = SymphoniaDecoder::new(Cursor::new(bytes.as_ref().clone()), h)
                                .context("decode")?;
                            0
                        }
                    };
                    let skip_ms = start_ms.saturating_sub(base);
                    let to_skip =
                        (skip_ms * u64::from(SAMPLE_RATE) * u64::from(CHANNELS) / 1000) as usize;
                    let mut skipped = 0usize;
                    while skipped < to_skip {
                        match decoder.next_packet() {
                            Ok(Some((_, AudioPacket::Samples(samples)))) => {
                                let rem = to_skip - skipped;
                                if samples.len() <= rem {
                                    skipped += samples.len();
                                } else {
                                    pending_samples =
                                        samples[rem..].iter().map(|&s| s as f32).collect();
                                    skipped = to_skip;
                                }
                            }
                            Ok(Some(_)) => continue,
                            Ok(None) | Err(_) => break,
                        }
                    }
                    base + (skipped as u64) * 1000 / (u64::from(SAMPLE_RATE) * u64::from(CHANNELS))
                }
            }
        } else {
            0
        };
        Ok((
            Self {
                decoder,
                pending: pending_samples.into_iter(),
                volume,
                played_samples,
                finished,
            },
            actual_ms,
        ))
    }
}

impl Iterator for DecodedAudioSource {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        loop {
            if let Some(sample) = self.pending.next() {
                self.played_samples.fetch_add(1, Ordering::Relaxed);
                let gain = self.volume.attenuation_factor() as f32;
                return Some(sample * gain);
            }
            match self.decoder.next_packet() {
                Ok(Some((_, AudioPacket::Samples(samples)))) => {
                    if samples.is_empty() {
                        continue;
                    }
                    let converted: Vec<f32> = samples.into_iter().map(|s| s as f32).collect();
                    self.pending = converted.into_iter();
                }
                Ok(Some(_)) => continue,
                Ok(None) | Err(_) => {
                    self.finished.store(true, Ordering::Release);
                    return None;
                }
            }
        }
    }
}

impl Source for DecodedAudioSource {
    fn current_span_len(&self) -> Option<usize> {
        None
    }

    fn channels(&self) -> u16 {
        CHANNELS
    }

    fn sample_rate(&self) -> u32 {
        SAMPLE_RATE
    }

    fn total_duration(&self) -> Option<Duration> {
        None
    }
}

pub struct PlayRequest {
    pub video_id: String,
    pub bytes: Arc<Vec<u8>>,
    pub start_ms: u64,
    pub duration_ms: u64,
    pub playing: bool,
    pub buffer: AudioBuffer,
    pub app: tauri::AppHandle,
}

enum Command {
    Play(Box<PlayRequest>),
    SetPlaying(bool),
    Seek(u64),
    Stop,
}

#[derive(Clone)]
struct ActiveTrack {
    video_id: String,
    bytes: Arc<Vec<u8>>,
    base_ms: u64,
    duration_ms: u64,
    playing: bool,
    played_samples: Arc<AtomicU64>,
    finished: Arc<AtomicBool>,
    buffer: AudioBuffer,
    app: tauri::AppHandle,
}

impl ActiveTrack {
    fn position_ms(&self) -> u64 {
        let samples = self.played_samples.load(Ordering::Relaxed);
        let elapsed_ms = samples * 1000 / (u64::from(SAMPLE_RATE) * u64::from(CHANNELS));
        let pos = self.base_ms.saturating_add(elapsed_ms);
        if self.duration_ms > 0 {
            pos.min(self.duration_ms)
        } else {
            pos
        }
    }

    fn emit_state(&self) {
        let _ = self.app.emit(
            "lyssna",
            json!({
                "type": "video_audio",
                "video_id": self.video_id,
                "playing": self.playing,
                "position_ms": self.position_ms(),
                "duration_ms": self.duration_ms,
                "observed_at": crate::desktop::now_ms(),
            }),
        );
    }
}

pub struct VideoAudioPlayer {
    tx: Mutex<Option<mpsc::Sender<Command>>>,
    active_video: Arc<Mutex<Option<String>>>,
}

impl Default for VideoAudioPlayer {
    fn default() -> Self {
        Self {
            tx: Mutex::new(None),
            active_video: Arc::new(Mutex::new(None)),
        }
    }
}

impl VideoAudioPlayer {
    pub fn is_active(&self) -> bool {
        self.active_video
            .lock()
            .ok()
            .is_some_and(|slot| slot.is_some())
    }

    fn sender(&self) -> mpsc::Sender<Command> {
        let mut guard = self.tx.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(tx) = guard.as_ref() {
            return tx.clone();
        }
        let (tx, rx) = mpsc::channel();
        let active_flag = self.active_video.clone();
        thread::Builder::new()
            .name("video-audio".into())
            .spawn(move || run_loop(rx, active_flag))
            .ok();
        *guard = Some(tx.clone());
        tx
    }

    pub fn play(&self, request: PlayRequest) {
        let _ = self.sender().send(Command::Play(Box::new(request)));
    }

    pub fn set_playing(&self, playing: bool) {
        if let Ok(guard) = self.tx.lock()
            && let Some(tx) = guard.as_ref()
        {
            let _ = tx.send(Command::SetPlaying(playing));
        }
    }

    pub fn seek(&self, position_ms: u64) {
        if let Ok(guard) = self.tx.lock()
            && let Some(tx) = guard.as_ref()
        {
            let _ = tx.send(Command::Seek(position_ms));
        }
    }

    pub fn stop(&self) {
        if let Ok(mut slot) = self.active_video.lock() {
            *slot = None;
        }
        if let Ok(guard) = self.tx.lock()
            && let Some(tx) = guard.as_ref()
        {
            let _ = tx.send(Command::Stop);
        }
    }
}

fn open_and_start(
    track: &mut ActiveTrack,
    start_ms: u64,
    stream: &mut Option<(OutputStream, u64)>,
    sink: &mut Option<rodio::Sink>,
) -> Result<()> {
    if let Some(old) = sink.take() {
        old.stop();
    }
    let applied = stream.as_ref().map(|(_, rev)| *rev);
    if let Some(opened) = track.buffer.output_choice().open(applied)? {
        *stream = Some(opened);
    }
    let Some((opened, _)) = stream.as_ref() else {
        anyhow::bail!("No audio output");
    };
    let played_samples = Arc::new(AtomicU64::new(0));
    let finished = Arc::new(AtomicBool::new(false));
    let (source, actual_ms) = DecodedAudioSource::new(
        track.bytes.clone(),
        start_ms,
        track.buffer.volume_getter(),
        played_samples.clone(),
        finished.clone(),
    )?;
    let started = rodio::Sink::connect_new(opened.mixer());
    if !track.playing {
        started.pause();
    }
    started.append(source);
    track.base_ms = actual_ms;
    track.played_samples = played_samples;
    track.finished = finished;
    *sink = Some(started);
    Ok(())
}

fn run_loop(rx: mpsc::Receiver<Command>, active_video: Arc<Mutex<Option<String>>>) {
    let mut stream: Option<(OutputStream, u64)> = None;
    let mut sink: Option<rodio::Sink> = None;
    let mut active: Option<ActiveTrack> = None;

    loop {
        let timeout = if active.as_ref().is_some_and(|t| t.playing) {
            Duration::from_millis(250)
        } else {
            Duration::from_secs(60)
        };
        match rx.recv_timeout(timeout) {
            Ok(Command::Play(req)) => {
                let PlayRequest {
                    video_id,
                    bytes,
                    start_ms,
                    duration_ms,
                    playing,
                    buffer,
                    app,
                } = *req;
                let mut track = ActiveTrack {
                    video_id: video_id.clone(),
                    bytes,
                    base_ms: start_ms,
                    duration_ms,
                    playing,
                    played_samples: Arc::new(AtomicU64::new(0)),
                    finished: Arc::new(AtomicBool::new(false)),
                    buffer,
                    app,
                };
                if open_and_start(&mut track, start_ms, &mut stream, &mut sink).is_ok() {
                    if let Ok(mut slot) = active_video.lock() {
                        *slot = Some(video_id);
                    }
                    track.emit_state();
                    active = Some(track);
                } else {
                    if let Ok(mut slot) = active_video.lock() {
                        *slot = None;
                    }
                    active = None;
                }
            }
            Ok(Command::SetPlaying(playing)) => {
                if let Some(ref mut track) = active {
                    track.playing = playing;
                    if let Some(s) = sink.as_ref() {
                        if playing {
                            s.play();
                        } else {
                            s.pause();
                        }
                    }
                    track.emit_state();
                }
            }
            Ok(Command::Seek(position_ms)) => {
                if let Some(ref mut track) = active
                    && open_and_start(track, position_ms, &mut stream, &mut sink).is_ok()
                {
                    track.emit_state();
                }
            }
            Ok(Command::Stop) => {
                if let Some(old) = sink.take() {
                    old.stop();
                }
                if let Ok(mut slot) = active_video.lock() {
                    *slot = None;
                }
                if let Some(old) = active.take() {
                    old.buffer.set_temporary_volume(None);
                    let _ = old
                        .app
                        .emit("lyssna", json!({ "type": "video_audio_stopped" }));
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if let Some(ref mut track) = active {
                    // Reopen if the user switched audio outputs in Settings.
                    let applied = stream.as_ref().map(|(_, rev)| *rev);
                    if let Ok(Some(opened)) = track.buffer.output_choice().open(applied) {
                        let pos = track.position_ms();
                        stream = Some(opened);
                        let _ = open_and_start(track, pos, &mut stream, &mut sink);
                    }
                    let done = track.finished.load(Ordering::Acquire)
                        && sink.as_ref().is_none_or(rodio::Sink::empty);
                    if done {
                        let ended_app = track.app.clone();
                        let ended_id = track.video_id.clone();
                        track.buffer.set_temporary_volume(None);
                        if let Some(old) = sink.take() {
                            old.stop();
                        }
                        if let Ok(mut slot) = active_video.lock() {
                            *slot = None;
                        }
                        active = None;
                        let _ = ended_app.emit(
                            "lyssna",
                            json!({ "type": "video_audio_ended", "video_id": ended_id }),
                        );
                    } else if track.playing {
                        track.emit_state();
                    }
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
}
