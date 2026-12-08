use anyhow::{Context, Result};
use librespot_audio::{AudioDecrypt, AudioFile};
use librespot_core::audio_key::AudioKeyError;
use librespot_core::{Session, SpotifyId, SpotifyUri};
use librespot_metadata::audio::{AudioFileFormat, AudioFiles, AudioItem};
use librespot_metadata::track::Tracks;
use librespot_playback::decoder::{AudioDecoder, AudioPacket, SymphoniaDecoder};
use std::{
    collections::VecDeque,
    f64::consts::TAU,
    io::{Cursor, Read},
    ops::Range,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use symphonia::core::probe::Hint;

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

// Matches AMLL's TTML tool (its MIT wasm-spectrogram engine): an unwindowed
// 1024-point FFT every 64 samples, up to 20 kHz on a linear axis.
const WINDOW: usize = 1024;
const HOP: usize = 64;
const TOP_HZ: f64 = 20_000.0;
/// Levels are sent as 16-bit fractions of this so gain can be applied later.
pub(crate) const LEVEL_SPAN: f64 = 4.0;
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
        let (decoder, duration_ms) = open_track(session, uri)?;
        peaks_of(decoder, duration_ms.max(1), buckets)
    })
}

// Interleaved stereo, 16-bit to keep two whole songs small.
type Pcm = (String, Arc<Vec<i16>>);
// Held while decoding so tiles asked for together share one decode.
static PCM: Mutex<VecDeque<Pcm>> = Mutex::new(VecDeque::new());

pub(crate) fn track_pcm(session: &Session, uri: &str) -> Result<Arc<Vec<i16>>> {
    let mut kept = PCM
        .lock()
        .map_err(|_| anyhow::anyhow!("Spectrogram cache unavailable"))?;
    if let Some((_, samples)) = kept.iter().find(|(kept, _)| kept == uri) {
        return Ok(samples.clone());
    }
    let (decoder, _) = open_track(session, uri)?;
    let samples = Arc::new(stereo_of(decoder)?);
    kept.push_front((uri.to_owned(), samples.clone()));
    kept.truncate(KEPT_PCM);
    Ok(samples)
}

/// `log10(1 + magnitude)` levels from 1 bin above 0 Hz at the bottom row to
/// 20 kHz at the top, row by row from the top, for `columns` slices of
/// `from_ms..to_ms`, as little-endian 16-bit fractions of `LEVEL_SPAN`.
pub(crate) fn track_spectrogram(
    session: &Session,
    uri: &str,
    from_ms: f64,
    to_ms: f64,
    columns: usize,
    rows: usize,
) -> Result<Vec<u8>> {
    let stereo = track_pcm(session, uri)?;
    let mono = mono_of(&stereo[frames(&stereo, from_ms, to_ms)]);
    Ok(spectrogram_tile(
        &mono,
        columns.clamp(1, 8192),
        rows.clamp(8, 1024),
    ))
}

pub(crate) fn pcm_spectrogram(
    stereo: &[i16],
    from_ms: f64,
    to_ms: f64,
    columns: usize,
    rows: usize,
) -> Vec<u8> {
    let mut mono = mono_of(&stereo[frames(stereo, from_ms, to_ms)]);
    // Keep the last file tile on the same time scale as the full tiles.
    let tile_ms = (to_ms - from_ms).clamp(0.0, 5000.0);
    let tile_frames = (tile_ms * f64::from(librespot_playback::SAMPLE_RATE) / 1000.0).round();
    mono.resize(mono.len().max(tile_frames as usize), 0.0);
    spectrogram_tile(&mono, columns.clamp(1, 8192), rows.clamp(8, 1024))
}

pub(crate) fn decode_creator_file(bytes: Vec<u8>) -> Result<Vec<i16>> {
    let decoder = SymphoniaDecoder::new(Cursor::new(bytes), Hint::new())?;
    let pcm = stereo_of(decoder)?;
    anyhow::ensure!(!pcm.is_empty(), "The file contains no audio");
    Ok(pcm)
}

pub(crate) fn pcm_duration(stereo: &[i16]) -> f64 {
    (stereo.len() / CHANNELS) as f64 * 1000.0 / f64::from(librespot_playback::SAMPLE_RATE)
}

