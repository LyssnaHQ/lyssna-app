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

pub(crate) fn comparable(text: &str) -> String {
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
    artists: Vec<String>,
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
            artists: track
                .artists
                .iter()
                .map(|artist| comparable(&artist.name))
                .filter(|name| !name.is_empty())
                .collect(),
            album,
            length: track.duration_ms,
            key,
        })
    }

    fn fits(&self, title: &str, artists: &[&str], length: Option<u64>) -> bool {
        comparable(title) == self.title
            && artists
                .iter()
                .any(|name| self.artists.contains(&comparable(name)))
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
    resolve(client, &[("q", query.to_owned())])
}

/// The catalogue takes no more artists than this.
const MOST_ARTISTS: usize = 10;

/// The fields that find a YouTube Music song in Lyssna's catalogue. A video
/// can run longer than the song, so its length is left out.
fn recording_fields(title: &str, artists: &[String], track: &Track) -> Vec<(&'static str, String)> {
    let mut fields = vec![("title", title.to_owned())];
    fields.extend(
        artists
            .iter()
            .take(MOST_ARTISTS)
            .map(|artist| ("artist", artist.clone())),
    );
    if !is_ytm_video(track) {
        let album = track.album.name.trim();
        if !album.is_empty() {
            fields.push(("album", album.to_owned()));
        }
        if (1_000..=3_600_000).contains(&track.duration_ms) {
            fields.push(("duration_ms", track.duration_ms.to_string()));
        }
    }
    fields
}

fn is_ytm_video(track: &Track) -> bool {
    track.ytm_video_type == Some(crate::providers::ytm::YtmVideoType::MusicVideo)
}

fn resolve(client: &Client, fields: &[(&str, String)]) -> Result<Vec<CatalogueTrack>> {
    let response = crate::lyssna_account::keyed(
        client.get(format!("{}/v1/tracks/resolve", crate::lyssna_account::API)),
    )
    .query(fields)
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

/// Asks for each artist by name, since MusicBrainz may credit only some of
/// them or join them differently.
fn musicbrainz_query(title: &str, artists: &[String]) -> String {
    let quote = |text: &str| text.replace('\\', "\\\\").replace('"', "\\\"");
    let artists: Vec<String> = artists
        .iter()
        .take(MOST_ARTISTS)
        .map(|artist| format!("artist:\"{}\"", quote(artist)))
        .collect();
    format!(
        "recording:\"{}\" AND ({}) AND isrc:[* TO *]",
        quote(title),
        artists.join(" OR ")
    )
}

/// MusicBrainz's public search, for recordings that carry an ISRC.
fn musicbrainz(client: &Client, title: &str, artists: &[String]) -> Result<Vec<Recording>> {
    let query = musicbrainz_query(title, artists);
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
    let artists: Vec<String> = track
        .artists
        .iter()
        .map(|artist| artist.name.trim().to_owned())
        .filter(|name| !name.is_empty())
        .collect();
    let title = track.name.trim();
    let found = if track.uri.starts_with("ytm:track:") {
        resolve(client, &recording_fields(title, &artists, track))
    } else {
        catalogue(client, &format!("{title} {}", artists.first()?))
    };
    let found: Vec<Candidate> = found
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
    let found: Vec<Candidate> = musicbrainz(client, title, &artists)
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
            } else if !crate::providers::aggregate::names_another_version(tail) {
                push(head_clean);
            }
        }
    }
    out
}

/// A credit as written, and each name in it when it joins several.
fn credited_names(credit: &str) -> Vec<String> {
    let mut parts = vec![credit.to_lowercase()];
    for separator in [
        ",",
        " & ",
        " x ",
        " and ",
        " feat. ",
        " ft. ",
        " starring ",
        " = ",
        "(cv",
        "（cv",
        " cv ",
    ] {
        parts = parts
            .iter()
            .flat_map(|part| part.split(separator))
            .map(str::to_owned)
            .collect();
    }
    parts.push(credit.to_owned());
    parts
        .iter()
        .map(|name| alnum_words(name))
        .filter(|name| !name.is_empty())
        .collect()
}

/// Names must be equal: "Nightcore" and "Nightcore Reality" are two artists.
fn ytm_artist_matches(candidate_artists: &[&str], artists: &[String]) -> bool {
    let wanted: Vec<String> = artists
        .iter()
        .flat_map(|name| credited_names(name))
        .collect();
    candidate_artists
        .iter()
        .flat_map(|name| credited_names(name))
        .any(|name| wanted.contains(&name))
}

