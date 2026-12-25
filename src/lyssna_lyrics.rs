//! Lyrics from api.lyssna.org: Lyssna's own community lyrics (the served
//! TTML, who made it, and a play count when the lyrics show), and Apple
//! Music's lyrics, which Lyssna looks up for the app.

use std::collections::HashMap;
use std::fs;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, bail};
use reqwest::{StatusCode, blocking::Client};
use serde::{Deserialize, de::DeserializeOwned};

use crate::lyric_sources::{Missing, unreachable};
use crate::lyrics::{Credit, Lyrics, Season, SourceCredit, parse_ttml};
use crate::model::Track;

#[derive(Deserialize)]
struct LyricsView {
    song: Song,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    revision_id: String,
    #[serde(default)]
    offset_ms: i64,
    #[serde(default)]
    contributors: Vec<Credit>,
    #[serde(default)]
    reviewers: Vec<crate::lyric_parse::Reviewer>,
    ttml: String,
    #[serde(default)]
    gimmicks: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct Song {
    id: String,
    #[serde(default)]
    instrumental: bool,
}

/// What Lyssna's lyrics route answers: a song's lyrics, or a recording a
/// reviewer marked instrumental, which has no song behind it.
#[derive(Deserialize)]
#[serde(untagged)]
enum LyssnaAnswer {
    Lyrics(LyricsView),
    Instrumental(InstrumentalView),
}

#[derive(Deserialize)]
struct InstrumentalView {
    instrumental: bool,
    #[serde(default)]
    credit: Option<SourceCredit>,
    #[serde(default)]
    gimmicks: Option<serde_json::Value>,
}

/// Apple Music's lyrics as Lyssna serves them: no song, revision or
/// contributors, since none of them is Lyssna's.
#[derive(Deserialize)]
struct AppleView {
    #[serde(default)]
    apple_id: Option<String>,
    #[serde(default)]
    offset_ms: i64,
    ttml: String,
    #[serde(default)]
    credit: Option<SourceCredit>,
    #[serde(default)]
    gimmicks: Option<serde_json::Value>,
}

/// The song whose Apple Music lookup last failed for a while only (Apple
/// unavailable, Lyssna unreachable), so its lyrics can be asked again.
static APPLE_UNAVAILABLE: Mutex<Option<String>> = Mutex::new(None);

/// Whether the song's Apple Music lookup just failed for a while only.
/// Asking clears it.
pub fn apple_was_unavailable(uri: &str) -> bool {
    APPLE_UNAVAILABLE.lock().is_ok_and(|mut last| {
        let was = last.as_deref() == Some(uri);
        if was {
            *last = None;
        }
        was
    })
}

pub(crate) fn spotify_id(track: &Track) -> Option<&str> {
    track.id.as_deref().filter(|id| {
        !track.is_local && id.len() == 22 && id.bytes().all(|b| b.is_ascii_alphanumeric())
    })
}

// The API's lyrics answers sit in Cloudflare's edge cache for this long, so a
// song refetched right after an upload would get the old answer back.
const EDGE_CACHE: Duration = Duration::from_secs(300);

static CHANGED: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);

/// The revision just sent in that Lyssna hasn't answered with yet.
static AWAITED: Mutex<Option<String>> = Mutex::new(None);

pub(crate) fn await_revision(revision: &str) {
    if let Ok(mut awaited) = AWAITED.lock() {
        *awaited = Some(revision.to_owned());
    }
}

pub(crate) fn awaits_revision(revision: &str) -> bool {
    AWAITED
        .lock()
        .is_ok_and(|awaited| awaited.as_deref() == Some(revision))
}

fn revision_served(revision: &str) {
    if let Ok(mut awaited) = AWAITED.lock()
        && awaited.as_deref() == Some(revision)
    {
        *awaited = None;
    }
}

/// Skips the edge cache for this song's lookups until the cached answer has expired.
pub(crate) fn mark_changed(track: &Track) {
    let ids = spotify_id(track)
        .map(str::to_owned)
        .into_iter()
        .chain(track.isrc.as_deref().and_then(crate::local_isrc::normalize));
    if let Ok(mut changed) = CHANGED.lock() {
        let changed = changed.get_or_insert_with(HashMap::new);
        changed.retain(|_, at| at.elapsed() < EDGE_CACHE);
        changed.extend(ids.map(|id| (id, Instant::now())));
    }
}

fn recently_changed(id: &str) -> bool {
    CHANGED.lock().ok().is_some_and(|changed| {
        changed
            .as_ref()
            .and_then(|changed| changed.get(id))
            .is_some_and(|at| at.elapsed() < EDGE_CACHE)
    })
}

/// Names the one source asked, since the API otherwise falls back from
/// Lyssna's lyrics to Apple Music's and each is a source of its own here.
/// The ISRC rides along, so the server can fall back to it in the same request.
/// The track's length lets the server pick the Apple Music recording of that
/// length when several share an ISRC. It is the track's exact milliseconds
/// every time, since each distinct URL is cached on its own.
fn lyrics_url(
    platform: &str,
    id: &str,
    source: &str,
    isrc: Option<&str>,
    duration_ms: u64,
    fresh: bool,
) -> String {
    let mut url = format!(
        "{}/v1/lyrics/{platform}/{id}?source={source}",
        crate::lyssna_account::API
    );
    if let Some(isrc) = isrc {
        url.push_str(&format!("&isrc={isrc}"));
    }
    if (1_000..=3_600_000).contains(&duration_ms) {
        url.push_str(&format!("&duration_ms={duration_ms}"));
    }
    if fresh {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |since| since.as_nanos());
        url.push_str(&format!("&fresh={nonce}"));
    }
    url
}

