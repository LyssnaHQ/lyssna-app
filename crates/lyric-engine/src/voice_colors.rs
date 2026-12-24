//! Per-singer OKLCH colour palettes and section heading voice resolution.

use std::collections::HashMap;
use std::f64::consts::PI;

use crate::song_parts::{artist_names, singer_separator, voices_of};

const SOLO_SEEDS: [&str; 6] = [
    "106 184 255",
    "255 138 92",
    "110 231 183",
    "255 138 196",
    "253 211 94",
    "165 180 252",
];

const GROUP_SEEDS: [&str; 1] = ["199 155 255"];

const GOLDEN_ANGLE: f64 = 137.50776405003785;

const SOLO_TIERS: [(f64, f64); 5] = [
    (0.78, 0.16),
    (0.84, 0.125),
    (0.72, 0.19),
    (0.81, 0.15),
    (0.75, 0.14),
];

const GROUP_TIERS: [(f64, f64); 4] = [(0.8, 0.145), (0.74, 0.175), (0.85, 0.115), (0.77, 0.16)];

const TOGETHER: &str = "together";

pub fn voice_style_index(sung_by: Option<&str>) -> Option<usize> {
    let sung_by = sung_by?;
    match sung_by {
        "first" => Some(0),
        "second" => Some(1),
        "third" => Some(2),
        other => other
            .strip_prefix("voice-")
            .and_then(|rest| rest.parse::<usize>().ok())
            .filter(|&n| n >= 1)
            .map(|n| n - 1),
    }
}

fn oklch_to_linear_rgb(l: f64, c: f64, hue_deg: f64) -> [f64; 3] {
    let rad = hue_deg * PI / 180.0;
    let a = c * rad.cos();
    let b = c * rad.sin();
    let l_ = l + 0.3963377774 * a + 0.2158037573 * b;
    let m_ = l - 0.1055613458 * a - 0.0638541728 * b;
    let s_ = l - 0.0894841775 * a - 1.291485548 * b;
    let l3 = l_ * l_ * l_;
    let m3 = m_ * m_ * m_;
    let s3 = s_ * s_ * s_;
    [
        4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
        -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
        -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3,
    ]
}

fn in_gamut([r, g, b]: [f64; 3]) -> bool {
    (0.0..=1.0).contains(&r) && (0.0..=1.0).contains(&g) && (0.0..=1.0).contains(&b)
}

fn linear_to_srgb_byte(value: f64) -> u8 {
    let clamped = value.clamp(0.0, 1.0);
    let encoded = if clamped <= 0.0031308 {
        12.92 * clamped
    } else {
        1.055 * clamped.powf(1.0 / 2.4) - 0.055
    };
    (encoded * 255.0).round() as u8
}

fn oklch_to_rgb_string(l: f64, target_c: f64, hue_deg: f64) -> String {
    let mut rgb = oklch_to_linear_rgb(l, target_c, hue_deg);
    if !in_gamut(rgb) {
        let mut low = 0.0;
        let mut high = target_c;
        for _ in 0..10 {
            let mid = (low + high) / 2.0;
            let candidate = oklch_to_linear_rgb(l, mid, hue_deg);
            if in_gamut(candidate) {
                low = mid;
                rgb = candidate;
            } else {
                high = mid;
            }
        }
    }
    format!(
        "{} {} {}",
        linear_to_srgb_byte(rgb[0]),
        linear_to_srgb_byte(rgb[1]),
        linear_to_srgb_byte(rgb[2])
    )
}

fn solo_color_at(index: usize) -> String {
    if index < SOLO_SEEDS.len() {
        return SOLO_SEEDS[index].to_owned();
    }
    let n = index - SOLO_SEEDS.len();
    let (l, c) = SOLO_TIERS[n % SOLO_TIERS.len()];
    let hue = (195.0 + n as f64 * GOLDEN_ANGLE) % 360.0;
    oklch_to_rgb_string(l, c, hue)
}

