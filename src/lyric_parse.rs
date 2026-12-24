use std::collections::HashMap;

use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Lyrics {
    pub lines: Vec<Line>,
    pub source: String,
    pub instrumental: bool,
    pub synced: bool,
    #[serde(default)]
    pub attribution: Option<Attribution>,
    #[serde(default)]
    pub songwriters: Vec<String>,
    /// Lyssna community members credited for these lyrics, largest share first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub credits: Vec<Credit>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reviewers: Vec<Reviewer>,
    /// The Lyssna song these lyrics belong to, for counting plays.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub song_id: Option<String>,
    /// How far Lyssna shifted these lyrics for the platform they were asked
    /// for, so a retime starts from what plays now.
    #[serde(default)]
    pub offset_ms: i64,
    /// The credit line a source asks to be shown with its lyrics.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_credit: Option<SourceCredit>,
    /// Who submitted these lyrics to Unison.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unison: Option<crate::unison::Submitter>,
    /// Apple Music's own sync, named so an edit of it can be uploaded as one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub apple_original: Option<AppleOriginal>,
    /// Lyssna's winter season for this song: snow falls behind its lyrics
    /// while the season runs, if the song fits it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub winter: Option<Season>,
    /// Lyssna's New Year window: a countdown to midnight, then fireworks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_year: Option<Season>,
    /// lrc.red says a model timed this sync rather than a person.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub timing_by_model: bool,
    /// A Lyssna sync still waiting for review.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub uncurated: bool,
    /// The song's other sync, `lyssna` or `apple`, offered under the lyrics.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub other_sync: Option<String>,
}

/// A seasonal effect's window, in the listener's local time
/// (YYYY-MM-DDTHH:MM:SS, no zone).
#[derive(Clone, Default, Serialize, Deserialize, Debug, PartialEq)]
pub struct Season {
    pub starts: String,
    pub ends: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub countdown_to: Option<String>,
}

fn local_time(value: Option<&serde_json::Value>) -> Option<String> {
    let value = value?.as_str()?;
    let bytes = value.as_bytes();
    (bytes.len() == 19
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            4 | 7 => *byte == b'-',
            10 => *byte == b'T',
            13 | 16 => *byte == b':',
            _ => byte.is_ascii_digit(),
        }))
    .then(|| value.to_owned())
}

impl Season {
    /// A gimmick's window when the song fits it. Malformed gimmicks never
    /// cost the lyrics.
    pub fn fitting(gimmick: Option<&serde_json::Value>) -> Option<Self> {
        let gimmick = gimmick?;
        if !gimmick.get("fits")?.as_bool()? {
            return None;
        }
        let starts = local_time(gimmick.get("starts"))?;
        let ends = local_time(gimmick.get("ends"))?;
        let countdown_to = local_time(gimmick.get("countdown_to"));
        (ends > starts).then_some(Self {
            starts,
            ends,
            countdown_to,
        })
    }

    pub fn winter(gimmicks: Option<&serde_json::Value>) -> Option<Self> {
        Self::fitting(gimmicks?.get("winter"))
    }

    pub fn new_year(gimmicks: Option<&serde_json::Value>) -> Option<Self> {
        Self::fitting(gimmicks?.get("new_year"))
    }
}

/// Which Apple Music sync lyrics came from: its ID and the SHA-256 of the TTML as Lyssna served it.
#[derive(Clone, Default, Serialize, Deserialize, Debug, PartialEq)]
pub struct AppleOriginal {
    pub apple_id: String,
    pub sha256: String,
}

#[derive(Clone, Default, Serialize, Deserialize, Debug, PartialEq)]
pub struct SourceCredit {
    pub text: String,
    #[serde(default)]
    pub url: String,
}

