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

#[allow(dead_code)]
pub(crate) fn pcm_spectrogram<S: Sample>(
    stereo: &[S],
    from_ms: f64,
    to_ms: f64,
    columns: usize,
    rows: usize,
    scales: SpectrogramScales,
) -> Vec<u8> {
    let mono = pcm_spectrogram_slice(stereo, from_ms, to_ms);
    spectrogram_tile_scaled(&mono, columns.clamp(1, 8192), rows.clamp(8, 1024), scales)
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
        PitchScale::Linear => ((TOP_HZ / bin_hz).round() as usize).min(win_size / 2),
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
    let linear_rows: Option<Vec<(usize, usize)>> = (pitch == PitchScale::Linear).then(|| {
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

pub(crate) struct Fft {
    twiddles: Vec<(f64, f64)>,
    bit_rev: Vec<(usize, usize)>,
}

impl Fft {
    pub(crate) fn new(size: usize) -> Self {
        let mut bit_rev = Vec::new();
        let mut swap = 0;
        for index in 1..size {
            let mut bit = size >> 1;
            while swap & bit != 0 {
                swap ^= bit;
                bit >>= 1;
            }
            swap |= bit;
            if index < swap {
                bit_rev.push((index, swap));
            }
        }
        Self {
            twiddles: (0..size / 2)
                .map(|index| {
                    let (sin, cos) = (-TAU * index as f64 / size as f64).sin_cos();
                    (cos, sin)
                })
                .collect(),
            bit_rev,
        }
    }

    pub(crate) fn power_into(
        &self,
        samples: &[f64],
        re: &mut Vec<f64>,
        im: &mut Vec<f64>,
        out: &mut Vec<f64>,
    ) {
        let size = self.twiddles.len() * 2;
        re.clear();
        let take = samples.len().min(size);
        re.extend_from_slice(&samples[..take]);
        re.resize(size, 0.0);
        im.clear();
        im.resize(size, 0.0);
        for &(a, b) in &self.bit_rev {
            re.swap(a, b);
        }
        let mut span = 2;
        while span <= size {
            let half = span / 2;
            let stride = size / span;
            for start in (0..size).step_by(span) {
                for offset in 0..half {
                    let (cos, sin) = self.twiddles[offset * stride];
                    let (a, b) = (start + offset, start + offset + half);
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
        out.clear();
        out.extend(
            re.iter()
                .zip(im.iter())
                .take(size / 2)
                .map(|(r, i)| r * r + i * i),
        );
    }

    #[allow(dead_code)]
    pub(crate) fn power(&self, samples: &[f64]) -> Vec<f64> {
        let size = self.twiddles.len() * 2;
        let mut re = Vec::with_capacity(size);
        let mut im = Vec::with_capacity(size);
        let mut out = Vec::with_capacity(size / 2);
        self.power_into(samples, &mut re, &mut im, &mut out);
        out
    }
}
