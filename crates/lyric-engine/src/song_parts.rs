//! Genius section names (in 40+ languages) and singer/voice header parsing.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

const RAW_PARTS: &str = include_str!("song_parts.tsv");

struct PartsTable {
    ordered: Vec<&'static str>,
    lookup: HashMap<String, &'static str>,
}

fn table() -> &'static PartsTable {
    static TABLE: OnceLock<PartsTable> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut ordered = Vec::new();
        let mut lookup = HashMap::new();
        for line in RAW_PARTS.lines() {
            let mut cols = line.split('\t');
            let Some(english) = cols.next() else {
                continue;
            };
            if english.is_empty() {
                continue;
            }
            ordered.push(english);
            lookup.entry(english.to_lowercase()).or_insert(english);
            for alias in cols {
                if !alias.is_empty() {
                    lookup.entry(alias.to_lowercase()).or_insert(english);
                }
            }
        }
        PartsTable { ordered, lookup }
    })
}

pub fn song_parts_list() -> &'static [&'static str] {
    &table().ordered
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SongSection {
    pub part: String,
    pub singer: Option<String>,
}

/// Earliest occurrence of `:` or ` - ` / ` – ` / ` — `.
fn find_singer_separator(header: &str) -> Option<(usize, usize)> {
    let mut best: Option<(usize, usize)> = None;
    for sep in [":", " - ", " \u{2013} ", " \u{2014} "] {
        if let Some(pos) = header.find(sep) {
            let end = pos + sep.len();
            if best.is_none_or(|(b, _)| pos < b) {
                best = Some((pos, end));
            }
        }
    }
    best
}

fn collapse_spaces(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn strip_parens(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open) = rest.find('(') {
        let before = &rest[..open];
        if let Some(close_rel) = rest[open + 1..].find(')') {
            out.push_str(before.trim_end());
            out.push(' ');
            rest = rest[open + 1 + close_rel + 1..].trim_start();
        } else {
            out.push_str(rest);
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out
}

fn strip_trailing_number(text: &str) -> &str {
    let bytes = text.as_bytes();
    let mut end = bytes.len();
    while end > 0 && bytes[end - 1].is_ascii_digit() {
        end -= 1;
    }
    if end == bytes.len() || end == 0 {
        return text;
    }
    let before_digits = &text[..end];
    let trimmed = before_digits.trim_end();
    if trimmed.len() < before_digits.len() {
        trimmed
    } else {
        text
    }
}

/// The Genius section a header names, like "Verse" for "Verso 2: Ana".
pub fn song_part(header: &str) -> Option<&'static str> {
    let head = match find_singer_separator(header) {
        Some((at, _)) => &header[..at],
        None => header,
    };
    let no_parens = strip_parens(head);
    let no_num = strip_trailing_number(&no_parens);
    let clean = collapse_spaces(no_num);
    table().lookup.get(&clean.to_lowercase()).copied()
}

/// The section a header names, with who sings it when it says.
pub fn song_section(header: &str) -> Option<SongSection> {
    let part = song_part(header)?;
    let singer = match find_singer_separator(header) {
        None => None,
        Some((_, after)) => {
            let cleaned = collapse_spaces(&header[after..]);
            let limited: String = cleaned.chars().take(2000).collect();
            (!limited.is_empty()).then_some(limited)
        }
    };
    Some(SongSection {
        part: part.to_owned(),
        singer,
    })
}

fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Finds all separator spans matching `\s*(?:,|&|\band\b)\s*` (or without `,` when `include_comma` is false).
pub(crate) fn separator_spans(text: &str, include_comma: bool) -> Vec<(usize, usize)> {
    let bytes = text.as_bytes();
    let mut spans = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let ws_start = i;
        while i < bytes.len() && text[i..].chars().next().is_some_and(char::is_whitespace) {
            i += text[i..].chars().next().map_or(1, char::len_utf8);
        }
        let token_start = i;
        let matched_len = if i < bytes.len() && bytes[i] == b'&' {
            Some(1)
        } else if include_comma && i < bytes.len() && bytes[i] == b',' {
            Some(1)
        } else if i + 3 <= bytes.len()
            && bytes[i..i + 3].eq_ignore_ascii_case(b"and")
            && (token_start == 0 || !is_word_byte(bytes[token_start - 1]))
            && (i + 3 == bytes.len() || !is_word_byte(bytes[i + 3]))
        {
            Some(3)
        } else {
            None
        };
        if let Some(len) = matched_len {
            let mut end = token_start + len;
            while end < bytes.len() && text[end..].chars().next().is_some_and(char::is_whitespace) {
                end += text[end..].chars().next().map_or(1, char::len_utf8);
            }
            spans.push((ws_start, end));
            i = end;
        } else {
            if i < bytes.len() {
                i += text[i..].chars().next().map_or(1, char::len_utf8);
            } else {
                break;
            }
        }
    }
    spans
}

/// "Kanye West, Kanye West & JAY-Z" as each artist once, in order.
pub fn artist_names(singer: &str) -> Vec<String> {
    let spans = separator_spans(singer, true);
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut cursor = 0;
    for (start, end) in spans {
        let piece = singer[cursor..start].trim();
        if !piece.is_empty() && seen.insert(piece.to_owned()) {
            out.push(piece.to_owned());
        }
        cursor = end;
    }
    let tail = singer[cursor..].trim();
    if !tail.is_empty() && seen.insert(tail.to_owned()) {
        out.push(tail.to_owned());
    }
    out
}

/// The voices a section names, in order.
pub fn voices_of(singer: &str) -> Vec<String> {
    if singer.contains(',') {
        singer
            .split(',')
            .map(|voice| artist_names(voice).join(" & "))
            .filter(|voice| !voice.is_empty())
            .collect()
    } else {
        artist_names(singer)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_genius_sections_in_any_language() {
        assert_eq!(song_part("Verse 2: Someone"), Some("Verse"));
        assert_eq!(song_part("Refrão"), Some("Chorus"));
        assert_eq!(song_part("Estribillo 2"), Some("Chorus"));
        assert_eq!(song_part("Pre-Chorus (Remix)"), Some("Pre-Chorus"));
        assert_eq!(song_part("サビ"), Some("Chorus"));
        assert_eq!(song_part("후렴"), Some("Chorus"));
        assert_eq!(song_part("Puente"), Some("Bridge"));
        assert_eq!(song_part("Refrain"), Some("Refrain"));
        assert_eq!(song_part("Couplet 1"), Some("Verse"));
        assert_eq!(song_part("Guitar Solo"), Some("Guitar Solo"));
        assert_eq!(song_part("Non-Lyrical Vocals"), Some("Non-Lyrical Vocals"));
        assert_eq!(song_part("Pre-Drop"), Some("Pre-Drop"));
        assert_eq!(song_part("Post-Drop 2"), Some("Post-Drop"));
        assert_eq!(song_part(""), None);
        assert_eq!(song_part("Produced by someone"), None);
        assert_eq!(song_part("Banana Solo"), None);
    }

    #[test]
    fn splits_artists_and_grouped_voices() {
        assert_eq!(
            artist_names("Kanye West, Kanye West & JAY-Z"),
            vec!["Kanye West", "JAY-Z"]
        );
        assert_eq!(
            voices_of("Kanye West, Kanye West & JAY-Z, JAY-Z"),
            vec!["Kanye West", "Kanye West & JAY-Z", "JAY-Z"]
        );
        assert_eq!(
            voices_of("Ian Asher & D A N N Y"),
            vec!["Ian Asher", "D A N N Y"]
        );
        assert_eq!(
            artist_names("Band and Alexander"),
            vec!["Band", "Alexander"]
        );
    }

    #[test]
    fn parses_section_with_singer() {
        assert_eq!(
            song_section("Verse 1: Nicki Minaj"),
            Some(SongSection {
                part: "Verse".into(),
                singer: Some("Nicki Minaj".into()),
            })
        );
        assert_eq!(
            song_section("Chorus - Ian Asher & D A N N Y"),
            Some(SongSection {
                part: "Chorus".into(),
                singer: Some("Ian Asher & D A N N Y".into()),
            })
        );
    }
}
