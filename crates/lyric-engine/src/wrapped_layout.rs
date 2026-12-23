//! Wrapped story slide layout builder, countdown placement, and duration calculation.

use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value};

const HEADING_BOX: &str = "#232323";

#[derive(Clone, Debug)]
struct WrappedLine {
    text: String,
    size: i64,
    boxed: Option<String>,
    colour: Option<String>,
    byline: Option<bool>,
}

impl WrappedLine {
    fn from_val(v: &Value) -> Self {
        Self {
            text: str_at(v, "text"),
            size: v.get("size").and_then(Value::as_i64).unwrap_or(0),
            boxed: opt_str(v, "boxed"),
            colour: opt_str(v, "colour"),
            byline: v.get("byline").and_then(Value::as_bool),
        }
    }

    fn to_val(&self) -> Value {
        let mut m = Map::new();
        m.insert("text".into(), Value::String(self.text.clone()));
        m.insert("size".into(), Value::Number(self.size.into()));
        if let Some(boxed) = &self.boxed {
            m.insert("boxed".into(), Value::String(boxed.clone()));
        }
        if let Some(colour) = &self.colour {
            m.insert("colour".into(), Value::String(colour.clone()));
        }
        if let Some(byline) = self.byline {
            m.insert("byline".into(), Value::Bool(byline));
        }
        Value::Object(m)
    }
}

#[derive(Clone, Debug)]
struct WrappedSong {
    uri: String,
    title: String,
    artists: String,
    image: Option<String>,
    preview: Option<String>,
}

impl WrappedSong {
    fn from_val(v: &Value) -> Self {
        Self {
            uri: str_at(v, "uri"),
            title: str_at(v, "title"),
            artists: str_at(v, "artists"),
            image: opt_str(v, "image"),
            preview: opt_str(v, "preview"),
        }
    }

    fn to_val(&self) -> Value {
        let mut m = Map::new();
        m.insert("uri".into(), Value::String(self.uri.clone()));
        m.insert("title".into(), Value::String(self.title.clone()));
        m.insert("artists".into(), Value::String(self.artists.clone()));
        if let Some(image) = &self.image {
            m.insert("image".into(), Value::String(image.clone()));
        }
        if let Some(preview) = &self.preview {
            m.insert("preview".into(), Value::String(preview.clone()));
        }
        Value::Object(m)
    }
}

#[derive(Clone, Debug)]
struct WrappedPicture {
    url: String,
    alt: Option<String>,
}

impl WrappedPicture {
    fn from_val(v: &Value) -> Self {
        Self {
            url: str_at(v, "url"),
            alt: opt_str(v, "alt"),
        }
    }

    fn to_val(&self) -> Value {
        let mut m = Map::new();
        m.insert("url".into(), Value::String(self.url.clone()));
        if let Some(alt) = &self.alt {
            m.insert("alt".into(), Value::String(alt.clone()));
        }
        Value::Object(m)
    }
}

#[derive(Clone, Debug)]
struct WrappedStory {
    id: String,
    number: Option<f64>,
    audio: Option<WrappedSong>,
    lines: Vec<WrappedLine>,
    songs: Vec<WrappedSong>,
    pictures: Vec<WrappedPicture>,
    has_quiz: bool,
    quiz_reveal: Vec<WrappedLine>,
    video_ms: Option<f64>,
    /// The year's top artists in order, for a summary.
    ranked_artists: Vec<String>,
}

