//! Lyric sources and the order they are tried in, as chosen in Lyrics
//! settings → Sources. Reimplements the source manager of the Spicy Lyrics
//! fork (iPixelGalaxy/spicy-lyrics, `src/utils/Lyrics/Sources`, AGPL-3.0):
//! its default order and quality-first selection, plus lrc.red.
//!
//! What each source receives:
//! - Lyssna: the Spotify track ID and its ISRC (api.lyssna.org).
//! - Apple Music: the song's ISRC, looked up through Lyssna (api.lyssna.org).
//! - Spotify: the track ID, through the signed-in native Spotify session.
//! - LRCLIB: title, artist, album and length (lrclib.net).
//! - Unison: the YouTube video ID, or for Spotify songs (off unless chosen)
//!   the track ID and ISRC; then the title, artist and length
//!   (unison.betterlyrics.org).
//! - lrc.red: the song's ISRC (lrc.red), with a User-Agent naming Lyssna and
//!   a contact address, as its terms require.
//!
//! No source receives Spotify access or refresh tokens.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{Context, Result, anyhow, ensure};
use reqwest::blocking::{Client, Response};
use serde_json::Value;

use crate::credential::application as keyring;
use crate::lyrics::{Line, Lyrics};
use crate::model::Track;

/// Every known source, in default order.
pub const DEFAULT_ORDER: [&str; 7] = [
    "lyssna", "apple", "lrcred", "spotify", "ytmusic", "unison", "lrclib",
];
/// Raised when the default layout changes; saved sources older than this
/// are reset to it once.
pub const LAYOUT: u32 = 2;
/// Sources the fork leaves off until chosen.
pub const DEFAULT_DISABLED: [&str; 1] = ["lrclib"];

static ACTIVE: Mutex<Option<Vec<String>>> = Mutex::new(None);
static LRC_RED_AI: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static UNISON_SPOTIFY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// Whether Lyssna syncs still waiting for review are shown.
pub static UNCURATED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// What happens when Lyssna and Apple Music both have a sync: 0 nothing,
/// 1 offers the other one, 2 also shows Apple Music's first.
static APPLE_SYNC: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);
type YtmLyricsFetcher = Box<dyn Fn(&Track) -> Result<Lyrics> + Send + Sync>;
static YTM_LYRICS: std::sync::OnceLock<YtmLyricsFetcher> = std::sync::OnceLock::new();

/// Registers the YouTube Music timed-lyrics fetcher once on desktop startup.
pub fn register_ytm_fetcher(fetcher: impl Fn(&Track) -> Result<Lyrics> + Send + Sync + 'static) {
    let _ = YTM_LYRICS.set(Box::new(fetcher));
}

/// Fetches synced timed lyrics from YouTube Music for `ytm:track:*` URIs.
pub fn ytmusic(track: &Track) -> Result<Lyrics> {
    ensure!(
        track.uri.starts_with("ytm:track:"),
        "YouTube Music lyrics apply only to YouTube Music tracks"
    );
    let fetcher = YTM_LYRICS
        .get()
        .context("YouTube Music engine is not connected")?;
    fetcher(track)
}

/// Sources added later that join saved orders right after another source
/// rather than at the end.
const JOIN_AFTER: [(&str, &str); 3] = [
    ("lrcred", "apple"),
    ("ytmusic", "spotify"),
    ("unison", "ytmusic"),
];
/// Sources added later that go to the top of saved orders.
const JOIN_FIRST: [&str; 1] = ["lyssna"];

/// Known source IDs in the saved order, with any missing ones appended.
pub fn normalize_order(order: &[String]) -> Vec<String> {
    let mut result: Vec<String> = Vec::new();
    for id in order.iter().map(String::as_str) {
        if DEFAULT_ORDER.contains(&id) && !result.iter().any(|known| known == id) {
            result.push(id.to_owned());
        }
    }
    for id in DEFAULT_ORDER {
        if result.iter().any(|known| known == id) {
            continue;
        }
        if JOIN_FIRST.contains(&id) {
            result.insert(0, id.to_owned());
            continue;
        }
        let after = JOIN_AFTER
            .iter()
            .find(|(new, _)| *new == id)
            .and_then(|(_, after)| result.iter().position(|known| known == after));
        match after {
            Some(at) => result.insert(at + 1, id.to_owned()),
            None => result.push(id.to_owned()),
        }
    }
    result
}

/// Sources added since the settings were saved start in their default
/// state: off when the fork leaves them off, otherwise on.
pub fn migrate(order: &[String], disabled: &mut Vec<String>) -> Vec<String> {
    for id in DEFAULT_DISABLED {
        if !order.iter().any(|known| known == id) && !disabled.iter().any(|off| off == id) {
            disabled.push(id.to_owned());
        }
    }
    disabled.retain(|id| DEFAULT_ORDER.contains(&id.as_str()));
    normalize_order(order)
}

/// Applies the saved order, the sources that are turned off, whether
/// lrc.red's machine-timed syncs count and whether Unison serves Spotify.
pub fn configure(order: &[String], disabled: &[String], lrc_red_ai: bool, unison_spotify: bool) {
    LRC_RED_AI.store(lrc_red_ai, std::sync::atomic::Ordering::Relaxed);
    UNISON_SPOTIFY.store(unison_spotify, std::sync::atomic::Ordering::Relaxed);
    let enabled = normalize_order(order)
        .into_iter()
        .filter(|id| !disabled.contains(id))
        .collect();
    if let Ok(mut active) = ACTIVE.lock() {
        *active = Some(enabled);
    }
}

pub fn set_apple_sync(preference: &str) {
    let choice = match preference {
        "community" => 1,
        "apple" => 2,
        _ => 0,
    };
    APPLE_SYNC.store(choice, std::sync::atomic::Ordering::Relaxed);
}

