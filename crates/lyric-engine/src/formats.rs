//! Word-timed lyric files AMLL TTML Tool reads and writes, for the TTML
//! Creator's import and export:
//! QRC  `[lineStart,lineDur]word(start,dur)word(start,dur)`
//! YRC  `[lineStart,lineDur](start,dur,0)word(start,dur,0)word`
//! LYS  `[prop]word(start,dur)word(start,dur)`; prop 3-8 marks background
//!      (6-8) and second singer (2, 5, 8)
//! ESLyric `[mm:ss.xx]word[mm:ss.xx]word[mm:ss.xx]`; each stamp ends one
//!      word and starts the next
//!
//! Creator lines cross as JSON: `{units: [{text, joined, start, end}],
//! background, opposite, lineTiming?}`.

use serde_json::{Value, json};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Lrc,
    Qrc,
    Yrc,
    Lys,
    Eslrc,
}

impl Format {
    pub fn named(name: &str) -> Option<Self> {
        Some(match name {
            "lrc" => Self::Lrc,
            "qrc" => Self::Qrc,
            "yrc" => Self::Yrc,
            "lys" => Self::Lys,
            "eslrc" => Self::Eslrc,
            _ => return None,
        })
    }
}

struct Timed {
    text: String,
    start: f64,
    end: f64,
}

pub struct Unit {
    pub text: String,
    pub joined: bool,
    pub start: f64,
    pub end: f64,
}

pub struct Line {
    pub units: Vec<Unit>,
    pub background: bool,
    pub opposite: bool,
}

impl Line {
    pub fn to_json(&self) -> Value {
        json!({
            "units": self.units.iter().map(|unit| json!({
                "text": unit.text,
                "joined": unit.joined,
                "start": unit.start,
                "end": unit.end,
            })).collect::<Vec<_>>(),
            "background": self.background,
            "opposite": self.opposite,
        })
    }
}

const OPEN: [char; 2] = ['(', '（'];
const CLOSE: [char; 2] = [')', '）'];

/// Words carry their own spacing; a word without a space before it is a
/// syllable of the last.
fn to_units(words: &[Timed]) -> Vec<Unit> {
    let mut units: Vec<Unit> = Vec::new();
    let mut gap = true;
    for word in words {
        let text = word.text.trim();
        if text.is_empty() {
            gap = true;
            continue;
        }
        units.push(Unit {
            text: text.to_owned(),
            joined: !units.is_empty() && !gap && !word.text.starts_with(char::is_whitespace),
            start: word.start,
            end: word.end,
        });
        gap = word.text.ends_with(char::is_whitespace);
    }
    units
}

fn line(mut words: Vec<Timed>, background: bool, opposite: bool) -> Option<Line> {
    if background && !words.is_empty() {
        let first = &mut words[0];
        if let Some(rest) = first.text.strip_prefix(OPEN) {
            first.text = rest.to_owned();
        }
        let last = words.last_mut().expect("not empty");
        let body = last.text.trim_end_matches(char::is_whitespace);
        if let Some(inner) = body.strip_suffix(CLOSE) {
            let tail = &last.text[body.len()..];
            last.text = format!("{inner}{tail}");
        }
    }
    let units = to_units(&words);
    (!units.is_empty()).then_some(Line {
        units,
        background,
        opposite,
    })
}

fn bracketed(words: &[Timed]) -> bool {
    match (words.first(), words.last()) {
        (Some(first), Some(last)) => {
            first.text.trim().starts_with(OPEN) && last.text.trim().ends_with(CLOSE)
        }
        _ => false,
    }
}

/// Digits at the start of `text`, and what follows them.
fn digits(text: &str) -> Option<(f64, &str)> {
    let end = text
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(text.len());
    (end > 0).then(|| (text[..end].parse().unwrap_or(0.0), &text[end..]))
}

/// `(a,b)` or `(a,b,c)` at the start of `text`, as its numbers and its length.
fn stamp_group(text: &str, count: usize) -> Option<(Vec<f64>, usize)> {
    let mut rest = text.strip_prefix('(')?;
    let mut numbers = Vec::with_capacity(count);
    for index in 0..count {
        let (number, after) = digits(rest)?;
        numbers.push(number);
        rest = if index + 1 < count {
            after.strip_prefix(',')?
        } else {
            after.strip_prefix(')')?
        };
    }
    Some((numbers, text.len() - rest.len()))
}