impl WrappedStory {
    fn from_val(v: &Value) -> Self {
        let lines = v
            .get("lines")
            .and_then(Value::as_array)
            .map(|arr| arr.iter().map(WrappedLine::from_val).collect())
            .unwrap_or_default();
        let songs = v
            .get("songs")
            .and_then(Value::as_array)
            .map(|arr| arr.iter().map(WrappedSong::from_val).collect())
            .unwrap_or_default();
        let pictures = v
            .get("pictures")
            .and_then(Value::as_array)
            .map(|arr| arr.iter().map(WrappedPicture::from_val).collect())
            .unwrap_or_default();
        let quiz = v.get("quiz").filter(|q| q.is_object());
        let quiz_reveal = quiz
            .and_then(|q| q.get("reveal"))
            .and_then(Value::as_array)
            .map(|arr| arr.iter().map(WrappedLine::from_val).collect())
            .unwrap_or_default();
        let video_ms = v
            .get("video")
            .and_then(|vid| vid.get("ms"))
            .and_then(Value::as_f64);
        Self {
            id: str_at(v, "id"),
            number: v.get("number").and_then(Value::as_f64),
            audio: v
                .get("audio")
                .filter(|a| a.is_object())
                .map(WrappedSong::from_val),
            lines,
            songs,
            pictures,
            has_quiz: quiz.is_some(),
            quiz_reveal,
            video_ms,
            ranked_artists: v
                .get("ranked_artists")
                .and_then(Value::as_array)
                .map(|names| {
                    names
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default(),
        }
    }
}

fn str_at(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn opt_str(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_owned)
}

/// JS `text.split(/\s+/).length`: empty string splits to `[""]` (length 1).
fn js_word_count(text: &str) -> usize {
    let mut parts = 1_usize;
    let mut in_ws = false;
    for ch in text.chars() {
        if ch.is_whitespace() {
            if !in_ws {
                parts += 1;
                in_ws = true;
            }
        } else {
            in_ws = false;
        }
    }
    parts
}

pub fn line_kind(size: i64) -> &'static str {
    if (1..=3).contains(&size) {
        "headline"
    } else if size == 4 || size == 17 {
        "title"
    } else if size == 5 || size == 7 || size == 10 {
        "detail"
    } else {
        "body"
    }
}

fn is_small_kind(size: i64) -> bool {
    matches!(line_kind(size), "body" | "detail")
}

fn is_heading_kind(size: i64) -> bool {
    matches!(line_kind(size), "headline" | "title")
}

fn is_year(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.len() == 4
        && ((bytes[0] == b'1' && bytes[1] == b'9') || (bytes[0] == b'2' && bytes[1] == b'0'))
        && bytes[2].is_ascii_digit()
        && bytes[3].is_ascii_digit()
}

/// "3" or "#3", the places a ranking numbers itself with.
fn rank_of(text: &str) -> Option<u32> {
    let t = text.trim();
    let digits = t.strip_prefix('#').unwrap_or(t);
    if !(1..=2).contains(&digits.len()) || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok()
}

fn is_playlist_heading(text: &str) -> bool {
    let text = text.trim().to_lowercase();
    text.strip_prefix("your ").unwrap_or(&text) == "top playlists"
}

fn is_playlist_story(story: &WrappedStory) -> bool {
    let id = story.id.to_lowercase();
    ["top-playlists", "top-playlist"].iter().any(|name| {
        id.strip_prefix(name)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('-'))
    }) || story
        .lines
        .iter()
        .any(|line| is_playlist_heading(&line.text))
}

fn is_title_case(text: &str) -> bool {
    for word in text.split_whitespace() {
        if word.chars().next().is_some_and(char::is_lowercase) {
            return false;
        }
    }
    true
}

#[derive(Clone, Debug)]
struct WrappedEntry {
    rank: Option<u32>,
    image: Option<String>,
    title: String,
    eyebrow: Option<String>,
    sub: Option<String>,
    uri: Option<String>,
    note: Option<String>,
    extra: Option<(String, String, Option<String>)>,
}

impl WrappedEntry {
    fn to_val(&self) -> Value {
        let mut m = Map::new();
        if let Some(rank) = self.rank {
            m.insert("rank".into(), Value::Number(rank.into()));
        }
        if let Some(image) = &self.image {
            m.insert("image".into(), Value::String(image.clone()));
        }
        m.insert("title".into(), Value::String(self.title.clone()));
        if let Some(eyebrow) = &self.eyebrow {
            m.insert("eyebrow".into(), Value::String(eyebrow.clone()));
        }
        if let Some(sub) = &self.sub {
            m.insert("sub".into(), Value::String(sub.clone()));
        }
        if let Some(uri) = &self.uri {
            m.insert("uri".into(), Value::String(uri.clone()));
        }
        if let Some(note) = &self.note {
            m.insert("note".into(), Value::String(note.clone()));
        }
        if let Some((img, title, uri)) = &self.extra {
            let mut em = Map::new();
            em.insert("image".into(), Value::String(img.clone()));
            em.insert("title".into(), Value::String(title.clone()));
            if let Some(u) = uri {
                em.insert("uri".into(), Value::String(u.clone()));
            }
            m.insert("extra".into(), Value::Object(em));
        }
        Value::Object(m)
    }
}

#[derive(Clone, Debug)]
struct WrappedYear {
    year: String,
    text: Option<String>,
    image: Option<String>,
    song: Option<WrappedSong>,
}

impl WrappedYear {
    fn to_val(&self) -> Value {
        let mut m = Map::new();
        m.insert("year".into(), Value::String(self.year.clone()));
        if let Some(text) = &self.text {
            m.insert("text".into(), Value::String(text.clone()));
        }
        if let Some(image) = &self.image {
            m.insert("image".into(), Value::String(image.clone()));
        }
        if let Some(song) = &self.song {
            m.insert("song".into(), song.to_val());
        }
        Value::Object(m)
    }
}

#[derive(Clone, Debug)]
struct WrappedCard {
    title: String,
    image: Option<String>,
    sections: Vec<(String, Vec<(String, bool)>)>,
}

