//! A song recorded from Spotify Soloist's own audio while it plays, kept in
//! memory only, placed by song time, as 32-bit float stereo.
use std::collections::VecDeque;
use std::ops::Range;
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock, RwLockReadGuard};

pub(crate) const SAMPLE_RATE: u32 = librespot_playback::SAMPLE_RATE;
const CHANNELS: usize = 2;
// Gaps this short between recorded stretches are timing jitter, not missing audio.
const JOIN_FRAMES: usize = SAMPLE_RATE as usize / 100;
const KEPT_SONGS: usize = 3;

static KEPT: Mutex<VecDeque<Arc<Recording>>> = Mutex::new(VecDeque::new());

/// The song's recording so far, or a new one; only the last few songs stay.
pub(crate) fn kept(uri: &str, duration_ms: f64) -> Arc<Recording> {
    let mut kept = KEPT
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let recording = match kept.iter().position(|recording| recording.uri == uri) {
        Some(at) => kept.remove(at).expect("position is in range"),
        None => Arc::new(Recording::new(uri.to_owned(), duration_ms)),
    };
    kept.push_front(recording.clone());
    kept.truncate(KEPT_SONGS);
    recording
}

pub(crate) struct Recording {
    pub(crate) uri: String,
    samples: RwLock<Vec<f32>>,
    covered: Mutex<Vec<Range<usize>>>,
    revision: AtomicU64,
    generation: AtomicU64,
    shift_ms: AtomicI64,
    shown_shift_ms: AtomicI64,
    intro_ms: AtomicU64,
}

impl Recording {
    pub(crate) fn new(uri: String, duration_ms: f64) -> Self {
        let frames = frame_at(duration_ms.max(0.0));
        Self {
            uri,
            samples: RwLock::new(vec![0.0; frames * CHANNELS]),
            covered: Mutex::new(Vec::new()),
            revision: AtomicU64::new(0),
            generation: AtomicU64::new(0),
            shift_ms: AtomicI64::new(0),
            shown_shift_ms: AtomicI64::new(0),
            intro_ms: AtomicU64::new(0),
        }
    }

    pub(crate) fn samples(&self) -> RwLockReadGuard<'_, Vec<f32>> {
        self.samples
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Writes interleaved stereo starting at song frame `first`; whatever
    /// falls outside the song is dropped.
    pub(crate) fn write(&self, first: i64, stereo: &[f32]) {
        let count = stereo.len() / CHANNELS;
        let mut samples = self
            .samples
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let total = samples.len() / CHANNELS;
        let start = first.max(0) as usize;
        let end = (first + count as i64).clamp(0, total as i64) as usize;
        if end <= start {
            return;
        }
        let skip = (start as i64 - first) as usize;
        samples[start * CHANNELS..end * CHANNELS]
            .copy_from_slice(&stereo[skip * CHANNELS..(skip + end - start) * CHANNELS]);
        drop(samples);
        if let Ok(mut covered) = self.covered.lock() {
            merge(&mut covered, start..end);
        }
        self.revision.fetch_add(1, Ordering::Release);
    }

    /// Writes only the frames not recorded yet, so audio already in place
    /// stays exactly where it is.
    pub(crate) fn fill(&self, first: i64, stereo: &[f32]) {
        for gap in self.gaps(first, stereo) {
            let skip = (gap.start as i64 - first) as usize * CHANNELS;
            let take = (gap.end - gap.start) * CHANNELS;
            self.write(gap.start as i64, &stereo[skip..skip + take]);
        }
    }

    /// Like [`Self::fill`], but stays unrecorded so later audio replaces
    /// it: the fade at either end of a stretch.
    pub(crate) fn fill_soft(&self, first: i64, stereo: &[f32]) {
        let gaps = self.gaps(first, stereo);
        if gaps.is_empty() {
            return;
        }
        let mut samples = self
            .samples
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let total = samples.len() / CHANNELS;
        for gap in gaps {
            let end = gap.end.min(total);
            if end <= gap.start {
                continue;
            }
            let skip = (gap.start as i64 - first) as usize * CHANNELS;
            samples[gap.start * CHANNELS..end * CHANNELS]
                .copy_from_slice(&stereo[skip..skip + (end - gap.start) * CHANNELS]);
        }
        drop(samples);
        self.revision.fetch_add(1, Ordering::Release);
    }