/// Applies the Apple Music sync preference to a pick: names the other sync
/// the song has, and swaps to Apple Music's if it is preferred.
pub fn pair_syncs(
    pick: Lyrics,
    chosen: bool,
    sources: &[String],
    fetch: SourceFetch,
    watch: Watch,
) -> Lyrics {
    let choice = APPLE_SYNC.load(std::sync::atomic::Ordering::Relaxed);
    if choice == 0
        || !["lyssna", "apple"]
            .iter()
            .all(|id| sources.iter().any(|source| source == id))
    {
        return pick;
    }
    pair(pick, choice == 2 && !chosen, fetch, watch)
}

fn pair(mut pick: Lyrics, prefer_apple: bool, fetch: SourceFetch, watch: Watch) -> Lyrics {
    let words = |lyrics: &Lyrics| !lyrics.instrumental && quality(lyrics) == 3;
    let other = match pick.source.as_str() {
        "lyssna" if !pick.instrumental && (pick.synced || prefer_apple) => "apple",
        "apple_music" if words(&pick) => "lyssna",
        _ => return pick,
    };
    // The other sync was usually asked for already, so its answer is saved or
    // on its way; the pick shows meanwhile.
    let (sender, answer) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = sender.send(fetch(other));
    });
    let started = std::time::Instant::now();
    let mut shown = false;
    let found = loop {
        match answer.recv_timeout(Duration::from_millis(100)) {
            Ok(found) => break found.ok(),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break None,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                let wanted = watch((!shown).then_some(&pick));
                shown = true;
                if !wanted || started.elapsed() > PAIR_WAIT {
                    break None;
                }
            }
        }
    };
    let Some(mut found) = found else {
        return pick;
    };
    if other == "lyssna" {
        if found.synced && !found.instrumental {
            pick.other_sync = Some("lyssna".into());
        }
    } else if words(&found) {
        if prefer_apple {
            found.other_sync = pick.synced.then(|| "lyssna".into());
            return found;
        }
        pick.other_sync = Some("apple".into());
    }
    pick
}

/// Sources to try, in order. Before settings load, the fork's defaults.
pub fn enabled() -> Vec<String> {
    ACTIVE
        .lock()
        .ok()
        .and_then(|active| active.clone())
        .unwrap_or_else(|| {
            DEFAULT_ORDER
                .iter()
                .filter(|id| !DEFAULT_DISABLED.contains(id))
                .map(|id| (*id).to_owned())
                .collect()
        })
}

/// How good a result is: word-synced 3, line-synced 2, plain 1.
pub fn quality(lyrics: &Lyrics) -> u8 {
    if lyrics.instrumental || lyrics.lines.iter().any(|line| !line.words.is_empty()) {
        3
    } else if lyrics.synced && !lyrics.lines.is_empty() {
        2
    } else if !lyrics.lines.is_empty() {
        1
    } else {
        0
    }
}

/// The answer when every source was reached and none had lyrics. The
/// No lyrics notice setting can hide this one; real failures still show.
pub const NO_LYRICS: &str = "No lyrics found for this song";

/// A lyrics source could not be reached, as opposed to having no lyrics.
#[derive(Debug)]
pub struct Unreachable(pub String);
impl std::fmt::Display for Unreachable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for Unreachable {}

/// A source that answered and has no lyrics for the song.
#[derive(Debug)]
pub struct Missing(pub String);
impl std::fmt::Display for Missing {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for Missing {}

/// A source that asked to be left alone, or is failing, for a while.
#[derive(Debug)]
pub struct Busy {
    pub message: String,
    pub wait: Duration,
}
impl std::fmt::Display for Busy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for Busy {}

/// The seconds a `Retry-After` value asks for, given as a number or a date.
pub fn retry_seconds(text: &str) -> Option<u64> {
    let text = text.trim();
    text.parse().ok().or_else(|| {
        let at = time::OffsetDateTime::parse(text, &time::format_description::well_known::Rfc2822)
            .ok()?;
        u64::try_from((at - time::OffsetDateTime::now_utc()).whole_seconds()).ok()
    })
}

pub fn retry_after(headers: &reqwest::header::HeaderMap) -> Option<Duration> {
    let seconds = retry_seconds(headers.get(reqwest::header::RETRY_AFTER)?.to_str().ok()?)?;
    Some(Duration::from_secs(seconds.min(86_400)))
}

/// The error for an answer that isn't a success: 429 and 5xx pass, and are
/// not asked again for a while; the rest say nothing about the song.
pub fn refused(source: &str, status: u16, wait: Option<Duration>) -> anyhow::Error {
    let message = format!("{source} answered HTTP {status}");
    if status == 429 || status >= 500 {
        Busy {
            message,
            wait: wait.unwrap_or_default().max(Duration::from_secs(15)),
        }
        .into()
    } else {
        anyhow!(message)
    }
}

/// `None` for a 404, the answer when it is a success.
fn answered(source: &str, response: Response) -> Result<Option<Response>> {
    match response.status() {
        reqwest::StatusCode::NOT_FOUND => Ok(None),
        status if status.is_success() => Ok(Some(response)),
        status => Err(refused(
            source,
            status.as_u16(),
            retry_after(response.headers()),
        )),
    }
}

/// Whether an error means a source could not be reached (offline, timed
/// out, connection refused, failing) rather than that it had no lyrics.
pub fn unreachable(error: &anyhow::Error) -> bool {
    error.chain().any(|cause| {
        cause.is::<Unreachable>()
            || cause.is::<Busy>()
            || cause
                .downcast_ref::<reqwest::Error>()
                .is_some_and(|error| error.is_connect() || error.is_timeout() || error.is_request())
    })
}

const SONG_SOURCES_FILE: &str = "song-sources.json";
static SONG_SOURCES: Mutex<Option<std::collections::HashMap<String, String>>> = Mutex::new(None);

fn song_sources_path() -> Result<std::path::PathBuf> {
    Ok(crate::config::data_dir()?
        .join("lyrics")
        .join(SONG_SOURCES_FILE))
}

fn with_song_sources<T>(
    read: impl FnOnce(&mut std::collections::HashMap<String, String>) -> T,
) -> T {
    let mut chosen = SONG_SOURCES
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let chosen = chosen.get_or_insert_with(|| {
        song_sources_path()
            .ok()
            .and_then(|path| std::fs::read(path).ok())
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    });
    read(chosen)
}

/// The source chosen for one song, asked before the usual order.
pub fn song_source(uri: &str) -> Option<String> {
    with_song_sources(|chosen| chosen.get(uri).cloned())
}

/// Chooses a source for one song, or with `None` goes back to the usual order.
pub fn set_song_source(uri: &str, source: Option<&str>) -> Result<()> {
    ensure!(!uri.is_empty(), "No song to choose a source for");
    if let Some(source) = source {
        ensure!(DEFAULT_ORDER.contains(&source), "Unknown lyrics source");
    }
    let saved = with_song_sources(|chosen| {
        match source {
            Some(source) => chosen.insert(uri.to_owned(), source.to_owned()),
            None => chosen.remove(uri),
        };
        serde_json::to_vec_pretty(chosen)
    })?;
    let path = song_sources_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, saved)?;
    Ok(())
}

