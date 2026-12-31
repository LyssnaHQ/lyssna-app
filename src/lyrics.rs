use std::{fs, path::Path};

use anyhow::{Context, Result, bail, ensure};
use reqwest::blocking::Client;
use sha2::{Digest, Sha256};

use crate::{config::data_dir, model::Track};

pub use crate::lyric_parse::*;
fn track_key(track: &Track) -> String {
    format!("{:x}", Sha256::digest(track.uri.as_bytes()))
}

pub fn import_file(path: &Path, track: &Track) -> Result<Lyrics> {
    ensure!(
        fs::metadata(path)?.len() <= 2_000_000,
        "Lyric file exceeds 2 MB"
    );
    let text = fs::read_to_string(path).context("Cannot read lyrics as UTF-8")?;
    import_text(
        path.file_name()
            .and_then(|name| name.to_str())
            .unwrap_or_default(),
        &text,
        track,
    )
}

/// How an imported lyric file is kept, following Spicy Lyrics' Load TTML
/// modes (iPixelGalaxy/spicy-lyrics, UploadTTMLModal, AGPL-3.0).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ImportMode {
    /// Saved on disk; used whenever the song plays.
    #[default]
    Persistent,
    /// Kept in memory until the app restarts.
    Session,
    /// Shown now only; the next lyrics load replaces it.
    Temporary,
}

static SESSION: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, Lyrics>>> =
    std::sync::LazyLock::new(Default::default);

pub fn import_with_mode(
    filename: &str,
    text: &str,
    track: &Track,
    mode: ImportMode,
) -> Result<Lyrics> {
    match mode {
        ImportMode::Persistent => import_text(filename, text, track),
        ImportMode::Session => {
            let (lyrics, _) = parse_import(filename, text, track)?;
            if let Ok(mut session) = SESSION.lock() {
                if session.len() >= 256 {
                    session.clear();
                }
                session.insert(track_key(track), lyrics.clone());
            }
            Ok(lyrics)
        }
        ImportMode::Temporary => Ok(parse_import(filename, text, track)?.0),
    }
}

/// Whether a lyric file can be opened, before a song is looked up for it.
pub fn check_import(filename: &str, text: &str) -> Result<()> {
    parse_import(filename, text, &Track::default()).map(|_| ())
}

fn parse_import(filename: &str, text: &str, track: &Track) -> Result<(Lyrics, &'static str)> {
    ensure!(text.len() <= 2_000_000, "Lyric file exceeds 2 MB");
    let extension = Path::new(filename)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    Ok(match extension.as_str() {
        "lrc" => (parse_lrc(text, track.duration_ms)?, "lrc"),
        "ttml" | "xml" => (parse_ttml(text, track.duration_ms)?, "ttml"),
        _ => bail!("Choose an .lrc, .ttml, or .xml lyric file"),
    })
}

/// A saved import, for the TTML database list.
#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct SavedLyrics {
    pub key: String,
    #[serde(default)]
    pub uri: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub artists: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub saved_at: u64,
    /// A small cover of the song's album.
    #[serde(default)]
    pub image: String,
}

pub fn saved_imports() -> Result<Vec<SavedLyrics>> {
    let directory = data_dir()?.join("lyrics").join("local");
    if let Err(error) = fs::read_dir(&directory)
        && error.kind() != std::io::ErrorKind::NotFound
    {
        return Err(error).context("Cannot read the saved lyrics");
    }
    let mut saved = saved_in(&directory);
    // Imports from before song details were kept are named only by a hash
    // of the song's URI; match them against songs from cached pages, and
    // keep the details beside the file so the lookup happens once.
    static TRIED_IMPORTS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashSet<String>>> =
        std::sync::LazyLock::new(Default::default);
    let needs_lookup = saved.iter().any(|item| {
        (item.name.is_empty() || item.image.is_empty())
            && TRIED_IMPORTS
                .lock()
                .is_ok_and(|tried| !tried.contains(&item.key))
    });
    if needs_lookup {
        let known = crate::library_cache::known_tracks();
        complete_unknown(&directory, &mut saved, |key| known.get(key).cloned());
        if let Ok(mut tried) = TRIED_IMPORTS.lock() {
            for item in &saved {
                if item.name.is_empty() || item.image.is_empty() {
                    tried.insert(item.key.clone());
                }
            }
        }
    }
    Ok(saved)
}

/// Fill in details for saved imports from looked-up songs and keep them.
pub fn complete_saved(saved: &mut [SavedLyrics], tracks: &[Track]) {
    let Ok(directory) = data_dir().map(|dir| dir.join("lyrics").join("local")) else {
        return;
    };
    if !saved
        .iter()
        .any(|item| item.name.is_empty() || item.image.is_empty())
    {
        return;
    }
    let by_key: std::collections::HashMap<String, &Track> = tracks
        .iter()
        .map(|track| (track_key(track), track))
        .collect();
    complete_unknown(&directory, saved, |key| by_key.get(key).copied().cloned());
}

fn complete_unknown(
    directory: &Path,
    saved: &mut [SavedLyrics],
    lookup: impl Fn(&str) -> Option<Track>,
) {
    for item in saved
        .iter_mut()
        .filter(|item| item.name.is_empty() || item.image.is_empty())
    {
        let Some(track) = lookup(&item.key) else {
            continue;
        };
        let details = song_details(&track);
        let before = (item.name.clone(), item.image.clone());
        if item.name.is_empty() {
            item.name = details.name;
            item.artists = details.artists;
        }
        if item.uri.is_empty() {
            item.uri = details.uri;
        }
        if item.image.is_empty() {
            item.image = details.image;
        }
        if (item.name.clone(), item.image.clone()) != before
            && let Ok(bytes) = serde_json::to_vec(item)
        {
            let _ = fs::write(directory.join(format!("{}.meta.json", item.key)), bytes);
        }
    }
}

/// Name, artists, URI and a small album cover for a saved import.
fn song_details(track: &Track) -> SavedLyrics {
    let covers = || {
        track
            .album
            .images
            .iter()
            .filter(|image| image.url.starts_with("https://"))
    };
    // The smallest cover at least 64 px wide fills the 56 px list artwork.
    let image = covers()
        .filter(|image| image.width.is_some_and(|width| width >= 64))
        .min_by_key(|image| image.width)
        .or_else(|| covers().next())
        .map(|image| image.url.clone())
        .unwrap_or_default();
    SavedLyrics {
        key: track_key(track),
        uri: track.uri.clone(),
        name: track.name.clone(),
        artists: track
            .artists
            .iter()
            .map(|artist| artist.name.as_str())
            .collect::<Vec<_>>()
            .join(", "),
        image,
        ..SavedLyrics::default()
    }
}

/// A saved import's file, named after its song, for downloading.
pub fn saved_file(key: &str) -> Result<(String, String)> {
    ensure!(
        key.len() == 64 && key.bytes().all(|byte| byte.is_ascii_hexdigit()),
        "Invalid lyrics entry"
    );
    let directory = data_dir()?.join("lyrics").join("local");
    let (path, kind) = ["ttml", "lrc", "json"]
        .into_iter()
        .map(|kind| (directory.join(format!("{key}.{kind}")), kind))
        .find(|(path, _)| path.is_file())
        .context("Saved lyrics not found")?;
    ensure!(
        fs::metadata(&path)?.len() <= 2_000_000,
        "Lyric file exceeds 2 MB"
    );
    let contents = fs::read_to_string(&path)?;
    let mut meta = fs::read(directory.join(format!("{key}.meta.json")))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<SavedLyrics>(&bytes).ok())
        .unwrap_or_default();
    if meta.key.is_empty() {
        meta.key = key.to_owned();
    }
    Ok((download_name(&meta, kind), contents))
}

/// "Song - Artists.ttml", kept valid as a Windows file name.
fn download_name(meta: &SavedLyrics, kind: &str) -> String {
    let title = if meta.name.is_empty() {
        meta.key.chars().take(12).collect()
    } else if meta.artists.is_empty() {
        meta.name.clone()
    } else {
        format!("{} - {}", meta.name, meta.artists)
    };
    let safe: String = title
        .chars()
        .map(|c| {
            if r#"<>:"/\|?*"#.contains(c) || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .take(120)
        .collect();
    format!("{}.{kind}", safe.trim().trim_end_matches('.'))
}

fn saved_in(directory: &Path) -> Vec<SavedLyrics> {
    let Ok(entries) = fs::read_dir(directory) else {
        return Vec::new();
    };
    let mut saved: Vec<SavedLyrics> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let kind = path.extension()?.to_str()?.to_owned();
            if !matches!(kind.as_str(), "ttml" | "lrc" | "json") {
                return None;
            }
            let key = path.file_stem()?.to_str()?.to_owned();
            if key.contains('.') {
                return None;
            }
            let mut item = fs::read(directory.join(format!("{key}.meta.json")))
                .ok()
                .and_then(|bytes| serde_json::from_slice::<SavedLyrics>(&bytes).ok())
                .unwrap_or_default();
            item.key = key;
            item.kind = kind;
            if item.saved_at == 0 {
                item.saved_at = entry
                    .metadata()
                    .and_then(|metadata| metadata.modified())
                    .ok()
                    .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                    .map_or(0, |age| age.as_secs());
            }
            Some(item)
        })
        .take(10_000)
        .collect();
    saved.sort_by_key(|item| std::cmp::Reverse(item.saved_at));
    saved
}