/// `None` when the source has no lyrics for this song.
fn view<T: DeserializeOwned>(client: &Client, url: &str) -> Result<Option<T>> {
    let (kept, nonce) = url
        .split_once("&fresh=")
        .map_or((url, false), |(url, _)| (url, true));
    let body = crate::lyric_answers::ask(kept, nonce, |etag| {
        let send = || {
            let mut request = crate::lyssna_account::keyed(client.get(url));
            if let Some(etag) = etag {
                request = request.header(reqwest::header::IF_NONE_MATCH, etag);
            }
            request.send().context("Cannot reach Lyssna")
        };
        let mut response = send()?;
        if response.status() == StatusCode::UNAUTHORIZED {
            // the API may have forgotten this install: register a new one and ask again
            crate::lyssna_install::forget();
            response = send()?;
        }
        crate::lyric_answers::Reply::read(response).context("Cannot reach Lyssna")
    })?;
    body.map(|body| serde_json::from_str(&body).context("Unreadable Lyssna lyrics"))
        .transpose()
}

/// Looks the song up by its Spotify ID, falling back to its ISRC in the same request: the same
/// recording is often on Spotify several times (singles, albums, compilations), and lyrics are
/// uploaded for one. One song is one lookup.
pub fn fetch(
    client: &Client,
    isrc: impl FnOnce() -> Option<String>,
    track: &Track,
) -> Result<Lyrics> {
    fetch_with_isrcs(client, || isrc().into_iter().collect(), track)
}

/// Looks up the lyric offset for a YouTube Music video (matched by video id
/// or ISRC) on api.lyssna.org so music videos use YouTube Music's timing.
pub fn youtube_music_offset(
    client: &Client,
    video_id: &str,
    isrc: Option<&str>,
    duration_ms: u64,
) -> Option<i64> {
    let url = lyrics_url(
        "youtube_music",
        video_id,
        "lyssna",
        isrc,
        duration_ms,
        false,
    );
    match view::<LyssnaAnswer>(client, &url).ok()?? {
        LyssnaAnswer::Lyrics(v) => Some(v.offset_ms),
        LyssnaAnswer::Instrumental(_) => None,
    }
}

/// Like `fetch`, trying up to 4 candidate ISRCs for non-Spotify tracks (e.g. YouTube Music
/// recordings whose regional ISRCs differ between releases).
pub fn fetch_with_isrcs(
    client: &Client,
    isrcs: impl FnOnce() -> Vec<String>,
    track: &Track,
) -> Result<Lyrics> {
    fetch_channel(client, &asked_isrcs(isrcs()), track, false).map(|(lyrics, _)| lyrics)
}

/// The song's lyrics still waiting for review when it has any, else its
/// published ones.
pub fn fetch_uncurated(
    client: &Client,
    isrcs: impl FnOnce() -> Vec<String>,
    track: &Track,
) -> Result<Lyrics> {
    let isrcs = asked_isrcs(isrcs());
    let (published, open) = std::thread::scope(|scope| {
        let open = scope.spawn(|| fetch_channel(client, &isrcs, track, true));
        let published = fetch_channel(client, &isrcs, track, false);
        (published, open.join().ok().and_then(Result::ok))
    });
    newest(published, open)
}

/// The uncurated answer can lag behind an approval, so the published copy of
/// the same revision wins.
fn newest(published: Result<(Lyrics, String)>, open: Option<(Lyrics, String)>) -> Result<Lyrics> {
    match (published, open) {
        (Ok((published, revision)), Some((open, newer)))
            if !open.uncurated || revision == newer =>
        {
            Ok(published)
        }
        (_, Some((open, _))) => Ok(open),
        (published, None) => published.map(|(lyrics, _)| lyrics),
    }
}

fn asked_isrcs(isrcs: Vec<String>) -> Vec<String> {
    const MOST_ASKED: usize = 4;
    isrcs
        .into_iter()
        .map(|isrc| isrc.trim().to_ascii_uppercase())
        .filter(|isrc| isrc.len() == 12 && isrc.bytes().all(|b| b.is_ascii_alphanumeric()))
        .take(MOST_ASKED)
        .collect()
}

/// The uncurated channel says a song has nothing with `source: null`.
fn answer(client: &Client, url: &str) -> Result<Option<LyssnaAnswer>> {
    let Some(body) = view::<serde_json::Value>(client, url)? else {
        return Ok(None);
    };
    if body.get("source").is_some_and(serde_json::Value::is_null) {
        return Ok(None);
    }
    serde_json::from_value(body)
        .map(Some)
        .context("Unreadable Lyssna lyrics")
}

/// Who sent in a revision nobody has reviewed: it has no shares to credit yet.
fn pending_author(client: &Client, revision: &str) -> Option<Credit> {
    #[derive(Deserialize)]
    struct Author {
        author_id: Option<String>,
    }
    #[derive(Deserialize)]
    struct Profile {
        username: String,
        #[serde(default)]
        avatar_url: Option<String>,
    }
    let part = |id: &str| id.len() == 36 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-');
    let api = crate::lyssna_account::API;
    if !part(revision) {
        return None;
    }
    let author = view::<Author>(client, &format!("{api}/v1/revisions/{revision}")).ok()??;
    let id = author.author_id.filter(|id| part(id))?;
    let profile = view::<Profile>(client, &format!("{api}/v1/users/{id}")).ok()??;
    (!profile.username.trim().is_empty()).then(|| Credit {
        user_id: Some(id),
        username: Some(profile.username),
        avatar_url: profile.avatar_url,
        ..Credit::default()
    })
}

