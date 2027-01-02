//! Records the song Spotify Soloist is playing, straight from its own audio
//! session, into an in-memory [`Recording`] placed by song time.
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::api::PlayerAction;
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
// Soloist's reports run up to a second off around seeks and song changes.
const SEARCH_MS: f64 = 4000.0;
const BIN_FRAMES: usize = SAMPLE_RATE as usize / 1000;
const MIN_MATCH: f32 = 0.6;
// Silence this long is a real break in the sound, not a quiet sample.
const SILENT_RUN_FRAMES: usize = SAMPLE_RATE as usize / 200;
const GAP_MS: f64 = 20.0;
const ONSET_WAIT_MS: f64 = 2000.0;
const STALE_MS: f64 = 300.0;
// The level Spotify's song analysis counts as sound. Silent intros often
// carry fainter noise, which says nothing about where the song is.
const AUDIBLE: f32 = 1e-3;
const INAUDIBLE_RUN_FRAMES: usize = SAMPLE_RATE as usize / 50;
// Soloist's reports run up to a second late at a song change, so the end of
// an intro can be heard this much sooner than they say.
const INTRO_EARLY_MS: f64 = 1000.0;
const CORRECTION_MS: f64 = 1000.0;
const SUSPECT_MS: f64 = 400.0;
// Playback fades in and out over about this long at a pause, seek or resume.
const SOFT_MS: f64 = 150.0;
const ALIGN_MARGIN_MS: f64 = 500.0;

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
            // Room for a slow alignment pass without dropping audio.
            buffer_duration_hns: 2_000_000,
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
            let report = report();
            listen(
                &stereo,
                at,
                volume_gain(report.as_ref()),
                info.flags.data_discontinuity,
            );
            if SYNCING.load(Ordering::Acquire) {
                placer.idle((stereo.len() / 2) as i64);
                continue;
            }
            placer.packet(
                &recording,
                report,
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
    // Placed by its sound against audio already recorded.
    aligned: bool,
    // Over recorded audio it doesn't match, so it is left out.
    dropped: bool,
    onset: Option<Onset>,
    suspect: Option<(Report, f64)>,
    silent_run: usize,
    last_end: Option<f64>,
    // Captured frames before this are the stretch's fade-in.
    soft_until: i64,
    inaudible_run: usize,
    // Placed by the end of the song's silent intro, which also shows how
    // far Soloist's reports are off.
    by_intro: bool,
}

/// A seek or resume waiting for its first sound, which plays the reported
/// position exactly; the reports themselves trail the audio.
struct Onset {
    position_ms: f64,
    asked_at: f64,
    found_at: Option<f64>,
    /// Where the sound starts, for a play from inside a silent intro.
    intro_ms: Option<f64>,
}

/// Where sound starts in a packet, and whether it follows real silence.
struct Scan {
    sound: Option<usize>,
    fresh: Option<usize>,
    quiet: bool,
}

