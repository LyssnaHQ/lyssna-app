/* Hebrew in Israeli pronunciation. Pointed text is read from its vowel
 * points; unpointed text only from its letters, so its vowels are guesses. */
use crate::Cell;

const SHVA: char = '\u{05B0}';
const HIRIQ: char = '\u{05B4}';
const TSERE: char = '\u{05B5}';
const SEGOL: char = '\u{05B6}';
const PATAH: char = '\u{05B7}';
const QAMATS: char = '\u{05B8}';
const HOLAM: char = '\u{05B9}';
const HOLAM_HASER: char = '\u{05BA}';
const DAGESH: char = '\u{05BC}';
const SIN_DOT: char = '\u{05C2}';
const MAQAF: char = '\u{05BE}';

pub(crate) fn is_hebrew_letter(c: char) -> bool {
    matches!(c, '\u{05D0}'..='\u{05EA}' | '\u{05F0}'..='\u{05F2}')
}

fn is_mark(c: char) -> bool {
    matches!(
        c,
        '\u{0591}'
            ..='\u{05BD}'
                | '\u{05BF}'
                | '\u{05C1}'
                | '\u{05C2}'
                | '\u{05C4}'
                | '\u{05C5}'
                | '\u{05C7}'
    )
}

fn is_geresh(c: char) -> bool {
    matches!(c, '\u{05F3}' | '\'' | '\u{2019}')
}

fn vowel_sound(c: char) -> Option<&'static str> {
    Some(match c {
        '\u{05B1}' | TSERE | SEGOL => "e",
        '\u{05B2}' | PATAH | QAMATS => "a",
        '\u{05B3}' | HOLAM | HOLAM_HASER | '\u{05C7}' => "o",
        HIRIQ => "i",
        '\u{05BB}' => "u",
        _ => return None,
    })
}

struct Letter {
    cell: usize,
    base: char,
    vowel: Option<char>,
    dagesh: bool,
    sin: bool,
    geresh: bool,
}

fn consonant(letter: &Letter, first: bool, pointed: bool) -> &'static str {
    // Unpointed, bet, kaf and pe are hard only where a word starts.
    let hard = if pointed { letter.dagesh } else { first };
    match letter.base {
        'א' | 'ע' => "",
        'ב' => {
            if hard {
                "b"
            } else {
                "v"
            }
        }
        'ג' => {
            if letter.geresh {
                "j"
            } else {
                "g"
            }
        }
        'ד' => "d",
        'ה' => "h",
        'ו' | 'װ' => "v",
        'ז' => {
            if letter.geresh {
                "zh"
            } else {
                "z"
            }
        }
        'ח' => "ch",
        'ט' | 'ת' => "t",
        'י' => "y",
        'כ' => {
            if hard {
                "k"
            } else {
                "ch"
            }
        }
        'ך' => {
            if letter.dagesh {
                "k"
            } else {
                "ch"
            }
        }
        'ל' => "l",
        'מ' | 'ם' => "m",
        'נ' | 'ן' => "n",
        'ס' => "s",
        'פ' => {
            if hard {
                "p"
            } else {
                "f"
            }
        }
        'ף' => "f",
        'צ' | 'ץ' => {
            if letter.geresh {
                "ch"
            } else {
                "ts"
            }
        }
        'ק' => "k",
        'ר' => "r",
        'ש' => {
            if letter.sin {
                "s"
            } else {
                "sh"
            }
        }
        'ױ' => "oy",
        'ײ' => "ey",
        _ => "",
    }
}