impl WrappedCard {
    fn to_val(&self) -> Value {
        let mut m = Map::new();
        m.insert("title".into(), Value::String(self.title.clone()));
        if let Some(image) = &self.image {
            m.insert("image".into(), Value::String(image.clone()));
        }
        let sections = self
            .sections
            .iter()
            .map(|(label, values)| {
                serde_json::json!({
                    "label": label,
                    "values": values.iter().map(|(text, big)| serde_json::json!({ "text": text, "big": big })).collect::<Vec<_>>(),
                })
            })
            .collect();
        m.insert("sections".into(), Value::Array(sections));
        Value::Object(m)
    }
}

#[derive(Clone, Debug)]
struct WrappedPick {
    label: String,
    songs: Vec<WrappedSong>,
}

impl WrappedPick {
    fn to_val(&self) -> Value {
        serde_json::json!({
            "label": self.label,
            "songs": self.songs.iter().map(WrappedSong::to_val).collect::<Vec<_>>(),
        })
    }
}

#[derive(Clone, Debug)]
struct WrappedFeature {
    image: Option<String>,
    uri: Option<String>,
    caption: Option<String>,
}

impl WrappedFeature {
    fn to_val(&self) -> Value {
        let mut m = Map::new();
        if let Some(image) = &self.image {
            m.insert("image".into(), Value::String(image.clone()));
        }
        if let Some(uri) = &self.uri {
            m.insert("uri".into(), Value::String(uri.clone()));
        }
        if let Some(caption) = &self.caption {
            m.insert("caption".into(), Value::String(caption.clone()));
        }
        Value::Object(m)
    }
}

#[derive(Default)]
struct Layout {
    lines: Vec<WrappedLine>,
    pictures: Vec<WrappedPicture>,
    songs: Vec<WrappedSong>,
    entries: Vec<WrappedEntry>,
    facts: Vec<(String, String)>,
    years: Vec<WrappedYear>,
    cards: Vec<WrappedCard>,
    picks: Vec<WrappedPick>,
    feature: Option<WrappedFeature>,
    dense: bool,
    spotlight: bool,
    /// The entries are the listener's playlists.
    playlists: bool,
}

impl Layout {
    fn to_val(&self) -> Value {
        serde_json::json!({
            "lines": self.lines.iter().map(WrappedLine::to_val).collect::<Vec<_>>(),
            "pictures": self.pictures.iter().map(WrappedPicture::to_val).collect::<Vec<_>>(),
            "songs": self.songs.iter().map(WrappedSong::to_val).collect::<Vec<_>>(),
            "entries": self.entries.iter().map(WrappedEntry::to_val).collect::<Vec<_>>(),
            "facts": self.facts.iter().map(|(label, value)| serde_json::json!({ "label": label, "value": value })).collect::<Vec<_>>(),
            "years": self.years.iter().map(WrappedYear::to_val).collect::<Vec<_>>(),
            "cards": self.cards.iter().map(WrappedCard::to_val).collect::<Vec<_>>(),
            "picks": self.picks.iter().map(WrappedPick::to_val).collect::<Vec<_>>(),
            "feature": self.feature.as_ref().map(WrappedFeature::to_val).unwrap_or(Value::Null),
            "dense": self.dense,
            "spotlight": self.spotlight,
            "playlists": self.playlists,
        })
    }
}