/// Delete one saved import by its key.
pub fn delete_saved(key: &str) -> Result<()> {
    ensure!(
        key.len() == 64 && key.bytes().all(|byte| byte.is_ascii_hexdigit()),
        "Invalid lyrics entry"
    );
    let directory = data_dir()?.join("lyrics").join("local");
    for extension in ["ttml", "lrc", "json", "meta.json"] {
        let _ = fs::remove_file(directory.join(format!("{key}.{extension}")));
    }
    Ok(())
}

pub fn import_text(filename: &str, text: &str, track: &Track) -> Result<Lyrics> {
    ensure!(text.len() <= 2_000_000, "Lyric file exceeds 2 MB");
    let path = Path::new(filename);
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let (lyrics, kind) = match extension.as_str() {
        "lrc" => (parse_lrc(text, track.duration_ms)?, "lrc"),
        "ttml" | "xml" => (parse_ttml(text, track.duration_ms)?, "ttml"),
        _ => bail!("Choose an .lrc, .ttml, or .xml lyric file"),
    };
    // Keep the original file per track (keyed by the Spotify URI) so it is
    // re-parsed with the current parser every time the song plays again.
    let directory = data_dir()?.join("lyrics").join("local");
    fs::create_dir_all(&directory)?;
    forget_local_in(&directory, track);
    fs::write(
        directory.join(format!("{}.{kind}", track_key(track))),
        text.as_bytes(),
    )?;
    let meta = SavedLyrics {
        kind: kind.into(),
        saved_at: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |age| age.as_secs()),
        ..song_details(track)
    };
    let _ = fs::write(
        directory.join(format!("{}.meta.json", track_key(track))),
        serde_json::to_vec(&meta)?,
    );
    Ok(lyrics)
}

/// Lyrics imported for this track, if any.
pub fn load_local(track: &Track) -> Option<Lyrics> {
    let directory = data_dir().ok()?.join("lyrics").join("local");
    load_local_in(&directory, track)
}

fn load_local_in(directory: &Path, track: &Track) -> Option<Lyrics> {
    let key = track_key(track);
    if let Ok(text) = fs::read_to_string(directory.join(format!("{key}.ttml"))) {
        return parse_ttml(&text, track.duration_ms).ok();
    }
    if let Ok(text) = fs::read_to_string(directory.join(format!("{key}.lrc"))) {
        return parse_lrc(&text, track.duration_ms).ok();
    }
    // Imports from earlier versions stored parsed JSON only.
    fs::read(directory.join(format!("{key}.json")))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
}

/// Remove lyrics imported for this track so provider lyrics are used again.
pub fn forget_local(track: &Track) -> Result<()> {
    forget_local_in(&data_dir()?.join("lyrics").join("local"), track);
    Ok(())
}

fn forget_local_in(directory: &Path, track: &Track) {
    let key = track_key(track);
    if let Ok(mut session) = SESSION.lock() {
        session.remove(&key);
    }
    for extension in ["ttml", "lrc", "json", "meta.json"] {
        let _ = fs::remove_file(directory.join(format!("{key}.{extension}")));
    }
}

/// Drop this track's saved source answers, so the next fetch asks every
/// source again and picks up newly uploaded lyrics. Imports are kept.
pub fn forget_cached(track: &Track) -> Result<()> {
    forget_cached_in(&data_dir()?.join("lyrics").join("cache"), track);
    Ok(())
}

fn forget_cached_in(directory: &Path, track: &Track) {
    crate::lyric_answers::forget_all();
    crate::lyric_answers::forget_misses(Some(&track_key(track)));
    let file = format!("{}.json", track_key(track));
    for namespace in fs::read_dir(directory).into_iter().flatten().flatten() {
        if namespace.file_type().is_ok_and(|kind| kind.is_dir()) {
            let _ = fs::remove_file(namespace.path().join(&file));
        }
    }
}

/// Forget every lyric in memory and delete the caches and imports.
pub fn clear_all() -> Result<()> {
    if let Ok(mut session) = SESSION.lock() {
        session.clear();
    }
    clear_cache()
}