/// Every song goes back to the usual order.
pub fn clear_song_sources() -> Result<()> {
    with_song_sources(|chosen| chosen.clear());
    match std::fs::remove_file(song_sources_path()?) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

/// Asks one lyrics source by name; shared by the threads asking each.
pub type SourceFetch = Arc<dyn Fn(&str) -> Result<Lyrics> + Send + Sync>;

/// Shown line-synced lyrics while word-synced ones may still come, and asked
/// with `None` as the wait goes on; `false` ends the wait.
pub type Watch<'a> = &'a mut dyn FnMut(Option<&Lyrics>) -> bool;

/// How long line-synced lyrics wait for another source's word sync. Answers
/// after that are saved, so the song has them next time.
const WORD_WAIT: Duration = Duration::from_secs(5);
/// How long the pick waits to learn whether the song has another sync.
const PAIR_WAIT: Duration = Duration::from_secs(8);

/// Queries every enabled source at once and takes the best timing any has:
/// word by word, then by line, then plain. The chosen order settles ties.
pub fn fetch_best(sources: &[String], fetch: SourceFetch, watch: Watch) -> Result<Lyrics> {
    // Answers arrive as each source replies. A pick is made once every
    // source ahead of it has answered, so a slow source further down never
    // holds back word-synced lyrics; it finishes on its own.
    let (sender, answers) = std::sync::mpsc::channel();
    for (index, source) in sources.iter().enumerate() {
        let (sender, fetch, source) = (sender.clone(), fetch.clone(), source.clone());
        std::thread::spawn(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| fetch(&source)))
                .unwrap_or_else(|_| Err(anyhow!("Lyrics source failed")));
            let _ = sender.send((index, result));
        });
    }
    drop(sender);
    let mut results: Vec<Option<Result<Lyrics>>> = sources.iter().map(|_| None).collect();
    let mut shown: Option<std::time::Instant> = None;
    loop {
        match answers.recv_timeout(Duration::from_millis(100)) {
            Ok((index, result)) => results[index] = Some(result),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
        if let Some(pick) = settled(sources, &results, 3) {
            return Ok(pick.clone());
        }
        if results.iter().all(Option::is_some) {
            break;
        }
        match shown {
            Some(since) if since.elapsed() >= WORD_WAIT || !watch(None) => break,
            Some(_) => {}
            None => {
                if let Some(pick) = settled(sources, &results, 2) {
                    if !watch(Some(pick)) {
                        break;
                    }
                    shown = Some(std::time::Instant::now());
                }
            }
        }
    }
    pick_best(sources, &results)
}

/// Checks saved answers one after another on the caller's thread, stopping at
/// the first word-synced one.
pub fn fetch_best_local(sources: &[String], fetch: SourceFetch) -> Result<Lyrics> {
    let mut results: Vec<Option<Result<Lyrics>>> = sources.iter().map(|_| None).collect();
    for (index, source) in sources.iter().enumerate() {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| fetch(source)))
            .unwrap_or_else(|_| Err(anyhow!("Lyrics source failed")));
        results[index] = Some(result);
        if let Some(pick) = settled(sources, &results, 3) {
            return Ok(pick.clone());
        }
    }
    pick_best(sources, &results)
}

/// For the TTML Creator: waits for every source, then takes the first in
/// order with word timing, else the first timed by line, else plain text.
pub fn fetch_best_timing(sources: &[String], fetch: SourceFetch) -> Result<Lyrics> {
    let (sender, answers) = std::sync::mpsc::channel();
    for (index, source) in sources.iter().enumerate() {
        let (sender, fetch, source) = (sender.clone(), fetch.clone(), source.clone());
        std::thread::spawn(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| fetch(&source)))
                .unwrap_or_else(|_| Err(anyhow!("Lyrics source failed")));
            let _ = sender.send((index, result));
        });
    }
    drop(sender);
    let mut results: Vec<Option<Result<Lyrics>>> = sources.iter().map(|_| None).collect();
    while let Ok((index, result)) = answers.recv() {
        results[index] = Some(result);
    }
    pick_best_timing(sources, results)
}

fn pick_best_timing(sources: &[String], results: Vec<Option<Result<Lyrics>>>) -> Result<Lyrics> {
    let mut failure: Option<String> = None;
    let mut found: Vec<Lyrics> = Vec::new();
    for (source, result) in sources.iter().zip(results) {
        match result {
            Some(Ok(lyrics)) if lyrics.instrumental && source == "lyssna" => return Ok(lyrics),
            Some(Ok(lyrics)) if !lyrics.instrumental && quality(&lyrics) > 0 => found.push(lyrics),
            Some(Err(error)) if unreachable(&error) => failure = Some(error.to_string()),
            _ => {}
        }
    }
    let best = found.iter().map(quality).max();
    match best.and_then(|best| found.into_iter().find(|lyrics| quality(lyrics) == best)) {
        Some(lyrics) => Ok(lyrics),
        None => Err(match failure {
            Some(failure) => Unreachable(failure).into(),
            None => anyhow!(NO_LYRICS),
        }),
    }
}

