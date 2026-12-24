//! Spotify Wrapped, read from the same feed Spotify's phone app shows it from.
//!
//! The stories are server-driven layouts whose templates change every year, so
//! instead of decoding one year's schema this reads what every year shares:
//! styled text (with `$1` values filled in), animation numbers, songs and
//! pictures, in the order Spotify lays them out.

use anyhow::{Context, Result};
use librespot_core::Session;
use reqwest::Method;
use serde::Serialize;

const ELIGIBLE: &str = "/campaigns-service/v1/campaigns/wrapped/consumer/eligible";
const FEED: &str = "/watch-feed-view/v1/feed";
const LAYOUT: &str = "type.googleapis.com/spotify.wrapped.v1.WrappedLayout";

#[path = "wrapped_scene.rs"]
mod scene;
pub use scene::{ArtistCard, Pack, Scene};

type Fields<'a> = Vec<(u64, Value<'a>)>;

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Wrapped {
    pub stories: Vec<Story>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Story {
    pub id: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub number: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub texture: Option<String>,
    /// The song the story plays; stories sharing a group keep it playing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio: Option<Song>,
    /// The story's sound when it is no song of its own.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio_group: Option<String>,
    pub lines: Vec<Line>,
    pub facts: Vec<Fact>,
    pub songs: Vec<Song>,
    pub pictures: Vec<Picture>,
    /// Tags Spotify shows one at a time as a number counts up.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tiers: Vec<Line>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quiz: Option<Quiz>,
    /// An artist's video message, by its video source.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video: Option<Video>,
    /// A playlist the story offers to add to Your Library.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub save: Option<Save>,
    /// A Listening Place.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scene: Option<Scene>,
    /// What an artist cards story draws around its cards.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pack: Option<Pack>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub cards: Vec<ArtistCard>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Video {
    pub id: String,
    pub ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Save {
    pub uri: String,
    pub label: String,
    pub done: String,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Quiz {
    pub choices: Vec<Choice>,
    /// Unknown when Spotify leaves the right answer to the app.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub answer: Option<usize>,
    pub right: Vec<Line>,
    pub wrong: Vec<Line>,
    /// Shown once the listener has answered.
    pub reveal: Vec<Line>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before: Option<u64>,
    /// Plays once the listener has answered.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reveal_song: Option<Song>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Choice {
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uri: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Line {
    pub text: String,
    /// Spotify's font step: smaller is bigger, 3 being a headline.
    pub size: u64,
    /// The panel Spotify draws behind the words, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub boxed: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub colour: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Fact {
    pub name: String,
    pub value: f64,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Song {
    pub uri: String,
    pub title: String,
    pub artists: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    /// The clip the story plays while it shows.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Picture {
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alt: Option<String>,
}

pub async fn load(session: &Session) -> Result<Wrapped> {
    let eligible = session
        .spclient()
        .request(&Method::GET, ELIGIBLE, None, None)
        .await
        .context("Spotify didn't answer about Wrapped")?;
    if !is_eligible(&eligible) {
        return Ok(Wrapped::default());
    }
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert("content-type", "application/protobuf".parse()?);
    headers.insert("accept", "application/protobuf".parse()?);
    let body = feed_request();
    let reply = session
        .spclient()
        .request(&Method::POST, FEED, Some(headers), Some(&body))
        .await
        .context("Spotify didn't send your Wrapped")?;
    Ok(parse_feed(&reply))
}

const PREVIEWS: &str = "https://p.scdn.co/mp3-preview/";
const PREVIEW_LIMIT: u64 = 3 * 1024 * 1024;

static CLIP_STARTS: std::sync::Mutex<Option<std::collections::HashMap<String, Option<u32>>>> =
    std::sync::Mutex::new(None);

pub fn is_preview(url: &str) -> bool {
    url.strip_prefix(PREVIEWS).is_some_and(|id| {
        !id.is_empty() && id.len() <= 80 && id.bytes().all(|byte| byte.is_ascii_alphanumeric())
    })
}

/// A story's own sound: a preview, or one made for the campaign.
pub fn is_story_sound(url: &str) -> bool {
    is_preview(url)
        || url
            .strip_prefix("https://campaigns-service.spotifycdn.com/wrapped-")
            .and_then(|rest| rest.split_once("/tracks/"))
            .is_some_and(|(year, name)| {
                year.len() == 4
                    && year.bytes().all(|byte| byte.is_ascii_digit())
                    && name.strip_suffix(".mp3").is_some_and(|name| {
                        !name.is_empty()
                            && name
                                .bytes()
                                .all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte))
                    })
            })
}

pub fn story_sound(url: &str) -> Result<String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use std::io::Read;
    anyhow::ensure!(is_story_sound(url), "Not a Wrapped sound");
    let mut bytes = Vec::new();
    crate::auth::http_client()?
        .get(url)
        .send()?
        .error_for_status()?
        .take(PREVIEW_LIMIT)
        .read_to_end(&mut bytes)?;
    Ok(format!("data:audio/mpeg;base64,{}", STANDARD.encode(bytes)))
}

const SCENE_LIMIT: u64 = 48 * 1024 * 1024;

/// A Listening Place's video when Spotify links the file itself.
pub fn scene_clip(url: &str) -> Result<String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use std::io::Read;
    anyhow::ensure!(is_spotify_image(url), "Not a Spotify video");
    let mut bytes = Vec::new();
    crate::auth::http_client()?
        .get(url)
        .send()?
        .error_for_status()?
        .take(SCENE_LIMIT)
        .read_to_end(&mut bytes)?;
    anyhow::ensure!(bytes.get(4..8) == Some(b"ftyp"), "Not an MP4 video");
    Ok(format!("data:video/mp4;base64,{}", STANDARD.encode(bytes)))
}

/// Where the clip a story plays starts in its song, so Lyssna can play the
/// song itself from the same moment. None when the two can't be lined up.
pub fn clip_start(session: &Session, uri: &str, preview: &str) -> Result<Option<u32>> {
    anyhow::ensure!(is_preview(preview), "Not a Spotify preview");
    let key = format!("{uri} {preview}");
    // Lining up needs the song's audio key. While Spotify refuses keys for
    // coming too fast, every further request prolongs it, so the story plays
    // its song from the top instead.
    let throttled = librespot_playback::player::keys_throttled();
    if let Some(found) = CLIP_STARTS.lock().ok().and_then(|mut cache| {
        cache
            .get_or_insert_with(saved_clip_starts)
            .get(&key)
            .copied()
    }) {
        return Ok(found);
    }
    anyhow::ensure!(!throttled, "Spotify is limiting audio keys");
    use std::io::Read;
    let mut clip = Vec::new();
    crate::auth::http_client()?
        .get(preview)
        .send()?
        .error_for_status()?
        .take(PREVIEW_LIMIT)
        .read_to_end(&mut clip)?;
    // Only a finished alignment is kept: a throttled or refused audio key
    // fails this run, and the next may succeed.
    let start = match crate::waveform::clip_start(session, uri, clip) {
        Ok(start) => Some(start),
        Err(error) if error.to_string().contains("doesn't match") => None,
        Err(error) => return Err(error),
    };
    if let Ok(mut cache) = CLIP_STARTS.lock() {
        let cache = cache.get_or_insert_with(saved_clip_starts);
        cache.insert(key, start);
        if let (Some(path), Ok(json)) = (clip_starts_path(), serde_json::to_vec(&*cache)) {
            let _ = std::fs::write(path, json);
        }
    }
    Ok(start)
}

// Lining a clip up downloads and decodes its whole song, so the answers are
// kept between runs; the songs themselves stay in the audio cache.
fn clip_starts_path() -> Option<std::path::PathBuf> {
    let directory = crate::audio_cache::directory()
        .ok()?
        .parent()?
        .to_path_buf();
    std::fs::create_dir_all(&directory).ok()?;
    Some(directory.join("wrapped-clips.json"))
}

fn saved_clip_starts() -> std::collections::HashMap<String, Option<u32>> {
    clip_starts_path()
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|json| serde_json::from_slice(&json).ok())
        .unwrap_or_default()
}

