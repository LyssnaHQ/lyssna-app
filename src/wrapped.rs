//! Spotify Wrapped, read from the same feed Spotify's phone app shows it from.
//!
//! The stories are server-driven layouts whose templates change every year, so
//! instead of decoding one year's schema this reads what every year shares:
//! styled text (with `$1` values filled in), animation numbers, songs and
//! pictures, in the order Spotify lays them out.

use anyhow::{Context, Result};
use librespot_core::Session;
use reqwest::Method;
use serde::Serialize;

const ELIGIBLE: &str = "/campaigns-service/v1/campaigns/wrapped/consumer/eligible";
const FEED: &str = "/watch-feed-view/v1/feed";
const LAYOUT: &str = "type.googleapis.com/spotify.wrapped.v1.WrappedLayout";

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Wrapped {
    pub stories: Vec<Story>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Story {
    pub id: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub number: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    pub lines: Vec<Line>,
    pub facts: Vec<Fact>,
    pub songs: Vec<Song>,
    pub pictures: Vec<Picture>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Line {
    pub text: String,
    /// Spotify's font step: smaller is bigger, 3 being a headline.
    pub size: u64,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Fact {
    pub name: String,
    pub value: f64,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Song {
    pub uri: String,
    pub title: String,
    pub artists: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Picture {
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alt: Option<String>,
}

pub async fn load(session: &Session) -> Result<Wrapped> {
    let eligible = session
        .spclient()
        .request(&Method::GET, ELIGIBLE, None, None)
        .await
        .context("Spotify didn't answer about Wrapped")?;
    if !is_eligible(&eligible) {
        return Ok(Wrapped::default());
    }
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert("content-type", "application/protobuf".parse()?);
    headers.insert("accept", "application/protobuf".parse()?);
    let body = feed_request();
    let reply = session
        .spclient()
        .request(&Method::POST, FEED, Some(headers), Some(&body))
        .await
        .context("Spotify didn't send your Wrapped")?;
    Ok(parse_feed(&reply))
}

fn is_eligible(reply: &[u8]) -> bool {
    fields(reply).is_some_and(|fields| {
        fields
            .iter()
            .any(|(number, value)| *number == 1 && matches!(value, Value::Varint(1)))
    })
}

/// The request the phone sends on opening `spotify:watch-feed:wrapped`:
/// the feed's name, then its link's query as parameters.
fn feed_request() -> Vec<u8> {
    let mut out = Vec::new();
    put_bytes(1, b"wrapped", &mut out);
    let mut entry = Vec::new();
    put_bytes(1, b"loadingPlaceholder", &mut entry);
    put_bytes(2, b"pageApiDefault", &mut entry);
    put_bytes(99, &entry, &mut out);
    out
}

fn put_varint(mut value: u64, out: &mut Vec<u8>) {
    while value >= 0x80 {
        out.push((value as u8) | 0x80);
        value >>= 7;
    }
    out.push(value as u8);
}

fn put_bytes(field: u64, data: &[u8], out: &mut Vec<u8>) {
    put_varint((field << 3) | 2, out);
    put_varint(data.len() as u64, out);
    out.extend_from_slice(data);
}

#[derive(Debug, Clone, Copy)]
enum Value<'a> {
    Varint(u64),
    Bytes(&'a [u8]),
    Fixed32([u8; 4]),
    Fixed64,
}

fn varint(bytes: &[u8], at: &mut usize) -> Option<u64> {
    let mut value = 0u64;
    for shift in (0..64).step_by(7) {
        let byte = *bytes.get(*at)?;
        *at += 1;
        value |= u64::from(byte & 0x7f) << shift;
        if byte < 0x80 {
            return Some(value);
        }
    }
    None
}

/// A protobuf message's fields, or None when the bytes aren't one.
fn fields(bytes: &[u8]) -> Option<Vec<(u64, Value<'_>)>> {
    let mut at = 0;
    let mut out = Vec::new();
    while at < bytes.len() {
        let key = varint(bytes, &mut at)?;
        let number = key >> 3;
        if number == 0 {
            return None;
        }
        let value = match key & 7 {
            0 => Value::Varint(varint(bytes, &mut at)?),
            1 => {
                bytes.get(at..at + 8)?;
                at += 8;
                Value::Fixed64
            }
            2 => {
                let length = usize::try_from(varint(bytes, &mut at)?).ok()?;
                let data = bytes.get(at..at.checked_add(length)?)?;
                at += length;
                Value::Bytes(data)
            }
            5 => {
                let data: [u8; 4] = bytes.get(at..at + 4)?.try_into().ok()?;
                at += 4;
                Value::Fixed32(data)
            }
            _ => return None,
        };
        out.push((number, value));
    }
    Some(out)
}

fn text<'a>(value: &Value<'a>) -> Option<&'a str> {
    let Value::Bytes(bytes) = *value else {
        return None;
    };
    std::str::from_utf8(bytes)
        .ok()
        .filter(|text| !text.is_empty() && !text.chars().any(char::is_control))
}

fn message<'a>(value: &Value<'a>) -> Option<Vec<(u64, Value<'a>)>> {
    match value {
        Value::Bytes(bytes) if !bytes.is_empty() && text(value).is_none() => fields(bytes),
        _ => None,
    }
}

fn field<'a, 'b>(fields: &'b [(u64, Value<'a>)], number: u64) -> Option<&'b Value<'a>> {
    fields
        .iter()
        .find_map(|(n, value)| (*n == number).then_some(value))
}