/// How a source's lyrics rank. Only Lyssna's word that a song is
/// instrumental outranks another source's lyrics.
fn rank(source: &str, lyrics: &Lyrics) -> u8 {
    if lyrics.instrumental && source != "lyssna" {
        1
    } else {
        quality(lyrics)
    }
}

/// The first answer in order ranked `least` or higher, once every source
/// ahead of it has answered.
fn settled<'a>(
    sources: &[String],
    results: &'a [Option<Result<Lyrics>>],
    least: u8,
) -> Option<&'a Lyrics> {
    for (source, result) in sources.iter().zip(results) {
        if let Ok(lyrics) = result.as_ref()?
            && rank(source, lyrics) >= least
        {
            return Some(lyrics);
        }
    }
    None
}

/// The best of the sources that answered.
fn pick_best(sources: &[String], results: &[Option<Result<Lyrics>>]) -> Result<Lyrics> {
    let mut best: Option<(u8, &Lyrics)> = None;
    let mut failure: Option<String> = None;
    for (source, result) in sources.iter().zip(results) {
        match result {
            Some(Ok(lyrics)) => {
                let score = rank(source, lyrics);
                if score > best.map_or(0, |(known, _)| known) {
                    best = Some((score, lyrics));
                }
            }
            // Only an unreachable source is worth reporting; the rest
            // simply had no lyrics.
            Some(Err(error)) if unreachable(error) => failure = Some(error.to_string()),
            _ => {}
        }
    }
    best.map(|(_, lyrics)| lyrics.clone())
        .ok_or_else(|| match failure {
            Some(message) => Unreachable(message).into(),
            None => anyhow!(NO_LYRICS),
        })
}

fn first_artist(track: &Track) -> &str {
    track
        .artists
        .first()
        .map(|artist| artist.name.as_str())
        .unwrap_or_default()
}

fn track_id(track: &Track) -> Option<&str> {
    track
        .id
        .as_deref()
        .or_else(|| track.uri.strip_prefix("spotify:track:"))
        .filter(|id| id.len() == 22 && id.bytes().all(|byte| byte.is_ascii_alphanumeric()))
}

/// Lines with no end time end where the next starts, or at the song's end.
fn close_lines(lines: &mut [Line], duration_ms: u64) {
    for index in 0..lines.len() {
        if lines[index].end_ms > lines[index].start_ms {
            continue;
        }
        let next = lines
            .get(index + 1)
            .map(|line| line.start_ms)
            .unwrap_or(duration_ms.max(lines[index].start_ms + 4_000));
        lines[index].end_ms = next.max(lines[index].start_ms + 1);
    }
}

fn plain_lines<'a>(lines: impl Iterator<Item = &'a str>) -> Vec<Line> {
    lines
        .map(str::trim)
        .filter(|text| !text.is_empty() && !is_note_only(text))
        .take(2_000)
        .map(|text| Line {
            text: text.chars().take(500).collect(),
            ..Line::default()
        })
        .collect()
}

fn is_note_only(text: &str) -> bool {
    text.chars()
        .all(|char| char.is_whitespace() || "♪♫♬♩".contains(char))
}

// ---------------------------------------------------------------- LRCLIB

/// Looks the song up on LRCLIB, preferring time-synced lyrics.
pub fn lrclib(client: &Client, track: &Track) -> Result<Lyrics> {
    let raw_artist = first_artist(track);
    ensure!(
        !track.name.is_empty() && !raw_artist.is_empty(),
        "LRCLIB needs a title and artist"
    );
    let is_ytm = track.uri.starts_with("ytm:track:");
    let artist = if is_ytm {
        crate::local_isrc::clean_ytm_artist(raw_artist)
    } else {
        raw_artist.to_owned()
    };
    let titles = if is_ytm {
        crate::local_isrc::ytm_title_candidates(&track.name, &artist)
    } else {
        vec![track.name.clone()]
    };
    for title in titles {
        let mut query = vec![("track_name", title), ("artist_name", artist.clone())];
        if !track.album.name.is_empty() {
            query.push(("album_name", track.album.name.clone()));
        }
        // LRCLIB takes a length within two seconds only, so a miss is asked
        // again without one.
        let mut queries = vec![query.clone()];
        if !is_ytm && track.duration_ms > 0 {
            query.push(("duration", (track.duration_ms / 1000).to_string()));
            queries.insert(0, query);
        }
        for query in queries {
            let response = client
                .get("https://lrclib.net/api/get")
                .query(&query)
                .send()
                .context("LRCLIB is unreachable")?;
            if let Some(response) = answered("LRCLIB", response)? {
                let mut value: Value = response.json().context("LRCLIB returned invalid data")?;
                drop_other_timing(&mut value, track.duration_ms);
                return from_lrclib(&value, track.duration_ms);
            }
        }
    }
    Err(Missing("LRCLIB has no lyrics for this song".into()).into())
}

/// A record of another length has the words, but not the timing, of the
/// song playing.
fn drop_other_timing(record: &mut Value, duration_ms: u64) {
    const TOLERANCE_MS: f64 = 10_000.0;
    if duration_ms > 0
        && record["duration"]
            .as_f64()
            .is_some_and(|length| (length * 1000.0 - duration_ms as f64).abs() > TOLERANCE_MS)
        && record["plainLyrics"]
            .as_str()
            .is_some_and(|text| !text.trim().is_empty())
    {
        record["syncedLyrics"] = Value::Null;
    }
}

/// Converts an LRCLIB record: synced LRC first, then plain text.
pub fn from_lrclib(value: &Value, duration_ms: u64) -> Result<Lyrics> {
    if value["instrumental"].as_bool() == Some(true) {
        return Ok(Lyrics {
            instrumental: true,
            source: "LRCLIB".into(),
            ..Lyrics::default()
        });
    }
    if let Some(synced) = value["syncedLyrics"]
        .as_str()
        .filter(|text| !text.trim().is_empty())
        && let Ok(mut lyrics) = crate::lyrics::parse_lrc(synced, duration_ms)
        && lyrics.synced
    {
        lyrics.source = "LRCLIB".into();
        return Ok(lyrics);
    }
    let plain = value["plainLyrics"]
        .as_str()
        .filter(|text| !text.trim().is_empty())
        .context("LRCLIB has no lyrics for this song")?;
    Ok(Lyrics {
        lines: plain_lines(plain.lines()),
        source: "LRCLIB".into(),
        synced: false,
        ..Lyrics::default()
    })
}