const IMAGE_LIMIT: u64 = 8 * 1024 * 1024;
const SEGMENT_LIMIT: u64 = 16 * 1024 * 1024;

pub async fn video_manifest(session: &Session, id: &str) -> Result<Vec<u8>> {
    anyhow::ensure!(is_video_id(id), "Not a Spotify video");
    let path = format!("/manifests/v9/json/sources/{id}/options/supports_drm");
    Ok(session
        .spclient()
        .request(&Method::GET, &path, None, None)
        .await
        .context("Spotify didn't send the video")?
        .to_vec())
}

#[derive(Debug, Clone, Serialize)]
pub struct VideoFiles {
    pub video: String,
    pub audio: String,
}

/// The video and its voice as two fragmented MP4 files, each its init
/// segment followed by every media segment, kept in the cache folder.
pub fn video_files(id: &str, manifest: &[u8]) -> Result<VideoFiles> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    anyhow::ensure!(is_video_id(id), "Not a Spotify video");
    let directory = crate::audio_cache::directory()?
        .parent()
        .context("No cache folder")?
        .join("wrapped-videos");
    std::fs::create_dir_all(&directory)?;
    let video_path = directory.join(format!("{id}.video.mp4"));
    let audio_path = directory.join(format!("{id}.audio.mp4"));
    if !(video_path.exists() && audio_path.exists()) {
        let manifest: serde_json::Value = serde_json::from_slice(manifest)?;
        let content = &manifest["contents"][0];
        let profiles = content["profiles"]
            .as_array()
            .context("No video profiles")?;
        let best = |mime: &str| {
            profiles
                .iter()
                .filter(|profile| profile["mime_type"] == mime && profile["file_type"] == "mp4")
                .max_by_key(|profile| profile["max_bitrate"].as_u64().unwrap_or(0))
                .and_then(|profile| profile["id"].as_u64())
        };
        let video = best("video/mp4").context("No video track")?;
        let audio = best("audio/mp4").context("No voice track")?;
        let step = content["segment_length"]
            .as_u64()
            .filter(|step| *step > 0)
            .unwrap_or(4);
        let end = manifest["end_time_millis"]
            .as_u64()
            .context("No video length")?;
        let bases: Vec<&str> = manifest["base_urls"]
            .as_array()
            .context("No video hosts")?
            .iter()
            .filter_map(|base| base.as_str())
            .filter(|base| is_spotify_image(base))
            .collect();
        let init = manifest["initialization_template"]
            .as_str()
            .context("No init")?;
        let segment = manifest["segment_template"]
            .as_str()
            .context("No segments")?;
        let client = crate::auth::http_client()?;
        let fetch = |path: &str| -> Result<Vec<u8>> {
            use std::io::Read;
            let mut last = None;
            for base in &bases {
                let reply = client.get(format!("{base}{path}")).send();
                match reply.and_then(|reply| reply.error_for_status()) {
                    Ok(reply) => {
                        let mut bytes = Vec::new();
                        reply.take(SEGMENT_LIMIT).read_to_end(&mut bytes)?;
                        return Ok(bytes);
                    }
                    Err(error) => last = Some(error),
                }
            }
            Err(last.map_or_else(|| anyhow::anyhow!("No video hosts"), Into::into))
        };
        let track = |profile: u64| -> Result<Vec<u8>> {
            let fill = |template: &str| {
                template
                    .replace("{{profile_id}}", &profile.to_string())
                    .replace("{{file_type}}", "mp4")
            };
            let mut file = fetch(&fill(init))?;
            for at in (0..end.div_ceil(1000)).step_by(step as usize) {
                file.extend(fetch(
                    &fill(segment).replace("{{segment_timestamp}}", &at.to_string()),
                )?);
            }
            Ok(file)
        };
        let (video, audio) = (track(video)?, track(audio)?);
        std::fs::write(&video_path, video)?;
        std::fs::write(&audio_path, audio)?;
    }
    let url = |path: &std::path::Path, mime: &str| -> Result<String> {
        Ok(format!(
            "data:{mime};base64,{}",
            STANDARD.encode(std::fs::read(path)?)
        ))
    };
    Ok(VideoFiles {
        video: url(&video_path, "video/mp4")?,
        audio: url(&audio_path, "audio/mp4")?,
    })
}

pub fn is_spotify_image(url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url) else {
        return false;
    };
    parsed.scheme() == "https"
        && parsed.port().is_none()
        && parsed
            .host_str()
            .is_some_and(|host| host.ends_with(".scdn.co") || host.ends_with(".spotifycdn.com"))
}

/// A Spotify picture as a data URL, so a shareable card can draw it onto a
/// canvas the webview will still let it save.
pub fn image_data_url(url: &str) -> Result<String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use std::io::Read;
    anyhow::ensure!(is_spotify_image(url), "Not a Spotify picture");
    let mut bytes = Vec::new();
    crate::auth::http_client()?
        .get(url)
        .send()?
        .error_for_status()?
        .take(IMAGE_LIMIT)
        .read_to_end(&mut bytes)?;
    let mime = picture_type(&bytes).context("Not a picture")?;
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(&bytes)))
}

fn picture_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

/// Saves a card to Downloads without replacing an earlier one.
pub fn save_card(name: &str, png: &str) -> Result<std::path::PathBuf> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let bytes = STANDARD.decode(png.trim_start_matches("data:image/png;base64,"))?;
    anyhow::ensure!(picture_type(&bytes) == Some("image/png"), "Not a PNG");
    let folder = directories::UserDirs::new()
        .and_then(|dirs| dirs.download_dir().map(std::path::Path::to_path_buf))
        .context("No Downloads folder")?;
    let stem = card_name(name);
    let mut path = folder.join(format!("{stem}.png"));
    let mut copy = 2;
    while path.exists() {
        path = folder.join(format!("{stem} ({copy}).png"));
        copy += 1;
    }
    std::fs::write(&path, bytes)?;
    Ok(path)
}

