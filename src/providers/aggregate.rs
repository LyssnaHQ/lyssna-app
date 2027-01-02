//! Single-entry multi-provider aggregation and conservative deduplication.
//!
//! Merges matching tracks, albums, and artists across connected providers into one
//! canonical entry favoring `preferred_provider`, attaching matching versions from
//! other connected providers in `alternates` for the UI's alternate-version dropdown.

use std::collections::BTreeSet;

use crate::{
    model::{Album, Artist, Track},
    providers::ProviderId,
    search::SearchResults,
};

/// Duration tolerance (in ms) when matching tracks without ISRCs across providers.
const TRACK_DURATION_SLACK_MS: u64 = 3_000;

/// Qualifiers that indicate a distinct recording/mix and must never be collapsed
/// into a standard studio version.
const VERSION_QUALIFIERS: &[&str] = &[
    "live",
    "remix",
    "acoustic",
    "instrumental",
    "cover",
    "slowed",
    "sped up",
    "speed up",
    "nightcore",
    "radio edit",
    "dj edit",
    "extended",
    "karaoke",
    "demo",
    "unplugged",
    "orchestral",
    "acapella",
    "a cappella",
    "reverb",
    "8d",
    "vip",
    "dub",
];

/// Noisy YouTube/streaming suffixes stripped during title comparison.
const NOISE_PHRASES: &[&str] = &[
    "official music video",
    "official lyric video",
    "official visualizer",
    "official visualiser",
    "official audio",
    "official video",
    "music video",
    "lyric video",
    "audio only",
    "lyrics",
    "visualizer",
    "visualiser",
    "shot on photo booth",
    "hd",
    "4k",
    "hq",
    "explicit",
    "clean",
];

fn clean_words(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut last_space = true;
    for lower in input.chars().flat_map(char::to_lowercase) {
        if lower.is_alphanumeric() {
            out.push(lower);
            last_space = false;
        } else if !last_space {
            out.push(' ');
            last_space = true;
        }
    }
    out.trim().to_owned()
}

/// Strips parenthetical/bracketed `(feat. ...)`, `(official video)`, etc. while capturing
/// any version qualifiers so distinct mixes remain separate entries.
fn normalize_title(raw: &str) -> (String, BTreeSet<&'static str>) {
    let lower = raw.to_lowercase();
    let mut qualifiers = BTreeSet::new();
    for &q in VERSION_QUALIFIERS {
        if contains_word_phrase(&lower, q) {
            qualifiers.insert(q);
        }
    }

    // Remove bracketed/parenthetical noise segments (feat/ft/official video/etc.)
    // unless they hold a version qualifier.
    let mut stripped = String::with_capacity(lower.len());
    let chars: Vec<char> = lower.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '(' || chars[i] == '[' {
            let close = if chars[i] == '(' { ')' } else { ']' };
            if let Some(end) = chars[i + 1..].iter().position(|&c| c == close) {
                let segment: String = chars[i + 1..i + 1 + end].iter().collect();
                let seg_clean = clean_words(&segment);
                let is_feat = seg_clean.starts_with("feat ")
                    || seg_clean.starts_with("ft ")
                    || seg_clean.starts_with("featuring ")
                    || seg_clean.starts_with("with ");
                let is_noise = NOISE_PHRASES.iter().any(|&p| seg_clean == p);
                let has_qual = VERSION_QUALIFIERS
                    .iter()
                    .any(|&q| contains_word_phrase(&seg_clean, q));
                let at_title_edge = stripped.trim().is_empty()
                    || chars[i + end + 2..].iter().all(|ch| ch.is_whitespace());
                if is_feat || ((is_noise || at_title_edge) && !has_qual) {
                    i += end + 2;
                    continue;
                }
            }
        }
        stripped.push(chars[i]);
        i += 1;
    }

    // Strip trailing inline " feat. ..." / " ft. ..."
    let mut base = clean_words(&stripped);
    for marker in [" feat ", " ft ", " featuring "] {
        if let Some((head, _)) = base.split_once(marker) {
            base = head.trim().to_owned();
        }
    }
    for &noise in NOISE_PHRASES {
        if let Some(head) = base.strip_suffix(&format!(" {noise}")) {
            base = head.trim().to_owned();
        }
    }

    (base, qualifiers)
}

fn contains_word_phrase(haystack: &str, needle: &str) -> bool {
    let clean_hay = clean_words(haystack);
    if clean_hay == needle {
        return true;
    }
    clean_hay.starts_with(&format!("{needle} "))
        || clean_hay.ends_with(&format!(" {needle}"))
        || clean_hay.contains(&format!(" {needle} "))
}

fn normalize_artist(raw: &str) -> String {
    let mut name = clean_words(raw);
    for suffix in [" topic", " vevo", " official"] {
        if let Some(head) = name.strip_suffix(suffix) {
            name = head.trim().to_owned();
        }
    }
    name
}

