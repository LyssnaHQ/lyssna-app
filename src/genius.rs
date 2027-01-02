//! Genius for the TTML Creator and the translator, through Lyssna's API as
//! the signed-in user: song lookup, lyrics, Genius Romanizations, English
//! translations, and lining Genius's lyrics up with a draft.

use crate::lyssna_account::{GeniusNotFound, GeniusRoute, genius_lookup, genius_match};
use crate::model::Track;
use anyhow::{Result, bail, ensure};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::{Duration, Instant};

/// Genius lookups share a small allowance, so a song nobody has gets few.
const MOST_TRIES: usize = 4;
const LOOKUP_TIME: Duration = Duration::from_secs(15);

/// A Genius page chosen by hand for a song without an ISRC to share it under.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Link {
    Id(u64),
    Url(String),
}

/// Where a soundtrack credit like `(From the film ...)` begins at a title's
/// end. Other brackets may be part of the name.
fn soundtrack_credit(title: &str) -> Option<usize> {
    title.char_indices().find_map(|(at, open)| {
        let dash = matches!(open, '-' | '–' | '—');
        if !matches!(open, '(' | '[') && !(dash && title[..at].ends_with(' ')) {
            return None;
        }
        let rest = title[at + open.len_utf8()..].trim().to_lowercase();
        let source = rest.strip_prefix("from ")?.trim_start();
        let inner = source.trim_end_matches([')', ']']);
        if inner.contains([')', ']']) {
            return None;
        }
        let work = inner.strip_prefix("the ").unwrap_or(inner).trim_start();
        let named = inner.starts_with(['"', '“'])
            || [
                "series",
                "film",
                "movie",
                "show",
                "soundtrack",
                "motion picture",
            ]
            .iter()
            .any(|word| {
                work.strip_prefix(word)
                    .is_some_and(|after| !after.starts_with(char::is_alphanumeric))
            });
        (named && !title[..at].trim().is_empty()).then_some(at)
    })
}