fn card_name(name: &str) -> String {
    let clean: String = name
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == ' ' || *c == '-')
        .take(60)
        .collect();
    let clean = clean.trim();
    if clean.is_empty() {
        "Lyssna Wrapped".to_owned()
    } else {
        format!("Lyssna Wrapped - {clean}")
    }
}

fn is_eligible(reply: &[u8]) -> bool {
    fields(reply).is_some_and(|fields| {
        fields
            .iter()
            .any(|(number, value)| *number == 1 && matches!(value, Value::Varint(1)))
    })
}

/// The request the phone sends on opening `spotify:watch-feed:wrapped`:
/// the feed's name, then its link's query as parameters.
fn feed_request() -> Vec<u8> {
    let mut out = Vec::new();
    put_bytes(1, b"wrapped", &mut out);
    let mut entry = Vec::new();
    put_bytes(1, b"loadingPlaceholder", &mut entry);
    put_bytes(2, b"pageApiDefault", &mut entry);
    put_bytes(99, &entry, &mut out);
    out
}

fn put_varint(mut value: u64, out: &mut Vec<u8>) {
    while value >= 0x80 {
        out.push((value as u8) | 0x80);
        value >>= 7;
    }
    out.push(value as u8);
}

fn put_bytes(field: u64, data: &[u8], out: &mut Vec<u8>) {
    put_varint((field << 3) | 2, out);
    put_varint(data.len() as u64, out);
    out.extend_from_slice(data);
}

#[derive(Debug, Clone, Copy)]
enum Value<'a> {
    Varint(u64),
    Bytes(&'a [u8]),
    Fixed32([u8; 4]),
    Fixed64,
}

fn varint(bytes: &[u8], at: &mut usize) -> Option<u64> {
    let mut value = 0u64;
    for shift in (0..64).step_by(7) {
        let byte = *bytes.get(*at)?;
        *at += 1;
        value |= u64::from(byte & 0x7f) << shift;
        if byte < 0x80 {
            return Some(value);
        }
    }
    None
}

/// A protobuf message's fields, or None when the bytes aren't one.
fn fields(bytes: &[u8]) -> Option<Vec<(u64, Value<'_>)>> {
    let mut at = 0;
    let mut out = Vec::new();
    while at < bytes.len() {
        let key = varint(bytes, &mut at)?;
        let number = key >> 3;
        if number == 0 {
            return None;
        }
        let value = match key & 7 {
            0 => Value::Varint(varint(bytes, &mut at)?),
            1 => {
                bytes.get(at..at + 8)?;
                at += 8;
                Value::Fixed64
            }
            2 => {
                let length = usize::try_from(varint(bytes, &mut at)?).ok()?;
                let data = bytes.get(at..at.checked_add(length)?)?;
                at += length;
                Value::Bytes(data)
            }
            5 => {
                let data: [u8; 4] = bytes.get(at..at + 4)?.try_into().ok()?;
                at += 4;
                Value::Fixed32(data)
            }
            _ => return None,
        };
        out.push((number, value));
    }
    Some(out)
}

fn text<'a>(value: &Value<'a>) -> Option<&'a str> {
    let Value::Bytes(bytes) = *value else {
        return None;
    };
    std::str::from_utf8(bytes)
        .ok()
        .filter(|text| !text.is_empty() && !text.chars().any(char::is_control))
}

fn message<'a>(value: &Value<'a>) -> Option<Vec<(u64, Value<'a>)>> {
    match value {
        Value::Bytes(bytes) if !bytes.is_empty() && text(value).is_none() => fields(bytes),
        _ => None,
    }
}

fn field<'a, 'b>(fields: &'b [(u64, Value<'a>)], number: u64) -> Option<&'b Value<'a>> {
    fields
        .iter()
        .find_map(|(n, value)| (*n == number).then_some(value))
}

fn field_text<'a>(fields: &[(u64, Value<'a>)], number: u64) -> Option<&'a str> {
    field(fields, number).and_then(text)
}

fn is_video_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// A video player: its source (a 32-digit hex id), then its length.
fn find_video(fields: &[(u64, Value)], depth: usize) -> Option<Video> {
    if depth > 12 {
        return None;
    }
    if let Some(id) = field(fields, 1)
        .and_then(message)
        .and_then(|source| field_text(&source, 2).map(str::to_owned))
        .filter(|id| is_video_id(id))
        && let Some(Value::Varint(ms)) = field(fields, 2)
        && (1_000..=600_000).contains(ms)
    {
        return Some(Video { id, ms: *ms });
    }
    fields
        .iter()
        .filter_map(|(_, value)| message(value))
        .find_map(|inner| find_video(&inner, depth + 1))
}

/// The bottom bar's library button: its two labels, then the playlist.
fn find_save(fields: &[(u64, Value)], depth: usize) -> Option<Save> {
    if depth > 8 {
        return None;
    }
    let label_of = |number| {
        field(fields, number)
            .and_then(message)
            .and_then(|label| field_text(&label, 1).map(str::to_owned))
    };
    let uri = field(fields, 3)
        .and_then(message)
        .and_then(|target| field(&target, 4).and_then(message))
        .and_then(|target| field_text(&target, 1).map(str::to_owned))
        .filter(|uri| {
            uri.strip_prefix("spotify:playlist:").is_some_and(|id| {
                id.len() == 22 && id.bytes().all(|byte| byte.is_ascii_alphanumeric())
            })
        });
    if let (Some(label), Some(done), Some(uri)) = (label_of(1), label_of(2), uri) {
        return Some(Save { uri, label, done });
    }
    fields
        .iter()
        .filter_map(|(_, value)| message(value))
        .find_map(|inner| find_save(&inner, depth + 1))
}

fn is_colour(text: &str) -> bool {
    text.strip_prefix('#').is_some_and(|hex| {
        matches!(hex.len(), 6 | 8) && hex.bytes().all(|byte| byte.is_ascii_hexdigit())
    })
}

/// Displayed text: its words, then a colour or a font step.
fn styled_text<'a>(fields: &[(u64, Value<'a>)]) -> Option<(&'a str, Option<&'a str>, u64)> {
    let words = field_text(fields, 1)?;
    let colour = field_text(fields, 2).filter(|colour| is_colour(colour));
    let size = match field(fields, 3) {
        Some(Value::Varint(size)) => Some(*size),
        _ => None,
    };
    (!is_colour(words) && (colour.is_some() || size.is_some())).then_some((
        words,
        colour,
        size.unwrap_or(0),
    ))
}