fn normalize_album(raw: &str) -> String {
    let (mut name, _) = normalize_title(raw);
    for suffix in [" single", " ep"] {
        if let Some(head) = name.strip_suffix(suffix) {
            name = head.trim().to_owned();
        }
    }
    name
}

fn primary_artist_of_track(track: &Track) -> String {
    track
        .artists
        .first()
        .map(|a| normalize_artist(&a.name))
        .unwrap_or_default()
}

fn normalized_artist_credits(track: &Track) -> BTreeSet<String> {
    track
        .artists
        .iter()
        .flat_map(|artist| {
            let name = artist.name.to_lowercase();
            name.split(',')
                .flat_map(|part| part.split(" & "))
                .flat_map(|part| part.split(" and "))
                .map(normalize_artist)
                .collect::<Vec<_>>()
        })
        .filter(|artist| !artist.is_empty())
        .collect()
}

fn same_isrc(a: &Track, b: &Track) -> bool {
    matches!((a.isrc.as_deref(), b.isrc.as_deref()), (Some(a), Some(b))
        if !a.is_empty() && a.eq_ignore_ascii_case(b))
}

/// Whether words added to a title tell another version of the song apart. A
/// cover does not: the singer's own release often carries the plain title.
pub(crate) fn names_another_version(text: &str) -> bool {
    normalize_title(text).1.iter().any(|&word| word != "cover")
}

/// Same song and the same version of it: remixes, edits and slowed cuts
/// stay apart, while "Title - Remastered 2011" still meets "Title".
pub(crate) fn same_version(a: &str, b: &str) -> bool {
    let (title_a, qual_a) = normalize_title(a);
    let (title_b, qual_b) = normalize_title(b);
    !title_a.is_empty()
        && qual_a == qual_b
        && (title_a == title_b
            || remaster_of(&title_a, &title_b)
            || remaster_of(&title_b, &title_a))
}

fn remaster_of(long: &str, short: &str) -> bool {
    long.strip_prefix(short)
        .and_then(|rest| rest.strip_prefix(' '))
        .is_some_and(|rest| {
            rest.split(' ').any(|word| word.starts_with("remaster"))
                && rest.split(' ').all(|word| {
                    word.starts_with("remaster")
                        || matches!(word, "mono" | "stereo" | "version" | "mix" | "edition")
                        || (word.len() == 4 && word.bytes().all(|b| b.is_ascii_digit()))
                })
        })
}

fn tracks_match(a: &Track, b: &Track) -> bool {
    if a.provider_id() == b.provider_id() {
        return false;
    }
    if same_isrc(a, b) {
        return true;
    }
    if normalized_artist_credits(a).is_disjoint(&normalized_artist_credits(b)) {
        return false;
    }
    let (title_a, qual_a) = normalize_title(&a.name);
    let (title_b, qual_b) = normalize_title(&b.name);
    if title_a.is_empty() || title_a != title_b || qual_a != qual_b {
        return false;
    }
    if a.duration_ms > 0 && b.duration_ms > 0 {
        return a.duration_ms.abs_diff(b.duration_ms) <= TRACK_DURATION_SLACK_MS;
    }
    true
}

/// Finds a version close enough in length to use the same timed lyrics.
pub(crate) fn sync_match<'a>(
    source: &Track,
    candidates: impl IntoIterator<Item = &'a Track>,
) -> Option<&'a Track> {
    let album = normalize_album(&source.album.name);
    candidates
        .into_iter()
        .filter(|track| {
            source.duration_ms > 0
                && track.duration_ms > 0
                && source.duration_ms.abs_diff(track.duration_ms) <= TRACK_DURATION_SLACK_MS
                && tracks_match(source, track)
        })
        .min_by_key(|track| {
            (
                !same_isrc(source, track),
                source.duration_ms.abs_diff(track.duration_ms),
                !album.is_empty() && album != normalize_album(&track.album.name),
            )
        })
}

fn albums_match(a: &Album, b: &Album) -> bool {
    let pa = a
        .provider
        .or_else(|| ProviderId::from_uri(&a.uri))
        .unwrap_or(ProviderId::Spotify);
    let pb = b
        .provider
        .or_else(|| ProviderId::from_uri(&b.uri))
        .unwrap_or(ProviderId::Spotify);
    if pa == pb {
        return false;
    }
    let name_a = normalize_album(&a.name);
    let name_b = normalize_album(&b.name);
    if name_a.is_empty() || name_a != name_b {
        return false;
    }
    let artist_a = a
        .artists
        .first()
        .map(|ar| normalize_artist(&ar.name))
        .unwrap_or_default();
    let artist_b = b
        .artists
        .first()
        .map(|ar| normalize_artist(&ar.name))
        .unwrap_or_default();
    !artist_a.is_empty() && artist_a == artist_b
}