/// Drop only credits backed by the catalog. Keep subtitles and mix names.
fn search_title(title: &str, artists: &[String]) -> String {
    let known = |name: &str| artists.iter().any(|artist| artist.to_lowercase() == name);
    let mut result = String::new();
    let mut start = 0;
    for (at, open) in title.char_indices() {
        if at < start || !matches!(open, '(' | '[') {
            continue;
        }
        let rest = &title[at + 1..];
        let Some(end) = rest.find([')', ']']) else {
            continue;
        };
        let credit = rest[..end].trim().to_lowercase();
        let Some((kind, names)) = credit.split_once(char::is_whitespace) else {
            continue;
        };
        if !matches!(kind, "with" | "feat" | "feat." | "ft" | "ft." | "featuring") {
            continue;
        }
        let names = names.trim();
        let list = names.replace(" and ", ",");
        let mut guests = list
            .split([',', '&'])
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .peekable();
        if known(names) || (guests.peek().is_some() && guests.all(known)) {
            result.push_str(title[start..at].trim_end());
            start = at + end + 2;
        }
    }
    result.push_str(&title[start..]);
    let trimmed = result.trim();
    if trimmed.is_empty() {
        title.to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn other_version(title: &str, page: &Value) -> bool {
    let words = |text: &str| {
        text.split(|c: char| !c.is_alphanumeric())
            .filter(|s| !s.is_empty())
            .map(str::to_lowercase)
            .collect::<Vec<_>>()
    };
    let wanted = words(title);
    if wanted.is_empty() {
        return false;
    }
    let found = page["title"].as_str().unwrap_or_default();
    let result = words(found);
    let suffix = page["url"]
        .as_str()
        .and_then(|url| url.trim_end_matches('/').strip_suffix("-lyrics"))
        .and_then(|slug| slug.rsplit('-').next())
        .map(str::to_lowercase);
    result.iter().chain(suffix.iter()).any(|word| {
        matches!(
            word.as_str(),
            "mix" | "mixed" | "remix" | "mashup" | "medley"
        ) && !wanted.contains(word)
    }) || (!title.contains('/')
        && found.contains('/')
        && result != wanted
        && found.split('/').any(|part| words(part) == wanted))
}

/// The titles and artists to ask Genius for, likeliest first: every credited
/// artist, those named in a soundtrack credit last. Lyssna retries a long
/// title's start itself.
fn queries(track: &Track) -> Result<Vec<(String, String)>> {
    ensure!(!track.name.is_empty(), "Genius needs the song's title");
    let youtube = crate::providers::strip_ytm_track_uri(&track.uri).is_some();
    let mut artists: Vec<String> = Vec::new();
    for artist in &track.artists {
        let name = if youtube {
            crate::local_isrc::clean_ytm_artist(&artist.name)
        } else {
            artist.name.trim().to_owned()
        };
        if !name.is_empty() && !artists.contains(&name) {
            artists.push(name);
        }
    }
    if artists.is_empty() {
        artists.push(String::new());
    }
    let cut = soundtrack_credit(&track.name).unwrap_or(track.name.len());
    let credit = track.name[cut..].to_lowercase();
    artists.sort_by_key(|name| !name.is_empty() && credit.contains(&name.to_lowercase()));
    let title = search_title(track.name[..cut].trim(), &artists);
    let fallback = title != track.name;
    let mut tries: Vec<(String, String)> = artists
        .iter()
        .take(MOST_TRIES - usize::from(fallback))
        .map(|artist| (title.clone(), artist.clone()))
        .collect();
    if fallback {
        tries.push((track.name.clone(), artists[0].clone()));
    }
    Ok(tries)
}

/// Looks the song up: the page linked by hand, else the one Lyssna keeps for
/// its ISRC, else whichever title and artist finds one.
fn find(client: &Client, track: &Track, link: Option<&Link>, route: GeniusRoute) -> Result<Value> {
    if let Some(link) = link {
        let query = match link {
            Link::Id(id) => ("id", id.to_string()),
            Link::Url(url) => ("url", url.clone()),
        };
        return genius_lookup(client, route, &[query]);
    }
    let mut isrc = track.isrc.as_deref().and_then(crate::local_isrc::normalize);
    let began = Instant::now();
    let mut attempts = std::collections::VecDeque::from(queries(track)?);
    let wanted = attempts[0].0.clone();
    let stored = |code: &str| -> Result<Option<Value>> {
        let page = genius_match(client, code)?;
        if page.as_ref().is_some_and(|p| p["genius_id"].is_null()) {
            bail!("This song is marked as having no Genius page");
        }
        Ok(page)
    };
    if let Some(code) = &isrc
        && (wanted != track.name || !matches!(route, GeniusRoute::Lyrics))
        && let Some(page) = stored(code)?
        && page["source"] == "search"
        && other_version(&wanted, &page)
    {
        isrc = None;
    }
    let mut checked = false;
    for _ in 0..MOST_TRIES {
        let Some((title, artist)) = attempts.pop_front() else {
            break;
        };
        if began.elapsed() > LOOKUP_TIME {
            break;
        }
        let mut query = vec![("title", title.clone()), ("artist", artist.clone())];
        query.extend(isrc.clone().map(|isrc| ("isrc", isrc)));
        match genius_lookup(client, route, &query) {
            Ok(answer)
                if !matches!(route, GeniusRoute::Romanized)
                    && other_version(&wanted, &answer["song"]) =>
            {
                if let Some(code) = &isrc {
                    if stored(code)?.is_some_and(|p| p["source"] != "search") {
                        return Ok(answer);
                    }
                    // Retry without a stale automatic mapping. Never overwrite it.
                    isrc = None;
                    attempts.push_front((title, artist));
                }
            }
            Err(error) if error.is::<GeniusNotFound>() => {
                // "Nothing found" and "marked as having no page" answer alike.
                if let Some(code) = &isrc
                    && !std::mem::replace(&mut checked, true)
                    && let Some(page) = stored(code)?
                {
                    if page["source"] != "search" || !other_version(&wanted, &page) {
                        break;
                    }
                    isrc = None;
                    attempts.push_front((title, artist));
                }
            }
            answer => return answer,
        }
    }
    Err(GeniusNotFound.into())
}

/// The song's lyrics from Genius: `{song, text, unknown_sections}`, with
/// italic and bold marked in `text` as U+E000…U+E003.
pub fn lyrics(client: &Client, track: &Track, link: Option<&Link>) -> Result<Value> {
    find(client, track, link, GeniusRoute::Lyrics)
}

/// Genius's sections, lyrics fixes or a fresh draft for the creator's
/// lines. Without `genius_text` in the request, the song is looked up first and
/// the answer names its page as `genius_song`.
pub fn align(client: &Client, track: &Track, link: Option<&Link>, request: Value) -> Result<Value> {
    let Value::Object(mut request) = request else {
        anyhow::bail!("Genius request must be an object");
    };
    let mut song = Value::Null;
    if !request.contains_key("genius_text") {
        let mut found = lyrics(client, track, link)?;
        song = found["song"].take();
        request.insert("genius_text".into(), found["text"].take());
    }
    let mut answer = crate::lyssna_account::genius_align(client, &Value::Object(request))?;
    if let (Value::Object(answer), false) = (&mut answer, song.is_null()) {
        answer.insert("genius_song".into(), song);
    }
    Ok(answer)
}

/// The song's lyrics as Genius Romanizations writes them out in Latin letters.
pub fn romanized(client: &Client, track: &Track) -> Result<String> {
    let found = find(client, track, None, GeniusRoute::Romanized)?;
    let text = found["text"].as_str().unwrap_or_default();
    ensure!(!text.trim().is_empty(), GeniusNotFound);
    Ok(text.to_owned())
}

/// The song's lyrics beside Genius's English translation of them, when a
/// person has written one.
pub fn english(
    client: &Client,
    track: &Track,
    link: Option<&Link>,
) -> Result<Option<(String, String)>> {
    let found = find(client, track, link, GeniusRoute::Translation)?;
    Ok(translation_pair(&found))
}

fn translation_pair(found: &Value) -> Option<(String, String)> {
    let original = found["original"].as_str()?;
    let english = found["english"].as_str()?;
    Some((original.to_owned(), english.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn track(name: &str, artist: &str, uri: &str) -> Track {
        Track {
            name: name.into(),
            uri: uri.into(),
            artists: vec![crate::model::Artist {
                name: artist.into(),
                ..Default::default()
            }],
            ..Default::default()
        }
    }

    #[test]
    fn a_song_needs_its_title() {
        assert!(queries(&track("", "Someone", "spotify:track:x")).is_err());
        let shallow = track("Shallow", "Lady Gaga", "spotify:track:x");
        assert_eq!(
            queries(&shallow).unwrap(),
            [("Shallow".to_owned(), "Lady Gaga".to_owned())]
        );
    }

    #[test]
    fn soundtrack_credits_come_off_and_every_artist_is_tried() {
        for (title, song) in [
            ("Naatu Naatu (From \"RRR\")", "Naatu Naatu"),
            ("Skyfall [From the Motion Picture Skyfall]", "Skyfall"),
            ("Golden - From the film KPop", "Golden"),
            (
                "City of Stars – From “La La Land” Soundtrack",
                "City of Stars",
            ),
        ] {
            let at = soundtrack_credit(title).unwrap();
            assert_eq!(title[..at].trim(), song);
        }
        for title in [
            "Love (From Me to You)",
            "Away-from the shows",
            "Song (From the filmmaker)",
            "(From the film One)",
            "Hello (Live)",
        ] {
            assert_eq!(soundtrack_credit(title), None, "{title}");
        }
        let mut song = track("Theme (From the film Ana)", "Ana", "spotify:track:x");
        song.artists.push(crate::model::Artist {
            name: "Ben".into(),
            ..Default::default()
        });
        let tries = queries(&song).unwrap();
        assert_eq!(tries[0], ("Theme".to_owned(), "Ben".to_owned()));
        assert_eq!(tries[1], ("Theme".to_owned(), "Ana".to_owned()));
        assert_eq!(tries[2].0, song.name);
    }

    #[test]
    fn a_link_reads_as_the_creator_sends_it() {
        assert_eq!(
            serde_json::from_value::<Link>(json!({"id": 84851})).unwrap(),
            Link::Id(84851)
        );
        assert!(serde_json::from_value::<Link>(json!({"none": true})).is_err());
    }

    #[test]
    fn a_translation_pairs_up_only_when_genius_has_one() {
        let found =
            json!({"original": "[Verse 1]\n命", "english": "[Verse 1]\nLife", "reason": null});
        assert_eq!(
            translation_pair(&found),
            Some(("[Verse 1]\n命".into(), "[Verse 1]\nLife".into()))
        );
        for reason in ["already_english", "no_english_translation"] {
            let none =
                json!({"original": null, "english": null, "english_song": null, "reason": reason});
            assert_eq!(translation_pair(&none), None);
        }
    }

    /// Live check through Lyssna with this computer's saved Lyssna sign-in:
    /// `cargo test genius_api_live -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn genius_api_live() {
        let client = crate::auth::http_client().unwrap();
        let shallow = track("Shallow", "Lady Gaga", "spotify:track:x");
        let found = lyrics(&client, &shallow, None).unwrap();
        println!("{}", found["song"]);
        let drafted = align(
            &client,
            &shallow,
            None,
            json!({"mode": "draft", "genius_text": found["text"], "main_artist": "Lady Gaga"}),
        )
        .unwrap();
        let draft = drafted["draft_text"].as_str().unwrap();
        println!("{}", draft.lines().take(6).collect::<Vec<_>>().join(" / "));
        assert!(draft.lines().count() > 10);
        let idol = track("アイドル", "YOASOBI", "spotify:track:x");
        let latin = romanized(&client, &idol).unwrap();
        println!("{}", latin.lines().take(4).collect::<Vec<_>>().join(" / "));
        assert!(latin.lines().count() > 10);
        let (original, translated) = english(&client, &idol, None).unwrap().unwrap();
        println!(
            "{} => {}",
            original.lines().nth(1).unwrap_or_default(),
            translated.lines().nth(1).unwrap_or_default()
        );
        let drunk = track("drunk text", "Henry Moodie", "spotify:track:x");
        assert!(english(&client, &drunk, None).unwrap().is_none());
    }
}
