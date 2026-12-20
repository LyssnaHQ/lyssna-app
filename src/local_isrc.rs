//! Local files have no Spotify ID, so Lyssna's lyrics for them are found by
//! the recording's ISRC: the file's own tag when it has one, a match made by
//! hand, or one found by title, artist and length. A found match counts only
//! when every candidate that fits agrees on one ISRC.

use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};

use anyhow::{Context, Result, bail};
use reqwest::{StatusCode, blocking::Client};
use serde::{Deserialize, Serialize};

use crate::model::Track;

/// How far a candidate's length may be from the file's.
const LENGTH_SLACK_MS: u64 = 2_000;
/// More fitting candidates than this is too vague to pick from.
const MOST_CANDIDATES: usize = 5;
/// A miss is searched again after this; a find is kept longer.
const MISS_FOR: Duration = Duration::from_secs(60);
const FIND_FOR: Duration = Duration::from_secs(30 * 60);
const MATCHES_FILE: &str = "local-isrc.json";

/// `AA-BB1-23-45678` and `aabb12345678` read as `AABB12345678`.
pub fn normalize(value: &str) -> Option<String> {
    let code: String = value
        .chars()
        .filter(|c| !matches!(c, '-' | ' '))
        .collect::<String>()
        .to_ascii_uppercase();
    let bytes = code.as_bytes();
    (bytes.len() == 12
        && bytes[..2].iter().all(u8::is_ascii_alphabetic)
        && bytes[2..5].iter().all(u8::is_ascii_alphanumeric)
        && bytes[5..].iter().all(u8::is_ascii_digit))
    .then_some(code)
}