fn artists_match(a: &Artist, b: &Artist) -> bool {
    let pa = a
        .provider
        .or_else(|| ProviderId::from_uri(&a.uri))
        .unwrap_or(ProviderId::Spotify);
    let pb = b
        .provider
        .or_else(|| ProviderId::from_uri(&b.uri))
        .unwrap_or(ProviderId::Spotify);
    if pa == pb {
        return false;
    }
    let name_a = normalize_artist(&a.name);
    let name_b = normalize_artist(&b.name);
    !name_a.is_empty() && name_a == name_b
}

/// Orders provider buckets so `preferred` comes first, keeping remaining buckets in order.
fn order_buckets<T>(
    mut buckets: Vec<(ProviderId, T)>,
    preferred: Option<ProviderId>,
) -> Vec<(ProviderId, T)> {
    if let Some(pref) = preferred
        && let Some(pos) = buckets.iter().position(|(id, _)| *id == pref)
    {
        let first = buckets.remove(pos);
        buckets.insert(0, first);
    }
    buckets
}

/// Aggregates tracks across providers into single entries favoring `preferred`,
/// attaching matching versions from other providers in `alternates`.
pub fn aggregate_tracks(
    buckets: Vec<(ProviderId, Vec<Track>)>,
    preferred: Option<ProviderId>,
) -> Vec<Track> {
    let ordered = order_buckets(buckets, preferred);
    let mut out: Vec<Track> = Vec::new();
    for (provider, tracks) in ordered {
        for mut track in tracks {
            track.provider = Some(provider);
            track.alternates.clear();
            if let Some(existing) = out.iter_mut().find(|cand| tracks_match(cand, &track)) {
                if !existing
                    .alternates
                    .iter()
                    .any(|alt| alt.provider_id() == provider)
                {
                    existing.alternates.push(track);
                }
            } else {
                out.push(track);
            }
        }
    }
    out
}

/// Aggregates albums across providers into single entries favoring `preferred`.
pub fn aggregate_albums(
    buckets: Vec<(ProviderId, Vec<Album>)>,
    preferred: Option<ProviderId>,
) -> Vec<Album> {
    let ordered = order_buckets(buckets, preferred);
    let mut out: Vec<Album> = Vec::new();
    for (provider, albums) in ordered {
        for mut album in albums {
            album.provider = Some(provider);
            album.alternates.clear();
            if let Some(existing) = out.iter_mut().find(|cand| albums_match(cand, &album)) {
                if !existing
                    .alternates
                    .iter()
                    .any(|alt| alt.provider == Some(provider))
                {
                    existing.alternates.push(album);
                }
            } else {
                out.push(album);
            }
        }
    }
    out
}

/// Aggregates artists across providers into single entries favoring `preferred`.
pub fn aggregate_artists(
    buckets: Vec<(ProviderId, Vec<Artist>)>,
    preferred: Option<ProviderId>,
) -> Vec<Artist> {
    let ordered = order_buckets(buckets, preferred);
    let mut out: Vec<Artist> = Vec::new();
    for (provider, artists) in ordered {
        for mut artist in artists {
            artist.provider = Some(provider);
            artist.alternates.clear();
            if let Some(existing) = out.iter_mut().find(|cand| artists_match(cand, &artist)) {
                if !existing
                    .alternates
                    .iter()
                    .any(|alt| alt.provider == Some(provider))
                {
                    existing.alternates.push(artist);
                }
            } else {
                out.push(artist);
            }
        }
    }
    out
}

