//! Translations. For the TTML Creator, into English: a person's translation from
//! Genius where one matches the line, Google Translate for the rest.

use std::collections::HashMap;

use anyhow::{Context, Result};
use reqwest::blocking::Client;
use serde::Serialize;
use serde_json::Value;

use crate::model::Track;

/// Google's web endpoint refuses much longer requests.
const MAX_REQUEST_CHARS: usize = 4000;

#[derive(Debug, Default, Serialize)]
pub struct Translated {
    /// One per line asked for; empty where the line was empty.
    pub lines: Vec<String>,
    /// How many came from Genius.
    pub from_genius: usize,
    /// The lyrics' language as Google read it, such as "ja".
    pub source: String,
}

pub fn english(
    client: &Client,
    track: Option<&Track>,
    link: Option<&crate::genius::Link>,
    lines: &[String],
) -> Result<Translated> {
    let known = track
        .and_then(|track| crate::genius::english(client, track, link).ok().flatten())
        .map(|(original, english)| pair_lines(&original, &english))
        .unwrap_or_default();
    fill(lines, &known, |wanted| google(client, wanted, "en"))
}

/// Translates lyrics into the listener's language; empty where a line
/// already is in it.
pub fn lyrics(client: &Client, lines: &[String], language: &str) -> Result<Vec<String>> {
    anyhow::ensure!(
        (2..=7).contains(&language.len())
            && language
                .bytes()
                .all(|byte| byte.is_ascii_alphabetic() || byte == b'-'),
        "Unknown translation language"
    );
    anyhow::ensure!(lines.len() <= 250, "Too many lines to translate");
    fill(lines, &HashMap::new(), |wanted| {
        google(client, wanted, language)
    })
    .map(|translated| translated.lines)
}

fn fill(
    lines: &[String],
    known: &HashMap<String, String>,
    translate: impl FnOnce(&[&str]) -> Result<(Vec<String>, String)>,
) -> Result<Translated> {
    let mut out = Translated {
        lines: vec![String::new(); lines.len()],
        ..Default::default()
    };
    let mut wanted: Vec<&str> = Vec::new();
    let mut waiting: Vec<(usize, usize)> = Vec::new();
    for (index, line) in lines.iter().enumerate() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(found) = known.get(&key(line)) {
            if key(found) != key(line) {
                out.lines[index] = found.clone();
                out.from_genius += 1;
            }
            continue;
        }
        let slot = wanted
            .iter()
            .position(|each| *each == line)
            .unwrap_or_else(|| {
                wanted.push(line);
                wanted.len() - 1
            });
        waiting.push((index, slot));
    }
    if !wanted.is_empty() {
        let (translated, source) = translate(&wanted)?;
        out.source = source;
        for (index, slot) in waiting {
            // A line that comes back as it went, like "Ooh" or an English
            // line in a Japanese song, is English already.
            if key(&translated[slot]) != key(wanted[slot]) {
                out.lines[index] = translated[slot].clone();
            }
        }
    }
    Ok(out)
}

/// Translates each line, returning the language Google detected.
fn google(client: &Client, lines: &[&str], language: &str) -> Result<(Vec<String>, String)> {
    let mut out = Vec::with_capacity(lines.len());
    let mut source = String::new();
    let mut start = 0;
    while start < lines.len() {
        let mut end = start + 1;
        let mut size = lines[start].len();
        while end < lines.len() && size + lines[end].len() < MAX_REQUEST_CHARS {
            size += lines[end].len() + 1;
            end += 1;
        }
        let batch = &lines[start..end];
        let (mut translated, found) = google_request(client, &batch.join("\n"), language)?;
        // Google sometimes joins or splits lines; then each goes on its own.
        if translated.len() != batch.len() {
            translated = batch
                .iter()
                .map(|line| google_request(client, line, language).map(|(text, _)| text.concat()))
                .collect::<Result<_>>()?;
        }
        if source.is_empty() {
            source = found;
        }
        out.extend(translated);
        start = end;
    }
    Ok((out, source))
}

