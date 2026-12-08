//! Gibberish lyric transform ("Wenomechainsama" phonetic respelling).
//!
//! Ported from the pixels-spicy-lyrics fork (iPixelGalaxy/spicy-lyrics a60aa34,
//! AGPL-3.0) by way of Lyssna's earlier TypeScript implementation.

use std::collections::HashMap;
use std::sync::OnceLock;

const RAW_DICTIONARY: &str = include_str!("gibberish_dict.txt");

type EntryMap = HashMap<&'static str, Vec<(usize, &'static str)>>;

fn dictionary() -> &'static EntryMap {
    static MAP: OnceLock<EntryMap> = OnceLock::new();
    MAP.get_or_init(|| {
        let mut map: EntryMap = HashMap::with_capacity(2048);
        for (index, entry) in RAW_DICTIONARY.split(' ').enumerate() {
            if let Some((word, spelling)) = entry.split_once('=') {
                map.entry(word).or_default().push((index, spelling));
            }
        }
        map
    })
}

pub fn dictionary_count() -> usize {
    RAW_DICTIONARY.split(' ').count()
}

fn is_combining_mark(ch: char) -> bool {
    matches!(
        ch as u32,
        0x0300..=0x036F | 0x1AB0..=0x1AFF | 0x1DC0..=0x1DFF | 0x20D0..=0x20FF | 0xFE20..=0xFE2F
    )
}

fn fold_latin_accent(ch: char) -> char {
    match ch {
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => 'a',
        'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' => 'c',
        'ď' | 'đ' => 'd',
        'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => 'e',
        'ĝ' | 'ğ' | 'ġ' | 'ģ' => 'g',
        'ĥ' | 'ħ' => 'h',
        'ì' | 'í' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' | 'ı' => 'i',
        'ĵ' => 'j',
        'ķ' => 'k',
        'ĺ' | 'ļ' | 'ľ' | 'ŀ' | 'ł' => 'l',
        'ñ' | 'ń' | 'ņ' | 'ň' => 'n',
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' | 'ŏ' | 'ő' => 'o',
        'ŕ' | 'ŗ' | 'ř' => 'r',
        'ś' | 'ŝ' | 'ş' | 'š' => 's',
        'ţ' | 'ť' | 'ŧ' => 't',
        'ù' | 'ú' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' => 'u',
        'ŵ' => 'w',
        'ý' | 'ÿ' | 'ŷ' => 'y',
        'ź' | 'ż' | 'ž' => 'z',
        other => other,
    }
}

/// Lower case, Latin accents dropped, curly apostrophes made straight.
fn plain(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for raw in text.chars() {
        if is_combining_mark(raw) {
            continue;
        }
        if matches!(raw, '‘' | '’' | 'ʼ' | '`') {
            out.push('\'');
            continue;
        }
        for lower in raw.to_lowercase() {
            out.push(fold_latin_accent(lower));
        }
    }
    out
}

fn is_vowel(b: u8) -> bool {
    matches!(b, b'a' | b'e' | b'i' | b'o' | b'u')
}

fn is_consonant(b: u8) -> bool {
    b.is_ascii_lowercase() && !is_vowel(b)
}

fn replace_suffix(text: &mut String, suffix: &str, replacement: &str) {
    if text.ends_with(suffix) {
        let keep = text.len() - suffix.len();
        text.truncate(keep);
        text.push_str(replacement);
    }
}

fn collapse_double_consonants(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if is_consonant(b) && bytes.get(i + 1) == Some(&b) {
            out.push(b as char);
            i += 2;
        } else {
            out.push(b as char);
            i += 1;
        }
    }
    out
}

