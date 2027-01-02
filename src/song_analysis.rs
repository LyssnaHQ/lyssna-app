//! Spotify's analysis of a song: its beats and the loudness and pitch of each
//! short segment. Asked for only where the sound itself is not at hand.

use std::{
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};

use anyhow::{Context, Result, ensure};
use librespot_core::{Session, SpotifyUri};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Interval {
    pub start: f64,
    pub duration: f64,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Segment {
    pub start: f64,
    pub duration: f64,
    pub loudness_start: f64,
    pub loudness_max: f64,
    pub loudness_max_time: f64,
    pub loudness_end: Option<f64>,
    pub pitches: Vec<f32>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Overall {
    pub duration: f64,
    pub tempo: f64,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Analysis {
    pub track: Overall,
    pub beats: Vec<Interval>,
    pub segments: Vec<Segment>,
}

// The quietest level the analysis reports.
const SILENT_DB: f64 = -60.0;

impl Analysis {
    /// Where a song that opens in silence first makes a sound.
    pub fn silent_intro_ms(&self) -> Option<f64> {
        let first = self
            .segments
            .iter()
            .position(|segment| segment.loudness_max > SILENT_DB)?;
        (first > 0).then(|| self.segments[first].start * 1000.0)
    }
}

const KEPT: usize = 3;
type Kept = Vec<(String, Arc<Analysis>)>;
static RECENT: LazyLock<Mutex<Kept>> = LazyLock::new(Default::default);

pub async fn load(session: &Session, uri: &str) -> Result<Arc<Analysis>> {
    let SpotifyUri::Track { id } = SpotifyUri::from_uri(uri)? else {
        anyhow::bail!("Only songs have an analysis");
    };
    let id = id.to_base62();
    let recent = || RECENT.lock().unwrap_or_else(|error| error.into_inner());
    if let Some((_, found)) = recent().iter().find(|(key, _)| *key == id) {
        return Ok(found.clone());
    }
    let endpoint = format!("/audio-attributes/v1/audio-analysis/{id}?format=json");
    let bytes = tokio::time::timeout(
        Duration::from_secs(12),
        session
            .spclient()
            .request_as_json(&reqwest::Method::GET, &endpoint, None, None),
    )
    .await
    .context("Spotify's song analysis timed out")??;
    let analysis: Analysis =
        serde_json::from_slice(&bytes).context("Spotify's song analysis was unreadable")?;
    ensure!(
        !analysis.beats.is_empty() || !analysis.segments.is_empty(),
        "Spotify has no analysis for this song"
    );
    let analysis = Arc::new(analysis);
    let mut kept = recent();
    kept.push((id, analysis.clone()));
    if kept.len() > KEPT {
        kept.remove(0);
    }
    Ok(analysis)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_silent_intro_ends_at_the_first_segment_with_sound() {
        let segment = |start, loudness_max| Segment {
            start,
            loudness_max,
            ..Default::default()
        };
        let silent = Analysis {
            segments: vec![segment(0.0, -60.0), segment(1.874, -8.0)],
            ..Default::default()
        };
        assert_eq!(silent.silent_intro_ms(), Some(1874.0));
        let sounding = Analysis {
            segments: vec![segment(0.0, -16.8), segment(0.464, -18.4)],
            ..Default::default()
        };
        assert_eq!(sounding.silent_intro_ms(), None);
        assert_eq!(Analysis::default().silent_intro_ms(), None);
    }

    #[test]
    #[ignore = "Uses saved native sign-in to read one song's analysis; never writes"]
    fn live_analysis_has_beats_and_segments() {
        crate::native::with_live_session(async |session: &Session| {
            let found = load(session, "spotify:track:7qiZfU4dY1lWllzX7mPBI3")
                .await
                .expect("Song analysis failed");
            println!(
                "beats {} segments {} tempo {}",
                found.beats.len(),
                found.segments.len(),
                found.track.tempo
            );
            assert!(found.beats.len() > 100 && found.segments.len() > 100);
        });
    }
}