    fn gaps(&self, first: i64, stereo: &[f32]) -> Vec<Range<usize>> {
        let end = first + (stereo.len() / CHANNELS) as i64;
        let Ok(covered) = self.covered.lock() else {
            return Vec::new();
        };
        let mut gaps = Vec::new();
        let mut from = first.max(0) as usize;
        let to = end.max(0) as usize;
        for range in covered.iter() {
            if range.end <= from {
                continue;
            }
            if range.start >= to {
                break;
            }
            if range.start > from {
                gaps.push(from..range.start);
            }
            from = from.max(range.end);
        }
        if from < to {
            gaps.push(from..to);
        }
        gaps
    }

    pub(crate) fn covered_ranges(&self) -> Vec<Range<usize>> {
        self.covered
            .lock()
            .map(|covered| covered.clone())
            .unwrap_or_default()
    }

    #[cfg(test)]
    pub(crate) fn covered_frames(&self, frames: &Range<usize>) -> usize {
        self.covered.lock().map_or(0, |covered| {
            covered
                .iter()
                .map(|range| {
                    range
                        .end
                        .min(frames.end)
                        .saturating_sub(range.start.max(frames.start))
                })
                .sum()
        })
    }

    /// Where the song's sound starts, when it opens in silence.
    pub(crate) fn intro_ms(&self) -> Option<f64> {
        Some(f64::from_bits(self.intro_ms.load(Ordering::Acquire))).filter(|intro| *intro > 0.0)
    }

    pub(crate) fn set_intro_ms(&self, intro: f64) {
        self.intro_ms.store(intro.to_bits(), Ordering::Release);
    }

    pub(crate) fn duration_ms(&self) -> f64 {
        ms_at(self.samples().len() / CHANNELS)
    }

    pub(crate) fn revision(&self) -> u64 {
        self.revision.load(Ordering::Acquire)
    }

    /// Forgets everything recorded, so the song can be recorded again in one pass.
    pub(crate) fn reset(&self) {
        self.samples
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .fill(0.0);
        if let Ok(mut covered) = self.covered.lock() {
            covered.clear();
        }
        self.shift_ms.store(0, Ordering::Release);
        self.shown_shift_ms.store(0, Ordering::Release);
        self.generation.fetch_add(1, Ordering::AcqRel);
        self.revision.fetch_add(1, Ordering::Release);
    }

    /// What is recorded now, to put back with [`Self::restore`].
    pub(crate) fn snapshot(&self) -> Snapshot {
        Snapshot {
            samples: self.samples().clone(),
            covered: self.covered_ranges(),
            shift_ms: self.shift_ms(),
        }
    }

    pub(crate) fn restore(&self, snapshot: Snapshot) {
        *self
            .samples
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = snapshot.samples;
        if let Ok(mut covered) = self.covered.lock() {
            *covered = snapshot.covered;
        }
        self.shift_ms.store(snapshot.shift_ms, Ordering::Release);
        self.shown_shift_ms
            .store(snapshot.shift_ms, Ordering::Release);
        self.generation.fetch_add(1, Ordering::AcqRel);
        self.revision.fetch_add(1, Ordering::Release);
    }

    pub(crate) fn generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }

    /// How far the recorded audio playing now sits from Soloist's reported
    /// position, in song milliseconds.
    pub(crate) fn shift_ms(&self) -> i64 {
        self.shift_ms.load(Ordering::Acquire)
    }

    /// The creator reads the shift live while playing; a change only
    /// counts as new when it moves the playhead visibly.
    pub(crate) fn set_shift_ms(&self, shift: i64) {
        self.shift_ms.store(shift, Ordering::Release);
        let shown = self.shown_shift_ms.load(Ordering::Acquire);
        if (shown - shift).abs() >= 5 {
            self.shown_shift_ms.store(shift, Ordering::Release);
            self.revision.fetch_add(1, Ordering::Release);
        }
    }

    /// Recorded stretches in song milliseconds.
    pub(crate) fn covered_ms(&self) -> Vec<[f64; 2]> {
        self.covered
            .lock()
            .map(|covered| {
                covered
                    .iter()
                    .map(|range| [ms_at(range.start), ms_at(range.end)])
                    .collect()
            })
            .unwrap_or_default()
    }
}