/// Aggregates full `SearchResults` across all connected providers into one unified page.
pub fn aggregate_search(
    results: Vec<(ProviderId, SearchResults)>,
    preferred: Option<ProviderId>,
    query: &str,
) -> SearchResults {
    let ordered = order_buckets(results, preferred);
    let mut track_buckets = Vec::new();
    let mut album_buckets = Vec::new();
    let mut artist_buckets = Vec::new();
    let mut playlists = Vec::new();
    let mut users = Vec::new();
    let mut top_results = Vec::new();

    for (provider, mut res) in ordered {
        track_buckets.push((provider, res.tracks));
        album_buckets.push((provider, res.albums));
        artist_buckets.push((provider, res.artists));
        for p in &mut res.playlists {
            p.provider = Some(provider);
        }
        playlists.extend(res.playlists);
        users.extend(res.users);
        for top in res.top_results {
            if !top_results.contains(&top) {
                top_results.push(top);
            }
        }
    }

    let mut tracks = aggregate_tracks(track_buckets, preferred);
    pair_translated_titles(&mut tracks, preferred, query);
    rank_by_query(&mut tracks, query);
    // The page lists top results first; without this a service that names
    // few top results is buried under the other's, and YouTube Music's own
    // top song is often a stranger's upload.
    if let Some(preferred) = preferred {
        let leading: Vec<String> = tracks
            .iter()
            .filter(|track| track.provider == Some(preferred))
            .take(LEADING_SONGS)
            .map(|track| track.uri.clone())
            .collect();
        let typed = words(query);
        // The other service's top songs sometimes share no word with the query.
        let unrelated = |uri: &String| {
            !typed.is_empty()
                && tracks
                    .iter()
                    .find(|track| &track.uri == uri)
                    .is_some_and(|track| query_score(track, &typed) <= 0.0)
        };
        let drop = |uri: &String| {
            leading.contains(uri)
                || (uri_from(uri, preferred) && uri.contains(":track:"))
                || unrelated(uri)
        };
        // Spotify's dropdown ranks ~30 items, so songs slotted after all of
        // them fell past what the dropdown shows.
        let first_song = top_results
            .iter()
            .position(|uri| uri_from(uri, preferred) && uri.contains(":track:"))
            .map(|at| top_results[..at].iter().filter(|uri| !drop(uri)).count());
        top_results.retain(|uri| !drop(uri));
        let first = first_song.unwrap_or_else(|| {
            top_results
                .iter()
                .position(|uri| !uri_from(uri, preferred))
                .unwrap_or(top_results.len())
        });
        top_results.splice(first..first, leading);
    }

    SearchResults {
        tracks,
        albums: aggregate_albums(album_buckets, preferred),
        artists: aggregate_artists(artist_buckets, preferred),
        playlists,
        users,
        top_results,
    }
}

const LEADING_SONGS: usize = 5;

/// Versions a listener gets only when they ask for them.
const VERSION_WORDS: &[&str] = &[
    "slowed",
    "sped",
    "speed",
    "nightcore",
    "reverb",
    "remix",
    "cover",
    "karaoke",
    "instrumental",
    "8d",
    "lofi",
    "boosted",
    "phonk",
    "mashup",
];

fn words(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_owned)
        .collect()
}

/// Same word, a prefix of one being typed, or one slip (or swapped pair) in
/// a longer word.
fn close_word(typed: &str, word: &str) -> bool {
    if typed == word || (typed.len() >= 3 && word.starts_with(typed)) {
        return true;
    }
    if typed.len() < 4 || typed.len().abs_diff(word.len()) > 1 {
        return false;
    }
    let (a, b): (Vec<char>, Vec<char>) = (typed.chars().collect(), word.chars().collect());
    if a.len() == b.len() {
        let differ: Vec<usize> = (0..a.len()).filter(|&i| a[i] != b[i]).collect();
        if let [i, j] = differ[..]
            && j == i + 1
            && a[i] == b[j]
            && a[j] == b[i]
        {
            return true;
        }
    }
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.iter().enumerate() {
        let mut previous = row[0];
        row[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let substitute = previous + usize::from(ca != cb);
            previous = row[j + 1];
            row[j + 1] = substitute.min(row[j] + 1).min(row[j + 1] + 1);
        }
    }
    row[b.len()] <= 1
}

/// How well a song answers the query. Typed words that name one of its
/// artists count toward the artist; the rest must be found in the title. A
/// matching title counts most, more again with its artist named or nothing
/// else in it, and a version (slowed, remix…) not asked for counts less.
fn query_score(track: &Track, typed: &[String]) -> f32 {
    let mut title = words(&track.name);
    // "(feat. …)" credits sit in the title on YouTube Music.
    if let Some(credit) = title
        .iter()
        .position(|word| matches!(word.as_str(), "feat" | "ft" | "featuring"))
    {
        title.truncate(credit);
    }
    let artist_words: Vec<String> = track
        .artists
        .iter()
        .flat_map(|artist| words(&artist.name.replace(" - Topic", "")))
        .filter(|word| word.len() >= 3)
        .collect();
    let in_title = |typed: &String| title.iter().any(|word| close_word(typed, word));
    let names_artist = |typed: &String| {
        !in_title(typed) && artist_words.iter().any(|word| close_word(typed, word))
    };
    let rest: Vec<&String> = typed.iter().filter(|typed| !names_artist(typed)).collect();
    let title_hit = if rest.is_empty() {
        0.0
    } else {
        rest.iter().filter(|typed| in_title(typed)).count() as f32 / rest.len() as f32
    };
    let mut score = title_hit * 2.0;
    if typed.iter().any(names_artist) {
        score += title_hit;
    }
    // Uploads often pad the title with the artist and extra tags.
    if title_hit == 1.0
        && title
            .iter()
            .all(|word| typed.iter().any(|typed| close_word(typed, word)))
    {
        score += 0.5;
    }
    if title
        .iter()
        .any(|word| VERSION_WORDS.contains(&word.as_str()) && !typed.iter().any(|t| t == word))
    {
        score -= 0.75;
    }
    score
}

fn latin_title(track: &Track) -> bool {
    normalize_title(&track.name)
        .0
        .chars()
        .any(|c| c.is_ascii_alphabetic())
}

