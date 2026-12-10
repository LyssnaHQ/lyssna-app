//! Genius for the TTML Creator through Lyssna's API, which looks songs up
//! and lines Genius's lyrics up with a draft for the signed-in user. Genius's
//! English translations, which the API doesn't serve, still come from
//! Genius's public song search and song pages.

use crate::lyssna_account::GeniusNotFound;
use crate::model::Track;
use anyhow::{Context, Result, ensure};
use reqwest::blocking::Client;
use serde_json::Value;

/// Marks the API sets around italic and bold text: Genius sets the second
/// singer in italic and the third in bold.
pub const MARKS: [char; 4] = ['\u{E000}', '\u{E001}', '\u{E002}', '\u{E003}'];

/// The title and artist to ask Genius for: the whole title, then its start
/// when Genius finds nothing for the whole one.
fn query(track: &Track) -> Result<(Vec<&str>, String)> {
    let artist = track
        .artists
        .first()
        .map(|artist| artist.name.as_str())
        .unwrap_or_default();
    let artist = if crate::providers::strip_ytm_track_uri(&track.uri).is_some() {
        crate::local_isrc::clean_ytm_artist(artist)
    } else {
        artist.to_owned()
    };
    ensure!(!track.name.is_empty(), "Genius needs the song's title");
    // Genius search finds nothing for some long titles, such as
    // "Symphonicsuite (Aot) Part2-1st: Attack on Titan (Wmid)", but does for
    // the start of them.
    let short = short_title(&track.name);
    let mut titles = vec![track.name.as_str()];
    if !short.is_empty() && short != track.name {
        titles.push(short);
    }
    Ok((titles, artist))
}

/// Tries each title in turn while Genius has no song for it.
fn each_title<T>(track: &Track, mut ask: impl FnMut(&str, &str) -> Result<T>) -> Result<T> {
    let (titles, artist) = query(track)?;
    let mut last = None;
    for title in titles {
        match ask(title, &artist) {
            Err(error) if error.is::<GeniusNotFound>() => last = Some(error),
            done => return done,
        }
    }
    Err(last.unwrap_or_else(|| GeniusNotFound.into()))
}

/// The song's lyrics from Genius: `{song, text, unknown_sections}`, with
/// italic and bold marked in `text`.
pub fn lyrics(client: &Client, track: &Track) -> Result<Value> {
    each_title(track, |title, artist| {
        crate::lyssna_account::genius_lyrics(client, title, artist)
    })
}

/// Genius's sections, lyrics fixes or a fresh draft for the creator's
/// lines. Without `genius_text` or `genius_id` in the request, the song is
/// looked up by the track's title and artist.
pub fn align(client: &Client, track: &Track, request: Value) -> Result<Value> {
    let Value::Object(request) = request else {
        anyhow::bail!("Genius request must be an object");
    };
    if request.contains_key("genius_text") || request.contains_key("genius_id") {
        return crate::lyssna_account::genius_align(client, &Value::Object(request));
    }
    each_title(track, |title, artist| {
        let mut asked = request.clone();
        asked.insert("title".into(), title.into());
        asked.insert("artist".into(), artist.into());
        crate::lyssna_account::genius_align(client, &Value::Object(asked))
    })
}

/// The song's lyrics as Genius Romanizations writes them out in Latin letters.
pub fn romanized(client: &Client, track: &Track) -> Result<String> {
    let (_, artist) = query(track)?;
    each_title(track, |title, _| {
        let found = crate::lyssna_account::genius_lyrics(
            client,
            &format!("{title} (Romanized)"),
            "Genius Romanizations",
        )?;
        let page = found["song"]["title"].as_str().unwrap_or_default();
        ensure!(romanized_page(page, &track.name, &artist), GeniusNotFound);
        let text = unmark(found["text"].as_str().unwrap_or_default());
        ensure!(!text.trim().is_empty(), GeniusNotFound);
        Ok(text)
    })
}

/// Genius's text without the API's italic and bold marks.
fn unmark(text: &str) -> String {
    text.chars().filter(|each| !MARKS.contains(each)).collect()
}