fn fetch_channel(
    client: &Client,
    isrcs: &[String],
    track: &Track,
    uncurated: bool,
) -> Result<(Lyrics, String)> {
    let video = track.uri.strip_prefix("ytm:track:").filter(|id| {
        (8..=20).contains(&id.len())
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    });
    let recording_changed = isrcs.iter().any(|code| recently_changed(code));
    let urls: Vec<String> = if let Some(id) = spotify_id(track) {
        vec![lyrics_url(
            "spotify",
            id,
            "lyssna",
            isrcs.first().map(String::as_str),
            track.duration_ms,
            recording_changed || recently_changed(id),
        )]
    } else if !isrcs.is_empty() {
        // A YouTube Music video linked to the song carries its own offset;
        // until one is, the ISRC finds the song.
        video
            .map(|id| {
                lyrics_url(
                    "youtube_music",
                    id,
                    "lyssna",
                    isrcs.first().map(String::as_str),
                    track.duration_ms,
                    recording_changed,
                )
            })
            .into_iter()
            .chain(isrcs.iter().map(|code| {
                lyrics_url(
                    "isrc",
                    code,
                    "lyssna",
                    None,
                    track.duration_ms,
                    recording_changed,
                )
            }))
            .collect()
    } else {
        bail!("Lyssna needs this song's ISRC to find its lyrics");
    };
    for mut url in urls {
        if uncurated {
            url = url.replacen("source=lyssna", "source=lyssna&channel=uncurated", 1);
        }
        match answer(client, &url)? {
            None => continue,
            Some(LyssnaAnswer::Lyrics(view)) if !uncurated && awaits_review(&view) => continue,
            Some(LyssnaAnswer::Lyrics(view)) => {
                if let Some(video) = video.filter(|_| !uncurated) {
                    let (client, song, video, offset) = (
                        client.clone(),
                        view.song.id.clone(),
                        video.to_owned(),
                        view.offset_ms,
                    );
                    std::thread::spawn(move || {
                        crate::lyssna_account::link_youtube_music(&client, &song, &video, offset)
                    });
                }
                let revision = view.revision_id.clone();
                revision_served(&revision);
                let mut lyrics = read_view(view, track.duration_ms)?;
                let (apple, writers) = std::thread::scope(|scope| {
                    let writers = scope.spawn(|| missing_songwriters(client, &lyrics));
                    let apple = if lyrics.uncurated && lyrics.credits.is_empty() {
                        pending_author(client, &revision)
                    } else {
                        apple_credit(client, &lyrics, &revision)
                    };
                    (apple, writers.join().unwrap_or_default())
                });
                lyrics.credits.extend(apple);
                lyrics.songwriters.extend(writers);
                return Ok((lyrics, revision));
            }
            Some(LyssnaAnswer::Instrumental(view)) if view.instrumental => {
                let lyrics = Lyrics {
                    instrumental: true,
                    synced: true,
                    source: "lyssna".into(),
                    source_credit: view.credit.filter(|credit| !credit.text.trim().is_empty()),
                    winter: Season::winter(view.gimmicks.as_ref()),
                    new_year: Season::new_year(view.gimmicks.as_ref()),
                    ..Lyrics::default()
                };
                return Ok((lyrics, String::new()));
            }
            Some(LyssnaAnswer::Instrumental(_)) => continue,
        }
    }
    if isrcs.is_empty() {
        // The recording's other releases weren't asked.
        bail!("No Lyssna lyrics for this song");
    }
    Err(Missing("No Lyssna lyrics for this song".into()).into())
}

#[derive(Deserialize)]
struct Revision {
    id: String,
    #[serde(default)]
    parent_id: Option<String>,
    source: String,
    #[serde(default)]
    timing_kind: String,
}

/// The lyrics' contributors are accounts only. When they don't add up to the whole song, the rest
/// is a sync that came from outside Lyssna: Apple Music's, when the revision shown was made from
/// one it synced word by word and at least half of that is left. Line-by-line Apple lyrics are only
/// the starting point, never credited.
fn apple_credit(client: &Client, lyrics: &Lyrics, revision: &str) -> Option<Credit> {
    let song = lyrics.song_id.as_deref()?;
    if lyrics.lines.iter().all(|line| line.words.is_empty()) {
        return None;
    }
    let credit = apple_music_credit(&lyrics.credits)?;
    let url = format!("{}/v1/songs/{song}/revisions", crate::lyssna_account::API);
    let revisions = view::<Vec<Revision>>(client, &url).ok()??;
    made_from_apple_words(&revisions, revision).then_some(credit)
}

/// Whether the closest Apple Music revision this one descends from was word-synced.
fn made_from_apple_words(revisions: &[Revision], served: &str) -> bool {
    let mut at = Some(served);
    // A chain is never longer than the list, so a loop in it ends too.
    for _ in 0..revisions.len() {
        let Some(revision) = at.and_then(|id| revisions.iter().find(|known| known.id == id)) else {
            return false;
        };
        if revision.source == "apple_music" {
            return revision.timing_kind == "word";
        }
        at = revision.parent_id.as_deref();
    }
    false
}

/// The writers Lyssna's own song page credits, for lyrics that name none.
fn missing_songwriters(client: &Client, lyrics: &Lyrics) -> Vec<String> {
    #[derive(Deserialize)]
    struct Details {
        #[serde(default)]
        credits: Vec<SongCredit>,
    }
    #[derive(Deserialize)]
    struct SongCredit {
        role: String,
        name: String,
    }
    let Some(song) = lyrics
        .song_id
        .as_deref()
        .filter(|_| lyrics.songwriters.is_empty())
    else {
        return Vec::new();
    };
    let url = format!("{}/v1/songs/{song}", crate::lyssna_account::API);
    let Ok(Some(details)) = view::<Details>(client, &url) else {
        return Vec::new();
    };
    let mut names: Vec<String> = Vec::new();
    for credit in details.credits {
        let name = credit.name.trim();
        if matches!(
            credit.role.to_ascii_lowercase().as_str(),
            "writer" | "composer" | "lyricist"
        ) && !name.is_empty()
            && !names.iter().any(|known| known == name)
        {
            names.push(name.to_owned());
        }
    }
    names
}

/// Apple Music's share: what the accounts leave over, when that is at least half of the lyrics and
/// any of the timing.
fn apple_music_credit(credits: &[Credit]) -> Option<Credit> {
    let rest = |part: fn(&Credit) -> f64| {
        (100.0 - credits.iter().map(part).sum::<f64>()).clamp(0.0, 100.0)
    };
    let timing_share = rest(|credit| credit.timing_share);
    let share = rest(|credit| credit.share);
    // Each account's share is rounded to two decimals.
    let rounding = credits.len() as f64 * 0.005 + 1e-8;
    (share + rounding >= 50.0 && timing_share > rounding).then(|| Credit {
        username: Some("Apple Music".into()),
        share,
        text_share: rest(|credit| credit.text_share),
        timing_share,
        original: true,
        source: Some("apple_music".into()),
        ..Credit::default()
    })
}

