//! Records the song Spotify Soloist is playing, straight from its own audio
//! session, into an in-memory [`Recording`] placed by song time.
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::recording::{Recording, SAMPLE_RATE, frame_at};

use crate::soloist_link::State;

const SEEK_SETTLING_MS: f64 = 160.0;
// A pause or seek is reported a little after the audio changed; audio this
// recent waits so the report can still cut it.
const PAUSE_BUFFER_MS: f64 = 400.0;
const ORIGIN_SAMPLES: usize = 5;
const JUMP_MS: f64 = 100.0;
// Soloist's reports say where a seek or resume lands, not when its audio
// does, so each stretch over audio already recorded is placed by matching
// its loudness against that audio instead.
const ALIGN_MS: f64 = 2000.0;
const SEARCH_MS: f64 = 1000.0;
const BIN_FRAMES: usize = SAMPLE_RATE as usize / 1000;
const MIN_MATCH: f32 = 0.6;

#[derive(Clone, PartialEq)]
struct Report {
    uri: Option<String>,
    playing: bool,
    position_ms: f64,
    measured_at: f64,
    volume: Option<u8>,
}

impl Report {
    fn position_at(&self, unix_ms: f64) -> f64 {
        if self.playing {
            self.position_ms + (unix_ms - self.measured_at)
        } else {
            self.position_ms
        }
    }

    fn continues(&self, previous: &Report) -> bool {
        self.uri == previous.uri
            && self.playing == previous.playing
            && (self.position_ms - previous.position_at(self.measured_at)).abs() <= JUMP_MS
    }
}

static REPORT: Mutex<Option<Report>> = Mutex::new(None);
static TARGET: Mutex<Option<Arc<Recording>>> = Mutex::new(None);
static RUNNING: AtomicBool = AtomicBool::new(false);

pub(crate) fn observe(state: &State) {
    let report = Report {
        uri: state.track.as_ref().map(|track| track.uri.clone()),
        playing: state.playing && state.active,
        position_ms: state.position_ms as f64,
        measured_at: state.measured_at as f64,
        volume: state.volume,
    };
    if let Ok(mut slot) = REPORT.lock() {
        *slot = Some(report);
    }
}

pub(crate) fn record(target: Option<Arc<Recording>>) {
    let wanted = target.is_some();
    if let Ok(mut slot) = TARGET.lock() {
        *slot = target;
    }
    if wanted {
        spawn();
    }
}

pub(crate) fn stop(recording: &Arc<Recording>) {
    if let Ok(mut slot) = TARGET.lock()
        && slot
            .as_ref()
            .is_some_and(|target| Arc::ptr_eq(target, recording))
    {
        *slot = None;
    }
}

fn target() -> Option<Arc<Recording>> {
    TARGET.lock().ok().and_then(|slot| slot.clone())
}

fn report() -> Option<Report> {
    REPORT.lock().ok().and_then(|slot| slot.clone())
}