fn comparable(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn album_name(text: &str) -> String {
    let name = comparable(text);
    ["- single", "- ep"]
        .iter()
        .find_map(|suffix| name.strip_suffix(suffix))
        .map(|name| name.trim_end().to_owned())
        .unwrap_or(name)
}

/// What a candidate must agree with.
struct Details {
    title: String,
    artist: String,
    album: String,
    length: u64,
    /// Changes when the file's details do, so a saved match is dropped.
    key: String,
}

impl Details {
    fn of(track: &Track) -> Option<Self> {
        let artist = track.artists.first()?.name.trim();
        if track.name.trim().is_empty() || artist.is_empty() || track.duration_ms == 0 {
            return None;
        }
        let (title, artist, album) = (
            comparable(&track.name),
            comparable(artist),
            album_name(&track.album.name),
        );
        let key = format!(
            "{title}\u{1f}{artist}\u{1f}{album}\u{1f}{}",
            track.duration_ms / 1000
        );
        Some(Self {
            title,
            artist,
            album,
            length: track.duration_ms,
            key,
        })
    }

    fn fits(&self, title: &str, artists: &[&str], length: Option<u64>) -> bool {
        comparable(title) == self.title
            && artists.iter().any(|name| comparable(name) == self.artist)
            && length.is_some_and(|length| length.abs_diff(self.length) <= LENGTH_SLACK_MS)
    }
}

/// One candidate recording: its albums and the ISRCs it carries.
struct Candidate {
    albums: Vec<String>,
    isrcs: Vec<String>,
}

/// The one ISRC the fitting candidates agree on. Candidates on the file's
/// album win when there are any; too many, or a disagreement, is no answer.
fn agreed(details: &Details, candidates: Vec<Candidate>) -> Option<String> {
    let same_album: Vec<&Candidate> = if details.album.is_empty() {
        Vec::new()
    } else {
        candidates
            .iter()
            .filter(|candidate| {
                candidate
                    .albums
                    .iter()
                    .any(|name| album_name(name) == details.album)
            })
            .collect()
    };
    let chosen: Vec<&Candidate> = if same_album.is_empty() {
        candidates.iter().collect()
    } else {
        same_album
    };
    if chosen.is_empty() || chosen.len() > MOST_CANDIDATES {
        return None;
    }
    let mut codes = chosen.iter().map(|candidate| {
        let mut own: Vec<String> = candidate
            .isrcs
            .iter()
            .filter_map(|code| normalize(code))
            .collect();
        own.sort();
        own.dedup();
        own
    });
    let first = codes.next()?;
    let [isrc] = first.as_slice() else {
        return None;
    };
    codes
        .all(|other| other.as_slice() == [isrc.clone()])
        .then(|| isrc.clone())
}

#[derive(Deserialize)]
struct Resolved {
    #[serde(default)]
    tracks: Vec<CatalogueTrack>,
}

#[derive(Deserialize)]
struct CatalogueSong {
    #[serde(default)]
    has_lyrics: bool,
}

#[derive(Default, Deserialize)]
struct CatalogueTrack {
    #[serde(default)]
    spotify_id: Option<String>,
    #[serde(default)]
    title: String,
    #[serde(default)]
    artists: Vec<String>,
    #[serde(default)]
    album: Option<String>,
    #[serde(default)]
    duration_ms: Option<u64>,
    #[serde(default)]
    cover_url: Option<String>,
    #[serde(default)]
    isrcs: Vec<String>,
    #[serde(default)]
    song: Option<CatalogueSong>,
}

/// Lyssna's catalogue: a Spotify link, an ISRC or words.
fn catalogue(client: &Client, query: &str) -> Result<Vec<CatalogueTrack>> {
    let response = crate::lyssna_account::keyed(
        client.get(format!("{}/v1/tracks/resolve", crate::lyssna_account::API)),
    )
    .query(&[("q", query)])
    .send()
    .context("Cannot reach Lyssna")?;
    if response.status() == StatusCode::NOT_FOUND {
        return Ok(Vec::new());
    }
    if !response.status().is_success() {
        bail!(
            "Lyssna's catalogue answered HTTP {}",
            response.status().as_u16()
        );
    }
    Ok(response.json::<Resolved>()?.tracks)
}

pub(crate) struct SpotifyCatalogueTrack {
    pub track: Track,
    pub isrcs: Vec<String>,
}

/// Resolves Spotify metadata through Lyssna's public catalogue.
pub(crate) fn spotify_catalogue(
    client: &Client,
    query: &str,
) -> Result<Vec<SpotifyCatalogueTrack>> {
    Ok(catalogue(client, query)?
        .into_iter()
        .filter_map(|item| {
            let id = item
                .spotify_id
                .filter(|id| crate::providers::is_valid_spotify_id(id))?;
            let isrcs: Vec<_> = item
                .isrcs
                .iter()
                .filter_map(|isrc| normalize(isrc))
                .collect();
            let artists = item
                .artists
                .into_iter()
                .map(|name| crate::model::Artist {
                    name,
                    ..Default::default()
                })
                .collect();
            let track = Track {
                uri: format!("spotify:track:{id}"),
                id: Some(id),
                name: item.title,
                artists,
                album: crate::model::Album {
                    name: item.album.unwrap_or_default(),
                    images: item
                        .cover_url
                        .filter(|url| url.starts_with("https://"))
                        .into_iter()
                        .map(|url| crate::model::Artwork { url, width: None })
                        .collect(),
                    ..Default::default()
                },
                duration_ms: item.duration_ms.unwrap_or_default(),
                isrc: isrcs.first().cloned(),
                provider: Some(crate::providers::ProviderId::Spotify),
                ..Default::default()
            };
            Some(SpotifyCatalogueTrack { track, isrcs })
        })
        .collect())
}

pub(crate) fn spotify_catalogue_track(
    client: &Client,
    uri: &str,
) -> Result<Option<SpotifyCatalogueTrack>> {
    let id = uri
        .strip_prefix("spotify:track:")
        .filter(|id| crate::providers::is_valid_spotify_id(id))
        .context("Invalid Spotify track")?;
    Ok(spotify_catalogue(client, id)?
        .into_iter()
        .find(|entry| entry.track.uri == uri))
}

#[derive(Deserialize)]
struct Recordings {
    #[serde(default)]
    recordings: Vec<Recording>,
}

#[derive(Deserialize)]
struct Recording {
    #[serde(default)]
    title: String,
    #[serde(default)]
    length: Option<u64>,
    #[serde(default)]
    isrcs: Vec<String>,
    #[serde(default, rename = "artist-credit")]
    credit: Vec<Credit>,
    #[serde(default)]
    releases: Vec<Release>,
}

#[derive(Deserialize)]
struct Credit {
    #[serde(default)]
    name: String,
    #[serde(default)]
    artist: Option<CreditArtist>,
}

#[derive(Deserialize)]
struct CreditArtist {
    #[serde(default)]
    name: String,
}

#[derive(Deserialize)]
struct Release {
    #[serde(default)]
    title: String,
}

/// MusicBrainz's public search, for recordings that carry an ISRC.
fn musicbrainz(client: &Client, title: &str, artist: &str) -> Result<Vec<Recording>> {
    let quote = |text: &str| text.replace('\\', "\\\\").replace('"', "\\\"");
    let query = format!(
        "recording:\"{}\" AND artist:\"{}\" AND isrc:[* TO *]",
        quote(title),
        quote(artist)
    );
    let response = client
        .get("https://musicbrainz.org/ws/2/recording")
        .query(&[("query", query.as_str()), ("fmt", "json"), ("limit", "15")])
        .timeout(Duration::from_secs(5))
        .send()
        .context("Cannot reach MusicBrainz")?;
    if !response.status().is_success() {
        bail!("MusicBrainz answered HTTP {}", response.status().as_u16());
    }
    Ok(response.json::<Recordings>()?.recordings)
}

fn search(client: &Client, track: &Track, details: &Details) -> Option<String> {
    let artist = track.artists.first()?.name.trim();
    let query = format!("{} {artist}", track.name.trim());
    let found: Vec<Candidate> = catalogue(client, &query)
        .unwrap_or_default()
        .into_iter()
        .filter(|item| {
            let artists: Vec<&str> = item.artists.iter().map(String::as_str).collect();
            details.fits(&item.title, &artists, item.duration_ms)
        })
        .map(|item| Candidate {
            albums: item.album.into_iter().collect(),
            isrcs: item.isrcs,
        })
        .collect();
    if found.iter().any(|candidate| !candidate.isrcs.is_empty()) {
        return agreed(details, found);
    }
    let found: Vec<Candidate> = musicbrainz(client, track.name.trim(), artist)
        .unwrap_or_default()
        .into_iter()
        .filter(|item| {
            let artists: Vec<&str> = item
                .credit
                .iter()
                .flat_map(|credit| {
                    [
                        Some(credit.name.as_str()),
                        credit.artist.as_ref().map(|artist| artist.name.as_str()),
                    ]
                })
                .flatten()
                .collect();
            details.fits(&item.title, &artists, item.length)
        })
        .map(|item| Candidate {
            albums: item
                .releases
                .into_iter()
                .map(|release| release.title)
                .collect(),
            isrcs: item.isrcs,
        })
        .collect();
    agreed(details, found)
}

#[derive(Default, Deserialize, Serialize)]
struct Saved {
    key: String,
    isrc: String,
}

fn matches_path() -> Result<PathBuf> {
    Ok(crate::config::data_dir()?.join(MATCHES_FILE))
}

fn saved_matches() -> HashMap<String, Saved> {
    matches_path()
        .ok()
        .and_then(|path| fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn save_match(uri: &str, saved: Saved) -> Result<()> {
    let path = matches_path()?;
    let mut all = saved_matches();
    all.insert(uri.to_owned(), saved);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&path, serde_json::to_vec_pretty(&all)?)?;
    Ok(())
}

/// Each search's answer and when it ends, by the file's details.
type Found = HashMap<String, (Option<String>, Instant)>;
static FOUND: Mutex<Option<Found>> = Mutex::new(None);
type FoundAll = HashMap<String, (Vec<String>, Instant)>;
static FOUND_ALL: Mutex<Option<FoundAll>> = Mutex::new(None);

const YTM_NOISE_TAGS: &[&str] = &[
    "official music video",
    "official lyric video",
    "official audio",
    "official video",
    "music video",
    "lyric video",
    "audio only",
    "official visualizer",
    "visualizer",
    "visualiser",
    "lyrics",
    "audio",
    "hd",
    "4k",
    "hq",
    "explicit",
    "clean",
];

fn alnum_words(text: &str) -> String {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn strip_quotes(text: &str) -> &str {
    text.trim()
        .trim_matches(|c| matches!(c, '"' | '\'' | '“' | '”' | '‘' | '’'))
        .trim()
}

/// Cleans a YouTube Music channel/artist label (e.g. `"Artist - Topic"`, `"ArtistVEVO"`).
pub(crate) fn clean_ytm_artist(raw: &str) -> String {
    let trimmed = raw.trim();
    for suffix in [" - Topic", " - topic", " VEVO", "VEVO", " - Official"] {
        if let Some(head) = trimmed.strip_suffix(suffix) {
            let head = head.trim();
            if !head.is_empty() {
                return head.to_owned();
            }
        }
    }
    trimmed.to_owned()
}

/// Produces cleaned title candidates for a YouTube Music track or video title
/// (stripping video/audio noise tags, quotes, `"Artist - Title"`, and subtitle suffixes).
pub(crate) fn ytm_title_candidates(raw_title: &str, raw_artist: &str) -> Vec<String> {
    let mut cleaned = String::with_capacity(raw_title.len());
    let chars: Vec<char> = raw_title.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '(' || chars[i] == '[' {
            let close = if chars[i] == '(' { ')' } else { ']' };
            if let Some(end) = chars[i + 1..].iter().position(|&c| c == close) {
                let inner: String = chars[i + 1..i + 1 + end].iter().collect();
                let words = alnum_words(&inner);
                let is_noise = YTM_NOISE_TAGS.iter().any(|&tag| words == tag)
                    || words.starts_with("feat ")
                    || words.starts_with("ft ")
                    || words.starts_with("featuring ")
                    || words.starts_with("official ");
                if is_noise {
                    i += end + 2;
                    continue;
                }
            }
        }
        cleaned.push(chars[i]);
        i += 1;
    }

    let artist_norm = alnum_words(&clean_ytm_artist(raw_artist));
    let mut out = Vec::new();
    let mut push = |candidate: &str| {
        let s = strip_quotes(candidate);
        if !s.is_empty() && !out.iter().any(|old: &String| old.eq_ignore_ascii_case(s)) {
            out.push(s.to_owned());
        }
    };

    push(&cleaned);
    for sep in [" - ", " – ", " — ", " | "] {
        if let Some((head, tail)) = cleaned.split_once(sep) {
            let head_clean = strip_quotes(head);
            let tail_clean = strip_quotes(tail);
            if !artist_norm.is_empty() && alnum_words(head_clean) == artist_norm {
                push(tail_clean);
            } else {
                push(head_clean);
            }
        }
    }
    out
}

fn ytm_artist_matches(candidate_artists: &[&str], target_artist: &str) -> bool {
    let target = alnum_words(target_artist);
    if target.is_empty() {
        return false;
    }
    candidate_artists.iter().any(|name| {
        let norm = alnum_words(name);
        !norm.is_empty() && (norm == target || norm.contains(&target) || target.contains(&norm))
    })
}

fn pick_best_ytm_catalogue_isrcs(
    items: &[CatalogueTrack],
    title_norms: &[String],
    artist: &str,
    duration_ms: u64,
) -> Vec<String> {
    const STRICT_SLACK_MS: u64 = 3_000;
    // Music videos (e.g. official videos with skits/outros) can differ from studio cuts by 30-60s.
    const VIDEO_SLACK_MS: u64 = 90_000;
    const MAX_ISRCS: usize = 4;

    let mut matches: Vec<(bool, bool, bool, u64, Vec<String>)> = Vec::new();
    for item in items {
        let title_norm = alnum_words(&item.title);
        if !title_norms.iter().any(|t| t == &title_norm) {
            continue;
        }
        let artists: Vec<&str> = item.artists.iter().map(String::as_str).collect();
        if !ytm_artist_matches(&artists, artist) {
            continue;
        }
        let diff = match (duration_ms, item.duration_ms) {
            (d, Some(item_d)) if d > 0 && item_d > 0 => d.abs_diff(item_d),
            _ => 0,
        };
        if duration_ms > 0 && item.duration_ms.is_some() && diff > VIDEO_SLACK_MS {
            continue;
        }
        let mut codes: Vec<String> = item.isrcs.iter().filter_map(|c| normalize(c)).collect();
        codes.sort();
        codes.dedup();
        if codes.is_empty() {
            continue;
        }
        let has_lyrics = item.song.as_ref().is_some_and(|s| s.has_lyrics);
        let primary_artist_match = artists
            .first()
            .is_some_and(|first| ytm_artist_matches(&[*first], artist));
        let strict_len = diff <= STRICT_SLACK_MS;
        matches.push((has_lyrics, primary_artist_match, strict_len, diff, codes));
    }

    // Prefer recordings that already have lyrics on Lyssna, then primary-artist matches
    // (avoiding remixes where the original artist is credited second), then exact duration,
    // then closest length.
    matches.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| b.2.cmp(&a.2))
            .then_with(|| a.3.cmp(&b.3))
    });

    // Collect up to 4 unique ISRCs across all matching candidates in ranked order so regional
    // releases and studio/video pairs are all tried.
    let mut out = Vec::new();
    for (_, _, _, _, codes) in matches {
        for code in codes {
            if !out.contains(&code) {
                out.push(code);
                if out.len() >= MAX_ISRCS {
                    return out;
                }
            }
        }
    }
    out
}

