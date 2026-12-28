//! Tempo for the TTML Creator's beat grid: fitted from taps, or searched for
//! in the note onsets the app finds in the song's audio.

use std::f64::consts::PI;

pub const MIN_BPM: f64 = 30.0;
pub const MAX_BPM: f64 = 400.0;
pub const MINIMUM_TEMPO_MS: f64 = 5_000.0;
const MAXIMUM_ONSETS: usize = 4_096;
const TEMPO_WINDOW_MS: f64 = 12_000.0;
const COARSE_STEP: f64 = 0.1;
const FINE_STEP: f64 = 0.01;
const FASTEST_BEAT: f64 = 300.0;

fn round(value: f64) -> f64 {
    (value + 0.5).floor()
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Tap {
    pub at: f64,
    pub wall: f64,
    pub playing: bool,
}

impl Tap {
    fn time(&self) -> f64 {
        if self.playing { self.at } else { self.wall }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TapFit {
    pub bpm: f64,
    pub anchor_ms: Option<f64>,
    pub error_bpm: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Candidate {
    pub bpm: f64,
    pub offset_ms: f64,
    pub fitness: f64,
}

#[derive(Clone, Copy)]
struct Numbered {
    beat: f64,
    at: f64,
}

struct Line {
    period: f64,
    mean_beat: f64,
    mean_time: f64,
    spread: f64,
}

impl Line {
    fn error_at(&self, tap: Numbered) -> f64 {
        tap.at - self.mean_time - (tap.beat - self.mean_beat) * self.period
    }
}

fn fit_line(taps: &[Numbered]) -> Option<Line> {
    let count = taps.len() as f64;
    let mean_beat = taps.iter().map(|tap| tap.beat).sum::<f64>() / count;
    let mean_time = taps.iter().map(|tap| tap.at).sum::<f64>() / count;
    let mut spread = 0.0;
    let mut along = 0.0;
    for tap in taps {
        spread += (tap.beat - mean_beat).powi(2);
        along += (tap.beat - mean_beat) * (tap.at - mean_time);
    }
    if spread == 0.0 || along <= 0.0 {
        return None;
    }
    Some(Line {
        period: along / spread,
        mean_beat,
        mean_time,
        spread,
    })
}

pub fn fit_taps(taps: &[Tap]) -> Option<TapFit> {
    if taps.len() < 3 {
        return None;
    }
    let times: Vec<f64> = taps.iter().map(Tap::time).collect();
    let mut gaps: Vec<f64> = times
        .windows(2)
        .map(|pair| pair[1] - pair[0])
        .filter(|gap| (75.0..=4_000.0).contains(gap))
        .collect();
    if gaps.is_empty() {
        return None;
    }
    gaps.sort_by(f64::total_cmp);
    let middle = gaps.len() / 2;
    let usual = if gaps.len() % 2 == 1 {
        gaps[middle]
    } else {
        (gaps[middle - 1] + gaps[middle]) / 2.0
    };

    // Taps are numbered from the last one on the beat, so a skipped beat
    // moves the count on twice.
    let mut from = Numbered {
        beat: 0.0,
        at: times[0],
    };
    let mut numbered = vec![from];
    for &at in &times[1..] {
        let distance = (at - from.at) / usual;
        let step = round(distance);
        if step < 1.0 {
            continue;
        }
        let next = Numbered {
            beat: from.beat + step,
            at,
        };
        if next.beat > numbered.last().expect("not empty").beat {
            numbered.push(next);
        }
        if (distance - step).abs() < 0.3 {
            from = next;
        }
    }
    if numbered.len() < 3 {
        return None;
    }
    let rough = fit_line(&numbered)?;
    let in_time: Vec<Numbered> = numbered
        .iter()
        .copied()
        .filter(|&tap| rough.error_at(tap).abs() < rough.period / 4.0)
        .collect();
    let used = if in_time.len() >= 3 {
        in_time
    } else {
        numbered
    };
    let fit = fit_line(&used)?;
    let bpm = 60_000.0 / fit.period;
    if !bpm.is_finite() || !(MIN_BPM..=MAX_BPM).contains(&bpm) {
        return None;
    }
    let error: f64 = used.iter().map(|&tap| fit.error_at(tap).powi(2)).sum();
    Some(TapFit {
        bpm: round(bpm * 100.0) / 100.0,
        anchor_ms: taps[0]
            .playing
            .then(|| round(fit.mean_time + (round(fit.mean_beat) - fit.mean_beat) * fit.period)),
        error_bpm: (bpm / fit.period) * (error / ((used.len() as f64 - 2.0) * fit.spread)).sqrt(),
    })
}

#[derive(Clone, Copy)]
pub struct Onset {
    pub at: f64,
    pub strength: f64,
}

#[derive(Clone, Copy)]
struct Hit {
    at: f64,
    weight: f64,
}

struct Window {
    hits: Vec<Hit>,
    weight: f64,
    noise: f64,
}

#[derive(Clone, Copy)]
struct Fit {
    bpm: f64,
    offset_ms: f64,
    strength: f64,
    score: f64,
}

fn wrap(at: f64, period: f64) -> f64 {
    at - (at / period).floor() * period
}

fn tempo_windows(hits: &[Hit]) -> Vec<Window> {
    let mut groups: Vec<(i64, Vec<Hit>)> = Vec::new();
    for &hit in hits {
        let index = (hit.at / TEMPO_WINDOW_MS).floor() as i64;
        match groups.iter_mut().find(|(key, _)| *key == index) {
            Some((_, group)) => group.push(hit),
            None => groups.push((index, vec![hit])),
        }
    }
    let steady: Vec<Vec<Hit>> = groups
        .into_iter()
        .map(|(_, group)| group)
        .filter(|group| {
            group.len() >= 6 && group.last().expect("not empty").at - group[0].at >= 4_000.0
        })
        .collect();
    let groups = if steady.is_empty() {
        vec![hits.to_vec()]
    } else {
        steady
    };
    groups
        .into_iter()
        .map(|hits| Window {
            weight: hits.iter().map(|hit| hit.weight).sum(),
            noise: hits.iter().map(|hit| hit.weight.powi(2)).sum(),
            hits,
        })
        .collect()
}

pub fn find_tempos(onsets: &[Onset], hint: Option<TapFit>) -> Vec<Candidate> {
    let (Some(first), Some(last)) = (onsets.first(), onsets.last()) else {
        return Vec::new();
    };
    if onsets.len() < 8 || last.at - first.at < MINIMUM_TEMPO_MS {
        return Vec::new();
    }
    let chosen: Vec<Onset> = if onsets.len() > MAXIMUM_ONSETS {
        let mut strongest = onsets.to_vec();
        strongest.sort_by(|a, b| b.strength.total_cmp(&a.strength));
        strongest.truncate(MAXIMUM_ONSETS);
        strongest.sort_by(|a, b| a.at.total_cmp(&b.at));
        strongest
    } else {
        onsets.to_vec()
    };
    let weighted: Vec<Hit> = chosen
        .iter()
        .map(|onset| Hit {
            at: onset.at - first.at,
            weight: onset.strength.sqrt(),
        })
        .collect();
    let windows = tempo_windows(&weighted);
    let weight: f64 = windows.iter().map(|window| window.weight).sum();
    let noise: f64 = windows.iter().map(|window| window.noise).sum();
    let max_power = windows
        .iter()
        .map(|window| window.weight.powi(2))
        .sum::<f64>()
        - noise;
    let random_variation = windows
        .iter()
        .map(|window| window.noise.powi(2))
        .sum::<f64>()
        .sqrt();

    // A song can keep its tempo across edits, recording gaps or a change of
    // phase, so the coherence of short windows is summed, less the energy
    // unrelated onsets would give.
    let measure = |bpm: f64| -> Fit {
        let period = 60_000.0 / bpm;
        let turn = 2.0 * PI / period;
        let (mut real, mut imaginary) = (0.0, 0.0);
        let (mut power, mut harmonic_power) = (0.0, 0.0);
        let (mut best_power, mut best_phase) = (0.0, 0.0);
        for window in &windows {
            let (mut x_sum, mut y_sum, mut harmonic_x, mut harmonic_y) = (0.0, 0.0, 0.0, 0.0);
            for hit in &window.hits {
                let (y, x) = (hit.at * turn).sin_cos();
                x_sum += hit.weight * x;
                y_sum += hit.weight * y;
                harmonic_x += hit.weight * (x * x - y * y);
                harmonic_y += hit.weight * (2.0 * x * y);
            }
            let window_power = x_sum * x_sum + y_sum * y_sum;
            if window_power - window.noise > best_power {
                best_power = window_power - window.noise;
                best_phase = y_sum.atan2(x_sum);
            }
            power += window_power;
            harmonic_power += harmonic_x * harmonic_x + harmonic_y * harmonic_y;
            real += x_sum;
            imaginary += y_sum;
        }
        let global = real.hypot(imaginary) / weight;
        let strength = ((power - noise).max(0.0) / max_power).sqrt();
        let harmony = ((harmonic_power - noise).max(0.0) / max_power).sqrt();
        // Common beat rates win slightly when half and double tempos fit
        // equally well.
        let prior = if hint.is_some() {
            1.0
        } else {
            1.0 / (1.0 + 0.45 * (bpm / 120.0).log2().powi(2))
        };
        let phase = if global >= strength * 0.8 {
            imaginary.atan2(real)
        } else {
            best_phase
        };
        Fit {
            bpm,
            offset_ms: wrap(first.at + phase / turn, period),
            strength,
            score: (0.75 * strength + 0.25 * global + 0.35 * harmony) * prior,
        }
    };

    let tolerance = hint.map_or(0.0, |hint| {
        (hint.bpm * 0.02).min((3.0 * hint.error_bpm).max(0.5))
    });
    let minimum = hint.map_or(MIN_BPM, |hint| MIN_BPM.max(hint.bpm - tolerance));
    let maximum = hint.map_or(MAX_BPM, |hint| MAX_BPM.min(hint.bpm + tolerance));
    if !minimum.is_finite() || !maximum.is_finite() || maximum < minimum {
        return Vec::new();
    }

    let coarse_count = if maximum > minimum {
        ((maximum - minimum) / COARSE_STEP).ceil() as usize
    } else {
        0
    };
    let mut coarse = Vec::with_capacity(coarse_count + 1);
    let step_turn = 2.0 * PI * COARSE_STEP / 60_000.0;
    let min_turn = 2.0 * PI * minimum / 60_000.0;
    struct Phasor {
        x: f64,
        y: f64,
        dx: f64,
        dy: f64,
        w: f64,
    }
    let mut phasors: Vec<Vec<Phasor>> = windows
        .iter()
        .map(|window| {
            window
                .hits
                .iter()
                .map(|hit| {
                    let (y, x) = (hit.at * min_turn).sin_cos();
                    let (dy, dx) = (hit.at * step_turn).sin_cos();
                    Phasor {
                        x,
                        y,
                        dx,
                        dy,
                        w: hit.weight,
                    }
                })
                .collect()
        })
        .collect();
    let mut bpm = minimum;
    let mut step_index = 0usize;
    while bpm < maximum {
        let period = 60_000.0 / bpm;
        let turn = 2.0 * PI / period;
        let resync = step_index > 0 && step_index.is_multiple_of(64);
        let (mut real, mut imaginary) = (0.0, 0.0);
        let (mut power, mut harmonic_power) = (0.0, 0.0);
        let (mut best_power, mut best_phase) = (0.0, 0.0);
        for (window, group) in windows.iter().zip(phasors.iter_mut()) {
            let (mut x_sum, mut y_sum, mut harmonic_x, mut harmonic_y) = (0.0, 0.0, 0.0, 0.0);
            for (hit, entry) in window.hits.iter().zip(group.iter_mut()) {
                if resync {
                    let (y, x) = (hit.at * turn).sin_cos();
                    entry.x = x;
                    entry.y = y;
                }
                let Phasor { x, y, dx, dy, w } = *entry;
                x_sum += w * x;
                y_sum += w * y;
                harmonic_x += w * (x * x - y * y);
                harmonic_y += w * (2.0 * x * y);
                entry.x = x * dx - y * dy;
                entry.y = y * dx + x * dy;
            }
            let window_power = x_sum * x_sum + y_sum * y_sum;
            if window_power - window.noise > best_power {
                best_power = window_power - window.noise;
                best_phase = y_sum.atan2(x_sum);
            }
            power += window_power;
            harmonic_power += harmonic_x * harmonic_x + harmonic_y * harmonic_y;
            real += x_sum;
            imaginary += y_sum;
        }
        let global = real.hypot(imaginary) / weight;
        let strength = ((power - noise).max(0.0) / max_power).sqrt();
        let harmony = ((harmonic_power - noise).max(0.0) / max_power).sqrt();
        let prior = if hint.is_some() {
            1.0
        } else {
            1.0 / (1.0 + 0.45 * (bpm / 120.0).log2().powi(2))
        };
        let phase = if global >= strength * 0.8 {
            imaginary.atan2(real)
        } else {
            best_phase
        };
        coarse.push(Fit {
            bpm,
            offset_ms: wrap(first.at + phase / turn, period),
            strength,
            score: (0.75 * strength + 0.25 * global + 0.35 * harmony) * prior,
        });
        bpm += COARSE_STEP;
        step_index += 1;
    }
    coarse.push(measure(maximum));
    let mut peaks: Vec<Fit> = (0..coarse.len())
        .filter(|&index| {
            let score = coarse[index].score;
            let before = index.checked_sub(1).map_or(0.0, |at| coarse[at].score);
            let after = coarse.get(index + 1).map_or(0.0, |fit| fit.score);
            score >= before && score >= after
        })
        .map(|index| coarse[index])
        .collect();
    peaks.sort_by(|a, b| b.score.total_cmp(&a.score));
    // Short clips with few hits need a stronger signal to rule out chance.
    let minimum_strength = (if hint.is_some() { 0.1_f64 } else { 0.16 })
        .max(((if hint.is_some() { 2.0 } else { 3.0 }) * random_variation / max_power).sqrt());
    let refine = |point: Fit| -> Fit {
        let mut best = point;
        let mut delta = -COARSE_STEP;
        while delta <= COARSE_STEP {
            let bpm = round((point.bpm + delta) * 100.0) / 100.0;
            if (minimum..=maximum).contains(&bpm) {
                let candidate = measure(bpm);
                if candidate.score > best.score {
                    best = candidate;
                }
            }
            delta += FINE_STEP;
        }
        best
    };
    let mut refined: Vec<Fit> = peaks.iter().take(16).map(|&point| refine(point)).collect();
    refined.sort_by(|a, b| b.score.total_cmp(&a.score));

    let Some(best) = refined
        .iter()
        .find(|fit| fit.strength >= minimum_strength)
        .map(|fit| fit.score)
        .filter(|&score| score != 0.0)
    else {
        return Vec::new();
    };
    let mut result: Vec<Candidate> = Vec::new();
    for fit in &refined {
        if fit.strength < minimum_strength || fit.score < best * 0.55 {
            continue;
        }
        let bpm = round(fit.bpm * 100.0) / 100.0;
        if result
            .iter()
            .any(|candidate| (candidate.bpm - bpm).abs() < 0.5)
        {
            continue;
        }
        let mut offset_ms = fit.offset_ms;
        if let Some(anchor) = hint.and_then(|hint| hint.anchor_ms) {
            let period = 60_000.0 / bpm;
            let nudge = offset_ms - anchor;
            let near = nudge - round(nudge / period) * period;
            offset_ms = anchor + if near.abs() < period / 4.0 { near } else { 0.0 };
        }
        result.push(Candidate {
            bpm,
            offset_ms: round(offset_ms),
            fitness: fit.score / best,
        });
        if result.len() >= if hint.is_some() { 1 } else { 5 } {
            break;
        }
    }
    // Hits this fast are nearly always parts of a beat, so count half as many.
    if hint.is_none()
        && let Some(fast) = result.first().cloned()
        && fast.bpm > FASTEST_BEAT
    {
        let mut half = refine(measure(fast.bpm / 2.0));
        if half.strength < minimum_strength {
            half.bpm = fast.bpm / 2.0;
            half.offset_ms = fast.offset_ms;
        }
        let subdivides = |bpm: f64| {
            let ratio = bpm.max(half.bpm) / bpm.min(half.bpm);
            [1.0, 2.0, 3.0, 4.0]
                .iter()
                .any(|part| (ratio / part - 1.0).abs() <= 0.02)
        };
        result.retain(|candidate| !subdivides(candidate.bpm));
        result.insert(
            0,
            Candidate {
                bpm: round(half.bpm * 100.0) / 100.0,
                offset_ms: round(half.offset_ms),
                fitness: 1.0,
            },
        );
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fits_steady_taps() {
        let taps: Vec<Tap> = (0..8)
            .map(|index| Tap {
                at: 1_000.0 + index as f64 * 500.0,
                wall: index as f64 * 500.0,
                playing: true,
            })
            .collect();
        let fit = fit_taps(&taps).unwrap();
        assert_eq!(fit.bpm, 120.0);
        assert_eq!(fit.anchor_ms, Some(3_000.0));
    }

    #[test]
    fn counts_very_fast_hits_as_half_beats() {
        let onsets: Vec<Onset> = (0..200)
            .map(|index| Onset {
                at: 250.0 + index as f64 * 60_000.0 / 340.0,
                strength: if index % 2 == 0 { 1.0 } else { 0.9 },
            })
            .collect();
        let found = find_tempos(&onsets, None);
        assert!((found[0].bpm - 170.0).abs() < 0.5, "{found:?}");
        assert!(found.iter().all(|each| each.bpm <= 300.0), "{found:?}");
    }

    #[test]
    fn finds_the_tempo_of_steady_onsets() {
        let onsets: Vec<Onset> = (0..60)
            .map(|index| Onset {
                at: 250.0 + index as f64 * 500.0,
                strength: 1.0,
            })
            .collect();
        let found = find_tempos(&onsets, None);
        assert!((found[0].bpm - 120.0).abs() < 0.05, "{}", found[0].bpm);
    }

    #[test]
    fn needs_a_few_seconds_of_onsets() {
        let onsets: Vec<Onset> = (0..10)
            .map(|index| Onset {
                at: index as f64 * 100.0,
                strength: 1.0,
            })
            .collect();
        assert!(find_tempos(&onsets, None).is_empty());
    }
}
