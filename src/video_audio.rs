//! Plays a YouTube music video's own `audio/mp4` stream natively through
//! Lyssna's configured WASAPI/CoreAudio output device at Lyssna's volume.

use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Cursor, Write},
    net::{TcpListener, TcpStream},
    sync::{
        Arc, Condvar, Mutex, OnceLock, PoisonError,
        atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};

use anyhow::{Context, Result};
use librespot_playback::{
    SAMPLE_RATE,
    config::VolumeCtrl,
    decoder::{AudioDecoder, AudioPacket, SymphoniaDecoder},
    mixer::mappings::MappedCtrl,
};
const CHANNELS: u16 = 2;

// Spotify's mixer can lag Lyssna's slider while Spotify sits paused under a
// video, so the video follows Lyssna's own volume instead.
static GAIN: AtomicU64 = AtomicU64::new(0x3FF0_0000_0000_0000);

/// Sets the music video's volume, in percent, on the same curve as songs.
pub fn set_volume(percent: u8) {
    let raw = (u32::from(percent.min(100)) * u32::from(u16::MAX) / 100) as u16;
    GAIN.store(
        VolumeCtrl::default().to_mapped(raw).to_bits(),
        Ordering::Relaxed,
    );
}

fn gain() -> f32 {
    f64::from_bits(GAIN.load(Ordering::Relaxed)) as f32
}
use rodio::Source;
use serde_json::{Value, json};
use symphonia::core::probe::Hint;
use tauri::Emitter;

use crate::{audio::AudioBuffer, audio_output::OutputStream};

const CHUNK_BYTES: u64 = 2 * 1024 * 1024;
const DOWNLOAD_CHUNK_BYTES: u64 = 1024 * 1024;
const DOWNLOAD_WORKERS: usize = 4;
const MAX_AUDIO_BYTES: u64 = 48 * 1024 * 1024;
const MAX_CACHED_VIDEOS: usize = 3;

type CachedAudio = (String, Arc<Vec<u8>>, u64);

/// Most a video is raised or lowered to match the song.
const MAX_LEVEL_DB: f64 = 12.0;

/// Integrated loudness (LUFS) and sample peak of each video measured so far.
fn measured() -> &'static Mutex<HashMap<String, (f64, f64)>> {
    static MEASURED: OnceLock<Mutex<HashMap<String, (f64, f64)>>> = OnceLock::new();
    MEASURED.get_or_init(Default::default)
}

fn measure(bytes: &[u8]) -> Result<(f64, f64)> {
    let mut hint = Hint::new();
    hint.with_extension("mp4");
    let mut decoder = SymphoniaDecoder::new(Cursor::new(bytes.to_vec()), hint).context("decode")?;
    let mut meter = ebur128::EbuR128::new(u32::from(CHANNELS), SAMPLE_RATE, ebur128::Mode::I)?;
    let mut frames = Vec::new();
    let mut peak = 0f64;
    while let Ok(Some((_, packet))) = decoder.next_packet() {
        if let AudioPacket::Samples(samples) = packet {
            frames.clear();
            frames.extend(samples.iter().map(|&sample| {
                peak = peak.max(sample.abs());
                sample as f32
            }));
            meter.add_frames_f32(&frames)?;
        }
    }
    let lufs = meter.loudness_global()?;
    anyhow::ensure!(lufs.is_finite(), "silent");
    Ok((lufs, peak))
}

/// Linear gain that brings a video at `lufs` to the song's `target`, never
/// pushing its peaks past full scale.
fn level(target: f64, lufs: f64, peak: f64) -> f32 {
    let headroom = if peak > 0.0 {
        -20.0 * peak.log10()
    } else {
        0.0
    };
    let db = (target - lufs)
        .clamp(-MAX_LEVEL_DB, MAX_LEVEL_DB)
        .min(headroom.max(0.0));
    10f64.powf(db / 20.0) as f32
}

