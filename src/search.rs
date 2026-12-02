//! Ranked music search through Spotify's native catalogue, with a Web API fallback.
use anyhow::{Context, Result, ensure};
use librespot_core::Session;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::{Duration, Instant};

use crate::model::{Album, Artist, Artwork, Owner, Playlist, Track};

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct SearchResults {
    pub tracks: Vec<Track>,
    pub artists: Vec<Artist>,
    pub albums: Vec<Album>,
    pub playlists: Vec<Playlist>,
    /// Spotify user profiles; native search only.
    #[serde(default)]
    pub users: Vec<crate::model::Profile>,
    pub top_results: Vec<String>,
}

/// One further page of a single search category.
#[derive(Clone, Default, Serialize)]
pub struct SearchPage {
    pub results: SearchResults,
    /// Spotify has results past this page.
    pub more: bool,
}

/// Results per page, matching the first native search page.
const PAGE: usize = 20;

/// The next page of one category, through the desktop client's own
/// per-category search queries.
pub async fn page(session: &Session, query: &str, kind: &str, offset: usize) -> Result<SearchPage> {
    ensure!(
        !query.trim().is_empty() && query.len() <= 600 && !query.chars().any(char::is_control),
        "Invalid search query"
    );
    ensure!(offset <= 1000, "No more results");
    let (operation, hash, field) = match kind {
        "tracks" => (
            "searchTracks",
            "b02683192a98dde7966b5e6655a79eeb62713eab703eda9902c932818dd52751",
            "tracksV2",
        ),
        "artists" => (
            "searchArtists",
            "7bf95d754fdbe32c8b161fbbe54d1ae50974900df4dce4c8f1afcbcad153224d",
            "artists",
        ),
        "albums" => (
            "searchAlbums",
            "202cb3305e31e5a0767ba7925f28bd728cf8f8b0217e6da43909056071cd70e9",
            "albumsV2",
        ),
        "playlists" => (
            "searchPlaylists",
            "d520014e748f9ea44f7707d8df1819867ac1205e8b7f3e28f22fe5fc858921b1",
            "playlists",
        ),
        "users" => (
            "searchUsers",
            "8f358dd82e62f61dd4ceaa9f8cd0889e644c9b707f1b724fbfb356a757cb7e5a",
            "users",
        ),
        _ => anyhow::bail!("Unknown search category"),
    };
    let response = crate::catalogue::query(
        session,
        operation,
        hash,
        json!({
            "searchTerm": query, "offset": offset, "limit": PAGE, "numberOfTopResults": PAGE,
            "includeAudiobooks": false, "includePreReleases": false, "includeAuthors": false
        }),
    )
    .await?;
    parse_page(&response, field, offset)
}

fn parse_page(response: &Value, field: &str, offset: usize) -> Result<SearchPage> {
    let section = &response["data"]["searchV2"][field];
    let items = section["items"]
        .as_array()
        .context("Spotify search unavailable")?;
    let mut results = SearchResults::default();
    match field {
        "tracksV2" => results.tracks = items.iter().filter_map(native_track).collect(),
        "artists" => results.artists = items.iter().filter_map(native_artist).collect(),
        "albumsV2" => results.albums = items.iter().filter_map(native_album).collect(),
        "playlists" => results.playlists = parse_native(response)?,
        _ => results.users = items.iter().filter_map(native_user).collect(),
    }
    let total = section["totalCount"].as_u64().unwrap_or_default();
    Ok(SearchPage {
        results,
        more: !items.is_empty() && ((offset + items.len()) as u64) < total,
    })
}

/// A Spotify user from native search.
fn native_user(value: &Value) -> Option<crate::model::Profile> {
    let value = data(value);
    if value["__typename"].as_str() != Some("User") {
        return None;
    }
    let id = value["uri"].as_str()?.strip_prefix("spotify:user:")?;
    if !crate::user_profile::valid_user(id) {
        return None;
    }
    let name = value["displayName"]
        .as_str()
        .or_else(|| value["username"].as_str())
        .map(str::trim)
        .filter(|name| !name.is_empty())?;
    Some(crate::model::Profile {
        id: id.into(),
        display_name: Some(name.into()),
        images: native_images(&value["avatar"]["sources"]),
        provider: Some(crate::providers::ProviderId::Spotify),
    })
}