/// A deleted account has no user ID, username or avatar.
#[derive(Clone, Default, Serialize, Deserialize, Debug)]
pub struct Credit {
    #[serde(default)]
    pub user_id: Option<String>,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub share: f64,
    #[serde(default)]
    pub text_share: f64,
    #[serde(default)]
    pub timing_share: f64,
    #[serde(default)]
    pub original: bool,
    /// Set for a credit that isn't an account: `apple_music` for Apple Music's original sync.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

#[derive(Clone, Default, Serialize, Deserialize, Debug)]
pub struct Reviewer {
    pub user_id: String,
    pub username: String,
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub approvals: u32,
    #[serde(default)]
    pub reviews: Option<u32>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Attribution {
    #[serde(alias = "Uploader")]
    pub uploader: Option<Contributor>,
    #[serde(alias = "Maker")]
    pub maker: Option<Contributor>,
}
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Contributor {
    #[serde(default)]
    pub id: String,
    pub username: String,
    /// Discord username from the person's public profile, when the lyrics
    /// metadata named them by display name instead.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub discord: Option<String>,
    pub url: Option<String>,
    pub avatar: Option<String>,
    #[serde(default, rename = "hasProfileBanner")]
    pub has_profile_banner: bool,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Line {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
    pub translation: String,
    pub romanization: String,
    /// The supplied romanization timed piece by piece, each with the spaces
    /// before it. A word can have several pieces: 命 sung as i-no-chi.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub romanization_words: Vec<Word>,
    pub words: Vec<Word>,
    pub background: bool,
    /// A background vocal that opens its own paragraph rather than answering
    /// the lead line above it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub standalone_background: bool,
    pub opposite: bool,
    /// In a section several voices sing, which one sings this line after the
    /// first: `second` (shown italic) or `third` (bold), like Genius.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sung_by: Option<String>,
    /// The song section this line starts (`itunes:songPart`), like "Chorus".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section: Option<String>,
    /// Who sings the section this line starts (`lyssna:singer`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section_singer: Option<String>,
    /// Custom `#rrggbb` colours for that section's voices, from the file's
    /// `lyssna:voiceColor` metadata.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice_colors: Option<std::collections::BTreeMap<String, String>>,
    /// Where the line sits in its TTML file, which can differ from time
    /// order. The TTML Creator keeps the file's order.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ttml_index: Option<usize>,
    /// `rtl` or `ltr` when the TTML sets `tts:direction`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direction: Option<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Word {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
    /// Like the line's, for a word another voice sings.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sung_by: Option<String>,
}

impl Lyrics {
    pub fn active_line(&self, position_ms: u64) -> Option<usize> {
        if !self.synced {
            return None;
        }
        let index = self
            .lines
            .partition_point(|line| line.start_ms <= position_ms);
        (0..index)
            .rev()
            .find(|index| !self.lines[*index].background && position_ms < self.lines[*index].end_ms)
    }
}

pub(crate) fn timestamp(value: &str) -> Option<u64> {
    let value = value.trim();
    let seconds = if let Some(value) = value.strip_suffix("ms") {
        value.parse::<f64>().ok()? / 1000.0
    } else if let Some(value) = value.strip_suffix('s') {
        value.parse::<f64>().ok()?
    } else {
        let parts: Vec<_> = value.split(':').collect();
        match parts.as_slice() {
            [seconds] => seconds.parse::<f64>().ok()?,
            [minutes, seconds] => {
                minutes.parse::<f64>().ok()? * 60.0 + seconds.parse::<f64>().ok()?
            }
            [hours, minutes, seconds] => {
                hours.parse::<f64>().ok()? * 3600.0
                    + minutes.parse::<f64>().ok()? * 60.0
                    + seconds.parse::<f64>().ok()?
            }
            _ => return None,
        }
    };
    (seconds.is_finite() && (0.0..=604_800.0).contains(&seconds))
        .then_some((seconds * 1000.0).round() as u64)
}

/// Some TTML editors write a paragraph or background container that ends
/// before it begins (e.g. `end="00:00.000"`), which Lyssna's API rejects.
/// Such a span takes its timing from the words inside it; everything else
/// in the file is left byte for byte.
pub fn repair_container_timing(source: &str) -> String {
    let Ok(document) = roxmltree::Document::parse(source) else {
        return source.to_owned();
    };
    let timed = |node: roxmltree::Node<'_, '_>| {
        Some((
            timestamp(node.attribute("begin")?)?,
            timestamp(node.attribute("end")?)?,
        ))
    };
    let mut edits = Vec::new();
    for node in document
        .descendants()
        .filter(|node| matches!(node.tag_name().name(), "p" | "span"))
    {
        let (Some(begin), Some(end)) = (node.attribute_node("begin"), node.attribute_node("end"))
        else {
            continue;
        };
        if timed(node).is_none_or(|(start, finish)| finish >= start) {
            continue;
        }
        let words: Vec<(u64, u64)> = node
            .descendants()
            .skip(1)
            .filter(|word| {
                word.tag_name().name() == "span" && !word.children().any(|child| child.is_element())
            })
            .filter_map(timed)
            .filter(|(start, finish)| finish >= start)
            .collect();
        let (Some(first), Some(last)) = (
            words.iter().map(|word| word.0).min(),
            words.iter().map(|word| word.1).max(),
        ) else {
            continue;
        };
        let clock = |ms: u64| format!("{:02}:{:02}.{:03}", ms / 60_000, ms / 1000 % 60, ms % 1000);
        edits.push((begin.range_value(), clock(first)));
        edits.push((end.range_value(), clock(last)));
    }
    edits.sort_by_key(|(range, _)| std::cmp::Reverse(range.start));
    let mut repaired = source.to_owned();
    for (range, value) in edits {
        repaired.replace_range(range, &value);
    }
    repaired
}

pub fn parse_lrc(source: &str, duration_ms: u64) -> Result<Lyrics> {
    let mut lines = Vec::new();
    let offset = source
        .lines()
        .find_map(|line| {
            let (tag, value) = line
                .trim()
                .strip_prefix('[')?
                .strip_suffix(']')?
                .split_once(':')?;
            tag.trim()
                .eq_ignore_ascii_case("offset")
                .then(|| value.trim().parse::<i64>().ok())?
        })
        .unwrap_or(0);
    for raw in source.lines() {
        let mut remainder = raw.trim();
        let mut times = Vec::new();
        while let Some(start) = remainder.strip_prefix('[') {
            let Some(end) = start.find(']') else {
                break;
            };
            let tag = &start[..end];
            if let Some(time) = timestamp(tag)
                .filter(|_| !tag.trim().ends_with(char::is_numeric) || tag.contains(':'))
            {
                times.push(time.saturating_add_signed(offset));
            }
            remainder = &start[end + 1..];
        }
        if remainder.trim().is_empty() {
            continue;
        }
        for start_ms in times {
            lines.push(Line {
                start_ms,
                text: remainder.trim().to_owned(),
                ..Line::default()
            });
        }
    }
    if lines.is_empty() {
        return plain_lrc(source);
    }
    lines.sort_by_key(|line| line.start_ms);
    for index in 0..lines.len() {
        lines[index].end_ms = lines[index + 1..]
            .iter()
            .find(|line| line.start_ms > lines[index].start_ms)
            .map_or(
                if duration_ms > lines[index].start_ms {
                    duration_ms
                } else {
                    lines[index].start_ms + 5000
                },
                |line| line.start_ms,
            );
    }
    Ok(Lyrics {
        lines,
        source: "Local LRC".into(),
        synced: true,
        ..Lyrics::default()
    })
}

/// An LRC file without any timestamps still holds plain lyrics.
fn plain_lrc(source: &str) -> Result<Lyrics> {
    let metadata = |line: &str| {
        line.strip_prefix('[')
            .and_then(|line| line.strip_suffix(']'))
            .and_then(|tag| tag.split_once(':'))
            .is_some_and(|(name, _)| {
                name == "#" || !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphabetic())
            })
    };
    let lines: Vec<Line> = source
        .trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .filter(|line| line.chars().any(char::is_alphanumeric) && !metadata(line))
        .map(|line| Line {
            text: line.to_owned(),
            ..Line::default()
        })
        .collect();
    ensure!(!lines.is_empty(), "No lyrics found in this LRC file");
    Ok(Lyrics {
        lines,
        source: "Local LRC".into(),
        ..Lyrics::default()
    })
}

pub(crate) const LYSSNA_NS: &str = "https://lyssna.org/ns/ttml";

pub(crate) fn attribute<'a>(node: roxmltree::Node<'a, 'a>, name: &str) -> Option<&'a str> {
    node.attributes()
        .find(|attribute| attribute.name() == name)
        .map(|attribute| attribute.value())
}

pub(crate) fn declared_direction(node: roxmltree::Node) -> Option<String> {
    node.ancestors().find_map(|node| {
        let value = attribute(node, "direction")?.trim().to_ascii_lowercase();
        matches!(value.as_str(), "rtl" | "ltr").then_some(value)
    })
}

pub(crate) fn lyssna_attribute<'a>(node: roxmltree::Node<'a, 'a>, name: &str) -> Option<&'a str> {
    node.attributes()
        .find(|attribute| attribute.namespace() == Some(LYSSNA_NS) && attribute.name() == name)
        .map(|attribute| attribute.value())
}

/// The singer a paragraph's section names (`lyssna:singer`), if any.
pub(crate) fn section_singer<'a>(paragraph: roxmltree::Node<'a, 'a>) -> Option<&'a str> {
    paragraph
        .ancestors()
        .find(|node| node.has_tag_name("div"))
        .and_then(|div| attribute(div, "singer"))
        .map(str::trim)
        .filter(|singer| !singer.is_empty())
}

/// "Kanye West, Kanye West & JAY-Z" as each artist once, in order.
pub(crate) fn artist_names(singer: &str) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for piece in singer.split([',', '&']) {
        let lower = piece.to_lowercase();
        let mut rest = piece;
        let mut offset = 0;
        let mut parts = Vec::new();
        while let Some(at) = lower[offset..].find(" and ") {
            parts.push(&rest[..at]);
            rest = &rest[at + 5..];
            offset += at + 5;
        }
        parts.push(rest);
        for name in parts
            .into_iter()
            .map(str::trim)
            .filter(|name| !name.is_empty())
        {
            if !names.iter().any(|known| known == name) {
                names.push(name.to_owned());
            }
        }
    }
    names
}

/// Which artist each voice (`ttm:agent`) is: the name it declares when a
/// section lists it, else whoever sings most of that voice's lines in the
/// sections only one artist sings.
pub(crate) fn voice_artists(document: &roxmltree::Document) -> HashMap<String, String> {
    let mut counts: HashMap<String, HashMap<String, usize>> = HashMap::new();
    for paragraph in document.descendants().filter(|node| node.has_tag_name("p")) {
        let (Some(agent), Some(singer)) =
            (attribute(paragraph, "agent"), section_singer(paragraph))
        else {
            continue;
        };
        let names = artist_names(singer);
        if let [name] = names.as_slice() {
            *counts
                .entry(agent.to_owned())
                .or_default()
                .entry(name.clone())
                .or_default() += 1;
        }
    }
    let mut artists: HashMap<String, String> = counts
        .into_iter()
        .filter_map(|(agent, tally)| {
            tally
                .into_iter()
                .max_by_key(|(_, count)| *count)
                .map(|(name, _)| (agent, name))
        })
        .collect();
    let listed: Vec<String> = document
        .descendants()
        .filter(|node| node.has_tag_name("div"))
        .filter_map(|div| attribute(div, "singer"))
        .flat_map(voices)
        .filter_map(|voice| <[String; 1]>::try_from(voice).ok())
        .map(|[name]| name)
        .collect();
    for agent in document
        .descendants()
        .filter(|node| node.is_element() && node.tag_name().name() == "agent")
    {
        let declared = agent
            .children()
            .find(|node| node.is_element() && node.tag_name().name() == "name")
            .and_then(|name| name.text())
            .map(|name| name.trim().to_lowercase());
        if let (Some(id), Some(declared)) = (attribute(agent, "id"), declared)
            && let Some(name) = listed.iter().find(|name| name.to_lowercase() == declared)
        {
            artists.insert(id.to_owned(), name.clone());
        }
    }
    artists
}

/// A voice's identity for colours: its members, ignoring case and order.
fn voice_key(names: &[String]) -> String {
    let mut names: Vec<String> = names.iter().map(|name| name.to_lowercase()).collect();
    names.sort();
    names.join(" & ")
}

/// Custom voice colours from `<lyssna:voiceColor name color/>` in the head;
/// the last valid entry for a voice wins.
fn voice_palette(document: &roxmltree::Document<'_>) -> HashMap<String, String> {
    document
        .descendants()
        .filter(|node| {
            node.tag_name().namespace() == Some(LYSSNA_NS) && node.tag_name().name() == "voiceColor"
        })
        .filter_map(|node| {
            let name = node.attribute("name")?.trim();
            let color = node.attribute("color")?.trim();
            let valid = color.len() == 7
                && color.starts_with('#')
                && color[1..].bytes().all(|byte| byte.is_ascii_hexdigit());
            let names = artist_names(name);
            (valid && !names.is_empty()).then(|| (voice_key(&names), color.to_lowercase()))
        })
        .collect()
}

fn section_colors(
    singer: &str,
    palette: &HashMap<String, String>,
) -> Option<std::collections::BTreeMap<String, String>> {
    if palette.is_empty() {
        return None;
    }
    let colors: std::collections::BTreeMap<_, _> = voices(singer)
        .into_iter()
        .filter_map(|names| Some((names.join(" & "), palette.get(&voice_key(&names))?.clone())))
        .collect();
    (!colors.is_empty()).then_some(colors)
}

/// The voices a section heading lists, in order. Commas separate groups
/// ("Kanye West, Kanye West & JAY-Z, JAY-Z"), but in the last part only the
/// final ampersand splits ("A & B, C & D" is A & B, C, D). A trailing comma
/// closes a group, so "A & B," is one shared voice. Older files wrote
/// "A, B, B & A" for a shared final voice, so a last part that only repeats
/// listed voices stays a group.
pub(crate) fn voices(singer: &str) -> Vec<Vec<String>> {
    let Some((head, last)) = singer.rsplit_once(',') else {
        return artist_names(singer)
            .into_iter()
            .map(|name| vec![name])
            .collect();
    };
    let mut groups: Vec<Vec<String>> = head
        .split(',')
        .map(artist_names)
        .filter(|names| !names.is_empty())
        .collect();
    let mut final_names = artist_names(last);
    let listed = |name: &String| {
        groups
            .iter()
            .any(|group| group == std::slice::from_ref(name))
    };
    if final_names.len() > 1 && final_names.iter().all(listed) {
        groups.push(final_names);
    } else if let Some(lead) = final_names.pop() {
        if !final_names.is_empty() {
            groups.push(final_names);
        }
        groups.push(vec![lead]);
    }
    groups
}

/// Genius styles a section's voices plain, italic, bold in the order its
/// heading lists them; `second` and `third` are the italic and bold ones.
pub(crate) fn voice_index(
    paragraph: roxmltree::Node<'_, '_>,
    agent: Option<&str>,
    artists: &HashMap<String, String>,
) -> Option<usize> {
    let voices = voices(section_singer(paragraph)?);
    if voices.len() < 2 {
        return None;
    }
    let agent = agent?;
    if agent == "v1000" {
        voices.iter().position(|voice| voice.len() > 1)
    } else {
        let artist = artists.get(agent)?;
        voices
            .iter()
            .position(|voice| voice.len() == 1 && &voice[0] == artist)
    }
}

/// The voice a node names with `lyssna:voice`, by its place in the
/// section's list; files without it fall back to their `ttm:agent`.
pub(crate) fn node_voice(
    paragraph: roxmltree::Node<'_, '_>,
    node: roxmltree::Node<'_, '_>,
    artists: &HashMap<String, String>,
) -> Option<usize> {
    match attribute(node, "voice") {
        Some(name) => {
            let voices = voices(section_singer(paragraph)?);
            let names = artist_names(name);
            if voices.len() < 2 {
                return None;
            }
            voices
                .iter()
                .position(|voice| *voice == names)
                .or_else(|| sung_together(&voices, &names).then_some(TOGETHER))
        }
        None => voice_index(paragraph, attribute(node, "agent"), artists),
    }
}

/// Every artist a section lists on their own, singing at once, without the
/// heading naming them as a group.
pub(crate) const TOGETHER: usize = usize::MAX;

pub(crate) fn sung_together(voices: &[Vec<String>], names: &[String]) -> bool {
    let solo: Vec<&String> = voices
        .iter()
        .filter(|voice| voice.len() == 1)
        .map(|voice| &voice[0])
        .collect();
    solo.len() >= 2 && names.len() == solo.len() && solo.iter().all(|name| names.contains(name))
}

pub(crate) fn voice_style(index: usize) -> String {
    match index {
        TOGETHER => "together".to_owned(),
        0 => "first".to_owned(),
        1 => "second".to_owned(),
        2 => "third".to_owned(),
        _ => format!("voice-{}", index + 1),
    }
}

pub(crate) fn sung_by(
    paragraph: roxmltree::Node<'_, '_>,
    artists: &HashMap<String, String>,
) -> Option<String> {
    node_voice(paragraph, paragraph, artists)
        .filter(|index| *index > 0)
        .map(voice_style)
}

/// The section a paragraph starts, when it is the first in a tagged div.
pub(crate) fn section_start(
    paragraph: roxmltree::Node<'_, '_>,
) -> Option<(String, Option<String>)> {
    let div = paragraph
        .ancestors()
        .find(|node| node.has_tag_name("div"))?;
    let part = attribute(div, "songPart").or_else(|| attribute(div, "song-part"))?;
    let first = div.descendants().find(|node| node.has_tag_name("p"))?;
    (first == paragraph).then(|| {
        (
            part.to_owned(),
            section_singer(paragraph).map(str::to_owned),
        )
    })
}

pub(crate) fn annotation(node: roxmltree::Node<'_, '_>) -> bool {
    attribute(node, "role").is_some_and(|role| {
        role.contains("translation") || role.contains("roman") || role.contains("transliteration")
    })
}

/// The text of the nodes in order, a line break inside a line as one space.
fn joined_text<'a>(nodes: impl Iterator<Item = roxmltree::Node<'a, 'a>>) -> String {
    let mut text = String::new();
    let mut broken = false;
    for node in nodes {
        if line_break(node) {
            text.truncate(text.trim_end().len());
            text.push(' ');
            broken = true;
        } else if let Some(piece) = node.is_text().then(|| node.text()).flatten() {
            let piece = if broken { piece.trim_start() } else { piece };
            broken &= piece.is_empty();
            text.push_str(piece);
        }
    }
    text
}