fn group_color_at(index: usize) -> String {
    if index < GROUP_SEEDS.len() {
        return GROUP_SEEDS[index].to_owned();
    }
    let n = index - GROUP_SEEDS.len();
    let (l, c) = GROUP_TIERS[n % GROUP_TIERS.len()];
    let hue = (295.0 + (n + 1) as f64 * GOLDEN_ANGLE) % 360.0;
    oklch_to_rgb_string(l, c, hue)
}

fn voice_key(voice: &str) -> String {
    let mut names: Vec<String> = artist_names(voice)
        .into_iter()
        .map(|name| name.to_lowercase())
        .collect();
    names.sort();
    if names.is_empty() {
        voice.trim().to_lowercase()
    } else {
        names.join(" & ")
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HeadingPart {
    pub name: String,
    pub before: String,
}

pub fn heading_parts(singer: &str) -> Vec<HeadingPart> {
    let voices = voices_of(singer);
    let count = voices.len();
    // "A, A & B & B" would hide where the shared voice ends.
    let grouped = voices.iter().any(|name| name.contains(" & "));
    voices
        .into_iter()
        .enumerate()
        .map(|(index, name)| HeadingPart {
            name,
            before: if grouped && index > 0 {
                ", "
            } else {
                singer_separator(index, count)
            }
            .to_owned(),
        })
        .collect()
}

fn together_name(voices: &[String]) -> Option<String> {
    let solo: Vec<&str> = voices
        .iter()
        .filter(|voice| artist_names(voice).len() == 1)
        .map(String::as_str)
        .collect();
    (solo.len() >= 2).then(|| solo.join(" & "))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HeadingVoice {
    pub name: String,
    pub rgb: String,
    pub before: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LineVoice {
    pub line_rgb: Option<String>,
    pub voice_rgbs: Option<Vec<String>>,
    pub heading_voices: Option<Vec<HeadingVoice>>,
}

#[derive(Clone, Debug, Default)]
pub struct WordVoiceInput {
    pub sung_by: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct LineVoiceInput {
    pub section: Option<String>,
    pub section_singer: Option<String>,
    pub sung_by: Option<String>,
    pub text: Option<String>,
    pub words: Vec<WordVoiceInput>,
    /// Custom `#rrggbb` colours the section heading gives its voices.
    pub voice_colors: Vec<(String, String)>,
}

fn hex_rgb(color: &str) -> Option<String> {
    let hex = color.strip_prefix('#')?;
    if hex.len() != 6 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let channel = |at: usize| u8::from_str_radix(&hex[at..at + 2], 16).ok();
    Some(format!("{} {} {}", channel(0)?, channel(2)?, channel(4)?))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum UsedVoice {
    Part(usize),
    Together,
}

pub fn resolve_song_voices(lines: &[LineVoiceInput]) -> Vec<LineVoice> {
    let custom: HashMap<String, String> = lines
        .iter()
        .flat_map(|line| &line.voice_colors)
        .filter_map(|(name, color)| Some((voice_key(name), hex_rgb(color)?)))
        .collect();
    let mut palette: HashMap<String, String> = HashMap::new();
    let mut solo_index = 0_usize;
    let mut group_index = 0_usize;

    let mut color_of = |voice: &str| -> String {
        let key = voice_key(voice);
        if let Some(rgb) = palette.get(&key) {
            return rgb.clone();
        }
        let is_group = artist_names(voice).len() > 1;
        let rgb = if is_group {
            let color = group_color_at(group_index);
            group_index += 1;
            color
        } else {
            let color = solo_color_at(solo_index);
            solo_index += 1;
            color
        };
        // Automatic colours still advance so other voices keep theirs.
        let rgb = custom.get(&key).cloned().unwrap_or(rgb);
        palette.insert(key, rgb.clone());
        rgb
    };

    let mut named: Vec<String> = Vec::new();
    for line in lines {
        let Some(section) = line.section.as_deref() else {
            continue;
        };
        if section.is_empty() {
            continue;
        }
        let Some(singer) = line.section_singer.as_deref().map(str::trim) else {
            continue;
        };
        if singer.is_empty() {
            continue;
        }
        let voices = voices_of(singer);
        for voice in &voices {
            color_of(voice);
            if !named.contains(voice) {
                named.push(voice.clone());
            }
        }
        if let Some(together) = together_name(&voices) {
            color_of(&together);
        }
    }

    // One singer throughout has nobody to be told apart from, so the lyrics
    // stay white unless the song gives that singer a colour.
    let lone = named.first().is_some_and(|first| {
        let key = voice_key(first);
        artist_names(first).len() <= 1
            && !custom.contains_key(&key)
            && named.iter().all(|voice| voice_key(voice) == key)
    });
    let mut current_rgbs: Option<Vec<String>> = None;
    let mut out = Vec::with_capacity(lines.len());

    for (line_index, line) in lines.iter().enumerate() {
        let mut heading_voices: Option<Vec<HeadingVoice>> = None;
        if line.section.as_deref().is_some_and(|s| !s.is_empty()) {
            let singer = line.section_singer.as_deref().unwrap_or("").trim();
            let parts = heading_parts(singer);
            if lone && !parts.is_empty() {
                heading_voices = Some(
                    parts
                        .into_iter()
                        .map(|part| HeadingVoice {
                            name: part.name,
                            rgb: "255 255 255".to_owned(),
                            before: part.before,
                        })
                        .collect(),
                );
                current_rgbs = None;
            } else if !parts.is_empty() {
                let part_names: Vec<String> = parts.iter().map(|p| p.name.clone()).collect();
                let together = together_name(&part_names);
                let together_rgb = together.as_deref().map(&mut color_of);
                let has_explicit_together = together.as_deref().is_some_and(|t| {
                    let t_key = voice_key(t);
                    parts.iter().any(|part| voice_key(&part.name) == t_key)
                });

                let mut used_order: Vec<UsedVoice> = Vec::new();
                if together.is_some() && !has_explicit_together {
                    let mut record = |sung_by: Option<&str>| {
                        let item = if sung_by == Some(TOGETHER) {
                            UsedVoice::Together
                        } else {
                            UsedVoice::Part(
                                voice_style_index(sung_by).unwrap_or(0).min(parts.len() - 1),
                            )
                        };
                        if !used_order.contains(&item) {
                            used_order.push(item);
                        }
                    };
                    for (at, entry) in lines.iter().enumerate().skip(line_index) {
                        if at > line_index
                            && entry.section.as_deref().is_some_and(|s| !s.is_empty())
                        {
                            break;
                        }
                        if !entry.words.is_empty() {
                            for word in &entry.words {
                                record(word.sung_by.as_deref().or(entry.sung_by.as_deref()));
                            }
                        } else if entry.text.as_deref().is_some_and(|t| !t.trim().is_empty()) {
                            record(entry.sung_by.as_deref());
                        }
                    }
                }

                if used_order.contains(&UsedVoice::Together)
                    && let (Some(together), Some(together_rgb)) = (&together, &together_rgb)
                {
                    heading_voices = Some(
                        used_order
                            .iter()
                            .enumerate()
                            .map(|(index, item)| {
                                let before = if index == 0 {
                                    String::new()
                                } else {
                                    ", ".to_owned()
                                };
                                match item {
                                    UsedVoice::Together => HeadingVoice {
                                        name: together.clone(),
                                        rgb: together_rgb.clone(),
                                        before,
                                    },
                                    UsedVoice::Part(part_idx) => {
                                        let name = parts[*part_idx].name.clone();
                                        let rgb = color_of(&name);
                                        HeadingVoice { name, rgb, before }
                                    }
                                }
                            })
                            .collect(),
                    );
                } else {
                    heading_voices = Some(
                        parts
                            .iter()
                            .map(|part| HeadingVoice {
                                name: part.name.clone(),
                                rgb: color_of(&part.name),
                                before: part.before.clone(),
                            })
                            .collect(),
                    );
                }

                let mut rgbs: Vec<String> = parts.iter().map(|part| color_of(&part.name)).collect();
                if let Some(rgb) = together_rgb {
                    rgbs.push(rgb);
                }
                current_rgbs = Some(rgbs);
            } else {
                current_rgbs = None;
            }
        }

        let line_rgb = current_rgbs.as_ref().and_then(|rgbs| {
            let idx = if line.sung_by.as_deref() == Some(TOGETHER) {
                rgbs.len().saturating_sub(1)
            } else {
                voice_style_index(line.sung_by.as_deref()).unwrap_or(0)
            };
            rgbs.get(idx).or_else(|| rgbs.first()).cloned()
        });
        let voice_rgbs = current_rgbs.as_ref().filter(|rgbs| rgbs.len() > 1).cloned();

        out.push(LineVoice {
            line_rgb,
            voice_rgbs,
            heading_voices,
        });
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(section: Option<&str>, singer: Option<&str>, sung_by: Option<&str>) -> LineVoiceInput {
        LineVoiceInput {
            section: section.map(str::to_owned),
            section_singer: singer.map(str::to_owned),
            sung_by: sung_by.map(str::to_owned),
            text: Some("line".into()),
            words: Vec::new(),
            voice_colors: Vec::new(),
        }
    }

    #[test]
    fn custom_colours_replace_only_their_voice() {
        let plain = resolve_song_voices(&[line(Some("Verse"), Some("Aiko & Mira"), None)]);
        let mut verse = line(Some("Verse"), Some("Aiko & Mira"), None);
        verse.voice_colors = vec![
            ("mira".into(), "#58C7FF".into()),
            ("Aiko".into(), "bad".into()),
        ];
        let chorus = line(Some("Chorus"), Some("Mira"), None);
        let custom = resolve_song_voices(&[verse, chorus]);
        let rgbs = custom[0].voice_rgbs.clone().unwrap();
        assert_eq!(rgbs[0], plain[0].voice_rgbs.clone().unwrap()[0]);
        assert_eq!(rgbs[1], "88 199 255");
        assert_eq!(custom[1].line_rgb.as_deref(), Some("88 199 255"));
    }

    #[test]
    fn a_lone_singer_stays_white_unless_given_a_colour() {
        let song = [
            line(Some("Verse"), Some("Aiko"), None),
            line(None, None, None),
            line(Some("Chorus"), Some("aiko"), None),
        ];
        for voice in resolve_song_voices(&song) {
            assert!(voice.line_rgb.is_none() && voice.voice_rgbs.is_none());
            assert!(
                voice
                    .heading_voices
                    .iter()
                    .flatten()
                    .all(|each| each.rgb == "255 255 255")
            );
        }
        let mut chosen = song.clone();
        chosen[0].voice_colors = vec![("Aiko".into(), "#58C7FF".into())];
        assert_eq!(
            resolve_song_voices(&chosen)[1].line_rgb.as_deref(),
            Some("88 199 255")
        );
        let pair = [
            line(Some("Verse"), Some("Aiko"), None),
            line(Some("Chorus"), Some("Mira"), None),
        ];
        assert!(resolve_song_voices(&pair)[0].line_rgb.is_some());
    }

    #[test]
    fn resolves_genius_style_together_headings() {
        let refrain = resolve_song_voices(&[
            line(
                Some("Refrain"),
                Some("Ian Asher & D A N N Y"),
                Some("together"),
            ),
            line(None, None, Some("together")),
            line(None, None, Some("second")),
        ]);
        let heading = refrain[0].heading_voices.as_ref().unwrap();
        assert_eq!(heading.len(), 2);
        assert_eq!(heading[0].name, "Ian Asher & D A N N Y");
        assert_eq!(heading[0].rgb, "199 155 255");
        assert_eq!(heading[1].name, "D A N N Y");
        assert_eq!(heading[1].before, ", ");
    }

    #[test]
    fn generates_distinct_oklch_colours_for_large_casts() {
        let lines: Vec<LineVoiceInput> = (0..100)
            .map(|i| line(Some("Verse"), Some(&format!("Artist {i}")), None))
            .collect();
        let resolved = resolve_song_voices(&lines);
        let unique: std::collections::HashSet<&str> = resolved
            .iter()
            .filter_map(|v| v.line_rgb.as_deref())
            .collect();
        assert_eq!(unique.len(), 100);
    }
}