fn search_ytm_isrcs(client: &Client, track: &Track) -> Vec<String> {
    let Some(raw_artist) = track.artists.first().map(|a| a.name.trim()) else {
        return Vec::new();
    };
    let artist = clean_ytm_artist(raw_artist);
    let titles = ytm_title_candidates(&track.name, &artist);
    if titles.is_empty() || artist.is_empty() {
        return Vec::new();
    }
    let title_norms: Vec<String> = titles.iter().map(|t| alnum_words(t)).collect();

    for title in &titles {
        let query = format!("{title} {artist}");
        if let Ok(items) = catalogue(client, &query) {
            let codes =
                pick_best_ytm_catalogue_isrcs(&items, &title_norms, &artist, track.duration_ms);
            if !codes.is_empty() {
                return codes;
            }
        }
    }

    // Fallback to MusicBrainz with cleaned title/artist.
    for title in &titles {
        if let Ok(recs) = musicbrainz(client, title, &artist) {
            let mut best: Option<(u64, Vec<String>)> = None;
            for rec in recs {
                let rec_title = alnum_words(&rec.title);
                if !title_norms.iter().any(|t| t == &rec_title) {
                    continue;
                }
                let artists: Vec<&str> = rec
                    .credit
                    .iter()
                    .flat_map(|c| {
                        [
                            Some(c.name.as_str()),
                            c.artist.as_ref().map(|a| a.name.as_str()),
                        ]
                    })
                    .flatten()
                    .collect();
                if !ytm_artist_matches(&artists, &artist) {
                    continue;
                }
                let diff = match (track.duration_ms, rec.length) {
                    (d, Some(len)) if d > 0 && len > 0 => d.abs_diff(len),
                    _ => 0,
                };
                if track.duration_ms > 0 && rec.length.is_some() && diff > 30_000 {
                    continue;
                }
                let mut codes: Vec<String> =
                    rec.isrcs.iter().filter_map(|c| normalize(c)).collect();
                codes.sort();
                codes.dedup();
                if !codes.is_empty() && best.as_ref().is_none_or(|(d, _)| diff < *d) {
                    best = Some((diff, codes));
                }
            }
            if let Some((_, codes)) = best {
                return codes;
            }
        }
    }

    Vec::new()
}

