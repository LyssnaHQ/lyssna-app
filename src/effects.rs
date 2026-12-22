//! Seasonal sounds the page renders and Lyssna plays. The web view's own audio
//! belongs to another process, which misses the chosen output and recorders
//! that capture Lyssna.
use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicBool, AtomicU32, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use rodio::Source;

use crate::audio_output::{OutputChoice, OutputStream};

const CHANNELS: u16 = 2;
const SAMPLE_RATE: u32 = 44_100;
/// How far the gain moves to its target per sample: about 15 ms in all.
const GLIDE: f32 = 0.0015;
/// Closes the output once nothing has been asked of it for this long.
const IDLE: Duration = Duration::from_secs(30);

/// Sounds that share a volume and stop together.
#[derive(Default)]
struct Group {
    level: AtomicU32,
    stopped: AtomicBool,
}

struct Effect {
    samples: Vec<f32>,
    next: usize,
    wait: usize,
    gain: f32,
    group: Arc<Group>,
}

impl Effect {
    /// `delay_ms` below zero means late: that much of the start is skipped.
    fn new(samples: Vec<f32>, delay_ms: f64, group: Arc<Group>) -> Self {
        let offset =
            (delay_ms.abs() / 1000.0 * f64::from(SAMPLE_RATE)) as usize * CHANNELS as usize;
        let (wait, next) = if delay_ms < 0.0 {
            (0, offset)
        } else {
            (offset, 0)
        };
        Self {
            samples,
            next,
            wait,
            gain: 0.0,
            group,
        }
    }
}

impl Iterator for Effect {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        let stopped = self.group.stopped.load(Ordering::Relaxed);
        if stopped && (self.wait > 0 || self.gain < 0.001) {
            return None;
        }
        if self.wait > 0 {
            self.wait -= 1;
            return Some(0.0);
        }
        let sample = *self.samples.get(self.next)?;
        self.next += 1;
        let level = if stopped {
            0.0
        } else {
            f32::from_bits(self.group.level.load(Ordering::Relaxed))
        };
        self.gain += (level - self.gain) * GLIDE;
        Some(sample * self.gain)
    }
}

impl Source for Effect {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> u16 {
        CHANNELS
    }
    fn sample_rate(&self) -> u32 {
        SAMPLE_RATE
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
}

#[derive(Default)]
pub(crate) struct Effects {
    groups: Mutex<HashMap<u32, Arc<Group>>>,
    sender: Mutex<Option<mpsc::Sender<Effect>>>,
}

impl Effects {
    /// Plays interleaved 44.1 kHz stereo when the clock reads `at_ms`.
    pub(crate) fn play(&self, output: OutputChoice, id: u32, samples: Vec<f32>, at_ms: f64) {
        let group = self.group(id);
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(at_ms, |now| now.as_secs_f64() * 1000.0);
        let mut effect = Effect::new(samples, (at_ms - now).min(60_000.0), group);
        let mut sender = self.sender.lock().unwrap_or_else(PoisonError::into_inner);
        // The thread ends when idle, so the first send can find it gone.
        for _ in 0..2 {
            let queue = sender.get_or_insert_with(|| {
                let (sender, effects) = mpsc::channel();
                let output = output.clone();
                thread::spawn(move || run(output, effects));
                sender
            });
            match queue.send(effect) {
                Ok(()) => return,
                Err(mpsc::SendError(unsent)) => {
                    effect = unsent;
                    *sender = None;
                }
            }
        }
    }
    pub(crate) fn set_level(&self, id: u32, level: f32) {
        let level = if level.is_finite() {
            level.clamp(0.0, 1.0)
        } else {
            0.0
        };
        self.group(id)
            .level
            .store(level.to_bits(), Ordering::Relaxed);
    }
    /// Fades the group out and forgets it.
    pub(crate) fn stop(&self, id: u32) {
        let group = self
            .groups
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&id);
        if let Some(group) = group {
            group.stopped.store(true, Ordering::Relaxed);
        }
    }
    fn group(&self, id: u32) -> Arc<Group> {
        self.groups
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .entry(id)
            .or_default()
            .clone()
    }
}

fn run(output: OutputChoice, effects: mpsc::Receiver<Effect>) {
    let mut stream: Option<(OutputStream, u64)> = None;
    while let Ok(effect) = effects.recv_timeout(IDLE) {
        let applied = stream.as_ref().map(|(_, revision)| *revision);
        match output.open(applied) {
            Ok(Some(opened)) => {
                stream = Some(opened);
                #[cfg(windows)]
                let _ = crate::audio::configure_session_identity();
            }
            Ok(None) => {}
            Err(error) => {
                log::warn!("Seasonal sound output unavailable: {error}");
                continue;
            }
        }
        if let Some((opened, _)) = &stream {
            opened.mixer().add(effect);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn group(level: f32) -> Arc<Group> {
        let group = Group::default();
        group.level.store(level.to_bits(), Ordering::Relaxed);
        Arc::new(group)
    }

    #[test]
    fn a_sound_waits_for_its_time_or_skips_what_it_missed() {
        let early = Effect::new(vec![1.0; 20_000], 10.0, group(1.0));
        assert_eq!(early.take_while(|sample| *sample == 0.0).count(), 882);
        let late = Effect::new(vec![1.0; 20_000], -10.0, group(1.0));
        assert_eq!(late.count(), 20_000 - 882);
    }

    #[test]
    #[ignore = "plays silence on the real audio output"]
    fn the_output_plays_a_sound_to_its_end() {
        let effects = Effects::default();
        let group = effects.group(1);
        effects.play(OutputChoice::default(), 1, vec![1.0; 17_640], 0.0);
        thread::sleep(Duration::from_millis(50));
        effects.play(OutputChoice::default(), 1, vec![1.0; 17_640], f64::MAX);
        thread::sleep(Duration::from_millis(1500));
        // Held here, in the map and by the sound still waiting its turn.
        assert_eq!(Arc::strong_count(&group), 3);
        effects.stop(1);
        thread::sleep(Duration::from_millis(500));
        assert_eq!(Arc::strong_count(&group), 1);
    }

    #[test]
    fn a_group_follows_its_level_and_fades_when_stopped() {
        let effects = Effects::default();
        effects.set_level(7, 0.5);
        let mut effect = Effect::new(vec![1.0; 200_000], 0.0, effects.group(7));
        assert!((effect.nth(20_000).unwrap() - 0.5).abs() < 0.001);
        effects.stop(7);
        let tail: Vec<f32> = effect.collect();
        assert!(tail[0] > 0.49 && *tail.last().unwrap() < 0.01);
        assert!(tail.len() < 10_000);
    }
}
