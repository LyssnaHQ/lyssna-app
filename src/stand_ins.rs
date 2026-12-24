//! Playlist songs Spotify can't play here, played from the listener's own
//! files instead. A file stands in only when it is the same recording: same
//! title, a shared artist, a close length and the same ISRC, with no second
//! file matching as well.

use std::collections::HashMap;

use anyhow::Result;

use crate::{
    local_isrc::{comparable, normalize},
    model::Track,
};

const LENGTH_SLACK_MS: u64 = 2_000;

fn similar<'a>(song: &Track, files: &'a [Track]) -> Vec<&'a Track> {
    let title = comparable(&song.name);
    files
        .iter()
        .filter(|file| {
            file.duration_ms > 0
                && song.duration_ms > 0
                && file.duration_ms.abs_diff(song.duration_ms) <= LENGTH_SLACK_MS
                && comparable(&file.name) == title
                && song.artists.iter().any(|artist| {
                    file.artists
                        .iter()
                        .any(|other| comparable(&artist.name) == comparable(&other.name))
                })
        })
        .collect()
}

/// The file for each song that has one, by the song's URI. `isrc` is only
/// asked about songs with a similar file, and answers `None` for songs that
/// must not be replaced.
pub fn find(
    songs: &[Track],
    files: &[Track],
    isrc: impl Fn(&str) -> Result<Option<String>>,
) -> HashMap<String, Track> {
    let mut found = HashMap::new();
    for song in songs {
        if !song.uri.starts_with("spotify:track:") || found.contains_key(&song.uri) {
            continue;
        }
        let files: Vec<_> = similar(song, files)
            .into_iter()
            .filter(|file| file.isrc.is_some())
            .collect();
        if files.is_empty() {
            continue;
        }
        let Ok(Some(code)) = isrc(&song.uri) else {
            continue;
        };
        let code = normalize(&code);
        let mut same = files
            .into_iter()
            .filter(|file| code.is_some() && file.isrc.as_deref().and_then(normalize) == code);
        if let (Some(file), None) = (same.next(), same.next()) {
            found.insert(song.uri.clone(), file.clone());
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Artist;

    fn track(uri: &str, artist: &str, duration_ms: u64, isrc: Option<&str>) -> Track {
        Track {
            uri: uri.into(),
            name: "Lucid Dreams".into(),
            duration_ms,
            isrc: isrc.map(str::to_owned),
            artists: vec![Artist {
                name: artist.into(),
                ..Artist::default()
            }],
            ..Track::default()
        }
    }

    #[test]
    fn only_one_file_of_the_same_recording_stands_in() {
        const CODE: &str = "USUG11800208";
        let song = track("spotify:track:a", "Juice WRLD", 239_836, None);
        let songs = std::slice::from_ref(&song);
        let answer = |_: &str| Ok(Some(CODE.to_owned()));
        let file = |uri: &str| track(uri, "juice wrld", 239_000, Some("US-UG1-18-00208"));

        let found = find(songs, &[file("spotify:local:1")], answer);
        assert_eq!(found["spotify:track:a"].uri, "spotify:local:1");

        for files in [
            vec![file("spotify:local:1"), file("spotify:local:2")],
            vec![track("spotify:local:1", "Juice WRLD", 239_000, None)],
            vec![track("spotify:local:1", "Juice WRLD", 250_000, Some(CODE))],
            vec![track("spotify:local:1", "Someone", 239_000, Some(CODE))],
            vec![track(
                "spotify:local:1",
                "Juice WRLD",
                239_000,
                Some("USUG11800209"),
            )],
        ] {
            assert!(find(songs, &files, answer).is_empty());
        }
        assert!(find(songs, &[file("spotify:local:1")], |_| Ok(None)).is_empty());
    }
}