/// The YouTube Music upload of a Spotify recording: the first search result
/// whose ISRCs include one of the recording's, else one with the same title
/// and artist, and the same length when YouTube Music gives one.
pub(crate) fn ytm_match_for_recording(
    client: &Client,
    recording: &Track,
    isrcs: &[String],
    results: &[Track],
) -> Option<String> {
    let close = |candidate: &&Track| {
        candidate.uri.starts_with("ytm:track:")
            && (recording.duration_ms == 0
                || candidate.duration_ms == 0
                || candidate.duration_ms.abs_diff(recording.duration_ms) <= 10_000)
    };
    let candidates: Vec<&Track> = results.iter().filter(close).take(5).collect();
    if !isrcs.is_empty() {
        // Each check is a network lookup; the match is nearly always among the
        // first results.
        for candidate in candidates.iter().take(2) {
            if resolve_non_spotify_all(client, candidate)
                .iter()
                .any(|code| isrcs.contains(code))
            {
                return Some(candidate.uri.clone());
            }
        }
    }
    same_recording(recording, &candidates).map(|candidate| candidate.uri.clone())
}

fn same_recording<'a>(recording: &Track, candidates: &[&'a Track]) -> Option<&'a Track> {
    // Spotify names remasters "Title - Remastered 2011"; YouTube Music
    // usually lists the plain title.
    let base = |name: &str| {
        let name = name.split(" - ").next().unwrap_or(name);
        alnum_words(name.split(" (").next().unwrap_or(name))
    };
    let title = base(&recording.name);
    let artist = recording
        .artists
        .first()
        .map(|artist| alnum_words(&clean_ytm_artist(&artist.name)));
    let same = |candidate: &&Track, title_of: &dyn Fn(&str) -> String, title: &str| {
        title_of(&candidate.name) == title
            && artist.as_ref().is_none_or(|artist| {
                candidate
                    .artists
                    .iter()
                    .any(|other| alnum_words(&clean_ytm_artist(&other.name)) == *artist)
            })
            // YouTube Music search often leaves the length out.
            && (recording.duration_ms == 0
                || candidate.duration_ms == 0
                || candidate.duration_ms.abs_diff(recording.duration_ms) <= 2_000)
    };
    let full = alnum_words(&recording.name);
    candidates
        .iter()
        .copied()
        .find(|candidate| same(candidate, &alnum_words, &full))
        .or_else(|| {
            candidates
                .iter()
                .copied()
                .find(|candidate| same(candidate, &base, &title))
        })
}