fn story_entries(story: &WrappedStory) -> Option<(Vec<WrappedEntry>, Vec<WrappedLine>)> {
    let lines = &story.lines;
    let alts: HashSet<&str> = story
        .pictures
        .iter()
        .filter_map(|p| p.alt.as_deref())
        .collect();
    let named: HashSet<&str> = lines.iter().map(|l| l.text.as_str()).collect();
    let mut used: HashSet<usize> = HashSet::new();

    let is_small = |at: usize, used: &HashSet<usize>| -> bool {
        at > 0
            && at < lines.len()
            && !used.contains(&at)
            && !alts.contains(lines[at].text.as_str())
            && is_small_kind(lines[at].size)
    };

    let mut items = Vec::new();
    let mut index = 0;
    while index < story.pictures.len() {
        let picture = &story.pictures[index];
        let Some(alt) = picture.alt.as_deref().filter(|s| !s.is_empty()) else {
            index += 1;
            continue;
        };
        let Some(at) = lines
            .iter()
            .enumerate()
            .position(|(place, line)| !used.contains(&place) && line.text == alt)
        else {
            index += 1;
            continue;
        };
        used.insert(at);
        let mut item = WrappedEntry {
            rank: None,
            image: Some(picture.url.clone()),
            title: alt.to_owned(),
            eyebrow: None,
            sub: None,
            uri: None,
            note: None,
            extra: None,
        };
        if at > 0 && is_small(at - 1, &used) && lines[at - 1].size != lines[at].size {
            item.eyebrow = Some(lines[at - 1].text.clone());
            used.insert(at - 1);
        }
        for next in [at + 1, at + 2] {
            if !is_small(next, &used) || lines[next].size == lines[at].size {
                break;
            }
            let short = matches!(lines[next].size, 7 | 10);
            if short && item.sub.is_none() {
                item.sub = Some(lines[next].text.clone());
            } else if !short && item.note.is_none() {
                item.note = Some(lines[next].text.clone());
            } else {
                break;
            }
            used.insert(next);
        }
        if let Some(companion) = story.pictures.get(index + 1)
            && let Some(comp_alt) = companion.alt.as_deref().filter(|s| !s.is_empty())
            && !named.contains(comp_alt)
        {
            let uri = story
                .songs
                .iter()
                .find(|song| song.title == comp_alt)
                .map(|song| song.uri.clone());
            item.extra = Some((companion.url.clone(), comp_alt.to_owned(), uri));
            index += 1;
        }
        items.push(item);
        index += 1;
    }

    if items.len() >= 2 {
        let rest = lines
            .iter()
            .enumerate()
            .filter(|(place, _)| !used.contains(place))
            .map(|(_, line)| line.clone())
            .collect();
        return Some((items, rest));
    }

    let size = lines.last().map(|l| l.size);
    let mut start = lines.len();
    while start > 0 && Some(lines[start - 1].size) == size {
        start -= 1;
    }
    let pairs = lines.len() - start;
    if story.pictures.len() >= 2 && pairs == story.pictures.len() * 2 {
        let items = story
            .pictures
            .iter()
            .enumerate()
            .map(|(at, picture)| WrappedEntry {
                rank: None,
                image: Some(picture.url.clone()),
                title: lines[start + at * 2].text.clone(),
                eyebrow: None,
                sub: Some(lines[start + at * 2 + 1].text.clone()),
                uri: None,
                note: None,
                extra: None,
            })
            .collect();
        return Some((items, lines[..start].to_vec()));
    }
    None
}

fn lead_picture(story: &WrappedStory) -> Option<&WrappedPicture> {
    if story.pictures.len() < 2 {
        return None;
    }
    let named: HashSet<&str> = story.lines.iter().map(|l| l.text.as_str()).collect();
    if story.pictures.iter().any(|p| {
        p.alt
            .as_deref()
            .is_some_and(|a| !a.is_empty() && named.contains(a))
    }) {
        return None;
    }
    let songs: HashSet<&str> = story.songs.iter().map(|s| s.title.as_str()).collect();
    let first = &story.pictures[0];
    let alt = first.alt.as_deref().filter(|a| !a.is_empty())?;
    if songs.contains(alt) || songs.is_empty() {
        return None;
    }
    Some(first)
}

fn story_years(story: &WrappedStory) -> Option<(Vec<WrappedYear>, Vec<WrappedLine>)> {
    let lines = &story.lines;
    let first = lines.iter().position(|line| is_year(&line.text))?;
    if lines.iter().filter(|line| is_year(&line.text)).count() < 3 {
        return None;
    }
    let mut years: Vec<WrappedYear> = Vec::new();
    for line in &lines[first..] {
        if is_year(&line.text) {
            years.push(WrappedYear {
                year: line.text.clone(),
                text: None,
                image: None,
                song: None,
            });
        } else if let Some(last) = years.last_mut() {
            last.text = Some(match &last.text {
                Some(prev) => format!("{prev} {}", line.text),
                None => line.text.clone(),
            });
        }
    }
    let covers: Vec<Option<String>> = if !story.pictures.is_empty() {
        story.pictures.iter().map(|p| Some(p.url.clone())).collect()
    } else {
        story.songs.iter().map(|s| s.image.clone()).collect()
    };
    let count = years.len();
    for (at, year) in years.iter_mut().enumerate() {
        year.image = covers.get(at).cloned().flatten();
        if story.songs.len() >= count
            && let Some(song) = story.songs.get(at)
        {
            year.song = Some(song.clone());
        }
    }
    Some((years, lines[..first].to_vec()))
}

