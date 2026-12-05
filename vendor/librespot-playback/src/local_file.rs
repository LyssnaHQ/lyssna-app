use crate::symphonia_util;
use librespot_core::{Error, SpotifyUri};
use std::{
    collections::HashMap,
    fs,
    fs::File,
    io,
    path::{Path, PathBuf},
    sync::{LazyLock, RwLock},
    time::Duration,
};
use symphonia::core::{
    formats::FormatOptions,
    io::MediaSourceStream,
    meta::{MetadataOptions, StandardTagKey, Tag},
    probe::{Hint, ProbeResult},
};

// "Spotify supports .mp3, .mp4, and .m4p files. It doesn’t support .mp4 files that contain video,
// or the iTunes lossless format (M4A)."
// https://community.spotify.com/t5/FAQs/Local-Files/ta-p/5186118
//
// There are some indications online that FLAC is supported, so check for this as well.
const SUPPORTED_FILE_EXTENSIONS: &[&str; 4] = &["mp3", "mp4", "m4p", "flac"];

#[derive(Default)]
pub struct LocalFileLookup(HashMap<SpotifyUri, PathBuf>);

impl LocalFileLookup {
    /// The file for a local URI, from the player's directories or from the
    /// files the application named last with [`set_local_files`].
    pub fn get(&self, uri: &SpotifyUri) -> Option<PathBuf> {
        self.0
            .get(uri)
            .cloned()
            .or_else(|| SHARED.read().ok().and_then(|files| files.get(uri).cloned()))
    }
}

static SHARED: LazyLock<RwLock<HashMap<SpotifyUri, PathBuf>>> = LazyLock::new(Default::default);

static GAINS: LazyLock<RwLock<HashMap<PathBuf, f64>>> = LazyLock::new(Default::default);

/// How many dB a local file is raised when it plays, measured by the
/// application so quiet files match Spotify's songs.
pub fn set_local_gain(path: PathBuf, gain_db: f64) {
    if let Ok(mut gains) = GAINS.write() {
        gains.insert(path, gain_db);
    }
}

static TRACK_GAIN: RwLock<Option<(String, f64)>> = RwLock::new(None);

pub(crate) fn set_track_gain(uri: &SpotifyUri, data: crate::player::NormalisationData) {
    // Spotify's default header (0 dB gain, peak 1) means the file carried none.
    let known = data.track_gain_db != 0.0 || data.track_peak != 1.0;
    if let Ok(mut slot) = TRACK_GAIN.write() {
        *slot = known.then(|| (uri.to_uri(), data.track_gain_db));
    }
}

/// The ReplayGain-style gain Spotify stores for the song last loaded, which
/// brings it to Spotify's -14 LUFS reference, if that song is `uri`.
pub fn track_gain_db(uri: &str) -> Option<f64> {
    TRACK_GAIN
        .read()
        .ok()?
        .as_ref()
        .filter(|(loaded, _)| loaded == uri)
        .map(|(_, gain)| *gain)
}

pub(crate) fn local_gain(path: &Path) -> f64 {
    GAINS
        .read()
        .ok()
        .and_then(|gains| gains.get(path).copied())
        .unwrap_or(0.0)
}

/// Replace the local files every player can load, so folders chosen while
/// running play without a new player.
pub fn set_local_files(files: HashMap<SpotifyUri, PathBuf>) {
    if let Ok(mut shared) = SHARED.write() {
        *shared = files;
    }
}

pub fn create_local_file_lookup(directories: &[PathBuf]) -> LocalFileLookup {
    let mut lookup = LocalFileLookup(HashMap::new());

    for path in directories {
        if !path.is_dir() {
            warn!(
                "Ignoring local file source {}: not a directory",
                path.display()
            );
            continue;
        }

        if let Err(e) = visit_dir(path, &mut lookup) {
            warn!(
                "Failed to load entries from local file source {}: {}",
                path.display(),
                e
            );
        }
    }

    lookup
}

fn visit_dir(dir: &Path, accumulator: &mut LocalFileLookup) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        if path.is_dir() {
            visit_dir(&path, accumulator)?;
        } else {
            let Some(file_extension) = path.extension().and_then(|e| e.to_str()) else {
                continue;
            };

            let lowercase_extension = file_extension.to_lowercase();

            if SUPPORTED_FILE_EXTENSIONS.contains(&lowercase_extension.as_str()) {
                let uri = match get_uri_from_file(path.as_path(), file_extension) {
                    Ok(uri) => uri,
                    Err(e) => {
                        warn!(
                            "Failed to determine URI of local file {}: {}",
                            path.display(),
                            e
                        );
                        continue;
                    }
                };

                accumulator.0.insert(uri, path);
            }
        }
    }

    Ok(())
}

fn get_uri_from_file(audio_path: &Path, file_extension: &str) -> Result<SpotifyUri, Error> {
    let src = File::open(audio_path)?;
    let mss = MediaSourceStream::new(Box::new(src), Default::default());

    let mut hint = Hint::new();
    hint.with_extension(file_extension);

    let meta_opts: MetadataOptions = Default::default();
    let fmt_opts: FormatOptions = Default::default();

    let mut probed = symphonia::default::get_probe()
        .format(&hint, mss, &fmt_opts, &meta_opts)
        .map_err(|_| Error::internal("Failed to probe file"))?;

    let mut artist: Option<String> = None;
    let mut album_title: Option<String> = None;
    let mut track_title: Option<String> = None;

    fn get_tags(probed: &mut ProbeResult) -> Option<Vec<Tag>> {
        let metadata = symphonia_util::get_latest_metadata(probed)?;
        let metadata_rev = metadata.current()?;
        Some(metadata_rev.tags().to_vec())
    }

    for tag in get_tags(&mut probed).ok_or(Error::internal("Failed to probe audio tags"))? {
        if let Some(std_key) = tag.std_key {
            match std_key {
                StandardTagKey::Album => {
                    album_title.replace(tag.value.to_string());
                }
                StandardTagKey::Artist => {
                    artist.replace(tag.value.to_string());
                }
                StandardTagKey::TrackTitle => {
                    track_title.replace(tag.value.to_string());
                }
                _ => {
                    continue;
                }
            }
        }
    }

    let first_track = probed
        .format
        .default_track()
        .ok_or(Error::internal("Failed to find an audio track"))?;

    let time_base = first_track
        .codec_params
        .time_base
        .ok_or(Error::internal("Failed to calculate track duration"))?;

    let num_frames = first_track
        .codec_params
        .n_frames
        .ok_or(Error::internal("Failed to calculate track duration"))?;

    let time = time_base.calc_time(num_frames);

    fn format_uri_part(input: Option<String>) -> String {
        input
            .map(|s| {
                let bytes = s.into_bytes();
                let encoded = form_urlencoded::byte_serialize(bytes.as_slice());
                encoded.collect::<String>()
            })
            .unwrap_or("".to_owned())
    }

    Ok(SpotifyUri::Local {
        artist: format_uri_part(artist),
        album_title: format_uri_part(album_title),
        track_title: format_uri_part(track_title),
        duration: Duration::from_secs(time.seconds),
    })
}