/// The ISRC Lyssna knows a local file by, if it can be told.
pub fn isrc(client: &Client, track: &Track) -> Option<String> {
    if !track.is_local {
        return None;
    }
    resolve_for_track(client, track)
}

/// Matches an upload by the recording's artist, title and duration. The
/// broader video matches used for lyric lookup can include different edits.
pub(crate) fn ytm_submission_isrc(client: &Client, track: &Track) -> Option<String> {
    if let Some(code) = track.isrc.as_deref().and_then(normalize) {
        return Some(code);
    }
    let mut recording = track.clone();
    let artist = recording.artists.first_mut()?;
    artist.name = clean_ytm_artist(&artist.name);
    let title =
        crate::providers::ytm::innertube::strip_artist_from_title(&track.name, &artist.name);
    recording.name = ytm_title_candidates(&title, &artist.name)
        .into_iter()
        .next()?;
    resolve_for_track(client, &recording)
}

/// Resolves all matching ISRCs for any non-Spotify track (local files, YouTube Music, or future
/// providers). For YouTube Music tracks, normalizes YouTube-formatted video/channel names and
/// returns all regional ISRCs of the matched recording.
pub fn resolve_non_spotify_all(client: &Client, track: &Track) -> Vec<String> {
    if !track.is_local && track.uri.starts_with("spotify:track:") {
        return Vec::new();
    }
    if let Some(tagged) = track.isrc.as_deref().and_then(normalize) {
        return vec![tagged];
    }
    if !track.uri.starts_with("ytm:track:") {
        return resolve_for_track(client, track).into_iter().collect();
    }
    let cache_key = format!(
        "ytm\u{1f}{}\u{1f}{}\u{1f}{}",
        track.uri,
        comparable(&track.name),
        track.duration_ms / 1000
    );
    if let Ok(found) = FOUND_ALL.lock()
        && let Some((codes, until)) = found.as_ref().and_then(|map| map.get(&cache_key))
        && Instant::now() < *until
    {
        return codes.clone();
    }
    let codes = search_ytm_isrcs(client, track);
    if let Ok(mut found) = FOUND_ALL.lock() {
        let map = found.get_or_insert_with(HashMap::new);
        let now = Instant::now();
        map.retain(|_, (_, until)| now < *until);
        let keep = if codes.is_empty() { MISS_FOR } else { FIND_FOR };
        map.insert(cache_key, (codes.clone(), now + keep));
    }
    codes
}