impl Placer {
    fn packet(
        &mut self,
        recording: &Recording,
        report: Option<Report>,
        mut packet: Packet,
        discontinuity: bool,
    ) {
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
            self.onset = None;
            self.suspect = None;
            self.by_intro = false;
        }
        let frames = (packet.stereo.len() / 2) as i64;
        let gap = self.last_end.is_some_and(|end| packet.at > end + GAP_MS);
        self.last_end = Some(packet.at + ms_of(frames));
        let scan = self.scan(&packet.stereo, gap || discontinuity);
        let audible = self.audible(&packet.stereo, volume_gain(report.as_ref()));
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
            // Soloist also corrects its position mid-song; only a break in
            // the sound around the report shows it was a real seek.
            let correction = self.estimate.is_some()
                && self.last.as_ref().is_some_and(|last| {
                    last.playing
                        && report.playing
                        && last.uri == report.uri
                        && (report.position_ms - last.position_at(report.measured_at)).abs()
                            < CORRECTION_MS
                });
            if continues {
            } else if correction {
                self.suspect = Some((
                    report.clone(),
                    report.measured_at.max(packet.at) + SUSPECT_MS,
                ));
            } else {
                self.suspect = None;
                self.restart(recording, report, report.measured_at);
            }
            self.last = Some(report.clone());
        }
        if let Some((seek, until)) = self.suspect.clone() {
            if scan.quiet || scan.fresh.is_some() {
                self.suspect = None;
                self.restart(recording, &seek, packet.at);
            } else if packet.at > until {
                self.suspect = None;
            }
        }
        let Some(report) = report else {
            return;
        };
        let wanted = report.playing
            && report.uri.as_deref() == Some(recording.uri.as_str())
            && report.volume != Some(0)
            && (packet.at >= self.settle_until || self.onset.is_some());
        if !wanted {
            self.captured += frames;
            return;
        }
        if let Some(onset) = &self.onset
            && let Some(intro) = onset.intro_ms
        {
            let due = onset.asked_at + intro - onset.position_ms;
            let (from, position) = (onset.position_ms, intro);
            if packet.at > due + ONSET_WAIT_MS {
                self.onset = None;
            } else {
                let Some(at) = audible.filter(|_| packet.at >= due - INTRO_EARLY_MS) else {
                    self.captured += frames;
                    return;
                };
                self.onset = None;
                let silence = frame_at(position) - frame_at(from);
                recording.fill(frame_at(from) as i64, &vec![0.0; silence * 2]);
                self.start_at(&mut packet, at, position);
                if intro - from >= SOFT_MS {
                    self.soft_until = self.captured;
                }
                self.by_intro = true;
            }
        } else if let Some(onset) = &mut self.onset {
            match onset.found_at {
                None if packet.at > onset.asked_at + ONSET_WAIT_MS => self.onset = None,
                None => match (scan.fresh, scan.sound) {
                    (Some(at), _) => {
                        onset.found_at = Some(packet.at);
                        let position = onset.position_ms;
                        self.start_at(&mut packet, at, position);
                    }
                    (None, None) => {
                        self.captured += frames;
                        return;
                    }
                    // It sounded straight on, so there's no clean start.
                    (None, Some(_)) => self.onset = None,
                },
                Some(found) if packet.at > found + STALE_MS => self.onset = None,
                Some(_) => {
                    // What sounded first was stale audio from before the seek.
                    if let Some(at) = scan.fresh {
                        let position = onset.position_ms;
                        onset.found_at = Some(packet.at);
                        self.pending.clear();
                        self.origin = None;
                        self.start_at(&mut packet, at, position);
                    }
                }
            }
        }
        let frames = (packet.stereo.len() / 2) as i64;
        let song_frame = frame_at(report.position_at(packet.at).max(0.0)) as i64;
        if self.estimate.is_none() {
            if self.offsets.is_empty() {
                self.soft_until = self.captured + frame_at(SOFT_MS) as i64;
            }
            self.offsets.push(song_frame - self.captured);
            if self.offsets.len() >= ORIGIN_SAMPLES {
                let mut sorted = self.offsets.clone();
                sorted.sort_unstable();
                self.estimate = Some(sorted[sorted.len() / 2]);
            }
        }
        packet.frame = self.captured;
        packet.gain = volume_gain(Some(&report));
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
                self.write(recording, oldest, Some(&report), i64::MAX);
            }
        }
    }

    /// Ends the stretch at `at` and waits for the sound of the one `report` starts.
    fn restart(&mut self, recording: &Recording, report: &Report, at: f64) {
        self.cut(recording, at);
        self.settle_until = report.measured_at + SEEK_SETTLING_MS;
        self.onset = (report.playing && report.uri.as_deref() == Some(recording.uri.as_str()))
            .then_some(Onset {
                position_ms: report.position_ms,
                asked_at: report.measured_at,
                found_at: None,
                intro_ms: recording
                    .intro_ms()
                    .filter(|intro| *intro > report.position_ms),
            });
    }

    /// Starts the stretch at frame `at` of `packet`, which plays `position_ms`.
    fn start_at(&mut self, packet: &mut Packet, at: usize, position_ms: f64) {
        packet.stereo.drain(..at * 2);
        self.captured += at as i64;
        self.estimate = Some(frame_at(position_ms) as i64 - self.captured);
        self.offsets.clear();
        self.offsets.push(0);
        self.soft_until = self.captured + frame_at(SOFT_MS) as i64;
    }

    fn scan(&mut self, stereo: &[f32], broken: bool) -> Scan {
        if broken {
            self.silent_run = self.silent_run.max(SILENT_RUN_FRAMES);
        }
        let mut scan = Scan {
            sound: None,
            fresh: None,
            quiet: false,
        };
        for (index, [left, right]) in stereo.as_chunks::<2>().0.iter().enumerate() {
            if left.abs() <= SOUND && right.abs() <= SOUND {
                self.silent_run += 1;
                scan.quiet |= self.silent_run >= SILENT_RUN_FRAMES;
                continue;
            }
            scan.sound.get_or_insert(index);
            if self.silent_run >= SILENT_RUN_FRAMES && scan.fresh.is_none() {
                scan.fresh = Some(index);
            }
            self.silent_run = 0;
        }
        scan
    }

    /// Where audible sound starts after a stretch without any.
    fn audible(&mut self, stereo: &[f32], gain: f32) -> Option<usize> {
        let mut found = None;
        for (index, [left, right]) in stereo.as_chunks::<2>().0.iter().enumerate() {
            if (left * gain).abs() <= AUDIBLE && (right * gain).abs() <= AUDIBLE {
                self.inaudible_run += 1;
                continue;
            }
            if self.inaudible_run >= INAUDIBLE_RUN_FRAMES && found.is_none() {
                found = Some(index);
            }
            self.inaudible_run = 0;
        }
        found
    }

    /// Lets audio pass unplaced while Sync records the song itself.
    fn idle(&mut self, frames: i64) {
        self.captured += frames;
        self.pending.clear();
        self.offsets.clear();
        self.estimate = None;
        self.origin = None;
        self.last = None;
        self.onset = None;
        self.suspect = None;
        self.by_intro = false;
    }

    /// Settles where this stretch sits in the song: by its sound where it
    /// runs over audio already recorded, otherwise by its start.
    fn place(&mut self, recording: &Recording, finishing: bool) {
        let (None, Some(estimate)) = (self.origin, self.estimate) else {
            return;
        };
        let Some(first) = self.pending.front().map(|packet| packet.frame) else {
            return;
        };
        let heard = contiguous_frames(&self.pending);
        let window = frame_at(ALIGN_MS) as i64;
        let reach = frame_at(SEARCH_MS) as i64;
        let predicted = estimate + first;
        let Some(lead) = recorded_ahead(recording, predicted, window, reach) else {
            self.settle(recording, estimate, false, false);
            return;
        };
        if heard < lead + window {
            if finishing {
                // It ends before reaching the recorded audio, so it only
                // fills the gap in front of it.
                self.settle(recording, estimate, false, false);
            }
            return;
        }
        let at = predicted + lead;
        match align(
            recording,
            &self.pending,
            lead as usize,
            at,
            at.min(reach).max(0),
            reach,
        ) {
            Some(shift) => {
                self.settle(recording, estimate + shift, true, false);
                recording.set_shift_ms(ms_of(shift).round() as i64);
            }
            None => self.settle(recording, estimate, false, true),
        }
    }

    fn settle(&mut self, recording: &Recording, origin: i64, aligned: bool, dropped: bool) {
        self.origin = Some(origin);
        self.aligned = aligned || (self.by_intro && !dropped);
        self.dropped = dropped;
        if !self.aligned {
            recording.set_shift_ms(0);
        }
    }

    /// Keeps audio captured before `at`, drops the rest, and starts a new stretch.
    fn cut(&mut self, recording: &Recording, at: f64) {
        self.place(recording, true);
        let kept: Vec<Packet> = self
            .pending
            .drain(..)
            .filter(|packet| packet.at < at)
            .collect();
        // The stretch's last sound, which fades out as playback stops.
        let tail = kept
            .iter()
            .rev()
            .find_map(|packet| {
                let frames = packet.stereo.as_chunks::<2>().0;
                frames
                    .iter()
                    .rposition(|[left, right]| left.abs() > SOUND || right.abs() > SOUND)
                    .map(|index| packet.frame + index as i64 + 1)
            })
            .map_or(i64::MAX, |end| end - frame_at(SOFT_MS) as i64);
        if self.origin.is_some() {
            for packet in kept {
                self.write(recording, packet, None, tail);
            }
        }
        self.offsets.clear();
        self.estimate = None;
        self.origin = None;
        self.by_intro = false;
    }

    fn finish(&mut self, recording: &Recording) {
        self.cut(recording, f64::INFINITY);
    }

    fn write(&self, recording: &Recording, mut packet: Packet, report: Option<&Report>, tail: i64) {
        let Some(origin) = self.origin else {
            return;
        };
        // Soloist's position report and what it plays drift apart within a
        // stretch too, so the playhead keeps following the audio.
        if self.aligned
            && let Some(report) = report
            && report.playing
            && report.uri.as_deref() == Some(recording.uri.as_str())
        {
            let heard = ms_of(origin + packet.frame) - report.position_at(packet.at);
            recording.set_shift_ms(heard.round() as i64);
        }
        if self.dropped {
            return;
        }
        if packet.gain != 1.0 {
            for sample in &mut packet.stereo {
                *sample = (*sample * packet.gain).clamp(-1.0, 1.0);
            }
        }
        let first = packet.frame;
        for run in sounding(&packet.stereo) {
            let soft_head =
                (self.soft_until - first).clamp(run.start as i64, run.end as i64) as usize;
            let soft_tail = (tail - first).clamp(soft_head as i64, run.end as i64) as usize;
            for (range, soft) in [
                (run.start..soft_head, true),
                (soft_head..soft_tail, false),
                (soft_tail..run.end, true),
            ] {
                if range.is_empty() {
                    continue;
                }
                let at = origin + first + range.start as i64;
                let stereo = &packet.stereo[range.start * 2..range.end * 2];
                if soft {
                    recording.fill_soft(at, stereo);
                } else {
                    recording.fill(at, stereo);
                }
            }
        }
    }
}