pub(crate) struct Snapshot {
    samples: Vec<f32>,
    covered: Vec<Range<usize>>,
    shift_ms: i64,
}

pub(crate) fn frame_at(ms: f64) -> usize {
    (ms / 1000.0 * f64::from(SAMPLE_RATE)).round() as usize
}

fn ms_at(frame: usize) -> f64 {
    frame as f64 * 1000.0 / f64::from(SAMPLE_RATE)
}

fn merge(covered: &mut Vec<Range<usize>>, mut added: Range<usize>) {
    covered.retain(|range| {
        let touches =
            range.start <= added.end + JOIN_FRAMES && added.start <= range.end + JOIN_FRAMES;
        if touches {
            added = added.start.min(range.start)..added.end.max(range.end);
        }
        !touches
    });
    let at = covered.partition_point(|range| range.start < added.start);
    covered.insert(at, added);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_land_at_their_song_time_and_join_up() {
        let recording = Recording::new("spotify:track:x".into(), 1000.0);
        let second = SAMPLE_RATE as i64;
        recording.write(second / 10, &[0.5; 2 * 441]);
        recording.write(second / 10 + 441, &[0.25; 2 * 441]);
        let samples = recording.samples();
        assert_eq!(samples[(second as usize / 10) * 2], 0.5);
        assert_eq!(samples[(second as usize / 10 + 441) * 2], 0.25);
        drop(samples);
        assert_eq!(recording.covered_ms(), vec![[100.0, 120.0]]);
    }

    #[test]
    fn audio_outside_the_song_is_dropped() {
        let recording = Recording::new("spotify:track:x".into(), 100.0);
        recording.write(-100, &[1.0; 400]);
        recording.write(4400, &[1.0; 400]);
        let samples = recording.samples();
        assert!(samples[..200].iter().all(|&sample| sample == 1.0));
        assert_eq!(samples[samples.len() - 1], 1.0);
        drop(samples);
        let covered = recording.covered_ms();
        assert_eq!(covered.len(), 2);
        assert_eq!(covered[0][0], 0.0);
    }

    #[test]
    fn only_the_last_three_songs_are_kept() {
        let first = kept("spotify:track:keep-a", 100.0);
        first.write(0, &[1.0; 2]);
        for song in ["b", "c"] {
            kept(&format!("spotify:track:keep-{song}"), 100.0);
        }
        assert!(Arc::ptr_eq(&first, &kept("spotify:track:keep-a", 100.0)));
        for song in ["d", "e", "f"] {
            kept(&format!("spotify:track:keep-{song}"), 100.0);
        }
        assert!(!Arc::ptr_eq(&first, &kept("spotify:track:keep-a", 100.0)));
    }

    #[test]
    fn filling_leaves_recorded_audio_alone() {
        let recording = Recording::new("spotify:track:x".into(), 1000.0);
        recording.write(100, &[0.5; 2 * 100]);
        recording.fill(50, &[0.25; 2 * 200]);
        let samples = recording.samples();
        assert_eq!(samples[50 * 2], 0.25);
        assert_eq!(samples[150 * 2], 0.5);
        assert_eq!(samples[220 * 2], 0.25);
        drop(samples);
        assert_eq!(recording.covered_frames(&(0..1000)), 200);
        assert_eq!(recording.covered_frames(&(120..160)), 40);
    }

    #[test]
    fn nearby_stretches_merge_and_distant_ones_stay_apart() {
        let mut covered = vec![0..100, 10_000..10_100];
        merge(&mut covered, 150..300);
        assert_eq!(covered, vec![0..300, 10_000..10_100]);
        merge(&mut covered, 5000..5100);
        assert_eq!(covered, vec![0..300, 5000..5100, 10_000..10_100]);
    }

    #[test]
    fn a_restored_snapshot_brings_back_what_was_recorded() {
        let recording = Recording::new("spotify:track:x".into(), 1000.0);
        recording.write(100, &[0.5; 200]);
        let before = recording.snapshot();
        recording.reset();
        recording.write(300, &[0.25; 50]);
        recording.restore(before);
        assert_eq!(recording.covered_frames(&(0..1000)), 100);
        assert_eq!(recording.samples()[200], 0.5);
        assert_eq!(recording.samples()[600], 0.0);
    }
}