fn line_break(node: roxmltree::Node<'_, '_>) -> bool {
    node.is_element() && node.tag_name().name() == "br"
}

pub(crate) fn node_text(node: roxmltree::Node<'_, '_>, skip_annotations: bool) -> String {
    joined_text(node.descendants().filter(|child| {
        !skip_annotations
            || !child
                .ancestors()
                .take_while(|parent| *parent != node)
                .any(annotation)
    }))
}

pub(crate) fn paragraph_text(paragraph: roxmltree::Node<'_, '_>) -> String {
    joined_text(paragraph.descendants().filter(|child| {
        !child
            .ancestors()
            .take_while(|parent| *parent != paragraph)
            .any(|parent| annotation(parent) || attribute(parent, "role") == Some("x-bg"))
    }))
}

/// Common lyric TTML uses absolute clock times, some (lrc.red) plain seconds
/// like `5.050`. Offset values with a unit like `500ms` within a paragraph
/// are relative to that paragraph's begin time.
pub(crate) fn child_time(
    node: roxmltree::Node<'_, '_>,
    name: &str,
    parent_start: u64,
) -> Option<u64> {
    let value = attribute(node, name)?;
    timestamp(value).map(|time| {
        if value.trim().ends_with('s') {
            parent_start.saturating_add(time)
        } else {
            time
        }
    })
}