/// Every `text(start,duration)` in `body`, text taken as short as it can be.
fn text_before_stamps(body: &str) -> Vec<Timed> {
    let mut words = Vec::new();
    let mut from = 0;
    let mut at = 0;
    while let Some(offset) = body[at..].find('(') {
        let open = at + offset;
        if let Some((numbers, length)) = stamp_group(&body[open..], 2) {
            words.push(Timed {
                text: body[from..open].to_owned(),
                start: numbers[0],
                end: numbers[0] + numbers[1],
            });
            from = open + length;
            at = from;
        } else {
            at = open + 1;
        }
    }
    words
}

/// Every `(start,duration,0)text` in `body`.
fn text_after_stamps(body: &str) -> Vec<Timed> {
    let mut stamps = Vec::new();
    let mut at = 0;
    while let Some(offset) = body[at..].find('(') {
        let open = at + offset;
        if let Some((numbers, length)) = stamp_group(&body[open..], 3) {
            stamps.push((open, open + length, numbers));
            at = open + length;
        } else {
            at = open + 1;
        }
    }
    stamps
        .iter()
        .enumerate()
        .map(|(index, (_, text_from, numbers))| Timed {
            text: body[*text_from..stamps.get(index + 1).map_or(body.len(), |next| next.0)]
                .to_owned(),
            start: numbers[0],
            end: numbers[0] + numbers[1],
        })
        .collect()
}

/// A row's `[a,b]` prefix, and the body after it.
fn after_line_stamp(row: &str) -> Option<&str> {
    let rest = row.strip_prefix('[')?;
    let (_, rest) = digits(rest)?;
    let (_, rest) = digits(rest.strip_prefix(',')?)?;
    rest.strip_prefix(']')
}