// ------------------------------------------------------------- Unison

use crate::unison::SITE as UNISON;

/// Whether Unison is asked for Spotify songs as well.
pub fn unison_spotify_allowed() -> bool {
    UNISON_SPOTIFY.load(std::sync::atomic::Ordering::Relaxed)
}

/// Community syncs from Better Lyrics' Unison. It is keyed by YouTube video
/// ID; a Spotify song is matched by its ID and ISRC, else title and artist.
pub fn unison(client: &Client, track: &Track, isrc: Option<String>) -> Result<Lyrics> {
    let mut queries = Vec::new();
    let artist = if let Some(video) = track.uri.strip_prefix("ytm:track:") {
        queries.push(vec![("v", video.to_owned())]);
        crate::local_isrc::clean_ytm_artist(first_artist(track))
    } else {
        let id = track
            .uri
            .strip_prefix("spotify:track:")
            .context("Unison needs a YouTube Music or Spotify song")?;
        let mut query = vec![("spotify", id.to_owned())];
        if let Some(isrc) = isrc {
            query.push(("isrc", isrc));
        }
        queries.push(query);
        first_artist(track).to_owned()
    };
    if !track.name.is_empty() && !artist.is_empty() {
        let query = vec![("song", track.name.clone()), ("artist", artist)];
        if track.duration_ms > 0 {
            let mut timed = query.clone();
            timed.push(("duration", (track.duration_ms / 1000).to_string()));
            queries.push(timed);
        }
        queries.push(query);
    }
    for query in queries {
        let response = client
            .get(format!("{UNISON}/lyrics"))
            .query(&query)
            .send()
            .context("Unison is unreachable")?;
        let Some(response) = answered("Unison", response)? else {
            continue;
        };
        let value: Value = response.json().context("Unison returned invalid data")?;
        if let Some(lyrics) = from_unison(&value, track.duration_ms)? {
            return Ok(lyrics);
        }
    }
    Err(Missing("Unison has no lyrics for this song".into()).into())
}

/// Unison's answer, credited to the person who synced it.
pub fn from_unison(value: &Value, duration_ms: u64) -> Result<Option<Lyrics>> {
    if value["success"].as_bool() != Some(true) {
        return Ok(None);
    }
    let data = &value["data"];
    let Some(text) = data["lyrics"]
        .as_str()
        .filter(|text| !text.trim().is_empty())
    else {
        return Ok(None);
    };
    let mut lyrics = match data["format"].as_str() {
        Some("ttml") => crate::lyrics::parse_ttml(text, duration_ms)?,
        Some("lrc") => crate::lyrics::parse_lrc(text, duration_ms)?,
        Some("plain") => Lyrics {
            lines: plain_lines(text.lines()),
            synced: false,
            ..Lyrics::default()
        },
        _ => return Ok(None),
    };
    if lyrics.lines.is_empty() {
        return Ok(None);
    }
    lyrics.source = "Unison".into();
    lyrics.unison = crate::unison::submitter(data);
    lyrics.source_credit = lyrics
        .unison
        .as_ref()
        .map(|submitter| crate::lyrics::SourceCredit {
            text: format!("Synced by {} on Unison", submitter.name),
            url: format!("{UNISON}/curator/{}", submitter.key),
        });
    Ok(Some(lyrics))
}

// ------------------------------------------------------------- Spotify

/// Converts Spotify's color-lyrics answer (line-synced or plain).
pub fn from_spotify(value: &Value, duration_ms: u64) -> Result<Lyrics> {
    let lyrics = &value["lyrics"];
    let rows = lyrics["lines"]
        .as_array()
        .filter(|rows| !rows.is_empty())
        .context("Spotify has no lyrics for this song")?;
    let provider = lyrics["provider"].as_str().unwrap_or_default().trim();
    let source = if provider.eq_ignore_ascii_case("musixmatch") {
        "Spotify (through Musixmatch)".to_owned()
    } else if provider.is_empty() {
        "Spotify".to_owned()
    } else {
        format!("Spotify ({provider})")
    };
    let synced = lyrics["syncType"].as_str() == Some("LINE_SYNCED");
    let mut lines: Vec<Line> = Vec::new();
    for row in rows.iter().take(2_000) {
        let text = row["words"].as_str().unwrap_or_default().trim();
        if text.is_empty() || is_note_only(text) {
            continue;
        }
        let start_ms = row["startTimeMs"]
            .as_str()
            .and_then(|value| value.parse().ok())
            .or_else(|| row["startTimeMs"].as_u64())
            .unwrap_or(0);
        lines.push(Line {
            start_ms: if synced { start_ms } else { 0 },
            text: text.chars().take(500).collect(),
            ..Line::default()
        });
    }
    ensure!(!lines.is_empty(), "Spotify has no lyrics for this song");
    if synced {
        close_lines(&mut lines, duration_ms);
    }
    Ok(Lyrics {
        lines,
        source,
        synced,
        ..Lyrics::default()
    })
}

/// Fetches Spotify's own lyrics through the native session.
pub fn spotify(native: &crate::native::NativeControls, track: &Track) -> Result<Lyrics> {
    let id = track_id(track).context("Spotify lyrics need a Spotify track")?;
    let body = native.lyrics(id)?;
    let value: Value = serde_json::from_slice(&body).context("Spotify returned invalid lyrics")?;
    from_spotify(&value, track.duration_ms)
}

/// Musixmatch is no longer a source; a token saved for it is removed.
pub fn forget_musixmatch_token() {
    if let Ok(entry) = keyring::Entry::new("Lyssna/Musixmatch", "user-token") {
        let _ = entry.delete_credential();
    }
}