/// Narrow a line's timing to its timed words, so background vocals light up
/// with their own syllables rather than with the whole lead line.
pub fn fit_to_words(line: &mut Line) {
    if let (Some(first), Some(last)) = (line.words.first(), line.words.last()) {
        line.start_ms = first.start_ms;
        line.end_ms = last.end_ms.max(first.start_ms);
    }
}

const BRACKETS: [(char, char); 4] = [('(', ')'), ('[', ']'), ('（', '）'), ('［', '］')];

/// How many brackets wrap the whole text at its start and end. One without
/// a partner counts, one closed inside the text ("(oh) yeah (hey)") doesn't.
fn wrapping_brackets(text: &str) -> (usize, usize) {
    let mut chars: Vec<char> = text.chars().filter(|c| !c.is_whitespace()).collect();
    let partner = |chars: &[char], from_start: bool| {
        let edge = if from_start {
            chars[0]
        } else {
            chars[chars.len() - 1]
        };
        let (open, close) = BRACKETS.into_iter().find(|(open, close)| {
            if from_start {
                *open == edge
            } else {
                *close == edge
            }
        })?;
        let mut depth = 0i32;
        let mut find = |index: usize| {
            if chars[index] == open {
                depth += 1;
            } else if chars[index] == close {
                depth -= 1;
            }
            depth == 0
        };
        Some(if from_start {
            (0..chars.len()).find(|index| find(*index))
        } else {
            (0..chars.len()).rev().find(|index| find(*index))
        })
    };
    let (mut leading, mut trailing) = (0, 0);
    while !chars.is_empty() {
        let last = chars.len() - 1;
        match (partner(&chars, true), partner(&chars, false)) {
            (Some(Some(end)), _) if end == last => {
                chars.pop();
                chars.remove(0);
                leading += 1;
                trailing += 1;
            }
            (Some(None), _) => {
                chars.remove(0);
                leading += 1;
            }
            (_, Some(None)) => {
                chars.pop();
                trailing += 1;
            }
            _ => break,
        }
    }
    (leading, trailing)
}