type Shared = Arc<tokio::sync::OnceCell<(Instant, SearchResults)>>;
static RECENT: LazyLock<Mutex<HashMap<(String, String), Shared>>> = LazyLock::new(Mutex::default);
const FRESH: Duration = Duration::from_secs(120);

/// Shares one fetch per account and query, so a search warmed while typing
/// answers Enter at once, or joins the fetch still on its way.
pub async fn catalogue(session: &Session, query: &str) -> Result<SearchResults> {
    ensure!(
        !query.trim().is_empty() && query.len() <= 600 && !query.chars().any(char::is_control),
        "Invalid search query"
    );
    let cell = {
        let mut recent = RECENT.lock().unwrap_or_else(PoisonError::into_inner);
        recent.retain(|_, cell| cell.get().is_none_or(|(at, _)| at.elapsed() < FRESH));
        if recent.len() >= 32 {
            recent.clear();
        }
        recent
            .entry((session.username(), query.to_owned()))
            .or_default()
            .clone()
    };
    let (_, results) = cell
        .get_or_try_init(async || {
            Ok::<_, anyhow::Error>((Instant::now(), fetch(session, query).await?))
        })
        .await?;
    Ok(results.clone())
}

async fn fetch(session: &Session, query: &str) -> Result<SearchResults> {
    let response = crate::catalogue::query(
        session,
        "searchDesktop",
        "eef7cc54888d91bdd6802623477873caa3948ae173a0c34fd86827b267e94c03",
        json!({
            "searchTerm": query, "offset": 0, "limit": 20, "numberOfTopResults": 8,
            "includeAudiobooks": false, "includeArtistHasConcertsField": false,
            "includePreReleases": false, "includeAlbumPreReleases": false,
            "includeAuthors": false, "includeEpisodeContentRatingsV2": false
        }),
    )
    .await?;
    parse_catalogue(&response)
}

#[derive(Clone, Default, Serialize)]
pub struct Suggestions {
    pub terms: Vec<String>,
    /// `top_results` keeps Spotify's order across the item kinds.
    pub results: SearchResults,
}

/// The as-you-type dropdown: query completions, then ranked items.
pub async fn suggest(session: &Session, query: &str) -> Result<Suggestions> {
    ensure!(
        !query.trim().is_empty() && query.len() <= 600 && !query.chars().any(char::is_control),
        "Invalid search query"
    );
    let response = crate::catalogue::query(
        session,
        "searchSuggestions",
        "b50ebd72524415b132ddaca04158fd7aca529da28be322c9924643c0633df5bd",
        json!({
            "query": query, "limit": 30, "numberOfTopResults": 30, "offset": 0,
            "includeAuthors": false, "includeAlbumPreReleases": false,
            "includeEpisodeContentRatingsV2": false
        }),
    )
    .await?;
    parse_suggestions(&response)
}

fn parse_suggestions(response: &Value) -> Result<Suggestions> {
    let items = response
        .pointer("/data/searchV2/topResultsV2/itemsV2")
        .and_then(Value::as_array)
        .context("Spotify search unavailable")?;
    let mut suggestions = Suggestions::default();
    for item in items {
        let entity = &item["item"];
        let results = &mut suggestions.results;
        let uri = match entity["__typename"].as_str() {
            Some("SearchAutoCompleteEntity") => {
                if let Some(text) = entity["data"]["text"]
                    .as_str()
                    .map(str::trim)
                    .filter(|text| !text.is_empty())
                    && !suggestions.terms.iter().any(|known| known == text)
                {
                    suggestions.terms.push(text.into());
                }
                continue;
            }
            Some("TrackResponseWrapper") => native_track(entity).map(|track| {
                let uri = track.uri.clone();
                results.tracks.push(track);
                uri
            }),
            Some("ArtistResponseWrapper") => native_artist(entity).map(|artist| {
                let uri = artist.uri.clone();
                results.artists.push(artist);
                uri
            }),
            Some("AlbumResponseWrapper") => native_album(entity).map(|album| {
                let uri = album.uri.clone();
                results.albums.push(album);
                uri
            }),
            Some("PlaylistResponseWrapper") => native_playlist(entity).map(|playlist| {
                let uri = format!("spotify:playlist:{}", playlist.id);
                results.playlists.push(playlist);
                uri
            }),
            Some("UserResponseWrapper") => native_user(entity).map(|user| {
                let uri = format!("spotify:user:{}", user.id);
                results.users.push(user);
                uri
            }),
            _ => None,
        };
        if let Some(uri) = uri
            && !results.top_results.contains(&uri)
        {
            results.top_results.push(uri);
        }
    }
    Ok(suggestions)
}

