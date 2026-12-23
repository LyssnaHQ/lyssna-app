//! Experimental word sync: estimated timing for line-synced and static lyrics.
//!
//! Reimplements the behaviour of Spicy Lyrics' ExperimentalWordSync
//! (iPixelGalaxy/spicy-lyrics, AGPL-3.0) for Lyssna's lyric model. Each
//! line's time is spread over its words by letter weight, and a line whose
//! end runs straight into the next line but lasts far longer than its words
//! need is trimmed to a speech-rate estimate. Static lyrics use the track
//! duration and text weights to estimate lines first. These estimates do not
//! detect vocals or instrumental sections. Apple Music syllables that hold
//! several words are split into words. Bracketed parts become background
//! vocals: in estimated lines they take their share of the line's time, and
//! in word-timed lines they keep the timing of the words they came from.
//!
//! Lyrics travel as JSON so fields this module doesn't know pass through.

use crate::audio::Audio;
use serde_json::{Map, Value, json};

const OPENERS: [char; 5] = ['(', '[', '{', '\u{FF08}', '\u{3010}'];
const CLOSERS: [char; 5] = [')', ']', '}', '\u{FF09}', '\u{3011}'];
/// A gap (ms) around a bracketed line that makes it a line of its own.
const LONE_GAP_MS: f64 = 350.0;
/// Line ends this close (ms) to the next start look auto-filled, not sung.
const SUSPICIOUS_END_MS: f64 = 50.0;
const VOCABLES: [&str; 17] = [
    "oh", "ooh", "oooh", "whoa", "woah", "ah", "aah", "ha", "hey", "yeah", "ya", "na", "la", "da",
    "dum", "doo", "wo",
];

#[derive(Debug, Clone, PartialEq)]
pub struct Unit {
    pub text: String,
    pub part_of_word: bool,
}