/// The frames of `stereo` that aren't part of a real silence.
fn sounding(stereo: &[f32]) -> Vec<std::ops::Range<usize>> {
    let frames = stereo.as_chunks::<2>().0;
    let mut runs = Vec::new();
    let mut start = 0;
    let mut silent_from = None;
    for (index, [left, right]) in frames.iter().enumerate() {
        if left.abs() <= SOUND && right.abs() <= SOUND {
            silent_from.get_or_insert(index);
            continue;
        }
        if let Some(from) = silent_from.take()
            && index - from >= SILENT_RUN_FRAMES
        {
            if from > start {
                runs.push(start..from);
            }
            start = index;
        }
    }
    let end = match silent_from {
        Some(from) if frames.len() - from >= SILENT_RUN_FRAMES => from,
        _ => frames.len(),
    };
    if end > start {
        runs.push(start..end);
    }
    runs
}

/// How far into a stretch starting at song frame `predicted` it first runs
/// over at least `window` frames of recorded audio, within `reach`.
fn recorded_ahead(recording: &Recording, predicted: i64, window: i64, reach: i64) -> Option<i64> {
    let margin = frame_at(ALIGN_MARGIN_MS) as i64;
    recording
        .covered_ranges()
        .into_iter()
        .filter_map(|range| {
            let (start, end) = (range.start as i64, range.end as i64);
            let lead = if start <= predicted {
                0
            } else {
                start - predicted + margin
            };
            (lead <= reach && end - (predicted + lead) >= window).then_some(lead)
        })
        .min()
}

fn ms_of(frames: i64) -> f64 {
    frames as f64 * 1000.0 / f64::from(SAMPLE_RATE)
}

fn volume_gain(report: Option<&Report>) -> f32 {
    let gain = report
        .and_then(|report| report.volume)
        .map_or(1.0, |volume| 1.0 / spotify_gain(f32::from(volume) / 100.0));
    if gain.is_finite() { gain } else { 1.0 }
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
    skip: usize,
    predicted: i64,
    back: i64,
    ahead: i64,
) -> Option<i64> {
    let frames = (contiguous_frames(pending) - skip as i64).min(frame_at(ALIGN_MS) as i64);
    let frames = usize::try_from(frames).ok()?;
    let heard: Vec<f32> = pending
        .iter()
        .flat_map(|packet| packet.stereo.iter().copied())
        .skip(skip * 2)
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
    Some(
        refine(
            recording,
            &heard_mono(pending, skip, frames),
            predicted + coarse,
        ) - predicted,
    )
}

fn heard_mono(pending: &VecDeque<Packet>, skip: usize, frames: usize) -> Vec<f32> {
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
        .skip(skip)
        .take(frames)
        .collect()
}

/// Narrows a loudness match down to the exact frame.
fn refine(recording: &Recording, heard: &[f32], coarse: i64) -> i64 {
    refine_in(&recording.samples(), heard, coarse)
}