fn field_text<'a>(fields: &[(u64, Value<'a>)], number: u64) -> Option<&'a str> {
    field(fields, number).and_then(text)
}

fn is_colour(text: &str) -> bool {
    text.strip_prefix('#').is_some_and(|hex| {
        matches!(hex.len(), 6 | 8) && hex.bytes().all(|byte| byte.is_ascii_hexdigit())
    })
}

/// Displayed text: its words, then a colour or a font step.
fn styled_text<'a>(fields: &[(u64, Value<'a>)]) -> Option<(&'a str, Option<&'a str>, u64)> {
    let words = field_text(fields, 1)?;
    let colour = field_text(fields, 2).filter(|colour| is_colour(colour));
    let size = match field(fields, 3) {
        Some(Value::Varint(size)) => Some(*size),
        _ => None,
    };
    (!is_colour(words) && (colour.is_some() || size.is_some())).then_some((
        words,
        colour,
        size.unwrap_or(0),
    ))
}

fn parse_feed(reply: &[u8]) -> Wrapped {
    let mut stories = Vec::new();
    if let Some(top) = fields(reply) {
        collect_layouts(&top, &mut stories, 0);
    }
    Wrapped { stories }
}

fn collect_layouts(fields: &[(u64, Value)], stories: &mut Vec<Story>, depth: usize) {
    if depth > 4 {
        return;
    }
    if field_text(fields, 1) == Some(LAYOUT) {
        if let Some(layout) = field(fields, 2).and_then(message)
            && let Some(story) = story(&layout)
        {
            stories.push(story);
        }
        return;
    }
    for (_, value) in fields {
        if let Some(inner) = message(value) {
            collect_layouts(&inner, stories, depth + 1);
        }
    }
}

fn story(layout: &[(u64, Value)]) -> Option<Story> {
    let id = field_text(layout, 1)?.to_owned();
    // Wrapped Party compares friends live; Lyssna has no party to start.
    if id.starts_with("wrapped-party") {
        return None;
    }
    let card = field(layout, 6).and_then(message)?;
    let mut story = Story {
        id,
        label: field_text(&card, 3).unwrap_or_default().to_owned(),
        background: field_text(&card, 4)
            .filter(|colour| is_colour(colour))
            .map(str::to_owned),
        ..Story::default()
    };
    // The card's own fields hold its id, labels and sharing; anything larger
    // is the year's content, one template per field inside.
    for (number, value) in &card {
        if *number <= 5 {
            continue;
        }
        let Some(content) = message(value) else {
            continue;
        };
        for (_, value) in &content {
            let Some(template) = message(value) else {
                continue;
            };
            if story.number.is_none()
                && let Some(Value::Varint(number)) = field(&template, 1)
                && *number >= 10
            {
                story.number = Some(*number);
            }
            if story.summary.is_none() {
                story.summary = template
                    .iter()
                    .filter_map(|(_, value)| text(value))
                    .find(|text| text.split_whitespace().count() >= 4 && !text.contains("://"))
                    .map(str::to_owned);
            }
            walk(&template, &mut story, 0);
        }
    }
    story
        .lines
        .retain(|line| line.text.trim().chars().count() > 2 && !is_hint(&line.text));
    let mut seen = std::collections::HashSet::new();
    story.lines.retain(|line| seen.insert(line.text.clone()));
    let songs: std::collections::HashSet<_> = story
        .songs
        .iter()
        .filter_map(|song| song.image.clone())
        .collect();
    let mut seen = std::collections::HashSet::new();
    story
        .pictures
        .retain(|picture| !songs.contains(&picture.url) && seen.insert(picture.url.clone()));
    let mut seen = std::collections::HashSet::new();
    story.songs.retain(|song| seen.insert(song.uri.clone()));
    // Animations set a value twice (a guess, then the answer); the last wins.
    let mut facts: Vec<Fact> = Vec::new();
    for fact in story.facts.drain(..) {
        facts.retain(|kept| kept.name != fact.name);
        facts.push(fact);
    }
    story.facts = facts;
    let empty = story.lines.is_empty()
        && story.songs.is_empty()
        && story.pictures.is_empty()
        && story.number.is_none();
    (!empty).then_some(story)
}