fn parse_feed(reply: &[u8]) -> Wrapped {
    let mut stories = Vec::new();
    if let Some(top) = fields(reply) {
        collect_layouts(&top, &mut stories, 0);
    }
    Wrapped { stories }
}

fn collect_layouts(fields: &[(u64, Value)], stories: &mut Vec<Story>, depth: usize) {
    if depth > 4 {
        return;
    }
    if field_text(fields, 1) == Some(LAYOUT) {
        if let Some(layout) = field(fields, 2).and_then(message)
            && let Some(story) = story(&layout)
        {
            stories.push(story);
        }
        return;
    }
    for (_, value) in fields {
        if let Some(inner) = message(value) {
            collect_layouts(&inner, stories, depth + 1);
        }
    }
}

fn story(layout: &[(u64, Value)]) -> Option<Story> {
    let id = field_text(layout, 1)?.to_owned();
    // Wrapped Party compares friends live; Lyssna has no party to start.
    if id.starts_with("wrapped-party") {
        return None;
    }
    let card = field(layout, 6).and_then(message)?;
    let audio = field(layout, 7).and_then(message);
    let mut story = Story {
        id,
        label: field_text(&card, 3).unwrap_or_default().to_owned(),
        background: field_text(&card, 4)
            .filter(|colour| is_colour(colour))
            .map(str::to_owned),
        audio: audio.as_deref().and_then(|audio| {
            let mut song = song(&field(audio, 7).and_then(message)?)?;
            song.preview = field_text(audio, 1).map(str::to_owned);
            Some(song)
        }),
        audio_url: audio
            .as_deref()
            .filter(|audio| {
                field(audio, 7)
                    .and_then(message)
                    .as_deref()
                    .and_then(song)
                    .is_none()
            })
            .and_then(|audio| field_text(audio, 1))
            .filter(|url| is_story_sound(url))
            .map(str::to_owned),
        audio_group: audio
            .as_deref()
            .and_then(|audio| field_text(audio, 2))
            .map(str::to_owned),
        ..Story::default()
    };
    // The card's own fields hold its id, labels and sharing; anything larger
    // is the year's content, one template per field inside.
    for (number, value) in &card {
        if *number <= 5 {
            continue;
        }
        let Some(content) = message(value) else {
            continue;
        };
        for (template_number, value) in &content {
            let Some(template) = message(value) else {
                continue;
            };
            if *number == scene::CONTENT_2026 {
                scene::read_template(*template_number, &template, &mut story);
            }
            if story.number.is_none()
                && let Some(Value::Varint(number)) = field(&template, 1)
                && *number >= 10
            {
                story.number = Some(*number);
            }
            if story.summary.is_none() {
                story.summary = template
                    .iter()
                    .filter_map(|(_, value)| text(value))
                    .find(|text| text.split_whitespace().count() >= 4 && !text.contains("://"))
                    .map(str::to_owned);
            }
            walk(&template, &mut story, 0);
        }
    }
    story.video = find_video(&card, 0);
    story.save = field(layout, 8)
        .and_then(message)
        .and_then(|bar| find_save(&bar, 0));
    // Quizzes are read apart from the walk, so their grain is found here.
    if story.texture.is_none() {
        story.texture = find_texture(&card, 0);
    }
    story
        .lines
        .retain(|line| is_worth_showing(line) && !is_hint(&line.text));
    let mut seen = std::collections::HashSet::new();
    story.lines.retain(|line| seen.insert(line.text.clone()));
    let songs: std::collections::HashSet<_> = story
        .songs
        .iter()
        .filter_map(|song| song.image.clone())
        .collect();
    let mut seen = std::collections::HashSet::new();
    story
        .pictures
        .retain(|picture| !songs.contains(&picture.url) && seen.insert(picture.url.clone()));
    let mut songs: Vec<Song> = Vec::new();
    for song in story.songs.drain(..) {
        match songs.iter_mut().find(|kept| kept.uri == song.uri) {
            Some(kept) => {
                if kept.preview.is_none() {
                    kept.preview = song.preview;
                }
            }
            None => songs.push(song),
        }
    }
    story.songs = songs;
    // Animations set a value twice (a guess, then the answer); the last wins.
    let mut facts: Vec<Fact> = Vec::new();
    for fact in story.facts.drain(..) {
        facts.retain(|kept| kept.name != fact.name);
        facts.push(fact);
    }
    story.facts = facts;
    let empty = story.lines.is_empty()
        && story.audio.is_none()
        && story.audio_url.is_none()
        && story.songs.is_empty()
        && story.pictures.is_empty()
        && story.number.is_none()
        && story.video.is_none()
        && story.scene.is_none()
        && story.pack.is_none();
    (!empty).then_some(story)
}

/// Controls and fallbacks drawn on the card rather than part of the story.
fn is_hint(text: &str) -> bool {
    const CONTROLS: [&str; 7] = [
        "Share",
        "Share this story",
        "Retry",
        "Look around",
        "Keep going",
        "Start a party",
        "Next",
    ];
    const STARTS: [&str; 6] = [
        "Tap ",
        "Swipe ",
        "Open receipt",
        "We couldn\u{2019}t load this story",
        "But there\u{2019}s more Wrapped for you",
        "Looks like this place isn\u{2019}t ready",
    ];
    let icon = text.contains('-')
        && text
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte == b'-');
    icon || CONTROLS.contains(&text) || STARTS.iter().any(|start| text.starts_with(start))
}