fn story_ranked(story: &WrappedStory) -> Option<(Vec<WrappedEntry>, Vec<WrappedLine>)> {
    let mut ranks: HashMap<usize, u32> = HashMap::new();
    let mut lines: Vec<&WrappedLine> = Vec::with_capacity(story.lines.len());
    for (at, line) in story.lines.iter().enumerate() {
        match rank_of(&line.text) {
            None => lines.push(line),
            Some(rank) => {
                if rank > 0 && story.lines.get(at + 1).is_some_and(|next| next.size == 17) {
                    ranks.insert(lines.len(), rank);
                }
            }
        }
    }
    let playlists = is_playlist_story(story);
    let starts: Vec<usize> = lines
        .iter()
        .enumerate()
        .filter_map(|(at, line)| {
            (line.size == 17 && !(playlists && is_playlist_heading(&line.text))).then_some(at)
        })
        .collect();
    if starts.len() < if playlists { 1 } else { 3 } {
        return None;
    }
    let songs: HashMap<&str, &WrappedSong> =
        story.songs.iter().map(|s| (s.title.as_str(), s)).collect();
    let named: HashMap<&str, &str> = story
        .pictures
        .iter()
        .filter_map(|p| {
            p.alt
                .as_deref()
                .filter(|a| !a.is_empty())
                .map(|a| (a, p.url.as_str()))
        })
        .collect();

    let mut items: Vec<WrappedEntry> = starts
        .iter()
        .enumerate()
        .map(|(place, &start)| {
            let title = lines[start].text.clone();
            let song = songs.get(title.as_str()).copied();
            let image = song
                .and_then(|s| s.image.clone())
                .or_else(|| named.get(title.as_str()).map(|&u| u.to_owned()))
                .or_else(|| {
                    (story.pictures.len() == starts.len())
                        .then(|| story.pictures[place].url.clone())
                });
            let mut item = WrappedEntry {
                rank: Some(ranks.get(&start).copied().unwrap_or(place as u32 + 1)),
                title,
                uri: song.map(|s| s.uri.clone()),
                image,
                eyebrow: None,
                sub: None,
                note: None,
                extra: None,
            };
            let end = starts.get(place + 1).copied().unwrap_or(lines.len());
            for line in &lines[start + 1..end] {
                if item.sub.is_none()
                    && (song.is_some_and(|s| line.text == s.artists)
                        || js_word_count(&line.text) <= 6)
                {
                    item.sub = Some(line.text.clone());
                } else {
                    item.note = Some(match &item.note {
                        Some(prev) => format!("{prev} {}", line.text),
                        None => line.text.clone(),
                    });
                }
            }
            if item.sub.is_none()
                && let Some(song) = song
            {
                item.sub = Some(song.artists.clone());
            }
            item
        })
        .collect();
    items.sort_by_key(|item| item.rank);

    let rest = lines[..starts[0]].iter().map(|&l| l.clone()).collect();
    Some((items, rest))
}

fn story_cards(story: &WrappedStory) -> Option<Vec<WrappedCard>> {
    if !story.id.starts_with("summary") {
        return None;
    }
    let mut cards: Vec<WrappedCard> = Vec::new();
    for line in &story.lines {
        let text = line.text.trim();
        if text.starts_with("Your ") || cards.is_empty() {
            cards.push(WrappedCard {
                title: text.to_owned(),
                image: None,
                sections: Vec::new(),
            });
            continue;
        }
        let card = cards.last_mut().unwrap();
        if line.size == 6 && is_title_case(text) {
            card.sections.push((text.to_owned(), Vec::new()));
            continue;
        }
        if let Some((_, values)) = card.sections.last_mut() {
            values.push((text.to_owned(), (1..=3).contains(&line.size)));
        }
    }

    // The artist cards hold the full order; the summary may list fewer.
    let ranked = &story.ranked_artists;
    if !ranked.is_empty()
        && let Some((_, values)) = cards
            .iter_mut()
            .flat_map(|card| card.sections.iter_mut())
            .find(|(label, _)| label.eq_ignore_ascii_case("top artists"))
        && (ranked.len() == 5 || values.iter().all(|(text, _)| ranked.contains(text)))
    {
        *values = ranked.iter().map(|name| (name.clone(), false)).collect();
    }

    let lists: Vec<(String, String)> = cards
        .iter()
        .flat_map(|card| card.sections.iter())
        .filter(|(_, values)| values.len() > 2)
        .filter_map(|(label, values)| {
            values
                .first()
                .map(|(text, _)| (label.clone(), text.clone()))
        })
        .collect();

    for card in &mut cards {
        for (label, values) in &mut card.sections {
            if values.len() > 2 {
                continue;
            }
            let plural = format!("{label}s");
            if let Some((_, name)) = lists.iter().find(|(l, _)| *l == plural)
                && !values.iter().any(|(text, _)| text == name)
            {
                values.insert(0, (name.clone(), true));
            }
            for (at, (_, big)) in values.iter_mut().enumerate() {
                *big = at == 0;
            }
        }
    }

    let mut kept: Vec<WrappedCard> = cards
        .into_iter()
        .filter(|card| !card.sections.is_empty())
        .collect();
    if kept.is_empty() {
        return None;
    }
    for (at, card) in kept.iter_mut().enumerate() {
        card.image = story.pictures.get(at).map(|p| p.url.clone());
    }
    Some(kept)
}