/// The song's lyrics beside Genius's English translation of them, when a
/// person has written one.
pub fn english(client: &Client, track: &Track) -> Result<Option<(String, String)>> {
    let song = find(client, track)?;
    let Some(id) = song.id else {
        return Ok(None);
    };
    let about: Value = client
        .get(format!("https://genius.com/api/songs/{id}"))
        .send()
        .context("Genius is unreachable")?
        .error_for_status()
        .context("Genius song lookup failed")?
        .json()
        .context("Genius returned invalid data")?;
    let about = &about["response"]["song"];
    if about["language"] == "en" {
        return Ok(None);
    }
    let Some(url) = about["translation_songs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|each| each["language"] == "en")
        .filter_map(|each| each["url"].as_str())
        .find(|url| genius_page(url))
    else {
        return Ok(None);
    };
    let original = page_lyrics(client, &song.url)?;
    let english = page_lyrics(client, url)?;
    Ok(Some((original, english)))
}

struct Song {
    url: String,
    id: Option<u64>,
}

fn find(client: &Client, track: &Track) -> Result<Song> {
    let (titles, artist) = query(track)?;
    for title in titles {
        let found: Value = client
            .get("https://genius.com/api/search/song")
            .query(&[
                ("q", format!("{title} {artist}")),
                ("per_page", "10".into()),
            ])
            .send()
            .context("Genius is unreachable")?
            .error_for_status()
            .context("Genius search failed")?
            .json()
            .context("Genius returned invalid data")?;
        if let Some(url) = pick(&found, &track.name, &artist) {
            let id = genius_hits(&found)
                .into_iter()
                .flatten()
                .find(|hit| hit["url"] == url.as_str())
                .and_then(|hit| hit["id"].as_u64());
            return Ok(Song { url, id });
        }
    }
    Err(GeniusNotFound.into())
}

fn page_lyrics(client: &Client, url: &str) -> Result<String> {
    let page = client
        .get(url)
        .send()
        .context("Genius is unreachable")?
        .error_for_status()
        .context("Genius song page failed")?
        .text()
        .context("Cannot read the Genius page")?;
    let text = clean(&extract(&page));
    ensure!(!text.is_empty(), "Genius has no lyrics for this song");
    Ok(text)
}

fn genius_page(url: &str) -> bool {
    url::Url::parse(url)
        .is_ok_and(|url| url.scheme() == "https" && url.host_str() == Some("genius.com"))
}

fn short_title(title: &str) -> &str {
    let end = [" (", " [", ":", " - "]
        .iter()
        .filter_map(|mark| title.find(mark))
        .min()
        .unwrap_or(title.len());
    title[..end].trim()
}

fn letters(text: &str) -> String {
    text.chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// Shared letter pairs, from 0 (none) to 1 (the same).
fn likeness(a: &str, b: &str) -> f32 {
    let pairs = |text: &str| {
        let chars: Vec<char> = text.chars().collect();
        let mut pairs: Vec<(char, char)> =
            chars.windows(2).map(|pair| (pair[0], pair[1])).collect();
        pairs.sort_unstable();
        pairs
    };
    let (a, b) = (pairs(a), pairs(b));
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let (mut i, mut j, mut shared) = (0, 0, 0);
    while i < a.len() && j < b.len() {
        match a[i].cmp(&b[j]) {
            std::cmp::Ordering::Less => i += 1,
            std::cmp::Ordering::Greater => j += 1,
            std::cmp::Ordering::Equal => {
                shared += 1;
                i += 1;
                j += 1;
            }
        }
    }
    2.0 * shared as f32 / (a.len() + b.len()) as f32
}

/// The words of a name in any order: Spotify writes some Japanese names
/// family name first, as "Sawano Hiroyuki" for Genius's "Hiroyuki Sawano".
fn word_key(name: &str) -> String {
    let base = name.split(" (").next().unwrap_or(name);
    let mut words: Vec<String> = base
        .split(|character: char| !character.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_lowercase)
        .collect();
    words.sort_unstable();
    words.concat()
}

fn normalize(text: &str) -> String {
    let base = text.split(" (").next().unwrap_or(text);
    let base = base.split(" - ").next().unwrap_or(base);
    base.chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// Genius writes many artists as "宝鐘マリン (Houshou Marine)", either of
/// which Spotify may use.
fn names(artist: &str) -> Vec<String> {
    let mut names = vec![normalize(artist), word_key(artist)];
    if let Some((_, alias)) = artist.split_once(" (") {
        let alias = alias.trim_end_matches(')');
        names.extend([normalize(alias), word_key(alias)]);
    }
    names
}

fn genius_hits(found: &Value) -> Option<Vec<&Value>> {
    let hits: Vec<&Value> = found["response"]["sections"]
        .as_array()?
        .iter()
        .flat_map(|section| section["hits"].as_array().into_iter().flatten())
        .map(|hit| &hit["result"])
        .filter(|result| result["url"].as_str().is_some_and(genius_page))
        .collect();
    Some(hits)
}

/// The hit by one of the song's main artists titled just like it; otherwise
/// the one by the artist whose title is most alike. Only genius.com song
/// pages are followed.
fn pick(found: &Value, title: &str, artist: &str) -> Option<String> {
    let hits = genius_hits(found)?;
    let (full, title) = (letters(title), normalize(title));
    let wanted = [normalize(artist), word_key(artist)];
    // A song by two artists lists one as `primary_artist`, and Spotify may
    // put the other first; `primary_artists` has them all.
    let by_artist = |result: &Value| {
        wanted[0].is_empty()
            || std::iter::once(&result["primary_artist"])
                .chain(result["primary_artists"].as_array().into_iter().flatten())
                .filter_map(|each| each["name"].as_str())
                .any(|name| names(name).iter().any(|name| wanted.contains(name)))
    };
    let ours: Vec<&&Value> = hits.iter().filter(|result| by_artist(result)).collect();
    let named = |result: &Value| result["title"].as_str().unwrap_or_default().to_owned();
    // "SymphonicSuite (Aot) Part1-1st" shares its base title with every
    // other part, so only a hit with nothing after its base title counts.
    let exact = ours.iter().find(|result| {
        let name = named(result);
        normalize(&name) == title && letters(&name) == title
    });
    let mut best: Option<(&&Value, f32)> = None;
    for result in &ours {
        let score = likeness(&full, &letters(&named(result)));
        if best.is_none_or(|(_, top)| score > top) {
            best = Some((result, score));
        }
    }
    exact
        .copied()
        .or(best.map(|(result, _)| result))
        .and_then(|result| result["url"].as_str())
        .map(str::to_owned)
}

/// Genius Romanizations titles its pages "Artist - Title ft. Guest (Romanized)".
fn romanized_page(page: &str, title: &str, artist: &str) -> bool {
    let (title, artist) = (normalize(title), letters(artist));
    let Some((by, song)) = page
        .strip_suffix(" (Romanized)")
        .and_then(|name| name.split_once(" - "))
    else {
        return false;
    };
    let song = [" ft. ", " feat. ", " (ft. ", " (feat. "]
        .iter()
        .fold(song, |song, mark| song.split(mark).next().unwrap_or(song));
    normalize(song) == title && (artist.is_empty() || letters(by).contains(&artist))
}

const VOID: [&str; 6] = ["br", "img", "hr", "input", "meta", "link"];

/// Text inside the page's lyrics containers, leaving out the parts Genius
/// marks as not lyrics (contributors, translations and the like).
fn extract(html: &str) -> String {
    let mut out = String::new();
    // Each open element inside a container: its name and whether it is left out.
    let mut open: Vec<(String, bool)> = Vec::new();
    let mut rest = html;
    while let Some(start) = rest.find('<') {
        let text = &rest[..start];
        if !open.is_empty() && !open.iter().any(|(_, skip)| *skip) {
            out.push_str(&decode(text));
        }
        let Some(end) = rest[start..].find('>') else {
            break;
        };
        let tag = &rest[start + 1..start + end];
        rest = &rest[start + end + 1..];
        if tag.starts_with('!') {
            continue;
        }
        let closing = tag.starts_with('/');
        let name: String = tag
            .trim_start_matches('/')
            .chars()
            .take_while(|character| character.is_ascii_alphanumeric())
            .flat_map(char::to_lowercase)
            .collect();
        if name == "br" {
            if !open.is_empty() && !open.iter().any(|(_, skip)| *skip) {
                out.push('\n');
            }
            continue;
        }
        if closing {
            if let Some(index) = open.iter().rposition(|(open, _)| *open == name) {
                open.truncate(index);
                if open.is_empty() {
                    out.push('\n');
                }
            }
            continue;
        }
        if VOID.contains(&name.as_str()) || tag.ends_with('/') {
            continue;
        }
        if open.is_empty() {
            if tag.contains("data-lyrics-container=\"true\"") {
                open.push((name, false));
            }
        } else {
            let skip = tag.contains("data-exclude-from-selection=\"true\"");
            open.push((name, skip));
        }
    }
    out
}

fn decode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find('&') {
        out.push_str(&rest[..start]);
        rest = &rest[start..];
        let entity = rest[1..]
            .find(';')
            .filter(|&end| end <= 10)
            .map(|end| &rest[1..=end]);
        let character = entity.and_then(|entity| match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "nbsp" => Some(' '),
            _ => entity
                .strip_prefix("#x")
                .or_else(|| entity.strip_prefix("#X"))
                .and_then(|hex| u32::from_str_radix(hex, 16).ok())
                .or_else(|| entity.strip_prefix('#').and_then(|dec| dec.parse().ok()))
                .and_then(char::from_u32),
        });
        match (entity, character) {
            (Some(entity), Some(character)) => {
                out.push(character);
                rest = &rest[entity.len() + 2..];
            }
            _ => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// One lyric per line, blank lines dropped. Section headers like [Chorus]
/// stay on their own lines; the TTML Creator reads them as section names.
fn clean(text: &str) -> String {
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    // Japanese pages open with a title card such as "[宝鐘マリン「曲」歌詞]",
    // which is neither a lyric nor a section.
    let skip = usize::from(
        lines
            .first()
            .is_some_and(|line| line.starts_with('[') && line.ends_with("歌詞]")),
    );
    lines[skip..]
        .iter()
        .map(|line| latin_twins(line))
        .collect::<Vec<_>>()
        .join("\n")
}

/// Genius swaps some letters of Latin words for Cyrillic ones that look
/// the same ("diе"), which breaks matching and imports the wrong letters.
/// Words with no Latin letters, such as Russian lyrics, stay as they are.
fn latin_twins(line: &str) -> String {
    let twin = |letter: char| match letter {
        'а' => 'a',
        'е' => 'e',
        'о' => 'o',
        'р' => 'p',
        'с' => 'c',
        'у' => 'y',
        'х' => 'x',
        'і' => 'i',
        'ј' => 'j',
        'ѕ' => 's',
        'ԁ' => 'd',
        'ӏ' => 'l',
        'А' => 'A',
        'В' => 'B',
        'Е' => 'E',
        'К' => 'K',
        'М' => 'M',
        'Н' => 'H',
        'О' => 'O',
        'Р' => 'P',
        'С' => 'C',
        'Т' => 'T',
        'Х' => 'X',
        'Ѕ' => 'S',
        'І' => 'I',
        'Ј' => 'J',
        other => other,
    };
    let mut out = String::with_capacity(line.len());
    let mut word = String::new();
    let flush = |word: &mut String, out: &mut String| {
        if word.chars().any(|letter| letter.is_ascii_alphabetic()) {
            out.extend(word.chars().map(twin));
        } else {
            out.push_str(word);
        }
        word.clear();
    };
    for letter in line.chars() {
        if letter.is_alphabetic() {
            word.push(letter);
        } else {
            flush(&mut word, &mut out);
            out.push(letter);
        }
    }
    flush(&mut word, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_japanese_title_card_is_left_out() {
        assert_eq!(
            clean(
                "[宝鐘マリン「A Horny Money World ～伝説の夜～」歌詞]\n[Intro]\n金ピカめっちゃちゅきぃ」"
            ),
            "[Intro]\n金ピカめっちゃちゅきぃ」"
        );
        assert_eq!(clean("[Intro]\nLine"), "[Intro]\nLine");
    }

    #[test]
    fn cyrillic_letters_in_latin_words_are_put_back() {
        assert_eq!(
            clean("Rip th\u{0435} fabric, di\u{0435}\nвсе равно"),
            "Rip the fabric, die\nвсе равно"
        );
    }

    #[test]
    fn lyrics_come_from_the_containers_with_section_headers() {
        let page = r#"<html><div data-lyrics-container="true" class="a"><div data-exclude-from-selection="true"><span>26 Contributors</span><div>Translations</div></div>[Verse 1]<br/>I wish I was <i>more</i> than just<br>Someone you&#x27;d walk by &amp; forget<br></div><p>Not lyrics</p><div data-lyrics-container="true">[Chorus]<br><a href="/x"><span>Drunk text</span></a><br/></div></html>"#;
        assert_eq!(
            clean(&extract(page)),
            "[Verse 1]\nI wish I was more than just\nSomeone you'd walk by & forget\n[Chorus]\nDrunk text"
        );
    }

    #[test]
    fn the_matching_song_is_picked_over_translations() {
        let found = json!({"response":{"sections":[{"hits":[
            {"result":{"title":"Henry Moodie - drunk text (Tradução em Português)","primary_artist":{"name":"Genius Brasil Traduções"},"url":"https://genius.com/translation"}},
            {"result":{"title":"drunk text","primary_artist":{"name":"Henry Moodie"},"url":"https://genius.com/Henry-moodie-drunk-text-lyrics"}},
            {"result":{"title":"drunk text","primary_artist":{"name":"Henry Moodie"},"url":"https://evil.example/drunk"}}
        ]}]}});
        assert_eq!(
            pick(&found, "drunk text", "Henry Moodie").as_deref(),
            Some("https://genius.com/Henry-moodie-drunk-text-lyrics")
        );
        assert_eq!(
            pick(&found, "drunk text - Acoustic", "Henry Moodie").as_deref(),
            Some("https://genius.com/Henry-moodie-drunk-text-lyrics")
        );
        assert_eq!(pick(&found, "drunk text", "Someone Else"), None);
    }

    #[test]
    fn the_right_part_of_a_suite_is_picked_by_its_whole_title() {
        let found = json!({"response":{"sections":[{"hits":[
            {"result":{"title":"SymphonicSuite[AoT]Part2-5th: Apple Seed","primary_artist":{"name":"澤野弘之 (Hiroyuki Sawano)"},"url":"https://genius.com/part2-5th"}},
            {"result":{"title":"SymphonicSuite[AoT]Part2-1st: ətˈæk 0N tάɪtn (WMId)","primary_artist":{"name":"澤野弘之 (Hiroyuki Sawano)"},"url":"https://genius.com/part2-1st"}},
            {"result":{"title":"SymphonicSuite (Aot) Part1-1st: 0Sk","primary_artist":{"name":"澤野弘之 (Hiroyuki Sawano)"},"url":"https://genius.com/part1-1st"}}
        ]}]}});
        assert_eq!(
            pick(
                &found,
                "Symphonicsuite (Aot) Part2-1st: Attack on Titan (Wmid)",
                "Sawano Hiroyuki"
            )
            .as_deref(),
            Some("https://genius.com/part2-1st")
        );
        assert_eq!(
            short_title("Symphonicsuite (Aot) Part2-1st: Attack on Titan (Wmid)"),
            "Symphonicsuite"
        );
    }

    #[test]
    fn a_song_matches_any_of_its_main_artists() {
        let found = json!({"response":{"sections":[{"hits":[
            {"result":{"title":"Jeff In The Metaverse 2","primary_artist":{"name":"MopMovies"},"primary_artists":[{"name":"MopMovies"},{"name":"RiskiVR"}],"url":"https://genius.com/Mopmovies-and-riskivr-jeff-in-the-metaverse-2-lyrics"}}
        ]}]}});
        for artist in ["RiskiVR", "MopMovies"] {
            assert_eq!(
                pick(&found, "Jeff In The Metaverse 2", artist).as_deref(),
                Some("https://genius.com/Mopmovies-and-riskivr-jeff-in-the-metaverse-2-lyrics")
            );
        }
        assert_eq!(
            pick(&found, "Jeff In The Metaverse 2", "Someone Else"),
            None
        );
    }

    #[test]
    fn an_artist_matches_by_either_of_its_genius_names() {
        let found = json!({"response":{"sections":[{"hits":[
            {"result":{"title":"宝鐘マリン (Houshou Marine) - A Horny Money World ～伝説の夜～ (Romanized)","primary_artist":{"name":"Genius Romanizations"},"url":"https://genius.com/romanized"}},
            {"result":{"title":"A Horny Money World ～伝説の夜～","primary_artist":{"name":"宝鐘マリン (Houshou Marine)"},"url":"https://genius.com/marine"}}
        ]}]}});
        for artist in ["Houshou Marine", "宝鐘マリン"] {
            assert_eq!(
                pick(&found, "A Horny Money World ～伝説の夜～", artist).as_deref(),
                Some("https://genius.com/marine")
            );
        }
    }

    #[test]
    fn the_romanized_page_is_checked_by_title_and_either_artist_name() {
        let page = "鈴木このみ (Konomi Suzuki) - Recollect ft. Ashnikko (Romanized)";
        for artist in ["Konomi Suzuki", "鈴木このみ"] {
            assert!(romanized_page(page, "Recollect", artist));
        }
        assert!(!romanized_page(page, "Recollect", "Someone Else"));
        assert!(!romanized_page(page, "Other Song", "Konomi Suzuki"));
        assert!(!romanized_page(
            "鈴木このみ (Konomi Suzuki) - Recollect (English Translation)",
            "Recollect",
            "Konomi Suzuki"
        ));
    }

    #[test]
    fn the_whole_title_is_asked_for_first_then_its_start() {
        let track = Track {
            name: "Symphonicsuite (Aot) Part2-1st: Attack on Titan (Wmid)".into(),
            artists: vec![crate::model::Artist {
                name: "Sawano Hiroyuki".into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let mut asked = Vec::new();
        let found = each_title(&track, |title, artist| {
            asked.push(format!("{title} / {artist}"));
            if asked.len() == 1 {
                Err(GeniusNotFound.into())
            } else {
                Ok(title.to_owned())
            }
        });
        assert_eq!(found.unwrap(), "Symphonicsuite");
        assert_eq!(
            asked,
            [
                "Symphonicsuite (Aot) Part2-1st: Attack on Titan (Wmid) / Sawano Hiroyuki",
                "Symphonicsuite / Sawano Hiroyuki"
            ]
        );
        let failed: Result<()> = each_title(&track, |_, _| anyhow::bail!("Genius is busy"));
        assert_eq!(failed.unwrap_err().to_string(), "Genius is busy");
    }

    #[test]
    fn the_api_marks_come_off_plain_text() {
        assert_eq!(
            unmark("Plain \u{E000}soft\u{E001} \u{E002}loud\u{E003}"),
            "Plain soft loud"
        );
    }

    /// Live check: `cargo test genius_live -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn genius_live() {
        let client = crate::auth::http_client().unwrap();
        let track = Track {
            name: "drunk text".into(),
            artists: vec![crate::model::Artist {
                name: "Henry Moodie".into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let (original, english) = english(&client, &track).unwrap().unwrap_or_default();
        println!(
            "{}",
            original.lines().take(4).collect::<Vec<_>>().join(" / ")
        );
        println!(
            "{}",
            english.lines().take(4).collect::<Vec<_>>().join(" / ")
        );
    }

    /// Live check through Lyssna with this computer's saved Lyssna sign-in:
    /// `cargo test genius_api_live -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn genius_api_live() {
        let client = crate::auth::http_client().unwrap();
        let track = Track {
            name: "Shallow".into(),
            artists: vec![crate::model::Artist {
                name: "Lady Gaga".into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let found = lyrics(&client, &track).unwrap();
        println!("{}", found["song"]);
        let text = found["text"].as_str().unwrap();
        let drafted = align(
            &client,
            &track,
            json!({"mode": "draft", "genius_text": text, "main_artist": "Lady Gaga"}),
        )
        .unwrap();
        let draft = drafted["draft_text"].as_str().unwrap();
        println!("{}", draft.lines().take(6).collect::<Vec<_>>().join(" / "));
        assert!(draft.lines().count() > 10);
        let idol = Track {
            name: "アイドル".into(),
            artists: vec![crate::model::Artist {
                name: "YOASOBI".into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let latin = romanized(&client, &idol).unwrap();
        println!("{}", latin.lines().take(4).collect::<Vec<_>>().join(" / "));
        assert!(latin.lines().count() > 10);
    }
}