/// YouTube Music lists some songs under their original-script title
/// (ループザルーム) where Spotify uses the English one (Looping the Rooms).
/// Within one search the artist's only such title is taken to be their
/// release that best matches the query.
fn pair_translated_titles(tracks: &mut Vec<Track>, preferred: Option<ProviderId>, query: &str) {
    let typed = words(query);
    let mut index = 0;
    while index < tracks.len() {
        let track = &tracks[index];
        let artist = primary_artist_of_track(track);
        if !track.alternates.is_empty() || artist.is_empty() || latin_title(track) {
            index += 1;
            continue;
        }
        let provider = track.provider_id();
        let same_artist = |other: &Track| primary_artist_of_track(other) == artist;
        let untitled_peers = tracks
            .iter()
            .filter(|other| {
                other.provider_id() == provider && same_artist(other) && !latin_title(other)
            })
            .map(|other| normalize_title(&other.name).0)
            .collect::<BTreeSet<_>>()
            .len();
        let partners: Vec<(f32, usize)> = tracks
            .iter()
            .enumerate()
            .filter(|(_, other)| {
                other.provider_id() != provider
                    && other.alternates.is_empty()
                    && same_artist(other)
                    && latin_title(other)
                    && (track.duration_ms == 0
                        || other.duration_ms == 0
                        || track.duration_ms.abs_diff(other.duration_ms) <= TRACK_DURATION_SLACK_MS)
            })
            .map(|(at, other)| (query_score(other, &typed), at))
            .collect();
        let best = partners.iter().map(|(score, _)| *score).fold(0.0, f32::max);
        let top: Vec<usize> = partners
            .iter()
            .filter(|(score, _)| *score == best && best > 0.0)
            .map(|(_, at)| *at)
            .collect();
        let [partner] = top[..] else {
            index += 1;
            continue;
        };
        if untitled_peers != 1 {
            index += 1;
            continue;
        }
        let keep_here = preferred.is_none_or(|preferred| track.provider == Some(preferred));
        let (keep, fold) = if keep_here {
            (index, partner)
        } else {
            (partner, index)
        };
        let folded = tracks[fold].clone();
        tracks[keep].alternates.push(folded);
        tracks.remove(fold);
        if fold > index {
            index += 1;
        }
    }
}

/// Orders songs by `query_score`, keeping each service's order among equals.
/// A song found on both services is an official release, so it edges out
/// an equally named upload found on one.
fn rank_by_query(tracks: &mut [Track], query: &str) {
    let typed = words(query);
    if typed.is_empty() {
        return;
    }
    let mut scored: Vec<(f32, usize)> = tracks
        .iter()
        .enumerate()
        .map(|(index, track)| {
            let best = track
                .alternates
                .iter()
                .map(|alt| query_score(alt, &typed))
                .fold(query_score(track, &typed), f32::max);
            let both = if track.alternates.is_empty() {
                0.0
            } else {
                0.25
            };
            (best + both, index)
        })
        .collect();
    scored.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
    let order: Vec<Track> = scored
        .iter()
        .map(|(_, index)| tracks[*index].clone())
        .collect();
    tracks.clone_from_slice(&order);
}

fn uri_from(uri: &str, provider: ProviderId) -> bool {
    match provider {
        ProviderId::YouTubeMusic => uri.starts_with("ytm:"),
        ProviderId::Spotify => uri.starts_with("spotify:"),
    }
}