fn spawn() {
    if RUNNING.swap(true, Ordering::AcqRel) {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("soloist-capture".into())
        .spawn(|| {
            loop {
                while target().is_some() {
                    match crate::soloist::process_id() {
                        Some(pid) => {
                            if let Err(error) = capture(pid) {
                                crate::native::diagnostic(&format!(
                                    "soloist capture stopped: {error}"
                                ));
                                std::thread::sleep(Duration::from_secs(1));
                            }
                        }
                        None => std::thread::sleep(Duration::from_millis(500)),
                    }
                }
                RUNNING.store(false, Ordering::Release);
                // A recording asked for while this thread was winding down
                // found it still running and started nothing.
                if target().is_none() || RUNNING.swap(true, Ordering::AcqRel) {
                    return;
                }
            }
        });
}

fn capture(pid: u32) -> Result<(), Box<dyn std::error::Error>> {
    use wasapi::{AudioClient, Direction, SampleType, StreamMode, WaveFormat};

    wasapi::initialize_mta().ok()?;
    let format = WaveFormat::new(32, 32, &SampleType::Float, SAMPLE_RATE as usize, 2, None);
    // Soloist's whole process tree and nothing else. `false` here means
    // every other app's sound instead, which mixed them all into the song.
    let mut client = AudioClient::new_application_loopback_client(pid, true)?;
    client.initialize_client(
        &format,
        &Direction::Capture,
        &StreamMode::EventsShared {
            autoconvert: true,
            buffer_duration_hns: 200_000,
        },
    )?;
    let event = client.set_get_eventhandle()?;
    let capture = client.get_audiocaptureclient()?;
    client.start_stream()?;
    let mut clock = Clock::new();
    let mut placer = Placer::default();
    let mut bytes = vec![0u8; 8 * SAMPLE_RATE as usize];
    let result = loop {
        let Some(recording) = target() else {
            break Ok(());
        };
        if crate::soloist::process_id() != Some(pid) {
            break Ok(());
        }
        if event.wait_for_event(100).is_err() {
            continue;
        }
        loop {
            match capture.get_next_packet_size() {
                Ok(Some(size)) if size > 0 => {}
                Ok(_) => break,
                Err(error) => return Err(error.into()),
            }
            let (frames, info) = capture.read_from_device(&mut bytes)?;
            let frames = frames as usize;
            let mut stereo: Vec<f32> = bytes[..frames * 8]
                .as_chunks::<4>()
                .0
                .iter()
                .map(|sample| f32::from_le_bytes(*sample))
                .collect();
            if info.flags.silent {
                stereo.fill(0.0);
            }
            let at = clock.unix_ms(info.timestamp);
            placer.packet(
                &recording,
                report(),
                Packet {
                    at,
                    stereo,
                    gain: 1.0,
                    frame: 0,
                },
                info.flags.data_discontinuity,
            );
        }
    };
    if let Some(recording) = target() {
        placer.finish(&recording);
    }
    let _ = client.stop_stream();
    result
}

/// Turns the capture timestamps (100 ns performance-counter ticks) into Unix
/// milliseconds, the clock Soloist's position reports use.
struct Clock {
    offset_ms: f64,
    checked: std::time::Instant,
}

impl Clock {
    fn new() -> Self {
        Self {
            offset_ms: Self::offset(),
            checked: std::time::Instant::now(),
        }
    }

    fn offset() -> f64 {
        use windows::Win32::System::Performance::{
            QueryPerformanceCounter, QueryPerformanceFrequency,
        };
        let (mut counter, mut frequency) = (0i64, 0i64);
        unsafe {
            let _ = QueryPerformanceFrequency(&mut frequency);
            let _ = QueryPerformanceCounter(&mut counter);
        }
        let unix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|elapsed| elapsed.as_secs_f64() * 1000.0)
            .unwrap_or_default();
        let counter_ms = counter as f64 * 1000.0 / frequency.max(1) as f64;
        unix - counter_ms
    }

    fn unix_ms(&mut self, timestamp: u64) -> f64 {
        if self.checked.elapsed() > Duration::from_secs(5) {
            self.offset_ms = Self::offset();
            self.checked = std::time::Instant::now();
        }
        self.offset_ms + timestamp as f64 / 10_000.0
    }
}

struct Packet {
    at: f64,
    stereo: Vec<f32>,
    gain: f32,
    frame: i64,
}

/// Places captured audio at song time. Within one unbroken stretch of
/// playback the song frame minus the captured frame stays constant, so it is
/// measured once and then held, which keeps report jitter out of the
/// recording.
#[derive(Default)]
struct Placer {
    last: Option<Report>,
    captured: i64,
    offsets: Vec<i64>,
    estimate: Option<i64>,
    origin: Option<i64>,
    settle_until: f64,
    pending: VecDeque<Packet>,
    target: Option<(usize, u64)>,
}

impl Placer {
    fn packet(
        &mut self,
        recording: &Recording,
        report: Option<Report>,
        mut packet: Packet,
        discontinuity: bool,
    ) {
        let frames = (packet.stereo.len() / 2) as i64;
        let target = (
            std::ptr::from_ref(recording) as usize,
            recording.generation(),
        );
        if self.target != Some(target) {
            self.target = Some(target);
            self.pending.clear();
            self.offsets.clear();
            self.estimate = None;
            self.origin = None;
        }
        if discontinuity {
            self.cut(recording, packet.at);
        }
        if let Some(report) = &report
            && self.last.as_ref() != Some(report)
        {
            let continues = self
                .last
                .as_ref()
                .is_some_and(|last| report.continues(last));
            if !continues {
                self.cut(recording, report.measured_at);
                self.settle_until = report.measured_at + SEEK_SETTLING_MS;
            }
            self.last = Some(report.clone());
        }
        let Some(report) = report else {
            return;
        };
        let wanted = report.playing
            && report.uri.as_deref() == Some(recording.uri.as_str())
            && report.volume != Some(0)
            && packet.at >= self.settle_until;
        if !wanted {
            self.captured += frames;
            return;
        }
        let song_frame = frame_at(report.position_at(packet.at).max(0.0)) as i64;
        if self.estimate.is_none() {
            self.offsets.push(song_frame - self.captured);
            if self.offsets.len() >= ORIGIN_SAMPLES {
                let mut sorted = self.offsets.clone();
                sorted.sort_unstable();
                self.estimate = Some(sorted[sorted.len() / 2]);
            }
        }
        packet.frame = self.captured;
        packet.gain = report
            .volume
            .map_or(1.0, |volume| 1.0 / spotify_gain(f32::from(volume) / 100.0));
        self.captured += frames;
        let now = packet.at;
        self.pending.push_back(packet);
        self.place(recording, false);
        while self
            .pending
            .front()
            .is_some_and(|oldest| oldest.at < now - PAUSE_BUFFER_MS)
        {
            if self.origin.is_none() {
                break;
            }
            if let Some(oldest) = self.pending.pop_front() {
                self.write(recording, oldest);
            }
        }
    }