fn story_picks(story: &WrappedStory) -> Option<(WrappedLine, Vec<WrappedPick>)> {
    let (heading, names) = story.lines.split_first()?;
    if names.len() < 3 {
        return None;
    }
    let first_size = names[0].size;
    if names.iter().any(|line| {
        line.size != first_size || line_kind(line.size) == "body" || js_word_count(&line.text) > 4
    }) {
        return None;
    }
    if story.songs.is_empty() || !story.songs.len().is_multiple_of(names.len()) {
        return None;
    }
    let share = story.songs.len() / names.len();
    let picks = names
        .iter()
        .enumerate()
        .map(|(at, line)| WrappedPick {
            label: line.text.clone(),
            songs: story.songs[at * share..(at + 1) * share].to_vec(),
        })
        .collect();
    Some((heading.clone(), picks))
}

type StoryFacts = (Vec<(String, String)>, Vec<WrappedLine>);

fn story_facts(lines: &[WrappedLine]) -> Option<StoryFacts> {
    let heading = lines.iter().position(|line| !is_small_kind(line.size))?;
    let tail = &lines[heading + 1..];
    if tail.len() < 4
        || !tail.len().is_multiple_of(2)
        || tail
            .iter()
            .any(|line| !is_small_kind(line.size) || js_word_count(&line.text) > 3)
    {
        return None;
    }
    let mut facts = Vec::with_capacity(tail.len() / 2);
    for [label, value] in tail.as_chunks::<2>().0 {
        facts.push((label.text.clone(), value.text.clone()));
    }
    Some((facts, lines[..=heading].to_vec()))
}

fn finish(story: &WrappedStory, mut layout: Layout) -> Layout {
    let audio = story.audio.as_ref();
    let mut sized: Vec<WrappedLine> = layout
        .lines
        .into_iter()
        .map(|mut line| {
            if line.size == 0 && js_word_count(&line.text) <= 4 {
                line.size = 4;
            }
            line
        })
        .collect();
    if !sized.is_empty() && !sized.iter().any(|line| !is_small_kind(line.size)) {
        sized[0].size = 4;
    }
    let mut lines: Vec<WrappedLine> = Vec::with_capacity(sized.len());
    let mut at = 0;
    while at < sized.len() {
        let mut line = sized[at].clone();
        if let Some(audio) = audio
            && line.text == audio.title
            && sized
                .get(at + 1)
                .is_some_and(|next| next.text == audio.artists)
        {
            line.text = format!("{} by {}", audio.title, audio.artists);
            lines.push(line);
            at += 2;
            continue;
        }
        let heading = is_heading_kind(line.size);
        if let Some(before) = lines.last()
            && is_heading_kind(before.size)
            && matches!(line.size, 7 | 10)
            && js_word_count(&line.text) <= 5
        {
            line.byline = Some(true);
            lines.push(line);
            at += 1;
            continue;
        }
        if heading && line.boxed.as_deref().is_none_or(str::is_empty) {
            line.boxed = Some(HEADING_BOX.to_owned());
        }
        lines.push(line);
        at += 1;
    }
    layout.lines = lines;
    layout
}

fn base_layout(story: &WrappedStory) -> Layout {
    if let Some((items, rest)) = story_entries(story) {
        return Layout {
            lines: rest,
            entries: items,
            ..Default::default()
        };
    }
    if let Some(lead) = lead_picture(story) {
        return Layout {
            lines: story.lines.clone(),
            feature: Some(WrappedFeature {
                image: Some(lead.url.clone()),
                uri: None,
                caption: lead.alt.clone(),
            }),
            ..Default::default()
        };
    }
    let songs: Vec<WrappedSong> = story.songs.iter().take(12).cloned().collect();
    let audio = story.audio.as_ref();
    let about_song = audio.is_some_and(|a| {
        songs.is_empty()
            && (story
                .pictures
                .iter()
                .any(|p| p.alt.as_deref() == Some(a.title.as_str()))
                || story.lines.iter().any(|l| l.text.contains(&a.title)))
    });
    let lone = (story.pictures.len() == 1 && songs.is_empty()).then(|| &story.pictures[0]);
    let feature = if about_song {
        Some(WrappedFeature {
            image: audio
                .and_then(|a| a.image.clone())
                .or_else(|| lone.map(|p| p.url.clone())),
            uri: audio.map(|a| a.uri.clone()),
            caption: None,
        })
    } else {
        lone.map(|p| WrappedFeature {
            image: Some(p.url.clone()),
            uri: None,
            caption: None,
        })
    };

    let mut named: HashSet<String> = HashSet::new();
    for song in &songs {
        if !song.title.is_empty() {
            named.insert(song.title.clone());
        }
        if !song.artists.is_empty() {
            named.insert(song.artists.clone());
        }
    }
    let pictures: Vec<WrappedPicture> = if feature.is_some() || story.pictures.len() <= songs.len()
    {
        Vec::new()
    } else {
        story
            .pictures
            .iter()
            .filter(|p| {
                p.alt
                    .as_deref()
                    .is_none_or(|a| a.is_empty() || !named.contains(a))
            })
            .cloned()
            .collect()
    };
    for picture in &pictures {
        if let Some(alt) = &picture.alt
            && !alt.is_empty()
        {
            named.insert(alt.clone());
        }
    }
    let lines: Vec<WrappedLine> = story
        .lines
        .iter()
        .filter(|line| {
            let head = line.text.split(" by ").next().unwrap_or("");
            !named.contains(&line.text) && !named.contains(head)
        })
        .cloned()
        .collect();
    let words: usize = lines.iter().map(|line| js_word_count(&line.text)).sum();
    let spotlight = feature.is_none()
        && pictures.is_empty()
        && songs.is_empty()
        && !story.has_quiz
        && story.number.is_none()
        && lines.len() <= 3;

    Layout {
        dense: words > 55 || lines.len() > 9,
        spotlight,
        lines,
        pictures: pictures.into_iter().take(6).collect(),
        songs,
        feature,
        ..Default::default()
    }
}