/// Sets `gain` so the video plays as loud as the Spotify song it stands in
/// for, measuring the video in the background the first time.
fn match_level(video_id: &str, bytes: Arc<Vec<u8>>, target: Option<f64>, gain: Arc<AtomicU32>) {
    let Some(target) = target else {
        return;
    };
    let known = measured()
        .lock()
        .ok()
        .and_then(|cache| cache.get(video_id).copied());
    if let Some((lufs, peak)) = known {
        gain.store(level(target, lufs, peak).to_bits(), Ordering::Relaxed);
        return;
    }
    let video_id = video_id.to_owned();
    thread::spawn(move || match measure(&bytes) {
        Ok((lufs, peak)) => {
            if let Ok(mut cache) = measured().lock() {
                if cache.len() >= 50 {
                    cache.clear();
                }
                cache.insert(video_id, (lufs, peak));
            }
            let applied = level(target, lufs, peak);
            crate::native::diagnostic(&format!(
                "video audio level: video {lufs:.1} LUFS, song {target:.1} LUFS, gain {:.1} dB",
                20.0 * f64::from(applied).log10()
            ));
            gain.store(applied.to_bits(), Ordering::Relaxed);
        }
        Err(error) => log::warn!("Could not measure a music video's loudness: {error:#}"),
    });
}

fn audio_cache() -> &'static Mutex<Vec<CachedAudio>> {
    static CACHE: OnceLock<Mutex<Vec<CachedAudio>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(Vec::new()))
}

fn cached(video_id: &str) -> Option<(Arc<Vec<u8>>, u64)> {
    audio_cache()
        .lock()
        .ok()?
        .iter()
        .find(|(id, _, _)| id == video_id)
        .map(|(_, bytes, dur)| (bytes.clone(), *dur))
}

type Fetched = std::result::Result<(Arc<Vec<u8>>, u64), String>;
type InFlight = Arc<(Mutex<Option<Fetched>>, Condvar)>;

fn in_flight() -> &'static Mutex<HashMap<String, InFlight>> {
    static PENDING: OnceLock<Mutex<HashMap<String, InFlight>>> = OnceLock::new();
    PENDING.get_or_init(Default::default)
}

/// Fetches a video's audio once: a caller that arrives while the prewarm is
/// still downloading waits for it instead of starting a second download.
fn fetch_once(
    video_id: &str,
    fetch: impl FnOnce() -> Result<(Vec<u8>, u64)>,
) -> Result<(Arc<Vec<u8>>, u64)> {
    if let Some(hit) = cached(video_id) {
        return Ok(hit);
    }
    let (slot, leader) = {
        let mut pending = in_flight().lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(cached) = cached(video_id) {
            return Ok(cached);
        }
        match pending.get(video_id) {
            Some(slot) => (slot.clone(), false),
            None => {
                let slot = InFlight::default();
                pending.insert(video_id.to_owned(), slot.clone());
                (slot, true)
            }
        }
    };
    if !leader {
        let (result, ready) = &*slot;
        let mut result = result.lock().unwrap_or_else(PoisonError::into_inner);
        while result.is_none() {
            result = ready.wait(result).unwrap_or_else(PoisonError::into_inner);
        }
        return result
            .clone()
            .expect("checked above")
            .map_err(anyhow::Error::msg);
    }
    let fetched = fetch().map(|(bytes, dur)| (Arc::new(bytes), dur));
    if let Ok((bytes, dur)) = &fetched
        && let Ok(mut cache) = audio_cache().lock()
    {
        cache.retain(|(id, _, _)| id != video_id);
        if cache.len() >= MAX_CACHED_VIDEOS {
            cache.remove(0);
        }
        cache.push((video_id.to_owned(), bytes.clone(), *dur));
    }
    let (result, ready) = &*slot;
    *result.lock().unwrap_or_else(PoisonError::into_inner) = Some(
        fetched
            .as_ref()
            .map(|(bytes, dur)| (bytes.clone(), *dur))
            .map_err(|error| format!("{error:#}")),
    );
    ready.notify_all();
    in_flight()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .remove(video_id);
    fetched
}