struct Segment {
    background: bool,
    text: String,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Range {
    pub start: f64,
    pub end: f64,
}

// JavaScript's Math.round: halves go up, also below zero.
fn round(value: f64) -> f64 {
    (value + 0.5).floor()
}

// JavaScript's \s also covers the byte order mark.
fn is_space(c: char) -> bool {
    c.is_whitespace() || c == '\u{FEFF}'
}

fn is_bracket(c: char) -> bool {
    OPENERS.contains(&c) || CLOSERS.contains(&c)
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

pub fn normalize(text: &str) -> String {
    text.split(is_space)
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn str_of(value: &Value) -> &str {
    value.as_str().unwrap_or("")
}

fn num(value: &Value) -> f64 {
    value.as_f64().unwrap_or(0.0)
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|n| n != 0.0),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

fn words_of(line: &Value) -> &[Value] {
    line["words"].as_array().map_or(&[], Vec::as_slice)
}

/// Letters that take time to sing; punctuation and spaces do not.
pub fn text_weight(text: &str) -> f64 {
    const SILENT: &str = ".,!?;:'\"()[]{}-—–…@#$%^&*~`";
    let compact: String = text
        .chars()
        .filter(|c| !SILENT.contains(*c) && !is_space(*c))
        .collect();
    let length = match utf16_len(&compact) {
        0 => utf16_len(text.trim_matches(is_space)),
        n => n,
    };
    length.max(1) as f64
}

/// The end of a bracketed group opened at `start`, holding at least one
/// character and no bracket of its own kind.
fn group_end(chars: &[char], start: usize) -> Option<usize> {
    let kind = OPENERS.iter().position(|&c| c == chars[start])?;
    let (open, close) = (OPENERS[kind], CLOSERS[kind]);
    let mut at = start + 1;
    while at < chars.len() && chars[at] != open && chars[at] != close {
        at += 1;
    }
    (at < chars.len() && chars[at] == close && at > start + 1).then_some(at + 1)
}

fn bracketed_only(text: &str) -> bool {
    let chars: Vec<char> = text.chars().collect();
    !chars.is_empty() && group_end(&chars, 0) == Some(chars.len())
}

/// Text split around its bracketed groups, which are kept.
fn bracket_split(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut parts = Vec::new();
    let (mut from, mut at) = (0, 0);
    while at < chars.len() {
        if let Some(end) = group_end(&chars, at) {
            parts.push(chars[from..at].iter().collect());
            parts.push(chars[at..end].iter().collect());
            from = end;
            at = end;
        } else {
            at += 1;
        }
    }
    parts.push(chars[from..].iter().collect());
    parts
}

fn segments(text: &str) -> Vec<Segment> {
    let normalized = normalize(text);
    if normalized.is_empty() {
        return Vec::new();
    }
    let mut result = Vec::new();
    for part in bracket_split(&normalized) {
        let piece = normalize(&part);
        if piece.is_empty() {
            continue;
        }
        if bracketed_only(&piece) {
            let chars: Vec<char> = piece.chars().collect();
            let inner = normalize(&chars[1..chars.len() - 1].iter().collect::<String>());
            if !inner.is_empty() {
                result.push(Segment {
                    background: true,
                    text: inner,
                });
            }
        } else {
            result.push(Segment {
                background: false,
                text: piece,
            });
        }
    }
    if result.is_empty() {
        result.push(Segment {
            background: false,
            text: normalized,
        });
    }
    result
}

fn strip_brackets(text: &str) -> String {
    normalize(
        &text
            .chars()
            .map(|c| if is_bracket(c) { ' ' } else { c })
            .collect::<String>(),
    )
}

fn capitalize(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut done = false;
    for c in text.chars() {
        if !done && c.is_alphabetic() {
            out.extend(c.to_uppercase());
            done = true;
        } else {
            out.push(c);
        }
    }
    out
}

fn all_background(text: &str) -> bool {
    let parts = segments(text);
    !parts.is_empty() && parts.iter().all(|part| part.background)
}

/// Text without its bracketed parts, or as it is when it has none.
fn lead_text(text: &str) -> String {
    let parts = segments(text);
    if !parts.iter().any(|part| part.background) {
        return text.to_owned();
    }
    parts
        .iter()
        .filter(|part| !part.background)
        .map(|part| part.text.as_str())
        .collect::<Vec<_>>()
        .join(" ")
}

fn joined_text(words: &[Value]) -> String {
    words.iter().map(|word| str_of(&word["text"])).collect()
}

/// A background vocal split off `line`, timed with its own words.
fn backing_line(line: &Value, words: Vec<Value>) -> Value {
    let mut out = line.as_object().cloned().unwrap_or_default();
    out.insert("start_ms".into(), words[0]["start_ms"].clone());
    out.insert("end_ms".into(), words[words.len() - 1]["end_ms"].clone());
    out.insert("text".into(), joined_text(&words).into());
    out.insert("words".into(), Value::Array(words));
    out.insert("translation".into(), "".into());
    out.insert("romanization".into(), "".into());
    for key in ["romanization_words", "reading", "section", "section_singer"] {
        out.remove(key);
    }
    out.insert("background".into(), true.into());
    Value::Object(out)
}

/// A line sung only in brackets stays a line of its own when its neighbours
/// are bracketed too, or when it stands apart in a gap.
fn keeps_own_line(lines: &[&Value], index: usize) -> bool {
    let previous = index.checked_sub(1).map(|at| lines[at]);
    let line = lines[index];
    let next = lines.get(index + 1).copied();
    if previous.is_some_and(|p| all_background(str_of(&p["text"])))
        || next.is_some_and(|n| all_background(str_of(&n["text"])))
    {
        return true;
    }
    previous.is_some_and(|p| num(&line["start_ms"]) - num(&p["end_ms"]) > LONE_GAP_MS)
        || next.is_some_and(|n| num(&n["start_ms"]) - num(&line["end_ms"]) > LONE_GAP_MS)
}

fn hyphen_units(token: &str) -> Vec<Unit> {
    let parts: Vec<&str> = token
        .split('-')
        .map(|part| part.trim_matches(is_space))
        .collect();
    let whole = || {
        vec![Unit {
            text: token.to_owned(),
            part_of_word: false,
        }]
    };
    if parts.len() == 1 {
        return whole();
    }
    let last = parts.len() - 1;
    let units: Vec<Unit> = parts
        .iter()
        .enumerate()
        .filter(|(_, part)| !part.is_empty())
        .map(|(index, part)| Unit {
            text: if index < last {
                format!("{part}-")
            } else {
                (*part).to_owned()
            },
            part_of_word: index < last,
        })
        .collect();
    if units.is_empty() { whole() } else { units }
}

fn is_hangul(c: char) -> bool {
    matches!(c as u32,
        0x1100..=0x11FF | 0x302E..=0x302F | 0x3131..=0x318E | 0x3200..=0x321E
        | 0x3260..=0x327E | 0xA960..=0xA97C | 0xAC00..=0xD7A3 | 0xD7B0..=0xD7C6
        | 0xD7CB..=0xD7FB | 0xFFA0..=0xFFBE | 0xFFC2..=0xFFC7 | 0xFFCA..=0xFFCF
        | 0xFFD2..=0xFFD7 | 0xFFDA..=0xFFDC)
}

fn is_cjk(c: char) -> bool {
    is_hangul(c)
        || matches!(c as u32,
            // Han
            0x2E80..=0x2E99 | 0x2E9B..=0x2EF3 | 0x2F00..=0x2FD5 | 0x3005 | 0x3007
            | 0x3021..=0x3029 | 0x3038..=0x303B | 0x3400..=0x4DBF | 0x4E00..=0x9FFF
            | 0xF900..=0xFA6D | 0xFA70..=0xFAD9 | 0x16FE2..=0x16FE3 | 0x16FF0..=0x16FF1
            | 0x20000..=0x2A6DF | 0x2A700..=0x2EBE0 | 0x2EBF0..=0x2EE5D
            | 0x2F800..=0x2FA1D | 0x30000..=0x323AF
            // Hiragana
            | 0x3041..=0x3096 | 0x309D..=0x309F | 0x1B001..=0x1B11F | 0x1B132
            | 0x1B150..=0x1B152 | 0x1F200
            // Katakana
            | 0x30A1..=0x30FA | 0x30FD..=0x30FF | 0x31F0..=0x31FF | 0x32D0..=0x32FE
            | 0x3300..=0x3357 | 0xFF66..=0xFF6F | 0xFF71..=0xFF9D | 0x1AFF0..=0x1AFFE
            | 0x1B000 | 0x1B120..=0x1B122 | 0x1B155 | 0x1B164..=0x1B167)
}

#[cfg(target_arch = "wasm32")]
mod segmenter {
    use wasm_bindgen::prelude::*;

    #[wasm_bindgen]
    extern "C" {
        #[wasm_bindgen(js_namespace = Intl)]
        type Segmenter;
        #[wasm_bindgen(constructor, js_namespace = Intl, catch)]
        fn new(locales: &JsValue, options: &JsValue) -> Result<Segmenter, JsValue>;
        #[wasm_bindgen(method)]
        fn segment(this: &Segmenter, text: &str) -> JsValue;
    }

    thread_local! {
        static WORDS: Option<Segmenter> = {
            let options = js_sys::Object::new();
            let _ = js_sys::Reflect::set(&options, &"granularity".into(), &"word".into());
            Segmenter::new(&JsValue::UNDEFINED, &options).ok()
        };
    }

    /// Words as the browser's dictionary finds them, or characters without it.
    pub fn words(text: &str) -> Vec<String> {
        WORDS.with(|segmenter| match segmenter {
            Some(segmenter) => js_sys::Array::from(&segmenter.segment(text))
                .iter()
                .filter_map(|item| {
                    js_sys::Reflect::get(&item, &"segment".into())
                        .ok()?
                        .as_string()
                })
                .collect(),
            None => text.chars().map(String::from).collect(),
        })
    }
}

#[cfg(not(target_arch = "wasm32"))]
mod segmenter {
    pub fn words(text: &str) -> Vec<String> {
        text.chars().map(String::from).collect()
    }
}

fn cjk_units(token: &str, split_hangul: bool) -> Vec<Unit> {
    if !token.chars().any(is_cjk) {
        return hyphen_units(token);
    }
    let pieces: Vec<String> = segmenter::words(token)
        .into_iter()
        .flat_map(|piece| {
            if split_hangul && piece.chars().all(is_hangul) && !piece.is_empty() {
                piece.chars().map(String::from).collect()
            } else {
                vec![piece]
            }
        })
        .filter(|piece| !piece.is_empty())
        .collect();
    let last = pieces.len().saturating_sub(1);
    pieces
        .into_iter()
        .enumerate()
        .map(|(index, text)| Unit {
            text,
            part_of_word: index < last,
        })
        .collect()
}

/// Splits text into timed units: words, hyphen parts and CJK words.
pub fn split_units(text: &str) -> Vec<Unit> {
    let normalized = normalize(text);
    if normalized.is_empty() {
        return Vec::new();
    }
    let spaced = normalized.contains(' ');
    normalized
        .split(' ')
        .flat_map(|token| cjk_units(token, !spaced))
        .filter(|unit| !unit.text.is_empty())
        .collect()
}

/// Splits [start, end) in proportion to weights; the last part ends at end.
pub fn distribute(start: f64, end: f64, weights: &[f64]) -> Vec<Range> {
    let total: f64 = weights.iter().map(|w| w.max(1.0)).sum();
    let duration = (end - start).max(0.0);
    let (mut used, mut cursor) = (0.0, start);
    weights
        .iter()
        .enumerate()
        .map(|(index, weight)| {
            let from = cursor;
            if index == weights.len() - 1 || duration <= 0.0 {
                return Range { start: from, end };
            }
            used += weight.max(1.0);
            cursor = start + round(duration * used / total);
            Range {
                start: from,
                end: cursor,
            }
        })
        .collect()
}

fn word(text: String, range: Range) -> Value {
    json!({ "text": text, "start_ms": range.start, "end_ms": range.end, "estimated": true })
}

/// Words for `text`, using Lyssna's leading-space word convention.
fn build_words(text: &str, start: f64, end: f64) -> Vec<Value> {
    let units = split_units(text);
    let weights: Vec<f64> = units.iter().map(|unit| text_weight(&unit.text)).collect();
    let ranges = distribute(start, end, &weights);
    units
        .iter()
        .enumerate()
        .map(|(index, unit)| {
            let space = index > 0 && !units[index - 1].part_of_word;
            word(
                format!("{}{}", if space { " " } else { "" }, unit.text),
                ranges[index],
            )
        })
        .collect()
}

pub fn is_vocable_line(text: &str) -> bool {
    let normalized = normalize(text).to_lowercase();
    let words = split_units(&normalized);
    if words.is_empty() || words.len() > 5 {
        return false;
    }
    let simple = normalized.split(' ').filter(|w| !w.is_empty()).count();
    let hyphens = normalized.matches('-').count() >= 2;
    words.iter().all(|word| {
        let letters: String = word.text.chars().filter(char::is_ascii_lowercase).collect();
        (1..=5).contains(&letters.len()) && VOCABLES.contains(&letters.as_str())
    }) && (hyphens || simple <= 3)
}

/// How long (ms) a line of text usually takes to sing.
pub fn spoken_duration(text: &str) -> f64 {
    let units = split_units(text);
    if units.is_empty() {
        return 400.0;
    }
    let weight: f64 = units.iter().map(|unit| text_weight(&unit.text)).sum();
    let pause = match normalize(text).chars().last() {
        Some('.' | '!' | '?') => 0.12,
        Some(',' | ';' | ':') => 0.07,
        _ => 0.0,
    };
    (0.18 + units.len() as f64 * 0.16 + weight * 0.045 + pause).max(0.4) * 1000.0
}

/// Line-synced sources often end every line exactly where the next begins.
/// When that end is far later than the words need, finish the words sooner
/// so they do not crawl through an instrumental gap.
pub fn effective_line_end(lines: &[&Value], index: usize, audio: Option<&Audio>) -> f64 {
    let line = lines[index];
    let end = num(&line["end_ms"]);
    let next = lines[index + 1..]
        .iter()
        .find(|item| !truthy(&item["background"]));
    let Some(next) = next else { return end };
    if (end - num(&next["start_ms"])).abs() > SUSPICIOUS_END_MS {
        return end;
    }
    let text = str_of(&line["text"]);
    let background = segments(text).iter().any(|segment| segment.background);
    let vocable = is_vocable_line(text);
    let predicted = spoken_duration(text)
        * if background { 1.2 } else { 1.0 }
        * if vocable { 1.65 } else { 1.0 };
    let threshold = if background { 1.95 } else { 1.6 } * if vocable { 1.42 } else { 1.0 };
    let start = num(&line["start_ms"]);
    if end - start <= predicted * threshold {
        return end;
    }
    let trim = if background {
        1.1
    } else if vocable {
        1.62
    } else {
        1.22
    };
    let sung = end.min(round(start + predicted * trim));
    audio
        .and_then(|audio| audio.boundary(start, end, sung, false))
        .unwrap_or(sung)
}

/// Untimed words need either authored line timing or a valid track duration.
pub fn needs_word_sync(lyrics: &Value, duration_ms: f64) -> bool {
    let Some(lines) = lyrics["lines"].as_array() else {
        return false;
    };
    truthy(lyrics)
        && !truthy(&lyrics["instrumental"])
        && (truthy(&lyrics["synced"]) || (duration_ms.is_finite() && duration_ms > 0.0))
        && lines
            .iter()
            .any(|line| !normalize(str_of(&line["text"])).is_empty())
        && lines.iter().all(|line| words_of(line).is_empty())
}

/// A row split at sentence ends: after .!? and their full-width forms when
/// spaces follow, and straight after full-width ones.
fn sentences(row: &str) -> Vec<String> {
    let chars: Vec<char> = row.chars().collect();
    let mut out = Vec::new();
    let (mut from, mut at) = (0, 0);
    while at < chars.len() {
        let previous = at.checked_sub(1).map(|p| chars[p]);
        if previous.is_some_and(|p| ".!?。！？".contains(p)) && is_space(chars[at]) {
            out.push(chars[from..at].iter().collect());
            while at < chars.len() && is_space(chars[at]) {
                at += 1;
            }
            from = at;
            continue;
        }
        if at > from && previous.is_some_and(|p| "。！？".contains(p)) && !is_space(chars[at]) {
            out.push(chars[from..at].iter().collect());
            from = at;
        }
        at += 1;
    }
    out.push(chars[from..].iter().collect());
    out
}

/// Moves estimated phrases (every other range; pauses lie between) onto the
/// nearest places the song breathes. Targets stay put, so nothing drifts.
fn settle_on_audio(audio: &Audio, phrases: &[Value], ranges: &mut [Range]) {
    let last = ranges.len() - 1;
    let song_end = ranges[last].end;
    let mut sung = 0f64;
    for (index, phrase) in phrases.iter().enumerate() {
        let at = index * 2;
        let Range { start, end } = ranges[at];
        let from = if index == 0 {
            start - 370.0
        } else {
            sung - 60.0
        };
        let begin = audio
            .boundary(from, start + 880.0, start, index > 0)
            .unwrap_or(start)
            .max(sung);
        let pause = str_of(&phrase["text"])
            .chars()
            .last()
            .is_some_and(|c| ",:;.!?。！？".contains(c));
        let finish = if at == last {
            end
        } else {
            let reach = if pause { 830.0 } else { 580.0 };
            audio
                .boundary(begin, (end + reach).min(song_end), end, pause)
                .unwrap_or(end)
        };
        sung = finish.max(begin + (end - start).min(340.0)).min(song_end);
        ranges[at] = Range {
            start: begin.min(sung),
            end: sung,
        };
    }
}

/// Break paragraphs into readable phrases before estimating their time.
fn time_static_lyrics(lyrics: &Value, duration_ms: f64, audio: Option<&Audio>) -> Value {
    let mut phrases: Vec<Value> = Vec::new();
    for line in lyrics["lines"].as_array().into_iter().flatten() {
        let mut texts = Vec::new();
        for row in str_of(&line["text"]).split('\n') {
            let row = row.strip_suffix('\r').unwrap_or(row);
            for sentence in sentences(row) {
                let units = split_units(&sentence);
                for group in units.chunks(10) {
                    let mut chunk = String::new();
                    for (i, unit) in group.iter().enumerate() {
                        if i > 0 && !group[i - 1].part_of_word {
                            chunk.push(' ');
                        }
                        chunk.push_str(&unit.text);
                    }
                    texts.push(chunk);
                }
            }
        }
        texts.retain(|text| !normalize(text).is_empty());
        let single = texts.len() == 1;
        for text in texts {
            let mut phrase = line.as_object().cloned().unwrap_or_default();
            phrase.insert("text".into(), text.into());
            // Translations cannot be aligned to newly split phrases reliably.
            if !single {
                phrase.insert("translation".into(), "".into());
                phrase.insert("romanization".into(), "".into());
            }
            phrases.push(Value::Object(phrase));
        }
    }
    let start = 4000f64.min(duration_ms * 0.05);
    let end = duration_ms - 6000f64.min(duration_ms * 0.05);
    let mut weights = Vec::new();
    for (index, line) in phrases.iter().enumerate() {
        let text = str_of(&line["text"]);
        weights.push(spoken_duration(text));
        if index < phrases.len() - 1 {
            let full_stop = text.chars().last().is_some_and(|c| ".!?。！？".contains(c));
            weights.push(if full_stop { 350.0 } else { 150.0 });
        }
    }
    let mut ranges = distribute(start, end, &weights);
    if let Some(audio) = audio {
        settle_on_audio(audio, &phrases, &mut ranges);
    }
    for (index, line) in phrases.iter_mut().enumerate() {
        line["start_ms"] = ranges[index * 2].start.into();
        line["end_ms"] = ranges[index * 2].end.into();
    }
    let mut out = lyrics.as_object().cloned().unwrap_or_default();
    out.insert("synced".into(), true.into());
    out.insert("estimated_lines".into(), true.into());
    out.insert("lines".into(), Value::Array(phrases));
    Value::Object(out)
}

fn with_lead_romanization(line: &Value, out: &mut Map<String, Value>) {
    if let Some(romanization) = line["romanization"].as_str() {
        out.insert("romanization".into(), lead_text(romanization).into());
    }
    out.remove("romanization_words");
}

/// Converts line-synced or static lyrics to estimated word timing.
pub fn convert_to_word_sync(lyrics: &Value, duration_ms: f64, audio: Option<&Audio>) -> Value {
    if !needs_word_sync(lyrics, duration_ms) {
        return lyrics.clone();
    }
    let timed;
    let lyrics = if truthy(&lyrics["synced"]) {
        lyrics
    } else {
        timed = time_static_lyrics(lyrics, duration_ms, audio);
        &timed
    };
    let estimated_lines = truthy(&lyrics["estimated_lines"]);
    let source: Vec<&Value> = lyrics["lines"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|line| !normalize(str_of(&line["text"])).is_empty())
        .collect();
    let mut output: Vec<Value> = Vec::new();
    for (index, &line) in source.iter().enumerate() {
        let text = str_of(&line["text"]);
        let start = num(&line["start_ms"]);
        let end = if estimated_lines {
            num(&line["end_ms"])
        } else {
            effective_line_end(&source, index, audio)
        };
        let parts = if truthy(&line["background"]) {
            Vec::new()
        } else {
            segments(text)
        };
        if !parts.iter().any(|part| part.background) {
            let words = build_words(&normalize(text), start, end);
            if words.is_empty() {
                continue;
            }
            let mut out = line.as_object().cloned().unwrap_or_default();
            out.insert("end_ms".into(), end.into());
            out.insert("text".into(), joined_text(&words).into());
            out.insert("words".into(), Value::Array(words));
            output.push(Value::Object(out));
            continue;
        }
        // Each part takes its share of the line; bracketed parts become
        // background vocals sung in that share.
        let weights: Vec<f64> = parts.iter().map(|part| text_weight(&part.text)).collect();
        let ranges = distribute(start, end, &weights);
        let mut lead: Vec<Value> = Vec::new();
        let mut backing: Vec<Value> = Vec::new();
        for (at, part) in parts.iter().enumerate() {
            let range = ranges[at];
            if part.background {
                let words = build_words(&capitalize(&part.text), range.start, range.end);
                if !words.is_empty() {
                    backing.push(backing_line(line, words));
                }
                continue;
            }
            let mut words = build_words(&part.text, range.start, range.end);
            if !lead.is_empty()
                && let Some(first) = words.first_mut()
            {
                first["text"] = format!(" {}", str_of(&first["text"])).into();
            }
            lead.extend(words);
        }
        let own_line = |words: Vec<Value>| {
            let mut out = line.as_object().cloned().unwrap_or_default();
            out.insert("start_ms".into(), words[0]["start_ms"].clone());
            out.insert("end_ms".into(), words[words.len() - 1]["end_ms"].clone());
            out.insert("text".into(), joined_text(&words).into());
            out.insert("words".into(), Value::Array(words));
            with_lead_romanization(line, &mut out);
            if truthy(&line["reading"]) {
                let mut reading = line["reading"].clone();
                reading["text"] = lead_text(str_of(&line["reading"]["text"])).into();
                out.insert("reading".into(), reading);
            }
            Value::Object(out)
        };
        if !lead.is_empty() {
            output.push(own_line(lead));
            output.extend(backing);
            continue;
        }
        if backing.is_empty() {
            continue;
        }
        let previous = output
            .iter()
            .rev()
            .find(|item| !truthy(&item["background"]));
        if !keeps_own_line(&source, index)
            && previous.is_some_and(|p| p["opposite"] == line["opposite"])
            && !truthy(&line["section"])
        {
            output.extend(backing);
            continue;
        }
        let words = build_words(&capitalize(&strip_brackets(text)), start, end);
        if !words.is_empty() {
            output.push(own_line(words));
        }
    }
    let mut out = lyrics.as_object().cloned().unwrap_or_default();
    out.insert("lines".into(), Value::Array(output));
    out.insert("estimated_words".into(), true.into());
    Value::Object(out)
}

fn is_apple_music(lyrics: &Value) -> bool {
    matches!(str_of(&lyrics["source"]), "apple_music" | "aml")
}

/// One timed word per sung word, timed by letter weight within the original.
fn split_word(word: &Value) -> Vec<Value> {
    let text = str_of(&word["text"]);
    let units: Vec<Unit> = normalize(text).split(' ').flat_map(hyphen_units).collect();
    if units.len() <= 1 {
        return vec![word.clone()];
    }
    let weights: Vec<f64> = units.iter().map(|unit| text_weight(&unit.text)).collect();
    let ranges = distribute(num(&word["start_ms"]), num(&word["end_ms"]), &weights);
    let leading = if text.starts_with(is_space) { " " } else { "" };
    let trailing = if text.ends_with(is_space) { " " } else { "" };
    let last = units.len() - 1;
    units
        .iter()
        .enumerate()
        .map(|(index, unit)| {
            let before = if index == 0 {
                leading
            } else if units[index - 1].part_of_word {
                ""
            } else {
                " "
            };
            let after = if index == last { trailing } else { "" };
            let mut out = word.clone();
            if let (Some(out), Value::Object(timed)) = (
                out.as_object_mut(),
                self::word(format!("{before}{}{after}", unit.text), ranges[index]),
            ) {
                out.extend(timed);
            }
            out
        })
        .collect()
}

/// Apple Music sometimes times several words as one syllable ("I want you").
/// Like Spicy Lyrics' Apple word splitting (pixels-spicy-lyrics,
/// SplitAppleMusicSyllableWords), each word gets its own share of that time
/// by letter weight, so the highlight moves word by word.
pub fn split_merged_words(lyrics: &Value) -> Value {
    if !is_apple_music(lyrics) {
        return lyrics.clone();
    }
    let mut split = false;
    let lines: Vec<Value> = lyrics["lines"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|line| {
            if !words_of(line).iter().any(|word| split_word(word).len() > 1) {
                return line.clone();
            }
            split = true;
            let mut out = line.clone();
            out["words"] = Value::Array(words_of(line).iter().flat_map(split_word).collect());
            out
        })
        .collect();
    if !split {
        return lyrics.clone();
    }
    let mut out = lyrics.clone();
    out["lines"] = Value::Array(lines);
    out["split_words"] = true.into();
    out
}

/// Where each outermost bracketed part of `chars` starts and ends.
fn bracket_ranges(chars: &[char]) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    let mut open: Vec<(usize, char)> = Vec::new();
    for (index, &c) in chars.iter().enumerate() {
        if let Some(kind) = OPENERS.iter().position(|&o| o == c) {
            open.push((index, CLOSERS[kind]));
        } else if open.last().is_some_and(|&(_, close)| close == c) {
            let (start, _) = open.pop().unwrap_or_default();
            if open.is_empty()
                && !strip_brackets(&chars[start..=index].iter().collect::<String>()).is_empty()
            {
                ranges.push((start, index + 1));
            }
        }
    }
    ranges
}

struct Piece<'a> {
    word: &'a Value,
    text: String,
    from: usize,
    to: usize,
}

struct Separated {
    lead: Vec<Value>,
    backing: Vec<Vec<Value>>,
}

/// Splits a word-timed line's bracketed words from the rest. Words keep
/// their timing; one that holds both halves gives each half its whole time.
fn separate_brackets(words: &[Value]) -> Option<Separated> {
    let joined: Vec<char> = joined_text(words).chars().collect();
    let ranges = bracket_ranges(&joined);
    if ranges.is_empty() {
        return None;
    }
    let mut lead: Vec<Piece> = Vec::new();
    let mut groups: Vec<Vec<Piece>> = ranges.iter().map(|_| Vec::new()).collect();
    let (mut offset, mut at) = (0, 0);
    for word in words {
        let end = offset + str_of(&word["text"]).chars().count();
        let mut start = offset;
        while start < end {
            let range = ranges.get(at).copied();
            let background = range.is_some_and(|(from, _)| start >= from);
            let limit = end.min(match range {
                Some((from, to)) => {
                    if background {
                        to
                    } else {
                        from
                    }
                }
                None => end,
            });
            let slice: String = joined[start..limit].iter().collect();
            let text = if background {
                strip_brackets(&slice)
            } else {
                slice.trim_matches(is_space).to_owned()
            };
            if !text.is_empty() {
                let skip = slice
                    .chars()
                    .position(|c| !is_space(c) && !is_bracket(c))
                    .unwrap_or(0);
                let piece = Piece {
                    word,
                    text,
                    from: start + skip,
                    to: limit,
                };
                if background {
                    groups[at].push(piece);
                } else {
                    lead.push(piece);
                }
            }
            if range.is_some_and(|(_, to)| limit == to) {
                at += 1;
            }
            start = limit;
        }
        offset = end;
    }
    // Pieces apart in the original, or with a bracketed part between them,
    // are separate words.
    let build = |pieces: &[Piece], capital: bool| -> Vec<Value> {
        pieces
            .iter()
            .enumerate()
            .map(|(index, piece)| {
                let spaced = index > 0
                    && joined[pieces[index - 1].to..piece.from]
                        .iter()
                        .any(|&c| is_space(c) || is_bracket(c));
                let text = if index == 0 && capital {
                    capitalize(&piece.text)
                } else {
                    piece.text.clone()
                };
                let mut out = piece.word.clone();
                out["text"] = format!("{}{text}", if spaced { " " } else { "" }).into();
                out
            })
            .collect()
    };
    Some(Separated {
        lead: build(&lead, false),
        backing: groups
            .iter()
            .filter(|group| !group.is_empty())
            .map(|group| build(group, true))
            .collect(),
    })
}

/// Sources whose word-timed lines mark backing vocals with brackets.
fn brackets_backing(lyrics: &Value) -> bool {
    is_apple_music(lyrics) || str_of(&lyrics["source"]) == "lrcred"
}

/// Bracketed words in word-timed lines become background vocals. A line
/// sung only in brackets is usually a backing phrase before the next line,
/// so it goes with that line and keeps its own timing; lrc.red brackets
/// whole lead lines too, so there it stays a line.
pub fn extract_bracket_backing(lyrics: &Value) -> Value {
    if !brackets_backing(lyrics) {
        return lyrics.clone();
    }
    let keeps_standalone = str_of(&lyrics["source"]) == "lrcred";
    let marked = |line: &Value| {
        !truthy(&line["background"])
            && words_of(line)
                .iter()
                .any(|word| str_of(&word["text"]).contains(OPENERS))
    };
    let source = lyrics["lines"].as_array().map_or(&[][..], Vec::as_slice);
    if !source.iter().any(marked) {
        return lyrics.clone();
    }
    let mut lines: Vec<Value> = Vec::new();
    let mut pending: Vec<Value> = Vec::new();
    let mut section: Option<(Value, Value)> = None;
    let mut changed = false;
    for line in source {
        let split = if marked(line) {
            separate_brackets(words_of(line))
                .filter(|split| !(keeps_standalone && split.lead.is_empty()))
        } else {
            None
        };
        let Some(split) = split else {
            lines.push(line.clone());
            if !truthy(&line["background"]) && !pending.is_empty() {
                lines.append(&mut pending);
            }
            continue;
        };
        changed = true;
        let backing: Vec<Value> = split
            .backing
            .into_iter()
            .map(|words| backing_line(line, words))
            .collect();
        if split.lead.is_empty() {
            pending.extend(backing);
            if truthy(&line["section"]) && section.is_none() {
                section = Some((line["section"].clone(), line["section_singer"].clone()));
            }
            continue;
        }
        let mut out = line.as_object().cloned().unwrap_or_default();
        if let Some((name, singer)) = &section
            && !truthy(&line["section"])
        {
            out.insert("section".into(), name.clone());
            if singer.is_null() {
                out.remove("section_singer");
            } else {
                out.insert("section_singer".into(), singer.clone());
            }
        }
        out.insert("start_ms".into(), split.lead[0]["start_ms"].clone());
        out.insert(
            "end_ms".into(),
            split.lead[split.lead.len() - 1]["end_ms"].clone(),
        );
        out.insert("text".into(), joined_text(&split.lead).into());
        out.insert("words".into(), Value::Array(split.lead));
        with_lead_romanization(line, &mut out);
        if truthy(&line["reading"]) {
            let mut reading = line["reading"].clone();
            reading["text"] = lead_text(str_of(&line["reading"]["text"])).into();
            let words = words_of(&line["reading"]);
            if !words.is_empty()
                && let Some(separated) = separate_brackets(words)
            {
                reading["words"] = Value::Array(separated.lead);
            }
            out.insert("reading".into(), reading);
        }
        lines.push(Value::Object(out));
        lines.append(&mut pending);
        lines.extend(backing);
        section = None;
    }
    if !pending.is_empty() {
        if !lines.iter().any(|line| !truthy(&line["background"])) {
            return lyrics.clone();
        }
        lines.append(&mut pending);
    }
    if !changed {
        return lyrics.clone();
    }
    let mut out = lyrics.clone();
    out["lines"] = Value::Array(lines);
    out
}

/// Lyrics as displayed while word sync is on: converted when untimed,
/// otherwise with backing vocals and merged words split out.
pub fn display(lyrics: &Value, duration_ms: f64, audio: Option<&Audio>) -> Value {
    if needs_word_sync(lyrics, duration_ms) {
        convert_to_word_sync(lyrics, duration_ms, audio)
    } else {
        split_merged_words(&extract_bracket_backing(lyrics))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distributes_the_remainder_to_the_last_part() {
        let ranges = distribute(0.0, 100.0, &[1.0, 1.0, 1.0]);
        assert_eq!(
            ranges.iter().map(|r| (r.start, r.end)).collect::<Vec<_>>(),
            [(0.0, 33.0), (33.0, 67.0), (67.0, 100.0)]
        );
    }

    #[test]
    fn lrc_red_keeps_lines_sung_only_in_brackets() {
        let lyrics = |source: &str| {
            json!({ "source": source, "synced": true, "lines": [
                { "text": "(Hey)", "start_ms": 0, "end_ms": 1000, "background": false,
                  "words": [{ "text": "(Hey)", "start_ms": 0, "end_ms": 1000 }] },
                { "text": "You (you)", "start_ms": 1000, "end_ms": 2000, "background": false, "words": [
                    { "text": "You", "start_ms": 1000, "end_ms": 1500 },
                    { "text": " (you)", "start_ms": 1500, "end_ms": 2000 }] },
            ] })
        };
        let leads = |lyrics: &Value| {
            extract_bracket_backing(lyrics)["lines"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|line| !truthy(&line["background"]))
                .map(|line| str_of(&line["text"]).to_owned())
                .collect::<Vec<_>>()
        };
        assert_eq!(leads(&lyrics("lrcred")), ["(Hey)", "You"]);
        assert_eq!(leads(&lyrics("apple_music")), ["You"]);
    }

    #[test]
    fn split_words_keep_their_singer() {
        let words = split_word(&json!({
            "text": " I want you", "start_ms": 0, "end_ms": 900, "sung_by": "second"
        }));
        assert_eq!(words.len(), 3);
        assert!(words.iter().all(|word| word["sung_by"] == "second"));
        assert_eq!(words[0]["text"], " I");
        assert!(num(&words[2]["start_ms"]) > 0.0);
    }

    #[test]
    fn splits_brackets_and_hyphens() {
        assert_eq!(
            split_units("we-ll go")
                .iter()
                .map(|u| u.text.as_str())
                .collect::<Vec<_>>(),
            ["we-", "ll", "go"]
        );
        let parts = segments("Hello (oh yeah) there");
        assert_eq!(
            parts
                .iter()
                .map(|p| (p.background, p.text.as_str()))
                .collect::<Vec<_>>(),
            [(false, "Hello"), (true, "oh yeah"), (false, "there")]
        );
    }

    #[test]
    fn splits_static_rows_at_sentence_ends() {
        assert_eq!(sentences("One. Two!  Three"), ["One.", "Two!", "Three"]);
        assert_eq!(sentences("一。二"), ["一。", "二"]);
    }

    #[test]
    fn static_lyrics_settle_on_the_songs_pauses() {
        let lyrics = json!({ "source": "Test", "synced": false, "lines": [
            { "text": "One quiet line of words.", "start_ms": 0, "end_ms": 0 },
            { "text": "Another line that follows", "start_ms": 0, "end_ms": 0 }
        ]});
        let plain = convert_to_word_sync(&lyrics, 60_000.0, None);
        let target = num(&plain["lines"][0]["end_ms"]);
        let breath = target / 1000.0 + 0.3;
        let audio = Audio::parse(&format!(
            r#"{{"segments":[{{"start":0,"duration":{breath},"loudness_max":-5,"loudness_end":-50}},
                {{"start":{breath},"duration":60,"loudness_max":-5}}]}}"#
        ))
        .unwrap();
        let settled = convert_to_word_sync(&lyrics, 60_000.0, Some(&audio));
        assert_eq!(num(&settled["lines"][0]["end_ms"]), target + 300.0);
        assert!(num(&settled["lines"][1]["start_ms"]) >= target + 300.0);
        assert_eq!(settled["lines"][1]["end_ms"], plain["lines"][1]["end_ms"]);
    }
}