fn walk(fields: &[(u64, Value)], story: &mut Story, depth: usize) {
    if depth > 40 {
        return;
    }
    if story.quiz.is_none() {
        if let Some(quiz) = choice_quiz(fields, story) {
            story.quiz = Some(quiz);
            return;
        }
        if let Some(quiz) = age_quiz(fields, story) {
            story.quiz = Some(quiz);
            return;
        }
    }
    if let Some((number, tiers)) = tiers(fields) {
        story.tiers = tiers;
        for (kept, value) in fields {
            if *kept != number
                && let Some(inner) = message(value)
            {
                walk(&inner, story, depth + 1);
            }
        }
        return;
    }
    // Text with values: "You played this $1 days in a row." and its values.
    if let Some(template) = field(fields, 1).and_then(message)
        && let Some((words, colour, size)) = styled_text(&template)
        && words.contains("$1")
    {
        let values: Vec<&str> = fields
            .iter()
            .filter(|(number, _)| *number == 2)
            .filter_map(|(_, value)| message(value))
            .filter_map(|value| styled_text(&value).map(|(words, _, _)| words))
            .collect();
        let mut line = words.to_owned();
        for (index, value) in values.iter().enumerate().rev() {
            line = line.replace(&format!("${}", index + 1), value);
        }
        let boxed = panel(fields, story);
        add_line(story, line, colour, size, boxed);
        return;
    }
    if let Some(inner) = field(fields, 1).and_then(message)
        && let Some((words, colour, size)) = styled_text(&inner)
    {
        let boxed = panel(fields, story);
        add_line(story, words.to_owned(), colour, size, boxed);
        return;
    }
    if let Some((words, colour, size)) = styled_text(fields) {
        add_line(story, words.to_owned(), colour, size, None);
        return;
    }
    if field_text(fields, 1).is_some_and(|url| url.starts_with("https://p.scdn.co/mp3-preview/"))
        && let Some(display) = field(fields, 7).and_then(message)
        && let Some(mut song) = song(&display)
    {
        song.preview = field_text(fields, 1).map(str::to_owned);
        story.songs.push(song);
        return;
    }
    if let Some(name) = field_text(fields, 1).filter(|name| is_property(name))
        && let Some(value) = field(fields, 2).and_then(message)
    {
        if let Some(Value::Fixed32(bytes)) = field(&value, 3) {
            story.facts.push(Fact {
                name: name.to_owned(),
                value: f64::from(f32::from_le_bytes(*bytes)),
            });
        }
        return;
    }
    if let Some(song) = song(fields) {
        story.songs.push(song);
        return;
    }
    if let Some(url) = field_text(fields, 1).and_then(picture_url) {
        story.pictures.push(Picture {
            url,
            alt: field_text(fields, 2)
                .filter(|alt| !alt.starts_with("https://"))
                .map(str::to_owned),
        });
        return;
    }
    for (_, value) in fields {
        if let Some(url) = text(value).filter(|url| is_texture(url)) {
            story.texture.get_or_insert_with(|| url.to_owned());
        } else if let Some(url) = text(value).and_then(picture_url) {
            story.pictures.push(Picture { url, alt: None });
        } else if let Some(inner) = message(value) {
            walk(&inner, story, depth + 1);
        }
    }
}

/// What a part of a card says, read on its own.
fn read(fields: &[(u64, Value)]) -> Story {
    let mut part = Story::default();
    walk(fields, &mut part, 0);
    part
}

fn read_field(fields: &[(u64, Value)], number: u64) -> Story {
    field(fields, number)
        .and_then(message)
        .map(|inner| read(&inner))
        .unwrap_or_default()
}

fn first_text(part: &Story) -> Option<String> {
    part.lines.first().map(|line| line.text.clone())
}

/// Tier tags: siblings numbered 1, 2, 3... each holding one line.
fn tiers(fields: &[(u64, Value)]) -> Option<(u64, Vec<Line>)> {
    let mut groups: Vec<(u64, Vec<Line>)> = Vec::new();
    for (number, value) in fields {
        let Some(inner) = message(value) else {
            continue;
        };
        let Some(Value::Varint(tier)) = field(&inner, 1) else {
            continue;
        };
        if *tier == 0 || *tier > 20 || field(&inner, 2).and_then(message).is_none() {
            continue;
        }
        let part = read_field(&inner, 2);
        if part.lines.len() != 1 || !part.songs.is_empty() || !part.pictures.is_empty() {
            continue;
        }
        match groups.iter_mut().find(|(kept, _)| kept == number) {
            Some((_, lines)) => lines.extend(part.lines),
            None => groups.push((*number, part.lines)),
        }
    }
    groups.into_iter().find(|(_, lines)| lines.len() >= 2)
}

/// Spotify's own quiz: a header, a right and a wrong verdict, and items
/// each marked whether it is the right one.
fn choice_quiz(fields: &[(u64, Value)], story: &mut Story) -> Option<Quiz> {
    let items: Vec<_> = fields
        .iter()
        .filter(|(number, _)| *number == 4)
        .filter_map(|(_, value)| message(value))
        .collect();
    if items.len() < 2
        || !items
            .iter()
            .any(|item| matches!(field(item, 7), Some(Value::Varint(1))))
    {
        return None;
    }
    let mut choices = Vec::new();
    let mut answer = None;
    let mut reveal = Vec::new();
    for item in &items {
        let title = first_text(&read_field(item, 3))?;
        if matches!(field(item, 7), Some(Value::Varint(1))) {
            answer = Some(choices.len());
            reveal.extend(read_field(item, 5).lines);
            reveal.extend(read_field(item, 6).lines);
        }
        let image = field(item, 2).and_then(message);
        choices.push(Choice {
            text: title,
            detail: first_text(&read_field(item, 4)),
            image: image.as_deref().and_then(|image| {
                image
                    .iter()
                    .filter_map(|(_, value)| text(value))
                    .find_map(picture_url)
                    .or_else(|| read(image).pictures.first().map(|p| p.url.clone()))
            }),
            uri: field_text(item, 1)
                .filter(|uri| uri.starts_with("spotify:"))
                .map(str::to_owned),
        });
    }
    story.lines.extend(read_field(fields, 1).lines);
    Some(Quiz {
        choices,
        answer,
        right: read_field(fields, 2).lines,
        wrong: read_field(fields, 3).lines,
        reveal,
        before: None,
        after: None,
        reveal_song: None,
    })
}

/// "Younger, the same or older?": last year's age against this year's.
fn age_quiz(fields: &[(u64, Value)], story: &mut Story) -> Option<Quiz> {
    let flow = field(fields, 1).and_then(message)?;
    let Some(Value::Varint(after)) = field(fields, 3) else {
        return None;
    };
    let Some(Value::Varint(before)) = field(&flow, 2) else {
        return None;
    };
    let choices: Vec<Choice> = [10, 11, 12]
        .into_iter()
        .filter_map(|number| field(&flow, number).and_then(message))
        .filter(|button| field_text(button, 2).is_some_and(is_colour))
        .filter_map(|button| {
            Some(Choice {
                text: first_text(&read(&button))?,
                ..Choice::default()
            })
        })
        .collect();
    if choices.len() != 3 {
        return None;
    }
    for number in [1, 3] {
        for line in read_field(&flow, number).lines {
            add_line(
                story,
                line.text,
                line.colour.as_deref(),
                line.size,
                line.boxed,
            );
        }
    }
    let mut reveal = read_field(fields, 2).lines;
    reveal.extend(read_field(fields, 4).lines);
    Some(Quiz {
        choices,
        answer: Some(match after.cmp(before) {
            std::cmp::Ordering::Less => 0,
            std::cmp::Ordering::Equal => 1,
            std::cmp::Ordering::Greater => 2,
        }),
        right: read_field(&flow, 7).lines,
        wrong: read_field(&flow, 8).lines,
        reveal,
        before: Some(*before),
        after: Some(*after),
        reveal_song: field(fields, 7).and_then(message).and_then(|audio| {
            let mut song = song(&field(&audio, 7).and_then(message)?)?;
            song.preview = field_text(&audio, 1).map(str::to_owned);
            Some(song)
        }),
    })
}