fn google_request(client: &Client, text: &str, language: &str) -> Result<(Vec<String>, String)> {
    let body = format!(
        "q={}",
        url::form_urlencoded::byte_serialize(text.as_bytes()).collect::<String>()
    );
    let found: Value = client
        .post(format!(
            "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl={language}&dt=t"
        ))
        .header(
            "Content-Type",
            "application/x-www-form-urlencoded;charset=utf-8",
        )
        .body(body)
        .send()
        .context("Google Translate is unreachable")?
        .error_for_status()
        .context("Google Translate refused the lyrics")?
        .json()
        .context("Google Translate returned invalid data")?;
    Ok(read_google(&found))
}

fn read_google(found: &Value) -> (Vec<String>, String) {
    let joined: String = found[0]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|segment| segment[0].as_str())
        .collect();
    let lines = joined
        .trim_end_matches('\n')
        .split('\n')
        .map(|line| line.trim().to_owned())
        .collect();
    (lines, found[2].as_str().unwrap_or_default().to_owned())
}

fn key(line: &str) -> String {
    line.chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn sections(text: &str) -> Vec<Vec<&str>> {
    let mut out: Vec<Vec<&str>> = vec![Vec::new()];
    for line in text.lines().map(str::trim).filter(|line| !line.is_empty()) {
        if line.starts_with('[') && line.ends_with(']') {
            out.push(Vec::new());
        } else if let Some(last) = out.last_mut() {
            last.push(line);
        }
    }
    out.retain(|section| !section.is_empty());
    out
}

/// Each original line with the translated line in the same place. Genius
/// translators keep the page's shape, but where a section's line count
/// differs that section is left out.
fn pair_lines(original: &str, translated: &str) -> HashMap<String, String> {
    let (original, translated) = (sections(original), sections(translated));
    let pairs: Vec<(&str, &str)> = if original.len() == translated.len() {
        original
            .iter()
            .zip(&translated)
            .filter(|(a, b)| a.len() == b.len())
            .flat_map(|(a, b)| a.iter().copied().zip(b.iter().copied()))
            .collect()
    } else {
        let (a, b): (Vec<&str>, Vec<&str>) = (original.concat(), translated.concat());
        if a.len() == b.len() {
            a.into_iter().zip(b).collect()
        } else {
            Vec::new()
        }
    };
    pairs
        .into_iter()
        .filter(|(line, _)| !key(line).is_empty())
        .map(|(line, english)| (key(line), english.to_owned()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn genius_lines_pair_up_by_section_and_place() {
        let original = "[Verse 1]\n紅蓮の華よ\n咲き誇れ\n[Chorus]\n強くなれる\n理由を知った\n余分";
        let english = "[Verse 1]\nO crimson lotus\nBloom proudly\n[Chorus]\nI found the reason\nI can become strong";
        let pairs = pair_lines(original, english);
        assert_eq!(
            pairs.get(&key("紅蓮の華よ")).map(String::as_str),
            Some("O crimson lotus")
        );
        assert_eq!(
            pairs.get(&key("咲き誇れ")).map(String::as_str),
            Some("Bloom proudly")
        );
        assert_eq!(pairs.get(&key("強くなれる")), None);
    }

    #[test]
    fn lines_already_in_english_are_left_alone() {
        let lines = ["Ooh", "愛してる", "I love you", "紅蓮の華よ", "Yeah!"].map(String::from);
        let known = HashMap::from([
            (key("紅蓮の華よ"), "O crimson lotus".to_owned()),
            (key("Yeah!"), "Yeah".to_owned()),
        ]);
        let out = fill(&lines, &known, |wanted| {
            assert_eq!(wanted, ["Ooh", "愛してる", "I love you"]);
            Ok((
                vec!["ooh".into(), "I love you".into(), "I love you.".into()],
                "ja".into(),
            ))
        })
        .unwrap();
        assert_eq!(out.lines, ["", "I love you", "", "O crimson lotus", ""]);
        assert_eq!(out.from_genius, 1);
    }

    #[test]
    fn google_segments_join_back_into_lines() {
        let found = json!([
            [
                [
                    "All people are born free\n",
                    "Allen Menschen sind frei geboren\n"
                ],
                [
                    "There is no doubt about that",
                    "Daran gibt es keinen Zweifel"
                ]
            ],
            null,
            "de"
        ]);
        assert_eq!(
            read_google(&found),
            (
                vec![
                    "All people are born free".to_owned(),
                    "There is no doubt about that".to_owned()
                ],
                "de".to_owned()
            )
        );
    }
}