pub(crate) fn pcm_peaks(stereo: &[i16], buckets: usize) -> Vec<u8> {
    let buckets = buckets.clamp(1, 8000);
    let mut peaks = vec![0.0f64; buckets];
    let count = stereo.len() / CHANNELS;
    for (frame, samples) in stereo.chunks_exact(CHANNELS).enumerate() {
        let slot = frame * buckets / count;
        for &sample in samples {
            peaks[slot] = peaks[slot].max(f64::from(sample).abs());
        }
    }
    display_peaks(peaks)
}

/// Meters the song at `at_ms` while a music video plays its sound instead.
pub(crate) fn meter_track(session: &Session, uri: &str, at_ms: f64) -> Result<()> {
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

pub(crate) fn pcm_onsets(stereo: &[i16]) -> (Vec<crate::beat::Onset>, u64) {
    let mono = mono_of(stereo);
    let rate = librespot_playback::SAMPLE_RATE;
    (
        crate::beat::onsets(&mono, rate),
        crate::beat::read_ms(&mono, rate),
    )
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
    let to_ms = to_ms.min(from_ms + LONGEST_CLIP_MS);
    Ok(faded(
        stereo[frames(&stereo, from_ms, to_ms)]
            .iter()
            .map(|&sample| f32::from(sample) / FULL_SCALE)
            .collect(),
    ))
}

const LONGEST_CLIP_MS: f64 = 60_000.0;
const CHANNELS: usize = librespot_playback::NUM_CHANNELS as usize;
const FULL_SCALE: f32 = 32768.0;
// A word cut mid-wave clicks; a few milliseconds of ramp inside its own
// bounds removes the click without starting or ending anywhere else.
const EDGE_FRAMES: usize = librespot_playback::SAMPLE_RATE as usize * 3 / 1000;

/// Sample indexes of whole frames from `from_ms` to `to_ms`.
fn frames(stereo: &[i16], from_ms: f64, to_ms: f64) -> Range<usize> {
    let rate = f64::from(librespot_playback::SAMPLE_RATE);
    let count = stereo.len() / CHANNELS;
    let at = |ms: f64| ((ms.max(0.0) / 1000.0 * rate).round() as usize).min(count);
    let from = at(from_ms);
    from * CHANNELS..at(to_ms).max(from) * CHANNELS
}

fn faded(mut stereo: Vec<f32>) -> Vec<f32> {
    let count = stereo.len() / CHANNELS;
    let edge = EDGE_FRAMES.min(count / 4);
    for frame in 0..edge {
        let gain = (0.5 - 0.5 * (std::f32::consts::PI * frame as f32 / edge as f32).cos()).max(0.0);
        for channel in 0..CHANNELS {
            stereo[frame * CHANNELS + channel] *= gain;
            stereo[(count - 1 - frame) * CHANNELS + channel] *= gain;
        }
    }
    stereo
}

fn mono_of(stereo: &[i16]) -> Vec<f32> {
    stereo
        .chunks(CHANNELS)
        .map(|pair| {
            pair.iter().map(|&sample| f32::from(sample)).sum::<f32>()
                / (pair.len() as f32 * FULL_SCALE)
        })
        .collect()
}

fn stereo_of(mut decoder: impl AudioDecoder) -> Result<Vec<i16>> {
    let mut stereo = Vec::new();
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
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let (file, key, duration_ms, format) = runtime.block_on(async {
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
    })?;
    drop(runtime);
    let length = file.get_stream_loader_controller()?.len();
    let mut bytes = Vec::with_capacity(length);
    AudioDecrypt::new(key, file)
        .take(length as u64)
        .read_to_end(&mut bytes)
        .context("Audio download stopped")?;
    if AudioFiles::is_ogg_vorbis(format) {
        bytes.drain(..SPOTIFY_OGG_HEADER_END.min(bytes.len()));
    }
    let mut hint = Hint::new();
    if let Some(mime) = AudioFiles::mime_type(format) {
        hint.mime_type(mime);
    }
    Ok((
        SymphoniaDecoder::new(Cursor::new(bytes), hint)?,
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
    let (decoder, _) = open_track(session, uri)?;
    let song = mono_of(&stereo_of(decoder)?);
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

fn display_peaks(peaks: Vec<f64>) -> Vec<u8> {
    let top = peaks.iter().copied().fold(0f64, f64::max).max(1e-6);
    peaks
        .into_iter()
        .map(|peak| ((peak / top).clamp(0.0, 1.0) * 255.0).round() as u8)
        .collect()
}

pub(crate) fn spectrogram_tile(slice: &[f32], columns: usize, rows: usize) -> Vec<u8> {
    let rate = f64::from(librespot_playback::SAMPLE_RATE);
    let mut tile = vec![0u8; columns * rows * 2];
    if slice.len() < WINDOW {
        return tile;
    }
    let times = (slice.len() - WINDOW) / HOP + 1;
    let bins = ((TOP_HZ / (rate / WINDOW as f64)).round() as usize).min(WINDOW / 2);
    let scale = 9.0 / (2.0 * WINDOW as f64).sqrt();
    let bin_at = |row: usize| row as f64 / rows as f64 * (bins - 1) as f64 + 1.0;
    let fft = Fft::new(WINDOW);
    let mut window = vec![0f64; WINDOW];
    let time_step = (times - 1) as f64 / columns as f64;
    for column in 0..columns {
        let first = (column as f64 * time_step + 0.5) as usize * HOP;
        for (slot, &sample) in window.iter_mut().zip(&slice[first..first + WINDOW]) {
            *slot = f64::from(sample);
        }
        let levels: Vec<f64> = fft.power(&window)[..bins]
            .iter()
            .map(|power| (power.sqrt() * scale + 1.0).log10())
            .collect();
        for row in 0..rows {
            let from = (bin_at(row) as usize).min(bins - 1);
            let to = (bin_at(row + 1) as usize).min(bins);
            let level = if from >= to {
                levels[from]
            } else {
                levels[from..to].iter().copied().fold(0f64, f64::max)
            };
            let encoded = ((level / LEVEL_SPAN).clamp(0.0, 1.0) * 65535.0).round() as u16;
            let at = ((rows - 1 - row) * columns + column) * 2;
            tile[at..at + 2].copy_from_slice(&encoded.to_le_bytes());
        }
    }
    tile
}

pub(crate) struct Fft {
    twiddles: Vec<(f64, f64)>,
}

impl Fft {
    pub(crate) fn new(size: usize) -> Self {
        Self {
            twiddles: (0..size / 2)
                .map(|index| {
                    let (sin, cos) = (-TAU * index as f64 / size as f64).sin_cos();
                    (cos, sin)
                })
                .collect(),
        }
    }

    pub(crate) fn power(&self, samples: &[f64]) -> Vec<f64> {
        let size = self.twiddles.len() * 2;
        let mut re = samples.to_vec();
        re.resize(size, 0.0);
        let mut im = vec![0f64; size];
        let mut swap = 0;
        for index in 1..size {
            let mut bit = size >> 1;
            while swap & bit != 0 {
                swap ^= bit;
                bit >>= 1;
            }
            swap |= bit;
            if index < swap {
                re.swap(index, swap);
                im.swap(index, swap);
            }
        }
        let mut span = 2;
        while span <= size {
            let stride = size / span;
            for start in (0..size).step_by(span) {
                for offset in 0..span / 2 {
                    let (cos, sin) = self.twiddles[offset * stride];
                    let (a, b) = (start + offset, start + offset + span / 2);
                    let turned_re = re[b] * cos - im[b] * sin;
                    let turned_im = re[b] * sin + im[b] * cos;
                    re[b] = re[a] - turned_re;
                    im[b] = im[a] - turned_im;
                    re[a] += turned_re;
                    im[a] += turned_im;
                }
            }
            span <<= 1;
        }
        re.iter()
            .zip(&im)
            .take(size / 2)
            .map(|(re, im)| re * re + im * im)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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

    fn levels(tile: &[u8]) -> Vec<u16> {
        tile.chunks(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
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
        let column: Vec<u16> = (0..16).map(|row| tile[row * 10 + 5]).collect();
        let loudest = (0..16).max_by_key(|&row| column[row]).unwrap();
        // 5 kHz is a quarter of the way up a 20 kHz axis.
        assert!((11..=12).contains(&loudest), "{column:?}");
        assert!(column[loudest] > 25_000, "{column:?}");
        assert!(column[0] < column[loudest] / 3, "{column:?}");
    }

    #[test]
    fn a_tile_past_the_end_stays_silent() {
        let stereo = [1000i16; 200];
        let mono = mono_of(&stereo[frames(&stereo, 5000.0, 6000.0)]);
        let tile = spectrogram_tile(&mono, 4, 8);
        assert_eq!(tile.len(), 64);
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