/// Delete every saved source answer and each song's chosen source;
/// imported lyrics stay.
pub fn clear_cache() -> Result<()> {
    crate::lyric_answers::forget_all();
    crate::lyric_answers::forget_misses(None);
    crate::lyric_sources::clear_song_sources()?;
    let directory = data_dir()?.join("lyrics").join("cache");
    match fs::remove_dir_all(&directory) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

pub fn fetch(
    client: &Client,
    track: &Track,
    native: &crate::native::NativeControls,
) -> Result<Lyrics> {
    fetch_watched(client, track, native, &mut |_| true)
}

/// `fetch`, telling `watch` of lyrics worth showing while better ones may
/// still come.
pub fn fetch_watched(
    client: &Client,
    track: &Track,
    native: &crate::native::NativeControls,
    watch: crate::lyric_sources::Watch,
) -> Result<Lyrics> {
    fetch_from(client, track, native, true, watch)
}

/// The best lyrics already on disk, in the chosen source order, without any
/// request or token: shown at once while the sources are asked again.
pub fn cached(
    client: &Client,
    track: &Track,
    native: &crate::native::NativeControls,
) -> Option<Lyrics> {
    fetch_from(client, track, native, false, &mut |_| true).ok()
}

fn fetch_from(
    client: &Client,
    track: &Track,
    native: &crate::native::NativeControls,
    network: bool,
    watch: crate::lyric_sources::Watch,
) -> Result<Lyrics> {
    let root = data_dir()?.join("lyrics");
    let key = track_key(track);
    if let Some(lyrics) = SESSION
        .lock()
        .ok()
        .and_then(|session| session.get(&key).cloned())
    {
        return Ok(lyrics);
    }
    if let Some(lyrics) = load_local_in(&root.join("local"), track) {
        return Ok(lyrics);
    }
    // A local song's lyrics can sit beside it: song.ttml next to song.mp3.
    if track.is_local
        && let Some((name, text)) = crate::local_files::sidecar_lyrics(&track.uri)
        && let Ok(lyrics) = if name.ends_with(".ttml") {
            parse_ttml(&text, track.duration_ms)
        } else {
            parse_lrc(&text, track.duration_ms)
        }
    {
        return Ok(lyrics);
    }
    fetch_sources(
        client,
        track,
        native,
        root,
        key,
        SourcePick::Shown { network },
        watch,
    )
}

/// The best lyrics from the sources, passing over lyrics loaded or saved
/// for the song.
pub fn from_sources(
    client: &Client,
    track: &Track,
    native: &crate::native::NativeControls,
) -> Result<Lyrics> {
    let root = data_dir()?.join("lyrics");
    fetch_sources(
        client,
        track,
        native,
        root,
        track_key(track),
        SourcePick::BestTiming,
        &mut |_| true,
    )
}

#[derive(Clone, Copy)]
enum SourcePick {
    /// The lyrics page's choice; offline, only what is saved.
    Shown { network: bool },
    /// The TTML Creator's: the best timing any source has.
    BestTiming,
    /// Apple Music's alone.
    Apple,
}

/// The writers Apple Music's lyrics name, for a song nothing else credits.
pub fn apple_songwriters(
    client: &Client,
    track: &Track,
    native: &crate::native::NativeControls,
) -> Vec<String> {
    let enabled = crate::lyric_sources::enabled();
    if !enabled.iter().any(|source| source == "apple") {
        return Vec::new();
    }
    data_dir()
        .and_then(|root| {
            fetch_sources(
                client,
                track,
                native,
                root.join("lyrics"),
                track_key(track),
                SourcePick::Apple,
                &mut |_| true,
            )
        })
        .map(|lyrics| lyrics.songwriters)
        .unwrap_or_default()
}

fn fetch_sources(
    client: &Client,
    track: &Track,
    native: &crate::native::NativeControls,
    root: std::path::PathBuf,
    key: String,
    pick: SourcePick,
    watch: crate::lyric_sources::Watch,
) -> Result<Lyrics> {
    let network = match pick {
        SourcePick::Shown { network } => network,
        _ => true,
    };
    // Every enabled source is asked at once; the best answer in the chosen
    // order wins as soon as it is known, while slower sources finish in the
    // background and keep their own saved answers.
    let cache = std::sync::Arc::new(SourceCache { root, key, network });
    let song_source = crate::lyric_sources::song_source(&track.uri);
    let (client, track, native) = (client.clone(), track.clone(), native.clone());
    let sources = crate::lyric_sources::enabled();
    let uncurated = matches!(pick, SourcePick::Shown { .. })
        && crate::lyric_sources::UNCURATED.load(std::sync::atomic::Ordering::Relaxed);
    let fetch = move |source: &str| -> Result<Lyrics> {
        let is_ytm = track.uri.starts_with("ytm:track:");
        let is_spotify = track.uri.starts_with("spotify:track:");
        match source {
            "apple" => cache.get("apple-lyssna-3", &|| {
                crate::lyssna_lyrics::fetch_apple(
                    &client,
                    || {
                        if track.is_local || is_ytm {
                            crate::local_isrc::resolve_non_spotify_all(&client, &track)
                        } else {
                            native.isrcs(&track.uri).unwrap_or_default()
                        }
                    },
                    &track,
                )
            }),
            "spotify" => {
                anyhow::ensure!(is_spotify, "Spotify lyrics need a Spotify track");
                cache.get("spotify", &|| {
                    crate::lyric_sources::spotify(&native, &track)
                })
            }
            "ytmusic" => {
                anyhow::ensure!(is_ytm, "YouTube Music lyrics need a YouTube Music track");
                // Bumped to ytmusic-2 after fixing stale playerPageTabs browseId on track switch.
                cache.get("ytmusic-2", &|| crate::lyric_sources::ytmusic(&track))
            }
            "unison" => {
                anyhow::ensure!(
                    is_ytm || (is_spotify && crate::lyric_sources::unison_spotify_allowed()),
                    "Unison is on for YouTube Music songs only"
                );
                cache.get("unison-3", &|| {
                    let isrc = if is_spotify {
                        native.isrc(&track.uri).ok().flatten()
                    } else {
                        None
                    };
                    crate::lyric_sources::unison(&client, &track, isrc)
                })
            }
            "lrclib" => cache.get("lrclib", &|| crate::lyric_sources::lrclib(&client, &track)),
            // Renamed when background brackets parsing changed, and again
            // when line-by-line Apple Music lyrics stopped being credited.
            "lyssna" => {
                let isrcs = || {
                    if track.is_local || is_ytm {
                        crate::local_isrc::resolve_non_spotify_all(&client, &track)
                    } else {
                        native.isrc(&track.uri).ok().flatten().into_iter().collect()
                    }
                };
                if uncurated {
                    cache.get("lyssna-open", &|| {
                        crate::lyssna_lyrics::fetch_uncurated(&client, isrcs, &track)
                    })
                } else {
                    cache.get("lyssna-4", &|| {
                        crate::lyssna_lyrics::fetch_with_isrcs(&client, isrcs, &track)
                    })
                }
            }
            // Renamed when parsing changed, and again when model-timed
            // syncs were marked.
            "lrcred" => {
                let lyrics = cache.get("lrcred-4", &|| {
                    crate::lyric_sources::lrc_red(&client, &native, &track)
                })?;
                anyhow::ensure!(
                    !lyrics.timing_by_model || crate::lyric_sources::lrc_red_ai_allowed(),
                    "lrc.red only has an AI sync for this song"
                );
                Ok(lyrics)
            }
            _ => Err(anyhow::anyhow!("Unknown lyrics source")),
        }
    };
    let fetch: crate::lyric_sources::SourceFetch = std::sync::Arc::new(fetch);
    if matches!(pick, SourcePick::Apple) {
        return fetch("apple");
    }
    if matches!(pick, SourcePick::BestTiming) {
        let order: Vec<String> =
            song_source
                .into_iter()
                .chain(sources)
                .fold(Vec::new(), |mut order, source| {
                    if !order.contains(&source) {
                        order.push(source);
                    }
                    order
                });
        return crate::lyric_sources::fetch_best_timing(&order, fetch);
    }
    let mut pick_sources = |order: &[String]| {
        if network {
            crate::lyric_sources::fetch_best(order, fetch.clone(), &mut *watch)
        } else {
            crate::lyric_sources::fetch_best_local(order, fetch.clone())
        }
    };
    // A source chosen for this song wins whenever it has lyrics; without
    // them the usual order answers.
    let (lyrics, chosen) = match song_source.and_then(|chosen| pick_sources(&[chosen]).ok()) {
        Some(lyrics) => (lyrics, true),
        None => (pick_sources(&sources)?, false),
    };
    Ok(crate::lyric_sources::pair_syncs(
        lyrics, chosen, &sources, fetch, watch,
    ))
}

/// One song's per-source lyrics cache.
struct SourceCache {
    root: std::path::PathBuf,
    key: String,
    network: bool,
}

/// How long a source's saved lyrics are used without asking it again.
/// Lyssna says so itself with each answer (see `lyric_answers`). The others
/// rarely change, and each Apple Music lookup counts against a daily limit.
fn holds_for(namespace: &str) -> std::time::Duration {
    std::time::Duration::from_secs(if namespace.starts_with("lyssna") {
        0
    } else {
        86_400
    })
}

impl SourceCache {
    fn get(&self, namespace: &str, fetch: &dyn Fn() -> Result<Lyrics>) -> Result<Lyrics> {
        let song = format!("{namespace}/{}", self.key);
        let turn = self.network.then(|| crate::lyric_answers::turn(&song));
        let _turn = turn.as_ref().map(|turn| turn.lock());
        let cache = self.root.join("cache").join(namespace);
        let file = cache.join(format!("{}.json", self.key));
        let age = fs::metadata(&file)
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| modified.elapsed().ok());
        let fresh = age.is_some_and(|age| age < holds_for(namespace));
        let saved = || {
            fs::read(&file)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Lyrics>(&bytes).ok())
        };
        // Offline, any saved answer will do until the sources reply.
        if (fresh || !self.network)
            && let Some(lyrics) = saved()
        {
            return Ok(lyrics);
        }
        if !self.network {
            return Err(crate::lyric_sources::Unreachable("Offline and not saved".into()).into());
        }
        // A source that fails keeps its last answer, so the pick does not
        // fall to a lower source until it answers again. One that answers it
        // has no lyrics takes them away.
        let result = match crate::lyric_answers::remembered(&song) {
            Some(error) => Err(error),
            None => fetch().inspect_err(|error| {
                if !holds_for(namespace).is_zero() {
                    crate::lyric_answers::remember(&song, error);
                }
            }),
        };
        let lyrics = match result {
            Ok(lyrics) => lyrics,
            Err(error) if error.is::<crate::lyric_sources::Missing>() => {
                let _ = fs::remove_file(&file);
                return Err(error);
            }
            Err(error) => return saved().ok_or(error),
        };
        if fs::create_dir_all(&cache).is_ok() {
            let _ = fs::write(file, serde_json::to_vec(&lyrics)?);
        }
        Ok(lyrics)
    }
}
#[cfg(test)]
mod tests {
    #[test]
    fn ttml_lines_follow_their_words_when_the_paragraph_begin_is_wrong() {
        let lyrics = super::parse_ttml(
            r#"<tt xmlns="http://www.w3.org/ns/ttml"><body><div>
<p begin="00:01.000" end="00:02.000"><span begin="00:01.000" end="00:02.000">First</span></p>
<p begin="00:00.000" end="00:18.637"><span begin="00:17.925" end="00:18.637">Later</span></p>
<p begin="00:05.000" end="00:06.000"><span begin="00:05.000" end="00:06.000">Middle</span></p>
</div></body></tt>"#,
            200_000,
        )
        .unwrap();
        let order: Vec<_> = lyrics.lines.iter().map(|line| line.text.as_str()).collect();
        assert_eq!(order, ["First", "Middle", "Later"]);
        assert_eq!(lyrics.lines[2].start_ms, 17_925);
        let file_order: Vec<_> = lyrics.lines.iter().map(|line| line.ttml_index).collect();
        assert_eq!(file_order, [Some(0), Some(2), Some(1)]);
    }

    #[test]
    fn ttml_lines_keep_a_declared_direction() {
        let lyrics = super::parse_ttml(
            r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:tts="http://www.w3.org/ns/ttml#styling"><body><div>
<p begin="00:01.000" end="00:02.000" tts:direction="rtl"><span begin="00:01.000" end="00:02.000">I said سلام</span><span ttm:role="x-bg" begin="00:01.000" end="00:02.000" tts:direction="ltr"><span begin="00:01.000" end="00:02.000">(hey)</span></span></p>
<p begin="00:03.000" end="00:04.000"><span begin="00:03.000" end="00:04.000">دلم</span></p>
</div></body></tt>"#,
            200_000,
        )
        .unwrap();
        let directions: Vec<_> = lyrics
            .lines
            .iter()
            .map(|line| line.direction.as_deref())
            .collect();
        assert_eq!(directions, [Some("rtl"), Some("ltr"), None]);
    }