fn refine_in(samples: &[f32], heard: &[f32], coarse: i64) -> i64 {
    let span = BIN_FRAMES as i64;
    let length = heard.len().min(SAMPLE_RATE as usize / 2);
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

// Soloist's paused stream is digital silence; any song audio is louder.
const SOUND: f32 = 1e-6;
const QUIET_MS: f64 = 400.0;
const SETTLE_MS: u64 = 400;
const START_MS: u64 = 6000;
const STALL_MS: u64 = 6000;
// Soloist cuts a song about three seconds short when it ends on its own and
// moves on, which would end the pass on another song.
const END_MARGIN_MS: f64 = 3500.0;
const PROBE_MS: f64 = 2000.0;
const PROBE_BACK_MS: f64 = 8000.0;
const PROBE_AHEAD_MS: f64 = 1000.0;
const PROBE_MATCH: f32 = 0.7;
const PASS_SHARE: f32 = 0.85;
const DROPPED: &str = "some audio was dropped while recording. Try again.";

static SYNCING: AtomicBool = AtomicBool::new(false);
static CANCEL: AtomicBool = AtomicBool::new(false);
static LAST_SOUND: AtomicU64 = AtomicU64::new(0);
static TAPE: Mutex<Option<Tape>> = Mutex::new(None);
static PROGRESS: Mutex<Option<f32>> = Mutex::new(None);

/// Everything Soloist plays from its first sound on, unplaced.
#[derive(Default)]
struct Tape {
    stereo: Vec<f32>,
    heard: bool,
    broken: bool,
    limit: usize,
}

impl Tape {
    fn add(&mut self, stereo: &[f32], sound: Option<usize>, gain: f32, discontinuity: bool) {
        if discontinuity && self.heard {
            self.broken = true;
        }
        let from = if self.heard {
            0
        } else {
            match sound {
                Some(at) => at - at % 2,
                None => return,
            }
        };
        self.heard = true;
        let room = self.limit.saturating_sub(self.frames()) * 2;
        self.stereo.extend(
            stereo[from..]
                .iter()
                .take(room)
                .map(|sample| (sample * gain).clamp(-1.0, 1.0)),
        );
    }

    fn frames(&self) -> usize {
        self.stereo.len() / 2
    }
}

fn listen(stereo: &[f32], at: f64, gain: f32, discontinuity: bool) {
    let sound = stereo.iter().position(|sample| sample.abs() > SOUND);
    if sound.is_some() {
        let end = at + ms_of((stereo.len() / 2) as i64);
        LAST_SOUND.store(end.to_bits(), Ordering::Release);
    }
    if let Ok(mut tape) = TAPE.lock()
        && let Some(tape) = tape.as_mut()
    {
        tape.add(stereo, sound, gain, discontinuity);
    }
}

fn unix_now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs_f64() * 1000.0)
        .unwrap_or_default()
}

pub(crate) fn sync_progress() -> Option<f32> {
    PROGRESS.lock().ok().and_then(|progress| *progress)
}

fn set_progress(value: Option<f32>) {
    if let Ok(mut progress) = PROGRESS.lock() {
        *progress = value;
    }
}

pub(crate) fn cancel_sync() {
    CANCEL.store(true, Ordering::Release);
}

/// Records the song again in one unbroken pass, then checks where it sits
/// with a few short plays from known places. Soloist's reports say when a
/// play was asked for, not when its audio starts, so nothing here trusts
/// their timing: a play from a paused position starts its first sound at
/// exactly that position. True when the check confirmed the timing.
pub(crate) fn sync(
    recording: &Arc<Recording>,
    send: &dyn Fn(PlayerAction) -> bool,
) -> Result<bool, String> {
    if SYNCING.swap(true, Ordering::AcqRel) {
        return Err("a sync is already running.".into());
    }
    CANCEL.store(false, Ordering::Release);
    set_progress(Some(0.0));
    let start = report().filter(|start| start.uri.as_deref() == Some(recording.uri.as_str()));
    let back = start
        .as_ref()
        .map(|start| (start.position_at(unix_now()).max(0.0), start.playing));
    let before = recording.snapshot();
    let result = match start {
        Some(start) => pass(recording, send, &start),
        None => Err("play this song on Spotify Soloist first.".into()),
    };
    if result.is_err() {
        recording.restore(before);
    }
    if let Ok(mut tape) = TAPE.lock() {
        *tape = None;
    }
    if let Some((position, playing)) = back
        && report().is_some_and(|now| now.uri.as_deref() == Some(recording.uri.as_str()))
    {
        send(PlayerAction::Seek(position as u64));
        if playing {
            send(PlayerAction::Play(None));
        }
    }
    SYNCING.store(false, Ordering::Release);
    set_progress(None);
    result
}