/// Whether every artist of a candidate is one of the song's.
fn only_its_artists(candidate_artists: &[&str], artists: &[String]) -> bool {
    candidate_artists.iter().all(|name| {
        let norm = alnum_words(name);
        artists.iter().any(|artist| alnum_words(artist) == norm)
    })
}

/// A song is the recording itself, so another length is another version.
const SONG_SLACK_MS: u64 = 3_000;
/// Music videos with skits or outros can differ from studio cuts by 30-60s.
const VIDEO_SLACK_MS: u64 = 90_000;

fn pick_best_ytm_catalogue_isrcs(
    items: &[CatalogueTrack],
    title_norms: &[String],
    artists: &[String],
    duration_ms: u64,
    slack_ms: u64,
) -> Vec<String> {
    const MAX_ISRCS: usize = 4;

    struct Match {
        own: bool,
        has_lyrics: bool,
        lead: bool,
        strict_len: bool,
        diff: u64,
        codes: Vec<String>,
    }
    let mut matches: Vec<Match> = Vec::new();
    for item in items {
        let title_norm = alnum_words(&item.title);
        if !title_norms.iter().any(|t| t == &title_norm) {
            continue;
        }
        let credited: Vec<&str> = item.artists.iter().map(String::as_str).collect();
        if !ytm_artist_matches(&credited, artists) {
            continue;
        }
        let diff = match (duration_ms, item.duration_ms) {
            (d, Some(item_d)) if d > 0 && item_d > 0 => d.abs_diff(item_d),
            _ => 0,
        };
        if diff > slack_ms {
            continue;
        }
        let codes = normalized(&item.isrcs);
        if codes.is_empty() {
            continue;
        }
        matches.push(Match {
            own: only_its_artists(&credited, artists),
            has_lyrics: item.song.as_ref().is_some_and(|s| s.has_lyrics),
            lead: credited
                .first()
                .is_some_and(|first| ytm_artist_matches(&[*first], artists)),
            strict_len: diff <= SONG_SLACK_MS,
            diff,
            codes,
        });
    }

    // One shared name among several, such as Disney, also fits covers by
    // other people. They are left out once a recording by the song's own
    // artists is found.
    if artists.len() > 1 && matches.iter().any(|found| found.own) {
        matches.retain(|found| found.own);
    }

    // Prefer recordings that already have lyrics on Lyssna, then primary-artist matches
    // (avoiding remixes where the original artist is credited second), then exact duration,
    // then closest length.
    matches.sort_by_key(|found| {
        (
            !found.has_lyrics,
            !found.lead,
            !found.strict_len,
            found.diff,
        )
    });

    // Collect up to 4 unique ISRCs across all matching candidates in ranked order so regional
    // releases and studio/video pairs are all tried.
    let mut out = Vec::new();
    for code in matches.into_iter().flat_map(|found| found.codes) {
        if !out.contains(&code) {
            out.push(code);
            if out.len() >= MAX_ISRCS {
                break;
            }
        }
    }
    out
}

fn normalized(isrcs: &[String]) -> Vec<String> {
    let mut codes: Vec<String> = isrcs.iter().filter_map(|code| normalize(code)).collect();
    codes.sort();
    codes.dedup();
    codes
}

/// The closest in length of MusicBrainz's recordings that fit.
fn pick_best_musicbrainz_isrcs(
    recordings: &[Recording],
    title_norms: &[String],
    artists: &[String],
    duration_ms: u64,
    slack_ms: u64,
) -> Option<Vec<String>> {
    recordings
        .iter()
        .filter_map(|rec| {
            let title = alnum_words(&rec.title);
            // A credit can name an artist differently from their own page.
            let known = |credit: &Credit| {
                [
                    Some(credit.name.as_str()),
                    credit.artist.as_ref().map(|artist| artist.name.as_str()),
                ]
                .into_iter()
                .flatten()
                .any(|name| only_its_artists(&[name], artists))
            };
            let credited: Vec<&str> = rec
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
            if !title_norms.contains(&title) || !ytm_artist_matches(&credited, artists) {
                return None;
            }
            let diff = match (duration_ms, rec.length) {
                (d, Some(len)) if d > 0 && len > 0 => d.abs_diff(len),
                _ => 0,
            };
            let codes = normalized(&rec.isrcs);
            let others = artists.len() > 1 && !rec.credit.iter().all(known);
            (diff <= slack_ms && !codes.is_empty()).then_some((others, diff, codes))
        })
        .min_by_key(|(others, diff, _)| (*others, *diff))
        .map(|(_, _, codes)| codes)
}