/// Controls and fallbacks drawn on the card rather than part of the story.
fn is_hint(text: &str) -> bool {
    const CONTROLS: [&str; 7] = [
        "Share",
        "Share this story",
        "Retry",
        "Look around",
        "Keep going",
        "Start a party",
        "Next",
    ];
    const STARTS: [&str; 6] = [
        "Tap ",
        "Swipe ",
        "Open receipt",
        "We couldn\u{2019}t load this story",
        "But there\u{2019}s more Wrapped for you",
        "Looks like this place isn\u{2019}t ready",
    ];
    let icon = text.contains('-')
        && text
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte == b'-');
    icon || CONTROLS.contains(&text) || STARTS.iter().any(|start| text.starts_with(start))
}

fn walk(fields: &[(u64, Value)], story: &mut Story, depth: usize) {
    if depth > 40 {
        return;
    }
    // Text with values: "You played this $1 days in a row." and its values.
    if let Some(template) = field(fields, 1).and_then(message)
        && let Some((words, colour, size)) = styled_text(&template)
        && words.contains("$1")
    {
        let values: Vec<&str> = fields
            .iter()
            .filter(|(number, _)| *number == 2)
            .filter_map(|(_, value)| message(value))
            .filter_map(|value| styled_text(&value).map(|(words, _, _)| words))
            .collect();
        let mut line = words.to_owned();
        for (index, value) in values.iter().enumerate().rev() {
            line = line.replace(&format!("${}", index + 1), value);
        }
        add_line(story, line, colour, size);
        return;
    }
    if let Some((words, colour, size)) = styled_text(fields) {
        add_line(story, words.to_owned(), colour, size);
        return;
    }
    if let Some(name) = field_text(fields, 1).filter(|name| is_property(name))
        && let Some(value) = field(fields, 2).and_then(message)
    {
        if let Some(Value::Fixed32(bytes)) = field(&value, 3) {
            story.facts.push(Fact {
                name: name.to_owned(),
                value: f64::from(f32::from_le_bytes(*bytes)),
            });
        }
        return;
    }
    if let Some(uri) = field_text(fields, 3).filter(|uri| uri.starts_with("spotify:track:"))
        && let Some(title) = field_text(fields, 1)
    {
        story.songs.push(Song {
            uri: uri.to_owned(),
            title: title.to_owned(),
            artists: field_text(fields, 2).unwrap_or_default().to_owned(),
            image: field_text(fields, 4)
                .filter(|url| url.starts_with("https://"))
                .map(str::to_owned),
        });
        return;
    }
    if let Some(url) = field_text(fields, 1).filter(|url| is_picture(url)) {
        story.pictures.push(Picture {
            url: url.to_owned(),
            alt: field_text(fields, 2)
                .filter(|alt| !alt.starts_with("https://"))
                .map(str::to_owned),
        });
        return;
    }
    for (_, value) in fields {
        if let Some(url) = text(value).filter(|url| is_picture(url)) {
            story.pictures.push(Picture {
                url: url.to_owned(),
                alt: None,
            });
        } else if let Some(inner) = message(value) {
            walk(&inner, story, depth + 1);
        }
    }
}

fn add_line(story: &mut Story, text: String, colour: Option<&str>, size: u64) {
    if story.accent.is_none() {
        story.accent = colour.map(str::to_owned);
    }
    story.lines.push(Line { text, size });
}

fn is_property(name: &str) -> bool {
    name.len() <= 40
        && name.starts_with(|first: char| first.is_ascii_lowercase())
        && name.chars().all(|c| c.is_ascii_alphanumeric())
}