pub fn cached_or_download(video_id: &str) -> Result<(Arc<Vec<u8>>, u64)> {
    fetch_once(video_id, || {
        let meta = resolve_youtube_audio(video_id).context("Music video audio unavailable")?;
        Ok((download_audio_bytes(&meta)?, meta.duration_ms))
    })
}

pub fn prewarm(video_id: String) {
    if cached(&video_id).is_some() {
        return;
    }
    thread::spawn(move || {
        let _ = cached_or_download(&video_id);
    });
}

pub struct VideoAudioMeta {
    pub url: String,
    pub user_agent: String,
    pub duration_ms: u64,
    pub content_length: u64,
}

pub enum AudioResolve {
    Ready(VideoAudioMeta),
    AgeRestricted,
    Unavailable,
}

fn is_googlevideo_https(url: &str) -> bool {
    if !url.starts_with("https://") || url.contains("ump=1") {
        return false;
    }
    reqwest::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_owned))
        .is_some_and(|h| h == "googlevideo.com" || h.ends_with(".googlevideo.com"))
}

struct SignedVideoEntry {
    url: String,
    user_agent: String,
}

fn signed_video_cache() -> &'static Mutex<HashMap<String, SignedVideoEntry>> {
    static CACHE: OnceLock<Mutex<HashMap<String, SignedVideoEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn signed_video_proxy_port() -> u16 {
    static PORT: OnceLock<u16> = OnceLock::new();
    *PORT.get_or_init(|| {
        let listener = TcpListener::bind("127.0.0.1:0").expect("video proxy bind");
        let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
        thread::Builder::new()
            .name("signed-video-proxy".into())
            .spawn(move || {
                for stream in listener.incoming().flatten() {
                    thread::spawn(move || serve_signed_video(stream));
                }
            })
            .ok();
        port
    })
}

fn stream_http_client() -> &'static reqwest::blocking::Client {
    static CLIENT: OnceLock<reqwest::blocking::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::blocking::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .build()
            .expect("signed video stream client")
    })
}

fn parse_range(header: Option<&str>) -> (u64, Option<u64>, bool) {
    let Some(raw) = header else {
        return (0, None, false);
    };
    let Some(spec) = raw
        .trim()
        .strip_prefix("bytes=")
        .or_else(|| raw.trim().strip_prefix("BYTES="))
    else {
        return (0, None, false);
    };
    let first = spec.split(',').next().unwrap_or("").trim();
    let Some((start_s, end_s)) = first.split_once('-') else {
        return (0, None, false);
    };
    let Ok(start) = start_s.trim().parse::<u64>() else {
        return (0, None, false);
    };
    let end = if end_s.trim().is_empty() {
        None
    } else {
        end_s.trim().parse::<u64>().ok()
    };
    (start, end, true)
}

fn parse_content_range(header: &str) -> Option<(u64, u64, u64)> {
    let rest = header.trim().strip_prefix("bytes ")?;
    let (range_part, total_part) = rest.split_once('/')?;
    let (start_s, end_s) = range_part.split_once('-')?;
    Some((
        start_s.trim().parse().ok()?,
        end_s.trim().parse().ok()?,
        total_part.trim().parse().ok()?,
    ))
}