fn pass(
    recording: &Recording,
    send: &dyn Fn(PlayerAction) -> bool,
    start: &Report,
) -> Result<bool, String> {
    if start.volume == Some(0) {
        return Err("turn the volume up first.".into());
    }
    if !RUNNING.load(Ordering::Acquire) {
        return Err("Lyssna can't hear Spotify Soloist right now.".into());
    }
    let end_ms = (recording.duration_ms() - END_MARGIN_MS).max(1000.0);
    hush(send)?;
    send(PlayerAction::Seek(0));
    wait(SETTLE_MS)?;
    arm(end_ms + 1000.0);
    send(PlayerAction::Play(None));
    let intro_ms = recording.intro_ms().unwrap_or_default();
    if !heard_within(START_MS + intro_ms as u64)? {
        return Err("Spotify Soloist didn't start playing.".into());
    }
    let began = Instant::now();
    let mut grew = (Instant::now(), 0);
    // Shown as it plays, placed by its first sound until the checks settle it.
    recording.reset();
    let mut shown = 0;
    loop {
        wait(50)?;
        shown = show_tape(recording, shown);
        let (frames, broken) = taped();
        if broken {
            return Err(DROPPED.into());
        }
        let now = report();
        if now
            .as_ref()
            .is_none_or(|now| now.uri.as_deref() != Some(recording.uri.as_str()))
        {
            return Err("the song changed.".into());
        }
        set_progress(Some(
            PASS_SHARE * (frames as f32 / frame_at(end_ms) as f32).min(1.0),
        ));
        let position = now.map_or(0.0, |now| {
            if now.playing {
                now.position_at(unix_now())
            } else {
                0.0
            }
        });
        if frames >= frame_at(end_ms) || position >= end_ms {
            break;
        }
        if frames > grew.1 {
            grew = (Instant::now(), frames);
        } else if grew.0.elapsed() > Duration::from_millis(STALL_MS) {
            return Err("Spotify Soloist stopped playing.".into());
        }
        if began.elapsed() > Duration::from_secs_f64(end_ms / 1000.0 + 60.0) {
            return Err("it took too long.".into());
        }
    }
    // What arrives after this is the pause fading out, or silence.
    let cut = taped().0;
    send(PlayerAction::Pause);
    let tape = take_tape();
    if tape.broken {
        return Err(DROPPED.into());
    }
    let mut song = tape.stereo;
    song.truncate(cut * 2);
    // Placed by its first audible sound for now; the checks settle it.
    let lead = recording
        .intro_ms()
        .map_or(0, |intro| intro_lead(&song, intro));
    recording.reset();
    recording.write(lead, &song);
    let points = probe_points(&song);
    let mut found = Vec::new();
    for (index, &point) in points.iter().enumerate() {
        set_progress(Some(
            PASS_SHARE + (1.0 - PASS_SHARE) * index as f32 / points.len() as f32,
        ));
        if let Some(shift) = probe(send, &song, point)? {
            found.push(shift);
        }
    }
    let shift = agreed(&found)?;
    if let Some(shift) = shift {
        recording.reset();
        recording.write(-shift, &song);
    }
    Ok(shift.is_some())
}

/// How far into the song `song` starts, going by where its silent intro ends.
fn intro_lead(song: &[f32], intro_ms: f64) -> i64 {
    let first = song
        .as_chunks::<2>()
        .0
        .iter()
        .position(|[left, right]| left.abs() > AUDIBLE || right.abs() > AUDIBLE)
        .unwrap_or_default();
    (frame_at(intro_ms) as i64 - first as i64).max(0)
}

/// Plays a moment from a paused `point` and finds where its first sound
/// sits in `song`: how far `song` is off from the song's own timing there.
fn probe(
    send: &dyn Fn(PlayerAction) -> bool,
    song: &[f32],
    point: usize,
) -> Result<Option<i64>, String> {
    hush(send)?;
    send(PlayerAction::Seek(ms_of(point as i64).round() as u64));
    wait(SETTLE_MS)?;
    arm(PROBE_MS);
    send(PlayerAction::Play(None));
    let heard = heard_within(START_MS)?;
    if heard {
        let waited = Instant::now();
        while taped().0 < frame_at(PROBE_MS) && waited.elapsed() < Duration::from_secs(5) {
            wait(20)?;
        }
    }
    send(PlayerAction::Pause);
    let tape = take_tape();
    if !heard || tape.broken || tape.frames() < frame_at(PROBE_MS) * 3 / 4 {
        return Ok(None);
    }
    Ok(locate(song, &tape.stereo, point))
}

fn hush(send: &dyn Fn(PlayerAction) -> bool) -> Result<(), String> {
    send(PlayerAction::Pause);
    let waited = Instant::now();
    loop {
        let last = f64::from_bits(LAST_SOUND.load(Ordering::Acquire));
        if unix_now() - last >= QUIET_MS {
            return Ok(());
        }
        if waited.elapsed() > Duration::from_secs(5) {
            return Err("Spotify Soloist kept playing after pausing.".into());
        }
        wait(20)?;
    }
}

fn wait(ms: u64) -> Result<(), String> {
    let until = Instant::now() + Duration::from_millis(ms);
    while Instant::now() < until {
        if CANCEL.load(Ordering::Acquire) {
            return Err("it was cancelled.".into());
        }
        std::thread::sleep(Duration::from_millis(10).min(until - Instant::now()));
    }
    Ok(())
}

fn arm(limit_ms: f64) {
    if let Ok(mut tape) = TAPE.lock() {
        *tape = Some(Tape {
            limit: frame_at(limit_ms),
            ..Tape::default()
        });
    }
}

/// Copies what the tape gained since frame `from` into `recording`.
fn show_tape(recording: &Recording, from: usize) -> usize {
    let added = TAPE.lock().ok().and_then(|tape| {
        let tape = tape.as_ref()?;
        Some(tape.stereo.get(from * 2..)?.to_vec())
    });
    match added {
        Some(added) if !added.is_empty() => {
            recording.write(from as i64, &added);
            from + added.len() / 2
        }
        _ => from,
    }
}

fn taped() -> (usize, bool) {
    TAPE.lock()
        .ok()
        .and_then(|tape| tape.as_ref().map(|tape| (tape.frames(), tape.broken)))
        .unwrap_or((0, true))
}

fn heard_within(ms: u64) -> Result<bool, String> {
    let waited = Instant::now();
    while waited.elapsed() < Duration::from_millis(ms) {
        if TAPE
            .lock()
            .is_ok_and(|tape| tape.as_ref().is_some_and(|tape| tape.heard))
        {
            return Ok(true);
        }
        wait(10)?;
    }
    Ok(false)
}

fn take_tape() -> Tape {
    TAPE.lock()
        .ok()
        .and_then(|mut tape| tape.take())
        .unwrap_or(Tape {
            broken: true,
            ..Tape::default()
        })
}

