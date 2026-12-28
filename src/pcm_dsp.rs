use std::{f64::consts::TAU, ops::Range, sync::LazyLock};

/// Creator audio is always 44.1 kHz interleaved stereo, the rate librespot decodes at.
pub(crate) const SAMPLE_RATE: u32 = 44_100;

// Matches AMLL's TTML tool (its MIT wasm-spectrogram engine): an unwindowed
// 1024-point FFT every 64 samples, up to 20 kHz on a linear axis.
pub(crate) const WINDOW: usize = 1024;
pub(crate) const LOG_WINDOW: usize = 2048;
pub(crate) const HOP: usize = 64;
pub(crate) const TOP_HZ: f64 = 20_000.0;
pub(crate) const LOG_MIN_HZ: f64 = 50.0;
pub(crate) const LOG_DB_RANGE: f64 = 96.0;
/// Linear levels are sent as fractions of this, unclipped, so gain can be
/// applied later.
pub(crate) const LEVEL_SPAN: f64 = 4.0;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum PitchScale {
    #[default]
    Linear,
    Log,
    /// Mel-spaced from 80 Hz to 8 kHz with the backing held down.
    Voice,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum VolumeScale {
    #[default]
    Linear,
    Log,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct SpectrogramScales {
    pub(crate) pitch: PitchScale,
    pub(crate) volume: VolumeScale,
}

pub(crate) trait Sample: Copy {
    /// The sample as a fraction of full scale.
    fn level(self) -> f32;
}
impl Sample for i16 {
    fn level(self) -> f32 {
        f32::from(self) / FULL_SCALE
    }
}
impl Sample for f32 {
    fn level(self) -> f32 {
        self
    }
}

pub(crate) fn pcm_spectrogram_slice<S: Sample>(stereo: &[S], from_ms: f64, to_ms: f64) -> Vec<f32> {
    let mut mono = mono_of(&stereo[frames(stereo, from_ms, to_ms)]);
    // Keep the last file tile on the same time scale as the full tiles.
    let tile_ms = (to_ms - from_ms).clamp(0.0, 5000.0);
    let tile_frames = (tile_ms * f64::from(SAMPLE_RATE) / 1000.0).round();
    mono.resize(mono.len().max(tile_frames as usize), 0.0);
    mono
}

/// The audio one tile is drawn from, copied out so its source is free again.
pub(crate) enum TileAudio {
    Mono(Vec<f32>),
    Voice(VoiceAudio),
}

impl TileAudio {
    pub(crate) fn of_file<S: Sample>(
        stereo: &[S],
        from_ms: f64,
        to_ms: f64,
        pitch: PitchScale,
    ) -> Self {
        match pitch {
            PitchScale::Voice => Self::Voice(VoiceAudio::of(stereo, from_ms, to_ms)),
            _ => Self::Mono(pcm_spectrogram_slice(stereo, from_ms, to_ms)),
        }
    }

    pub(crate) fn draw(&self, columns: usize, rows: usize, scales: SpectrogramScales) -> Vec<u8> {
        let (columns, rows) = (columns.clamp(1, 8192), rows.clamp(8, 1024));
        match self {
            Self::Mono(mono) => spectrogram_tile_scaled(mono, columns, rows, scales),
            Self::Voice(audio) => audio.draw(columns, rows, scales.volume),
        }
    }
}

const VOICE_LOW_HZ: f64 = 80.0;
const VOICE_HIGH_HZ: f64 = 8_000.0;
const MEL_BASE: f64 = 700.0;
/// How far back the steady backing under each column is judged from.
pub(crate) const VOICE_LEAD_MS: f64 = 550.0;
const VOICE_TAIL_FRAMES: usize = LOG_WINDOW / 2;
const VOICE_HISTORY: usize = 12;
/// How much of what sits off centre still shows.
const SIDE_LEVEL: f64 = 0.12;
/// How much of a steady sound still shows.
const STEADY_LEVEL: f64 = 0.12;

fn voice_hz(position: f64) -> f64 {
    let ratio = (VOICE_HIGH_HZ + MEL_BASE) / (VOICE_LOW_HZ + MEL_BASE);
    (VOICE_LOW_HZ + MEL_BASE) * ratio.powf(position) - MEL_BASE
}

/// A stretch of a song as its middle and, in stereo, its sides, with the
/// audio around it that Voice view listens to.
pub(crate) struct VoiceAudio {
    mid: Vec<f32>,
    side: Option<Vec<f32>>,
    /// Where the tile starts in `mid`, and how long it is.
    from: usize,
    length: usize,
}

struct VoiceBand<'a> {
    fft: &'a Fft,
    hann: &'a [f64],
    /// Each row's lowest and highest bin, from the bottom row.
    bins: Vec<(f64, f64)>,
    first_row: usize,
}

impl<'a> VoiceBand<'a> {
    fn new(fft: &'a Fft, hann: &'a [f64], rows: usize, range: Range<usize>) -> Self {
        let size = hann.len();
        let bin_of = |row: usize| {
            (voice_hz(row as f64 / rows as f64) * size as f64 / f64::from(SAMPLE_RATE))
                .min((size / 2 - 2) as f64)
        };
        Self {
            fft,
            hann,
            bins: range
                .clone()
                .map(|row| (bin_of(row), bin_of(row + 1)))
                .collect(),
            first_row: range.start,
        }
    }

    /// Adds each row's share of the power around `center` into `out`.
    fn measure(
        &self,
        audio: &VoiceAudio,
        center: usize,
        re: &mut Vec<f32>,
        im: &mut Vec<f32>,
        mut put: impl FnMut(usize, f64),
    ) {
        let size = self.hann.len();
        let sample = |from: &[f32], index: usize| {
            (center + index)
                .checked_sub(size / 2)
                .and_then(|at| from.get(at))
                .map_or(0.0f32, |&level| level * self.hann[index] as f32)
        };
        re.clear();
        re.extend((0..size).map(|index| sample(&audio.mid, index)));
        im.clear();
        match &audio.side {
            Some(side) => im.extend((0..size).map(|index| sample(side, index))),
            None => im.resize(size, 0.0),
        }
        self.fft.run_complex(re, im);
        let power = |bin: usize| {
            if audio.side.is_none() {
                let r = f64::from(re[bin]);
                let i = f64::from(im[bin]);
                return r * r + i * i;
            }
            // One transform holds both: the middle in its even part, the
            // sides in its odd one.
            let mirror = (size - bin) & (size - 1);
            let rb = f64::from(re[bin]);
            let rm = f64::from(re[mirror]);
            let ib = f64::from(im[bin]);
            let im_m = f64::from(im[mirror]);
            let mid = ((rb + rm).powi(2) + (ib - im_m).powi(2)) / 4.0;
            let side = ((ib + im_m).powi(2) + (rm - rb).powi(2)) / 4.0;
            let centred = if mid > side {
                (mid - side) / (mid + side)
            } else {
                0.0
            };
            mid * (SIDE_LEVEL + (1.0 - SIDE_LEVEL) * centred.powi(3))
        };
        for (at, &(low, high)) in self.bins.iter().enumerate() {
            let found = if high - low < 1.0 {
                let middle = (low + high) / 2.0;
                let bin = middle as usize;
                let under = power(bin);
                under + (middle - bin as f64) * (power(bin + 1) - under)
            } else {
                (low.ceil() as usize..=high as usize)
                    .map(&power)
                    .fold(0.0, f64::max)
            };
            put(self.first_row + at, found / (size * size) as f64);
        }
    }
}

impl VoiceAudio {
    pub(crate) fn of<S: Sample>(stereo: &[S], from_ms: f64, to_ms: f64) -> Self {
        let from_ms = from_ms.max(0.0);
        let around = frames(stereo, from_ms - VOICE_LEAD_MS, to_ms);
        let end = (around.end + VOICE_TAIL_FRAMES * CHANNELS).min(stereo.len());
        let pairs = stereo[around.start..end].as_chunks::<CHANNELS>().0;
        let of = |blend: fn(f32, f32) -> f32| {
            pairs
                .iter()
                .map(|&[left, right]| blend(left.level(), right.level()))
                .collect()
        };
        let start = around.start / CHANNELS;
        Self {
            mid: of(|left, right| (left + right) / 2.0),
            side: Some(of(|left, right| (left - right) / 2.0)),
            from: Self::frame(from_ms).saturating_sub(start),
            length: Self::frame(to_ms - from_ms),
        }
    }

    /// Mono audio that starts at `starts_ms`, for the tile from `from_ms`.
    pub(crate) fn of_mono(mono: Vec<f32>, starts_ms: f64, from_ms: f64, to_ms: f64) -> Self {
        Self {
            mid: mono,
            side: None,
            from: Self::frame(from_ms - starts_ms),
            length: Self::frame(to_ms - from_ms),
        }
    }

    fn frame(ms: f64) -> usize {
        (ms.max(0.0) * f64::from(SAMPLE_RATE) / 1000.0).round() as usize
    }

    fn draw(&self, columns: usize, rows: usize, volume: VolumeScale) -> Vec<u8> {
        let mut tile = vec![0u8; columns * rows * 4];
        if self.mid.len() <= self.from {
            return tile;
        }
        let hz: Vec<f64> = (0..rows)
            .map(|row| voice_hz((row as f64 + 0.5) / rows as f64))
            .collect();
        // Low notes need the long window to stay apart, consonants the short
        // one to stay sharp; between 900 and 1800 Hz they blend.
        let long_end = hz.iter().filter(|&&hz| hz < 1800.0).count();
        let short_start = hz.iter().filter(|&&hz| hz <= 900.0).count();
        let long = VoiceBand::new(&FFT_2048, &HANN_2048, rows, 0..long_end);
        let short = VoiceBand::new(&FFT_1024, &HANN_1024, rows, short_start..rows);
        let (mut re, mut im) = (Vec::new(), Vec::new());
        let mut energies_into = |center: usize, out: &mut [f64]| {
            out.fill(0.0);
            long.measure(self, center, &mut re, &mut im, |row, power| {
                out[row] = power * (1.0 - ((hz[row] - 900.0) / 900.0).clamp(0.0, 1.0));
            });
            short.measure(self, center, &mut re, &mut im, |row, power| {
                out[row] += 0.6 * power * ((hz[row] - 900.0) / 900.0).clamp(0.0, 1.0);
            });
        };
        let step = Self::frame(500.0) / VOICE_HISTORY;
        // The columns' centres against what came before each, sampled on a
        // grid so the cost doesn't grow with the zoom.
        let grid = self.from % step;
        let samples: Vec<Vec<f64>> = (0..=(self.from + self.length - grid) / step)
            .map(|at| {
                let mut out = vec![0.0; rows];
                energies_into(grid + at * step, &mut out);
                out
            })
            .collect();
        let mut steady = vec![0.0; rows];
        let mut column_energy = vec![0.0; rows];
        let mut judged = None;
        let mut bytes = vec![[0u8; 4]; rows];
        let mut drawn = None;
        for column in 0..columns {
            let offset = (column as f64 + 0.5) / columns as f64 * self.length as f64;
            let center = self.from + offset as usize / HOP * HOP;
            if drawn != Some(center) {
                drawn = Some(center);
                let latest = (center - grid) / step;
                if judged != Some(latest) {
                    judged = Some(latest);
                    let history = &samples[(latest + 1).saturating_sub(VOICE_HISTORY)..=latest];
                    for (row, steady) in steady.iter_mut().enumerate() {
                        // Before the song starts there is nothing steady yet.
                        let mut lowest = [f64::INFINITY; 3];
                        let missing = VOICE_HISTORY - history.len();
                        for energy in std::iter::repeat_n(0.0, missing)
                            .chain(history.iter().map(|sample| sample[row]))
                        {
                            if energy < lowest[2] {
                                lowest[2] = energy;
                                lowest.sort_by(f64::total_cmp);
                            }
                        }
                        *steady = lowest[2] * 0.8;
                    }
                }
                energies_into(center, &mut column_energy);
                for (row, &energy) in column_energy.iter().enumerate() {
                    let sung = (energy - steady[row]).max(energy * STEADY_LEVEL);
                    // Voices fade towards the top; this evens them out.
                    let amplitude = (sung * (hz[row] / 500.0).max(1.0)).sqrt();
                    let level = match volume {
                        VolumeScale::Linear => {
                            (amplitude * 9.0 * (2.0 * LOG_WINDOW as f64).sqrt() + 1.0).log10()
                                / LEVEL_SPAN
                        }
                        VolumeScale::Log => {
                            let db = 20.0 * (amplitude * 4.0).max(1e-9).log10();
                            ((db + LOG_DB_RANGE) / LOG_DB_RANGE).clamp(0.0, 1.0)
                        }
                    };
                    bytes[row] = (level as f32).to_le_bytes();
                }
            }
            for (row, bytes) in bytes.iter().enumerate() {
                let at = ((rows - 1 - row) * columns + column) * 4;
                tile[at..at + 4].copy_from_slice(bytes);
            }
        }
        tile
    }
}

pub(crate) fn pcm_duration<S>(stereo: &[S]) -> f64 {
    (stereo.len() / CHANNELS) as f64 * 1000.0 / f64::from(SAMPLE_RATE)
}

pub(crate) fn pcm_peaks<S: Sample>(stereo: &[S], buckets: usize) -> Vec<u8> {
    let buckets = buckets.clamp(1, 8000);
    let mut peaks = vec![0.0f64; buckets];
    let count = stereo.len() / CHANNELS;
    for (frame, samples) in stereo.as_chunks::<CHANNELS>().0.iter().enumerate() {
        // In u64: on wasm32 a usize product overflows past ~40 s of audio.
        let slot = (frame as u64 * buckets as u64 / count as u64) as usize;
        for &sample in samples {
            peaks[slot] = peaks[slot].max(f64::from(sample.level().abs() * FULL_SCALE));
        }
    }
    display_peaks(peaks)
}

pub(crate) fn pcm_onsets<S: Sample>(stereo: &[S]) -> (Vec<crate::beat::Onset>, u64) {
    let mono = mono_of(stereo);
    let rate = SAMPLE_RATE;
    (
        crate::beat::onsets(&mono, rate),
        crate::beat::read_ms(&mono, rate),
    )
}

pub(crate) fn pcm_clip<S: Sample>(stereo: &[S], from_ms: f64, to_ms: f64) -> Vec<f32> {
    let to_ms = to_ms.min(from_ms + LONGEST_CLIP_MS);
    faded(
        stereo[frames(stereo, from_ms, to_ms)]
            .iter()
            .map(|&sample| sample.level())
            .collect(),
    )
}

pub(crate) const LONGEST_CLIP_MS: f64 = 60_000.0;
pub(crate) const CHANNELS: usize = 2;
pub(crate) const FULL_SCALE: f32 = 32768.0;
// A word cut mid-wave clicks; a few milliseconds of ramp inside its own
// bounds removes the click without starting or ending anywhere else.
pub(crate) const EDGE_FRAMES: usize = SAMPLE_RATE as usize * 3 / 1000;

/// Sample indexes of whole frames from `from_ms` to `to_ms`.
pub(crate) fn frames<S>(stereo: &[S], from_ms: f64, to_ms: f64) -> Range<usize> {
    let rate = f64::from(SAMPLE_RATE);
    let count = stereo.len() / CHANNELS;
    let at = |ms: f64| ((ms.max(0.0) / 1000.0 * rate).round() as usize).min(count);
    let from = at(from_ms);
    from * CHANNELS..at(to_ms).max(from) * CHANNELS
}

pub(crate) fn faded(mut stereo: Vec<f32>) -> Vec<f32> {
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

pub(crate) fn mono_of<S: Sample>(stereo: &[S]) -> Vec<f32> {
    stereo
        .chunks(CHANNELS)
        .map(|pair| pair.iter().map(|&sample| sample.level()).sum::<f32>() / pair.len() as f32)
        .collect()
}

pub(crate) fn display_peaks(peaks: Vec<f64>) -> Vec<u8> {
    let top = peaks.iter().copied().fold(0f64, f64::max).max(1e-6);
    peaks
        .into_iter()
        .map(|peak| ((peak / top).clamp(0.0, 1.0) * 255.0).round() as u8)
        .collect()
}

#[cfg(test)]
pub(crate) fn spectrogram_tile(slice: &[f32], columns: usize, rows: usize) -> Vec<u8> {
    spectrogram_tile_scaled(slice, columns, rows, SpectrogramScales::default())
}

static FFT_1024: LazyLock<Fft> = LazyLock::new(|| Fft::new(WINDOW));
static FFT_2048: LazyLock<Fft> = LazyLock::new(|| Fft::new(LOG_WINDOW));
static HANN_1024: LazyLock<Vec<f64>> = LazyLock::new(|| build_hann(WINDOW));
static HANN_2048: LazyLock<Vec<f64>> = LazyLock::new(|| build_hann(LOG_WINDOW));

fn build_hann(size: usize) -> Vec<f64> {
    (0..size)
        .map(|index| 0.5 - 0.5 * (TAU * index as f64 / size as f64).cos())
        .collect()
}

pub(crate) fn spectrogram_tile_scaled(
    slice: &[f32],
    columns: usize,
    rows: usize,
    scales: SpectrogramScales,
) -> Vec<u8> {
    let SpectrogramScales { pitch, volume } = scales;
    let rate = f64::from(SAMPLE_RATE);
    let mut tile = vec![0u8; columns * rows * 4];
    let use_log_window = pitch == PitchScale::Log && slice.len() >= LOG_WINDOW;
    let win_size = if use_log_window { LOG_WINDOW } else { WINDOW };
    if slice.len() < win_size || columns == 0 || rows == 0 {
        return tile;
    }
    let times = (slice.len() - win_size) / HOP + 1;
    let bin_hz = rate / win_size as f64;
    let bins = match pitch {
        PitchScale::Linear | PitchScale::Voice => {
            ((TOP_HZ / bin_hz).round() as usize).min(win_size / 2)
        }
        PitchScale::Log => ((TOP_HZ / bin_hz).ceil() as usize + 1).min(win_size / 2),
    };
    let use_hann = pitch == PitchScale::Log || volume == VolumeScale::Log;
    let hann: Option<&[f64]> = use_hann.then(|| {
        if use_log_window {
            HANN_2048.as_slice()
        } else {
            HANN_1024.as_slice()
        }
    });
    let coherent = if use_hann { 2.0 } else { 1.0 };
    let linear_scale = coherent * 9.0 / (2.0 * win_size as f64).sqrt();
    let db_norm = 4.0 / win_size as f64;
    let db_norm_sq = db_norm * db_norm;
    let log_rows: Option<Vec<(f64, f64, f64)>> = (pitch == PitchScale::Log).then(|| {
        let hz_at = |u: f64| LOG_MIN_HZ * (TOP_HZ / LOG_MIN_HZ).powf(u);
        let bin_of = |u: f64| (hz_at(u) / bin_hz).clamp(1.0, (bins - 1) as f64);
        (0..rows)
            .map(|row| {
                (
                    bin_of(row as f64 / rows as f64),
                    bin_of((row + 1) as f64 / rows as f64),
                    bin_of((row as f64 + 0.5) / rows as f64),
                )
            })
            .collect()
    });
    let linear_rows: Option<Vec<(usize, usize)>> = (pitch != PitchScale::Log).then(|| {
        let bin_at = |row: usize| row as f64 / rows as f64 * (bins - 1) as f64 + 1.0;
        (0..rows)
            .map(|row| {
                (
                    (bin_at(row) as usize).min(bins - 1),
                    (bin_at(row + 1) as usize).min(bins),
                )
            })
            .collect()
    });
    let fft: &Fft = if use_log_window { &FFT_2048 } else { &FFT_1024 };
    let mut window = vec![0f64; win_size];
    let mut re = vec![0f64; win_size];
    let mut im = vec![0f64; win_size];
    let mut power = vec![0f64; win_size / 2];
    let mut levels = vec![0f64; bins];
    let mut prev_col = vec![[0u8; 4]; rows];
    let mut prev_first: Option<usize> = None;
    let time_step = (times - 1) as f64 / columns as f64;
    let interp = |levels: &[f64], b: f64| -> f64 {
        let lo = (b.floor() as usize).min(levels.len() - 1);
        let hi = (lo + 1).min(levels.len() - 1);
        let frac = b - lo as f64;
        levels[lo] * (1.0 - frac) + levels[hi] * frac
    };
    for column in 0..columns {
        let first = (column as f64 * time_step + 0.5) as usize * HOP;
        if prev_first == Some(first) {
            for (row, bytes) in prev_col.iter().enumerate() {
                let at = ((rows - 1 - row) * columns + column) * 4;
                tile[at..at + 4].copy_from_slice(bytes);
            }
            continue;
        }
        prev_first = Some(first);
        if let Some(hann) = hann {
            for ((slot, &sample), &weight) in window
                .iter_mut()
                .zip(&slice[first..first + win_size])
                .zip(hann)
            {
                *slot = f64::from(sample) * weight;
            }
        } else {
            for (slot, &sample) in window.iter_mut().zip(&slice[first..first + win_size]) {
                *slot = f64::from(sample);
            }
        }
        fft.power_into(&window, &mut re, &mut im, &mut power);
        match volume {
            VolumeScale::Linear => {
                for (dst, &p) in levels.iter_mut().zip(&power[..bins]) {
                    *dst = (p.sqrt() * linear_scale + 1.0).log10() / LEVEL_SPAN;
                }
            }
            VolumeScale::Log => {
                for (dst, &p) in levels.iter_mut().zip(&power[..bins]) {
                    let sq = p * db_norm_sq;
                    *dst = if sq <= 1e-10 {
                        0.0
                    } else {
                        let db = 10.0 * sq.log10();
                        ((db + LOG_DB_RANGE) / LOG_DB_RANGE).clamp(0.0, 1.0)
                    };
                }
            }
        }
        if let Some(log_rows) = &log_rows {
            for (row, &(b0, b1, bc)) in log_rows.iter().enumerate() {
                let level = if b1 - b0 <= 1.0 {
                    interp(&levels, bc)
                } else {
                    let mut peak = interp(&levels, b0).max(interp(&levels, b1));
                    let k_start = b0.ceil() as usize;
                    let k_end = (b1.floor() as usize).min(levels.len() - 1);
                    if k_start <= k_end {
                        for &val in &levels[k_start..=k_end] {
                            peak = peak.max(val);
                        }
                    }
                    peak
                };
                let bytes = (level.max(0.0) as f32).to_le_bytes();
                prev_col[row] = bytes;
                let at = ((rows - 1 - row) * columns + column) * 4;
                tile[at..at + 4].copy_from_slice(&bytes);
            }
        } else if let Some(linear_rows) = &linear_rows {
            for (row, &(from, to)) in linear_rows.iter().enumerate() {
                let level = if from >= to {
                    levels[from]
                } else {
                    levels[from..to].iter().copied().fold(0f64, f64::max)
                };
                let bytes = (level.max(0.0) as f32).to_le_bytes();
                prev_col[row] = bytes;
                let at = ((rows - 1 - row) * columns + column) * 4;
                tile[at..at + 4].copy_from_slice(&bytes);
            }
        }
    }
    tile
}

/// Real-to-complex and complex-to-complex radix-2 FFT in f32 with contiguous
/// per-stage twiddles. Real inputs use a half-size complex FFT + unpack pass.
pub(crate) struct Fft {
    size: usize,
    stages: Vec<Vec<(f32, f32)>>,
    full_bit_rev: Vec<(usize, usize)>,
    half_bit_rev: Vec<(usize, usize)>,
    unpack_twiddles: Vec<(f32, f32)>,
}

fn bit_reversal(size: usize) -> Vec<(usize, usize)> {
    let mut pairs = Vec::new();
    let mut swap = 0;
    for index in 1..size {
        let mut bit = size >> 1;
        while swap & bit != 0 {
            swap ^= bit;
            bit >>= 1;
        }
        swap |= bit;
        if index < swap {
            pairs.push((index, swap));
        }
    }
    pairs
}

impl Fft {
    pub(crate) fn new(size: usize) -> Self {
        let half = size / 2;
        let mut stages = Vec::new();
        let mut span = 2;
        while span <= size {
            let step = span / 2;
            let stage = (0..step)
                .map(|offset| {
                    let (sin, cos) = (-TAU * offset as f64 / span as f64).sin_cos();
                    (cos as f32, sin as f32)
                })
                .collect();
            stages.push(stage);
            span <<= 1;
        }
        let unpack_twiddles = (0..=half / 2)
            .map(|k| {
                let (sin, cos) = (-TAU * k as f64 / size as f64).sin_cos();
                (cos as f32, sin as f32)
            })
            .collect();
        Self {
            size,
            stages,
            full_bit_rev: bit_reversal(size),
            half_bit_rev: bit_reversal(half),
            unpack_twiddles,
        }
    }

    pub(crate) fn power_into(
        &self,
        samples: &[f64],
        re: &mut Vec<f64>,
        im: &mut Vec<f64>,
        out: &mut Vec<f64>,
    ) {
        let half = self.size / 2;
        let _ = (re, im);
        thread_local! {
            static BUF: std::cell::RefCell<(Vec<f32>, Vec<f32>)> =
                const { std::cell::RefCell::new((Vec::new(), Vec::new())) };
        }
        BUF.with(|cell| {
            let mut guard = cell.borrow_mut();
            let (ref mut zr, ref mut zi) = *guard;
            zr.resize(half, 0.0);
            zi.resize(half, 0.0);
            let pairs = samples.len().min(self.size) / 2;
            for k in 0..pairs {
                zr[k] = samples[k * 2] as f32;
                zi[k] = samples[k * 2 + 1] as f32;
            }
            if samples.len() < self.size && samples.len() % 2 == 1 {
                zr[pairs] = samples[pairs * 2] as f32;
                zi[pairs] = 0.0;
                if pairs + 1 < half {
                    zr[pairs + 1..half].fill(0.0);
                    zi[pairs + 1..half].fill(0.0);
                }
            } else if pairs < half {
                zr[pairs..half].fill(0.0);
                zi[pairs..half].fill(0.0);
            }
            let half_stages = &self.stages[..self.stages.len().saturating_sub(1)];
            Self::run_radix2(half, &self.half_bit_rev, half_stages, zr, zi);
            out.resize(half, 0.0);
            let dc = f64::from(zr[0] + zi[0]);
            out[0] = dc * dc;
            for k in 1..half / 2 {
                let m = half - k;
                let ar = zr[k];
                let ai = zi[k];
                let br = zr[m];
                let bi = zi[m];
                let er = 0.5 * (ar + br);
                let ei = 0.5 * (ai - bi);
                let or = 0.5 * (ai + bi);
                let oi = 0.5 * (br - ar);
                let (c, s) = self.unpack_twiddles[k];
                let tr = c * or - s * oi;
                let ti = c * oi + s * or;
                let xk_r = f64::from(er + tr);
                let xk_i = f64::from(ei + ti);
                let xm_r = f64::from(er - tr);
                let xm_i = f64::from(ei - ti);
                out[k] = xk_r * xk_r + xk_i * xk_i;
                out[m] = xm_r * xm_r + xm_i * xm_i;
            }
            if half >= 2 {
                let mid = half / 2;
                let mr = f64::from(zr[mid]);
                let mi = f64::from(zi[mid]);
                out[mid] = mr * mr + mi * mi;
            }
        });
    }

    fn run_complex(&self, re: &mut [f32], im: &mut [f32]) {
        Self::run_radix2(self.size, &self.full_bit_rev, &self.stages, re, im);
    }

    fn run_radix2(
        len: usize,
        bit_rev: &[(usize, usize)],
        stages: &[Vec<(f32, f32)>],
        re: &mut [f32],
        im: &mut [f32],
    ) {
        for &(a, b) in bit_rev {
            re.swap(a, b);
            im.swap(a, b);
        }
        for stage in stages {
            let step = stage.len();
            let span = step * 2;
            for start in (0..len).step_by(span) {
                for (offset, &(cos, sin)) in stage.iter().enumerate() {
                    let a = start + offset;
                    let b = a + step;
                    let br = re[b];
                    let bi = im[b];
                    let tr = br * cos - bi * sin;
                    let ti = br * sin + bi * cos;
                    re[b] = re[a] - tr;
                    im[b] = im[a] - ti;
                    re[a] += tr;
                    im[a] += ti;
                }
            }
        }
    }

    #[allow(dead_code)]
    pub(crate) fn power(&self, samples: &[f64]) -> Vec<f64> {
        let mut re = Vec::new();
        let mut im = Vec::new();
        let mut out = Vec::with_capacity(self.size / 2);
        self.power_into(samples, &mut re, &mut im, &mut out);
        out
    }
}