/// Drops stray marks, but keeps a short number set in its own box, such as
/// an age beside its label.
fn is_worth_showing(line: &Line) -> bool {
    let text = line.text.trim();
    text.chars().count() > 2
        || (line.boxed.is_some() && !text.is_empty() && text.chars().all(|c| c.is_ascii_digit()))
}

fn add_line(
    story: &mut Story,
    text: String,
    colour: Option<&str>,
    size: u64,
    boxed: Option<String>,
) {
    if story.accent.is_none() {
        story.accent = colour.filter(|colour| is_bright(colour)).map(str::to_owned);
    }
    story.lines.push(Line {
        text,
        size,
        boxed,
        colour: colour.map(str::to_owned),
    });
}

/// The panel beside a paragraph's words: its colour, and its grain.
fn panel(fields: &[(u64, Value)], story: &mut Story) -> Option<String> {
    fields
        .iter()
        .filter(|(number, _)| *number > 2)
        .filter_map(|(_, value)| message(value))
        .find_map(|panel| {
            let colour = field_text(&panel, 1).filter(|colour| is_colour(colour))?;
            if let Some(url) = field_text(&panel, 2).filter(|url| is_texture(url)) {
                story.texture.get_or_insert_with(|| url.to_owned());
            }
            Some(colour.to_owned())
        })
}

fn song(fields: &[(u64, Value)]) -> Option<Song> {
    let uri = field_text(fields, 3).filter(|uri| uri.starts_with("spotify:track:"))?;
    Some(Song {
        uri: uri.to_owned(),
        title: field_text(fields, 1)?.to_owned(),
        artists: field_text(fields, 2).unwrap_or_default().to_owned(),
        image: field_text(fields, 4).and_then(|url| {
            picture_url(url).or_else(|| url.starts_with("https://").then(|| url.to_owned()))
        }),
        preview: None,
    })
}

/// Text coloured like the card behind it is a label, not the story's colour.
fn is_bright(colour: &str) -> bool {
    let channel = |at: usize| {
        colour
            .get(at..at + 2)
            .and_then(|hex| u8::from_str_radix(hex, 16).ok())
            .map_or(0.0, f32::from)
    };
    0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5) > 90.0
}

fn find_texture(fields: &[(u64, Value)], depth: usize) -> Option<String> {
    if depth > 40 {
        return None;
    }
    fields.iter().find_map(|(_, value)| match text(value) {
        Some(url) if is_texture(url) => Some(url.to_owned()),
        _ => message(value).and_then(|inner| find_texture(&inner, depth + 1)),
    })
}

fn is_texture(url: &str) -> bool {
    url.starts_with("https://campaigns-service.spotifycdn.com/") && url.contains("texture")
}

fn is_property(name: &str) -> bool {
    name.len() <= 40
        && name.starts_with(|first: char| first.is_ascii_lowercase())
        && name.chars().all(|c| c.is_ascii_alphanumeric())
}