    /// Settles where this stretch sits in the song: by its sound where the
    /// song around it is already recorded, otherwise by Soloist's reports.
    fn place(&mut self, recording: &Recording, finishing: bool) {
        let (None, Some(estimate)) = (self.origin, self.estimate) else {
            return;
        };
        let Some(first) = self.pending.front().map(|packet| packet.frame) else {
            return;
        };
        let heard = contiguous_frames(&self.pending);
        let window = frame_at(ALIGN_MS) as i64;
        let predicted = estimate + first;
        let back = predicted.min(frame_at(SEARCH_MS) as i64).max(0);
        let ahead = frame_at(SEARCH_MS) as i64;
        let around = (predicted - back).max(0) as usize..(predicted + window + ahead) as usize;
        if !recording.covers(&around) {
            self.origin = Some(estimate);
            recording.set_shift_ms(0);
            return;
        }
        if heard < window && !finishing {
            return;
        }
        let shift = align(recording, &self.pending, predicted, back, ahead).unwrap_or(0);
        self.origin = Some(estimate + shift);
        recording.set_shift_ms((shift as f64 * 1000.0 / f64::from(SAMPLE_RATE)).round() as i64);
    }

    /// Keeps audio captured before `at`, drops the rest, and starts a new stretch.
    fn cut(&mut self, recording: &Recording, at: f64) {
        self.place(recording, true);
        while let Some(packet) = self.pending.pop_front() {
            if packet.at < at && self.origin.is_some() {
                self.write(recording, packet);
            }
        }
        self.offsets.clear();
        self.estimate = None;
        self.origin = None;
    }

    fn finish(&mut self, recording: &Recording) {
        self.cut(recording, f64::INFINITY);
    }

    fn write(&self, recording: &Recording, mut packet: Packet) {
        let Some(origin) = self.origin else {
            return;
        };
        if packet.gain != 1.0 {
            for sample in &mut packet.stereo {
                *sample = (*sample * packet.gain).clamp(-1.0, 1.0);
            }
        }
        recording.write(origin + packet.frame, &packet.stereo);
    }
}

fn contiguous_frames(pending: &VecDeque<Packet>) -> i64 {
    let mut next = None;
    let mut total = 0;
    for packet in pending {
        if next.is_some_and(|next| next != packet.frame) {
            break;
        }
        let frames = (packet.stereo.len() / 2) as i64;
        next = Some(packet.frame + frames);
        total += frames;
    }
    total
}

fn envelope(stereo: &[f32]) -> Vec<f32> {
    stereo
        .as_chunks::<{ BIN_FRAMES * 2 }>()
        .0
        .iter()
        .map(|bin| bin.iter().map(|sample| sample.abs()).sum::<f32>() / (BIN_FRAMES * 2) as f32)
        .collect()
}