/// Resolves an ISRC for any non-Spotify track (local files, YouTube Music, or future
/// providers) by embedded tag, saved match, Lyssna catalogue, or MusicBrainz agreement.
pub fn resolve_non_spotify(client: &Client, track: &Track) -> Option<String> {
    resolve_non_spotify_all(client, track).into_iter().next()
}

fn resolve_for_track(client: &Client, track: &Track) -> Option<String> {
    if let Some(tagged) = track.isrc.as_deref().and_then(normalize) {
        return Some(tagged);
    }
    let details = Details::of(track)?;
    if let Some(saved) = saved_matches().remove(&track.uri)
        && saved.key == details.key
        && let Some(isrc) = normalize(&saved.isrc)
    {
        return Some(isrc);
    }
    if let Ok(found) = FOUND.lock()
        && let Some((isrc, until)) = found.as_ref().and_then(|found| found.get(&details.key))
        && Instant::now() < *until
    {
        return isrc.clone();
    }
    let isrc = search(client, track, &details);
    if let Ok(mut found) = FOUND.lock() {
        let found = found.get_or_insert_with(HashMap::new);
        let now = Instant::now();
        found.retain(|_, (_, until)| now < *until);
        let keep = if isrc.is_some() { FIND_FOR } else { MISS_FOR };
        found.insert(details.key, (isrc.clone(), now + keep));
    }
    isrc
}

