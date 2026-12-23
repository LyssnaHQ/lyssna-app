//! Where estimated timing can lean on the song itself: the boundaries in
//! Spotify's analysis, in milliseconds.

use serde_json::Value;

#[derive(Clone, Copy, Debug)]
struct Beat {
    start: f64,
    duration: f64,
}

#[derive(Clone, Copy, Debug)]
struct Segment {
    start: f64,
    duration: f64,
    loudness_max: f64,
    loudness_start: Option<f64>,
    loudness_end: Option<f64>,
}

#[derive(Debug, Default)]
pub struct Audio {
    beats: Vec<Beat>,
    segments: Vec<Segment>,
}

/// Further than this from the estimate, a boundary belongs to other words.
const REACH: f64 = 0.42;

fn quietness(decibels: f64) -> f64 {
    ((-decibels - 10.0) / 25.0).clamp(0.0, 1.0)
}

impl Audio {
    pub fn parse(text: &str) -> Option<Self> {
        let analysis: Value = serde_json::from_str(text).ok()?;
        let list = |key: &str| analysis[key].as_array().map_or(&[][..], Vec::as_slice);
        let beats = list("beats")
            .iter()
            .filter_map(|beat| {
                Some(Beat {
                    start: beat["start"].as_f64()?,
                    duration: beat["duration"].as_f64()?,
                })
            })
            .collect();
        let segments: Vec<_> = list("segments")
            .iter()
            .filter_map(|segment| {
                Some(Segment {
                    start: segment["start"].as_f64()?,
                    duration: segment["duration"].as_f64()?,
                    loudness_max: segment["loudness_max"].as_f64()?,
                    loudness_start: segment["loudness_start"].as_f64(),
                    loudness_end: segment["loudness_end"].as_f64(),
                })
            })
            .collect();
        (!segments.is_empty()).then_some(Self { beats, segments })
    }

    /// How quiet the song gets around `time`, from 0 to 1.
    fn pause(&self, time: f64) -> f64 {
        let at = self
            .segments
            .partition_point(|segment| segment.start + segment.duration < time);
        let Some(current) = self
            .segments
            .get(at)
            .filter(|segment| segment.start <= time)
        else {
            return 0.0;
        };
        let after = self.segments.get(at + 1).map_or(0.0, |next| {
            quietness(next.loudness_start.unwrap_or(next.loudness_max))
        });
        quietness(current.loudness_end.unwrap_or(current.loudness_max)).max(after)
    }

    /// The segment or beat edge nearest `target` between two times, favouring
    /// quiet ones, and more so where the singer is likely to breathe.
    pub fn boundary(&self, from_ms: f64, to_ms: f64, target_ms: f64, pause: bool) -> Option<f64> {
        let (from, to, target) = (
            from_ms / 1000.0 + 0.12,
            to_ms / 1000.0 - 0.08,
            target_ms / 1000.0,
        );
        if to <= from {
            return None;
        }
        let segments = self.segments.iter().map(|s| (s.start + s.duration, false));
        let beats = self.beats.iter().map(|b| (b.start + b.duration, true));
        segments
            .chain(beats)
            .filter(|(time, _)| (from..=to).contains(time) && (time - target).abs() <= REACH)
            .map(|(time, beat)| {
                let quiet = self.pause(time);
                let penalty = match (pause, beat, quiet >= 0.2) {
                    (true, true, _) => 0.3,
                    (true, false, true) | (false, false, true) => 0.0,
                    (true, false, false) => 0.22,
                    (false, true, true) => 0.1,
                    (false, true, false) => 0.18,
                    (false, false, false) => 0.08,
                };
                let bias = quiet * if pause { 0.16 } else { 0.08 };
                ((time - target).abs() + penalty - bias, time)
            })
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .map(|(_, time)| (time * 1000.0).round())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn audio() -> Audio {
        Audio::parse(
            r#"{"beats":[{"start":0,"duration":1.05},{"start":1.05,"duration":1}],
                "segments":[
                    {"start":0,"duration":1.2,"loudness_max":-5,"loudness_end":-40},
                    {"start":1.2,"duration":1.8,"loudness_max":-5,"loudness_start":-6}
                ]}"#,
        )
        .unwrap()
    }

    #[test]
    fn a_breath_wins_over_a_nearer_beat() {
        assert_eq!(audio().boundary(0.0, 3000.0, 1050.0, true), Some(1200.0));
        assert_eq!(audio().boundary(0.0, 3000.0, 2050.0, false), Some(2050.0));
    }

    #[test]
    fn far_or_missing_boundaries_change_nothing() {
        assert_eq!(audio().boundary(0.0, 3000.0, 600.0, false), None);
        assert_eq!(audio().boundary(1000.0, 1100.0, 1050.0, true), None);
        assert!(Audio::parse("{}").is_none());
    }
}