fn serve_signed_video(mut stream: TcpStream) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let Ok(reader_stream) = stream.try_clone() else {
        return;
    };
    let mut reader = BufReader::new(reader_stream);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line).is_err() {
        return;
    }
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("");
    let video_id = path.trim_start_matches('/').split('?').next().unwrap_or("");
    let mut range_header: Option<String> = None;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':')
            && k.trim().eq_ignore_ascii_case("range")
        {
            range_header = Some(v.trim().to_owned());
        }
    }
    if method == "OPTIONS" {
        let _ = write!(
            stream,
            "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range\r\nConnection: close\r\n\r\n"
        );
        return;
    }
    let entry = signed_video_cache().lock().ok().and_then(|c| {
        c.get(video_id)
            .map(|e| (e.url.clone(), e.user_agent.clone()))
    });
    let Some((url, ua)) = entry else {
        let _ = write!(
            stream,
            "HTTP/1.1 404 Not Found\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
        return;
    };
    let (req_start, req_end, has_range) = parse_range(range_header.as_deref());
    let first_end = req_end.map_or_else(
        || req_start.saturating_add(CHUNK_BYTES - 1),
        |e| e.min(req_start.saturating_add(CHUNK_BYTES - 1)),
    );
    let client = stream_http_client();
    let Ok(mut first_resp) = client
        .get(&url)
        .header("User-Agent", &ua)
        .header("Range", format!("bytes={req_start}-{first_end}"))
        .send()
    else {
        let _ = write!(
            stream,
            "HTTP/1.1 502 Bad Gateway\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
        return;
    };
    if !first_resp.status().is_success() {
        let _ = write!(
            stream,
            "HTTP/1.1 502 Bad Gateway\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
        return;
    }
    let content_type = first_resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("video/mp4")
        .to_owned();
    let parsed_cr = first_resp
        .headers()
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(parse_content_range);
    let (chunk_end, total_size) = match parsed_cr {
        Some((_, end, total)) => (end, total),
        None => match first_resp
            .headers()
            .get(reqwest::header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u64>().ok())
        {
            Some(len) if len > 0 => (req_start + len - 1, req_start + len),
            _ => return,
        },
    };
    if total_size == 0 || req_start >= total_size {
        let _ = write!(
            stream,
            "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{total_size}\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
        return;
    }
    let final_end = req_end.map_or(total_size - 1, |e| e.min(total_size - 1));
    if final_end < req_start {
        return;
    }
    let response_len = final_end - req_start + 1;
    let head = if has_range {
        format!(
            "HTTP/1.1 206 Partial Content\r\nContent-Type: {content_type}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {response_len}\r\nContent-Range: bytes {req_start}-{final_end}/{total_size}\r\nConnection: close\r\n\r\n"
        )
    } else {
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {response_len}\r\nConnection: close\r\n\r\n"
        )
    };
    if stream.write_all(head.as_bytes()).is_err() || method == "HEAD" {
        return;
    }
    if std::io::copy(&mut first_resp, &mut stream).is_err() {
        return;
    }
    let mut offset = chunk_end.saturating_add(1);
    while offset <= final_end {
        let next_end = offset.saturating_add(CHUNK_BYTES - 1).min(final_end);
        let Ok(mut resp) = client
            .get(&url)
            .header("User-Agent", &ua)
            .header("Range", format!("bytes={offset}-{next_end}"))
            .send()
        else {
            break;
        };
        if !resp.status().is_success() || std::io::copy(&mut resp, &mut stream).is_err() {
            break;
        }
        offset = next_end.saturating_add(1);
    }
}

/// Resolves an age-restricted video's audio & video streams via the user's own
/// signed-in YouTube Music WebView session.
pub fn resolve_signed_streams(
    bridge: &crate::providers::ytm::YtmBridge,
    video_id: &str,
) -> Option<(Option<VideoAudioMeta>, Option<String>, u64)> {
    if !bridge.is_ready() {
        return None;
    }
    let data = bridge
        .rpc(
            "getSignedStreams",
            json!({ "videoId": video_id }),
            Duration::from_secs(8),
        )
        .ok()?;
    if data.is_null() {
        return None;
    }
    let duration_ms = data.get("durationMs").and_then(Value::as_u64).unwrap_or(0);
    let ua = data
        .get("userAgent")
        .and_then(Value::as_str)
        .unwrap_or("Mozilla/5.0")
        .to_owned();
    let audio_meta = data
        .get("audioUrl")
        .and_then(Value::as_str)
        .filter(|u| is_googlevideo_https(u))
        .and_then(|u| {
            let len = data.get("audioLength").and_then(Value::as_u64).unwrap_or(0);
            (len > 0 && len <= MAX_AUDIO_BYTES).then(|| VideoAudioMeta {
                url: u.to_owned(),
                user_agent: ua.clone(),
                duration_ms,
                content_length: len,
            })
        });
    let video_proxy_url = data
        .get("videoUrl")
        .and_then(Value::as_str)
        .filter(|u| is_googlevideo_https(u))
        .map(|u| {
            if let Ok(mut cache) = signed_video_cache().lock() {
                if cache.len() >= 8 {
                    cache.clear();
                }
                cache.insert(
                    video_id.to_owned(),
                    SignedVideoEntry {
                        url: u.to_owned(),
                        user_agent: ua.clone(),
                    },
                );
            }
            let port = signed_video_proxy_port();
            format!("http://127.0.0.1:{port}/{video_id}")
        });
    if audio_meta.is_none() && video_proxy_url.is_none() {
        return None;
    }
    Some((audio_meta, video_proxy_url, duration_ms))
}

pub fn prewarm_meta(video_id: String, meta: VideoAudioMeta) {
    if cached(&video_id).is_some() {
        return;
    }
    thread::spawn(move || {
        let _ = fetch_once(&video_id, || {
            Ok((download_audio_bytes(&meta)?, meta.duration_ms))
        });
    });
}

pub fn cached_or_download_with_bridge(
    video_id: &str,
    bridge: Option<&crate::providers::ytm::YtmBridge>,
) -> Result<(Arc<Vec<u8>>, u64)> {
    fetch_once(video_id, || {
        let meta = match resolve_youtube_audio_status(video_id) {
            AudioResolve::Ready(meta) => meta,
            AudioResolve::AgeRestricted | AudioResolve::Unavailable => bridge
                .and_then(|b| resolve_signed_streams(b, video_id))
                .and_then(|(audio, _, _)| audio)
                .context("Music video audio unavailable")?,
        };
        Ok((download_audio_bytes(&meta)?, meta.duration_ms))
    })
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
pub fn resolve_youtube_audio_status(video_id: &str) -> AudioResolve {
    let Ok(client) = crate::auth::http_client() else {
        return AudioResolve::Unavailable;
    };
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
    let mut saw_age_restricted = false;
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
        let status = json_body
            .pointer("/playabilityStatus/status")
            .and_then(Value::as_str)
            .unwrap_or("");
        let reason = json_body
            .pointer("/playabilityStatus/reason")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_lowercase();
        if status == "LOGIN_REQUIRED"
            || reason.contains("age")
            || reason.contains("sign in to confirm")
        {
            saw_age_restricted = true;
            continue;
        }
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
            return AudioResolve::Ready(VideoAudioMeta {
                url,
                user_agent: ua.to_owned(),
                duration_ms,
                content_length,
            });
        }
    }
    if saw_age_restricted {
        AudioResolve::AgeRestricted
    } else {
        AudioResolve::Unavailable
    }
}

pub fn resolve_youtube_audio(video_id: &str) -> Option<VideoAudioMeta> {
    match resolve_youtube_audio_status(video_id) {
        AudioResolve::Ready(meta) => Some(meta),
        _ => None,
    }
}

/// Downloads a direct `googlevideo.com` audio stream in bounded ranges
/// (googlevideo rejects unbounded `bytes=0-` requests with 403), several at a
/// time, since each connection is paced well below the line's speed.
pub fn download_audio_bytes(meta: &VideoAudioMeta) -> Result<Vec<u8>> {
    let client = crate::auth::http_client()?;
    let total = meta.content_length;
    anyhow::ensure!(total > 0, "Music video audio stream was empty");
    let ranges = (0..total)
        .step_by(DOWNLOAD_CHUNK_BYTES as usize)
        .map(|start| {
            (
                start,
                start
                    .saturating_add(DOWNLOAD_CHUNK_BYTES - 1)
                    .min(total - 1),
            )
        })
        .collect::<Vec<_>>();
    let fetch = |(start, end): (u64, u64)| -> Result<Vec<u8>> {
        let resp = client
            .get(&meta.url)
            .header("User-Agent", &meta.user_agent)
            .header("Range", format!("bytes={start}-{end}"))
            .send()
            .context("Failed to fetch music video audio chunk")?;
        anyhow::ensure!(
            resp.status().is_success(),
            "Music video audio chunk returned {}",
            resp.status()
        );
        Ok(resp
            .bytes()
            .context("Failed reading music video audio")?
            .to_vec())
    };
    let next = AtomicUsize::new(0);
    let parts = Mutex::new(
        (0..ranges.len())
            .map(|_| None)
            .collect::<Vec<Option<Result<Vec<u8>>>>>(),
    );
    thread::scope(|scope| {
        for _ in 0..DOWNLOAD_WORKERS.min(ranges.len()) {
            scope.spawn(|| {
                loop {
                    let index = next.fetch_add(1, Ordering::Relaxed);
                    let Some(&range) = ranges.get(index) else {
                        break;
                    };
                    let part = fetch(range);
                    let failed = part.is_err();
                    parts.lock().unwrap_or_else(PoisonError::into_inner)[index] = Some(part);
                    if failed {
                        next.store(ranges.len(), Ordering::Relaxed);
                    }
                }
            });
        }
    });
    let mut out = Vec::with_capacity(total as usize);
    for (part, (start, end)) in parts
        .into_inner()
        .unwrap_or_else(PoisonError::into_inner)
        .into_iter()
        .zip(&ranges)
    {
        let bytes = part.context("Music video audio download stopped early")??;
        // A short answer would leave a gap in the file, so fall back to
        // fetching the rest in order the way googlevideo expects.
        if bytes.len() as u64 != end - start + 1 {
            return download_from(meta, &client, out, *start);
        }
        out.extend_from_slice(&bytes);
    }
    Ok(out)
}

fn download_from(
    meta: &VideoAudioMeta,
    client: &reqwest::blocking::Client,
    mut out: Vec<u8>,
    mut offset: u64,
) -> Result<Vec<u8>> {
    let total = meta.content_length;
    while offset < total {
        let end = offset.saturating_add(CHUNK_BYTES - 1).min(total - 1);
        let resp = client
            .get(&meta.url)
            .header("User-Agent", &meta.user_agent)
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
    level: Arc<AtomicU32>,
    applied_level: f32,
    played_samples: Arc<AtomicU64>,
    finished: Arc<AtomicBool>,
}

impl DecodedAudioSource {
    fn new(
        bytes: Arc<Vec<u8>>,
        start_ms: u64,
        level: Arc<AtomicU32>,
        played_samples: Arc<AtomicU64>,
        finished: Arc<AtomicBool>,
    ) -> Result<(Self, u64)> {
        let mut hint = Hint::new();
        hint.with_extension("mp4");
        let mut decoder =
            SymphoniaDecoder::new(Cursor::new(bytes.as_ref().clone()), hint).context("decode")?;
        let mut pending_samples: Vec<f32> = Vec::new();
        let actual_ms = if start_ms > 0 {
            // Fast-skip decoded packets in memory for deterministic, sample-exact
            // seeking on fragmented DASH MP4s where container seek can stall.
            let to_skip = (start_ms * u64::from(SAMPLE_RATE) * u64::from(CHANNELS) / 1000) as usize;
            let mut skipped = 0usize;
            while skipped < to_skip {
                match decoder.next_packet() {
                    Ok(Some((_, AudioPacket::Samples(samples)))) => {
                        let rem = to_skip - skipped;
                        if samples.len() <= rem {
                            skipped += samples.len();
                        } else {
                            pending_samples = samples[rem..].iter().map(|&s| s as f32).collect();
                            skipped = to_skip;
                        }
                    }
                    Ok(Some(_)) => continue,
                    Ok(None) | Err(_) => break,
                }
            }
            (skipped as u64) * 1000 / (u64::from(SAMPLE_RATE) * u64::from(CHANNELS))
        } else {
            0
        };
        Ok((
            Self {
                decoder,
                pending: pending_samples.into_iter(),
                applied_level: f32::from_bits(level.load(Ordering::Relaxed)),
                level,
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
                // Eases to a new level over a few milliseconds, so the
                // change after measuring doesn't click.
                let level = f32::from_bits(self.level.load(Ordering::Relaxed));
                self.applied_level += (level - self.applied_level) * 0.0005;
                let gain = gain() * self.applied_level;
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
    /// Loudness of the Spotify song the video replaces, in LUFS, if known.
    pub target_lufs: Option<f64>,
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
    level: Arc<AtomicU32>,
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

    fn emit_state(&self, seeked: bool) {
        let _ = self.app.emit(
            "lyssna",
            json!({
                "type": "video_audio",
                "video_id": self.video_id,
                "playing": self.playing,
                "position_ms": self.position_ms(),
                "duration_ms": self.duration_ms,
                "observed_at": crate::desktop::now_ms(),
                "seeked": seeked,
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
        track.level.clone(),
        played_samples.clone(),
        finished.clone(),
    )?;
    if let Some(old) = sink.take() {
        old.stop();
    }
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
                    target_lufs,
                    buffer,
                    app,
                } = *req;
                let level = Arc::new(AtomicU32::new(1f32.to_bits()));
                match_level(&video_id, bytes.clone(), target_lufs, level.clone());
                let mut track = ActiveTrack {
                    video_id: video_id.clone(),
                    bytes,
                    base_ms: start_ms,
                    duration_ms,
                    playing,
                    played_samples: Arc::new(AtomicU64::new(0)),
                    finished: Arc::new(AtomicBool::new(false)),
                    level,
                    buffer,
                    app,
                };
                if open_and_start(&mut track, start_ms, &mut stream, &mut sink).is_ok() {
                    if let Ok(mut slot) = active_video.lock() {
                        *slot = Some(video_id);
                    }
                    track.emit_state(true);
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
                    track.emit_state(false);
                }
            }
            Ok(Command::Seek(position_ms)) => {
                if let Some(ref mut track) = active
                    && open_and_start(track, position_ms, &mut stream, &mut sink).is_ok()
                {
                    track.emit_state(true);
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
                        track.emit_state(false);
                    }
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{gain, level, set_volume};

    #[test]
    fn video_volume_follows_lyssna_slider() {
        set_volume(0);
        assert_eq!(gain(), 0.0);
        set_volume(35);
        let quiet = gain();
        assert!(quiet > 0.0 && quiet < 0.5);
        set_volume(100);
        assert!((gain() - 1.0).abs() < 1e-6);
    }

    fn db(gain: f32) -> f64 {
        (20.0 * f64::from(gain).log10() * 10.0).round() / 10.0
    }

    #[test]
    fn video_matches_the_songs_loudness() {
        assert_eq!(db(level(-9.0, -6.0, 1.0)), -3.0);
        assert_eq!(db(level(-9.0, -13.0, 0.5)), 4.0);
    }

    #[test]
    fn boost_stops_at_full_scale_and_cuts_are_capped() {
        assert_eq!(db(level(-6.0, -14.0, 0.708)), 3.0);
        assert_eq!(db(level(-30.0, -5.0, 1.0)), -12.0);
    }
}
