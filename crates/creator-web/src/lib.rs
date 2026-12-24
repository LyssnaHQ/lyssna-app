#![allow(dead_code)]

#[path = "../../../src/beat.rs"]
mod beat;
#[path = "../../../src/lyric_parse.rs"]
mod lyric_parse;
#[path = "../../../src/pcm_dsp.rs"]
mod pcm_dsp;
/// The app's own module also fetches; parsed lyrics only carry this.
mod unison {
    use serde::{Deserialize, Serialize};

    #[derive(Clone, Default, Serialize, Deserialize, Debug, PartialEq)]
    pub struct Submitter {
        pub key: String,
        pub name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pub avatar: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pub video: Option<String>,
    }
}

use std::cell::RefCell;
use std::collections::HashMap;
use wasm_bindgen::prelude::*;

use pcm_dsp::{PitchScale, SpectrogramScales, VolumeScale};

thread_local! {
    static FILES: RefCell<HashMap<u32, Vec<f32>>> = RefCell::new(HashMap::new());
    static NEXT: RefCell<u32> = const { RefCell::new(1) };
}

fn with_file<T>(id: u32, run: impl FnOnce(&[f32]) -> T) -> Result<T, JsError> {
    FILES.with(|files| {
        files
            .borrow()
            .get(&id)
            .map(|stereo| run(stereo))
            .ok_or_else(|| JsError::new("The audio file is no longer loaded"))
    })
}

/// Same rules as the desktop's `parse_lyric_file`; returns the lyrics as JSON.
#[wasm_bindgen]
pub fn parse_lyric_file(
    filename: &str,
    contents: &str,
    duration_ms: f64,
) -> Result<String, JsError> {
    if contents.len() > 2_000_000 {
        return Err(JsError::new("Lyric file exceeds 2 MB"));
    }
    let duration_ms = duration_ms.max(0.0) as u64;
    let lyrics = if filename.to_ascii_lowercase().ends_with(".lrc") {
        lyric_parse::parse_lrc(contents, duration_ms)
    } else {
        lyric_parse::parse_ttml(contents, duration_ms)
    }
    .map_err(|problem| JsError::new(&format!("{problem:#}")))?;
    serde_json::to_string(&lyrics).map_err(|problem| JsError::new(&problem.to_string()))
}

/// Keeps 44.1 kHz interleaved stereo for the calls below.
#[wasm_bindgen]
pub fn load_audio(stereo: Vec<f32>) -> Result<u32, JsError> {
    if stereo.is_empty() {
        return Err(JsError::new("The file contains no audio"));
    }
    let id = NEXT.with(|next| {
        let mut next = next.borrow_mut();
        *next += 1;
        *next - 1
    });
    FILES.with(|files| files.borrow_mut().insert(id, stereo));
    Ok(id)
}

#[wasm_bindgen]
pub fn release_audio(id: u32) {
    FILES.with(|files| files.borrow_mut().remove(&id));
}

#[wasm_bindgen]
pub fn audio_duration(id: u32) -> Result<f64, JsError> {
    with_file(id, pcm_dsp::pcm_duration)
}

#[wasm_bindgen]
pub fn peaks(id: u32, buckets: usize) -> Result<Vec<u8>, JsError> {
    with_file(id, |stereo| pcm_dsp::pcm_peaks(stereo, buckets))
}

#[wasm_bindgen]
pub fn spectrogram(
    id: u32,
    from_ms: f64,
    to_ms: f64,
    columns: usize,
    rows: usize,
    log_pitch: bool,
    log_volume: bool,
    voice: Option<bool>,
) -> Result<Vec<u8>, JsError> {
    let scales = SpectrogramScales {
        pitch: if voice == Some(true) {
            PitchScale::Voice
        } else if log_pitch {
            PitchScale::Log
        } else {
            PitchScale::Linear
        },
        volume: if log_volume {
            VolumeScale::Log
        } else {
            VolumeScale::Linear
        },
    };
    with_file(id, |stereo| {
        pcm_dsp::TileAudio::of_file(stereo, from_ms, to_ms, scales.pitch)
            .draw(columns, rows, scales)
    })
}

#[wasm_bindgen]
pub fn clip(id: u32, from_ms: f64, to_ms: f64) -> Result<Vec<f32>, JsError> {
    with_file(id, |stereo| pcm_dsp::pcm_clip(stereo, from_ms, to_ms))
}

/// Each onset's time and strength one after the other, then the audio length read.
#[wasm_bindgen]
pub fn onsets(id: u32) -> Result<Vec<f64>, JsError> {
    with_file(id, |stereo| {
        let (onsets, audio_ms) = pcm_dsp::pcm_onsets(stereo);
        let mut flat: Vec<f64> = onsets
            .iter()
            .flat_map(|onset| [onset.at, onset.strength])
            .collect();
        flat.push(audio_ms as f64);
        flat
    })
}