/// A match made by hand from an ISRC or a Spotify track link, kept only when
/// Lyssna's catalogue has that recording with the file's title, artist and
/// length.
pub fn match_by_hand(client: &Client, track: &Track, value: &str) -> Result<String> {
    if !track.is_local {
        bail!("Only local files are matched by hand");
    }
    let Some(details) = Details::of(track) else {
        bail!("The local file needs a title, artist and length to check a match");
    };
    let value = value.trim();
    let isrc = normalize(value);
    let spotify = spotify_track_id(value);
    let Some(query) = isrc.clone().or(spotify) else {
        bail!("Enter an ISRC or a Spotify song link");
    };
    let fitting: Vec<String> = catalogue(client, &query)?
        .into_iter()
        .filter(|item| {
            let artists: Vec<&str> = item.artists.iter().map(String::as_str).collect();
            details.fits(&item.title, &artists, item.duration_ms)
        })
        .flat_map(|item| item.isrcs)
        .filter_map(|code| normalize(&code))
        .collect();
    let matched = match isrc {
        Some(isrc) => fitting.contains(&isrc).then_some(isrc),
        None => {
            let mut codes = fitting;
            codes.sort();
            codes.dedup();
            (codes.len() == 1).then(|| codes.remove(0))
        }
    };
    let Some(matched) = matched else {
        bail!("Couldn't confirm one ISRC with this file's title, artist and length");
    };
    save_match(
        &track.uri,
        Saved {
            key: details.key,
            isrc: matched.clone(),
        },
    )?;
    Ok(matched)
}