/// How many frames from `predicted` the captured audio best matches the
/// recording, searching `back` frames earlier and `ahead` frames later; none
/// when nothing matches well, as over silence.
fn align(
    recording: &Recording,
    pending: &VecDeque<Packet>,
    predicted: i64,
    back: i64,
    ahead: i64,
) -> Option<i64> {
    let frames = contiguous_frames(pending).min(frame_at(ALIGN_MS) as i64) as usize;
    let heard: Vec<f32> = pending
        .iter()
        .flat_map(|packet| packet.stereo.iter().copied())
        .take(frames * 2)
        .collect();
    let heard = envelope(&heard);
    let count = heard.len();
    if count < 100 {
        return None;
    }
    let mean = heard.iter().sum::<f32>() / count as f32;
    let heard: Vec<f32> = heard.iter().map(|value| value - mean).collect();
    let heard_norm = heard.iter().map(|value| value * value).sum::<f32>().sqrt();
    if heard_norm < 1e-4 {
        return None;
    }
    let from = (predicted - back) as usize;
    let to = (predicted + frames as i64 + ahead) as usize;
    let recorded = {
        let samples = recording.samples();
        let end = (to * 2).min(samples.len());
        envelope(samples.get(from * 2..end)?)
    };
    if recorded.len() < count {
        return None;
    }
    let mut best: Option<(f32, f32, i64)> = None;
    for lag in 0..=recorded.len() - count {
        let window = &recorded[lag..lag + count];
        let window_mean = window.iter().sum::<f32>() / count as f32;
        let (mut dot, mut power) = (0.0f32, 0.0f32);
        for (value, heard) in window.iter().zip(&heard) {
            let centred = value - window_mean;
            dot += centred * heard;
            power += centred * centred;
        }
        if power <= 0.0 {
            continue;
        }
        let matched = dot / (heard_norm * power.sqrt());
        let shift = (lag * BIN_FRAMES) as i64 - back;
        // Steady beats match a beat early or late almost as well; prefer
        // the reported place among near ties.
        let score = matched - 0.05 * shift.abs() as f32 / ahead.max(1) as f32;
        if best.is_none_or(|(best, _, _)| score > best) {
            best = Some((score, matched, shift));
        }
    }
    let (_, matched, coarse) = best?;
    if matched < MIN_MATCH {
        return None;
    }
    Some(refine(recording, &heard_mono(pending, frames), predicted + coarse) - predicted)
}

fn heard_mono(pending: &VecDeque<Packet>, frames: usize) -> Vec<f32> {
    pending
        .iter()
        .flat_map(|packet| {
            packet
                .stereo
                .as_chunks::<2>()
                .0
                .iter()
                .map(|[left, right]| left + right)
        })
        .take(frames)
        .collect()
}

/// Narrows a loudness match down to the exact frame.
fn refine(recording: &Recording, heard: &[f32], coarse: i64) -> i64 {
    let span = BIN_FRAMES as i64;
    let length = heard.len().min(SAMPLE_RATE as usize / 2);
    let samples = recording.samples();
    let mut best = (f32::MIN, coarse);
    for start in coarse - span..=coarse + span {
        let Ok(first) = usize::try_from(start) else {
            continue;
        };
        let Some(recorded) = samples.get(first * 2..(first + length) * 2) else {
            continue;
        };
        let dot: f32 = recorded
            .as_chunks::<2>()
            .0
            .iter()
            .zip(heard)
            .map(|([left, right], heard)| (left + right) * heard)
            .sum();
        if dot > best.0 {
            best = (dot, start);
        }
    }
    best.1
}