/// Up to three places to check from, each with steady sound around it so a
/// small error still lands in it, and changing sound after it to match on.
fn probe_points(song: &[f32]) -> Vec<usize> {
    const STEP: usize = SAMPLE_RATE as usize / 100;
    let levels: Vec<f32> = song
        .as_chunks::<{ STEP * 2 }>()
        .0
        .iter()
        .map(|bin| bin.iter().map(|sample| sample.abs()).sum::<f32>() / (STEP * 2) as f32)
        .collect();
    let guard = 20;
    let span = (PROBE_MS / 10.0) as usize;
    let usable = guard..levels.len().saturating_sub(span + 100);
    if usable.len() < 300 {
        return Vec::new();
    }
    let score = |bin: usize| {
        let steady = levels[bin - guard..bin + guard]
            .iter()
            .copied()
            .fold(f32::MAX, f32::min);
        let ahead = &levels[bin..bin + span];
        let mean = ahead.iter().sum::<f32>() / span as f32;
        let spread = (ahead
            .iter()
            .map(|level| (level - mean).powi(2))
            .sum::<f32>()
            / span as f32)
            .sqrt();
        steady * spread
    };
    let mut points: Vec<usize> = [0.25, 0.5, 0.75]
        .iter()
        .filter_map(|share| {
            let centre = usable.start + (usable.len() as f64 * share) as usize;
            let radius = usable.len() / 8;
            (centre - radius..centre + radius)
                .step_by(2)
                .map(|bin| (score(bin), bin))
                .filter(|(score, _)| *score > 0.0)
                .max_by(|a, b| a.0.total_cmp(&b.0))
                .map(|(_, bin)| bin * STEP)
        })
        .collect();
    points.dedup();
    points
}

/// Where a moment played from `point` sits in `song`, relative to `point`,
/// when its sound clearly matches from its very first frame.
fn locate(song: &[f32], heard: &[f32], point: usize) -> Option<i64> {
    let total = song.len() / 2;
    let from = point.saturating_sub(frame_at(PROBE_BACK_MS));
    let to = (point + frame_at(PROBE_AHEAD_MS) + heard.len() / 2).min(total);
    let (lag, matched) = best_match(&envelope(&song[from * 2..to * 2]), &envelope(heard))?;
    if matched < PROBE_MATCH {
        return None;
    }
    let mono: Vec<f32> = heard
        .as_chunks::<2>()
        .0
        .iter()
        .map(|[left, right]| left + right)
        .collect();
    let exact = refine_in(song, &mono, (from + lag * BIN_FRAMES) as i64);
    // A stale bit of earlier audio ahead of the seek would put the first
    // sound somewhere else; such a play says nothing about the timing.
    let head = frame_at(30.0);
    let start = usize::try_from(exact).ok()?;
    let recorded: Vec<f32> = song
        .get(start * 2..(start + head) * 2)?
        .as_chunks::<2>()
        .0
        .iter()
        .map(|[left, right]| left + right)
        .collect();
    if correlation(&recorded, mono.get(..head)?) < 0.5 {
        return None;
    }
    Some(exact - point as i64)
}

/// Lag (in envelope bins) and match of the best fit of `heard` in `recorded`.
fn best_match(recorded: &[f32], heard: &[f32]) -> Option<(usize, f32)> {
    let count = heard.len();
    if count < 100 || recorded.len() < count {
        return None;
    }
    let mean = heard.iter().sum::<f32>() / count as f32;
    let heard: Vec<f32> = heard.iter().map(|value| value - mean).collect();
    let norm = heard.iter().map(|value| value * value).sum::<f32>().sqrt();
    if norm < 1e-6 {
        return None;
    }
    let mut best: Option<(usize, f32)> = None;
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
        let matched = dot / (norm * power.sqrt());
        if best.is_none_or(|(_, best)| matched > best) {
            best = Some((lag, matched));
        }
    }
    best
}

fn correlation(a: &[f32], b: &[f32]) -> f32 {
    let dot: f32 = a.iter().zip(b).map(|(a, b)| a * b).sum();
    let power = a.iter().map(|a| a * a).sum::<f32>() * b.iter().map(|b| b * b).sum::<f32>();
    if power <= 0.0 {
        0.0
    } else {
        dot / power.sqrt()
    }
}