fn read_pointed(letters: &[Letter]) -> Vec<String> {
    let mut out = vec![String::new(); letters.len()];
    let mut silent_shva_before = false;
    for (index, letter) in letters.iter().enumerate() {
        let last = index + 1 == letters.len();
        let prev = index.checked_sub(1).map(|at| &letters[at]);
        let prev_vowel = prev.and_then(|p| p.vowel);
        if letter.base == 'ו' && letter.vowel.is_none() {
            if letter.dagesh && prev.is_none_or(|p| p.vowel.is_none()) {
                out[index] = "u".into();
                silent_shva_before = false;
                continue;
            }
            if !letter.dagesh && matches!(prev_vowel, Some(HOLAM | HOLAM_HASER)) {
                silent_shva_before = false;
                continue;
            }
        }
        if letter.base == 'ו'
            && matches!(letter.vowel, Some(HOLAM | HOLAM_HASER))
            && !letter.dagesh
            && prev.is_some_and(|p| p.vowel.is_none())
        {
            out[index] = "o".into();
            silent_shva_before = false;
            continue;
        }
        if letter.base == 'י' && letter.vowel.is_none() && !letter.dagesh {
            match prev_vowel {
                Some(HIRIQ | TSERE | SEGOL) => continue,
                Some(PATAH | QAMATS) if last => {
                    out[index] = "i".into();
                    continue;
                }
                _ => {}
            }
        }
        if letter.base == 'ה' && last && letter.vowel.is_none() && !letter.dagesh {
            continue;
        }
        let sound = consonant(letter, index == 0, true);
        let vowel = match letter.vowel {
            Some(SHVA) => {
                let vocal = !last
                    && (index == 0
                        || silent_shva_before
                        || (letter.dagesh && prev_vowel.is_some_and(|v| v != SHVA))
                        || letters[index + 1].base == letter.base);
                silent_shva_before = !vocal;
                if vocal { "e" } else { "" }
            }
            Some(point) => {
                silent_shva_before = false;
                vowel_sound(point).unwrap_or("")
            }
            None => {
                silent_shva_before = false;
                ""
            }
        };
        // A patah under a word's last guttural is said before it: ruach.
        let furtive = last
            && letter.vowel == Some(PATAH)
            && (matches!(letter.base, 'ח' | 'ע') || (letter.base == 'ה' && letter.dagesh));
        out[index] = if furtive {
            format!("a{sound}")
        } else {
            format!("{sound}{vowel}")
        };
    }
    out
}

fn read_unpointed(letters: &[Letter]) -> Vec<String> {
    let mut out = vec![String::new(); letters.len()];
    let mut index = 0;
    while index < letters.len() {
        let letter = &letters[index];
        let first = index == 0;
        let last = index + 1 == letters.len();
        let doubled = letters
            .get(index + 1)
            .is_some_and(|next| next.base == letter.base);
        out[index] = match letter.base {
            'ו' | 'י' if doubled => {
                index += 1;
                consonant(letter, first, false).into()
            }
            'ו' if first => "v".into(),
            'ו' => "o".into(),
            'י' if first => "y".into(),
            'י' => "i".into(),
            'א' | 'ע' if first && !last && !matches!(letters[index + 1].base, 'ו' | 'י') => {
                "a".into()
            }
            'ה' if last && !first => String::new(),
            _ => consonant(letter, first, false).into(),
        };
        index += 1;
    }
    out
}

fn read_word(cells: &mut [Cell], start: usize, end: usize) {
    let mut letters: Vec<Letter> = Vec::new();
    for (at, cell) in cells.iter().enumerate().take(end).skip(start) {
        let c = cell.char;
        if is_hebrew_letter(c) {
            letters.push(Letter {
                cell: at,
                base: c,
                vowel: None,
                dagesh: false,
                sin: false,
                geresh: false,
            });
        } else if let Some(letter) = letters.last_mut() {
            match c {
                DAGESH => letter.dagesh = true,
                SIN_DOT => letter.sin = true,
                c if is_geresh(c) => letter.geresh = true,
                c if c == SHVA || vowel_sound(c).is_some() => letter.vowel = Some(c),
                _ => {}
            }
        }
    }
    let pointed = (start..end).any(|at| is_mark(cells[at].char));
    for cell in &mut cells[start..end] {
        cell.out.clear();
    }
    let sounds = if pointed {
        read_pointed(&letters)
    } else {
        read_unpointed(&letters)
    };
    for (letter, sound) in letters.iter().zip(sounds) {
        cells[letter.cell].out = sound;
    }
}

pub(crate) fn read(cells: &mut [Cell]) {
    let mut index = 0;
    while index < cells.len() {
        if cells[index].char == MAQAF {
            cells[index].out = "-".into();
        }
        if !is_hebrew_letter(cells[index].char) {
            index += 1;
            continue;
        }
        let mut end = index + 1;
        while end < cells.len() {
            let c = cells[end].char;
            let geresh = is_geresh(c) && matches!(cells[end - 1].char, 'ג' | 'ז' | 'צ' | 'ץ');
            if !(is_hebrew_letter(c) || is_mark(c) || geresh) {
                break;
            }
            end += 1;
        }
        read_word(cells, index, end);
        index = end;
    }
}