/// Spotify's volume curve: linear for the bottom tenth, then 50 dB of
/// logarithmic range. Soloist applies it before Windows sees the audio.
fn spotify_gain(level: f32) -> f32 {
    let level = level.clamp(0.0, 1.0);
    (level / 0.1).min(1.0) * 10f32.powf((level.max(0.1) - 1.0) * 50.0 / 20.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report(position_ms: f64, measured_at: f64, playing: bool) -> Report {
        Report {
            uri: Some("spotify:track:x".into()),
            playing,
            position_ms,
            measured_at,
            volume: Some(100),
        }
    }

    fn packet(at: f64, value: f32) -> Packet {
        Packet {
            at,
            stereo: vec![value; 882],
            gain: 1.0,
            frame: 0,
        }
    }

    #[test]
    fn steady_playback_lands_at_song_time() {
        let recording = Recording::new("spotify:track:x".into(), 10_000.0);
        let mut placer = Placer::default();
        let playing = report(1000.0, 0.0, true);
        for step in 0..100 {
            let at = 200.0 + step as f64 * 10.0;
            placer.packet(&recording, Some(playing.clone()), packet(at, 0.5), false);
        }
        placer.finish(&recording);
        let covered = recording.covered_ms();
        assert_eq!(covered.len(), 1);
        assert!((covered[0][0] - 1200.0).abs() < 1.0, "{covered:?}");
        assert!((covered[0][1] - 2200.0).abs() < 1.0, "{covered:?}");
    }

    #[test]
    fn audio_after_a_late_pause_report_is_dropped() {
        let recording = Recording::new("spotify:track:x".into(), 10_000.0);
        let mut placer = Placer::default();
        let playing = report(0.0, 0.0, true);
        for step in 0..100 {
            let at = 200.0 + step as f64 * 10.0;
            placer.packet(&recording, Some(playing.clone()), packet(at, 0.5), false);
        }
        let paused = report(1000.0, 1000.0, false);
        placer.packet(&recording, Some(paused), packet(1200.0, 0.0), false);
        placer.finish(&recording);
        let covered = recording.covered_ms();
        assert_eq!(covered.len(), 1);
        assert!((covered[0][1] - 1000.0).abs() < 1.0, "{covered:?}");
    }

    fn song(frame: i64) -> f32 {
        let beat = (frame / 3000) as u64;
        let loudness = (beat.wrapping_mul(2_654_435_761) % 97) as f32 / 97.0;
        let noise = ((frame as u64).wrapping_mul(1_103_515_245) % 1000) as f32 / 1000.0 - 0.5;
        loudness * noise
    }

    fn played_as(
        placer: &mut Placer,
        recording: &Recording,
        report: &Report,
        from_frame: i64,
        sound: fn(i64) -> f32,
    ) {
        for step in 0..600 {
            let at = report.measured_at + 200.0 + step as f64 * 10.0;
            let first = from_frame + step * 441;
            let stereo = (first..first + 441)
                .flat_map(|frame| [sound(frame), sound(frame)])
                .collect();
            let packet = Packet {
                at,
                stereo,
                gain: 1.0,
                frame: 0,
            };
            placer.packet(recording, Some(report.clone()), packet, false);
        }
    }

    fn played(placer: &mut Placer, recording: &Recording, report: &Report, from_frame: i64) {
        played_as(placer, recording, report, from_frame, song);
    }

    #[test]
    fn a_stretch_unlike_the_recording_keeps_the_reported_place() {
        let recording = Recording::new("spotify:track:x".into(), 20_000.0);
        let mut placer = Placer::default();
        played(
            &mut placer,
            &recording,
            &report(0.0, 0.0, true),
            frame_at(200.0) as i64,
        );
        let seeked = report(1500.0, 10_000.0, true);
        played_as(&mut placer, &recording, &seeked, 0, |_| 0.0);
        placer.finish(&recording);
        assert_eq!(recording.shift_ms(), 0);
        assert_eq!(recording.samples()[frame_at(2000.0) * 2], 0.0);
    }

    #[test]
    fn a_late_stretch_lines_up_with_audio_already_recorded() {
        let recording = Recording::new("spotify:track:x".into(), 20_000.0);
        let mut placer = Placer::default();
        played(
            &mut placer,
            &recording,
            &report(0.0, 0.0, true),
            frame_at(200.0) as i64,
        );
        assert_eq!(recording.shift_ms(), 0);
        // Soloist says the seek landed at 1.5 s, but its audio starts 250 ms
        // earlier in the song.
        let seeked = report(1500.0, 10_000.0, true);
        played(&mut placer, &recording, &seeked, frame_at(1450.0) as i64);
        placer.finish(&recording);
        assert!(
            (recording.shift_ms() + 250).abs() <= 1,
            "{}",
            recording.shift_ms()
        );
        let samples = recording.samples();
        for frame in [frame_at(1500.0), frame_at(3000.0), frame_at(4000.0)] {
            let expected = song(frame as i64);
            assert!(
                (samples[frame * 2] - expected).abs() < 1e-6,
                "frame {frame}"
            );
        }
    }

    #[test]
    fn a_reset_recording_starts_over() {
        let recording = Recording::new("spotify:track:x".into(), 20_000.0);
        let mut placer = Placer::default();
        played(
            &mut placer,
            &recording,
            &report(0.0, 0.0, true),
            frame_at(200.0) as i64,
        );
        recording.reset();
        assert!(recording.covered_ms().is_empty());
        let seeked = report(1500.0, 10_000.0, true);
        played(&mut placer, &recording, &seeked, frame_at(1450.0) as i64);
        placer.finish(&recording);
        assert_eq!(recording.shift_ms(), 0);
        let covered = recording.covered_ms();
        assert!((covered[0][0] - 1700.0).abs() < 1.0, "{covered:?}");
    }

    #[test]
    fn quiet_volume_is_brought_back_to_full_scale() {
        assert!((spotify_gain(1.0) - 1.0).abs() < 1e-6);
        assert!(spotify_gain(0.5) < 0.1);
        assert_eq!(spotify_gain(0.0), 0.0);
    }
}