/// Background vocals already render smaller beneath the lead, so drop the
/// brackets sources wrap them in, e.g. `(oh yeah)` becomes `oh yeah`.
/// Doubled and stray ones go too: hand-made TTML sometimes closes with a
/// `))` unit of its own.
pub fn strip_background_parentheses(line: &mut Line) {
    fn unwrap(text: &str) -> String {
        let (leading, trailing) = wrapping_brackets(text);
        let mut text = text.trim();
        for _ in 0..leading {
            text = text[text.chars().next().map_or(0, char::len_utf8)..].trim_start();
        }
        for _ in 0..trailing {
            text =
                text[..text.len() - text.chars().next_back().map_or(0, char::len_utf8)].trim_end();
        }
        text.to_owned()
    }
    fn unwrap_words(words: &mut Vec<Word>) {
        let joined: String = words.iter().map(|word| word.text.as_str()).collect();
        let (leading, trailing) = wrapping_brackets(&joined);
        for _ in 0..leading {
            if let Some(word) = words.iter_mut().find(|word| !word.text.trim().is_empty()) {
                let at = word.text.len() - word.text.trim_start().len();
                word.text.remove(at);
            }
        }
        for _ in 0..trailing {
            if let Some(word) = words
                .iter_mut()
                .rev()
                .find(|word| !word.text.trim().is_empty())
                && let Some((at, _)) = word.text.trim_end().char_indices().next_back()
            {
                word.text.remove(at);
            }
        }
        words.retain(|word| !word.text.trim().is_empty());
    }
    line.text = unwrap(&line.text);
    line.romanization = unwrap(&line.romanization);
    unwrap_words(&mut line.words);
    unwrap_words(&mut line.romanization_words);
}

/// Word-timed lines sing a bracketed aside inside a sentence, as in
/// `I was a girl (I was a girl)`, as background vocals: the bracketed words
/// move to a background line right after the lead. A line that is all in
/// brackets stands alone and stays a lead line, and line-timed lyrics are
/// left alone because their words carry no timing of their own.
pub fn split_bracketed_background(lyrics: &mut Lyrics) {
    if !lyrics.synced {
        return;
    }
    let mut lines = Vec::with_capacity(lyrics.lines.len());
    for line in std::mem::take(&mut lyrics.lines) {
        match split_bracketed_line(&line) {
            Some((lead, background)) => {
                lines.push(lead);
                lines.push(background);
            }
            None => lines.push(line),
        }
    }
    lyrics.lines = lines;
}