/// Merges Home feeds from connected providers into one unified `HomePage`,
/// placing the user's preferred provider's greeting and shelves first.
pub fn merge_home_pages(
    pages: Vec<(ProviderId, crate::home::HomePage)>,
    preferred: Option<ProviderId>,
    account: &str,
) -> Option<crate::home::HomePage> {
    let ordered = order_buckets(pages, preferred);
    if ordered.is_empty() {
        return None;
    }
    let mut greeting = String::new();
    let mut sections = Vec::new();
    let mut seen_section_uris = BTreeSet::new();
    let mut cached = true;
    for (_, page) in ordered {
        if greeting.is_empty() && !page.greeting.is_empty() {
            greeting = page.greeting;
        }
        if !page.cached {
            cached = false;
        }
        for section in page.sections {
            if section.items.is_empty() {
                continue;
            }
            if !section.uri.is_empty() && !seen_section_uris.insert(section.uri.clone()) {
                continue;
            }
            sections.push(section);
        }
    }
    Some(crate::home::HomePage {
        account: account.to_owned(),
        greeting,
        sections,
        cached,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_ranks_the_named_artists_song_above_versions_and_strangers() {
        let song = |uri: &str, name: &str, artist: &str| Track {
            uri: uri.into(),
            name: name.into(),
            artists: vec![Artist {
                name: artist.into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let mut tracks = vec![
            song("ytm:track:a", "one more s3rl hardtekk", "ahmet özen"),
            song("ytm:track:b", "One More (Slowed)", "S3RL"),
            song("ytm:track:c", "One More - S3RL (Slowed)", "Eunoia"),
            song("ytm:track:d", "One More", "S3RL"),
            song("ytm:track:e", "One More", "ttexyss"),
            song("ytm:track:f", "Dance More (DJ Edit) (feat. Ella)", "S3RL"),
            song("ytm:track:g", "Dopamine (feat. Sara)", "S3RL"),
            song(
                "ytm:track:h",
                "One More (feat. Hannah Fortune)",
                "S3RL & Atef",
            ),
        ];
        rank_by_query(&mut tracks, "one more s3lr");
        let order: Vec<&str> = tracks.iter().map(|t| &t.uri[10..]).collect();
        assert_eq!(&order[..2], ["d", "h"]);
        let position = |id: &str| order.iter().position(|o| *o == id).unwrap();
        assert!(position("a") < position("g"));
        assert!(position("b") < position("c"));
        assert!(close_word("s3lr", "s3rl"));
        assert!(close_word("weeknd", "weekend"));
        assert!(!close_word("one", "two"));
    }

    #[test]
    fn search_ranks_a_misspelt_title_by_the_named_artist_first() {
        let song = |uri: &str, name: &str, artist: &str| Track {
            uri: uri.into(),
            name: name.into(),
            artists: vec![Artist {
                name: artist.into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let mut tracks = vec![
            song(
                "ytm:track:a",
                "Thick of it - The Larping Tombstone Remix (Bass cover) [yes really]",
                "Yulo",
            ),
            song(
                "ytm:track:b",
                "The Larping Tombstone - Looping the Rooms (Remix) (romaji) Lyrics",
                "Blu Blu",
            ),
            song("ytm:track:c", "Thick Of It (Remix)", "KSI"),
            song(
                "spotify:track:d",
                "Chant",
                "Hadestown Original Broadway Company",
            ),
            song(
                "ytm:track:e",
                "The Larping Tombstone - \"Thick Of It (Thick Of HiT)\" (Remix)",
                "The Larping Tombstone",
            ),
        ];
        let query = "think of it remix the larping tombstone";
        let ytm = SearchResults {
            tracks: tracks
                .iter()
                .filter(|t| t.uri.starts_with("ytm:"))
                .cloned()
                .collect(),
            ..Default::default()
        };
        let spotify = SearchResults {
            top_results: vec!["spotify:track:d".into()],
            tracks: tracks
                .iter()
                .filter(|t| t.uri.starts_with("spotify:"))
                .cloned()
                .collect(),
            ..Default::default()
        };
        let merged = aggregate_search(
            vec![
                (ProviderId::YouTubeMusic, ytm),
                (ProviderId::Spotify, spotify),
            ],
            Some(ProviderId::YouTubeMusic),
            query,
        );
        assert_eq!(merged.top_results[0], "ytm:track:e");
        assert!(!merged.top_results.contains(&"spotify:track:d".to_owned()));
        rank_by_query(&mut tracks, query);
        let order: Vec<&str> = tracks.iter().map(|t| &t.uri[t.uri.len() - 1..]).collect();
        assert_eq!(order[0], "e", "{order:?}");
    }

    #[test]
    fn search_pairs_an_original_script_title_with_its_english_release() {
        let song = |uri: &str, name: &str, artist: &str, provider| Track {
            uri: uri.into(),
            name: name.into(),
            artists: vec![Artist {
                name: artist.into(),
                ..Default::default()
            }],
            provider: Some(provider),
            ..Default::default()
        };
        let ytm = SearchResults {
            tracks: vec![
                song(
                    "ytm:track:a",
                    "Looping the Rooms",
                    "spooky-spike",
                    ProviderId::YouTubeMusic,
                ),
                song(
                    "ytm:track:b",
                    "ループザルーム (feat. Hatsune Miku)",
                    "rusino",
                    ProviderId::YouTubeMusic,
                ),
                song(
                    "ytm:track:v",
                    "ループザルーム (feat. Hatsune Miku)",
                    "rusino",
                    ProviderId::YouTubeMusic,
                ),
            ],
            ..Default::default()
        };
        let spotify = SearchResults {
            tracks: vec![
                song(
                    "spotify:track:c",
                    "Looping the Rooms",
                    "rusino",
                    ProviderId::Spotify,
                ),
                song(
                    "spotify:track:d",
                    "Iello Elegy (feat. HATSUNE MIKU)",
                    "rusino",
                    ProviderId::Spotify,
                ),
            ],
            ..Default::default()
        };
        let merged = aggregate_search(
            vec![
                (ProviderId::YouTubeMusic, ytm),
                (ProviderId::Spotify, spotify),
            ],
            Some(ProviderId::YouTubeMusic),
            "looping the rooms",
        );
        assert_eq!(merged.tracks.len(), 4);
        assert_eq!(merged.tracks[0].uri, "ytm:track:b");
        assert_eq!(merged.tracks[0].alternates[0].uri, "spotify:track:c");
        assert_eq!(merged.top_results[0], "ytm:track:b");
    }

    #[test]
    fn search_leads_with_the_preferred_services_songs() {
        let song = |uri: &str, name: &str| Track {
            uri: uri.into(),
            name: name.into(),
            ..Default::default()
        };
        let spotify = SearchResults {
            tracks: vec![
                song("spotify:track:a", "Alpha"),
                song("spotify:track:b", "Beta"),
            ],
            top_results: vec![
                "spotify:artist:x".into(),
                "spotify:track:a".into(),
                "spotify:track:b".into(),
            ],
            ..Default::default()
        };
        let ytm = SearchResults {
            tracks: vec![song("ytm:track:c", "Gamma"), song("ytm:track:d", "Delta")],
            top_results: vec!["ytm:track:c".into()],
            ..Default::default()
        };
        let merged = aggregate_search(
            vec![
                (ProviderId::Spotify, spotify),
                (ProviderId::YouTubeMusic, ytm),
            ],
            Some(ProviderId::YouTubeMusic),
            "",
        );
        assert_eq!(
            merged.top_results,
            [
                "ytm:track:c",
                "ytm:track:d",
                "spotify:artist:x",
                "spotify:track:a",
                "spotify:track:b"
            ]
        );
    }

    #[test]
    fn preferred_songs_keep_their_rank_among_many_tops() {
        let song = |uri: &str| Track {
            uri: uri.into(),
            name: "Chihiro".into(),
            ..Default::default()
        };
        let mut top_results = vec!["spotify:track:a".to_owned()];
        top_results.extend((0..20).map(|i| format!("spotify:playlist:{i}")));
        let spotify = SearchResults {
            tracks: vec![song("spotify:track:a")],
            top_results,
            ..Default::default()
        };
        let ytm = SearchResults {
            tracks: vec![song("ytm:track:c")],
            top_results: vec!["ytm:track:c".into()],
            ..Default::default()
        };
        let merged = aggregate_search(
            vec![
                (ProviderId::Spotify, spotify),
                (ProviderId::YouTubeMusic, ytm),
            ],
            Some(ProviderId::Spotify),
            "chihiro",
        );
        assert_eq!(merged.top_results[0], "spotify:track:a");
    }

    fn mk_track(
        provider: ProviderId,
        uri: &str,
        name: &str,
        artist: &str,
        duration_ms: u64,
    ) -> Track {
        Track {
            uri: uri.into(),
            name: name.into(),
            artists: vec![Artist {
                name: artist.into(),
                ..Default::default()
            }],
            duration_ms,
            provider: Some(provider),
            ..Default::default()
        }
    }

    #[test]
    fn sync_matching_uses_the_same_recording_at_a_compatible_length() {
        let mut spotify = mk_track(
            ProviderId::Spotify,
            "spotify:track:0VjIjW4GlUZAMYd2vXMi3b",
            "Blinding Lights",
            "The Weeknd",
            200_040,
        );
        spotify.isrc = Some("USUG11904206".into());
        let mut music_video = mk_track(
            ProviderId::YouTubeMusic,
            "ytm:track:fHI8X4OXluQ",
            "Blinding Lights (Official Video)",
            "The Weeknd",
            261_000,
        );
        music_video.isrc = spotify.isrc.clone();
        let remix = mk_track(
            ProviderId::YouTubeMusic,
            "ytm:track:other-remix",
            "Blinding Lights (Remix)",
            "The Weeknd",
            200_000,
        );
        let audio = mk_track(
            ProviderId::YouTubeMusic,
            "ytm:track:4NRXx6U8ABQ",
            "Blinding Lights (Official Audio)",
            "The Weeknd - Topic",
            200_000,
        );

        assert!(sync_match(&spotify, [&music_video, &remix]).is_none());
        assert_eq!(
            sync_match(&spotify, [&music_video, &remix, &audio]).map(|track| track.uri.as_str()),
            Some(audio.uri.as_str())
        );
        assert!(sync_match(&audio, [&spotify]).is_some());
    }

    #[test]
    fn merges_matching_track_favoring_preferred_provider_with_alternate() {
        let sp = mk_track(
            ProviderId::Spotify,
            "spotify:track:0000000000000000000001",
            "Blinding Lights",
            "The Weeknd",
            200_040,
        );
        let ytm = mk_track(
            ProviderId::YouTubeMusic,
            "ytm:track:4NRXx6U8ABQ",
            "Blinding Lights (Official Audio)",
            "The Weeknd - Topic",
            201_000,
        );

        // Prefer Spotify -> Spotify primary, YTM in alternates.
        let merged = aggregate_tracks(
            vec![
                (ProviderId::Spotify, vec![sp.clone()]),
                (ProviderId::YouTubeMusic, vec![ytm.clone()]),
            ],
            Some(ProviderId::Spotify),
        );
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].provider_id(), ProviderId::Spotify);
        assert_eq!(merged[0].alternates.len(), 1);
        assert_eq!(merged[0].alternates[0].uri, "ytm:track:4NRXx6U8ABQ");

        // Prefer YouTube Music -> YTM primary, Spotify in alternates.
        let merged_ytm = aggregate_tracks(
            vec![
                (ProviderId::Spotify, vec![sp]),
                (ProviderId::YouTubeMusic, vec![ytm]),
            ],
            Some(ProviderId::YouTubeMusic),
        );
        assert_eq!(merged_ytm.len(), 1);
        assert_eq!(merged_ytm[0].provider_id(), ProviderId::YouTubeMusic);
        assert_eq!(merged_ytm[0].alternates.len(), 1);
        assert_eq!(
            merged_ytm[0].alternates[0].uri,
            "spotify:track:0000000000000000000001"
        );
    }

    #[test]
    fn keeps_live_and_remix_versions_distinct_from_studio_track() {
        let studio = mk_track(
            ProviderId::Spotify,
            "spotify:track:0000000000000000000001",
            "Blinding Lights",
            "The Weeknd",
            200_000,
        );
        let live = mk_track(
            ProviderId::YouTubeMusic,
            "ytm:track:live1234567",
            "Blinding Lights (Live)",
            "The Weeknd",
            201_000,
        );
        let remix = mk_track(
            ProviderId::YouTubeMusic,
            "ytm:track:remix123456",
            "Blinding Lights (Chromatics Remix)",
            "The Weeknd",
            201_000,
        );

        let merged = aggregate_tracks(
            vec![
                (ProviderId::Spotify, vec![studio]),
                (ProviderId::YouTubeMusic, vec![live, remix]),
            ],
            Some(ProviderId::Spotify),
        );
        assert_eq!(merged.len(), 3);
        assert!(merged.iter().all(|t| t.alternates.is_empty()));
    }

    #[test]
    fn merges_albums_and_artists_favoring_preferred_provider() {
        let sp_album = Album {
            id: Some("0000000000000000000001".into()),
            uri: "spotify:album:0000000000000000000001".into(),
            name: "After Hours".into(),
            artists: vec![Artist {
                name: "The Weeknd".into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let ytm_album = Album {
            id: Some("ytm:MPREb_afterhours".into()),
            uri: "ytm:album:MPREb_afterhours".into(),
            name: "After Hours".into(),
            artists: vec![Artist {
                name: "The Weeknd".into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let albums = aggregate_albums(
            vec![
                (ProviderId::Spotify, vec![sp_album]),
                (ProviderId::YouTubeMusic, vec![ytm_album]),
            ],
            Some(ProviderId::YouTubeMusic),
        );
        assert_eq!(albums.len(), 1);
        assert_eq!(albums[0].uri, "ytm:album:MPREb_afterhours");
        assert_eq!(albums[0].alternates.len(), 1);
        assert_eq!(
            albums[0].alternates[0].uri,
            "spotify:album:0000000000000000000001"
        );
    }

    #[test]
    fn merges_home_pages_favoring_preferred_provider_first() {
        let sp = crate::home::HomePage {
            account: "acc".into(),
            greeting: "Good evening".into(),
            sections: vec![crate::home::HomeSection {
                uri: "spotify:home:1".into(),
                title: "Jump back in".into(),
                items: vec![crate::home::HomeItem {
                    uri: "spotify:album:0000000000000000000001".into(),
                    route: "album:0000000000000000000001".into(),
                    name: "After Hours".into(),
                    ..Default::default()
                }],
                ..Default::default()
            }],
            cached: false,
        };
        let ytm = crate::home::HomePage {
            account: "acc".into(),
            greeting: String::new(),
            sections: vec![crate::home::HomeSection {
                uri: "ytm:home:section:0".into(),
                title: "Quick picks".into(),
                items: vec![crate::home::HomeItem {
                    uri: "ytm:track:4NRXx6U8ABQ".into(),
                    route: "search:Blinding Lights".into(),
                    name: "Blinding Lights".into(),
                    ..Default::default()
                }],
                ..Default::default()
            }],
            cached: false,
        };
        let merged = merge_home_pages(
            vec![(ProviderId::Spotify, sp), (ProviderId::YouTubeMusic, ytm)],
            Some(ProviderId::YouTubeMusic),
            "acc",
        )
        .unwrap();
        assert_eq!(merged.greeting, "Good evening");
        assert_eq!(merged.sections.len(), 2);
        assert_eq!(merged.sections[0].title, "Quick picks");
        assert_eq!(merged.sections[1].title, "Jump back in");
    }
}