/// The web address of a picture the feed names, by address or by URI.
fn picture_url(source: &str) -> Option<String> {
    let is_hex = |id: &str| !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_hexdigit());
    if let Some(id) = source.strip_prefix("spotify:image:") {
        return is_hex(id).then(|| format!("https://i.scdn.co/image/{id}"));
    }
    if let Some(ids) = source.strip_prefix("spotify:mosaic:") {
        let id = ids.replace(':', "");
        return (id.len() == 160 && is_hex(&id))
            .then(|| format!("https://mosaic.scdn.co/640/{id}"));
    }
    let (host, path) = source.strip_prefix("https://")?.split_once('/')?;
    let known = match host {
        "i.scdn.co" | "pickasso.spotifycdn.com" => path.starts_with("image/"),
        "mosaic.scdn.co" => true,
        _ => host
            .strip_prefix("image-cdn-")
            .and_then(|rest| rest.strip_suffix(".spotifycdn.com"))
            .is_some_and(|name| {
                !name.is_empty()
                    && name
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
            }),
    };
    known.then(|| source.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bytes(field: u64, data: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        put_bytes(field, data, &mut out);
        out
    }
    fn number(field: u64, value: u64) -> Vec<u8> {
        let mut out = Vec::new();
        put_varint(field << 3, &mut out);
        put_varint(value, &mut out);
        out
    }
    fn styled(words: &str, colour: &str, size: u64) -> Vec<u8> {
        [
            bytes(1, words.as_bytes()),
            bytes(2, colour.as_bytes()),
            number(3, size),
        ]
        .concat()
    }
    fn single(words: &str, size: u64) -> Vec<u8> {
        bytes(6, &bytes(1, &styled(words, "#F7948B", size)))
    }
    fn layout(id: &str, template: Vec<u8>) -> Vec<u8> {
        let card = [
            bytes(1, id.as_bytes()),
            bytes(3, b"Your Minutes Listened story"),
            bytes(4, b"#1F1F1F"),
            bytes(2026, &bytes(21, &template)),
        ]
        .concat();
        let audio = [
            bytes(1, b"https://p.scdn.co/mp3-preview/story"),
            bytes(2, b"minutes-listened"),
            bytes(
                7,
                &[
                    bytes(1, b"Paparazzi (Dubstep)"),
                    bytes(2, b"Alximo"),
                    bytes(3, b"spotify:track:5PXHWb7plr43VDkPdX4djf"),
                ]
                .concat(),
            ),
        ]
        .concat();
        let layout = [bytes(1, id.as_bytes()), bytes(6, &card), bytes(7, &audio)].concat();
        bytes(
            2,
            &[bytes(1, LAYOUT.as_bytes()), bytes(2, &layout)].concat(),
        )
    }

    #[test]
    fn a_story_reads_its_text_values_songs_and_pictures() {
        let multi = [
            bytes(
                1,
                &styled("You're in the top $1, outplaying $2 people.", "#CDED74", 4),
            ),
            bytes(2, &styled("1%", "#CDED74", 4)),
            bytes(2, &styled("994 million", "#CDED74", 4)),
        ]
        .concat();
        let song = [
            bytes(1, b"Stronger"),
            bytes(2, b"Kanye West"),
            bytes(3, b"spotify:track:0j2T0R9dR9qdJYsB7ciXhf"),
            bytes(4, b"https://i.scdn.co/image/cover"),
        ]
        .concat();
        let property = [
            bytes(1, b"listeningAge"),
            bytes(
                2,
                &[vec![(3 << 3) | 5], 35f32.to_le_bytes().to_vec()].concat(),
            ),
        ]
        .concat();
        let template = [
            number(1, 85_910),
            bytes(2, &single("minutes listened", 3)),
            bytes(3, &single("12", 3)),
            bytes(4, &bytes(7, &multi)),
            bytes(5, &bytes(3, &property)),
            bytes(6, &bytes(7, &song)),
            bytes(
                7,
                &[
                    bytes(1, b"https://i.scdn.co/image/artist"),
                    bytes(2, b"Joji"),
                ]
                .concat(),
            ),
            bytes(8, b"Your listening age is 35"),
            bytes(9, &single("Tap to change tracks", 6)),
            bytes(10, &single("arrow-left", 6)),
            bytes(
                11,
                &bytes(
                    6,
                    &bytes(1, &[bytes(1, b"#232323"), number(3, 24)].concat()),
                ),
            ),
            bytes(12, &single("We couldn\u{2019}t load this story.", 4)),
        ]
        .concat();
        let feed = [
            layout("minutes-listened-2", template),
            layout("empty", Vec::new()),
        ]
        .concat();

        let wrapped = parse_feed(&feed);

        assert_eq!(wrapped.stories.len(), 2);
        let audio = wrapped.stories[0].audio.as_ref().unwrap();
        assert_eq!(audio.title, "Paparazzi (Dubstep)");
        assert_eq!(
            audio.preview.as_deref(),
            Some("https://p.scdn.co/mp3-preview/story")
        );
        assert_eq!(
            wrapped.stories[0].audio_group.as_deref(),
            Some("minutes-listened")
        );
        let story = &wrapped.stories[0];
        assert_eq!(story.id, "minutes-listened-2");
        assert_eq!(story.label, "Your Minutes Listened story");
        assert_eq!(story.background.as_deref(), Some("#1F1F1F"));
        assert_eq!(story.accent.as_deref(), Some("#F7948B"));
        assert_eq!(story.number, Some(85_910));
        assert_eq!(story.summary.as_deref(), Some("Your listening age is 35"));
        let lines: Vec<_> = story.lines.iter().map(|line| line.text.as_str()).collect();
        assert_eq!(
            lines,
            [
                "minutes listened",
                "You're in the top 1%, outplaying 994 million people."
            ]
        );
        assert_eq!(story.lines[0].size, 3);
        assert_eq!(
            story.facts,
            [Fact {
                name: "listeningAge".into(),
                value: 35.0
            }]
        );
        assert_eq!(story.songs.len(), 1);
        assert_eq!(story.songs[0].artists, "Kanye West");
        assert_eq!(story.pictures.len(), 1);
        assert_eq!(story.pictures[0].alt.as_deref(), Some("Joji"));
    }

    #[test]
    fn a_story_keeps_its_clip_text_panels_and_grain() {
        let grain = "https://campaigns-service.spotifycdn.com/wrapped/image-texture-grain.webp";
        let boxed = bytes(
            6,
            &[
                bytes(1, &styled("Your top song", "#F7948B", 4)),
                bytes(
                    7,
                    &[bytes(1, b"#232323"), bytes(2, grain.as_bytes())].concat(),
                ),
            ]
            .concat(),
        );
        let display = [
            bytes(1, b"PIXELATED KISSES"),
            bytes(2, b"Joji"),
            bytes(3, b"spotify:track:1wQwTyocYlAE27QEk8BQXa"),
        ]
        .concat();
        let clip = [
            bytes(1, b"https://p.scdn.co/mp3-preview/clip"),
            bytes(7, &display),
        ]
        .concat();
        let template = [
            bytes(2, &boxed),
            bytes(3, &clip),
            bytes(4, &bytes(7, &display)),
        ]
        .concat();

        let story = &parse_feed(&layout("top-song", template)).stories[0];

        assert_eq!(story.lines[0].text, "Your top song");
        assert_eq!(story.lines[0].boxed.as_deref(), Some("#232323"));
        assert_eq!(story.texture.as_deref(), Some(grain));
        assert_eq!(story.songs.len(), 1);
        assert_eq!(
            story.songs[0].preview.as_deref(),
            Some("https://p.scdn.co/mp3-preview/clip")
        );
    }

    #[test]
    fn the_request_asks_for_the_wrapped_feed() {
        let request = feed_request();
        let top = fields(&request).unwrap();
        assert_eq!(field_text(&top, 1), Some("wrapped"));
        let entry = field(&top, 99).and_then(message).unwrap();
        assert_eq!(field_text(&entry, 1), Some("loadingPlaceholder"));
    }

    #[test]
    fn only_spotifys_story_sounds_are_fetched() {
        let cdn = "https://campaigns-service.spotifycdn.com";
        assert!(is_story_sound(&format!(
            "{cdn}/wrapped-2026/tracks/time-machine-intro-eaa8.mp3"
        )));
        assert!(is_story_sound("https://p.scdn.co/mp3-preview/abc"));
        for url in [
            format!("{cdn}/wrapped-2026/tracks/../secret.mp3"),
            format!("{cdn}/wrapped-26/tracks/a.mp3"),
            format!("{cdn}.example.com/wrapped-2026/tracks/a.mp3"),
            "http://p.scdn.co/mp3-preview/abc".into(),
        ] {
            assert!(!is_story_sound(&url), "{url}");
        }
    }

    #[test]
    fn a_listening_age_quiz_knows_its_answer() {
        let button = |words: &str| {
            [
                bytes(1, &single(words, 5)),
                bytes(2, b"#1F1F1F"),
                bytes(3, b"#A1A2F7"),
            ]
            .concat()
        };
        let flow = [
            bytes(1, &single("Your listening age last year was", 5)),
            number(2, 51),
            bytes(3, &single("But what about this year?", 6)),
            bytes(7, &single("You got it", 4)),
            bytes(8, &single("Not quite", 4)),
            bytes(10, &button("Younger")),
            bytes(11, &button("The same")),
            bytes(12, &button("Older")),
        ]
        .concat();
        let template = [
            bytes(1, &flow),
            bytes(2, &single("You took decades off", 5)),
            number(3, 35),
            bytes(
                7,
                &[
                    bytes(1, b"https://p.scdn.co/mp3-preview/age"),
                    bytes(
                        7,
                        &[
                            bytes(1, b"Midnight City"),
                            bytes(2, b"M83"),
                            bytes(3, b"spotify:track:0j2T0R9dR9qdJYsB7ciXhf"),
                        ]
                        .concat(),
                    ),
                ]
                .concat(),
            ),
        ]
        .concat();
        let wrapped = parse_feed(&layout("listening-age-2", template));
        let story = &wrapped.stories[0];
        let quiz = story.quiz.as_ref().unwrap();
        let texts = |lines: &[Line]| {
            lines
                .iter()
                .map(|line| line.text.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            quiz.choices
                .iter()
                .map(|choice| choice.text.as_str())
                .collect::<Vec<_>>(),
            ["Younger", "The same", "Older"]
        );
        assert_eq!(quiz.answer, Some(0));
        assert_eq!((quiz.before, quiz.after), (Some(51), Some(35)));
        let song = quiz.reveal_song.as_ref().unwrap();
        assert_eq!(song.title, "Midnight City");
        assert_eq!(
            song.preview.as_deref(),
            Some("https://p.scdn.co/mp3-preview/age")
        );
        assert_eq!(texts(&quiz.right), ["You got it"]);
        assert_eq!(texts(&quiz.wrong), ["Not quite"]);
        assert_eq!(texts(&quiz.reveal), ["You took decades off"]);
        assert_eq!(
            texts(&story.lines),
            [
                "Your listening age last year was",
                "But what about this year?"
            ]
        );
    }

    #[test]
    fn a_choice_quiz_marks_the_right_item() {
        let item = |title: &str, right: bool| {
            [
                bytes(1, b"spotify:artist:1"),
                bytes(3, &single(title, 5)),
                bytes(5, &single(&format!("It was {title}"), 5)),
                number(7, u64::from(right)),
            ]
            .concat()
        };
        let template = [
            bytes(1, &single("Guess your top artist", 4)),
            bytes(2, &single("Nailed it", 4)),
            bytes(3, &single("Nope", 4)),
            bytes(4, &item("Joji", false)),
            bytes(4, &item("Kanye West", true)),
        ]
        .concat();
        let wrapped = parse_feed(&layout("quiz-1", template));
        let quiz = wrapped.stories[0].quiz.as_ref().unwrap();
        assert_eq!(quiz.answer, Some(1));
        assert_eq!(quiz.choices[1].text, "Kanye West");
        assert_eq!(quiz.choices[0].uri.as_deref(), Some("spotify:artist:1"));
        assert_eq!(quiz.reveal[0].text, "It was Kanye West");
    }

    #[test]
    fn tier_tags_are_kept_apart_from_the_text() {
        let tier = |at: u64, words: &str| [number(1, at), bytes(2, &single(words, 5))].concat();
        let template = [
            number(1, 85910),
            bytes(2, &single("minutes listened", 4)),
            bytes(3, &tier(1, "Nice")),
            bytes(3, &tier(2, "Bravo")),
        ]
        .concat();
        let wrapped = parse_feed(&layout("minutes-listened-2", template));
        let story = &wrapped.stories[0];
        assert_eq!(
            story
                .tiers
                .iter()
                .map(|line| line.text.as_str())
                .collect::<Vec<_>>(),
            ["Nice", "Bravo"]
        );
        assert!(
            story
                .lines
                .iter()
                .all(|line| line.text == "minutes listened")
        );
    }

    #[test]
    fn dark_label_colours_are_not_the_accent() {
        assert!(is_bright("#F7948B"));
        assert!(is_bright("#CDED74"));
        assert!(!is_bright("#1F1F1F"));
        assert!(!is_bright("#232323"));
    }

    #[test]
    fn pictures_come_from_spotifys_hosts_and_uris() {
        assert_eq!(
            picture_url("spotify:image:ab67").as_deref(),
            Some("https://i.scdn.co/image/ab67")
        );
        let id = "a".repeat(40);
        assert_eq!(
            picture_url(&format!("spotify:mosaic:{id}:{id}:{id}:{id}")),
            Some(format!("https://mosaic.scdn.co/640/{}", id.repeat(4)))
        );
        for url in [
            "https://i.scdn.co/image/ab67",
            "https://pickasso.spotifycdn.com/image/ab67/dt/v3",
            "https://image-cdn-ak.spotifycdn.com/image/ab67",
        ] {
            assert_eq!(picture_url(url).as_deref(), Some(url));
        }
        for url in [
            "https://image-cdn-.spotifycdn.com/x",
            "https://image-cdn-a.evil.com/.spotifycdn.com/x",
            "https://pickasso.spotifycdn.com/video/x",
            "http://i.scdn.co/image/ab67",
            "spotify:image:../x",
        ] {
            assert_eq!(picture_url(url), None);
        }
    }

    #[test]
    fn eligibility_is_spotifys_yes() {
        assert!(is_eligible(&[0x08, 0x01]));
        assert!(!is_eligible(&[]));
        assert!(!is_eligible(&[0x08, 0x00]));
    }

    #[test]
    fn short_numbers_are_kept_but_stray_marks_are_not() {
        let line = |text: &str, boxed: bool| Line {
            text: text.into(),
            boxed: boxed.then(|| "#232323".into()),
            ..Line::default()
        };
        assert!(is_worth_showing(&line("28", true)));
        assert!(!is_worth_showing(&line("12", false)));
        assert!(is_worth_showing(&line("Age", false)));
        assert!(!is_worth_showing(&line("x1", true)));
    }

    #[test]
    fn only_spotify_pictures_are_fetched() {
        assert!(is_spotify_image("https://i.scdn.co/image/ab67616d0000b273"));
        assert!(is_spotify_image(
            "https://image-cdn-ak.spotifycdn.com/image/ab"
        ));
        assert!(!is_spotify_image("http://i.scdn.co/image/ab"));
        assert!(!is_spotify_image("https://i.scdn.co.example.com/image/ab"));
        assert!(!is_spotify_image("https://i.scdn.co:8443/image/ab"));
    }

    #[test]
    fn an_artist_video_is_found_by_its_source_and_length() {
        let player = [
            bytes(1, &bytes(2, b"b038d2ecc8833479ba3f7b58d8a83374")),
            number(2, 29_108),
        ]
        .concat();
        let card = bytes(1000, &bytes(7, &bytes(1, &player)));
        let video = find_video(&fields(&card).unwrap(), 0).unwrap();
        assert_eq!(video.id, "b038d2ecc8833479ba3f7b58d8a83374");
        assert_eq!(video.ms, 29_108);
        assert!(!is_video_id("../b038d2ecc8833479ba3f7b58d8a833"));
    }

    #[test]
    fn the_library_button_offers_its_playlist() {
        let button = [
            bytes(1, &bytes(1, b"Add to Your Library")),
            bytes(2, &bytes(1, b"Added to Your Library")),
            bytes(
                3,
                &bytes(4, &bytes(1, b"spotify:playlist:37i9dQZEVXgvuLLK4005a0")),
            ),
        ]
        .concat();
        let bar = bytes(2, &bytes(3, &bytes(1, &button)));
        let save = find_save(&fields(&bar).unwrap(), 0).unwrap();
        assert_eq!(save.uri, "spotify:playlist:37i9dQZEVXgvuLLK4005a0");
        assert_eq!(save.label, "Add to Your Library");
        assert_eq!(save.done, "Added to Your Library");
    }

    #[test]
    fn card_names_are_safe_file_names() {
        assert_eq!(
            card_name("Your Top Moments"),
            "Lyssna Wrapped - Your Top Moments"
        );
        assert_eq!(card_name("../../x"), "Lyssna Wrapped - x");
        assert_eq!(card_name("///"), "Lyssna Wrapped");
    }

    #[test]
    fn broken_bytes_are_not_a_message() {
        assert!(fields(&[0x0a, 0x05, b'a']).is_none());
        assert!(parse_feed(&[0xff, 0xff]).stories.is_empty());
    }
}
