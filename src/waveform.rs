use anyhow::{Context, Result};
use librespot_audio::{AudioDecrypt, AudioFile};
use librespot_core::audio_key::AudioKeyError;
use librespot_core::{Session, SpotifyId, SpotifyUri};
use librespot_metadata::audio::{AudioFileFormat, AudioFiles, AudioItem};
use librespot_metadata::track::Tracks;
use librespot_playback::decoder::{AudioDecoder, AudioPacket, SymphoniaDecoder};
use std::{
    collections::{HashMap, VecDeque},
    io::{Cursor, Read},
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};
use symphonia::core::probe::Hint;

pub(crate) use crate::pcm_dsp::*;

const _: () = assert!(
    SAMPLE_RATE == librespot_playback::SAMPLE_RATE
        && CHANNELS == librespot_playback::NUM_CHANNELS as usize
);

const SPOTIFY_OGG_HEADER_END: usize = 0xa7;
const KEPT: usize = 6;

// The player's default 160 kbps order first, so the file playback already
// fetched (and cached) is reused instead of downloading another.
pub(crate) const FORMATS: [(AudioFileFormat, usize); 7] = [
    (AudioFileFormat::OGG_VORBIS_160, 20 * 1024),
    (AudioFileFormat::MP3_160, 20 * 1024),
    (AudioFileFormat::OGG_VORBIS_96, 12 * 1024),
    (AudioFileFormat::MP3_96, 12 * 1024),
    (AudioFileFormat::MP3_256, 32 * 1024),
    (AudioFileFormat::OGG_VORBIS_320, 40 * 1024),
    (AudioFileFormat::MP3_320, 40 * 1024),
];

const KEPT_PCM: usize = 2;

static RECENT: Mutex<VecDeque<(String, Arc<Vec<u8>>)>> = Mutex::new(VecDeque::new());

// Waveform, spectrum, and tempo requests can all ask for the same audio.
// Hold a refusal briefly, scoped to the Spotify session that received it.
const KEY_REFUSAL_TTL: Duration = Duration::from_secs(30);
struct RefusedKey {
    session: String,
    uri: String,
    at: Instant,
}
static REFUSED_KEYS: Mutex<VecDeque<RefusedKey>> = Mutex::new(VecDeque::new());

fn refused_audio_key(failure: &librespot_core::Error) -> bool {
    matches!(
        failure.error.downcast_ref::<AudioKeyError>(),
        Some(AudioKeyError::AesKey)
    )
}

pub(crate) fn is_audio_key_refusal(failure: &anyhow::Error) -> bool {
    failure
        .downcast_ref::<librespot_core::Error>()
        .is_some_and(refused_audio_key)
}

fn remembered(key: String, make: impl FnOnce() -> Result<Vec<u8>>) -> Result<Arc<Vec<u8>>> {
    let found = RECENT.lock().ok().and_then(|recent| {
        recent
            .iter()
            .find(|(kept, _)| *kept == key)
            .map(|(_, values)| values.clone())
    });
    if let Some(values) = found {
        return Ok(values);
    }
    let values = Arc::new(make()?);
    if let Ok(mut recent) = RECENT.lock() {
        recent.push_front((key, values.clone()));
        recent.truncate(KEPT);
    }
    Ok(values)
}

/// Peak loudness of `buckets` equal slices of the whole track, 0 to 255.
pub(crate) fn track_peaks(session: &Session, uri: &str, buckets: usize) -> Result<Arc<Vec<u8>>> {
    let buckets = buckets.clamp(1, 8000);
    remembered(format!("{uri} peaks {buckets}"), || {
        if let Some(samples) = cached_pcm(uri) {
            return Ok(pcm_peaks(&samples, buckets));
        }
        let (decoder, duration_ms) = open_track(session, uri)?;
        peaks_of(decoder, duration_ms.max(1), buckets)
    })
}

// Interleaved stereo, 16-bit to keep two whole songs small.
type KeptPcm = (String, Arc<Vec<i16>>);
static PCM: Mutex<VecDeque<KeptPcm>> = Mutex::new(VecDeque::new());
// Per-URI singleflight locks so cached URIs never block on another song's decode.
static PCM_INFLIGHT: LazyLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> =
    LazyLock::new(Default::default);

