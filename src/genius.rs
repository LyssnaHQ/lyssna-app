//! Genius for the TTML Creator and the translator, through Lyssna's API as
//! the signed-in user: song lookup, lyrics, Genius Romanizations, English
//! translations, and lining Genius's lyrics up with a draft.

use crate::model::Track;
use anyhow::{Result, ensure};
use reqwest::blocking::Client;
use serde_json::Value;

/// The title and artist to ask Genius for. YouTube Music artist names get
/// the same cleaning as everywhere else; Lyssna retries a long title's
/// start itself.
fn query(track: &Track) -> Result<(&str, String)> {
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
    Ok((&track.name, artist))
}

/// The song's lyrics from Genius: `{song, text, unknown_sections}`, with
/// italic and bold marked in `text` as U+E000…U+E003.
pub fn lyrics(client: &Client, track: &Track) -> Result<Value> {
    let (title, artist) = query(track)?;
    crate::lyssna_account::genius_lyrics(client, title, &artist, false)
}

/// Genius's sections, lyrics fixes or a fresh draft for the creator's
/// lines. Without `genius_text` or `genius_id` in the request, the song is
/// looked up by the track's title and artist.
pub fn align(client: &Client, track: &Track, request: Value) -> Result<Value> {
    let Value::Object(mut request) = request else {
        anyhow::bail!("Genius request must be an object");
    };
    if !request.contains_key("genius_text") && !request.contains_key("genius_id") {
        let (title, artist) = query(track)?;
        request.insert("title".into(), title.into());
        request.insert("artist".into(), artist.into());
    }
    crate::lyssna_account::genius_align(client, &Value::Object(request))
}

/// The song's lyrics as Genius Romanizations writes them out in Latin letters.
pub fn romanized(client: &Client, track: &Track) -> Result<String> {
    let (title, artist) = query(track)?;
    let found = crate::lyssna_account::genius_lyrics(client, title, &artist, true)?;
    let text = found["text"].as_str().unwrap_or_default();
    ensure!(
        !text.trim().is_empty(),
        crate::lyssna_account::GeniusNotFound
    );
    Ok(text.to_owned())
}

/// The song's lyrics beside Genius's English translation of them, when a
/// person has written one.
pub fn english(client: &Client, track: &Track) -> Result<Option<(String, String)>> {
    let (title, artist) = query(track)?;
    let found = crate::lyssna_account::genius_translation(client, title, &artist)?;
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
        assert!(query(&track("", "Someone", "spotify:track:x")).is_err());
        let shallow = track("Shallow", "Lady Gaga", "spotify:track:x");
        let (title, artist) = query(&shallow).unwrap();
        assert_eq!((title, artist.as_str()), ("Shallow", "Lady Gaga"));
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
        let found = lyrics(&client, &shallow).unwrap();
        println!("{}", found["song"]);
        let drafted = align(
            &client,
            &shallow,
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
        let (original, translated) = english(&client, &idol).unwrap().unwrap();
        println!(
            "{} => {}",
            original.lines().nth(1).unwrap_or_default(),
            translated.lines().nth(1).unwrap_or_default()
        );
        let drunk = track("drunk text", "Henry Moodie", "spotify:track:x");
        assert!(english(&client, &drunk).unwrap().is_none());
    }
}