fn awaits_review(view: &LyricsView) -> bool {
    matches!(
        view.status.as_deref(),
        Some("pending" | "changes_requested")
    )
}

/// A song marked instrumental that has no lyrics lines shows as instrumental.
fn read_view(view: LyricsView, duration_ms: u64) -> Result<Lyrics> {
    let uncurated = awaits_review(&view);
    let mut lyrics = if view.song.instrumental && view.ttml.trim().is_empty() {
        Lyrics::default()
    } else {
        parse_ttml(&view.ttml, duration_ms)?
    };
    shift(&mut lyrics, view.offset_ms);
    lyrics.instrumental |= view.song.instrumental && lyrics.lines.is_empty();
    lyrics.synced |= lyrics.instrumental;
    lyrics.source = "lyssna".into();
    lyrics.uncurated = uncurated;
    lyrics.credits = view.contributors;
    lyrics.reviewers = view.reviewers;
    lyrics.song_id = Some(view.song.id);
    lyrics.offset_ms = view.offset_ms;
    lyrics.winter = Season::winter(view.gimmicks.as_ref());
    lyrics.new_year = Season::new_year(view.gimmicks.as_ref());
    Ok(lyrics)
}

/// Apple Music's lyrics for the recording, found by its ISRC. A 404, or a
/// 503 while Apple cannot be asked, leaves the song to the other sources.
/// Spotify can give a recording several ISRCs (the track's own, then its
/// regional alternatives), and Apple may file the song under any of them,
/// so each is asked in turn until one has lyrics.
pub fn fetch_apple(
    client: &Client,
    isrcs: impl FnOnce() -> Vec<String>,
    track: &Track,
) -> Result<Lyrics> {
    const MOST_ASKED: usize = 4;
    if spotify_id(track).is_none() && !track.uri.starts_with("ytm:track:") && !track.is_local {
        bail!("Apple Music lyrics need a track with an ISRC");
    }
    let isrcs: Vec<String> = isrcs()
        .into_iter()
        .map(|isrc| isrc.trim().to_ascii_uppercase())
        .filter(|isrc| isrc.len() == 12 && isrc.bytes().all(|b| b.is_ascii_alphanumeric()))
        .take(MOST_ASKED)
        .collect();
    // Why a song got no Apple Music lyrics, with the ISRCs asked, so a miss
    // can be told apart from an ISRC Apple files under another code.
    let missed = |why: &str| {
        crate::native::diagnostic(&format!(
            "apple lyrics {}: {why} (ISRCs: {})",
            track.uri,
            if isrcs.is_empty() {
                "none".to_owned()
            } else {
                isrcs.join(", ")
            }
        ));
    };
    if isrcs.is_empty() && !track.uri.starts_with("ytm:track:") {
        missed("no ISRC");
        bail!("No ISRC to find Apple Music lyrics with");
    }
    let mut found = None;
    for isrc in &isrcs {
        let url = lyrics_url("isrc", isrc, "apple_music", None, track.duration_ms, false);
        match view::<AppleView>(client, &url) {
            Ok(Some(view)) => {
                found = Some(view);
                break;
            }
            Ok(None) => {}
            Err(error) => {
                missed(&format!("{error:#}"));
                if unreachable(&error)
                    && let Ok(mut last) = APPLE_UNAVAILABLE.lock()
                {
                    *last = Some(track.uri.clone());
                }
                return Err(error);
            }
        }
    }
    if found.is_none()
        && let Some(apple_id) = apple_song_by_search(client, track)?
    {
        let url = lyrics_url(
            "apple_music",
            &apple_id.to_string(),
            "apple_music",
            None,
            track.duration_ms,
            false,
        );
        found = view::<AppleView>(client, &url).inspect_err(|error| {
            missed(&format!("{error:#}"));
            if unreachable(error)
                && let Ok(mut last) = APPLE_UNAVAILABLE.lock()
            {
                *last = Some(track.uri.clone());
            }
        })?;
    }
    let Some(view) = found else {
        missed("none found, by ISRC or by title");
        return Err(Missing("No Apple Music lyrics for this song".into()).into());
    };
    if !same_recording(&view.ttml, track.duration_ms) {
        missed("timed to another recording");
        return Err(
            Missing("Apple Music's lyrics are for another version of this song".into()).into(),
        );
    }
    let mut lyrics = parse_ttml(&view.ttml, track.duration_ms)?;
    shift(&mut lyrics, view.offset_ms);
    lyrics.source = "apple_music".into();
    lyrics.source_credit = view.credit.filter(|credit| !credit.text.trim().is_empty());
    lyrics.apple_original = apple_original(view.apple_id, &view.ttml);
    lyrics.winter = Season::winter(view.gimmicks.as_ref());
    lyrics.new_year = Season::new_year(view.gimmicks.as_ref());
    Ok(lyrics)
}

/// Apple can file a recording under an ISRC Spotify doesn't give it. Its
/// public catalogue search finds the song by title and artist instead; only
/// an exact match within two seconds of the track's length is taken, and
/// its lyrics still pass the same-recording check. An error when the search
/// could not be made, which says nothing about the song.
fn apple_song_by_search(client: &Client, track: &Track) -> Result<Option<u64>> {
    let raw_artist = track
        .artists
        .first()
        .map(|artist| artist.name.as_str())
        .unwrap_or_default();
    if track.name.trim().is_empty() || raw_artist.trim().is_empty() || track.duration_ms == 0 {
        return Ok(None);
    }
    let pace = || {
        crate::lyric_answers::SEARCHES
            .lock()
            .unwrap_or_else(|error| error.into_inner())
    };
    let mut unasked = None;
    let is_ytm = track.uri.starts_with("ytm:track:");
    let artist = if is_ytm {
        crate::local_isrc::clean_ytm_artist(raw_artist)
    } else {
        raw_artist.trim().to_owned()
    };
    let titles = if is_ytm {
        crate::local_isrc::ytm_title_candidates(&track.name, &artist)
    } else {
        vec![track.name.clone()]
    };
    for title in titles {
        if !pace().take(Instant::now()) {
            unasked = Some(anyhow::anyhow!("Apple's search is resting"));
            break;
        }
        let term = format!("{title} {artist}");
        let resp = match client
            .get("https://itunes.apple.com/search")
            .query(&[
                ("term", term.as_str()),
                ("media", "music"),
                ("entity", "song"),
                ("limit", "10"),
            ])
            .send()
        {
            Ok(response) if response.status().is_success() => response,
            Ok(response) => {
                if matches!(response.status().as_u16(), 403 | 429 | 503) {
                    let wait = crate::lyric_sources::retry_after(response.headers());
                    pace().back_off(Instant::now(), wait);
                }
                unasked = Some(anyhow::anyhow!(
                    "Apple's search answered HTTP {}",
                    response.status().as_u16()
                ));
                continue;
            }
            Err(error) => {
                unasked = Some(error.into());
                continue;
            }
        };
        let Ok(found) = resp.json::<SearchAnswer>() else {
            continue;
        };
        let candidate_track = Track {
            name: title,
            artists: vec![crate::model::Artist {
                name: artist.clone(),
                ..Default::default()
            }],
            duration_ms: track.duration_ms,
            uri: track.uri.clone(),
            ..Default::default()
        };
        if let Some(id) = matching_apple_song(&found.results, &candidate_track) {
            return Ok(Some(id));
        }
    }
    unasked.map_or(Ok(None), Err)
}