fn is_picture(url: &str) -> bool {
    url.starts_with("https://i.scdn.co/image/")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bytes(field: u64, data: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        put_bytes(field, data, &mut out);
        out
    }
    fn number(field: u64, value: u64) -> Vec<u8> {
        let mut out = Vec::new();
        put_varint(field << 3, &mut out);
        put_varint(value, &mut out);
        out
    }
    fn styled(words: &str, colour: &str, size: u64) -> Vec<u8> {
        [
            bytes(1, words.as_bytes()),
            bytes(2, colour.as_bytes()),
            number(3, size),
        ]
        .concat()
    }
    fn single(words: &str, size: u64) -> Vec<u8> {
        bytes(6, &bytes(1, &styled(words, "#F7948B", size)))
    }
    fn layout(id: &str, template: Vec<u8>) -> Vec<u8> {
        let card = [
            bytes(1, id.as_bytes()),
            bytes(3, b"Your Minutes Listened story"),
            bytes(4, b"#1F1F1F"),
            bytes(2026, &bytes(21, &template)),
        ]
        .concat();
        let layout = [bytes(1, id.as_bytes()), bytes(6, &card)].concat();
        bytes(
            2,
            &[bytes(1, LAYOUT.as_bytes()), bytes(2, &layout)].concat(),
        )
    }

    #[test]
    fn a_story_reads_its_text_values_songs_and_pictures() {
        let multi = [
            bytes(
                1,
                &styled("You're in the top $1, outplaying $2 people.", "#CDED74", 4),
            ),
            bytes(2, &styled("1%", "#CDED74", 4)),
            bytes(2, &styled("994 million", "#CDED74", 4)),
        ]
        .concat();
        let song = [
            bytes(1, b"Stronger"),
            bytes(2, b"Kanye West"),
            bytes(3, b"spotify:track:0j2T0R9dR9qdJYsB7ciXhf"),
            bytes(4, b"https://i.scdn.co/image/cover"),
        ]
        .concat();
        let property = [
            bytes(1, b"listeningAge"),
            bytes(
                2,
                &[vec![(3 << 3) | 5], 35f32.to_le_bytes().to_vec()].concat(),
            ),
        ]
        .concat();
        let template = [
            number(1, 85_910),
            bytes(2, &single("minutes listened", 3)),
            bytes(3, &single("12", 3)),
            bytes(4, &bytes(7, &multi)),
            bytes(5, &bytes(3, &property)),
            bytes(6, &bytes(7, &song)),
            bytes(
                7,
                &[
                    bytes(1, b"https://i.scdn.co/image/artist"),
                    bytes(2, b"Joji"),
                ]
                .concat(),
            ),
            bytes(8, b"Your listening age is 35"),
            bytes(9, &single("Tap to change tracks", 6)),
            bytes(10, &single("arrow-left", 6)),
            bytes(
                11,
                &bytes(
                    6,
                    &bytes(1, &[bytes(1, b"#232323"), number(3, 24)].concat()),
                ),
            ),
            bytes(12, &single("We couldn\u{2019}t load this story.", 4)),
        ]
        .concat();
        let feed = [
            layout("minutes-listened-2", template),
            layout("empty", Vec::new()),
        ]
        .concat();

        let wrapped = parse_feed(&feed);

        assert_eq!(wrapped.stories.len(), 1);
        let story = &wrapped.stories[0];
        assert_eq!(story.id, "minutes-listened-2");
        assert_eq!(story.label, "Your Minutes Listened story");
        assert_eq!(story.background.as_deref(), Some("#1F1F1F"));
        assert_eq!(story.accent.as_deref(), Some("#F7948B"));
        assert_eq!(story.number, Some(85_910));
        assert_eq!(story.summary.as_deref(), Some("Your listening age is 35"));
        let lines: Vec<_> = story.lines.iter().map(|line| line.text.as_str()).collect();
        assert_eq!(
            lines,
            [
                "minutes listened",
                "You're in the top 1%, outplaying 994 million people."
            ]
        );
        assert_eq!(story.lines[0].size, 3);
        assert_eq!(
            story.facts,
            [Fact {
                name: "listeningAge".into(),
                value: 35.0
            }]
        );
        assert_eq!(story.songs.len(), 1);
        assert_eq!(story.songs[0].artists, "Kanye West");
        assert_eq!(story.pictures.len(), 1);
        assert_eq!(story.pictures[0].alt.as_deref(), Some("Joji"));
    }

    #[test]
    fn the_request_asks_for_the_wrapped_feed() {
        let request = feed_request();
        let top = fields(&request).unwrap();
        assert_eq!(field_text(&top, 1), Some("wrapped"));
        let entry = field(&top, 99).and_then(message).unwrap();
        assert_eq!(field_text(&entry, 1), Some("loadingPlaceholder"));
    }

    #[test]
    fn eligibility_is_spotifys_yes() {
        assert!(is_eligible(&[0x08, 0x01]));
        assert!(!is_eligible(&[]));
        assert!(!is_eligible(&[0x08, 0x00]));
    }

    #[test]
    fn broken_bytes_are_not_a_message() {
        assert!(fields(&[0x0a, 0x05, b'a']).is_none());
        assert!(parse_feed(&[0xff, 0xff]).stories.is_empty());
    }
}