fn cached_pcm(uri: &str) -> Option<Arc<Vec<i16>>> {
    PCM.lock()
        .ok()
        .and_then(|kept| kept.iter().find(|(u, _)| u == uri).map(|(_, s)| s.clone()))
}

pub(crate) fn track_pcm(session: &Session, uri: &str) -> Result<Arc<Vec<i16>>> {
    if let Some(samples) = cached_pcm(uri) {
        return Ok(samples);
    }
    let gate = {
        let mut inflight = PCM_INFLIGHT
            .lock()
            .map_err(|_| anyhow::anyhow!("Spectrogram cache unavailable"))?;
        inflight
            .entry(uri.to_owned())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    };
    let _guard = gate
        .lock()
        .map_err(|_| anyhow::anyhow!("Spectrogram cache unavailable"))?;
    if let Some(samples) = cached_pcm(uri) {
        return Ok(samples);
    }
    let result = (|| -> Result<Arc<Vec<i16>>> {
        let (decoder, duration_ms) = open_track(session, uri)?;
        let samples = Arc::new(stereo_of_hint(decoder, duration_ms)?);
        let mut kept = PCM
            .lock()
            .map_err(|_| anyhow::anyhow!("Spectrogram cache unavailable"))?;
        kept.retain(|(u, _)| u != uri);
        kept.push_front((uri.to_owned(), samples.clone()));
        kept.truncate(KEPT_PCM);
        Ok(samples)
    })();
    if let Ok(mut inflight) = PCM_INFLIGHT.lock()
        && inflight
            .get(uri)
            .is_some_and(|entry| Arc::ptr_eq(entry, &gate))
        && Arc::strong_count(&gate) <= 2
    {
        inflight.remove(uri);
    }
    result
}

/// `log10(1 + magnitude)` levels from 1 bin above 0 Hz at the bottom row to
/// 20 kHz at the top, row by row from the top, for `columns` slices of
/// `from_ms..to_ms`, as little-endian f32 fractions of `LEVEL_SPAN` (linear)
/// or decibels over `LOG_DB_RANGE` (`VolumeScale::Log`).
pub(crate) fn track_spectrogram(
    session: &Session,
    uri: &str,
    from_ms: f64,
    to_ms: f64,
    columns: usize,
    rows: usize,
    scales: SpectrogramScales,
) -> Result<Vec<u8>> {
    let stereo = track_pcm(session, uri)?;
    let audio = match scales.pitch {
        PitchScale::Voice => TileAudio::Voice(VoiceAudio::of(&stereo, from_ms, to_ms)),
        _ => TileAudio::Mono(mono_of(&stereo[frames(&stereo, from_ms, to_ms)])),
    };
    Ok(audio.draw(columns, rows, scales))
}

/// Audio the TTML Creator works from: a song or file decoded to 16-bit, or
/// a recording of Soloist kept as 32-bit float.
#[derive(Clone)]
pub(crate) enum Pcm {
    Decoded(Arc<Vec<i16>>),
    Recorded(Arc<crate::recording::Recording>),
}

/// Runs `$body` with `$stereo` bound to the samples, whichever format they are in.
macro_rules! with_pcm {
    ($pcm:expr, |$stereo:ident| $body:expr) => {
        match $pcm {
            $crate::waveform::Pcm::Decoded(decoded) => {
                let $stereo = decoded.as_slice();
                $body
            }
            $crate::waveform::Pcm::Recorded(recorded) => {
                let samples = recorded.samples();
                let $stereo = samples.as_slice();
                $body
            }
        }
    };
}
pub(crate) use with_pcm;

pub(crate) fn decode_creator_file(bytes: Vec<u8>) -> Result<Vec<i16>> {
    let decoder = SymphoniaDecoder::new(Cursor::new(bytes), Hint::new())?;
    let pcm = stereo_of(decoder)?;
    anyhow::ensure!(!pcm.is_empty(), "The file contains no audio");
    Ok(pcm)
}