#[derive(Deserialize)]
struct SearchAnswer {
    #[serde(default)]
    results: Vec<SearchSong>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchSong {
    #[serde(default)]
    track_id: u64,
    #[serde(default)]
    track_name: String,
    #[serde(default)]
    artist_name: String,
    #[serde(default)]
    track_time_millis: u64,
}

fn matching_apple_song(songs: &[SearchSong], track: &Track) -> Option<u64> {
    let tolerance_ms: u64 = if track.uri.starts_with("ytm:track:") {
        10_000
    } else {
        2_000
    };
    let plain = |text: &str| {
        text.to_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .filter(|word| !word.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    };
    let title = plain(&track.name);
    let artist = plain(&track.artists.first()?.name);
    if title.is_empty() || artist.is_empty() {
        return None;
    }
    songs
        .iter()
        .filter(|song| {
            song.track_id > 0
                && plain(&song.track_name) == title
                && plain(&song.artist_name).contains(&artist)
                && song.track_time_millis.abs_diff(track.duration_ms) <= tolerance_ms
        })
        .min_by_key(|song| song.track_time_millis.abs_diff(track.duration_ms))
        .map(|song| song.track_id)
}

/// Apple can file several recordings under one ISRC, and Lyssna may answer
/// with lyrics timed to another one (a live take, an extended cut). Apple's
/// TTML states the length of the recording it was timed to, so lyrics for a
/// recording longer or shorter than the one playing are not used. Some
/// files state a length that ends before their lyrics do.
fn same_recording(ttml: &str, duration_ms: u64) -> bool {
    const TOLERANCE_MS: u64 = 10_000;
    let Ok(document) = roxmltree::Document::parse(ttml) else {
        return true;
    };
    let Some(length) = document
        .descendants()
        .find(|node| node.has_tag_name("body"))
        .and_then(|body| body.attribute("dur"))
        .and_then(crate::lyrics::timestamp)
    else {
        return true;
    };
    let sung = document
        .descendants()
        .filter(|node| node.has_tag_name("p") || node.has_tag_name("span"))
        .filter_map(|node| node.attribute("end").and_then(crate::lyrics::timestamp))
        .max()
        .unwrap_or(0);
    duration_ms == 0 || length.max(sung).abs_diff(duration_ms) <= TOLERANCE_MS
}

/// Only Apple's word-by-word syncs are named as the original of an edit;
/// line-by-line ones are just where a sync starts and get no credit.
fn apple_original(apple_id: Option<String>, ttml: &str) -> Option<crate::lyrics::AppleOriginal> {
    use sha2::{Digest, Sha256};
    if !word_synced(ttml) {
        return None;
    }
    let apple_id = apple_id
        .filter(|id| (1..=15).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit()))?;
    let sha256 = Sha256::digest(ttml.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Some(crate::lyrics::AppleOriginal { apple_id, sha256 })
}

/// Whether a TTML times its words: a line holds a timed span.
fn word_synced(ttml: &str) -> bool {
    roxmltree::Document::parse(ttml).is_ok_and(|document| {
        let line_timed = document.root_element().attributes().any(|attribute| {
            attribute.name() == "timing"
                && matches!(
                    attribute.value().trim().to_ascii_lowercase().as_str(),
                    "line" | "none"
                )
        });
        !line_timed
            && document
                .descendants()
                .filter(|node| node.has_tag_name("p"))
                .any(|line| {
                    line.descendants()
                        .any(|span| span.has_tag_name("span") && span.attribute("begin").is_some())
                })
    })
}

/// The song's offset for this platform moves every timestamp.
fn shift(lyrics: &mut Lyrics, offset_ms: i64) {
    let moved = |time: &mut u64| *time = time.saturating_add_signed(offset_ms);
    for line in &mut lyrics.lines {
        moved(&mut line.start_ms);
        moved(&mut line.end_ms);
        for word in line.words.iter_mut().chain(&mut line.romanization_words) {
            moved(&mut word.start_ms);
            moved(&mut word.end_ms);
        }
    }
}

/// A random ID kept on this computer, so plays count once per listener
/// without signing in.
fn client_id() -> Option<String> {
    let file = crate::config::data_dir().ok()?.join("lyssna-client-id");
    if let Ok(id) = fs::read_to_string(&file)
        && id.trim().len() >= 16
    {
        return Some(id.trim().to_owned());
    }
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).ok()?;
    let id: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    let _ = fs::write(&file, &id);
    Some(id)
}

/// Lyssna's seasonal calendar: when winter and New Year run, for songs
/// whose lyrics came from elsewhere and so brought no gimmicks.
pub fn seasonal_calendar(client: &Client) -> Result<Option<serde_json::Value>> {
    let url = format!("{}/v1/gimmicks", crate::lyssna_account::API);
    view(client, &url)
}

/// Counts a play while Lyssna's lyrics show; the server keeps one per
/// listener per song every 30 minutes.
pub fn record_play(client: &Client, song_id: &str) {
    if !song_id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return;
    }
    let mut request = crate::lyssna_account::keyed(client.post(format!(
        "{}/v1/songs/{song_id}/play",
        crate::lyssna_account::API
    )));
    if let Some(id) = client_id() {
        request = request.json(&serde_json::json!({ "client_id": id }));
    }
    let _ = request.send();
}