pub(crate) fn split_bracketed_line(line: &Line) -> Option<(Line, Line)> {
    if line.background || line.words.len() < 2 {
        return None;
    }
    let mut depth = 0usize;
    let bracketed: Vec<bool> = line
        .words
        .iter()
        .map(|word| {
            let text = word.text.trim();
            let inside = depth > 0 || text.starts_with('(');
            for character in text.chars() {
                match character {
                    '(' => depth += 1,
                    ')' => depth = depth.saturating_sub(1),
                    _ => {}
                }
            }
            inside
        })
        .collect();
    if bracketed.iter().all(|inside| *inside) || !bracketed.iter().any(|inside| *inside) {
        return None;
    }
    let mut lead = Vec::new();
    let mut background = Vec::new();
    for (word, inside) in line.words.iter().zip(&bracketed) {
        if *inside {
            let mut word = word.clone();
            word.text
                .retain(|character| character != '(' && character != ')');
            if background.is_empty() {
                word.text = word.text.trim_start().to_owned();
            }
            if !word.text.trim().is_empty() {
                background.push(word);
            }
        } else {
            let mut word = word.clone();
            let joined = lead
                .last()
                .is_none_or(|previous: &Word| previous.text.ends_with(char::is_whitespace));
            if joined {
                word.text = word.text.trim_start().to_owned();
            }
            lead.push(word);
        }
    }
    if lead.is_empty() || background.is_empty() {
        return None;
    }
    let joined = |words: &[Word]| {
        words
            .iter()
            .map(|word| word.text.as_str())
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
    };
    let mut background = Line {
        start_ms: 0,
        end_ms: 0,
        text: joined(&background),
        translation: String::new(),
        romanization: String::new(),
        words: background,
        background: true,
        opposite: line.opposite,
        sung_by: line.sung_by.clone(),
        ..Line::default()
    };
    fit_to_words(&mut background);
    let lead = Line {
        text: joined(&lead),
        words: lead,
        ..line.clone()
    };
    Some((lead, background))
}

/// Sort lines chronologically by their source group while keeping each
/// background vocal directly after the lead line it belongs to.
pub fn order_with_background(mut lines: Vec<(u64, Line)>) -> Vec<Line> {
    lines.sort_by_key(|(group_start, _)| *group_start);
    lines.into_iter().map(|(_, line)| line).collect()
}

/// The timed spans of a head transliteration, each with the spaces before it.
pub(crate) fn timed_syllables(text: roxmltree::Node) -> Vec<Word> {
    let mut syllables: Vec<Word> = Vec::new();
    let mut spaced = false;
    for child in text.children() {
        if child.is_text() {
            spaced |= child
                .text()
                .is_some_and(|between| between.chars().any(char::is_whitespace));
            continue;
        }
        let Some(begin) = child
            .has_tag_name("span")
            .then(|| attribute(child, "begin").and_then(timestamp))
            .flatten()
        else {
            continue;
        };
        let end = attribute(child, "end")
            .and_then(timestamp)
            .unwrap_or(begin)
            .max(begin);
        let mut syllable = node_text(child, true);
        if syllable.trim().is_empty() {
            continue;
        }
        if spaced && !syllables.is_empty() && !syllable.starts_with(char::is_whitespace) {
            syllable.insert(0, ' ');
        }
        spaced = false;
        // A whole word's reading can carry the syllables it's sung in.
        if let Some(pieces) = split_reading(child, &syllable, begin, end) {
            syllables.extend(pieces);
            continue;
        }
        syllables.push(Word {
            start_ms: begin,
            end_ms: end,
            text: syllable,
            sung_by: None,
        });
    }
    syllables
}

/// A reading span's `lyssna:pieces` and `lyssna:starts`, as timed pieces,
/// when they spell out the span's text in order inside its timing.
pub(crate) fn split_reading(
    span: roxmltree::Node,
    text: &str,
    begin: u64,
    end: u64,
) -> Option<Vec<Word>> {
    let texts: Vec<&str> = attribute(span, "pieces")?.split('|').collect();
    let starts = attribute(span, "starts")?
        .split_whitespace()
        .map(timestamp)
        .collect::<Option<Vec<u64>>>()?;
    let leading = text.len() - text.trim_start().len();
    if texts.len() < 2
        || starts.len() + 1 != texts.len()
        || texts.concat() != text.trim()
        || !starts.windows(2).all(|pair| pair[0] < pair[1])
        || starts.first().is_some_and(|first| *first <= begin)
        || starts.last().is_some_and(|last| *last >= end)
    {
        return None;
    }
    let mut bounds = vec![begin];
    bounds.extend(starts);
    bounds.push(end);
    Some(
        texts
            .iter()
            .enumerate()
            .map(|(index, piece)| Word {
                start_ms: bounds[index],
                end_ms: bounds[index + 1],
                text: if index == 0 {
                    format!("{}{piece}", &text[..leading])
                } else {
                    (*piece).to_owned()
                },
                sung_by: None,
            })
            .collect(),
    )
}

/// The transliteration's pieces placed on the line's words: each piece sits
/// in the word it starts in, and a word can hold several. Words it leaves
/// out keep their own text when already Latin; otherwise the pieces can't
/// be trusted and none are kept.
pub(crate) fn timed_readings(words: &[Word], syllables: &[Word]) -> Vec<Word> {
    let holder = |piece: &Word| {
        words.iter().position(|word| {
            piece.start_ms + 1 >= word.start_ms
                && piece.start_ms < word.end_ms.max(word.start_ms + 1)
        })
    };
    if syllables.iter().any(|piece| holder(piece).is_none()) {
        return Vec::new();
    }
    let mut out: Vec<Word> = syllables.to_vec();
    for (index, word) in words.iter().enumerate() {
        if syllables.iter().any(|piece| holder(piece) == Some(index)) {
            continue;
        }
        if !word
            .text
            .chars()
            .all(|c| !c.is_alphabetic() || c.is_ascii())
        {
            return Vec::new();
        }
        out.push(word.clone());
    }
    out.sort_by_key(|piece| piece.start_ms);
    if let Some(first) = out.first_mut() {
        first.text = first.text.trim_start().to_owned();
    }
    out
}