/// Meters the song at `at_ms` while a music video plays its sound instead.
pub(crate) fn meter_track(session: &Session, uri: &str, at_ms: f64) -> Result<()> {
    if !crate::audio::meters_wanted() {
        return Ok(());
    }
    let stereo = track_pcm(session, uri)?;
    let span =
        crate::audio::METER_FRAMES as f64 * 1000.0 / f64::from(librespot_playback::SAMPLE_RATE);
    let window: Vec<f32> = stereo[frames(&stereo, at_ms - span, at_ms)]
        .iter()
        .map(|&sample| f32::from(sample) / FULL_SCALE)
        .collect();
    crate::audio::meter_samples(&window);
    Ok(())
}

/// Note onsets through the song and how much of it was read, for the TTML
/// Creator's tempo search.
pub(crate) fn track_onsets(session: &Session, uri: &str) -> Result<(Vec<crate::beat::Onset>, u64)> {
    let stereo = track_pcm(session, uri)?;
    Ok(pcm_onsets(&stereo))
}

/// Interleaved stereo of exactly `from_ms..to_ms`, at
/// `librespot_playback::SAMPLE_RATE`, so a word plays without the player's
/// seek and pause latency.
pub(crate) fn track_clip(
    session: &Session,
    uri: &str,
    from_ms: f64,
    to_ms: f64,
) -> Result<Vec<f32>> {
    let stereo = track_pcm(session, uri)?;
    Ok(pcm_clip(stereo.as_slice(), from_ms, to_ms))
}

fn stereo_of(decoder: impl AudioDecoder) -> Result<Vec<i16>> {
    stereo_of_hint(decoder, 0)
}

fn stereo_of_hint(mut decoder: impl AudioDecoder, duration_ms: u32) -> Result<Vec<i16>> {
    let estimated = if duration_ms > 0 {
        let frames = (u64::from(duration_ms) * u64::from(SAMPLE_RATE) / 1000) as usize;
        frames
            .saturating_mul(CHANNELS)
            .min(60 * 60 * SAMPLE_RATE as usize * CHANNELS)
    } else {
        0
    };
    let mut stereo = Vec::with_capacity(estimated);
    while let Some((_, packet)) = decoder.next_packet()? {
        let AudioPacket::Samples(samples) = packet else {
            continue;
        };
        stereo.extend(samples.iter().map(|&sample| {
            (sample * f64::from(FULL_SCALE))
                .round()
                .clamp(-32768.0, 32767.0) as i16
        }));
    }
    Ok(stereo)
}

/// The song's own files, or, like the player, those of the first available
/// alternative when Spotify serves the song through another release.
async fn playable_item(session: &Session, uri: SpotifyUri) -> Result<AudioItem> {
    let item = AudioItem::get_file(session, uri).await?;
    if !item.files.is_empty() {
        return Ok(item);
    }
    let alternatives = item
        .alternatives
        .clone()
        .map(|Tracks(ids)| ids)
        .unwrap_or_default();
    for id in alternatives {
        if let Ok(alternative) = AudioItem::get_file(session, id).await
            && alternative.availability.is_ok()
            && !alternative.files.is_empty()
        {
            return Ok(alternative);
        }
    }
    Ok(item)
}

struct OffsetSlice {
    bytes: Vec<u8>,
    start: usize,
}

impl AsRef<[u8]> for OffsetSlice {
    fn as_ref(&self) -> &[u8] {
        &self.bytes[self.start..]
    }
}