fn apply_rules(word: &str) -> String {
    let mut text = word.replace('\'', "");
    // Phonetic rules for words missing from the dictionary, in the fork's order.
    for &(from, to) in &[
        ("ough", "o"),
        ("augh", "af"),
        ("ight", "ai"),
        ("ould", "u"),
        ("tion", "shun"),
        ("sion", "shun"),
        ("cious", "shus"),
        ("tious", "shus"),
        ("ious", "yus"),
        ("eous", "yus"),
        ("ture", "cha"),
        ("sure", "sha"),
        ("wh", "w"),
        ("ck", "k"),
        ("ph", "f"),
        ("gh", ""),
        ("kn", "n"),
        ("wr", "r"),
    ] {
        text = text.replace(from, to);
    }
    replace_suffix(&mut text, "mb", "m");
    text = text.replace("mn", "n").replace("th", "t");
    for &(suffix, replacement) in &[
        ("ness", "nes"),
        ("ment", "men"),
        ("able", "abo"),
        ("ible", "ibo"),
        ("ble", "bo"),
        ("ple", "po"),
        ("tle", "to"),
        ("ful", "fo"),
        ("ally", "ali"),
        ("ously", "usli"),
        ("ely", "li"),
        ("ly", "li"),
        ("ery", "ri"),
        ("ary", "ari"),
        ("ory", "ori"),
        ("ity", "iti"),
        ("ety", "eti"),
        ("ier", "ia"),
        ("er", "a"),
        ("or", "a"),
        ("ar", "a"),
        ("our", "a"),
        ("re", "a"),
        ("ied", "id"),
    ] {
        replace_suffix(&mut text, suffix, replacement);
    }
    // ([aeiou])ted$ -> $1d
    if text.len() >= 4 && text.ends_with("ted") && is_vowel(text.as_bytes()[text.len() - 4]) {
        let keep = text.len() - 3;
        text.truncate(keep);
        text.push('d');
    }
    // ([aeiou])ded$ -> $1d
    if text.len() >= 4 && text.ends_with("ded") && is_vowel(text.as_bytes()[text.len() - 4]) {
        let keep = text.len() - 3;
        text.truncate(keep);
        text.push('d');
    }
    // ([^aeiou])ed$ -> $1
    if text.len() >= 3 && text.ends_with("ed") && !is_vowel(text.as_bytes()[text.len() - 3]) {
        let keep = text.len() - 2;
        text.truncate(keep);
    }
    replace_suffix(&mut text, "ing", "in");
    for &(from, to) in &[
        ("eigh", "e"),
        ("ea", "e"),
        ("oo", "u"),
        ("ee", "i"),
        ("ie", "i"),
        ("ei", "e"),
        ("ou", "u"),
        ("oi", "oy"),
        ("au", "o"),
        ("aw", "o"),
        ("ow", "o"),
        ("ai", "e"),
    ] {
        text = text.replace(from, to);
    }
    replace_suffix(&mut text, "ay", "e");
    text = collapse_double_consonants(&text);
    // ([bcdfghjklmnpqrstvwxyz])e$ -> $1
    if text.len() >= 2 && text.ends_with('e') && is_consonant(text.as_bytes()[text.len() - 2]) {
        text.pop();
    }
    text
}

fn look_up(word: &str) -> Option<&'static str> {
    let map = dictionary();
    let mut text = word;
    let mut at: Option<usize> = None;
    let mut found: Option<&'static str> = None;
    loop {
        let next = map.get(text).and_then(|list| {
            list.iter()
                .find(|&&(idx, _)| at.is_none_or(|prev| idx > prev))
        });
        match next {
            Some(&(idx, spelling)) => {
                at = Some(idx);
                text = spelling;
                found = Some(spelling);
            }
            None => return found,
        }
    }
}

fn respell_part(part: &str) -> String {
    let cleaned: String = part
        .chars()
        .filter(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || *ch == '\'')
        .collect();
    let word = cleaned.trim_matches('\'');
    if let Some(known) = look_up(word) {
        return known.to_owned();
    }
    let pieces: Vec<&str> = word.split('\'').collect();
    if pieces.len() > 1 {
        let spelled: Vec<Option<&str>> = pieces.iter().map(|piece| look_up(piece)).collect();
        if spelled.iter().any(Option::is_some) {
            return pieces
                .iter()
                .zip(spelled)
                .map(|(piece, found)| found.unwrap_or(piece))
                .collect();
        }
    }
    apply_rules(word)
}

fn is_dash(ch: char) -> bool {
    ch == '-' || matches!(ch as u32, 0x2010..=0x2015)
}

fn respell_word(word: &str) -> Option<String> {
    let text = plain(word);
    if !text.bytes().any(|b| b.is_ascii_lowercase()) {
        return None;
    }
    Some(text.split(is_dash).map(respell_part).collect())
}

pub fn gibberish_words(words: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(words.len());
    let mut respelled: Vec<bool> = Vec::with_capacity(words.len());
    let mut previous: Option<(String, String)> = None;

    for word in words {
        let Some(core) = respell_word(word) else {
            respelled.push(false);
            out.push(word.clone());
            previous = None;
            continue;
        };
        respelled.push(true);
        let mut text = core;
        if let Some((prev_word, prev_text)) = previous.as_mut() {
            let prev_plain = plain(prev_word);
            let end = prev_plain.bytes().rev().find(|b| b.is_ascii_lowercase());
            let cur_plain = plain(word);
            let cur_bytes = cur_plain.as_bytes();
            if cur_bytes.len() >= 2
                && cur_bytes[0] == b'y'
                && is_vowel(cur_bytes[1])
                && matches!(end, Some(b't' | b'd'))
            {
                let blend = if end == Some(b't') { "ch" } else { "j" };
                if let Some(last) = out.last_mut() {
                    last.push_str(blend);
                }
                prev_text.push_str(blend);
            }
            if let Some(&before) = prev_text.as_bytes().last()
                && text.as_bytes().first() == Some(&before)
                && is_consonant(before)
            {
                text.remove(0);
            }
        }
        previous = Some((word.clone(), text.clone()));
        out.push(text);
    }

    out.into_iter()
        .zip(respelled)
        .map(|(text, changed)| {
            if changed {
                collapse_double_consonants(&text)
            } else {
                text
            }
        })
        .collect()
}