/// The names to search a YouTube Music song by.
fn ytm_artists(track: &Track) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for artist in &track.artists {
        let name = clean_ytm_artist(&artist.name);
        if !name.is_empty() && !names.contains(&name) {
            names.push(name);
        }
    }
    names
}

/// The versions of a song's names to search by: YouTube Music's English ones,
/// then the ones the app shows. One shown name where the English page lists
/// several is those artists joined together, so it is not searched.
fn ytm_searches(track: &Track, english: Option<Track>) -> Vec<Track> {
    let Some(mut english) = english else {
        return vec![track.clone()];
    };
    if track.duration_ms > 0 {
        english.duration_ms = track.duration_ms;
    }
    if track
        .ytm_video_type
        .is_some_and(|kind| kind != crate::providers::ytm::YtmVideoType::Unknown)
    {
        english.ytm_video_type = track.ytm_video_type;
    }
    let mut shown = track.clone();
    shown.ytm_video_type = english.ytm_video_type;
    if english.artists.is_empty() {
        return vec![shown];
    }
    let joined = english.artists.len() > 1 && track.artists.len() == 1;
    let same = ytm_artists(&english) == ytm_artists(track) && english.name == track.name;
    if joined || same {
        return vec![english];
    }
    vec![english, shown]
}

fn english_ytm_track(track: &Track) -> Option<Track> {
    let video = crate::providers::strip_ytm_track_uri(&track.uri)?;
    crate::providers::ytm::innertube::public_english_track(video)
}

fn search_ytm_isrcs(client: &Client, track: &Track) -> Vec<String> {
    ytm_isrcs(
        &ytm_searches(track, english_ytm_track(track)),
        |fields| resolve(client, fields),
        |title, artists| musicbrainz(client, title, artists),
    )
}

fn ytm_isrcs(
    searches: &[Track],
    resolve: impl Fn(&[(&str, String)]) -> Result<Vec<CatalogueTrack>>,
    musicbrainz: impl Fn(&str, &[String]) -> Result<Vec<Recording>>,
) -> Vec<String> {
    struct Search<'a> {
        track: &'a Track,
        artists: Vec<String>,
        titles: Vec<String>,
        norms: Vec<String>,
        slack: u64,
    }
    let searches: Vec<Search> = searches
        .iter()
        .filter_map(|track| {
            let artists = ytm_artists(track);
            let titles = ytm_title_candidates(&track.name, artists.first()?);
            let norms = titles.iter().map(|title| alnum_words(title)).collect();
            Some(Search {
                track,
                artists,
                titles,
                norms,
                slack: if track.ytm_video_type
                    == Some(crate::providers::ytm::YtmVideoType::MusicAudio)
                {
                    SONG_SLACK_MS
                } else {
                    VIDEO_SLACK_MS
                },
            })
        })
        .collect();
    for Search {
        track,
        artists,
        titles,
        norms,
        slack,
    } in &searches
    {
        for title in titles {
            if let Ok(items) = resolve(&recording_fields(title, artists, track)) {
                let codes = pick_best_ytm_catalogue_isrcs(
                    &items,
                    norms,
                    artists,
                    track.duration_ms,
                    *slack,
                );
                if !codes.is_empty() {
                    return codes;
                }
            }
        }
    }
    for Search {
        track,
        artists,
        titles,
        norms,
        slack,
    } in &searches
    {
        for title in titles {
            if let Ok(found) = musicbrainz(title, artists)
                && let Some(codes) = pick_best_musicbrainz_isrcs(
                    &found,
                    norms,
                    artists,
                    track.duration_ms,
                    (*slack).min(30_000),
                )
            {
                return codes;
            }
        }
    }
    Vec::new()
}