fn open_track(session: &Session, uri: &str) -> Result<(impl AudioDecoder, u32)> {
    let track_uri = SpotifyUri::from_uri(uri).context("Not a Spotify track")?;
    if !matches!(track_uri, SpotifyUri::Track { .. }) {
        anyhow::bail!("Only Spotify tracks have a waveform");
    }
    let track_id = SpotifyId::try_from(&track_uri).context("Not a Spotify track")?;
    let session_id = session.session_id();
    if let Ok(mut refused) = REFUSED_KEYS.lock() {
        refused.retain(|entry| entry.at.elapsed() < KEY_REFUSAL_TTL);
        if refused
            .iter()
            .any(|entry| entry.session == session_id && entry.uri == uri)
        {
            return Err(librespot_core::Error::from(AudioKeyError::AesKey).into());
        }
    }
    let fetch = async {
        let item = playable_item(session, track_uri).await?;
        let (format, file_id, rate) = FORMATS
            .iter()
            .find_map(|&(format, rate)| item.files.get(&format).map(|&id| (format, id, rate)))
            .with_context(|| {
                format!(
                    "No playable audio file (Spotify offers {:?})",
                    item.files.keys().collect::<Vec<_>>()
                )
            })?;
        let (file, key) = tokio::join!(
            AudioFile::open(session, file_id, rate),
            librespot_playback::player::paced_audio_key(session, track_id, file_id),
        );
        let key = key.inspect_err(|failure| {
            if refused_audio_key(failure)
                && let Ok(mut refused) = REFUSED_KEYS.lock()
            {
                refused.retain(|entry| entry.session != session_id || entry.uri != uri);
                refused.push_front(RefusedKey {
                    session: session_id.clone(),
                    uri: uri.to_owned(),
                    at: Instant::now(),
                });
                refused.truncate(64);
            }
        })?;
        anyhow::Ok((file?, Some(key), item.duration_ms, format))
    };
    let (file, key, duration_ms, format) = match tokio::runtime::Handle::try_current() {
        Ok(handle) => handle.block_on(fetch)?,
        Err(_) => tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?
            .block_on(fetch)?,
    };
    let length = file.get_stream_loader_controller()?.len();
    let mut bytes = Vec::with_capacity(length);
    AudioDecrypt::new(key, file)
        .take(length as u64)
        .read_to_end(&mut bytes)
        .context("Audio download stopped")?;
    let start = if AudioFiles::is_ogg_vorbis(format) {
        SPOTIFY_OGG_HEADER_END.min(bytes.len())
    } else {
        0
    };
    let mut hint = Hint::new();
    if let Some(mime) = AudioFiles::mime_type(format) {
        hint.mime_type(mime);
    }
    Ok((
        SymphoniaDecoder::new(Cursor::new(OffsetSlice { bytes, start }), hint)?,
        duration_ms,
    ))
}

/// Roughly 23 ms of audio per loudness step when lining recordings up.
const ALIGN_FRAME: usize = 1024;

/// Where `clip` (an mp3 excerpt such as Spotify's 30-second preview) starts in
/// the song, found by lining up the two recordings' loudness over time.
pub fn clip_start(session: &Session, uri: &str, clip: Vec<u8>) -> Result<u32> {
    let mut hint = Hint::new();
    hint.with_extension("mp3");
    let clip = mono_of(&stereo_of(SymphoniaDecoder::new(Cursor::new(clip), hint)?)?);
    let stereo = track_pcm(session, uri)?;
    let song = mono_of(&stereo);
    let frame = best_alignment(&loudness(&song), &loudness(&clip))
        .context("The clip doesn't match the song")?;
    let ms = frame as u64 * ALIGN_FRAME as u64 * 1000 / u64::from(librespot_playback::SAMPLE_RATE);
    Ok(u32::try_from(ms)?)
}

fn loudness(mono: &[f32]) -> Vec<f32> {
    mono.as_chunks::<ALIGN_FRAME>()
        .0
        .iter()
        .map(|frame| {
            let power =
                frame.iter().map(|sample| sample * sample).sum::<f32>() / ALIGN_FRAME as f32;
            (power + 1e-7).ln()
        })
        .collect()
}