pub fn story_layout(story_val: &Value) -> Value {
    let story = WrappedStory::from_val(story_val);
    if let Some(cards) = story_cards(&story) {
        return Layout {
            cards,
            ..Default::default()
        }
        .to_val();
    }
    if is_playlist_story(&story)
        && let Some((entries, rest)) = story_ranked(&story)
    {
        return finish(
            &story,
            Layout {
                lines: rest,
                entries,
                playlists: true,
                ..Default::default()
            },
        )
        .to_val();
    }
    if let Some((years, rest)) = story_years(&story) {
        return finish(
            &story,
            Layout {
                lines: rest,
                years,
                ..Default::default()
            },
        )
        .to_val();
    }
    if let Some((heading, picks)) = story_picks(&story) {
        return finish(
            &story,
            Layout {
                lines: vec![heading],
                picks,
                ..Default::default()
            },
        )
        .to_val();
    }
    if let Some((entries, rest)) = story_ranked(&story) {
        return finish(
            &story,
            Layout {
                lines: rest,
                entries,
                ..Default::default()
            },
        )
        .to_val();
    }
    let mut layout = base_layout(&story);
    if layout.entries.is_empty()
        && let Some((facts, rest)) = story_facts(&layout.lines)
    {
        layout.lines = rest;
        layout.facts = facts;
        layout.dense = false;
    }
    finish(&story, layout).to_val()
}

pub fn story_duration(story_val: &Value) -> f64 {
    let story = WrappedStory::from_val(story_val);
    if let Some(ms) = story.video_ms {
        return ms + 3000.0;
    }
    let words: usize = story
        .lines
        .iter()
        .chain(story.quiz_reveal.iter())
        .map(|line| js_word_count(&line.text))
        .sum();
    (5500.0 + words as f64 * 160.0).clamp(7000.0, 16000.0)
}

pub fn story_waits(story_val: &Value) -> bool {
    let story = WrappedStory::from_val(story_val);
    story.has_quiz
        || story_years(&story).is_some()
        || story_cards(&story).is_some()
        || story_picks(&story).is_some()
}

pub fn story_choices(story_val: &Value) -> Value {
    let story = WrappedStory::from_val(story_val);
    let mut songs = Vec::new();
    if let Some((_, picks)) = story_picks(&story) {
        for pick in picks {
            if let Some(first) = pick.songs.into_iter().next() {
                songs.push(first.to_val());
            }
        }
    }
    if let Some((years, _)) = story_years(&story) {
        for year in years {
            if let Some(song) = year.song {
                songs.push(song.to_val());
            }
        }
    }
    Value::Array(songs)
}

fn ordinal(place: usize) -> String {
    let tens = place % 100;
    let suffix = if (11..=13).contains(&tens) {
        "th"
    } else {
        match place % 10 {
            1 => "st",
            2 => "nd",
            3 => "rd",
            _ => "th",
        }
    };
    format!("{place}{suffix} place")
}

fn strip_trailing_dash_digits(id: &str) -> &str {
    let Some(dash) = id.rfind('-') else {
        return id;
    };
    let tail = &id[dash + 1..];
    if !tail.is_empty() && tail.bytes().all(|b| b.is_ascii_digit()) {
        &id[..dash]
    } else {
        id
    }
}

