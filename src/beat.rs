//! Note onsets in a song's audio, for the TTML Creator's tempo search.
//! The tempo itself is fitted in the Creator from these.

/// Longest stretch of a song read for onsets.
pub const LONGEST_SECONDS: usize = 10 * 60;

/// One rise in level: when, in milliseconds, and how strong.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Onset {
    pub at: f64,
    pub strength: f64,
}

/// Finds onsets as peaks in the rise of bass, mid and treble levels, read in
/// blocks of 10 ms, as Lyssna Lyrics does in the browser.
pub fn onsets(mono: &[f32], sample_rate: u32) -> Vec<Onset> {
    let rate = f64::from(sample_rate.max(1));
    let block_frames = ((rate / 100.0).round() as usize).max(1);
    let bass_rate = (1.0 - (-2.0 * std::f64::consts::PI * 180.0 / rate).exp()) as f32;
    let mid_rate = (1.0 - (-2.0 * std::f64::consts::PI * 1_500.0 / rate).exp()) as f32;
    let length = mono.len().min(LONGEST_SECONDS * sample_rate as usize);
    let mut found: Vec<Onset> = Vec::new();
    let (mut bass, mut mid) = (0f32, 0f32);
    let (mut bass_energy, mut mid_energy, mut treble_energy) = (0f64, 0f64, 0f64);
    let mut count = 0usize;
    let mut previous_levels: Option<[f64; 3]> = None;
    let (mut previous_flux, mut earlier_flux, mut baseline) = (0f64, 0f64, 0f64);
    let mut warmup = 3;
    for (index, &sample) in mono[..length].iter().enumerate() {
        bass += (sample - bass) * bass_rate;
        mid += (sample - mid) * mid_rate;
        bass_energy += f64::from(bass * bass);
        mid_energy += f64::from((mid - bass).powi(2));
        treble_energy += f64::from((sample - mid).powi(2));
        count += 1;
        if count < block_frames {
            continue;
        }
        let scale = |energy: f64| (80.0 * (energy / count as f64).sqrt()).ln_1p();
        let levels = [scale(bass_energy), scale(mid_energy), scale(treble_energy)];
        let flux = previous_levels.map_or(0.0, |before| {
            3.0 * (levels[0] - before[0]).max(0.0)
                + 1.5 * (levels[1] - before[1]).max(0.0)
                + (levels[2] - before[2]).max(0.0)
        });
        if warmup > 0 {
            warmup -= 1;
        } else if previous_flux > earlier_flux
            && previous_flux >= flux
            && previous_flux > (baseline * 1.6).max(0.025)
        {
            let curvature = earlier_flux - 2.0 * previous_flux + flux;
            let interpolation = if curvature < 0.0 {
                0.5 * (earlier_flux - flux) / curvature
            } else {
                0.0
            };
            let next_frame = (index + 1) as f64;
            let at = (next_frame + (interpolation - 1.5) * block_frames as f64) / rate * 1000.0;
            match found.last_mut() {
                Some(last) if at - last.at < 45.0 => {
                    if previous_flux > last.strength {
                        *last = Onset {
                            at,
                            strength: previous_flux,
                        };
                    }
                }
                _ => found.push(Onset {
                    at,
                    strength: previous_flux,
                }),
            }
        }
        baseline += (flux - baseline) * 0.06;
        earlier_flux = previous_flux;
        previous_flux = flux;
        previous_levels = Some(levels);
        count = 0;
        bass_energy = 0.0;
        mid_energy = 0.0;
        treble_energy = 0.0;
    }
    found
}

/// How much of the audio was read, in milliseconds.
pub fn read_ms(mono: &[f32], sample_rate: u32) -> u64 {
    let length = mono.len().min(LONGEST_SECONDS * sample_rate as usize);
    (length as f64 / f64::from(sample_rate.max(1)) * 1000.0).round() as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    fn clicks(bpm: f64, seconds: f64, rate: u32) -> Vec<f32> {
        let mut audio = vec![0f32; (seconds * f64::from(rate)) as usize];
        let period = (60.0 / bpm * f64::from(rate)) as usize;
        for beat in (period..audio.len()).step_by(period) {
            for (offset, sample) in audio[beat..].iter_mut().take(400).enumerate() {
                *sample = 0.8 * (offset as f32 * 0.3).sin() * (1.0 - offset as f32 / 400.0);
            }
        }
        audio
    }

    #[test]
    fn finds_an_onset_at_each_click() {
        let rate = 44_100;
        let found = onsets(&clicks(120.0, 6.0, rate), rate);
        assert!(found.len() >= 10, "{} onsets", found.len());
        for pair in found.windows(2) {
            let gap = pair[1].at - pair[0].at;
            assert!((gap - 500.0).abs() < 30.0, "gap {gap}");
        }
    }

    #[test]
    fn silence_has_no_onsets() {
        assert!(onsets(&vec![0.0; 44_100 * 3], 44_100).is_empty());
        assert_eq!(read_ms(&vec![0.0; 44_100 * 3], 44_100), 3_000);
    }
}