pub fn gibberish_line(text: &str) -> String {
    let mut tokens: Vec<String> = Vec::new();
    let mut iter = text.char_indices().peekable();
    while let Some(&(start, ch)) = iter.peek() {
        if ch.is_whitespace() {
            iter.next();
            continue;
        }
        while let Some(&(_, c)) = iter.peek() {
            if c.is_whitespace() {
                break;
            }
            iter.next();
        }
        while let Some(&(_, c)) = iter.peek() {
            if !c.is_whitespace() {
                break;
            }
            iter.next();
        }
        let end = iter.peek().map_or(text.len(), |&(idx, _)| idx);
        tokens.push(text[start..end].to_owned());
    }
    if tokens.is_empty() {
        text.to_owned()
    } else {
        gibberish_words(&tokens).concat()
    }
}

pub fn gibberish_syllables(syllables: &[String]) -> Vec<String> {
    let mut groups: Vec<Vec<usize>> = Vec::new();
    let mut group: Vec<usize> = Vec::new();
    for (index, syllable) in syllables.iter().enumerate() {
        if !group.is_empty() && syllable.chars().next().is_some_and(char::is_whitespace) {
            groups.push(std::mem::take(&mut group));
        }
        group.push(index);
        if syllable
            .chars()
            .next_back()
            .is_some_and(char::is_whitespace)
            || index == syllables.len() - 1
        {
            groups.push(std::mem::take(&mut group));
        }
    }

    let mut out: Vec<String> = Vec::with_capacity(syllables.len());
    for indexes in groups {
        let joined: String = indexes.iter().map(|&i| syllables[i].as_str()).collect();
        let text = gibberish_words(std::slice::from_ref(&joined))
            .into_iter()
            .next()
            .unwrap_or_default();
        if indexes.len() == 1 {
            out.push(text);
            continue;
        }
        if respell_word(&joined).is_none() {
            for &i in &indexes {
                out.push(syllables[i].clone());
            }
            continue;
        }
        let weights: Vec<usize> = indexes
            .iter()
            .map(|&i| {
                syllables[i]
                    .chars()
                    .filter(|ch| ch.is_alphanumeric())
                    .count()
                    .max(1)
            })
            .collect();
        let total: usize = weights.iter().sum();
        let chars: Vec<char> = text.chars().collect();
        let mut used = 0_usize;
        let mut seen = 0_usize;
        for (part, &weight) in weights.iter().enumerate() {
            seen += weight;
            let end = if part == indexes.len() - 1 {
                chars.len()
            } else {
                ((chars.len() * seen) as f64 / total as f64).round() as usize
            };
            let end = end.max(used).min(chars.len());
            out.push(chars[used..end].iter().collect());
            used = end;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn carries_whole_dictionary() {
        assert_eq!(dictionary_count(), 2113);
        assert_eq!(gibberish_line("beautiful"), "byutifo");
    }

    #[test]
    fn joins_line_into_lowercase_words() {
        assert_eq!(
            gibberish_line("I'm in love with you, my dear"),
            "emenlufwitumadia"
        );
        assert!(!gibberish_line("so beautiful").contains(' '));
    }

    #[test]
    fn blends_t_or_d_before_y_words() {
        let met: String = gibberish_words(&["met ".into(), "you".into()]).concat();
        let did: String = gibberish_words(&["did ".into(), "you".into()]).concat();
        assert!(met.contains("ch"));
        assert!(did.contains('j'));
    }

    #[test]
    fn reads_curly_apostrophes_and_accents() {
        assert_eq!(gibberish_line("I’m"), gibberish_line("I'm"));
        assert_eq!(gibberish_line("café"), gibberish_line("cafe"));
    }

    #[test]
    fn falls_back_to_phonetic_rules() {
        assert_eq!(gibberish_line("zorphling"), "zorflin");
    }

    #[test]
    fn leaves_non_latin_as_written() {
        assert_eq!(gibberish_line("夜に駆ける"), "夜に駆ける");
    }

    #[test]
    fn respells_syllables_and_preserves_word_boundaries() {
        let syllables =
            gibberish_syllables(&["beau".into(), "ti".into(), "ful ".into(), "day".into()]);
        assert_eq!(syllables.len(), 4);
        assert_eq!(syllables[..3].concat(), "byutifo");
        assert!(syllables.iter().all(|part| !part.is_empty()));
        assert_eq!(syllables.concat(), "byutifode");

        assert_eq!(
            gibberish_syllables(&[
                "The".into(),
                " morn".into(),
                "ing".into(),
                " light".into(),
                " is".into(),
            ])
            .concat(),
            "demoninlaies"
        );
        assert_eq!(
            gibberish_syllables(&["don't".into(), " know".into()]).concat(),
            "donnu"
        );
        assert_eq!(gibberish_line("don't know"), "donu");
        assert_eq!(
            gibberish_line("The morning light is turning blue"),
            "demoninlaiesterinblu"
        );
        assert_eq!(
            gibberish_syllables(&["夜".into(), "に ".into()]),
            vec!["夜", "に "]
        );
    }
}