pub fn countdown_places(stories_val: &Value) -> Value {
    let stories: Vec<WrappedStory> = stories_val
        .as_array()
        .map(|arr| arr.iter().map(WrappedStory::from_val).collect())
        .unwrap_or_default();
    let mut groups: HashMap<String, Vec<usize>> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    for (index, story) in stories.iter().enumerate() {
        let group = strip_trailing_dash_digits(&story.id);
        if !group.contains("song") {
            continue;
        }
        let named = story
            .audio
            .as_ref()
            .is_some_and(|audio| story.lines.first().is_some_and(|l| l.text == audio.title));
        if named {
            if !groups.contains_key(group) {
                order.push(group.to_owned());
            }
            groups.entry(group.to_owned()).or_default().push(index);
        }
    }

    let mut out = Map::new();
    for key in order {
        let Some(indices) = groups.get(&key) else {
            continue;
        };
        if indices.len() < 2 {
            continue;
        }
        for (at, &story_idx) in indices.iter().enumerate() {
            let story = &stories[story_idx];
            let place = indices.len() - at;
            let label = if place == 1 {
                story
                    .lines
                    .iter()
                    .find(|l| l.text.trim().eq_ignore_ascii_case("your top song"))
                    .map(|l| l.text.clone())
                    .unwrap_or_else(|| "Your top song".into())
            } else {
                ordinal(place)
            };
            out.insert(story.id.clone(), Value::String(label));
        }
    }
    Value::Object(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_countdown_places_and_durations() {
        let stories = serde_json::json!([
            {
                "id": "top-song-1",
                "audio": { "uri": "spotify:track:2", "title": "Second Song", "artists": "B" },
                "lines": [{ "text": "Second Song", "size": 4 }],
                "songs": [], "pictures": []
            },
            {
                "id": "top-song-2",
                "audio": { "uri": "spotify:track:1", "title": "First Song", "artists": "A" },
                "lines": [{ "text": "First Song", "size": 4 }, { "text": "Your top song", "size": 6 }],
                "songs": [], "pictures": []
            }
        ]);
        let places = countdown_places(&stories);
        assert_eq!(places["top-song-1"], "2nd place");
        assert_eq!(places["top-song-2"], "Your top song");
        assert_eq!(story_duration(&stories[0]), 7000.0);
    }

    #[test]
    fn builds_summary_cards_and_spotlight_layout() {
        let summary = serde_json::json!({
            "id": "summary-1",
            "lines": [
                { "text": "Your 2026", "size": 3 },
                { "text": "Top Artists", "size": 6 },
                { "text": "Artist A", "size": 4 },
                { "text": "Artist B", "size": 4 },
                { "text": "Artist C", "size": 4 },
                { "text": "Top Artist", "size": 6 },
                { "text": "Top 0.05% fan", "size": 4 }
            ],
            "songs": [], "pictures": [{ "url": "https://img/1" }]
        });
        assert!(story_waits(&summary));
        let layout = story_layout(&summary);
        let cards = layout["cards"].as_array().unwrap();
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0]["sections"][1]["values"][0]["text"], "Artist A");
        assert_eq!(cards[0]["sections"][1]["values"][0]["big"], true);

        let mut ranked = summary.clone();
        ranked["ranked_artists"] = serde_json::json!(["E", "D", "C", "B", "A"]);
        let sections = story_layout(&ranked)["cards"][0]["sections"].clone();
        assert_eq!(sections[0]["values"][4]["text"], "A");
        assert_eq!(sections[1]["values"][0]["text"], "E");

        ranked["ranked_artists"] = serde_json::json!(["Someone else"]);
        let sections = story_layout(&ranked)["cards"][0]["sections"].clone();
        assert_eq!(sections[0]["values"][0]["text"], "Artist A");
    }

    #[test]
    fn ranks_playlists_by_the_feeds_own_numbers() {
        let story = serde_json::json!({
            "id": "top-playlists-1",
            "lines": [
                { "text": "Your top playlists", "size": 17 },
                { "text": "#2", "size": 6 },
                { "text": "Gym", "size": 17 },
                { "text": "#1", "size": 6 },
                { "text": "Focus", "size": 17 },
                { "text": "900 minutes", "size": 6 }
            ],
            "songs": [], "pictures": []
        });
        let layout = story_layout(&story);
        let entries = layout["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0]["title"], "Focus");
        assert_eq!(entries[0]["rank"], 1);
        assert_eq!(entries[0]["sub"], "900 minutes");
        assert_eq!(entries[1]["title"], "Gym");
        assert_eq!(layout["playlists"], true);

        let one = serde_json::json!({
            "id": "top-playlists-1",
            "lines": [{ "text": "Focus", "size": 17 }],
            "songs": [], "pictures": []
        });
        assert_eq!(story_layout(&one)["entries"][0]["title"], "Focus");
    }
}