/// Counts a play of Apple Music's lyrics, which have no Lyssna song, under
/// the Apple song's ID. Views are the website's own, so the app sends none.
pub fn record_apple_play(client: &Client, apple_id: &str) {
    if apple_id.is_empty() || !apple_id.bytes().all(|b| b.is_ascii_digit()) {
        return;
    }
    let mut play = crate::lyssna_account::keyed(client.post(format!(
        "{}/v1/external/apple_music/{apple_id}/play",
        crate::lyssna_account::API
    )));
    if let Some(id) = client_id() {
        play = play.json(&serde_json::json!({ "client_id": id }));
    }
    let _ = play.send();
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_sync_awaiting_review_shows_until_it_is_the_published_one() {
        let sync = |uncurated| Lyrics {
            uncurated,
            ..Lyrics::default()
        };
        let picked = |published: Option<&str>, open: Option<(bool, &str)>| {
            super::newest(
                published
                    .map(|revision| (sync(false), revision.to_owned()))
                    .ok_or_else(|| anyhow::anyhow!("none")),
                open.map(|(uncurated, revision)| (sync(uncurated), revision.to_owned())),
            )
            .ok()
            .map(|lyrics| lyrics.uncurated)
        };
        assert_eq!(picked(Some("a"), Some((true, "b"))), Some(true));
        assert_eq!(picked(Some("a"), Some((true, "a"))), Some(false));
        assert_eq!(picked(Some("a"), Some((false, "b"))), Some(false));
        assert_eq!(picked(None, Some((true, "b"))), Some(true));
        assert_eq!(picked(None, None), None);
    }

    #[test]
    fn only_word_synced_apple_music_keeps_a_credit() {
        let revision = |id: &str, parent: &str, source: &str, timing_kind: &str| super::Revision {
            id: id.into(),
            parent_id: (!parent.is_empty()).then(|| parent.into()),
            source: source.into(),
            timing_kind: timing_kind.into(),
        };
        let history = [
            revision("a", "", "apple_music", "word"),
            revision("b", "a", "community", "word"),
            // Started over, so none of Apple's timing is in it.
            revision("c", "", "community", "word"),
            revision("d", "", "apple_music", "line"),
            revision("e", "d", "community", "word"),
            revision("f", "g", "community", "word"),
            revision("g", "f", "community", "word"),
        ];
        let credited = |served: &str| super::made_from_apple_words(&history, served);
        assert!(credited("a") && credited("b"));
        for served in ["c", "d", "e", "f", "missing"] {
            assert!(!credited(served), "{served}");
        }
    }

    #[test]
    fn apple_lyrics_for_another_recording_are_refused() {
        let ttml = |dur: &str| {
            format!(
                r#"<tt xmlns="http://www.w3.org/ns/ttml"><body dur="{dur}"><div><p begin="00:00:14.660" end="00:00:20.910">Line</p></div></body></tt>"#
            )
        };
        assert!(same_recording(&ttml("00:04:27.973"), 267_973));
        assert!(same_recording(&ttml("00:04:30.000"), 267_973));
        assert!(!same_recording(&ttml("00:10:38.930"), 267_973));
        assert!(!same_recording(&ttml("00:03:10.000"), 267_973));
        // A stated length can be wrong; lyrics that end near the song's end fit.
        assert!(same_recording(
            r#"<tt><body dur="00:03:10.000"><p begin="1.0" end="00:04:25.000">x</p></body></tt>"#,
            267_973
        ));
        assert!(same_recording(
            r#"<tt xmlns="http://www.w3.org/ns/ttml"><body/></tt>"#,
            267_973
        ));
    }

    #[test]
    fn only_a_passing_failure_asks_apple_again() {
        let refused = |status| crate::lyric_sources::refused("Lyssna", status, None);
        assert!(unreachable(&refused(503)));
        assert!(!unreachable(&refused(400)));
        assert!(!unreachable(
            &Missing("No Apple Music lyrics for this song".into()).into()
        ));
        *APPLE_UNAVAILABLE.lock().unwrap() = Some("spotify:track:a".into());
        assert!(!apple_was_unavailable("spotify:track:b"));
        assert!(apple_was_unavailable("spotify:track:a"));
        assert!(!apple_was_unavailable("spotify:track:a"));
    }

    #[test]
    fn apple_search_takes_only_the_same_song_by_length() {
        let track = Track {
            name: "The Greatest Show".into(),
            artists: vec![crate::model::Artist {
                name: "Panic! At The Disco".into(),
                ..Default::default()
            }],
            duration_ms: 174_306,
            ..Track::default()
        };
        let song = |id: u64, title: &str, artist: &str, length: u64| SearchSong {
            track_id: id,
            track_name: title.into(),
            artist_name: artist.into(),
            track_time_millis: length,
        };
        let songs = [
            song(
                1,
                "The Greatest Show",
                "Hugh Jackman & The Greatest Showman Ensemble",
                302_147,
            ),
            song(
                2,
                "The Greatest Show (Instrumental)",
                "Panic! At the Disco",
                174_306,
            ),
            song(3, "The Greatest Show", "Panic! At the Disco", 177_000),
            song(
                1439343343,
                "The Greatest Show",
                "Panic! At the Disco",
                174_307,
            ),
            song(
                1441469818,
                "The Greatest Show",
                "Panic! At the Disco",
                174_900,
            ),
        ];
        assert_eq!(matching_apple_song(&songs, &track), Some(1439343343));
        assert_eq!(matching_apple_song(&songs[..3], &track), None);
        let unnamed = Track {
            name: String::new(),
            ..track.clone()
        };
        assert_eq!(matching_apple_song(&songs, &unnamed), None);
    }

    #[test]
    fn apple_original_names_the_sync_by_id_and_hash() {
        use sha2::{Digest, Sha256};
        const WORD_SYNCED: &str = r#"<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="1" end="2"><span begin="1" end="2">One</span></p></div></body></tt>"#;
        const LINE_SYNCED: &str = r#"<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="1" end="2">One</p></div></body></tt>"#;
        let original = apple_original(Some("1440857781".into()), WORD_SYNCED).unwrap();
        assert_eq!(original.apple_id, "1440857781");
        assert_eq!(
            original.sha256,
            format!("{:x}", Sha256::digest(WORD_SYNCED.as_bytes()))
        );
        assert!(apple_original(Some("not-a-number".into()), WORD_SYNCED).is_none());
        assert!(apple_original(None, WORD_SYNCED).is_none());
        // Line-by-line Apple lyrics are never named as an edit's original.
        assert!(apple_original(Some("1440857781".into()), LINE_SYNCED).is_none());
    }

    #[test]
    fn apple_music_gets_what_the_accounts_leave() {
        let person = Credit {
            username: Some("Someone".into()),
            share: 13.0,
            text_share: 0.0,
            timing_share: 28.0,
            ..Credit::default()
        };
        let apple = apple_music_credit(std::slice::from_ref(&person)).unwrap();
        assert_eq!(apple.username.as_deref(), Some("Apple Music"));
        assert_eq!(apple.source.as_deref(), Some("apple_music"));
        assert_eq!(
            (apple.share, apple.text_share, apple.timing_share),
            (87.0, 100.0, 72.0)
        );
        let whole = Credit {
            share: 100.0,
            timing_share: 100.0,
            ..person
        };
        assert!(apple_music_credit(&[whole]).is_none());
        let half = |share| Credit {
            share,
            timing_share: 30.0,
            ..Credit::default()
        };
        assert!(apple_music_credit(&[half(50.0)]).is_some());
        assert!(apple_music_credit(&[half(51.0)]).is_none());
    }

    use super::*;

    #[test]
    fn only_a_fitting_well_formed_winter_season_snows() {
        let season = |value| Season::winter(Some(&value));
        assert_eq!(
            season(serde_json::json!({"winter": {"fits": true,
                "starts": "2026-12-01T00:00:00", "ends": "2026-12-27T00:00:00"}})),
            Some(Season {
                starts: "2026-12-01T00:00:00".into(),
                ends: "2026-12-27T00:00:00".into(),
                countdown_to: None,
            })
        );
        assert!(
            season(serde_json::json!({"winter": {"fits": false,
            "starts": "2026-12-01T00:00:00", "ends": "2026-12-27T00:00:00"}}))
            .is_none()
        );
        assert!(
            season(serde_json::json!({"winter": {"fits": true,
            "starts": "2026-12-01T00:00:00Z", "ends": "2026-12-27T00:00:00"}}))
            .is_none()
        );
        assert!(
            season(serde_json::json!({"winter": {"fits": true,
            "starts": "2026-12-27T00:00:00", "ends": "2026-12-01T00:00:00"}}))
            .is_none()
        );
        assert!(season(serde_json::json!({"new_year": {"fits": true}})).is_none());
        assert!(Season::winter(None).is_none());
    }

    #[test]
    fn new_year_keeps_its_countdown() {
        let gimmicks = serde_json::json!({"new_year": {"fits": true, "active": true,
            "starts": "2026-12-31T06:00:00", "ends": "2027-01-01T12:00:00",
            "countdown_to": "2027-01-01T00:00:00"}});
        assert_eq!(
            Season::new_year(Some(&gimmicks)),
            Some(Season {
                starts: "2026-12-31T06:00:00".into(),
                ends: "2027-01-01T12:00:00".into(),
                countdown_to: Some("2027-01-01T00:00:00".into()),
            })
        );
        let malformed = serde_json::json!({"new_year": {"fits": true,
            "starts": "2026-12-31T06:00:00", "ends": "2027-01-01T12:00:00",
            "countdown_to": "midnight"}});
        assert_eq!(
            Season::new_year(Some(&malformed)).and_then(|season| season.countdown_to),
            None
        );
    }

    #[test]
    fn reads_the_lyrics_view_and_applies_the_offset() {
        let view: LyricsView = serde_json::from_value(serde_json::json!({
            "song": {"id": "0193", "title": "T", "artists": ["A"]},
            "channel": "curated", "status": "approved", "revision_id": "r", "timing_kind": "word",
            "offset_ms": -250, "score": 0, "vote_count": 0,
            "contributors": [
                {"user_id": "u1", "username": "Arashii", "avatar_url": "https://api.lyssna.org/v1/images/a.png",
                 "units": 10, "share": 75.0, "text_share": 100.0, "timing_share": 50.0, "original": true},
                {"units": 3, "share": 25.0, "text_share": 0.0, "timing_share": 50.0, "original": false}
            ],
            "reviewers": [{"user_id": "u2", "username": "Spiral", "avatar_url": null, "approvals": 1, "reviews": 3}],
            "ttml": r#"<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="1.000" end="2.000"><span begin="1.000" end="2.000">Hi</span></p></div></body></tt>"#
        }))
        .unwrap();
        assert_eq!(view.contributors[0].username.as_deref(), Some("Arashii"));
        assert!(view.contributors[1].username.is_none());
        assert_eq!(view.reviewers[0].username, "Spiral");
        assert_eq!(view.reviewers[0].reviews, Some(3));
        let mut lyrics = parse_ttml(&view.ttml, 3000).unwrap();
        shift(&mut lyrics, view.offset_ms);
        assert_eq!(lyrics.lines[0].start_ms, 750);
        assert_eq!(lyrics.lines[0].words[0].end_ms, 1750);
        shift(&mut lyrics, -5000);
        assert_eq!(lyrics.lines[0].start_ms, 0);
    }

    #[test]
    fn a_just_submitted_song_skips_the_edge_cache() {
        let track = Track {
            id: Some("0VjIjW4GlUZAMYd2vXMi3b".into()),
            ..Track::default()
        };
        assert!(!recently_changed("0VjIjW4GlUZAMYd2vXMi3b"));
        assert!(
            !lyrics_url(
                "spotify",
                "0VjIjW4GlUZAMYd2vXMi3b",
                "lyssna",
                None,
                0,
                false
            )
            .contains("fresh")
        );
        mark_changed(&track);
        assert!(recently_changed("0VjIjW4GlUZAMYd2vXMi3b"));
        assert!(
            lyrics_url("spotify", "0VjIjW4GlUZAMYd2vXMi3b", "lyssna", None, 0, true)
                .contains("&fresh=")
        );
    }

    #[test]
    fn a_sent_revision_is_awaited_until_it_is_served() {
        await_revision("r1");
        revision_served("r0");
        assert!(awaits_revision("r1"));
        await_revision("r2");
        assert!(!awaits_revision("r1"));
        revision_served("r2");
        assert!(!awaits_revision("r2"));
    }

    #[test]
    fn the_isrc_travels_in_the_same_request() {
        let url = lyrics_url(
            "spotify",
            "0VjIjW4GlUZAMYd2vXMi3b",
            "lyssna",
            Some("USUM71900001"),
            0,
            false,
        );
        assert!(url.ends_with(
            "/v1/lyrics/spotify/0VjIjW4GlUZAMYd2vXMi3b?source=lyssna&isrc=USUM71900001"
        ));
        let url = lyrics_url(
            "spotify",
            "0VjIjW4GlUZAMYd2vXMi3b",
            "lyssna",
            Some("USUM71900001"),
            0,
            true,
        );
        assert!(url.contains("?source=lyssna&isrc=USUM71900001&fresh="));
    }

    #[test]
    fn the_track_length_picks_the_recording() {
        let url = lyrics_url(
            "spotify",
            "4xanWVQIzdCf51mg8cd1cQ",
            "lyssna",
            Some("USRW30200005"),
            267_973,
            false,
        );
        assert!(url.ends_with("?source=lyssna&isrc=USRW30200005&duration_ms=267973"));
        let url = lyrics_url("isrc", "USRW30200005", "apple_music", None, 267_973, false);
        assert!(
            url.ends_with("/v1/lyrics/isrc/USRW30200005?source=apple_music&duration_ms=267973")
        );
        let url = lyrics_url(
            "spotify",
            "4xanWVQIzdCf51mg8cd1cQ",
            "lyssna",
            None,
            267_973,
            true,
        );
        assert!(url.contains("?source=lyssna&duration_ms=267973&fresh="));
        for unknown in [0, 999, 3_600_001] {
            let url = lyrics_url("isrc", "USRW30200005", "apple_music", None, unknown, false);
            assert!(!url.contains("duration_ms"));
        }
        for edge in [1_000, 3_600_000] {
            let url = lyrics_url("isrc", "USRW30200005", "apple_music", None, edge, false);
            assert!(url.ends_with(&format!("&duration_ms={edge}")));
        }
    }

    #[test]
    fn a_recording_marked_instrumental_reads_as_instrumental() {
        let answer: LyssnaAnswer = serde_json::from_value(serde_json::json!({
            "source": "lyssna", "instrumental": true, "isrc": "USUM71900001",
            "timing_kind": "static", "offset_ms": 0, "ttml": "",
            "credit": {"text": "Lyrics provided by Lyssna", "url": "https://lyssna.org"}
        }))
        .unwrap();
        assert!(matches!(answer, LyssnaAnswer::Instrumental(ref view) if view.instrumental));
        let answer: LyssnaAnswer = serde_json::from_value(serde_json::json!({
            "song": {"id": "0193", "title": "T", "artists": ["A"], "instrumental": true},
            "offset_ms": 0, "contributors": [], "ttml": ""
        }))
        .unwrap();
        let LyssnaAnswer::Lyrics(view) = answer else {
            panic!("a song's answer reads as lyrics");
        };
        let lyrics = read_view(view, 1000).unwrap();
        assert!(lyrics.instrumental && lyrics.lines.is_empty());
        assert_eq!(lyrics.song_id.as_deref(), Some("0193"));
    }

    #[test]
    fn a_song_flagged_instrumental_with_lyrics_shows_its_lyrics() {
        let answer: LyssnaAnswer = serde_json::from_value(serde_json::json!({
            "song": {"id": "0194", "title": "T", "artists": ["A"], "instrumental": true},
            "offset_ms": 0, "contributors": [],
            "ttml": "<tt><body><div><p begin=\"1s\" end=\"2s\">Hi</p></div></body></tt>"
        }))
        .unwrap();
        let LyssnaAnswer::Lyrics(view) = answer else {
            panic!("a song's answer reads as lyrics");
        };
        let lyrics = read_view(view, 3000).unwrap();
        assert!(!lyrics.instrumental);
        assert_eq!(lyrics.lines.len(), 1);
    }

    #[test]
    fn apple_music_is_asked_by_isrc_alone() {
        assert!(
            lyrics_url("isrc", "USUM71900001", "apple_music", None, 0, false)
                .ends_with("/v1/lyrics/isrc/USUM71900001?source=apple_music")
        );
    }

    #[test]
    fn reads_apple_musics_answer_and_its_credit() {
        let view: AppleView = serde_json::from_value(serde_json::json!({
            "source": "apple_music", "apple_id": "1440857781", "timing_kind": "line", "offset_ms": 0,
            "ttml": "<tt/>",
            "credit": {"text": "Lyrics provided by Apple Music via Lyssna", "url": "https://lyssna.org"}
        }))
        .unwrap();
        assert_eq!(view.offset_ms, 0);
        assert_eq!(
            view.credit.unwrap().text,
            "Lyrics provided by Apple Music via Lyssna"
        );
    }

    #[test]
    fn only_spotify_tracks_are_looked_up() {
        let mut track = Track {
            id: Some("4cOdK2wGLETKBW3PvgPWqT".into()),
            ..Track::default()
        };
        assert!(spotify_id(&track).is_some());
        track.is_local = true;
        assert!(spotify_id(&track).is_none());
        track.is_local = false;
        track.id = Some("../etc".into());
        assert!(spotify_id(&track).is_none());
    }
}