// -------------------------------------------------------------- lrc.red

/// lrc.red's terms: name the app, with a link and a contact address.
const LRC_RED_AGENT: &str = concat!(
    "Lyssna/",
    env!("CARGO_PKG_VERSION"),
    " (+https://github.com/LyssLabs/lyssna-app; 145221345+Stormanzanii@users.noreply.github.com)"
);

/// lrc.red marks syncs a model timed on the document's root.
fn timed_by_model(ttml: &str) -> bool {
    roxmltree::Document::parse(ttml).is_ok_and(|document| {
        document
            .root_element()
            .attribute(("http://lrc.red/lyric-ttml-internal", "byModel"))
            == Some("true")
    })
}

/// Whether lrc.red's machine-timed syncs may be shown.
pub fn lrc_red_ai_allowed() -> bool {
    LRC_RED_AI.load(std::sync::atomic::Ordering::Relaxed)
}

/// Looks the song up on lrc.red by its ISRC; its TTML carries word timing,
/// singers and background vocals where the song has them.
pub fn lrc_red(
    client: &Client,
    native: &crate::native::NativeControls,
    track: &Track,
) -> Result<Lyrics> {
    ensure!(!track.is_local, "lrc.red needs a streaming song");
    let isrcs: Vec<String> = if track.uri.starts_with("ytm:track:") {
        crate::local_isrc::resolve_non_spotify_all(client, track)
    } else {
        native.isrc(&track.uri)?.into_iter().collect()
    };
    ensure!(!isrcs.is_empty(), "lrc.red needs the song's ISRC");
    for isrc in isrcs.iter().take(4) {
        let response = client
            .get(format!("https://lrc.red/s/{isrc}.ttml"))
            .header(reqwest::header::USER_AGENT, LRC_RED_AGENT)
            .send()
            .context("lrc.red is unreachable")?;
        let Some(response) = answered("lrc.red", response)? else {
            continue;
        };
        let text = response.text().context("lrc.red returned invalid data")?;
        let mut lyrics = crate::lyrics::parse_ttml(&text, track.duration_ms)?;
        lyrics.source = "lrc.red".into();
        lyrics.timing_by_model = timed_by_model(&text);
        return Ok(lyrics);
    }
    Err(Missing("lrc.red has no lyrics for this song".into()).into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lyrics::Word;

    #[test]
    fn retry_after_reads_seconds_and_dates() {
        assert_eq!(super::retry_seconds(" 12 "), Some(12));
        assert_eq!(super::retry_seconds("soon"), None);
        let later = super::retry_seconds("Wed, 21 Oct 2099 07:28:00 GMT");
        assert!(later.is_some_and(|wait| wait > 86_400));
        assert_eq!(super::retry_seconds("Wed, 21 Oct 2015 07:28:00 GMT"), None);
    }

    #[test]
    fn only_a_refusal_that_passes_counts_as_unreachable() {
        assert!(unreachable(&refused("LRCLIB", 429, None)));
        assert!(unreachable(&refused("LRCLIB", 503, None)));
        assert!(!unreachable(&refused("LRCLIB", 400, None)));
        assert!(!unreachable(&Missing("none".into()).into()));
        let waits = refused("LRCLIB", 429, Some(Duration::from_secs(90)));
        assert_eq!(
            waits.downcast_ref::<Busy>().unwrap().wait,
            Duration::from_secs(90)
        );
    }

    #[test]
    fn lrclib_timing_for_another_length_is_not_used() {
        let mut record =
            json!({"duration": 200.0, "syncedLyrics": "[00:01.00]Hi", "plainLyrics": "Hi"});
        drop_other_timing(&mut record, 205_000);
        assert!(from_lrclib(&record, 205_000).unwrap().synced);
        drop_other_timing(&mut record, 260_000);
        assert!(!from_lrclib(&record, 260_000).unwrap().synced);
    }

    #[test]
    fn a_song_source_must_be_a_known_source() {
        assert!(set_song_source("spotify:track:x", Some("nowhere")).is_err());
        assert!(set_song_source("", Some("lyssna")).is_err());
    }
    use serde_json::json;

    fn timed(words: bool, synced: bool) -> Lyrics {
        Lyrics {
            lines: vec![Line {
                text: "Hi".into(),
                words: if words {
                    vec![Word {
                        start_ms: 0,
                        end_ms: 100,
                        text: "Hi".into(),
                        sung_by: None,
                    }]
                } else {
                    Vec::new()
                },
                ..Line::default()
            }],
            synced,
            ..Lyrics::default()
        }
    }

    #[test]
    fn best_timing_prefers_words_then_lines_in_order() {
        let sources: Vec<String> = ["lyssna", "lrclib", "apple"].map(String::from).into();
        let pick = |answers: [Option<Lyrics>; 3]| {
            let results = answers
                .into_iter()
                .map(|lyrics| Some(lyrics.ok_or_else(|| anyhow!("none"))))
                .collect();
            pick_best_timing(&sources, results).map(|lyrics| quality(&lyrics))
        };
        let line = || Some(timed(false, true));
        let word = || Some(timed(true, true));
        assert_eq!(pick([line(), None, word()]).unwrap(), 3);
        assert_eq!(pick([Some(timed(false, false)), line(), None]).unwrap(), 2);
        assert!(pick([None, None, None]).is_err());
    }

    #[test]
    fn order_keeps_known_sources_once_and_appends_missing() {
        assert_eq!(
            normalize_order(&["lrclib".into(), "bogus".into(), "lrclib".into()]),
            vec![
                "lyssna", "lrclib", "apple", "lrcred", "spotify", "ytmusic", "unison"
            ]
        );
        configure(
            &["lrclib".into(), "musixmatch".into(), "apple".into()],
            &["apple".into()],
            false,
            false,
        );
        assert_eq!(enabled()[..2], ["lyssna", "lrclib"]);
        assert!(!enabled().contains(&"musixmatch".to_owned()));
        assert!(!enabled().contains(&"apple".to_owned()));
    }

    #[test]
    fn new_sources_start_in_the_forks_default_state() {
        let mut disabled = vec!["netease".to_owned(), "musixmatch".to_owned()];
        let order = migrate(
            &["musixmatch".into(), "apple".into(), "netease".into()],
            &mut disabled,
        );
        assert_eq!(
            order,
            [
                "lyssna", "apple", "lrcred", "spotify", "ytmusic", "unison", "lrclib"
            ]
        );
        assert!(!disabled.contains(&"lrcred".to_owned()));
        assert!(!disabled.contains(&"ytmusic".to_owned()));
        assert_eq!(disabled, ["lrclib"]);
        // A source the user turned on is not turned back off.
        let mut chosen = Vec::new();
        migrate(&DEFAULT_ORDER.map(String::from), &mut chosen);
        assert!(chosen.is_empty());
    }

    #[test]
    fn unison_answers_are_credited_to_their_syncer() {
        let answer = serde_json::json!({
            "success": true,
            "data": {
                "format": "lrc",
                "lyrics": "[00:01.00]Hello\n[00:03.00]World",
                "videoId": "xTvyyoF_LZY",
                "submitter": { "keyId": "a".repeat(64), "displayName": " Someone ",
                    "avatarUrl": "https://example.com/a.png" }
            }
        });
        let lyrics = from_unison(&answer, 10_000).unwrap().unwrap();
        assert_eq!(lyrics.source, "Unison");
        assert_eq!(lyrics.lines.len(), 2);
        let credit = lyrics.source_credit.unwrap();
        assert_eq!(credit.text, "Synced by Someone on Unison");
        assert!(credit.url.ends_with(&"a".repeat(64)));
        let submitter = lyrics.unison.unwrap();
        assert_eq!(
            submitter.avatar.as_deref(),
            Some("https://example.com/a.png")
        );
        assert_eq!(submitter.video.as_deref(), Some("xTvyyoF_LZY"));
        let missing = serde_json::json!({ "success": false });
        assert!(from_unison(&missing, 10_000).unwrap().is_none());
    }

    #[test]
    fn unison_needs_a_youtube_music_or_spotify_song() {
        let track = Track {
            uri: "local:track:x".into(),
            ..Track::default()
        };
        assert!(unison(&Client::new(), &track, None).is_err());
    }

    #[test]
    fn ytmusic_skips_spotify_tracks() {
        let track = Track {
            uri: "spotify:track:0VjIjW4GlUZAMYd2vXMi3b".into(),
            ..Track::default()
        };
        assert!(ytmusic(&track).is_err());
    }

    #[test]
    fn the_best_timing_wins_and_order_settles_ties() {
        let order: Vec<String> = ["lyssna", "apple", "lrclib"].map(String::from).to_vec();
        let pick = |lyssna: Lyrics, apple: Lyrics| {
            fetch_best(
                &order,
                Arc::new(move |source: &str| match source {
                    "lyssna" => Ok(lyssna.clone()),
                    "apple" => Ok(apple.clone()),
                    _ => Ok(by_line("lrclib")),
                }),
                &mut |_| true,
            )
            .unwrap()
        };
        let instrumental = |source: &str| Lyrics {
            instrumental: true,
            source: source.into(),
            ..Lyrics::default()
        };
        let (word, line) = (|id| gapped(id, 0), by_line);
        assert_eq!(pick(line("lyssna"), word("apple")).source, "apple");
        assert_eq!(pick(word("lyssna"), word("apple")).source, "lyssna");
        assert_eq!(pick(line("lyssna"), line("apple")).source, "lyssna");
        assert_eq!(
            pick(timed(false, false), Lyrics::default()).source,
            "lrclib"
        );
        assert!(pick(instrumental("lyssna"), word("apple")).instrumental);
        assert_eq!(pick(line("lyssna"), instrumental("apple")).source, "lyssna");
        let failing = fetch_best(
            &order,
            Arc::new(|_: &str| Err(anyhow!("down"))),
            &mut |_| true,
        );
        assert!(failing.is_err());
    }

    #[test]
    fn a_slow_later_source_never_holds_back_word_synced_lyrics() {
        let order: Vec<String> = ["lrcred", "lrclib"].map(String::from).to_vec();
        let started = std::time::Instant::now();
        let pick = fetch_best(
            &order,
            Arc::new(|source: &str| {
                if source == "lrclib" {
                    std::thread::sleep(std::time::Duration::from_secs(3));
                }
                Ok(timed(true, true))
            }),
            &mut |_| true,
        )
        .unwrap();
        assert!(!pick.lines[0].words.is_empty());
        assert!(started.elapsed() < std::time::Duration::from_secs(1));
    }

    fn gapped(source: &str, gap_ms: u64) -> Lyrics {
        let line = |start_ms: u64| Line {
            text: "Hi".into(),
            start_ms,
            end_ms: start_ms + 1000,
            words: vec![Word {
                start_ms,
                end_ms: start_ms + 1000,
                text: "Hi".into(),
                sung_by: None,
            }],
            ..Line::default()
        };
        Lyrics {
            lines: vec![line(0), line(1000 + gap_ms)],
            synced: true,
            source: source.into(),
            ..Lyrics::default()
        }
    }

    #[test]
    fn missing_lyrics_differ_from_unreachable_sources() {
        let order: Vec<String> = ["lrcred", "apple"].map(String::from).to_vec();
        let missing = fetch_best(
            &order,
            Arc::new(|_: &str| Err(anyhow!("No match"))),
            &mut |_| true,
        )
        .err()
        .unwrap();
        assert_eq!(missing.to_string(), NO_LYRICS);
        assert!(!unreachable(&missing));
        let offline = fetch_best(
            &order,
            Arc::new(|source: &str| match source {
                "lrcred" => Err(Unreachable("lrc.red is unreachable".into()).into()),
                _ => Err(anyhow!("No match")),
            }),
            &mut |_| true,
        )
        .err()
        .unwrap();
        assert!(unreachable(&offline));
        assert_eq!(offline.to_string(), "lrc.red is unreachable");
    }

    fn by_line(source: &str) -> Lyrics {
        let mut lyrics = gapped(source, 0);
        lyrics.lines.iter_mut().for_each(|line| line.words.clear());
        lyrics
    }

    #[test]
    fn line_synced_lyrics_show_while_a_word_sync_is_awaited() {
        let order = ["apple", "lrcred"].map(String::from);
        let fetch: SourceFetch = Arc::new(|source: &str| {
            if source == "lrcred" {
                std::thread::sleep(Duration::from_millis(400));
                return Ok(gapped(source, 0));
            }
            Ok(by_line(source))
        });
        let mut shown = Vec::new();
        let pick = fetch_best(&order, fetch.clone(), &mut |lyrics| {
            shown.extend(lyrics.map(|lyrics| lyrics.source.clone()));
            true
        });
        assert_eq!(pick.unwrap().source, "lrcred");
        assert_eq!(shown, ["apple"]);
        // A newer song ends the wait with what there is.
        let pick = fetch_best(&order, fetch, &mut |lyrics| lyrics.is_some());
        assert_eq!(pick.unwrap().source, "apple");
    }

    #[test]
    fn the_other_sync_is_offered_or_preferred() {
        let named = |source: &str| {
            let mut lyrics = gapped(source, 0);
            lyrics.source = source.replace("apple", "apple_music");
            lyrics
        };
        let fetch: SourceFetch = Arc::new(move |source: &str| Ok(named(source)));
        let paired = |lyrics, prefer| {
            let pick = pair(lyrics, prefer, fetch.clone(), &mut |_| true);
            (pick.source, pick.other_sync)
        };
        let is = |source: &str, other: &str| (source.to_owned(), Some(other.to_owned()));
        assert_eq!(paired(named("lyssna"), false), is("lyssna", "apple"));
        assert_eq!(paired(named("lyssna"), true), is("apple_music", "lyssna"));
        assert_eq!(paired(named("apple"), false), is("apple_music", "lyssna"));
        assert_eq!(paired(named("spotify"), true).1, None);
        // Apple Music timed only by line is not worth offering.
        let by_lines: SourceFetch = Arc::new(|source: &str| Ok(by_line(source)));
        let pick = pair(named("lyssna"), true, by_lines, &mut |_| true);
        assert_eq!((pick.source.as_str(), pick.other_sync), ("lyssna", None));
    }

    #[test]
    fn lrc_red_marks_model_timed_syncs() {
        let ttml = |by_model: &str| {
            format!(
                r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:lrc="http://lrc.red/lyric-ttml-internal" lrc:byModel="{by_model}"><body><div><p begin="0s" end="1s">Hi</p></div></body></tt>"#
            )
        };
        assert!(timed_by_model(&ttml("true")));
        assert!(!timed_by_model(&ttml("false")));
        assert!(!timed_by_model("<tt/>"));
    }

    #[test]
    fn apple_never_replaces_word_synced_lyssna_lyrics() {
        let order: Vec<String> = ["lyssna", "apple"].map(String::from).to_vec();
        let started = std::time::Instant::now();
        let pick = fetch_best(
            &order,
            Arc::new(|source: &str| {
                if source == "apple" {
                    std::thread::sleep(std::time::Duration::from_secs(3));
                }
                Ok(gapped(source, 0))
            }),
            &mut |_| true,
        )
        .unwrap();
        assert_eq!(pick.source, "lyssna");
        assert!(started.elapsed() < std::time::Duration::from_secs(1));
    }

    #[test]
    fn lrclib_prefers_synced_lyrics_and_falls_back_to_plain() {
        let synced = from_lrclib(
            &json!({"syncedLyrics":"[00:01.00]Hello\n[00:03.50]World","plainLyrics":"Hello\nWorld"}),
            10_000,
        )
        .unwrap();
        assert!(synced.synced);
        assert_eq!(synced.lines[1].start_ms, 3_500);
        let plain = from_lrclib(&json!({"plainLyrics":"Hello\nWorld"}), 0).unwrap();
        assert!(!plain.synced);
        assert!(
            from_lrclib(&json!({"instrumental":true}), 0)
                .unwrap()
                .instrumental
        );
        assert!(from_lrclib(&json!({}), 0).is_err());
    }

    #[test]
    fn spotify_lines_end_where_the_next_begins() {
        let lyrics = from_spotify(
            &json!({"lyrics":{"syncType":"LINE_SYNCED","provider":"MusixMatch","lines":[
                {"startTimeMs":"1000","words":"Hello"},
                {"startTimeMs":"2000","words":"♪"},
                {"startTimeMs":"3000","words":"World"}]}}),
            10_000,
        )
        .unwrap();
        assert_eq!(lyrics.source, "Spotify (through Musixmatch)");
        assert_eq!(lyrics.lines.len(), 2);
        assert_eq!(lyrics.lines[0].end_ms, 3_000);
        assert_eq!(lyrics.lines[1].end_ms, 10_000);
    }

    /// Live check against the real services: `cargo test live_sources -- --ignored`.
    #[test]
    #[ignore]
    fn live_sources() {
        let client = crate::auth::http_client().unwrap();
        let track = Track {
            uri: "spotify:track:0VjIjW4GlUZAMYd2vXMi3b".into(),
            id: Some("0VjIjW4GlUZAMYd2vXMi3b".into()),
            name: "Blinding Lights".into(),
            artists: vec![crate::model::Artist {
                name: "The Weeknd".into(),
                ..Default::default()
            }],
            album: crate::model::Album {
                name: "After Hours".into(),
                ..Default::default()
            },
            duration_ms: 200_040,
            ..Default::default()
        };
        match lrclib(&client, &track) {
            Ok(lyrics) => println!(
                "lrclib: quality {} lines {}",
                quality(&lyrics),
                lyrics.lines.len()
            ),
            Err(error) => println!("lrclib: {error}"),
        }
    }
}