fn unwrap_qrc(source: &str) -> String {
    const KEY: &str = "LyricContent=\"";
    let Some(found) = source.find(KEY) else {
        return source.to_owned();
    };
    let content_from = found + KEY.len();
    let mut at = content_from;
    let content = loop {
        let Some(offset) = source[at..].find('"') else {
            return source.to_owned();
        };
        let quote = at + offset;
        let after = source[quote + 1..].trim_start();
        if after.starts_with('>') || after.starts_with("/>") {
            break &source[content_from..quote];
        }
        at = quote + 1;
    };
    if content.is_empty() {
        return source.to_owned();
    }
    content
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

fn round(value: f64) -> f64 {
    (value + 0.5).floor()
}

/// `mm:ss.xx` as milliseconds.
fn clock(text: &str) -> Option<f64> {
    let (minutes, rest) = digits(text)?;
    let seconds = rest.strip_prefix(':')?;
    let (_, fraction) = digits(seconds)?;
    if !fraction.is_empty() {
        let (_, end) = digits(fraction.strip_prefix('.')?)?;
        if !end.is_empty() {
            return None;
        }
    }
    let seconds: f64 = seconds.parse().ok()?;
    Some(round((minutes * 60.0 + seconds) * 1000.0))
}

/// The row split at each `[mm:ss.xx]`, stamps kept: text, stamp, text, ...
fn split_clocks(row: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut from = 0;
    let mut at = 0;
    while let Some(offset) = row[at..].find('[') {
        let open = at + offset;
        let close = row[open..].find(']').map(|end| open + end);
        match close {
            Some(close) if clock(&row[open + 1..close]).is_some() => {
                parts.push(&row[from..open]);
                parts.push(&row[open + 1..close]);
                from = close + 1;
                at = from;
            }
            _ => at = open + 1,
        }
    }
    parts.push(&row[from..]);
    parts
}

pub fn parse(format: Format, source: &str) -> Vec<Line> {
    let source = if format == Format::Qrc {
        unwrap_qrc(source)
    } else {
        source.to_owned()
    };
    let mut lines = Vec::new();
    for row in source
        .split('\n')
        .map(str::trim)
        .filter(|row| !row.is_empty())
    {
        let parsed = match format {
            Format::Lrc => None,
            Format::Qrc => {
                let Some(body) = after_line_stamp(row) else {
                    continue;
                };
                let words = text_before_stamps(body);
                let background = bracketed(&words);
                line(words, background, false)
            }
            Format::Yrc => {
                let Some(body) = after_line_stamp(row) else {
                    continue;
                };
                let words = text_after_stamps(body);
                let background = bracketed(&words);
                line(words, background, false)
            }
            Format::Lys => {
                let Some((prop, rest)) = row.strip_prefix('[').and_then(digits) else {
                    continue;
                };
                let Some(body) = rest.strip_prefix(']') else {
                    continue;
                };
                let prop = if prop <= 8.0 { prop } else { 0.0 };
                let words = text_before_stamps(body);
                let background = if prop <= 2.0 {
                    bracketed(&words)
                } else {
                    prop >= 6.0
                };
                line(words, background, prop % 3.0 == 2.0)
            }
            Format::Eslrc => {
                let parts = split_clocks(row);
                let mut words = Vec::new();
                let mut at = 1;
                while at + 2 < parts.len() {
                    if let (Some(start), Some(end)) = (clock(parts[at]), clock(parts[at + 2]))
                        && !parts[at + 1].is_empty()
                    {
                        words.push(Timed {
                            text: parts[at + 1].to_owned(),
                            start,
                            end,
                        });
                    }
                    at += 2;
                }
                let background = bracketed(&words);
                line(words, background, false)
            }
        };
        lines.extend(parsed);
    }
    lines
}

fn number(value: &Value) -> Option<f64> {
    value.as_f64()
}

fn unit_time(unit: &Value) -> (Option<f64>, Option<f64>) {
    (number(&unit["start"]), number(&unit["end"]))
}

fn units(line: &Value) -> &[Value] {
    line["units"].as_array().map_or(&[], Vec::as_slice)
}

/// The line's own time, while some of its words still have none.
fn line_timing_only(line: &Value) -> Option<(f64, f64)> {
    let timing = &line["lineTiming"];
    let units = units(line);
    let all_timed = units.iter().all(|unit| {
        let (start, end) = unit_time(unit);
        start.is_some() && end.is_some()
    });
    if timing.is_object() && !units.is_empty() && !all_timed {
        Some((number(&timing["start"])?, number(&timing["end"])?))
    } else {
        None
    }
}

fn line_span(line: &Value) -> Option<(f64, f64)> {
    if let Some(timing) = line_timing_only(line) {
        return Some(timing);
    }
    let starts: Vec<f64> = units(line)
        .iter()
        .filter_map(|unit| unit_time(unit).0)
        .collect();
    let ends: Vec<f64> = units(line)
        .iter()
        .filter_map(|unit| unit_time(unit).1)
        .collect();
    let start = starts.iter().copied().reduce(f64::min)?;
    let end = if ends.is_empty() { &starts } else { &ends };
    Some((start, end.iter().copied().reduce(f64::max)?))
}

fn text(unit: &Value) -> &str {
    unit["text"].as_str().unwrap_or("")
}

fn joined(unit: &Value) -> bool {
    unit["joined"].as_bool().unwrap_or(false)
}

fn text_of(line: &Value) -> String {
    let mut out = String::new();
    for (index, unit) in units(line).iter().enumerate() {
        if index > 0 && !joined(unit) {
            out.push(' ');
        }
        out.push_str(text(unit));
    }
    out
}

/// Word texts with their spacing: a space ends each word but the last.
fn spaced(line: &Value, background: bool) -> Vec<Timed> {
    let timed: Vec<(&Value, f64, f64)> = units(line)
        .iter()
        .filter_map(|unit| match unit_time(unit) {
            (Some(start), Some(end)) => Some((unit, start, end)),
            _ => None,
        })
        .collect();
    timed
        .iter()
        .enumerate()
        .map(|(index, &(unit, start, end))| {
            let next = timed.get(index + 1);
            let mut word = text(unit).to_owned();
            if background && index == 0 {
                word = format!("({word}");
            }
            if background && next.is_none() {
                word.push(')');
            }
            if next.is_some_and(|next| !joined(next.0)) {
                word.push(' ');
            }
            Timed {
                text: word,
                start,
                end,
            }
        })
        .collect()
}

fn lrc_stamp(ms: f64) -> String {
    let centis = round(ms / 10.0);
    let minutes = (centis / 6000.0).floor();
    let seconds = (centis % 6000.0) / 100.0;
    format!("{minutes:02}:{seconds:05.2}")
}

/// Times as JavaScript prints them.
fn ms(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() < 1e15 {
        format!("{}", value as i64)
    } else {
        format!("{value}")
    }
}

fn export_line(format: Format, line: &Value) -> Option<String> {
    let (start, end) = line_span(line)?;
    let background = line["background"].as_bool().unwrap_or(false);
    let opposite = line["opposite"].as_bool().unwrap_or(false);
    if line_timing_only(line).is_some() {
        let text = text_of(line);
        let text = if background {
            format!("({text})")
        } else {
            text
        };
        return (format == Format::Lrc).then(|| format!("[{}]{text}", lrc_stamp(start)));
    }
    let words = spaced(line, background);
    if words.is_empty() {
        return None;
    }
    let length = end - start;
    let each = |write: &dyn Fn(&Timed) -> String| words.iter().map(write).collect::<String>();
    Some(match format {
        Format::Lrc => format!("[{}]{}", lrc_stamp(start), each(&|word| word.text.clone())),
        Format::Qrc => format!(
            "[{},{}]{}",
            ms(start),
            ms(length),
            each(&|word| format!(
                "{}({},{})",
                word.text,
                ms(word.start),
                ms(word.end - word.start)
            ))
        ),
        Format::Yrc => format!(
            "[{},{}]{}",
            ms(start),
            ms(length),
            each(&|word| format!(
                "({},{},0){}",
                ms(word.start),
                ms(word.end - word.start),
                word.text
            ))
        ),
        Format::Lys => format!(
            "[{}]{}",
            (if opposite { 2 } else { 1 }) + (if background { 6 } else { 3 }),
            each(&|word| format!(
                "{}({},{})",
                word.text,
                ms(word.start),
                ms(word.end - word.start)
            ))
        ),
        Format::Eslrc => format!(
            "{}[{}]",
            each(&|word| format!("[{}]{}", lrc_stamp(word.start), word.text)),
            lrc_stamp(words.last().expect("not empty").end)
        ),
    })
}

pub fn export(format: Format, lines: &[Value]) -> String {
    lines
        .iter()
        .filter_map(|line| export_line(format, line))
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Vec<Value> {
        vec![
            json!({"background": false, "opposite": false, "units": [
                {"text": "For", "joined": false, "start": 1000, "end": 1300},
                {"text": "ev", "joined": false, "start": 1300, "end": 1500},
                {"text": "er", "joined": true, "start": 1500, "end": 1900},
            ]}),
            json!({"background": true, "opposite": true, "units": [
                {"text": "ooh", "joined": false, "start": 2000, "end": 2600},
            ]}),
        ]
    }

    #[test]
    fn writes_the_shapes_amll_documents() {
        let lines = sample();
        let first = |format| export(format, &lines).lines().next().unwrap().to_owned();
        assert_eq!(
            first(Format::Qrc),
            "[1000,900]For (1000,300)ev(1300,200)er(1500,400)"
        );
        assert_eq!(
            first(Format::Yrc),
            "[1000,900](1000,300,0)For (1300,200,0)ev(1500,400,0)er"
        );
        assert_eq!(
            export(Format::Lys, &lines).lines().nth(1).unwrap(),
            "[8](ooh)(2000,600)"
        );
        assert_eq!(
            first(Format::Eslrc),
            "[00:01.00]For [00:01.30]ev[00:01.50]er[00:01.90]"
        );
        assert_eq!(
            export(Format::Lrc, &lines),
            "[00:01.00]For ever\n[00:02.00](ooh)"
        );
    }

    #[test]
    fn word_formats_round_trip() {
        let lines = sample();
        for format in [Format::Qrc, Format::Yrc, Format::Lys, Format::Eslrc] {
            let back: Vec<Value> = parse(format, &export(format, &lines))
                .iter()
                .map(Line::to_json)
                .collect();
            for (back, line) in back.iter().zip(&lines) {
                assert_eq!(
                    back["units"].to_string().replace(".0", ""),
                    line["units"].to_string()
                );
            }
            assert_eq!(back[1]["background"], true);
            if format == Format::Lys {
                assert_eq!(back[1]["opposite"], true);
            }
        }
    }

    #[test]
    fn reads_qrc_inside_its_xml_wrapper() {
        let xml = "<?xml version=\"1.0\"?><QrcInfos><LyricInfo><Lyric_1 LyricType=\"1\" LyricContent=\"[ti:x]\n[500,400]Hi (500,200)there(700,200)\n\"/></LyricInfo></QrcInfos>";
        let back = parse(Format::Qrc, xml);
        let texts: Vec<&str> = back[0]
            .units
            .iter()
            .map(|unit| unit.text.as_str())
            .collect();
        assert_eq!(texts, ["Hi", "there"]);
    }

    #[test]
    fn line_timed_lines_export_only_to_lrc() {
        let lines = [json!({"background": false, "opposite": false,
            "lineTiming": {"start": 61_234, "end": 63_000},
            "units": [{"text": "Hello", "joined": false}, {"text": "you", "joined": false}]})];
        assert_eq!(export(Format::Lrc, &lines), "[01:01.23]Hello you");
        assert_eq!(export(Format::Qrc, &lines), "");
    }
}