    #[test]
    fn ttml_background_drops_a_stray_closing_bracket_unit() {
        let lyrics = super::parse_ttml(
            r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><body><div>
<p begin="00:48.706" end="00:53.945"><span begin="00:48.706" end="00:53.945">Lead</span><span ttm:role="x-bg" begin="00:00.000" end="01:00.267"><span begin="00:46.340" end="00:48.819">(Ooh-</span><span begin="00:48.819" end="00:50.391">ooh</span><span begin="00:00.000" end="01:00.267">))</span></span></p>
</div></body></tt>"#,
            200_000,
        )
        .unwrap();
        let background = lyrics.lines.iter().find(|line| line.background).unwrap();
        assert_eq!(background.text, "Ooh-ooh");
        assert_eq!(background.words.len(), 2);
        assert_eq!(background.end_ms, 50_391);
    }

    #[test]
    fn containers_that_end_before_they_begin_take_their_words_timing() {
        let source = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><body><div>
<p begin="02:16.775" end="00:00.000"><span begin="02:16.775" end="02:16.931">Can</span> <span begin="02:18.317" end="02:18.613">ger</span><span ttm:role="x-bg" begin="02:21.476" end="02:18.311"><span begin="02:18.311" end="02:19.175">(Oh</span> <span begin="02:20.896" end="02:21.476">hour)</span></span></p>
<p begin="02:19.047" end="02:21.127"><span begin="02:19.047" end="02:21.127">Fine</span></p>
</div></body></tt>"#;
        let repaired = super::repair_container_timing(source);
        assert!(repaired.contains(r#"<p begin="02:16.775" end="02:21.476">"#));
        assert!(repaired.contains(r#"ttm:role="x-bg" begin="02:18.311" end="02:21.476">"#));
        assert!(repaired.contains(r#"<p begin="02:19.047" end="02:21.127">"#));
        assert_eq!(super::repair_container_timing(&repaired), repaired);
    }

    fn timed_line(words: &[(&str, u64)]) -> Line {
        let words: Vec<Word> = words
            .iter()
            .map(|(text, start)| Word {
                start_ms: *start,
                end_ms: start + 400,
                text: (*text).to_owned(),
                sung_by: None,
            })
            .collect();
        Line {
            start_ms: words[0].start_ms,
            end_ms: words.last().unwrap().end_ms,
            text: words.iter().map(|word| word.text.as_str()).collect(),
            words,
            ..Line::default()
        }
    }

    fn synced(lines: Vec<Line>) -> Lyrics {
        Lyrics {
            lines,
            synced: true,
            ..Lyrics::default()
        }
    }

    #[test]
    fn ttml_keeps_separate_background_spans_as_separate_lines() {
        let text = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><body><div><p begin="00:01.000" end="00:06.000"><span begin="00:01.000" end="00:02.000">Goddamn</span><span ttm:role="x-bg"><span begin="00:02.000" end="00:02.500">(No</span> <span begin="00:02.500" end="00:03.000">limit)</span></span><span ttm:role="x-bg"><span begin="00:04.000" end="00:04.500">(Rewind,</span> <span begin="00:04.500" end="00:05.000">rewind)</span></span></p></div></body></tt>"#;
        let lyrics = parse_ttml(text, 10_000).unwrap();
        let texts: Vec<_> = lyrics
            .lines
            .iter()
            .map(|line| (line.text.as_str(), line.background))
            .collect();
        assert_eq!(
            texts,
            [
                ("Goddamn", false),
                ("No limit", true),
                ("Rewind, rewind", true)
            ]
        );
        assert!(lyrics.lines.iter().all(|line| !line.standalone_background));
    }

    #[test]
    fn ttml_standalone_background_paragraph_is_not_duplicated() {
        let text = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal"><body><div itunes:songPart="Intro"><p begin="00:01.000" end="00:02.000"><span ttm:role="x-bg" begin="00:01.000" end="00:02.000"><span begin="00:01.000" end="00:02.000">Fresh</span></span></p></div></body></tt>"#;
        let lyrics = parse_ttml(text, 10_000).unwrap();
        assert_eq!(lyrics.lines.len(), 1);
        assert_eq!(lyrics.lines[0].text, "Fresh");
        assert!(lyrics.lines[0].background && lyrics.lines[0].standalone_background);
        assert_eq!(lyrics.lines[0].section.as_deref(), Some("Intro"));
    }

    #[test]
    fn ttml_lyssna_background_attribute_marks_line_as_background() {
        let text = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:lyssna="https://lyssna.org/ns/ttml"><body><div><p begin="00:01.000" end="00:02.000" ttm:agent="v1" lyssna:background="true"><span begin="00:01.000" end="00:02.000">Fresh</span></p><p begin="00:03.000" end="00:04.000" ttm:agent="v1"><span begin="00:03.000" end="00:04.000">Let's go</span></p></div></body></tt>"#;
        let lyrics = parse_ttml(text, 10_000).unwrap();
        let texts: Vec<_> = lyrics
            .lines
            .iter()
            .map(|line| (line.text.as_str(), line.background))
            .collect();
        assert_eq!(texts, [("Fresh", true), ("Let's go", false)]);
    }

    #[test]
    fn bracketed_aside_in_a_timed_line_becomes_background() {
        let mut lyrics = synced(vec![timed_line(&[
            ("I", 0),
            (" was", 400),
            (" a", 800),
            (" girl", 1200),
            (" (I", 1600),
            (" was", 2000),
            (" a", 2400),
            (" girl)", 2800),
        ])]);
        split_bracketed_background(&mut lyrics);
        assert_eq!(lyrics.lines.len(), 2);
        let (lead, background) = (&lyrics.lines[0], &lyrics.lines[1]);
        assert_eq!(lead.text, "I was a girl");
        assert!(!lead.background);
        assert_eq!(lead.end_ms, 3200);
        assert_eq!(background.text, "I was a girl");
        assert!(background.background);
        assert_eq!(background.words[0].text, "I");
        assert_eq!((background.start_ms, background.end_ms), (1600, 3200));
    }

    #[test]
    fn a_space_timed_on_its_own_still_separates_words() {
        let lyrics = super::parse_ttml(
            r#"<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="1.000" end="3.000"><span begin="1.000" end="1.500">Hello</span><span begin="1.500" end="1.600"> </span><span begin="1.600" end="3.000">world</span></p></div></body></tt>"#,
            5_000,
        )
        .unwrap();
        let words: Vec<_> = lyrics.lines[0]
            .words
            .iter()
            .map(|word| word.text.as_str())
            .collect();
        assert_eq!(words, ["Hello ", "world"]);
    }

    #[test]
    fn bracketed_words_mid_sentence_leave_the_lead_spaced() {
        let mut lyrics = synced(vec![timed_line(&[
            ("Hold", 0),
            (" (oh)", 400),
            (" me", 800),
            (" close", 1200),
        ])]);
        split_bracketed_background(&mut lyrics);
        assert_eq!(lyrics.lines[0].text, "Hold me close");
        assert_eq!(lyrics.lines[0].words[1].text, " me");
        assert_eq!(lyrics.lines[1].text, "oh");
    }

    #[test]
    fn whole_bracketed_or_untimed_lines_stay_lead() {
        let alone = timed_line(&[("(I", 0), (" was", 400), (" a", 800), (" girl)", 1200)]);
        let untimed = Line {
            text: "I was a girl (I was a girl)".into(),
            ..Line::default()
        };
        let mut lyrics = synced(vec![alone, untimed]);
        split_bracketed_background(&mut lyrics);
        assert_eq!(lyrics.lines.len(), 2);
        assert!(lyrics.lines.iter().all(|line| !line.background));
        assert_eq!(lyrics.lines[0].text, "(I was a girl)");
    }

    use super::*;
    #[test]
    fn ttml_songwriters_survive_cache_serialization() {
        let lyrics=parse_ttml(r#"<tt><head><songwriters><songwriter>Credit Writer</songwriter></songwriters></head><body><div><p begin="1s" end="2s">you</p></div></body></tt>"#,2000).unwrap();
        let restored: Lyrics =
            serde_json::from_slice(&serde_json::to_vec(&lyrics).unwrap()).unwrap();
        assert_eq!(restored.songwriters, vec!["Credit Writer"]);
        let legacy: Lyrics = serde_json::from_value(
            serde_json::json!({"lines":[],"source":"cache","instrumental":false,"synced":true}),
        )
        .unwrap();
        assert!(legacy.songwriters.is_empty());
    }

    #[test]
    fn overlapping_background_does_not_replace_active_lead() {
        let lyrics = Lyrics {
            synced: true,
            lines: vec![
                Line {
                    start_ms: 1000,
                    end_ms: 5000,
                    text: "Lead".into(),
                    ..Line::default()
                },
                Line {
                    start_ms: 2000,
                    end_ms: 3000,
                    text: "Background".into(),
                    background: true,
                    ..Line::default()
                },
            ],
            ..Lyrics::default()
        };
        assert_eq!(lyrics.active_line(2500), Some(0));
        assert_eq!(lyrics.active_line(4000), Some(0));
        assert_eq!(lyrics.active_line(5000), None);
    }

    #[test]
    fn ttml_takes_plain_seconds_as_absolute_times() {
        let ttml = r#"<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="5.050" end="5.717">POP IN</p><p begin="59.5" end="1:00.217"><span begin="59.5" end="59.9">Late</span> <span begin="59.9" end="1:00.217">line</span></p><p begin="1:00.227" end="1:01.453">After</p></div></body></tt>"#;
        let lyrics = parse_ttml(ttml, 90_000).unwrap();
        let times: Vec<_> = lyrics
            .lines
            .iter()
            .map(|line| (line.start_ms, line.end_ms))
            .collect();
        assert_eq!(times, [(5050, 5717), (59_500, 60_217), (60_227, 61_453)]);
        assert_eq!(lyrics.lines[1].words[0].start_ms, 59_500);
    }

    #[test]
    fn lrc_handles_offsets_repeated_timestamps_and_seek_backwards() {
        let lyrics = parse_lrc(
            "[offset:-200]\n[00:01.00][00:05.500]Hello\n[00:03.25]World",
            10_000,
        )
        .unwrap();
        assert_eq!(
            lyrics
                .lines
                .iter()
                .map(|line| line.start_ms)
                .collect::<Vec<_>>(),
            vec![800, 3050, 5300]
        );
        assert_eq!(lyrics.active_line(0), None);
        assert_eq!(lyrics.active_line(4000), Some(1));
        assert_eq!(lyrics.active_line(1000), Some(0));
        assert_eq!(lyrics.active_line(10_001), None);
    }

    #[test]
    fn ttml_keeps_word_timing_translation_and_romanization_separate() {
        let text = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><body><div><p begin="00:01.000" end="00:04.000" ttm:agent="v2"><span begin="00:01.000" end="00:02.000">Hello </span><span begin="00:02.000" end="00:03.000">world</span><span ttm:role="x-translation">Bonjour</span><span ttm:role="x-roman">Roman</span></p></div></body></tt>"#;
        let lyrics = parse_ttml(text, 5000).unwrap();
        let line = &lyrics.lines[0];
        assert_eq!(line.text, "Hello world");
        assert_eq!(line.translation, "Bonjour");
        assert_eq!(line.romanization, "Roman");
        assert!(line.opposite);
        assert_eq!(line.words[1].start_ms, 2000);
    }

    #[test]
    fn ttml_reads_every_line_of_tagged_sections_with_singers() {
        let text = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:lyssna="https://lyssna.org/ns/ttml" itunes:timing="Word"><body dur="00:10.000"><div begin="00:01.000" end="00:03.000" itunes:songPart="Verse" lyssna:singer="Nicki Minaj"><p begin="00:01.000" end="00:02.000" ttm:agent="v1" itunes:key="L1"><span begin="00:01.000" end="00:02.000">One</span></p><p begin="00:02.000" end="00:03.000" ttm:agent="v1" itunes:key="L2"><span begin="00:02.000" end="00:03.000">Two</span></p></div><div begin="00:04.000" end="00:05.000" itunes:song-part="Chorus"><p begin="00:04.000" end="00:05.000" ttm:agent="v2" itunes:key="L3"><span begin="00:04.000" end="00:05.000">Three</span></p></div></body></tt>"#;
        let lyrics = parse_ttml(text, 10_000).unwrap();
        let words: Vec<&str> = lyrics.lines.iter().map(|line| line.text.as_str()).collect();
        assert_eq!(words, ["One", "Two", "Three"]);
        assert_eq!(lyrics.lines[2].words[0].start_ms, 4000);
        assert!(lyrics.lines[2].opposite);
    }

    #[test]
    fn ttml_styles_lines_by_who_sings_them_when_sections_name_singers() {
        let text = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:lyssna="https://lyssna.org/ns/ttml"><body><div itunes:songPart="Verse" lyssna:singer="Kanye West"><p begin="00:01.000" end="00:02.000" ttm:agent="v1"><span begin="00:01.000" end="00:02.000">One</span></p></div><div itunes:songPart="Verse" lyssna:singer="JAY-Z"><p begin="00:03.000" end="00:04.000" ttm:agent="v2"><span begin="00:03.000" end="00:04.000">Two</span></p></div><div itunes:songPart="Chorus" lyssna:singer="Kanye West, Kanye West &amp; JAY-Z, JAY-Z"><p begin="00:05.000" end="00:06.000" ttm:agent="v1"><span begin="00:05.000" end="00:06.000">Three</span></p><p begin="00:06.000" end="00:07.000" ttm:agent="v1000"><span begin="00:06.000" end="00:07.000">Four</span></p><p begin="00:07.000" end="00:08.000" ttm:agent="v2"><span begin="00:07.000" end="00:08.000">Five</span><span ttm:role="x-bg"><span begin="00:07.500" end="00:08.000">(yeah)</span></span></p></div></body></tt>"#;
        let lyrics = parse_ttml(text, 10_000).unwrap();
        let styles: Vec<(&str, Option<&str>)> = lyrics
            .lines
            .iter()
            .map(|line| (line.text.as_str(), line.sung_by.as_deref()))
            .collect();
        assert_eq!(
            styles,
            [
                ("One", None),
                ("Two", None),
                ("Three", None),
                ("Four", Some("second")),
                ("Five", Some("third")),
                ("yeah", Some("third")),
            ]
        );
        let sides: Vec<bool> = lyrics.lines.iter().map(|line| line.opposite).collect();
        assert_eq!(sides, [false, true, false, false, true, true]);
    }

    #[test]
    fn words_another_voice_sings_and_section_starts_are_kept() {
        let text = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:lyssna="https://lyssna.org/ns/ttml"><body><div itunes:songPart="Verse" lyssna:singer="A"><p begin="00:01.000" end="00:02.000" ttm:agent="v1"><span begin="00:01.000" end="00:02.000">One</span></p></div><div itunes:songPart="Verse" lyssna:singer="B"><p begin="00:03.000" end="00:04.000" ttm:agent="v2"><span begin="00:03.000" end="00:04.000">Two</span></p></div><div itunes:songPart="Outro" lyssna:singer="A &amp; B"><p begin="00:05.000" end="00:07.000" ttm:agent="v1"><span begin="00:05.000" end="00:06.000">Three</span> <span begin="00:06.000" end="00:07.000" ttm:agent="v2">four</span></p><p begin="00:08.000" end="00:09.000" ttm:agent="v1"><span begin="00:08.000" end="00:09.000">Five</span></p></div></body></tt>"#;
        let lyrics = parse_ttml(text, 10_000).unwrap();
        let outro = &lyrics.lines[2];
        assert_eq!(outro.section.as_deref(), Some("Outro"));
        assert_eq!(outro.section_singer.as_deref(), Some("A & B"));
        assert_eq!(outro.words[0].sung_by, None);
        assert_eq!(outro.words[1].sung_by.as_deref(), Some("second"));
        assert_eq!(lyrics.lines[3].section, None);
    }

    #[test]
    fn two_artists_joined_by_and_sign_are_plain_then_italic() {
        let text = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:lyssna="https://lyssna.org/ns/ttml"><body><div lyssna:singer="Justin Vernon"><p begin="00:01.000" end="00:02.000" ttm:agent="v1"><span begin="00:01.000" end="00:02.000">One</span></p></div><div lyssna:singer="Charlie Wilson"><p begin="00:03.000" end="00:04.000" ttm:agent="v2"><span begin="00:03.000" end="00:04.000">Two</span></p></div><div lyssna:singer="Justin Vernon &amp; Charlie Wilson"><p begin="00:05.000" end="00:06.000" ttm:agent="v1"><span begin="00:05.000" end="00:06.000">Three</span></p><p begin="00:06.000" end="00:07.000" ttm:agent="v2"><span begin="00:06.000" end="00:07.000">Four</span></p></div></body></tt>"#;
        let lyrics = parse_ttml(text, 10_000).unwrap();
        let styles: Vec<Option<&str>> = lyrics
            .lines
            .iter()
            .map(|line| line.sung_by.as_deref())
            .collect();
        assert_eq!(styles, [None, None, None, Some("second")]);
    }

    #[test]
    fn ttml_splits_background_vocals_syllables_and_duets() {
        let text = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><body><div><p begin="00:01.000" end="00:06.000" ttm:agent="v1"><span begin="00:01.000" end="00:01.500">Hel</span><span begin="00:01.500" end="00:02.000">lo</span> <span begin="00:02.000" end="00:03.000">there</span><span ttm:role="x-bg"><span begin="00:04.000" end="00:04.500">(oh</span> <span begin="00:04.500" end="00:05.000">yeah)</span></span></p><p begin="00:07.000" end="00:08.000" ttm:agent="v2"><span begin="00:07.000" end="00:08.000">Duet</span></p><p begin="00:09.000" end="00:10.000" ttm:agent="v2000"><span begin="00:09.000" end="00:10.000">Both</span></p></div></body></tt>"#;
        let lyrics = parse_ttml(text, 12_000).unwrap();
        let lead = &lyrics.lines[0];
        assert_eq!(lead.text, "Hello there");
        assert_eq!(lead.words.len(), 3);
        assert_eq!(lead.words[1].text, "lo");
        assert_eq!(lead.words[2].text, " there");
        assert!(!lead.background && !lead.opposite);
        let background = &lyrics.lines[1];
        assert!(background.background);
        assert_eq!(background.text, "oh yeah");
        assert_eq!(background.words[0].text, "oh");
        assert_eq!(background.words[1].text, " yeah");
        assert_eq!((background.start_ms, background.end_ms), (4000, 5000));
        assert!(lyrics.lines[2].opposite);
        assert!(!lyrics.lines[3].opposite);
    }

    #[test]
    fn ttml_reads_head_transliterations_by_key() {
        let text = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal"><head><metadata><ttm:agent type="person" xml:id="v1"/><iTunesMetadata xmlns="http://music.apple.com/lyric-ttml-internal"><transliterations><transliteration><text for="L1"><span begin="00:01.000" end="00:01.500">mi</span><span begin="00:01.500" end="00:02.000">kan</span> <span begin="00:02.000" end="00:02.500">sei</span></text></transliteration></transliterations></iTunesMetadata></metadata></head><body><div><p begin="00:01.000" end="00:02.500" ttm:agent="v1" itunes:key="L1"><span begin="00:01.000" end="00:02.000">未完</span><span begin="00:02.000" end="00:02.500">成</span></p></div></body></tt>"#;
        let lyrics = parse_ttml(text, 5_000).unwrap();
        assert_eq!(lyrics.lines.len(), 1);
        assert_eq!(lyrics.lines[0].text, "未完成");
        assert_eq!(lyrics.lines[0].romanization, "mikan sei");
        let pieces: Vec<_> = lyrics.lines[0]
            .romanization_words
            .iter()
            .map(|piece| (piece.text.as_str(), piece.start_ms, piece.end_ms))
            .collect();
        assert_eq!(
            pieces,
            [
                ("mi", 1000, 1500),
                ("kan", 1500, 2000),
                (" sei", 2000, 2500)
            ]
        );
    }

    #[test]
    fn ttml_keeps_head_transliteration_syllables_that_match_the_words() {
        let text = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal"><head><metadata><ttm:agent type="person" xml:id="v1"/><iTunesMetadata xmlns="http://music.apple.com/lyric-ttml-internal"><transliterations><transliteration><text for="L1"><span begin="00:01.000" end="00:01.300">mi</span><span begin="00:01.300" end="00:01.600">kan</span><span begin="00:01.600" end="00:02.000">sei</span> <span begin="00:02.000" end="00:02.500">no</span></text></transliteration></transliterations></iTunesMetadata></metadata></head><body><div><p begin="00:01.000" end="00:02.500" ttm:agent="v1" itunes:key="L1"><span begin="00:01.000" end="00:01.300">未</span><span begin="00:01.300" end="00:01.600">完</span><span begin="00:01.600" end="00:02.000">成</span> <span begin="00:02.000" end="00:02.500">の</span></p></div></body></tt>"#;
        let lyrics = parse_ttml(text, 5_000).unwrap();
        assert_eq!(lyrics.lines[0].romanization, "mikansei no");
        let texts: Vec<_> = lyrics.lines[0]
            .romanization_words
            .iter()
            .map(|piece| piece.text.as_str())
            .collect();
        assert_eq!(texts, ["mi", "kan", "sei", " no"]);
    }

    #[test]
    fn ttml_reads_custom_voice_colours_for_each_section() {
        let text = r##"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:lyssna="https://lyssna.org/ns/ttml"><head><metadata><lyssna:voiceColor name="mira &amp; aiko" color="#E397FF"/><lyssna:voiceColor name="Aiko" color="#58c7ff"/><lyssna:voiceColor name="Ren" color="blue"/></metadata></head><body><div itunes:songPart="Verse" lyssna:singer="Aiko, Ren, Aiko &amp; Mira,"><p begin="00:01.000" end="00:02.000"><span begin="00:01.000" end="00:02.000">one</span></p></div><div itunes:songPart="Chorus" lyssna:singer="Ren"><p begin="00:03.000" end="00:04.000"><span begin="00:03.000" end="00:04.000">two</span></p></div></body></tt>"##;
        let lyrics = parse_ttml(text, 5_000).unwrap();
        let colors = lyrics.lines[0].voice_colors.clone().unwrap();
        assert_eq!(colors.get("Aiko").map(String::as_str), Some("#58c7ff"));
        assert_eq!(
            colors.get("Aiko & Mira").map(String::as_str),
            Some("#e397ff")
        );
        assert!(!colors.contains_key("Ren"));
        assert_eq!(lyrics.lines[1].voice_colors, None);
    }

    #[test]
    fn ttml_reads_voices_from_lyssna_voice_without_duet_agents() {
        let text = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:lyssna="https://lyssna.org/ns/ttml"><head><metadata><ttm:agent type="person" xml:id="v1"></ttm:agent></metadata></head><body><div itunes:songPart="Chorus" lyssna:singer="Aiko, Mira, Mira &amp; Aiko"><p begin="00:01.000" end="00:02.000" ttm:agent="v1" lyssna:voice="Aiko"><span begin="00:01.000" end="00:01.500">one</span> <span begin="00:01.500" end="00:02.000" lyssna:voice="Mira">two</span><span ttm:role="x-bg" begin="00:01.500" end="00:02.000" lyssna:voice="Mira &amp; Aiko"><span begin="00:01.500" end="00:02.000">(hey)</span></span></p><p begin="00:03.000" end="00:04.000" ttm:agent="v1" lyssna:voice="Mira &amp; Aiko"><span begin="00:03.000" end="00:04.000">three</span></p></div></body></tt>"#;
        let lyrics = parse_ttml(text, 5_000).unwrap();
        let lines: Vec<_> = lyrics
            .lines
            .iter()
            .map(|line| (line.text.as_str(), line.sung_by.as_deref(), line.opposite))
            .collect();
        assert_eq!(
            lines,
            [
                ("one two", None, false),
                ("hey", Some("third"), false),
                ("three", Some("third"), false)
            ]
        );
        assert_eq!(lyrics.lines[0].words[0].sung_by, None);
        assert_eq!(lyrics.lines[0].words[1].sung_by.as_deref(), Some("second"));
    }

    #[test]
    fn ttml_reads_artists_singing_together_the_heading_lists_apart() {
        let text = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:lyssna="https://lyssna.org/ns/ttml"><head><metadata><ttm:agent type="person" xml:id="v1"></ttm:agent></metadata></head><body><div itunes:songPart="Verse" lyssna:singer="Aiko &amp; Mira"><p begin="00:01.000" end="00:02.000" ttm:agent="v1" lyssna:voice="Mira &amp; Aiko"><span begin="00:01.000" end="00:01.500">one</span> <span begin="00:01.500" end="00:02.000" lyssna:voice="Aiko">two</span></p><p begin="00:03.000" end="00:04.000" ttm:agent="v1"><span begin="00:03.000" end="00:03.500">three</span> <span begin="00:03.500" end="00:04.000" lyssna:voice="Aiko &amp; Mira">four</span></p></div></body></tt>"#;
        let lyrics = parse_ttml(text, 5_000).unwrap();
        assert_eq!(lyrics.lines[0].sung_by.as_deref(), Some("together"));
        assert_eq!(lyrics.lines[0].words[1].sung_by.as_deref(), Some("first"));
        assert_eq!(lyrics.lines[1].sung_by, None);
        assert_eq!(
            lyrics.lines[1].words[1].sung_by.as_deref(),
            Some("together")
        );
    }

    #[test]
    fn ttml_reads_a_whole_word_reading_split_into_syllables() {
        let text = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:lyssna="https://lyssna.org/ns/ttml"><head><metadata><ttm:agent type="person" xml:id="v1"/><iTunesMetadata xmlns="http://music.apple.com/lyric-ttml-internal"><transliterations><transliteration><text for="L1"><span begin="00:01.000" end="00:01.800" lyssna:pieces="i|no|chi" lyssna:starts="00:01.200 00:01.400">inochi</span> <span begin="00:02.000" end="00:02.500">no</span></text></transliteration></transliterations></iTunesMetadata></metadata></head><body><div><p begin="00:01.000" end="00:02.500" ttm:agent="v1" itunes:key="L1"><span begin="00:01.000" end="00:01.800">命</span> <span begin="00:02.000" end="00:02.500">の</span></p></div></body></tt>"#;
        let lyrics = parse_ttml(text, 5_000).unwrap();
        assert_eq!(lyrics.lines[0].romanization, "inochi no");
        let pieces: Vec<_> = lyrics.lines[0]
            .romanization_words
            .iter()
            .map(|piece| (piece.text.as_str(), piece.start_ms, piece.end_ms))
            .collect();
        assert_eq!(
            pieces,
            [
                ("i", 1_000, 1_200),
                ("no", 1_200, 1_400),
                ("chi", 1_400, 1_800),
                (" no", 2_000, 2_500)
            ]
        );
        // Pieces that don't spell the reading are left as one.
        let wrong = text.replace("i|no|chi", "i|no|ka");
        let lyrics = parse_ttml(&wrong, 5_000).unwrap();
        assert_eq!(lyrics.lines[0].romanization_words[0].text, "inochi");
    }

    #[test]
    fn ttml_lines_up_head_syllables_that_leave_latin_words_out() {
        let text = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal"><head><metadata><ttm:agent type="person" xml:id="v1"/><iTunesMetadata xmlns="http://music.apple.com/lyric-ttml-internal"><transliterations><transliteration><text for="L1"><span begin="00:01.000" end="00:01.500">sa</span><span begin="00:01.500" end="00:02.000">bi</span></text></transliteration></transliterations></iTunesMetadata></metadata></head><body><div><p begin="00:01.000" end="00:04.000" ttm:agent="v1" itunes:key="L1"><span begin="00:01.000" end="00:01.500">寂</span><span begin="00:01.500" end="00:02.000">し</span> <span begin="00:03.000" end="00:03.500">ah-</span><span begin="00:03.500" end="00:04.000">ah</span></p></div></body></tt>"#;
        let lyrics = parse_ttml(text, 5_000).unwrap();
        let texts: Vec<_> = lyrics.lines[0]
            .romanization_words
            .iter()
            .map(|piece| piece.text.as_str())
            .collect();
        assert_eq!(texts, ["sa", "bi", " ah-", "ah"]);
    }

    /// Parses a local corpus of real AMLL/Apple-style TTML files when present
    /// (set LYSSNA_TTML_DIR); skipped otherwise.
    #[test]
    fn ttml_corpus_parses() {
        let Ok(directory) = std::env::var("LYSSNA_TTML_DIR") else {
            return;
        };
        let mut count = 0;
        for entry in fs::read_dir(directory).unwrap().flatten() {
            let path = entry.path();
            if path
                .extension()
                .is_some_and(|extension| extension == "ttml")
            {
                let source = fs::read_to_string(&path).unwrap();
                let lyrics = parse_ttml(&source, 0)
                    .unwrap_or_else(|error| panic!("{}: {error:#}", path.display()));
                assert!(
                    lyrics.lines.iter().any(|line| !line.words.is_empty()),
                    "{} has no timed words",
                    path.display()
                );
                for line in &lyrics.lines {
                    assert!(line.start_ms <= line.end_ms, "{}", path.display());
                    assert!(
                        !line.text.contains("  "),
                        "{}: {:?}",
                        path.display(),
                        line.text
                    );
                }
                count += 1;
            }
        }
        assert!(count > 0);
    }

    #[test]
    fn session_loads_last_until_reset_and_temporary_loads_are_not_kept() {
        let directory =
            std::env::temp_dir().join(format!("lyssna-session-lyrics-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let track = Track {
            uri: "spotify:track:session".into(),
            duration_ms: 10_000,
            ..Track::default()
        };
        let session = |track: &Track| SESSION.lock().unwrap().get(&track_key(track)).cloned();
        import_with_mode(
            "song.lrc",
            "[00:01.00]Temporary",
            &track,
            ImportMode::Temporary,
        )
        .unwrap();
        assert!(session(&track).is_none());
        let lyrics =
            import_with_mode("song.lrc", "[00:01.00]Session", &track, ImportMode::Session).unwrap();
        assert_eq!(lyrics.lines[0].text, "Session");
        assert_eq!(session(&track).unwrap().lines[0].text, "Session");
        forget_local_in(&directory, &track);
        assert!(session(&track).is_none());
        assert!(import_with_mode("song.txt", "x", &track, ImportMode::Session).is_err());
        let _ = fs::remove_dir_all(directory);
    }
    #[test]
    fn a_failing_source_keeps_its_stale_answer() {
        let root = std::env::temp_dir().join(format!("lyssna-stale-cache-{}", std::process::id()));
        let cache = SourceCache {
            root: root.clone(),
            key: "song".into(),
            network: true,
        };
        let failing = || Err(anyhow::anyhow!("denied"));
        assert!(cache.get("provider", &failing).is_err());
        let answer = || {
            Ok(Lyrics {
                source: "apple_music".into(),
                ..Lyrics::default()
            })
        };
        cache.get("provider", &answer).unwrap();
        let file = root.join("cache").join("provider").join("song.json");
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(4 * 86_400);
        fs::File::options()
            .write(true)
            .open(&file)
            .unwrap()
            .set_modified(old)
            .unwrap();
        assert_eq!(
            cache.get("provider", &failing).unwrap().source,
            "apple_music"
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn forgetting_cached_lyrics_clears_every_source_for_that_song_only() {
        let directory =
            std::env::temp_dir().join(format!("lyssna-lyric-cache-{}", std::process::id()));
        let song = Track {
            uri: "spotify:track:song".into(),
            ..Track::default()
        };
        let other = Track {
            uri: "spotify:track:other".into(),
            ..Track::default()
        };
        for namespace in ["provider", "lrclib"] {
            fs::create_dir_all(directory.join(namespace)).unwrap();
            for track in [&song, &other] {
                fs::write(
                    directory
                        .join(namespace)
                        .join(format!("{}.json", track_key(track))),
                    "{}",
                )
                .unwrap();
            }
        }
        forget_cached_in(&directory, &song);
        for namespace in ["provider", "lrclib"] {
            let path = |track: &Track| {
                directory
                    .join(namespace)
                    .join(format!("{}.json", track_key(track)))
            };
            assert!(!path(&song).exists());
            assert!(path(&other).exists());
        }
        let _ = fs::remove_dir_all(directory);
    }
    #[test]
    fn saved_imports_list_newest_first_with_song_details() {
        let directory =
            std::env::temp_dir().join(format!("lyssna-saved-lyrics-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let (old, new) = ("a".repeat(64), "b".repeat(64));
        fs::write(directory.join(format!("{old}.lrc")), "[00:01.00]Old").unwrap();
        fs::write(directory.join(format!("{new}.ttml")), "<tt/>").unwrap();
        for (key, name, saved_at) in [(&old, "Old song", 1), (&new, "New song", 2)] {
            let meta = SavedLyrics {
                key: key.clone(),
                name: name.into(),
                saved_at,
                ..SavedLyrics::default()
            };
            fs::write(
                directory.join(format!("{key}.meta.json")),
                serde_json::to_vec(&meta).unwrap(),
            )
            .unwrap();
        }
        let saved = saved_in(&directory);
        let names: Vec<_> = saved.iter().map(|item| item.name.as_str()).collect();
        assert_eq!(names, ["New song", "Old song"]);
        // An older import without a name is matched and the name kept.
        let unnamed = "c".repeat(64);
        fs::write(directory.join(format!("{unnamed}.ttml")), "<tt/>").unwrap();
        let mut saved = saved_in(&directory);
        complete_unknown(&directory, &mut saved, |key| {
            (key == unnamed).then(|| Track {
                name: "Found song".into(),
                artists: vec![crate::model::Artist {
                    name: "Artist".into(),
                    ..Default::default()
                }],
                album: crate::model::Album {
                    images: vec![
                        crate::model::Artwork {
                            url: "https://i.scdn.co/image/large".into(),
                            width: Some(640),
                        },
                        crate::model::Artwork {
                            url: "https://i.scdn.co/image/small".into(),
                            width: Some(64),
                        },
                    ],
                    ..Default::default()
                },
                ..Track::default()
            })
        });
        let found = saved.iter().find(|item| item.name == "Found song").unwrap();
        assert_eq!(found.artists, "Artist");
        assert_eq!(found.image, "https://i.scdn.co/image/small");
        assert_eq!(download_name(found, "ttml"), "Found song - Artist.ttml");
        let tricky = SavedLyrics {
            name: "What? / Why: \"Now\"".into(),
            ..SavedLyrics::default()
        };
        assert_eq!(download_name(&tricky, "lrc"), "What_ _ Why_ _Now_.lrc");
        assert!(saved.iter().any(|item| item.name == "Found song"));
        assert!(
            saved_in(&directory)
                .iter()
                .any(|item| item.name == "Found song")
        );
        assert_eq!(saved[0].kind, "ttml");
        assert!(delete_saved("not-a-key").is_err());
        let _ = fs::remove_dir_all(directory);
    }
    #[test]
    fn saved_lyrics_outlast_a_failure_but_not_a_miss() {
        use crate::lyric_sources::{Missing, Unreachable};
        let root = std::env::temp_dir().join(format!("lyssna-source-cache-{}", std::process::id()));
        let cache = super::SourceCache {
            root: root.clone(),
            key: "saved-song".into(),
            network: true,
        };
        let found = || {
            Ok(super::Lyrics {
                source: "test".into(),
                ..Default::default()
            })
        };
        let failed = || Err(Unreachable("offline".into()).into());
        let missing = || Err(Missing("none".into()).into());
        let unasked = || panic!("asked again");
        assert!(cache.get("lyssna-test", &found).is_ok());
        assert!(cache.get("lyssna-test", &failed).is_ok());
        assert!(cache.get("lyssna-test", &missing).is_err());
        assert!(cache.get("lyssna-test", &failed).is_err());
        assert!(cache.get("other-test", &found).is_ok());
        assert!(cache.get("other-test", &unasked).is_ok());
        assert!(cache.get("missing-test", &missing).is_err());
        assert!(cache.get("missing-test", &unasked).is_err());
        let _ = fs::remove_dir_all(&root);
    }
    #[test]
    fn local_lyrics_are_remembered_per_track_and_reparsed() {
        let directory =
            std::env::temp_dir().join(format!("lyssna-local-lyrics-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let track = Track {
            uri: "spotify:track:abc".into(),
            ..Track::default()
        };
        let other = Track {
            uri: "spotify:track:def".into(),
            ..Track::default()
        };
        fs::write(
            directory.join(format!("{}.lrc", track_key(&track))),
            "[00:01.00]Hello",
        )
        .unwrap();
        assert_eq!(
            load_local_in(&directory, &track).unwrap().lines[0].text,
            "Hello"
        );
        assert!(load_local_in(&directory, &other).is_none());
        forget_local_in(&directory, &track);
        assert!(load_local_in(&directory, &track).is_none());
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn untimed_files_open_as_plain_lyrics() {
        let lrc = parse_lrc("[ar:Artist]\nFirst line\n\n[Chorus]\nSecond", 5000).unwrap();
        assert!(!lrc.synced);
        let text = |lyrics: &super::Lyrics| {
            lyrics
                .lines
                .iter()
                .map(|line| line.text.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(text(&lrc), ["First line", "[Chorus]", "Second"]);
        let ttml = parse_ttml(
            "<tt><body><div><p>Plain one</p><p>two<br/>rows</p></div></body></tt>",
            5000,
        )
        .unwrap();
        assert!(!ttml.synced);
        assert_eq!(text(&ttml), ["Plain one", "two rows"]);
        assert!(ttml.lines.iter().all(|line| line.end_ms == 0));
        let none = r#"<tt xmlns:itunes="i" itunes:timing="None"><p begin="1s" end="2s"><span begin="1.000" end="2.000">Hi</span></p></tt>"#;
        let none = parse_ttml(none, 5000).unwrap();
        assert!(!none.synced && none.lines[0].words.is_empty());
    }

    #[test]
    fn lrc_offset_is_read_in_any_case() {
        let lyrics = parse_lrc("[Offset: +500]\n[00:01.00]Hi", 5000).unwrap();
        assert_eq!(lyrics.lines[0].start_ms, 1500);
    }

    #[test]
    fn line_timed_ttml_has_no_word_timing() {
        let words = |timing: &str, body: &str| {
            parse_ttml(
                &format!(r#"<tt xmlns:itunes="i" itunes:timing="{timing}">{body}</tt>"#),
                9000,
            )
            .unwrap()
            .lines
            .iter()
            .map(|line| line.words.len())
            .sum::<usize>()
        };
        let two = r#"<p begin="1.000" end="3.000"><span begin="1.000" end="2.000">One</span> <span begin="2.000" end="3.000">two</span></p>"#;
        assert_eq!(words("Line", two), 0);
        assert_eq!(words("Word", two), 2);
        // A span as long as its line is no word timing, one word per line is.
        let whole =
            r#"<p begin="1.000" end="3.000"><span begin="1.000" end="3.000">One two</span></p>"#;
        assert_eq!(words("Word", whole), 0);
        assert_eq!(words("Word", &format!("{whole}{two}")), 3);
        let single =
            r#"<p begin="1.000" end="3.000"><span begin="1.000" end="3.000">One</span></p>"#;
        assert_eq!(words("Word", single), 1);
    }

    #[test]
    fn missing_line_times_come_from_their_neighbours() {
        let lyrics = parse_ttml(
            r#"<tt><p begin="1.000">One</p><p begin="4.000" end="6.000">Two</p><p>Three</p><p><span begin="8s" end="9s">Four</span></p></tt>"#,
            20_000,
        )
        .unwrap();
        let times: Vec<_> = lyrics
            .lines
            .iter()
            .map(|line| (line.text.as_str(), line.start_ms, line.end_ms))
            .collect();
        assert_eq!(times[0], ("One", 1000, 4000));
        assert_eq!(times[1], ("Two", 4000, 6000));
        assert_eq!(times[2], ("Three", 6000, 8000));
        assert_eq!(times[3], ("Four", 8000, 9000));
    }

    #[test]
    fn inline_readings_keep_their_timing() {
        let lyrics = parse_ttml(
            r#"<tt xmlns:ttm="m"><p begin="1.000" end="3.000"><span begin="1.000" end="2.000">君</span><span begin="2.000" end="3.000">と</span><span ttm:role="x-roman"><span begin="1.000" end="2.000">kimi</span> <span begin="2.000" end="3.000">to</span></span></p></tt>"#,
            5000,
        )
        .unwrap();
        let line = &lyrics.lines[0];
        assert_eq!(line.romanization, "kimi to");
        let pieces: Vec<_> = line
            .romanization_words
            .iter()
            .map(|word| (word.text.as_str(), word.start_ms))
            .collect();
        assert_eq!(pieces, [("kimi", 1000), (" to", 2000)]);
    }

    #[test]
    fn voices_follow_the_name_their_agent_declares() {
        let lyrics = parse_ttml(
            r#"<tt xmlns:ttm="m" xmlns:lyssna="https://lyssna.org/ns/ttml"><head><metadata>
            <ttm:agent type="person" xml:id="v1"><ttm:name>Ann</ttm:name></ttm:agent>
            <ttm:agent type="person" xml:id="v2"><ttm:name>bob</ttm:name></ttm:agent></metadata></head>
            <body><div lyssna:singer="Ann &amp; Bob"><p ttm:agent="v1" begin="1.000" end="2.000">Hi</p><p ttm:agent="v2" begin="2.000" end="3.000">Hey</p></div></body></tt>"#,
            5000,
        )
        .unwrap();
        assert_eq!(lyrics.lines[0].sung_by, None);
        assert_eq!(lyrics.lines[1].sung_by.as_deref(), Some("second"));
    }

    #[test]
    fn only_brackets_around_the_whole_backing_vocal_go() {
        let strip = |words: &[&str]| {
            let mut line = super::Line {
                text: words.concat(),
                words: words
                    .iter()
                    .map(|text| super::Word {
                        text: (*text).into(),
                        ..Default::default()
                    })
                    .collect(),
                ..Default::default()
            };
            super::strip_background_parentheses(&mut line);
            let joined: String = line.words.iter().map(|word| word.text.as_str()).collect();
            assert_eq!(joined.trim(), line.text);
            line.text
        };
        assert_eq!(strip(&["(oh)", " yeah", " (hey)"]), "(oh) yeah (hey)");
        assert_eq!(strip(&["(oh", " yeah)"]), "oh yeah");
        assert_eq!(strip(&["((", "oh", "))"]), "oh");
        assert_eq!(strip(&["[oh", " (hey)]"]), "oh (hey)");
        assert_eq!(strip(&["（ねえ）"]), "ねえ");
        assert_eq!(strip(&["(oh", " yeah", "))"]), "oh yeah");
        assert_eq!(strip(&["oh)"]), "oh");
    }

    #[test]
    fn invalid_timing_and_empty_files_fail() {
        assert!(parse_lrc("[ar:Artist]\n[ti:Title]\n", 5000).is_err());
        assert!(parse_ttml("<tt><p begin='5s' end='1s'>Bad</p></tt>", 5000).is_err());
        assert_eq!(timestamp("NaNs"), None);
        assert_eq!(timestamp("-1s"), None);
        assert_eq!(timestamp("00:01:30.125"), Some(90_125));
    }
}