/// The checks' common answer; checks that disagree mean the pass itself
/// skipped or stalled somewhere, so its timing can't be trusted.
fn agreed(found: &[i64]) -> Result<Option<i64>, String> {
    if found.len() < 2 {
        return Ok(found.first().copied());
    }
    let mut sorted = found.to_vec();
    sorted.sort_unstable();
    let median = sorted[sorted.len() / 2];
    let close: Vec<i64> = sorted
        .into_iter()
        .filter(|shift| (shift - median).abs() <= frame_at(10.0) as i64)
        .collect();
    if close.len() >= 2 {
        Ok(Some(close[close.len() / 2]))
    } else {
        Err(
            "playback stuttered while recording, so its timing couldn't be checked. Try again."
                .into(),
        )
    }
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
        // Its ends are fades, kept but open to better audio.
        assert!(
            (covered[0][0] - (1200.0 + SOFT_MS)).abs() < 1.0,
            "{covered:?}"
        );
        assert!(
            (covered[0][1] - (2200.0 - SOFT_MS)).abs() < 1.0,
            "{covered:?}"
        );
        let samples = recording.samples();
        assert_eq!(samples[frame_at(1210.0) * 2], 0.5);
        assert_eq!(samples[frame_at(2190.0) * 2], 0.5);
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
        // The last of it is the fade-out, kept but open to better audio.
        assert!(
            (covered[0][1] - (1000.0 - SOFT_MS)).abs() < 1.0,
            "{covered:?}"
        );
        assert_eq!(recording.samples()[frame_at(990.0) * 2], 0.5);
    }

    fn feed(
        placer: &mut Placer,
        recording: &Recording,
        report: &Report,
        start_at: f64,
        packets: usize,
        sound: impl Fn(i64) -> f32,
    ) {
        for step in 0..packets {
            let at = start_at + step as f64 * 10.0;
            let stereo = (step as i64 * 441..(step as i64 + 1) * 441)
                .flat_map(|index| [sound(index), sound(index)])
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

    #[test]
    fn silence_before_a_late_pause_report_is_not_recorded() {
        let recording = Recording::new("spotify:track:x".into(), 10_000.0);
        let mut placer = Placer::default();
        let playing = report(0.0, 0.0, true);
        // Sound for 600 ms, then the stream goes quiet 400 ms before the
        // pause is reported.
        feed(&mut placer, &recording, &playing, 200.0, 100, |index| {
            if index < 441 * 60 { varied(index) } else { 0.0 }
        });
        placer.packet(
            &recording,
            Some(report(1200.0, 1200.0, false)),
            packet(1210.0, 0.0),
            false,
        );
        placer.finish(&recording);
        let covered = recording.covered_ms();
        assert_eq!(covered.len(), 1, "{covered:?}");
        assert!(covered[0][1] <= 800.0, "{covered:?}");
    }

    #[test]
    fn a_resume_lands_where_its_sound_starts_not_where_reports_say() {
        let recording = Recording::new("spotify:track:x".into(), 20_000.0);
        let mut placer = Placer::default();
        placer.packet(
            &recording,
            Some(report(1500.0, 9_000.0, false)),
            packet(9_000.0, 0.0),
            false,
        );
        // Asked to play from 1.5 s at 10 s; the sound starts 300 ms later.
        let resumed = report(1500.0, 10_000.0, true);
        let lag = frame_at(300.0) as i64;
        let from = frame_at(1500.0) as i64;
        feed(&mut placer, &recording, &resumed, 10_000.0, 400, |index| {
            if index < lag {
                0.0
            } else {
                varied(from + index - lag)
            }
        });
        placer.finish(&recording);
        let samples = recording.samples();
        for ms in [1700.0, 3000.0, 4500.0] {
            let at = frame_at(ms);
            assert_eq!(samples[at * 2], varied(at as i64), "{ms} ms");
        }
    }

    /// Plays a song from its start: faint noise from 400 ms, music from
    /// 1,880 ms, all `late` ms after Soloist's report of it.
    fn played_with_silent_intro(recording: &Recording, late: f64) {
        let mut placer = Placer::default();
        placer.packet(
            recording,
            Some(report(0.0, 0.0, false)),
            packet(0.0, 0.0),
            false,
        );
        let started = report(0.0, 1000.0, true);
        for step in 1..800 {
            let at = f64::from(step) * 10.0;
            let first = ((at - 1000.0 - late) * 44.1).round() as i64;
            let stereo = (first..first + 441)
                .flat_map(|frame| {
                    let sample = match frame as f64 / 44.1 {
                        ms if ms < 400.0 => 0.0,
                        ms if ms < 1880.0 => 1e-5,
                        _ => varied(frame),
                    };
                    [sample; 2]
                })
                .collect();
            let report = if at < 1000.0 {
                report(0.0, 0.0, false)
            } else {
                started.clone()
            };
            placer.packet(
                recording,
                Some(report),
                Packet {
                    at,
                    stereo,
                    gain: 1.0,
                    frame: 0,
                },
                false,
            );
        }
        placer.finish(recording);
    }

    #[test]
    fn a_song_opening_in_silence_lands_on_its_own_timing() {
        for late in [-400.0, 0.0, 250.0] {
            let recording = Recording::new("spotify:track:x".into(), 10_000.0);
            recording.set_intro_ms(1880.0);
            played_with_silent_intro(&recording, late);
            let samples = recording.samples();
            for ms in [2100.0, 3000.0, 5000.0] {
                let frame = frame_at(ms) as i64;
                let off = (-44..=44).find(|off| {
                    (0..441).all(|step| {
                        samples[(frame + step + off) as usize * 2] == varied(frame + step)
                    })
                });
                assert!(
                    off.is_some(),
                    "{ms} ms is over 1 ms off when the audio is {late} ms late"
                );
            }
            drop(samples);
            assert_eq!(recording.covered_ranges()[0].start, 0);
            assert!((recording.shift_ms() + late as i64).abs() <= 2);
        }
    }

    #[test]
    fn a_synced_song_opening_in_silence_is_placed_by_its_intro() {
        let mut song = vec![1e-5; frame_at(1480.0) * 2];
        song.extend(stereo(0..44_100));
        let lead = intro_lead(&song, 1880.0);
        assert!((ms_of(lead) - 400.0).abs() < 1.0);
    }

    #[test]
    fn a_report_correction_mid_song_leaves_no_hole() {
        let recording = Recording::new("spotify:track:x".into(), 20_000.0);
        let mut placer = Placer::default();
        let playing = report(0.0, 0.0, true);
        let from = frame_at(200.0) as i64;
        feed(&mut placer, &recording, &playing, 200.0, 300, |index| {
            varied(from + index)
        });
        // Soloist corrects itself by 250 ms; the sound carries straight on.
        let corrected = report(3250.0, 3000.0, true);
        let next = from + 300 * 441;
        feed(&mut placer, &recording, &corrected, 3200.0, 300, |index| {
            varied(next + index)
        });
        placer.finish(&recording);
        let covered = recording.covered_ms();
        assert_eq!(covered.len(), 1, "{covered:?}");
        let at = frame_at(4500.0);
        assert_eq!(recording.samples()[at * 2], varied(at as i64));
    }

    #[test]
    fn a_stretch_running_into_recorded_audio_fills_the_gap_in_line() {
        let recording = Recording::new("spotify:track:x".into(), 30_000.0);
        let mut placer = Placer::default();
        let later = frame_at(8000.0) as i64;
        feed(
            &mut placer,
            &recording,
            &report(7800.0, 0.0, true),
            200.0,
            600,
            |index| varied(later + index),
        );
        // Reports put this one 120 ms late, and it plays without a clean start.
        let earlier = frame_at(5000.0) as i64;
        feed(
            &mut placer,
            &recording,
            &report(5000.0 - 200.0 + 120.0, 20_000.0, true),
            20_200.0,
            700,
            |index| varied(earlier + index),
        );
        placer.finish(&recording);
        let samples = recording.samples();
        for ms in [5500.0, 7000.0, 7990.0] {
            let at = frame_at(ms);
            assert_eq!(samples[at * 2], varied(at as i64), "{ms} ms");
        }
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
    fn a_stretch_unlike_the_recording_leaves_it_alone() {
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
        let at = frame_at(2000.0);
        assert_eq!(recording.samples()[at * 2], song(at as i64));
    }

    #[test]
    fn a_stretch_seconds_off_still_finds_its_place() {
        let recording = Recording::new("spotify:track:x".into(), 20_000.0);
        let mut placer = Placer::default();
        played_as(
            &mut placer,
            &recording,
            &report(0.0, 0.0, true),
            frame_at(200.0) as i64,
            varied,
        );
        // Soloist says 4 s, but plays from 1.5 s.
        let seeked = report(4000.0, 10_000.0, true);
        played_as(
            &mut placer,
            &recording,
            &seeked,
            frame_at(1500.0) as i64,
            varied,
        );
        placer.finish(&recording);
        assert!(
            (recording.shift_ms() + 2700).abs() <= 2,
            "{}",
            recording.shift_ms()
        );
    }

    fn mix(mut value: u64) -> u64 {
        value = value.wrapping_add(0x9e37_79b9_7f4a_7c15);
        value = (value ^ (value >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        value = (value ^ (value >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        value ^ (value >> 31)
    }

    /// Music-like sound that never repeats, unlike `song`.
    fn varied(frame: i64) -> f32 {
        let loudness = (mix((frame / 3000) as u64 ^ 0xa5a5) % 1000) as f32 / 1000.0;
        let noise = (mix(frame as u64) % 2000) as f32 / 1000.0 - 1.0;
        loudness * noise
    }

    fn stereo(frames: std::ops::Range<i64>) -> Vec<f32> {
        frames
            .flat_map(|frame| [varied(frame), varied(frame)])
            .collect()
    }

    #[test]
    fn the_tape_starts_at_the_first_sound() {
        let mut tape = Tape {
            limit: 10,
            ..Tape::default()
        };
        tape.add(&[0.0; 8], None, 2.0, false);
        assert!(!tape.heard);
        tape.add(&[0.0, 0.0, 0.1, 0.2, 0.3, 0.4], Some(2), 2.0, false);
        assert_eq!(tape.stereo, vec![0.2, 0.4, 0.6, 0.8]);
        tape.add(&[0.0; 40], None, 1.0, true);
        assert!(tape.broken);
        assert_eq!(tape.frames(), 10);
    }

    #[test]
    fn a_check_finds_how_far_the_pass_sits_from_the_song() {
        // The pass began at the first sound, 300 ms into the song.
        let lead = frame_at(300.0) as i64;
        let total = frame_at(30_000.0) as i64;
        let pass = stereo(lead..total);
        let point = frame_at(12_000.0);
        let heard = stereo(point as i64..point as i64 + frame_at(2000.0) as i64);
        assert_eq!(locate(&pass, &heard, point), Some(-lead));
    }

    #[test]
    fn a_check_that_starts_with_stale_audio_says_nothing() {
        let total = frame_at(30_000.0) as i64;
        let pass = stereo(0..total);
        let point = frame_at(12_000.0);
        let mut heard = stereo(frame_at(20_000.0) as i64..frame_at(20_100.0) as i64);
        heard.extend(stereo(
            point as i64 + frame_at(100.0) as i64..point as i64 + frame_at(2000.0) as i64,
        ));
        assert_eq!(locate(&pass, &heard, point), None);
    }

    #[test]
    fn a_synced_recording_lands_on_the_songs_own_timing() {
        // The song opens with 700 ms of silence, so the pass starts there.
        let lead = frame_at(700.0) as i64;
        let total = frame_at(60_000.0) as i64;
        let pass = stereo(lead..total);
        let found: Vec<i64> = probe_points(&pass)
            .into_iter()
            .filter_map(|point| {
                let heard = stereo(point as i64..point as i64 + frame_at(2000.0) as i64);
                locate(&pass, &heard, point)
            })
            .collect();
        assert_eq!(found.len(), 3);
        let shift = agreed(&found).unwrap().unwrap();
        let recording = Recording::new("spotify:track:x".into(), 60_000.0);
        recording.write(-shift, &pass);
        let samples = recording.samples();
        for at in [frame_at(5_000.0), frame_at(30_000.0), frame_at(55_000.0)] {
            assert_eq!(samples[at * 2], varied(at as i64), "frame {at}");
        }
    }

    #[test]
    fn checks_must_agree() {
        assert_eq!(agreed(&[]), Ok(None));
        assert_eq!(agreed(&[-500]), Ok(Some(-500)));
        assert_eq!(agreed(&[-500, -510, 9000]), Ok(Some(-500)));
        assert!(agreed(&[-500, 9000]).is_err());
    }

    #[test]
    fn checks_play_from_sounding_places_spread_through_the_song() {
        let pass = stereo(0..frame_at(60_000.0) as i64);
        let points = probe_points(&pass);
        assert_eq!(points.len(), 3);
        assert!(points.windows(2).all(|pair| pair[0] < pair[1]));
        assert!(probe_points(&vec![0.0; frame_at(60_000.0) * 2]).is_empty());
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
        // Its sound starts after a break, so it lands where the seek asked.
        let covered = recording.covered_ms();
        assert!(
            (covered[0][0] - (1500.0 + SOFT_MS)).abs() < 1.0,
            "{covered:?}"
        );
    }

    #[test]
    fn quiet_volume_is_brought_back_to_full_scale() {
        assert!((spotify_gain(1.0) - 1.0).abs() < 1e-6);
        assert!(spotify_gain(0.5) < 0.1);
        assert_eq!(spotify_gain(0.0), 0.0);
    }
}