pub fn parse_ttml(source: &str, duration_ms: u64) -> Result<Lyrics> {
    let document = roxmltree::Document::parse(source).context("Invalid TTML XML")?;
    // Duets: the first `person` agent declared in the head is the lead (else
    // `v1`); other single agents sing opposite. Group agents such as `v1000`
    // stay on the lead side.
    let lead_agent = document
        .descendants()
        .filter(|node| node.has_tag_name("agent") && attribute(*node, "type") == Some("person"))
        .find_map(|agent| attribute(agent, "id"))
        .unwrap_or("v1");
    // Apple-style heads carry per-line romanization and translation keyed by
    // the paragraph's `itunes:key`.
    let mut head_romanization = HashMap::new();
    let mut head_syllables = HashMap::new();
    let mut head_translation = HashMap::new();
    for text in document
        .descendants()
        .filter(|node| node.has_tag_name("text"))
    {
        let Some(key) = attribute(text, "for") else {
            continue;
        };
        let value = node_text(text, true).trim().to_owned();
        match text
            .ancestors()
            .find_map(|ancestor| match ancestor.tag_name().name() {
                "transliteration" => Some(true),
                "translation" => Some(false),
                _ => None,
            }) {
            Some(true) => {
                head_syllables.insert(key, timed_syllables(text));
                head_romanization.insert(key, value)
            }
            Some(false) => head_translation.insert(key, value),
            None => None,
        };
    }
    let artists = voice_artists(&document);
    let palette = voice_palette(&document);
    let timing = attribute(document.root_element(), "timing")
        .map(|timing| timing.trim().to_ascii_lowercase())
        .unwrap_or_default();
    let paragraphs: Vec<_> = document
        .descendants()
        .filter(|node| node.has_tag_name("p"))
        .collect();
    let begins = |node: roxmltree::Node| {
        node.descendants()
            .find_map(|node| attribute(node, "begin").and_then(timestamp))
    };
    let synced = timing != "none" && paragraphs.iter().any(|line| begins(*line).is_some());
    let mut lines: Vec<(u64, Line)> = Vec::new();
    // Whether each worded line is one span as long as the line.
    let mut whole_lines: Vec<bool> = Vec::new();
    let mut previous_end = 0;
    for (index, paragraph) in paragraphs.iter().copied().enumerate() {
        let start_ms = begins(paragraph).unwrap_or(previous_end);
        // Offsets inside a paragraph count from its own begin, if it has one.
        let base = if attribute(paragraph, "begin").is_some() {
            start_ms
        } else {
            0
        };
        let end_ms = attribute(paragraph, "end")
            .and_then(timestamp)
            .or_else(|| {
                attribute(paragraph, "dur")
                    .and_then(timestamp)
                    .map(|time| start_ms + time)
            })
            .or_else(|| {
                paragraphs[index + 1..]
                    .iter()
                    .find_map(|next| begins(*next))
                    .filter(|next| *next > start_ms)
            })
            .unwrap_or(if duration_ms > start_ms {
                duration_ms
            } else {
                start_ms + 5000
            });
        // Some exported files carry a bogus paragraph end (e.g. 00:00.000).
        // Recover from word timings below; drop the paragraph if it has none.
        let broken_end = end_ms < start_ms;
        let end_ms = end_ms.max(start_ms);
        previous_end = end_ms;
        let opposite = attribute(paragraph, "agent")
            .is_some_and(|agent| agent != lead_agent && !agent.ends_with("000"));
        let sung_by = sung_by(paragraph, &artists);
        let (section, section_singer) = section_start(paragraph).unzip();
        let section_singer = section_singer.flatten();
        let mut line = Line {
            start_ms,
            end_ms,
            text: paragraph_text(paragraph).trim().to_owned(),
            background: attribute(paragraph, "role") == Some("x-bg")
                || lyssna_attribute(paragraph, "background") == Some("true"),
            opposite,
            sung_by: sung_by.clone(),
            voice_colors: section_singer
                .as_deref()
                .and_then(|singer| section_colors(singer, &palette)),
            section,
            section_singer,
            direction: declared_direction(paragraph),
            ..Line::default()
        };
        let blank_background = Line {
            start_ms,
            end_ms,
            background: true,
            opposite,
            sung_by,
            ..Line::default()
        };
        // Each `x-bg` span is its own background vocal, not one merged line.
        let mut backgrounds: Vec<(roxmltree::NodeId, Line)> = Vec::new();
        // Readings written inside the line can time their own pieces.
        let mut readings: Vec<(Option<roxmltree::NodeId>, Vec<Word>)> = Vec::new();
        for span in paragraph
            .descendants()
            .filter(|node| node.has_tag_name("span"))
        {
            let owner = span
                .ancestors()
                .take_while(|parent| *parent != paragraph)
                .find(|parent| attribute(*parent, "role") == Some("x-bg"));
            let target = match owner {
                Some(owner) => {
                    let id = owner.id();
                    if !backgrounds.iter().any(|(owner, _)| *owner == id) {
                        // A backing vocal can name its own voice.
                        let own = attribute(owner, "voice").is_some()
                            || attribute(owner, "agent").is_some();
                        let voice = own
                            .then(|| node_voice(paragraph, owner, &artists))
                            .flatten()
                            .filter(|index| *index > 0)
                            .map(voice_style);
                        backgrounds.push((
                            id,
                            Line {
                                sung_by: if own {
                                    voice
                                } else {
                                    blank_background.sung_by.clone()
                                },
                                direction: declared_direction(owner),
                                ..blank_background.clone()
                            },
                        ));
                    }
                    &mut backgrounds
                        .iter_mut()
                        .find(|(owner, _)| *owner == id)
                        .expect("background just added")
                        .1
                }
                None => &mut line,
            };
            let role = attribute(span, "role").unwrap_or_default();
            if role.contains("translation") {
                target.translation = node_text(span, false).trim().into();
                continue;
            }
            if role.contains("roman") || role.contains("transliteration") {
                target.romanization = node_text(span, false).trim().into();
                readings.push((owner.map(|owner| owner.id()), timed_syllables(span)));
                continue;
            }
            if role == "x-bg" {
                // An untimed background span still shows as a static line.
                if !span
                    .descendants()
                    .any(|child| child != span && attribute(child, "begin").is_some())
                {
                    target.text = node_text(span, true).trim().into();
                    if let Some(begin) = child_time(span, "begin", base) {
                        target.start_ms = begin;
                        target.end_ms = child_time(span, "end", base).unwrap_or(end_ms).max(begin);
                    }
                }
                continue;
            }
            if span
                .ancestors()
                .take_while(|parent| *parent != paragraph)
                .any(annotation)
            {
                continue;
            }
            if span
                .children()
                .any(|child| child.is_element() && attribute(child, "begin").is_some())
            {
                continue;
            }
            if let Some(word_start) = child_time(span, "begin", base) {
                let word_end = child_time(span, "end", base).unwrap_or(end_ms);
                let mut text = node_text(span, true);
                // Syllables of one word sit in adjacent spans; whitespace text
                // between spans is what separates words.
                let spaced = span.prev_sibling().is_some_and(|sibling| {
                    line_break(sibling)
                        || sibling
                            .text()
                            .is_some_and(|between| between.chars().any(char::is_whitespace))
                });
                if spaced
                    && target
                        .words
                        .last()
                        .is_some_and(|word| !word.text.ends_with(char::is_whitespace))
                    && !text.starts_with(char::is_whitespace)
                {
                    text.insert(0, ' ');
                }
                // A space timed as a span of its own still separates words.
                if !text.is_empty()
                    && text.trim().is_empty()
                    && let Some(last) = target.words.last_mut()
                    && !last.text.ends_with(char::is_whitespace)
                {
                    last.text.push(' ');
                }
                if !text.trim().is_empty() && word_end >= word_start {
                    let named = attribute(span, "voice").is_some()
                        || attribute(span, "agent")
                            .is_some_and(|agent| Some(agent) != attribute(paragraph, "agent"));
                    target.words.push(Word {
                        start_ms: word_start,
                        end_ms: word_end,
                        text,
                        // `first` too, so a word sung by the first voice in a
                        // line another voice sings shows plain.
                        sung_by: named
                            .then(|| node_voice(paragraph, span, &artists))
                            .flatten()
                            .map(voice_style),
                    });
                }
            }
        }
        let mut whole = true;
        for (owner, target) in std::iter::once((None, &mut line)).chain(
            backgrounds
                .iter_mut()
                .map(|(owner, background)| (Some(*owner), background)),
        ) {
            let syllables = readings
                .iter()
                .rev()
                .find(|(reading, _)| *reading == owner)
                .map_or(&[][..], |(_, syllables)| syllables);
            if !syllables.is_empty() {
                target.romanization_words = timed_readings(&target.words, syllables);
            }
            whole &= match target.words.as_slice() {
                [] => true,
                [word] => {
                    (word.start_ms, word.end_ms) == (target.start_ms, target.end_ms)
                        && word.sung_by.is_none()
                        && syllables.len() < 2
                }
                _ => false,
            };
            if !target.words.is_empty() {
                target.text = target
                    .words
                    .iter()
                    .map(|word| word.text.as_str())
                    .collect::<String>()
                    .trim()
                    .to_owned();
            }
            if target.background {
                strip_background_parentheses(target);
            }
            fit_to_words(target);
        }
        if broken_end
            && line.words.is_empty()
            && backgrounds.iter().all(|(_, bg)| bg.words.is_empty())
        {
            continue;
        }
        if let Some(key) = attribute(paragraph, "key") {
            if line.romanization.is_empty()
                && let Some(text) = head_romanization.get(key)
            {
                line.romanization = text.clone();
                if let Some(syllables) = head_syllables.get(key) {
                    whole &= syllables.len() < 2;
                    line.romanization_words = timed_readings(&line.words, syllables);
                }
            }
            if line.translation.is_empty()
                && let Some(text) = head_translation.get(key)
            {
                line.translation = text.clone();
            }
        }
        // Order by the words, not the paragraph's `begin`: some files carry a
        // `begin` of 0 on lines sung much later, which floats them to the top.
        let group_start = std::iter::once(&line)
            .chain(backgrounds.iter().map(|(_, background)| background))
            .filter(|part| !part.words.is_empty())
            .map(|part| part.start_ms)
            .min()
            .unwrap_or(start_ms);
        whole_lines.push(whole);
        let opening = lines.len();
        if !line.text.is_empty() || !line.romanization.is_empty() {
            lines.push((group_start, line));
        } else if let Some((_, first_bg)) = backgrounds.first_mut() {
            first_bg.section = line.section;
            first_bg.section_singer = line.section_singer;
            first_bg.voice_colors = line.voice_colors;
        }
        for (_, background) in backgrounds {
            if !background.text.is_empty() {
                lines.push((group_start, background));
            }
        }
        if let Some((_, first)) = lines.get_mut(opening) {
            first.standalone_background = first.background;
        }
    }
    ensure!(!lines.is_empty(), "No lyric lines found in this TTML file");
    // Older exports declare word timing while wrapping every line in a span.
    let whole_lines_only = whole_lines.iter().all(|whole| *whole)
        && lines
            .iter()
            .any(|(_, line)| !line.words.is_empty() && line.text.contains(char::is_whitespace));
    if !synced || timing == "line" || whole_lines_only {
        for (_, line) in &mut lines {
            line.words.clear();
            line.romanization_words.clear();
        }
    }
    if !synced {
        for (group_start, line) in &mut lines {
            (*group_start, line.start_ms, line.end_ms) = (0, 0, 0);
        }
    }
    for (index, (_, line)) in lines.iter_mut().enumerate() {
        line.ttml_index = Some(index);
    }
    let lines = order_with_background(lines);
    Ok(Lyrics {
        lines,
        source: "Local TTML".into(),
        songwriters: document
            .descendants()
            .filter(|node| {
                node.is_element() && node.tag_name().name().eq_ignore_ascii_case("songwriter")
            })
            .filter_map(|node| node.text())
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .take(100)
            .map(str::to_owned)
            .collect(),
        synced,
        ..Lyrics::default()
    })
}