/// The other service's copy of a recording among `results`: the same
/// version of the song by the same artist, confirmed by ISRC when `isrcs_of`
/// can tell one, else the first with a compatible length.
pub(crate) fn match_recording(
    recording: &Track,
    isrcs: &[String],
    results: &[Track],
    uri_prefix: &str,
    isrcs_of: impl Fn(&Track) -> Vec<String>,
) -> Option<String> {
    let artists: Vec<String> = ytm_artists(recording)
        .iter()
        .map(|name| alnum_words(name))
        .collect();
    let shared = |candidate: &Track| {
        ytm_artists(candidate)
            .iter()
            .filter(|name| artists.contains(&alnum_words(name)))
            .count()
    };
    let mut candidates: Vec<&Track> = results
        .iter()
        .filter(|candidate| {
            candidate.uri.starts_with(uri_prefix)
                && crate::providers::aggregate::same_version(&recording.name, &candidate.name)
                && (artists.is_empty() || shared(candidate) > 0)
                // YouTube Music search often leaves the length out.
                && (recording.duration_ms == 0
                    || candidate.duration_ms == 0
                    || candidate.duration_ms.abs_diff(recording.duration_ms) <= 3_000)
        })
        .collect();
    // Sharing more of the artists wins; otherwise the search's order stands.
    candidates.sort_by_key(|candidate| std::cmp::Reverse(shared(candidate)));
    if !isrcs.is_empty() {
        // Each check can be a network lookup; the match is nearly always first.
        for candidate in candidates.iter().take(2) {
            if isrcs_of(candidate).iter().any(|code| isrcs.contains(code)) {
                return Some(candidate.uri.clone());
            }
        }
    }
    candidates.first().map(|candidate| candidate.uri.clone())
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
    ytm_searches(track, english_ytm_track(track))
        .into_iter()
        .find_map(|search| resolve_for_track(client, &submitted_recording(search)?))
}