/// The offset where `clip` correlates best with `song`, if it clearly does.
fn best_alignment(song: &[f32], clip: &[f32]) -> Option<usize> {
    let length = clip.len();
    if length < 40 || song.len() < length {
        return None;
    }
    let mean = clip.iter().sum::<f32>() / length as f32;
    let centred: Vec<f32> = clip.iter().map(|value| value - mean).collect();
    let spread = centred
        .iter()
        .map(|value| value * value)
        .sum::<f32>()
        .sqrt();
    if spread == 0.0 {
        return None;
    }
    let mut best = (0, f32::MIN);
    for offset in 0..=song.len() - length {
        let window = &song[offset..offset + length];
        let window_mean = window.iter().sum::<f32>() / length as f32;
        let mut dot = 0.0;
        let mut energy = 0.0;
        for (value, clip) in window.iter().zip(&centred) {
            let value = value - window_mean;
            dot += value * clip;
            energy += value * value;
        }
        if energy > 0.0 {
            let score = dot / (energy.sqrt() * spread);
            if score > best.1 {
                best = (offset, score);
            }
        }
    }
    (best.1 >= 0.6).then_some(best.0)
}

fn peaks_of(mut decoder: impl AudioDecoder, duration_ms: u32, buckets: usize) -> Result<Vec<u8>> {
    let mut peaks = vec![0f64; buckets];
    let per_ms = buckets as f64 / f64::from(duration_ms);
    let frame_ms = 1000.0 / f64::from(librespot_playback::SAMPLE_RATE);
    while let Some((position, packet)) = decoder.next_packet()? {
        let AudioPacket::Samples(samples) = packet else {
            continue;
        };
        let channels = usize::from(librespot_playback::NUM_CHANNELS);
        for (frame, values) in samples.chunks(channels).enumerate() {
            let at = (f64::from(position.position_ms) + frame as f64 * frame_ms) * per_ms;
            let slot = (at as usize).min(buckets - 1);
            let loud = values
                .iter()
                .fold(0f64, |most, value| most.max(value.abs()));
            peaks[slot] = peaks[slot].max(loud);
        }
    }
    Ok(display_peaks(peaks))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;

    #[test]
    fn a_clip_lines_up_where_it_was_cut_from() {
        let mut seed = 7u32;
        let song: Vec<f32> = (0..3000)
            .map(|_| {
                seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
                (seed >> 16) as f32 / 65_536.0
            })
            .collect();
        let clip: Vec<f32> = song[1234..1234 + 600]
            .iter()
            .map(|v| v * 0.8 - 1.0)
            .collect();
        assert_eq!(best_alignment(&song, &clip), Some(1234));
        assert_eq!(best_alignment(&song[..100], &clip), None);
        assert_eq!(best_alignment(&song, &[0.5; 600]), None);
    }

    #[test]
    fn peaks_cover_the_whole_track_and_peak_at_full_scale() {
        let decoder = SymphoniaDecoder::new(
            Cursor::new(&include_bytes!("../tests/fixtures/dj-mono.mp3")[..]),
            Hint::new(),
        )
        .unwrap();
        let peaks = peaks_of(decoder, 1000, 50).unwrap();
        assert_eq!(peaks.len(), 50);
        assert_eq!(peaks.iter().copied().max(), Some(255));
    }

    #[test]
    fn a_pure_tone_lands_in_its_own_bin() {
        let fft = Fft::new(256);
        let tone: Vec<f64> = (0..256)
            .map(|index| (TAU * 20.0 * index as f64 / 256.0).sin())
            .collect();
        let power = fft.power(&tone);
        let loudest = (0..power.len())
            .max_by(|a, b| power[*a].total_cmp(&power[*b]))
            .unwrap();
        assert_eq!(loudest, 20);
    }

    // As 16-bit steps, so the assertions read the same as before f32 tiles.
    fn levels(tile: &[u8]) -> Vec<u32> {
        tile.chunks(4)
            .map(|bytes| {
                let level = f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
                (f64::from(level) * 65535.0).round() as u32
            })
            .collect()
    }

    #[test]
    fn a_tile_puts_a_tone_on_its_row() {
        let rate = f64::from(librespot_playback::SAMPLE_RATE);
        let samples: Vec<f32> = (0..rate as usize)
            .map(|index| (TAU * 5000.0 * index as f64 / rate).sin() as f32)
            .collect();
        let tile = levels(&spectrogram_tile(&samples, 10, 16));
        assert_eq!(tile.len(), 160);
        let column: Vec<u32> = (0..16).map(|row| tile[row * 10 + 5]).collect();
        let loudest = (0..16).max_by_key(|&row| column[row]).unwrap();
        // 5 kHz is a quarter of the way up a 20 kHz axis.
        assert!((11..=12).contains(&loudest), "{column:?}");
        assert!(column[loudest] > 25_000, "{column:?}");
        assert!(column[0] < column[loudest] / 3, "{column:?}");
    }

    #[test]
    fn log_pitch_places_1khz_in_the_middle_and_separates_low_octaves() {
        let rate = f64::from(librespot_playback::SAMPLE_RATE);
        let tone_row = |hz: f64| {
            let samples: Vec<f32> = (0..rate as usize)
                .map(|index| (TAU * hz * index as f64 / rate).sin() as f32)
                .collect();
            let tile = levels(&spectrogram_tile_scaled(
                &samples,
                10,
                16,
                SpectrogramScales {
                    pitch: PitchScale::Log,
                    volume: VolumeScale::Linear,
                },
            ));
            let column: Vec<u32> = (0..16).map(|row| tile[row * 10 + 5]).collect();
            let loudest = (0..16).max_by_key(|&row| column[row]).unwrap();
            (loudest, column)
        };
        // Geometric midpoint sqrt(50 * 20000) = 1000 Hz lands near the middle row.
        let (row_1k, col_1k) = tone_row(1000.0);
        assert!((7..=8).contains(&row_1k), "{col_1k:?}");
        assert!(col_1k[row_1k] > 25_000, "{col_1k:?}");
        // 200 Hz sits well above the bottom row (~23% up, around row 12 from top).
        let (row_200, col_200) = tone_row(200.0);
        assert!((11..=13).contains(&row_200), "{col_200:?}");
        // 5 kHz sits near the top quarter (~77% up, around row 3 from top).
        let (row_5k, col_5k) = tone_row(5000.0);
        assert!((3..=4).contains(&row_5k), "{col_5k:?}");
    }

    #[test]
    fn voice_view_lifts_what_moves_in_the_middle() {
        let rate = f64::from(librespot_playback::SAMPLE_RATE);
        let tone = |hz: f64, frame: usize| (TAU * hz * frame as f64 / rate).sin() as f32 * 0.2;
        let row_of = |hz: f64| {
            let mel = |hz: f64| (hz + 700.0).ln();
            let up = (mel(hz) - mel(80.0)) / (mel(8000.0) - mel(80.0));
            ((1.0 - up) * 64.0) as usize
        };
        // 400 Hz drones throughout, 1 kHz comes in at 6 s in the middle, and
        // 3 kHz comes in with it on opposite sides.
        let stereo: Vec<f32> = (0..rate as usize * 10)
            .flat_map(|frame| {
                let sings = frame as f64 >= 6.0 * rate;
                let middle = tone(400.0, frame) + if sings { tone(1000.0, frame) } else { 0.0 };
                let side = if sings { tone(3000.0, frame) } else { 0.0 };
                [middle + side, middle - side]
            })
            .collect();
        let scales = SpectrogramScales {
            pitch: PitchScale::Voice,
            volume: VolumeScale::Linear,
        };
        let tile = levels(
            &TileAudio::of_file(&stereo, 5000.0, 10_000.0, PitchScale::Voice).draw(500, 64, scales),
        );
        let at = |hz: f64, ms: usize| {
            let row = row_of(hz);
            (row - 1..=row + 1)
                .map(|row| tile[row * 500 + (ms - 5000) / 10])
                .max()
                .unwrap()
        };
        assert!(at(1000.0, 5900) < 2000, "{}", at(1000.0, 5900));
        assert!(at(1000.0, 6100) > at(400.0, 6100) + 5000);
        assert!(at(1000.0, 6100) > at(3000.0, 6100) + 5000);
        // A drone is already steady on a tile's first column.
        assert!(at(400.0, 5000).abs_diff(at(400.0, 9000)) < 1500);
    }

    #[test]
    fn log_volume_steps_evenly_in_decibels() {
        let rate = f64::from(librespot_playback::SAMPLE_RATE);
        // Exact bin-23 center for a 1024-sample window avoids scalloping loss.
        let hz = 23.0 * rate / WINDOW as f64;
        let peak_at = |amp: f64| {
            let samples: Vec<f32> = (0..rate as usize / 4)
                .map(|index| (amp * (TAU * hz * index as f64 / rate).sin()) as f32)
                .collect();
            let tile = levels(&spectrogram_tile_scaled(
                &samples,
                6,
                16,
                SpectrogramScales {
                    pitch: PitchScale::Linear,
                    volume: VolumeScale::Log,
                },
            ));
            (0..16).map(|row| tile[row * 6 + 3]).max().unwrap()
        };
        let enc_0 = peak_at(1.0);
        let enc_20 = peak_at(0.1);
        let enc_40 = peak_at(0.01);
        assert!(enc_0 > 64_000, "0 dBFS peak {enc_0}");
        let step_1 = enc_0 as i64 - enc_20 as i64;
        let step_2 = enc_20 as i64 - enc_40 as i64;
        assert!((step_1 - 13_653).abs() < 150, "step_1 {step_1}");
        assert!((step_1 - step_2).abs() < 50, "steps {step_1} vs {step_2}");
        let silent = vec![0.0f32; WINDOW * 2];
        let silent_tile = levels(&spectrogram_tile_scaled(
            &silent,
            4,
            8,
            SpectrogramScales {
                pitch: PitchScale::Linear,
                volume: VolumeScale::Log,
            },
        ));
        assert!(silent_tile.iter().all(|&value| value == 0));
    }

    #[test]
    fn a_tile_past_the_end_stays_silent() {
        let stereo = [1000i16; 200];
        let mono = mono_of(&stereo[frames(&stereo, 5000.0, 6000.0)]);
        let tile = spectrogram_tile(&mono, 4, 8);
        assert_eq!(tile.len(), 128);
        assert!(tile.iter().all(|&level| level == 0));
    }

    #[test]
    fn a_clip_holds_exactly_its_range() {
        let rate = librespot_playback::SAMPLE_RATE as usize;
        let stereo: Vec<i16> = (0..rate * 2)
            .flat_map(|frame| [(frame / 4) as i16, -((frame / 4) as i16)])
            .collect();
        let range = frames(&stereo, 500.0, 750.0);
        assert_eq!(range, rate..rate * 3 / 2);
        assert_eq!(stereo[range.start], (rate / 8) as i16);
        assert_eq!(stereo[range.start + 1], -((rate / 8) as i16));
        assert!(frames(&stereo, 5000.0, 6000.0).is_empty());
        assert!(frames(&stereo, 900.0, 800.0).is_empty());
    }

    #[test]
    fn a_clip_ramps_in_and_out_inside_its_bounds() {
        let clip = faded(vec![1.0; 2000 * CHANNELS]);
        assert_eq!(clip.len(), 2000 * CHANNELS);
        assert_eq!(clip[0], 0.0);
        assert_eq!(*clip.last().unwrap(), 0.0);
        assert_eq!(clip[1000 * CHANNELS], 1.0);
        let ramp: Vec<f32> = clip
            .iter()
            .step_by(CHANNELS)
            .take(EDGE_FRAMES)
            .copied()
            .collect();
        assert!(ramp.windows(2).all(|pair| pair[0] <= pair[1]));
    }

    #[test]
    fn decoded_audio_keeps_both_channels() {
        let decoder = SymphoniaDecoder::new(
            Cursor::new(&include_bytes!("../tests/fixtures/dj-mono.mp3")[..]),
            Hint::new(),
        )
        .unwrap();
        let stereo = stereo_of(decoder).unwrap();
        assert_eq!(stereo.len() % CHANNELS, 0);
        assert!(stereo.iter().any(|&sample| sample.unsigned_abs() > 300));
        let mono = mono_of(&stereo);
        assert_eq!(mono.len(), stereo.len() / CHANNELS);
    }
}