fn data(value: &Value) -> &Value {
    if let Some(item) = value.get("item") {
        return data(item);
    }
    value.get("data").unwrap_or(value)
}

fn native_images(value: &Value) -> Vec<Artwork> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|image| {
            Some(Artwork {
                url: image["url"]
                    .as_str()
                    .filter(|url| url.starts_with("https://"))?
                    .into(),
                width: image["width"]
                    .as_u64()
                    .and_then(|width| width.try_into().ok()),
            })
        })
        .collect()
}

fn native_artist(value: &Value) -> Option<Artist> {
    let value = data(value);
    let uri = value["uri"].as_str()?;
    let id = uri.strip_prefix("spotify:artist:")?;
    crate::home::route(uri)?;
    Some(Artist {
        id: Some(id.into()),
        uri: uri.into(),
        name: value["profile"]["name"]
            .as_str()
            .or_else(|| value["name"].as_str())?
            .into(),
        images: native_images(&value["visuals"]["avatarImage"]["sources"]),
        ..Artist::default()
    })
}

fn native_album(value: &Value) -> Option<Album> {
    let value = data(value);
    let uri = value["uri"].as_str()?;
    let id = uri.strip_prefix("spotify:album:")?;
    crate::home::route(uri)?;
    Some(Album {
        id: Some(id.into()),
        uri: uri.into(),
        name: value["name"].as_str()?.into(),
        images: native_images(&value["coverArt"]["sources"]),
        artists: value["artists"]["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(native_artist)
            .collect(),
        release_date: value["date"]["isoString"]
            .as_str()
            .unwrap_or_default()
            .chars()
            .take(10)
            .collect(),
        album_type: value["type"].as_str().unwrap_or_default().to_lowercase(),
        ..Album::default()
    })
}

pub(crate) fn native_track(value: &Value) -> Option<Track> {
    let value = data(value);
    let uri = value["uri"].as_str()?;
    let id = uri.strip_prefix("spotify:track:")?;
    crate::home::route(uri)?;
    Some(Track {
        id: Some(id.into()),
        uri: uri.into(),
        name: value["name"].as_str()?.into(),
        explicit: value["contentRating"]["label"].as_str() == Some("EXPLICIT"),
        duration_ms: value["duration"]["totalMilliseconds"]
            .as_u64()
            .unwrap_or_default(),
        artists: value["artists"]["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(native_artist)
            .collect(),
        album: native_album(&value["albumOfTrack"]).unwrap_or_default(),
        ..Track::default()
    })
}

fn parse_catalogue(response: &Value) -> Result<SearchResults> {
    let search = &response["data"]["searchV2"];
    ensure!(
        search["tracksV2"]["items"].is_array(),
        "Spotify search unavailable"
    );
    let mut results = SearchResults {
        tracks: search["tracksV2"]["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(native_track)
            .collect(),
        artists: search["artists"]["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(native_artist)
            .collect(),
        albums: search["albumsV2"]["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(native_album)
            .collect(),
        playlists: parse_native(response).unwrap_or_default(),
        users: search["users"]["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(native_user)
            .collect(),
        top_results: search["topResultsV2"]["itemsV2"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| data(item)["uri"].as_str())
            .filter(|uri| crate::home::route(uri).is_some())
            .map(str::to_owned)
            .collect(),
    };
    // The first-ranked entity can be outside its category's initial page.
    for item in search["topResultsV2"]["itemsV2"]
        .as_array()
        .into_iter()
        .flatten()
    {
        if let Some(track) = native_track(item)
            && !results.tracks.iter().any(|value| value.uri == track.uri)
        {
            results.tracks.push(track);
        }
        if let Some(artist) = native_artist(item)
            && !results.artists.iter().any(|value| value.uri == artist.uri)
        {
            results.artists.push(artist);
        }
        if let Some(album) = native_album(item)
            && !results.albums.iter().any(|value| value.uri == album.uri)
        {
            results.albums.push(album);
        }
    }
    Ok(results)
}

pub(crate) fn parse_public_catalogue(response: &Value) -> Result<SearchResults> {
    ensure!(
        response["tracks"]["items"].is_array(),
        "Spotify search unavailable"
    );
    fn items<T: serde::de::DeserializeOwned>(value: &Value) -> Vec<T> {
        value
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| serde_json::from_value(item.clone()).ok())
            .collect()
    }
    Ok(SearchResults {
        tracks: items(&response["tracks"]["items"]),
        artists: items(&response["artists"]["items"]),
        albums: items(&response["albums"]["items"]),
        playlists: parse_public(response).unwrap_or_default(),
        ..SearchResults::default()
    })
}

pub async fn playlists(session: &Session, query: &str) -> Result<Vec<Playlist>> {
    ensure!(
        !query.trim().is_empty() && query.len() <= 600 && !query.chars().any(char::is_control),
        "Invalid search query"
    );
    // Persisted query identifier from Spotify's search page, checked 2026-10-20.
    let response = crate::catalogue::query(
        session,
        "searchPlaylists",
        "d520014e748f9ea44f7707d8df1819867ac1205e8b7f3e28f22fe5fc858921b1",
        json!({
            "searchTerm": query,
            "offset": 0,
            "limit": 20,
            "numberOfTopResults": 20,
            "includePreReleases": false,
            "includeAlbumPreReleases": false,
            "includeAudiobooks": false,
            "includeAuthors": false
        }),
    )
    .await?;
    parse_native(&response)
}

fn parse_native(response: &Value) -> Result<Vec<Playlist>> {
    let items = response
        .pointer("/data/searchV2/playlists/items")
        .and_then(Value::as_array)
        .context("Spotify playlist search unavailable")?;
    let mut seen = HashSet::new();
    Ok(items
        .iter()
        .filter_map(native_playlist)
        .filter(|playlist| seen.insert(playlist.id.clone()))
        .collect())
}

fn native_playlist(item: &Value) -> Option<Playlist> {
    let data = data(item);
    if data["__typename"].as_str() != Some("Playlist") {
        return None;
    }
    let uri = data["uri"].as_str()?;
    let id = uri.strip_prefix("spotify:playlist:")?;
    crate::home::route(uri)?;
    let name = data["name"].as_str().filter(|name| !name.is_empty())?;
    let owner = &data["ownerV2"]["data"];
    let images = data["images"]["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|image| image["sources"].as_array())
        .flatten()
        .filter_map(|image| {
            let url = image["url"]
                .as_str()
                .filter(|url| url.starts_with("https://"))?;
            Some(Artwork {
                url: url.into(),
                width: image["width"]
                    .as_u64()
                    .and_then(|width| width.try_into().ok()),
            })
        })
        .collect();
    Some(Playlist {
        id: id.into(),
        name: name.into(),
        images,
        owner: Owner {
            id: owner["username"]
                .as_str()
                .or_else(|| owner["uri"].as_str()?.strip_prefix("spotify:user:"))
                .unwrap_or_default()
                .into(),
            display_name: owner["name"].as_str().map(str::to_owned),
        },
        collaborative: false,
        folders: Vec::new(),
        added_at: 0,
        provider: Some(crate::providers::ProviderId::Spotify),
    })
}

pub(crate) fn parse_public(response: &Value) -> Result<Vec<Playlist>> {
    let items = response["playlists"]["items"]
        .as_array()
        .context("Spotify playlist search unavailable")?;
    let mut seen = HashSet::new();
    Ok(items
        .iter()
        .filter_map(|item| serde_json::from_value::<Playlist>(item.clone()).ok())
        .filter(|playlist| {
            crate::home::route(&format!("spotify:playlist:{}", playlist.id)).is_some()
                && !playlist.name.is_empty()
                && seen.insert(playlist.id.clone())
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalogue_preserves_music_types_rankings_and_track_metadata() {
        let id = "0123456789abcdefghijkl";
        let artist = json!({"uri": format!("spotify:artist:{id}"), "profile": {"name": "Artist"}, "visuals": {"avatarImage": {"sources": [{"url": "https://i.scdn.co/artist", "width": 300}]}}});
        let album = json!({"uri": format!("spotify:album:{id}"), "name": "Album", "coverArt": {"sources": [{"url": "https://i.scdn.co/album"}]}, "artists": {"items": [artist]}});
        let track = json!({"uri": format!("spotify:track:{id}"), "name": "Song", "duration": {"totalMilliseconds": 180000}, "contentRating": {"label": "EXPLICIT"}, "albumOfTrack": album, "artists": {"items": [artist]}});
        let response = json!({"data": {"searchV2": {
            "tracksV2": {"items": [null, {"item": {"data": track}}]},
            "artists": {"items": [{"data": artist}]},
            "albumsV2": {"items": [{"data": album}]},
            "playlists": {"items": []},
            "topResultsV2": {"itemsV2": [{"data": artist}, {"item": {"data": track}}, {"data": {"uri": "spotify:episode:invalid"}}]}
        }}});
        let results = parse_catalogue(&response).unwrap();
        assert_eq!(results.tracks.len(), 1);
        assert_eq!(results.tracks[0].duration_ms, 180000);
        assert!(results.tracks[0].explicit);
        assert_eq!(results.tracks[0].album.name, "Album");
        assert_eq!(results.tracks[0].artists[0].name, "Artist");
        assert_eq!(results.artists.len(), 1);
        assert_eq!(results.albums.len(), 1);
        assert_eq!(
            results.top_results,
            [
                format!("spotify:artist:{id}"),
                format!("spotify:track:{id}")
            ]
        );
        assert!(parse_catalogue(&json!({"errors": []})).is_err());
    }

    #[test]
    fn public_catalogue_ignores_unavailable_items_and_preserves_empty_categories() {
        let results = parse_public_catalogue(&json!({"tracks": {"items": [null, {"id": "song", "uri": "spotify:track:song", "name": "Song"}]}, "artists": {"items": [null]}, "playlists": {"items": []}})).unwrap();
        assert_eq!(results.tracks.len(), 1);
        assert!(results.artists.is_empty());
        assert!(results.albums.is_empty());
        assert!(results.playlists.is_empty());
        assert!(parse_public_catalogue(&json!({})).is_err());
    }

    #[test]
    fn native_search_keeps_public_and_curated_playlists_and_skips_unavailable_entries() {
        let item = |id: &str, owner: &str| {
            json!({"data": {
                "__typename": "Playlist", "uri": format!("spotify:playlist:{id}"),
                "name": "Workout", "ownerV2": {"data": {"username": owner, "name": owner}},
                "images": {"items": [{"sources": [{"url": "https://i.scdn.co/image/test", "width": 300}]}]}
            }})
        };
        let user = item("0123456789abcdefghijkl", "listener");
        let response = json!({"data": {"searchV2": {"playlists": {"items": [
            null, {"data": {"__typename": "NotFound"}}, user, user,
            item("1123456789abcdefghijkl", "spotify"), item("bad/id", "other")
        ]}}}});
        let results = parse_native(&response).unwrap();
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].owner.id, "listener");
        assert_eq!(results[1].owner.id, "spotify");
        assert_eq!(results[1].images[0].width, Some(300));
        assert!(parse_native(&json!({"errors": [{"message": "unavailable"}]})).is_err());
    }

    #[test]
    fn public_search_skips_null_items_and_accepts_missing_owner_names() {
        let response = json!({"playlists": {"items": [null,
            {"id": "0123456789abcdefghijkl", "name": "Public", "owner": {"display_name": null}},
            {"id": "1123456789abcdefghijkl", "name": "Curated", "owner": {"id": "spotify"}},
            {"id": "invalid", "name": "Unavailable"}
        ]}});
        let results = parse_public(&response).unwrap();
        assert_eq!(results.len(), 2);
        assert!(results[0].owner.display_name.is_none());
        assert_eq!(results[1].owner.id, "spotify");
        assert!(parse_public(&json!({})).is_err());
    }

    #[test]
    fn native_search_finds_profiles_and_pages_one_category() {
        let user = |uri: &str, name: Value| {
            json!({"__typename": "UserResponseWrapper", "data": {
                "__typename": "User", "uri": uri, "displayName": name, "username": "handle",
                "avatar": {"sources": [
                    {"url": "https://i.scdn.co/image/avatar", "width": 300},
                    {"url": "http://insecure.example/avatar", "width": 64}
                ]}
            }})
        };
        let page = json!({"data": {"searchV2": {"users": {
            "totalCount": 5,
            "items": [
                user("spotify:user:friend", json!("Friend")),
                user("spotify:user:quiet", Value::Null),
                user("spotify:artist:0123456789abcdefghijkl", json!("Not a user"))
            ]
        }}}});
        let parsed = parse_page(&page, "users", 0).unwrap();
        let users = &parsed.results.users;
        assert_eq!(users.len(), 2);
        assert_eq!(users[0].id, "friend");
        assert_eq!(users[0].display_name.as_deref(), Some("Friend"));
        assert_eq!(users[0].images.len(), 1, "http avatars are dropped");
        assert_eq!(users[1].display_name.as_deref(), Some("handle"));
        assert!(parsed.more, "3 of 5 results seen");
        let last = parse_page(&page, "users", 2).unwrap();
        assert!(!last.more, "offset 2 plus 3 items reaches all 5");
        assert!(parse_page(&json!({}), "tracksV2", 0).is_err());
    }

    #[test]
    fn suggestions_keep_terms_then_items_in_spotify_order() {
        let track = "spotify:track:0123456789abcdefghij01";
        let artist = "spotify:artist:0123456789abcdefghij02";
        let response = json!({"data": {"searchV2": {"topResultsV2": {"itemsV2": [
            {"item": {"__typename": "SearchAutoCompleteEntity", "data": {"text": "dykily"}}},
            {"item": {"__typename": "SearchAutoCompleteEntity", "data": {"text": "dykily"}}},
            {"item": {"__typename": "SearchAutoCompleteEntity", "data": {"text": " "}}},
            {"item": {"__typename": "ArtistResponseWrapper", "data": {"__typename": "Artist",
                "uri": artist, "profile": {"name": "Joji"}}}},
            {"item": {"__typename": "TrackResponseWrapper", "data": {"__typename": "Track",
                "uri": track, "name": "DYKILY", "duration": {"totalMilliseconds": 1000},
                "artists": {"items": [{"uri": artist, "profile": {"name": "Joji"}}]},
                "albumOfTrack": {"uri": "spotify:album:0123456789abcdefghij03", "name": "Album",
                    "coverArt": {"sources": [{"url": "https://i.scdn.co/image/c"}]}}}}},
            {"item": {"__typename": "PlaylistResponseWrapper", "data": {"__typename": "Playlist",
                "uri": "spotify:playlist:0123456789abcdefghij04", "name": "Mix",
                "ownerV2": {"data": {"name": "Spotify", "username": "spotify"}}}}},
            {"item": {"__typename": "EpisodeResponseWrapper", "data": {"uri": "spotify:episode:x"}}}
        ]}}}});
        let suggestions = parse_suggestions(&response).unwrap();
        assert_eq!(suggestions.terms, ["dykily"]);
        let results = &suggestions.results;
        assert_eq!(
            results.top_results,
            [artist, track, "spotify:playlist:0123456789abcdefghij04"]
        );
        assert_eq!(results.tracks[0].name, "DYKILY");
        assert_eq!(results.playlists[0].name, "Mix");
        assert!(parse_suggestions(&json!({})).is_err());
    }

    #[test]
    #[ignore = "Runs one native search twice with the saved sign-in"]
    fn live_repeat_search_is_shared() {
        crate::native::with_live_session(async |session: &Session| {
            let (first, second) =
                tokio::join!(catalogue(session, "dykily"), catalogue(session, "dykily"));
            assert_eq!(first.unwrap().tracks.len(), second.unwrap().tracks.len());
            let started = Instant::now();
            catalogue(session, "dykily").await.unwrap();
            println!("cached search took {} ms", started.elapsed().as_millis());
            assert!(started.elapsed() < Duration::from_millis(50));
        });
    }

    #[test]
    #[ignore = "Reads search suggestions with the saved sign-in"]
    fn live_suggestions_complete_and_rank() {
        crate::native::with_live_session(async |session: &Session| {
            let suggestions = suggest(session, "dykily").await.unwrap();
            assert!(!suggestions.terms.is_empty());
            assert!(!suggestions.results.tracks.is_empty());
            assert!(!suggestions.results.top_results.is_empty());
        });
    }

    #[test]
    #[ignore = "Runs read-only native searches with the saved sign-in"]
    fn live_search_pages_every_category() {
        crate::native::with_live_session(async |session: &Session| {
            let first = catalogue(session, "love").await.unwrap();
            println!("first page: {} users", first.users.len());
            for kind in ["tracks", "artists", "albums", "playlists", "users"] {
                let next = page(session, "love", kind, PAGE).await.unwrap();
                let results = &next.results;
                let count = results.tracks.len()
                    + results.artists.len()
                    + results.albums.len()
                    + results.playlists.len()
                    + results.users.len();
                println!("{kind}: {count} more, further pages: {}", next.more);
                assert!(count > 0, "{kind} has a second page");
            }
        });
    }
}