/// The song as its catalogue entry would name it, without YouTube's additions.
fn submitted_recording(mut recording: Track) -> Option<Track> {
    for artist in &mut recording.artists {
        artist.name = clean_ytm_artist(&artist.name);
    }
    let lead = recording.artists.first()?.name.clone();
    let title = crate::providers::ytm::innertube::strip_artist_from_title(&recording.name, &lead);
    recording.name = ytm_title_candidates(&title, &lead).into_iter().next()?;
    Some(recording)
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
        "ytm\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}",
        track.uri,
        comparable(&track.name),
        ytm_artists(track).join("\u{1e}"),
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

fn local_details(track: &Track) -> Result<Details> {
    if !track.is_local {
        bail!("Only local files are matched by hand");
    }
    Details::of(track).context("The local file needs a title, artist and length to check a match")
}

fn keep_match(track: &Track, details: Details, isrc: &str) -> Result<()> {
    save_match(
        &track.uri,
        Saved {
            key: details.key,
            isrc: isrc.to_owned(),
        },
    )
}

/// The recording a local file looks to be, for the listener to check.
#[derive(Clone, Serialize, Debug, PartialEq)]
pub struct Suggestion {
    pub title: String,
    pub artists: Vec<String>,
    pub album: Option<String>,
    pub duration_ms: u64,
    pub isrc: String,
}

pub fn suggest(client: &Client, track: &Track) -> Result<Option<Suggestion>> {
    let details = local_details(track)?;
    let artist = track.artists.first().map_or("", |artist| &artist.name);
    let query = format!("{} {}", track.name.trim(), artist.trim());
    Ok(suggested(&details, catalogue(client, &query)?))
}

fn suggested(details: &Details, found: Vec<CatalogueTrack>) -> Option<Suggestion> {
    let mut fitting: Vec<CatalogueTrack> = found
        .into_iter()
        .filter(|item| {
            let artists: Vec<&str> = item.artists.iter().map(String::as_str).collect();
            details.fits(&item.title, &artists, item.duration_ms)
        })
        .collect();
    let on_album = |item: &CatalogueTrack| {
        !details.album.is_empty()
            && item
                .album
                .as_deref()
                .is_some_and(|name| album_name(name) == details.album)
    };
    if fitting.iter().any(on_album) {
        fitting.retain(on_album);
    }
    let candidates = fitting
        .iter()
        .map(|item| Candidate {
            albums: item.album.iter().cloned().collect(),
            isrcs: item.isrcs.clone(),
        })
        .collect();
    let isrc = agreed(details, candidates)?;
    let first = fitting.into_iter().next()?;
    Some(Suggestion {
        title: first.title,
        artists: first.artists,
        album: first.album,
        duration_ms: first.duration_ms?,
        isrc,
    })
}

/// Keeps an ISRC the listener vouches for, from a suggestion or one the
/// catalogue could not check.
pub fn confirm_by_hand(track: &Track, value: &str) -> Result<String> {
    let details = local_details(track)?;
    let isrc = normalize(value).context("That is not an ISRC")?;
    keep_match(track, details, &isrc)?;
    Ok(isrc)
}

/// The album a Spotify album link or URI names.
pub fn spotify_album_id(value: &str) -> Option<String> {
    let rest = value.trim();
    let id = rest.strip_prefix("spotify:album:").or_else(|| {
        let path = rest.split_once("open.spotify.com/")?.1;
        path.strip_prefix("album/")
            .or_else(|| path.split_once("/album/").map(|(_, id)| id))
    })?;
    let id: String = id.chars().take_while(char::is_ascii_alphanumeric).collect();
    (id.len() == 22).then_some(id)
}

/// Matches a local file to the one recording among `songs` that fits it.
pub fn match_among(
    track: &Track,
    songs: &[Track],
    isrcs_of: impl Fn(&Track) -> Vec<String>,
) -> Result<String> {
    let details = local_details(track)?;
    let fitting = songs
        .iter()
        .filter(|song| {
            let artists: Vec<&str> = song
                .artists
                .iter()
                .map(|artist| artist.name.as_str())
                .collect();
            details.fits(&song.name, &artists, Some(song.duration_ms))
        })
        .take(MOST_CANDIDATES + 1)
        .map(|song| Candidate {
            albums: vec![song.album.name.clone()],
            // Spotify gives the recording's own code first.
            isrcs: isrcs_of(song).into_iter().take(1).collect(),
        })
        .collect();
    let isrc =
        agreed(&details, fitting).context("Couldn't find a single matching recording there")?;
    keep_match(track, details, &isrc)?;
    Ok(isrc)
}

/// A match made by hand from an ISRC or a Spotify track link, kept only when
/// Lyssna's catalogue has that recording with the file's title, artist and
/// length.
pub fn match_by_hand(client: &Client, track: &Track, value: &str) -> Result<String> {
    let details = local_details(track)?;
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
    keep_match(track, details, &matched)?;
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
    fn matches_the_same_version_by_the_same_artist() {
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
        let none = |_: &Track| Vec::new();
        let pick = |recording: &Track, list: &[Track]| {
            match_recording(recording, &[], list, "ytm:track:", none)
        };
        let dopamine = song("spotify:track:x", "Dopamine", "S3RL", 178_000);
        let edit = song("spotify:track:y", "Dopamine - DJ Edit", "S3RL", 230_000);
        let remix = song(
            "spotify:track:z",
            "Dopamine - Roski Veair Remix",
            "S3RL",
            250_000,
        );
        let results = [
            song("ytm:track:a", "Dopamine (feat. Sara)", "S3RL - Topic", 0),
            song("ytm:track:b", "Dopamine", "Someone Else", 0),
        ];
        assert_eq!(pick(&dopamine, &results).as_deref(), Some("ytm:track:a"));
        assert!(pick(&edit, &results).is_none());
        assert!(pick(&remix, &results).is_none());
        let remaster = song(
            "spotify:track:q",
            "Bohemian Rhapsody - Remastered 2011",
            "Queen",
            354_000,
        );
        let plain = [song("ytm:track:e", "Bohemian Rhapsody", "Queen", 0)];
        assert_eq!(pick(&remaster, &plain).as_deref(), Some("ytm:track:e"));
        let confirmed = |track: &Track| {
            if track.uri.ends_with('b') {
                vec!["AU1".to_owned()]
            } else {
                Vec::new()
            }
        };
        let renamed = song("spotify:track:r", "Dopamine", "S3RL", 0);
        let both = [
            song("ytm:track:a", "Dopamine", "S3RL", 0),
            song("ytm:track:b", "Dopamine", "S3RL", 0),
        ];
        assert_eq!(
            match_recording(
                &renamed,
                &["AU1".to_owned()],
                &both,
                "ytm:track:",
                confirmed
            )
            .as_deref(),
            Some("ytm:track:b")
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

    #[test]
    fn a_suggestion_needs_one_recording_and_prefers_the_files_album() {
        let details = Details::of(&track()).unwrap();
        let item = |album: &str, isrc: &str| CatalogueTrack {
            title: "The Greatest Show".into(),
            artists: vec!["Panic! At The Disco".into()],
            album: Some(album.into()),
            duration_ms: Some(174_000),
            isrcs: vec![isrc.into()],
            ..CatalogueTrack::default()
        };
        let own = item("The Greatest Showman", "USAT21811534");
        let other = item("Hits", "USAT21811547");
        let found = suggested(&details, vec![other, own]).unwrap();
        assert_eq!(found.isrc, "USAT21811534");
        assert_eq!(found.album.as_deref(), Some("The Greatest Showman"));
        let apart = vec![item("A", "USAT21811534"), item("B", "USAT21811547")];
        assert!(suggested(&details, apart).is_none());
    }

    #[test]
    fn album_links_are_told_from_song_links() {
        let id = "4aawyAB9vmqN3uQ7FjRGTy";
        for link in [
            format!("spotify:album:{id}"),
            format!("https://open.spotify.com/album/{id}?si=x"),
            format!("https://open.spotify.com/intl-de/album/{id}"),
        ] {
            assert_eq!(spotify_album_id(&link).as_deref(), Some(id), "{link}");
        }
        assert!(spotify_album_id(&format!("https://open.spotify.com/track/{id}")).is_none());
        assert!(spotify_album_id(id).is_none());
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
        let codes =
            pick_best_ytm_catalogue_isrcs(&items, &title_norms, &[artist], 265_000, VIDEO_SLACK_MS);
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

    fn ytm_song(title: &str, artists: &[&str], duration_ms: u64) -> Track {
        Track {
            uri: "ytm:track:230sI_WxO7Y".into(),
            name: title.into(),
            artists: artists
                .iter()
                .map(|name| Artist {
                    name: (*name).into(),
                    ..Default::default()
                })
                .collect(),
            album: Album {
                name: "Zootopia (Original Motion Picture Soundtrack)".into(),
                ..Default::default()
            },
            duration_ms,
            ytm_video_type: Some(crate::providers::ytm::YtmVideoType::MusicAudio),
            ..Track::default()
        }
    }

    /// What `/v1/tracks/resolve` answers for "Try Everything", without a
    /// Spotify ID because its stored recordings came from MusicBrainz.
    fn try_everything() -> Vec<CatalogueTrack> {
        serde_json::from_value::<Resolved>(serde_json::json!({
            "kind": "search",
            "tracks": [
                { "title": "Try Everything", "artists": ["Disney Peaceful Strings", "Disney"],
                  "duration_ms": 196_840, "isrcs": ["USWD12539586"], "stale": true,
                  "source": "musicbrainz", "song": { "has_lyrics": true } },
                { "title": "Try Everything", "artists": ["Shakira"], "duration_ms": 196_880,
                  "isrcs": ["USWD11575402"], "stale": true, "source": "musicbrainz" }
            ]
        }))
        .unwrap()
        .tracks
    }

    fn no_musicbrainz(_: &str, _: &[String]) -> Result<Vec<Recording>> {
        panic!("the catalogue already answered")
    }

    #[test]
    fn a_song_by_two_artists_resolves_by_each_of_them() {
        let song = ytm_song("Try Everything", &["Shakira", "Disney"], 196_840);
        let codes = ytm_isrcs(
            &ytm_searches(&song, None),
            |fields| {
                let sent: Vec<(&str, &str)> = fields
                    .iter()
                    .map(|(name, value)| (*name, value.as_str()))
                    .collect();
                assert_eq!(
                    sent,
                    [
                        ("title", "Try Everything"),
                        ("artist", "Shakira"),
                        ("artist", "Disney"),
                        ("album", "Zootopia (Original Motion Picture Soundtrack)"),
                        ("duration_ms", "196840"),
                    ]
                );
                Ok(try_everything())
            },
            no_musicbrainz,
        );
        assert_eq!(codes, ["USWD11575402"]);
    }

    #[test]
    fn joined_artists_are_never_searched_once_each_is_known() {
        let shown = ytm_song("Try Everything", &["Shakira a\u{a0}Disney"], 197_000);
        let english = ytm_song("Try Everything", &["Shakira", "Disney"], 197_000);
        let seen = std::cell::RefCell::new(Vec::new());
        let codes = ytm_isrcs(
            &ytm_searches(&shown, Some(english)),
            |fields| {
                seen.borrow_mut()
                    .extend(fields.iter().map(|(_, value)| value.clone()));
                bail!("HTTP 503")
            },
            |title, artists| {
                seen.borrow_mut().push(musicbrainz_query(title, artists));
                Ok(serde_json::from_value::<Recordings>(serde_json::json!({
                    "recordings": [{ "title": "Try Everything", "length": 196_880,
                        "isrcs": ["USWD11575402"], "artist-credit": [{ "name": "Shakira" }] }]
                }))?
                .recordings)
            },
        );
        assert_eq!(codes, ["USWD11575402"]);
        let seen = seen.into_inner();
        assert!(
            seen.iter().all(|text| !text.contains("a\u{a0}Disney")),
            "{seen:?}"
        );
        assert_eq!(
            seen.last().unwrap(),
            "recording:\"Try Everything\" AND (artist:\"Shakira\" OR artist:\"Disney\") \
             AND isrc:[* TO *]"
        );
    }

    #[test]
    fn translated_names_are_searched_after_the_english_ones() {
        let shown = ytm_song("トライ・エヴリシング", &["シャキーラ", "Disney"], 196_840);
        let english = ytm_song("Try Everything", &["Shakira", "Disney"], 197_000);
        let searches = ytm_searches(&shown, Some(english));
        let names: Vec<_> = searches.iter().map(|track| track.name.as_str()).collect();
        assert_eq!(names, ["Try Everything", "トライ・エヴリシング"]);
        // The app's own length is the more exact one.
        assert_eq!(searches[0].duration_ms, 196_840);
    }

    #[test]
    fn a_video_is_searched_without_its_length_and_still_finds_the_song() {
        let mut video = ytm_song("Try Everything (Official Video)", &["Shakira"], 202_285);
        video.ytm_video_type = Some(crate::providers::ytm::YtmVideoType::MusicVideo);
        let codes = ytm_isrcs(
            &ytm_searches(&video, None),
            |fields| {
                assert_eq!(
                    fields,
                    [
                        ("title", "Try Everything".to_owned()),
                        ("artist", "Shakira".to_owned())
                    ]
                );
                Ok(try_everything())
            },
            no_musicbrainz,
        );
        assert_eq!(codes, ["USWD11575402"]);
    }

    #[test]
    fn an_upload_is_known_to_be_a_video_and_keeps_its_uploader() {
        let mut shown = ytm_song("Try Everything", &["SILLYCOW"], 202_000);
        shown.ytm_video_type = None;
        let mut english = ytm_song("Try Everything", &[], 203_000);
        english.ytm_video_type = Some(crate::providers::ytm::YtmVideoType::MusicVideo);
        let searches = ytm_searches(&shown, Some(english));
        assert_eq!(searches.len(), 1);
        assert!(is_ytm_video(&searches[0]));
        assert_eq!(ytm_artists(&searches[0]), ["SILLYCOW"]);
        assert!(
            pick_best_ytm_catalogue_isrcs(
                &try_everything(),
                &["try everything".into()],
                &["SILLYCOW".into()],
                202_000,
                VIDEO_SLACK_MS
            )
            .is_empty()
        );
    }

    #[test]
    fn a_nightcore_song_never_takes_the_original() {
        let found = |title: &str, artist: &str, length: u64, kind| {
            let mut song = ytm_song(title, &[artist], length);
            song.ytm_video_type = Some(kind);
            ytm_isrcs(
                &ytm_searches(&song, None),
                |_| {
                    Ok(serde_json::from_value::<Resolved>(serde_json::json!({
                        "kind": "search",
                        "tracks": [
                            { "title": "Hometown Smile", "artists": ["Bahjat"],
                              "duration_ms": 214_000, "isrcs": ["GBMJG1717304"] },
                            { "title": "Truth or Dare", "artists": ["Nightcore Reality"],
                              "duration_ms": 157_500, "isrcs": ["TCAEL1969381"] }
                        ]
                    }))?
                    .tracks)
                },
                |_, _| Ok(Vec::new()),
            )
        };
        use crate::providers::ytm::YtmVideoType::{MusicAudio, MusicVideo};
        for kind in [MusicAudio, MusicVideo] {
            assert!(found("Hometown Smile - Nightcore Edit", "Bahjat", 185_000, kind).is_empty());
            assert!(found("Truth or Dare", "Nightcore", 156_000, kind).is_empty());
        }
        // Without the suffix, only a song's length gives another version away.
        assert!(found("Hometown Smile", "Bahjat", 185_000, MusicAudio).is_empty());
        assert_eq!(
            found("Hometown Smile", "Bahjat", 185_000, MusicVideo),
            ["GBMJG1717304"]
        );
    }

    #[test]
    fn a_joined_credit_matches_each_name_in_it() {
        let matches = |credit: &str, name: &str| ytm_artist_matches(&[name], &[credit.to_owned()]);
        assert!(matches("fran (CV:Lynn)", "Lynn"));
        assert!(matches("Sheryl Nome starring May'n", "May’n"));
        assert!(matches("Kurt Hugo Schneider, Blake Rose", "Blake Rose"));
        assert!(!matches("Nightcore", "Nightcore Reality"));
        assert!(!matches("Nightcore Reality", "Nightcore"));
    }

    #[test]
    fn a_match_on_the_other_service_can_share_any_artist() {
        let other = |uri: &str, artists: &[&str]| Track {
            uri: uri.into(),
            ..ytm_song("Try Everything", artists, 196_880)
        };
        let song = ytm_song("Try Everything", &["Disney", "Shakira"], 196_840);
        let results = [
            other("spotify:track:none", &["Jonathan Young"]),
            other("spotify:track:one", &["Shakira"]),
            other("spotify:track:both", &["Shakira", "Disney"]),
        ];
        let found =
            |results| match_recording(&song, &[], results, "spotify:track:", |_| Vec::new());
        assert_eq!(found(&results[..2]).as_deref(), Some("spotify:track:one"));
        assert_eq!(found(&results).as_deref(), Some("spotify:track:both"));
        assert_eq!(found(&results[..1]), None);
        assert!(
            Details::of(&song)
                .unwrap()
                .fits("Try Everything", &["Shakira"], Some(196_880))
        );
    }

    #[test]
    #[ignore = "asks Lyssna and YouTube Music"]
    fn live_youtube_music_songs_resolve() {
        let client = crate::auth::http_client().unwrap();
        let song = |video: &str, title: &str, artist: &str, duration_ms| Track {
            uri: format!("ytm:track:{video}"),
            ytm_video_type: None,
            album: Album::default(),
            ..ytm_song(title, &[artist], duration_ms)
        };
        for track in [
            song(
                "230sI_WxO7Y",
                "Try Everything",
                "Shakira a\u{a0}Disney",
                197_000,
            ),
            song(
                "230sI_WxO7Y",
                "トライ・エヴリシング",
                "シャキーラ、Disney",
                197_000,
            ),
            song(
                "c6rP-YP4c5I",
                "Try Everything (Official Video)",
                "Shakira",
                202_000,
            ),
        ] {
            let codes = resolve_non_spotify_all(&client, &track);
            assert_eq!(
                codes.first().map(String::as_str),
                Some("USWD11575402"),
                "{}",
                track.name
            );
            println!("{} by {}: {codes:?}", track.name, track.artists[0].name);
        }
        for track in [
            song(
                "XWCPbRsMb0Q",
                "One Kiss",
                "Calvin Harris a\u{a0}Dua Lipa",
                215_000,
            ),
            song(
                "J7p4bzqLvCw",
                "ブラインディング・ライツ",
                "ザ・ウィークエンド",
                202_000,
            ),
            song(
                "BaxnrepwXck",
                "Under Pressure (feat. David Bowie)",
                "Queen",
                248_000,
            ),
            song(
                "nHlzLv_a6bs",
                "Disney's Zootopia - 01 - Shakira - Try Everything",
                "SILLYCOW",
                203_000,
            ),
        ] {
            println!(
                "{}: {:?}",
                track.name,
                resolve_non_spotify_all(&client, &track)
            );
        }
        let shown = song(
            "230sI_WxO7Y",
            "Try Everything",
            "Shakira a\u{a0}Disney",
            197_000,
        );
        println!("upload: {:?}", ytm_submission_isrc(&client, &shown));
    }
}