fn spotify_track_id(value: &str) -> Option<String> {
    let rest = value
        .strip_prefix("spotify:track:")
        .or_else(|| {
            let path = value.split_once("open.spotify.com/")?.1;
            let path = path
                .split_once('/')
                .filter(|(first, _)| first.starts_with("intl-"))
                .map_or(path, |(_, rest)| rest);
            path.strip_prefix("track/")
        })
        .unwrap_or(value);
    let id: String = rest
        .chars()
        .take_while(char::is_ascii_alphanumeric)
        .collect();
    (id.len() == 22).then_some(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Album, Artist};

    #[test]
    fn ytm_fallback_wants_the_same_title_artist_and_length() {
        let song = |uri: &str, name: &str, artist: &str, duration_ms| Track {
            uri: uri.into(),
            name: name.into(),
            artists: vec![Artist {
                name: artist.into(),
                ..Default::default()
            }],
            duration_ms,
            ..Default::default()
        };
        let recording = song("spotify:track:x", "Blinding Lights", "The Weeknd", 200_040);
        let video = song(
            "ytm:track:a",
            "Blinding Lights (Official Video)",
            "The Weeknd",
            0,
        );
        let edit = song("ytm:track:b", "Blinding Lights", "The Weeknd", 205_000);
        let cover = song("ytm:track:c", "Blinding Lights", "Someone Else", 0);
        let upload = song("ytm:track:d", "Blinding lights", "The Weeknd - Topic", 0);
        let picked = |list: &[&Track]| same_recording(&recording, list).map(|t| t.uri.clone());
        assert_eq!(
            picked(&[&video, &edit, &cover, &upload]).as_deref(),
            Some("ytm:track:d")
        );
        assert_eq!(picked(&[&video, &edit]).as_deref(), Some("ytm:track:a"));
        assert!(picked(&[&edit, &cover]).is_none());
        let remaster = song(
            "spotify:track:y",
            "Bohemian Rhapsody - Remastered 2011",
            "Queen",
            354_320,
        );
        let plain = song("ytm:track:e", "Bohemian Rhapsody", "Queen", 0);
        assert_eq!(
            same_recording(&remaster, &[&plain]).map(|t| t.uri.as_str()),
            Some("ytm:track:e")
        );
    }

    fn track() -> Track {
        Track {
            uri: "spotify:local:Panic:Pray:The+Greatest+Show:174".into(),
            name: "The Greatest Show".into(),
            artists: vec![Artist {
                name: "Panic! At The Disco".into(),
                ..Default::default()
            }],
            album: Album {
                name: "The Greatest Showman - Single".into(),
                ..Default::default()
            },
            duration_ms: 174_306,
            is_local: true,
            ..Track::default()
        }
    }

    fn candidate(album: &str, isrcs: &[&str]) -> Candidate {
        Candidate {
            albums: vec![album.into()],
            isrcs: isrcs.iter().map(|code| (*code).to_owned()).collect(),
        }
    }

    #[test]
    fn isrcs_read_the_same_however_written() {
        assert_eq!(
            normalize("us-at2-18-11534").as_deref(),
            Some("USAT21811534")
        );
        assert_eq!(normalize("USAT2181153"), None);
        assert_eq!(normalize("12AT21811534"), None);
    }

    #[test]
    fn only_a_candidate_with_the_same_title_artist_and_length_fits() {
        let details = Details::of(&track()).unwrap();
        assert!(details.fits(
            "the greatest  show",
            &["Panic! at the Disco"],
            Some(175_900)
        ));
        assert!(!details.fits("The Greatest Show", &["Panic! At The Disco"], Some(177_000)));
        assert!(!details.fits("The Greatest Show", &["Hugh Jackman"], Some(174_306)));
        assert!(!details.fits("The Greatest Show", &["Panic! At The Disco"], None));
    }

    #[test]
    fn a_match_needs_every_fitting_candidate_to_agree() {
        let details = Details::of(&track()).unwrap();
        assert_eq!(
            agreed(
                &details,
                vec![
                    candidate("Other", &["USAT21811547"]),
                    candidate("Other", &["usat21811547"])
                ]
            ),
            Some("USAT21811547".into())
        );
        assert_eq!(
            agreed(
                &details,
                vec![
                    candidate("Other", &["USAT21811547"]),
                    candidate("Other", &["USAT21811534"])
                ]
            ),
            None
        );
        // The file's own album decides between versions.
        assert_eq!(
            agreed(
                &details,
                vec![
                    candidate("The Greatest Showman", &["USAT21811534"]),
                    candidate("Deluxe", &["USAT21811547"])
                ]
            ),
            Some("USAT21811534".into())
        );
        assert_eq!(agreed(&details, Vec::new()), None);
    }

    #[test]
    fn spotify_links_give_their_track_id() {
        let id = "55PZSFcKQxXH5BOOcDA6yI";
        for value in [
            format!("spotify:track:{id}"),
            format!("https://open.spotify.com/track/{id}?si=abc"),
            format!("https://open.spotify.com/intl-de/track/{id}"),
            id.to_owned(),
        ] {
            assert_eq!(spotify_track_id(&value).as_deref(), Some(id), "{value}");
        }
        assert_eq!(
            spotify_track_id("https://open.spotify.com/album/55PZSFcKQxXH5BOOcDA6yI"),
            None
        );
    }

    #[test]
    fn resolves_ytm_music_video_titles_with_multiple_isrcs() {
        let artist = clean_ytm_artist("CaptainSparklez - Topic");
        assert_eq!(artist, "CaptainSparklez");

        let titles = ytm_title_candidates(
            "\"Revenge\" - A Minecraft Parody of Usher's DJ Got Us Fallin' in Love (Music Video)",
            &artist,
        );
        assert!(titles.iter().any(|t| t == "Revenge"));

        let title_norms: Vec<String> = titles.iter().map(|t| alnum_words(t)).collect();
        let items = vec![
            // Remix whose length happens to be closer to the 240s music video, with no lyrics
            CatalogueTrack {
                title: "Revenge".into(),
                artists: vec![
                    "Tom Spander".into(),
                    "Captainsparklez".into(),
                    "Tryhardninja".into(),
                ],
                album: Some("Revenge".into()),
                duration_ms: Some(238_080),
                isrcs: vec!["QZHN31912352".into()],
                song: None,
                ..Default::default()
            },
            // Original studio recording with lyrics on Lyssna
            CatalogueTrack {
                title: "Revenge".into(),
                artists: vec!["Captainsparklez".into(), "Tryhardninja".into()],
                album: Some("Revenge".into()),
                duration_ms: Some(220_208),
                isrcs: vec![
                    "QZES72218029".into(),
                    "TCACK1581159".into(),
                    "USHM81124957".into(),
                ],
                song: Some(CatalogueSong { has_lyrics: true }),
                ..Default::default()
            },
        ];
        let codes = pick_best_ytm_catalogue_isrcs(&items, &title_norms, &artist, 265_000);
        assert_eq!(
            codes,
            vec![
                "QZES72218029",
                "TCACK1581159",
                "USHM81124957",
                "QZHN31912352"
            ]
        );
    }
}
