//! YouTube Music InnerTube JSON parsers and request builders.
//!
//! All undocumented YTM schema extraction is isolated here with fixture-based unit tests
//! so any upstream YouTube Music format drift is trivial to diagnose and patch.

use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};

use crate::{
    model::{Album, Artist, Artwork, BrowseInfo, Owner, Playlist, PlaylistDetails, Profile, Track},
    providers::{
        ProviderId,
        ytm::{
            YtmBridge,
            protocol::{YtmAlbumRef, YtmArtistRef, YtmQueueItem, YtmThumbnail, YtmVideoDetails},
        },
        ytm_entity_id, ytm_track_uri,
    },
    search::SearchResults,
};

const MAX_CONTINUATION_PAGES: usize = 100;

/// Joins text runs (`{ "runs": [{ "text": "..." }, ...] }`) or returns `simpleText`.
pub fn text_runs(value: &Value) -> String {
    if let Some(runs) = value.get("runs").and_then(Value::as_array) {
        return runs
            .iter()
            .filter_map(|run| run.get("text").and_then(Value::as_str))
            .collect::<String>()
            .trim()
            .to_owned();
    }
    value
        .get("simpleText")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_owned()
}

/// Extracts validated HTTPS thumbnails from a YTM thumbnail container (`{ "thumbnails": [...] }`).
pub fn thumbnails(value: &Value) -> Vec<Artwork> {
    let list = value
        .pointer("/musicThumbnailRenderer/thumbnail/thumbnails")
        .and_then(Value::as_array)
        .or_else(|| {
            value
                .pointer("/croppedSquareThumbnailRenderer/thumbnail/thumbnails")
                .and_then(Value::as_array)
        })
        .or_else(|| value.get("thumbnails").and_then(Value::as_array))
        .or_else(|| value.as_array());
    let Some(list) = list else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|entry| {
            let url = entry.get("url").and_then(Value::as_str)?;
            if !url.starts_with("https://") {
                return None;
            }
            let width = entry
                .get("width")
                .and_then(Value::as_u64)
                .and_then(|w| u32::try_from(w).ok());
            Some(Artwork {
                url: url.to_owned(),
                width,
            })
        })
        .collect()
}

/// Parses a `m:ss` or `h:mm:ss` duration label into milliseconds.
pub fn parse_duration_ms(text: &str) -> u64 {
    let parts: Option<Vec<u64>> = text
        .trim()
        .split(':')
        .map(|part| part.trim().parse::<u64>().ok())
        .collect();
    match parts.as_deref() {
        Some([mins, secs]) => (mins * 60 + secs) * 1000,
        Some([hours, mins, secs]) => (hours * 3600 + mins * 60 + secs) * 1000,
        _ => 0,
    }
}

/// Parses the response from `getAccountProfile` RPC (`{ signedIn, accountMenu }`) into a Lyssna `Profile`.
pub fn parse_account_profile(value: &Value) -> Option<Profile> {
    if !value
        .get("signedIn")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return None;
    }
    let header = value.pointer(
        "/accountMenu/actions/0/openPopupAction/popup/multiPageMenuRenderer/header/activeAccountHeaderRenderer",
    );
    let display_name = header
        .map(|h| text_runs(&h["accountName"]))
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "YouTube Music".to_owned());
    let handle = header
        .map(|h| text_runs(&h["channelHandle"]))
        .filter(|h| !h.is_empty());
    let images = header
        .map(|h| thumbnails(&h["accountPhoto"]))
        .unwrap_or_default();
    let raw_id = handle
        .as_deref()
        .unwrap_or(&display_name)
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
        .collect::<String>();
    let id = if raw_id.is_empty() {
        "ytm:account".to_owned()
    } else {
        format!("ytm:{raw_id}")
    };
    Some(Profile {
        id,
        display_name: Some(display_name),
        images,
        provider: Some(ProviderId::YouTubeMusic),
    })
}

fn map_proto_thumbs(thumbs: &[YtmThumbnail]) -> Vec<Artwork> {
    thumbs
        .iter()
        .filter(|t| t.url.starts_with("https://"))
        .map(|t| Artwork {
            url: t.url.clone(),
            width: t.width,
        })
        .collect()
}

/// Removes an exact (case-insensitive) artist prefix or suffix and its adjacent
/// dash/separator from a YouTube title so the artist isn't repeated.
pub fn strip_artist_from_title(title: &str, artist: &str) -> String {
    let title = title.trim();
    let artist = artist.trim();
    if title.is_empty() || artist.is_empty() {
        return title.to_owned();
    }
    let lower_title = title.to_lowercase();
    let lower_artist = artist.to_lowercase();
    let is_sep = |c: char| matches!(c, '-' | '–' | '—' | '|' | ':' | '·');
    if lower_title.starts_with(&lower_artist) && title.is_char_boundary(artist.len()) {
        let rest = &title[artist.len()..];
        let trimmed_ws = rest.trim_start();
        if let Some(first) = trimmed_ws.chars().next()
            && is_sep(first)
        {
            let cleaned = trimmed_ws[first.len_utf8()..].trim_start();
            if !cleaned.is_empty() {
                return cleaned.to_owned();
            }
        }
    }
    if lower_title.ends_with(&lower_artist) {
        let prefix_len = title.len().saturating_sub(artist.len());
        if title.is_char_boundary(prefix_len) {
            let before = &title[..prefix_len];
            let trimmed_ws = before.trim_end();
            if let Some(last) = trimmed_ws.chars().next_back()
                && is_sep(last)
            {
                let cleaned = trimmed_ws[..trimmed_ws.len() - last.len_utf8()].trim_end();
                if !cleaned.is_empty() {
                    return cleaned.to_owned();
                }
            }
        }
    }
    title.to_owned()
}

/// A song's artists. With none known, `author` is the one name there is: an
/// uploader, or several artists joined in the UI language.
fn listed_artists(artists: &[YtmArtistRef], author: &str, channel_id: Option<&str>) -> Vec<Artist> {
    let artist = |name: &str, id: Option<&str>| Artist {
        id: id.map(ytm_entity_id),
        uri: id.map(|id| format!("ytm:artist:{id}")).unwrap_or_default(),
        name: name.to_owned(),
        provider: Some(ProviderId::YouTubeMusic),
        ..Default::default()
    };
    if !artists.is_empty() {
        artists
            .iter()
            .map(|one| artist(&one.name, one.id.as_deref()))
            .collect()
    } else if author.is_empty() {
        Vec::new()
    } else {
        vec![artist(author, channel_id)]
    }
}

/// The title without whichever of its artists it starts or ends with.
fn title_without_artists(title: &str, artists: &[Artist]) -> String {
    artists
        .iter()
        .map(|artist| strip_artist_from_title(title, &artist.name))
        .find(|stripped| stripped != title.trim())
        .unwrap_or_else(|| title.trim().to_owned())
}

/// Converts live `YtmVideoDetails` from the YTM WebView player into a Lyssna `Track`.
pub fn video_details_to_track(details: &YtmVideoDetails) -> Track {
    let images = map_proto_thumbs(&details.thumbnails);
    let artists = listed_artists(
        &details.artists,
        &details.author,
        details.channel_id.as_deref(),
    );
    let album = Album {
        id: details.album.as_ref().map(|a| ytm_entity_id(&a.id)),
        uri: details
            .album
            .as_ref()
            .map(|a| format!("ytm:album:{}", a.id))
            .unwrap_or_default(),
        name: details
            .album
            .as_ref()
            .map(|a| a.text.clone())
            .unwrap_or_default(),
        images: images.clone(),
        artists: artists.clone(),
        release_date: details.release_date.clone().unwrap_or_default(),
        provider: Some(ProviderId::YouTubeMusic),
        ..Default::default()
    };
    Track {
        id: Some(ytm_entity_id(&details.video_id)),
        uri: ytm_track_uri(&details.video_id),
        name: title_without_artists(&details.title, &artists),
        artists,
        album,
        duration_ms: (details.length_seconds.max(0.0) * 1000.0).round() as u64,
        provider: Some(ProviderId::YouTubeMusic),
        ytm_video_type: Some(details.video_type),
        ..Default::default()
    }
}

/// Converts a YTM queue entry into a Lyssna `Track` for the Queue panel.
pub fn queue_item_to_track(item: &YtmQueueItem) -> Track {
    let images = map_proto_thumbs(&item.thumbnails);
    let artists = listed_artists(&item.artists, &item.author, None);
    let album = Album {
        id: item.album.as_ref().map(|a| ytm_entity_id(&a.id)),
        uri: item
            .album
            .as_ref()
            .map(|a| format!("ytm:album:{}", a.id))
            .unwrap_or_default(),
        name: item
            .album
            .as_ref()
            .map(|a| a.text.clone())
            .unwrap_or_default(),
        images,
        provider: Some(ProviderId::YouTubeMusic),
        ..Default::default()
    };
    Track {
        id: Some(ytm_entity_id(&item.video_id)),
        uri: ytm_track_uri(&item.video_id),
        name: title_without_artists(&item.title, &artists),
        artists,
        album,
        duration_ms: if item.duration_ms > 0 {
            item.duration_ms
        } else {
            parse_duration_ms(&item.duration)
        },
        provider: Some(ProviderId::YouTubeMusic),
        ..Default::default()
    }
}

// --- Shared InnerTube list item extraction helpers ---

fn browse_page_type(nav: &Value) -> Option<&str> {
    nav.pointer(
        "/browseEndpoint/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType",
    )
    .and_then(Value::as_str)
}

fn browse_id(nav: &Value) -> Option<&str> {
    nav.pointer("/browseEndpoint/browseId")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
}

fn is_explicit_badge(item: &Value) -> bool {
    item.get("badges")
        .and_then(Value::as_array)
        .is_some_and(|badges| {
            badges.iter().any(|badge| {
                badge
                    .pointer("/musicInlineBadgeRenderer/icon/iconType")
                    .and_then(Value::as_str)
                    == Some("MUSIC_EXPLICIT_BADGE")
            })
        })
}

fn flex_column_runs(item: &Value, index: usize) -> Option<&[Value]> {
    item.get("flexColumns")?
        .as_array()?
        .get(index)?
        .pointer("/musicResponsiveListItemFlexColumnRenderer/text/runs")?
        .as_array()
        .map(Vec::as_slice)
}

fn fixed_column_text(item: &Value, index: usize) -> String {
    item.get("fixedColumns")
        .and_then(Value::as_array)
        .and_then(|cols| cols.get(index))
        .and_then(|col| col.pointer("/musicResponsiveListItemFixedColumnRenderer/text"))
        .map(text_runs)
        .unwrap_or_default()
}

fn extract_video_id_from_list_item(item: &Value) -> Option<String> {
    item.pointer("/playlistItemData/videoId")
        .and_then(Value::as_str)
        .or_else(|| {
            item.pointer(
                "/overlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint/videoId",
            )
            .and_then(Value::as_str)
        })
        .or_else(|| {
            flex_column_runs(item, 0)?
                .iter()
                .find_map(|run| run.pointer("/navigationEndpoint/watchEndpoint/videoId").and_then(Value::as_str))
        })
        .filter(|id| crate::providers::is_valid_ytm_video_id(id))
        .map(str::to_owned)
}

/// Extracts the raw play or view label (e.g. `"12M plays"`, `"450K views"`) from a
/// `musicResponsiveListItemRenderer`'s secondary flex columns.
pub fn parse_plays_text_from_list_item(item: &Value) -> Option<String> {
    for col_idx in 1..4 {
        let Some(runs) = flex_column_runs(item, col_idx) else {
            continue;
        };
        for run in runs {
            let raw = run.get("text").and_then(Value::as_str).unwrap_or("");
            for part in raw.split(['•', '·']) {
                let text = part.trim();
                let lower = text.to_ascii_lowercase();
                if (lower.ends_with("plays")
                    || lower.ends_with("play")
                    || lower.ends_with("views")
                    || lower.ends_with("view"))
                    && parse_count_label(text).is_some()
                {
                    return Some(text.to_owned());
                }
            }
        }
    }
    None
}

/// Extracts a play or view count (e.g. `"12M plays"`, `"450K views"`) from a
/// `musicResponsiveListItemRenderer`'s secondary flex columns.
pub fn parse_plays_from_list_item(item: &Value) -> Option<u64> {
    parse_plays_text_from_list_item(item).and_then(|text| parse_count_label(&text))
}

/// Parses a `musicResponsiveListItemRenderer` representing a song/video into a `Track`.
pub fn parse_list_item_track(item: &Value) -> Option<Track> {
    let video_id = extract_video_id_from_list_item(item)?;
    let title = flex_column_runs(item, 0)
        .map(|runs| {
            runs.iter()
                .filter_map(|r| r.get("text").and_then(Value::as_str))
                .collect::<String>()
        })
        .unwrap_or_default();
    if title.trim().is_empty() {
        return None;
    }

    let mut artists = Vec::new();
    let mut album = Album {
        images: thumbnails(&item["thumbnail"]),
        provider: Some(ProviderId::YouTubeMusic),
        ..Default::default()
    };
    let mut duration_ms = parse_duration_ms(&fixed_column_text(item, 0));

    // Secondary flex columns hold artists, album, and sometimes duration separated by " • ".
    let mut fallback_artist: Option<String> = None;
    for col_idx in 1..4 {
        let Some(runs) = flex_column_runs(item, col_idx) else {
            continue;
        };
        for run in runs {
            let text = run.get("text").and_then(Value::as_str).unwrap_or("").trim();
            if text.is_empty() || text == "•" || text == "·" || text == "," || text == "&" {
                continue;
            }
            if let Some(nav) = run.get("navigationEndpoint") {
                match browse_page_type(nav) {
                    Some("MUSIC_PAGE_TYPE_ARTIST" | "MUSIC_PAGE_TYPE_USER_CHANNEL") => {
                        let cid = browse_id(nav);
                        artists.push(Artist {
                            id: cid.map(ytm_entity_id),
                            uri: cid.map(|id| format!("ytm:artist:{id}")).unwrap_or_default(),
                            name: text.to_owned(),
                            provider: Some(ProviderId::YouTubeMusic),
                            ..Default::default()
                        });
                        continue;
                    }
                    Some("MUSIC_PAGE_TYPE_ALBUM") => {
                        if let Some(aid) = browse_id(nav) {
                            album.id = Some(ytm_entity_id(aid));
                            album.uri = format!("ytm:album:{aid}");
                        }
                        album.name = text.to_owned();
                        continue;
                    }
                    _ => {}
                }
            }
            let parsed_ms = parse_duration_ms(text);
            if parsed_ms > 0 {
                if duration_ms == 0 {
                    duration_ms = parsed_ms;
                }
                continue;
            }
            // Capture unlinked artist name (common for UGC / uploaded / single-run subtitles)
            // skipping type labels like "Song", "Video", "12M plays".
            if fallback_artist.is_none()
                && !matches!(
                    text,
                    "Song" | "Video" | "Single" | "Album" | "EP" | "Podcast" | "Episode"
                )
                && !text.ends_with("plays")
                && !text.ends_with("views")
            {
                fallback_artist = Some(text.to_owned());
            }
        }
    }

    // An episode found by search reads "Episode • 5d ago • Show".
    let second =
        |at: fn(&[Value]) -> Option<&Value>| at(flex_column_runs(item, 1)?)?.get("text")?.as_str();
    if second(<[Value]>::first) == Some("Episode") {
        fallback_artist = second(<[Value]>::last).map(str::to_owned);
    }
    let episode = item
        .pointer("/overlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint/watchEndpointMusicSupportedConfigs/watchEndpointMusicConfig/musicVideoType")
        .and_then(Value::as_str)
        == Some("MUSIC_VIDEO_TYPE_PODCAST_EPISODE");

    if artists.is_empty()
        && let Some(name) = fallback_artist
    {
        artists.push(Artist {
            name,
            provider: Some(ProviderId::YouTubeMusic),
            ..Default::default()
        });
    }
    album.artists = artists.clone();

    Some(Track {
        id: Some(ytm_entity_id(&video_id)),
        uri: ytm_track_uri(&video_id),
        name: title.trim().to_owned(),
        artists,
        album,
        duration_ms,
        explicit: is_explicit_badge(item),
        provider: Some(ProviderId::YouTubeMusic),
        ytm_video_type: episode.then_some(crate::providers::ytm::YtmVideoType::PodcastEpisode),
        ..Default::default()
    })
}

fn parse_list_item_album(item: &Value) -> Option<Album> {
    let nav = item.get("navigationEndpoint")?;
    let raw_id = browse_id(nav)?;
    if browse_page_type(nav) != Some("MUSIC_PAGE_TYPE_ALBUM") && !raw_id.starts_with("MPREb_") {
        return None;
    }
    let name = flex_column_runs(item, 0)?
        .iter()
        .filter_map(|r| r.get("text").and_then(Value::as_str))
        .collect::<String>()
        .trim()
        .to_owned();
    if name.is_empty() {
        return None;
    }
    let mut artists = Vec::new();
    let mut release_date = String::new();
    let mut album_type = "album".to_owned();
    if let Some(runs) = flex_column_runs(item, 1) {
        for run in runs {
            let text = run.get("text").and_then(Value::as_str).unwrap_or("").trim();
            if text.is_empty() || text == "•" || text == "·" {
                continue;
            }
            if matches!(text, "Single" | "EP" | "Album") {
                album_type = text.to_lowercase();
            } else if text.len() == 4 && text.bytes().all(|b| b.is_ascii_digit()) {
                release_date = text.to_owned();
            } else if let Some(ar_nav) = run.get("navigationEndpoint")
                && let Some(cid) = browse_id(ar_nav)
            {
                artists.push(Artist {
                    id: Some(ytm_entity_id(cid)),
                    uri: format!("ytm:artist:{cid}"),
                    name: text.to_owned(),
                    provider: Some(ProviderId::YouTubeMusic),
                    ..Default::default()
                });
            } else if artists.is_empty() {
                artists.push(Artist {
                    name: text.to_owned(),
                    provider: Some(ProviderId::YouTubeMusic),
                    ..Default::default()
                });
            }
        }
    }
    Some(Album {
        id: Some(ytm_entity_id(raw_id)),
        uri: format!("ytm:album:{raw_id}"),
        name,
        images: thumbnails(&item["thumbnail"]),
        artists,
        release_date,
        album_type,
        provider: Some(ProviderId::YouTubeMusic),
        ..Default::default()
    })
}

fn parse_list_item_artist(item: &Value) -> Option<Artist> {
    let nav = item.get("navigationEndpoint")?;
    let raw_id = browse_id(nav)?;
    if browse_page_type(nav) != Some("MUSIC_PAGE_TYPE_ARTIST") && !raw_id.starts_with("UC") {
        return None;
    }
    let name = flex_column_runs(item, 0)?
        .iter()
        .filter_map(|r| r.get("text").and_then(Value::as_str))
        .collect::<String>()
        .trim()
        .to_owned();
    if name.is_empty() {
        return None;
    }
    Some(Artist {
        id: Some(ytm_entity_id(raw_id)),
        uri: format!("ytm:artist:{raw_id}"),
        name,
        images: thumbnails(&item["thumbnail"]),
        provider: Some(ProviderId::YouTubeMusic),
        ..Default::default()
    })
}

/// The playlist behind a browse ID: `VL` opens a playlist, and `MPSP` the
/// podcast show that plays one.
fn normalize_playlist_id(raw: &str) -> &str {
    raw.strip_prefix("VL")
        .or_else(|| raw.strip_prefix("MPSP"))
        .unwrap_or(raw)
}

#[cfg(not(test))]
static PODCASTS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
#[cfg(test)]
thread_local!(static PODCASTS: std::sync::atomic::AtomicBool = const {
    std::sync::atomic::AtomicBool::new(false)
});

/// Shows podcasts in search, Home and the library, or leaves them out.
pub fn set_podcasts(on: bool) {
    #[cfg(not(test))]
    PODCASTS.store(on, std::sync::atomic::Ordering::Relaxed);
    #[cfg(test)]
    PODCASTS.with(|flag| flag.store(on, std::sync::atomic::Ordering::Relaxed));
}

fn podcasts() -> bool {
    #[cfg(not(test))]
    return PODCASTS.load(std::sync::atomic::Ordering::Relaxed);
    #[cfg(test)]
    PODCASTS.with(|flag| flag.load(std::sync::atomic::Ordering::Relaxed))
}

fn hides_shelf(title: &str) -> bool {
    !podcasts() && (title.contains("episode") || title.contains("podcast"))
}

fn is_podcast_show(browse_id: &str) -> bool {
    browse_id.starts_with("MPSP")
}

fn parse_list_item_playlist(item: &Value) -> Option<Playlist> {
    let nav = item.get("navigationEndpoint")?;
    let raw_browse = browse_id(nav)?;
    let page_type = browse_page_type(nav);
    if page_type != Some("MUSIC_PAGE_TYPE_PLAYLIST")
        && !raw_browse.starts_with("VL")
        && !(podcasts() && is_podcast_show(raw_browse))
    {
        return None;
    }
    let raw_id = normalize_playlist_id(raw_browse);
    if !crate::providers::is_valid_ytm_entity_id(raw_id) {
        return None;
    }
    let name = flex_column_runs(item, 0)?
        .iter()
        .filter_map(|r| r.get("text").and_then(Value::as_str))
        .collect::<String>()
        .trim()
        .to_owned();
    if name.is_empty() {
        return None;
    }
    let owner_name = flex_column_runs(item, 1).and_then(|runs| {
        runs.iter()
            .filter_map(|r| r.get("text").and_then(Value::as_str))
            .map(str::trim)
            .find(|t| {
                !t.is_empty()
                    && !matches!(
                        *t,
                        "•" | "·" | "Playlist" | "Community playlist" | "Podcast"
                    )
                    && !t.ends_with("views")
                    && !t.ends_with("songs")
            })
            .map(str::to_owned)
    });
    Some(Playlist {
        id: ytm_entity_id(raw_id),
        name,
        images: thumbnails(&item["thumbnail"]),
        owner: Owner {
            id: "ytm".into(),
            display_name: owner_name,
        },
        collaborative: false,
        folders: Vec::new(),
        added_at: 0,
        provider: Some(ProviderId::YouTubeMusic),
    })
}

/// Parses a `musicTwoRowItemRenderer` (used in Library playlists grid and Home shelves)
/// into a `Playlist` when it points to a playlist.
pub fn parse_two_row_playlist(item: &Value) -> Option<Playlist> {
    let nav = item.get("navigationEndpoint")?;
    let raw_browse = browse_id(nav)?;
    if is_podcast_show(raw_browse) && !podcasts() {
        return None;
    }
    let raw_id = normalize_playlist_id(raw_browse);
    // Skip YouTube Music's built-in Liked Music ("LM") and New Episodes ("SE") pseudo-playlists
    // because Lyssna has a dedicated unified Liked Songs view.
    if matches!(raw_id, "LM" | "SE" | "SS") || !crate::providers::is_valid_ytm_entity_id(raw_id) {
        return None;
    }
    let name = text_runs(&item["title"]);
    if name.is_empty() {
        return None;
    }
    let subtitle = text_runs(&item["subtitle"]);
    let owner_name = subtitle
        .split('•')
        .map(str::trim)
        .find(|part| {
            !part.is_empty()
                && !matches!(*part, "Playlist" | "Auto playlist" | "Podcast")
                && !part.ends_with("songs")
                && !part.ends_with("tracks")
        })
        .map(str::to_owned);
    Some(Playlist {
        id: ytm_entity_id(raw_id),
        name,
        images: thumbnails(&item["thumbnailRenderer"]),
        owner: Owner {
            id: "ytm".into(),
            display_name: owner_name,
        },
        collaborative: false,
        folders: Vec::new(),
        added_at: 0,
        provider: Some(ProviderId::YouTubeMusic),
    })
}

fn push_search_list_item(
    item: &Value,
    heading: &str,
    results: &mut SearchResults,
    plays: &mut std::collections::HashMap<String, u64>,
) {
    let kind = flex_column_runs(item, 1)
        .and_then(|runs| runs.first())
        .and_then(|run| run.get("text"))
        .and_then(Value::as_str);
    if matches!(kind, Some("Episode" | "Podcast")) && !podcasts() {
        return;
    }
    if heading.contains("song") || heading.contains("video") {
        if let Some(track) = parse_list_item_track(item) {
            if let Some(count) = parse_plays_from_list_item(item) {
                plays.insert(track.uri.clone(), count);
            }
            if !results.tracks.iter().any(|t| t.uri == track.uri) {
                results.tracks.push(track);
            }
        }
    } else if heading.contains("album") {
        if let Some(album) = parse_list_item_album(item)
            && !results.albums.iter().any(|a| a.uri == album.uri)
        {
            results.albums.push(album);
        }
    } else if heading.contains("artist") {
        if let Some(artist) = parse_list_item_artist(item)
            && !results.artists.iter().any(|a| a.uri == artist.uri)
        {
            results.artists.push(artist);
        }
    } else if heading.contains("playlist") {
        if let Some(playlist) = parse_list_item_playlist(item)
            && !results.playlists.iter().any(|p| p.id == playlist.id)
        {
            results.playlists.push(playlist);
        }
    } else if let Some(track) = parse_list_item_track(item) {
        if let Some(count) = parse_plays_from_list_item(item) {
            plays.insert(track.uri.clone(), count);
        }
        if !results.tracks.iter().any(|t| t.uri == track.uri) {
            results.tracks.push(track);
        }
    } else if let Some(album) = parse_list_item_album(item) {
        if !results.albums.iter().any(|a| a.uri == album.uri) {
            results.albums.push(album);
        }
    } else if let Some(artist) = parse_list_item_artist(item) {
        if !results.artists.iter().any(|a| a.uri == artist.uri) {
            results.artists.push(artist);
        }
    } else if let Some(playlist) = parse_list_item_playlist(item)
        && !results.playlists.iter().any(|p| p.id == playlist.id)
    {
        results.playlists.push(playlist);
    }
}

fn parse_shelf_into_results(
    shelf: &Value,
    results: &mut SearchResults,
    plays: &mut std::collections::HashMap<String, u64>,
) {
    let heading = text_runs(&shelf["title"]).to_lowercase();
    let Some(contents) = shelf.get("contents").and_then(Value::as_array) else {
        return;
    };
    for entry in contents {
        if let Some(item) = entry.get("musicResponsiveListItemRenderer") {
            push_search_list_item(item, &heading, results, plays);
        }
    }
}

/// Parses `/youtubei/v1/search` JSON into Lyssna's `SearchResults`.
pub fn parse_search_response(value: &Value) -> SearchResults {
    parse_search_response_with_plays(value).0
}

/// Parses `/youtubei/v1/search` JSON into `(SearchResults, plays_by_uri)`.
pub fn parse_search_response_with_plays(
    value: &Value,
) -> (SearchResults, std::collections::HashMap<String, u64>) {
    let mut results = SearchResults::default();
    let mut plays = std::collections::HashMap::new();
    let sections = value
        .pointer("/contents/tabbedSearchResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents")
        .and_then(Value::as_array)
        .or_else(|| value.pointer("/contents/sectionListRenderer/contents").and_then(Value::as_array));
    let Some(sections) = sections else {
        return (results, plays);
    };

    for section in sections {
        // Top result card (`musicCardShelfRenderer`)
        if let Some(card) = section.get("musicCardShelfRenderer") {
            if let Some(vid) = card
                .pointer("/title/runs/0/navigationEndpoint/watchEndpoint/videoId")
                .and_then(Value::as_str)
                .filter(|id| crate::providers::is_valid_ytm_video_id(id))
            {
                let title = text_runs(&card["title"]);
                let subtitle = text_runs(&card["subtitle"]);
                let episode = subtitle.starts_with("Episode");
                if episode && !podcasts() {
                    continue;
                }
                let mut artists = Vec::new();
                if let Some(runs) = card.pointer("/subtitle/runs").and_then(Value::as_array) {
                    for run in runs {
                        let text = run.get("text").and_then(Value::as_str).unwrap_or("").trim();
                        if let Some(nav) = run.get("navigationEndpoint")
                            && matches!(
                                browse_page_type(nav),
                                Some("MUSIC_PAGE_TYPE_ARTIST" | "MUSIC_PAGE_TYPE_USER_CHANNEL")
                            )
                            && !text.is_empty()
                        {
                            let cid = browse_id(nav);
                            artists.push(Artist {
                                id: cid.map(ytm_entity_id),
                                uri: cid.map(|id| format!("ytm:artist:{id}")).unwrap_or_default(),
                                name: text.to_owned(),
                                provider: Some(ProviderId::YouTubeMusic),
                                ..Default::default()
                            });
                        }
                    }
                }
                if artists.is_empty() {
                    let mut parts = subtitle
                        .split('•')
                        .map(str::trim)
                        .filter(|p| !p.is_empty() && !matches!(*p, "Song" | "Video"));
                    let artist_name = if episode {
                        parts.next_back()
                    } else {
                        parts.next()
                    }
                    .unwrap_or_default();
                    if !artist_name.is_empty() {
                        artists.push(Artist {
                            name: artist_name.to_owned(),
                            provider: Some(ProviderId::YouTubeMusic),
                            ..Default::default()
                        });
                    }
                }
                let duration_ms = subtitle
                    .split('•')
                    .map(parse_duration_ms)
                    .find(|ms| *ms > 0)
                    .unwrap_or(0);
                let uri = ytm_track_uri(vid);
                results.top_results.push(uri.clone());
                results.tracks.push(Track {
                    id: Some(ytm_entity_id(vid)),
                    uri,
                    name: title,
                    artists,
                    album: Album {
                        images: thumbnails(&card["thumbnail"]),
                        provider: Some(ProviderId::YouTubeMusic),
                        ..Default::default()
                    },
                    duration_ms,
                    provider: Some(ProviderId::YouTubeMusic),
                    ..Default::default()
                });
            } else if let Some(nav) = card.pointer("/title/runs/0/navigationEndpoint")
                && let Some(bid) = browse_id(nav)
            {
                let title = text_runs(&card["title"]);
                let images = thumbnails(&card["thumbnail"]);
                match browse_page_type(nav) {
                    Some("MUSIC_PAGE_TYPE_ARTIST") => {
                        let uri = format!("ytm:artist:{bid}");
                        results.top_results.push(uri.clone());
                        results.artists.push(Artist {
                            id: Some(ytm_entity_id(bid)),
                            uri,
                            name: title,
                            images,
                            provider: Some(ProviderId::YouTubeMusic),
                            ..Default::default()
                        });
                    }
                    Some("MUSIC_PAGE_TYPE_ALBUM") => {
                        let uri = format!("ytm:album:{bid}");
                        results.top_results.push(uri.clone());
                        results.albums.push(Album {
                            id: Some(ytm_entity_id(bid)),
                            uri,
                            name: title,
                            images,
                            provider: Some(ProviderId::YouTubeMusic),
                            ..Default::default()
                        });
                    }
                    _ if podcasts() && is_podcast_show(bid) => {
                        let raw = normalize_playlist_id(bid);
                        results.top_results.push(format!("ytm:playlist:{raw}"));
                        results.playlists.push(Playlist {
                            id: ytm_entity_id(raw),
                            name: title,
                            images,
                            owner: Owner {
                                id: "ytm".into(),
                                display_name: text_runs(&card["subtitle"])
                                    .split('•')
                                    .map(str::trim)
                                    .find(|part| !part.is_empty() && *part != "Podcast")
                                    .map(str::to_owned),
                            },
                            collaborative: false,
                            folders: Vec::new(),
                            added_at: 0,
                            provider: Some(ProviderId::YouTubeMusic),
                        });
                    }
                    _ => {}
                }
            }
            if let Some(contents) = card.get("contents").and_then(Value::as_array) {
                for entry in contents {
                    if let Some(item) = entry.get("musicResponsiveListItemRenderer") {
                        push_search_list_item(item, "", &mut results, &mut plays);
                    }
                }
            }
        }

        // Standard shelves (`musicShelfRenderer`)
        if let Some(shelf) = section.get("musicShelfRenderer") {
            parse_shelf_into_results(shelf, &mut results, &mut plays);
        }

        // Flat / wrapped result sections (`itemSectionRenderer`, standard in 2026 YTM search)
        if let Some(items) = section
            .pointer("/itemSectionRenderer/contents")
            .and_then(Value::as_array)
        {
            for entry in items {
                if let Some(item) = entry.get("musicResponsiveListItemRenderer") {
                    push_search_list_item(item, "", &mut results, &mut plays);
                } else if let Some(shelf) = entry.get("musicShelfRenderer") {
                    parse_shelf_into_results(shelf, &mut results, &mut plays);
                }
            }
        }
    }

    (results, plays)
}

/// Parses `/youtubei/v1/music/get_search_suggestions` into Lyssna's `Suggestions`.
pub fn parse_search_suggestions(value: &Value) -> crate::search::Suggestions {
    let mut terms = Vec::new();
    let mut results = SearchResults::default();
    let mut ignored_plays = std::collections::HashMap::new();
    if let Some(contents) = value.get("contents").and_then(Value::as_array) {
        for section in contents {
            let Some(items) = section
                .pointer("/searchSuggestionsSectionRenderer/contents")
                .and_then(Value::as_array)
            else {
                continue;
            };
            for entry in items {
                if let Some(sugg) = entry.get("searchSuggestionRenderer") {
                    let text = sugg
                        .pointer("/navigationEndpoint/searchEndpoint/query")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned)
                        .unwrap_or_else(|| text_runs(&sugg["suggestion"]));
                    if !text.is_empty()
                        && !terms.iter().any(|t: &String| t.eq_ignore_ascii_case(&text))
                    {
                        terms.push(text);
                    }
                } else if let Some(item) = entry.get("musicResponsiveListItemRenderer") {
                    let prev_counts = (
                        results.tracks.len(),
                        results.albums.len(),
                        results.artists.len(),
                        results.playlists.len(),
                    );
                    push_search_list_item(item, "", &mut results, &mut ignored_plays);
                    if results.tracks.len() > prev_counts.0 {
                        results
                            .top_results
                            .push(results.tracks.last().unwrap().uri.clone());
                    } else if results.albums.len() > prev_counts.1 {
                        results
                            .top_results
                            .push(results.albums.last().unwrap().uri.clone());
                    } else if results.artists.len() > prev_counts.2 {
                        results
                            .top_results
                            .push(results.artists.last().unwrap().uri.clone());
                    } else if results.playlists.len() > prev_counts.3 {
                        let pid = &results.playlists.last().unwrap().id;
                        results.top_results.push(format!("playlist:{pid}"));
                    }
                }
            }
        }
    }
    crate::search::Suggestions { terms, results }
}

/// Parses `FEmusic_liked_playlists` browse JSON into Lyssna `Playlist` entries.
fn parse_library_playlists(value: &Value) -> Result<Vec<Playlist>> {
    let tabs = value
        .pointer("/contents/singleColumnBrowseResultsRenderer/tabs")
        .and_then(Value::as_array)
        .context("YouTube Music did not return its playlist library")?;
    let sections = tabs.iter().filter_map(|tab| {
        tab.pointer("/tabRenderer/content/sectionListRenderer/contents")
            .and_then(Value::as_array)
    });
    for section in sections {
        let renderers = section.iter().flat_map(|entry| {
            std::iter::once(entry).chain(
                entry
                    .pointer("/itemSectionRenderer/contents")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten(),
            )
        });
        let mut shelves = renderers
            .flat_map(|entry| {
                ["/gridRenderer/items", "/musicShelfRenderer/contents"]
                    .into_iter()
                    .filter_map(|path| entry.pointer(path).and_then(Value::as_array))
            })
            .peekable();
        if shelves.peek().is_none() {
            continue;
        }
        let mut seen = std::collections::HashSet::new();
        return Ok(shelves
            .flatten()
            .filter_map(|entry| {
                entry
                    .get("musicTwoRowItemRenderer")
                    .and_then(parse_two_row_playlist)
                    .or_else(|| {
                        entry
                            .get("musicResponsiveListItemRenderer")
                            .and_then(parse_list_item_playlist)
                    })
            })
            .filter(|playlist| seen.insert(playlist.id.clone()))
            .collect());
    }
    anyhow::bail!("YouTube Music returned no playlist shelf")
}

fn find_continuation_token(value: &Value) -> Option<String> {
    value
        .get("continuations")
        .and_then(Value::as_array)?
        .iter()
        .find_map(|entry| {
            entry
                .pointer("/nextContinuationData/continuation")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        })
}

fn find_item_continuation_token(items: &[Value]) -> Option<String> {
    items.iter().rev().find_map(|entry| {
        entry
            .pointer("/continuationItemRenderer/continuationEndpoint/continuationCommand/token")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    })
}

static YTM_PLAYLIST_ENDPOINTS: std::sync::OnceLock<
    std::sync::Mutex<std::collections::HashMap<(String, String), Value>>,
> = std::sync::OnceLock::new();

fn remember_playlist_watch_endpoint(
    playlist_id: &str,
    video_id: &str,
    watch_endpoint: &Value,
    set_video_id: Option<&str>,
) {
    let norm = normalize_playlist_id(playlist_id);
    let Some(mut obj) = watch_endpoint.as_object().cloned() else {
        return;
    };
    if norm.is_empty() || video_id.is_empty() {
        return;
    }
    obj.insert("videoId".into(), json!(video_id));
    let replace_pid = !matches!(
        obj.get("playlistId").and_then(Value::as_str),
        Some(existing) if !existing.is_empty() && !existing.starts_with("RDAM")
    );
    if replace_pid {
        obj.insert("playlistId".into(), json!(norm));
        // Drop any radio-only params when replacing an RDAM radio playlistId.
        obj.remove("params");
    }
    if !obj.contains_key("playlistSetVideoId")
        && let Some(svid) = set_video_id.filter(|s| !s.is_empty())
    {
        obj.insert("playlistSetVideoId".into(), json!(svid));
    }
    let map = YTM_PLAYLIST_ENDPOINTS
        .get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    if let Ok(mut guard) = map.lock() {
        if guard.len() > 20_000 {
            guard.clear();
        }
        guard.insert((norm.to_owned(), video_id.to_owned()), Value::Object(obj));
    }
}

/// Returns the cached native YouTube Music `watchEndpoint` (with `playlistId`, `index`,
/// `playlistSetVideoId`, and `watchEndpointMusicSupportedConfigs`) for a track inside a
/// previously loaded playlist, so clicking a track inside a playlist keeps the playlist queue
/// intact instead of triggering YouTube Music's random radio mix.
pub fn cached_playlist_watch_endpoint(raw_playlist_id: &str, video_id: &str) -> Option<Value> {
    let norm = normalize_playlist_id(raw_playlist_id);
    YTM_PLAYLIST_ENDPOINTS
        .get()
        .and_then(|map| map.lock().ok())
        .and_then(|guard| guard.get(&(norm.to_owned(), video_id.to_owned())).cloned())
}

fn extract_watch_endpoint_from_list_item(item: &Value) -> Option<Value> {
    item.pointer(
        "/overlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint",
    )
    .filter(|v| v.is_object())
    .cloned()
    .or_else(|| {
        flex_column_runs(item, 0)?
            .iter()
            .find_map(|run| {
                run.pointer("/navigationEndpoint/watchEndpoint")
                    .filter(|v| v.is_object())
                    .cloned()
            })
    })
}

/// Parses a YTM playlist / Liked Songs browse response into `(BrowseInfo, Vec<Track>, next_continuation)`.
pub fn parse_playlist_page(key: &str, value: &Value) -> (BrowseInfo, Vec<Track>, Option<String>) {
    let (info, tracks, _, next) = parse_playlist_page_with_plays(key, value);
    (info, tracks, next)
}

/// Parses a YTM playlist / Liked Songs browse response (including 2026 `appendContinuationItemsAction`
/// continuations) into `(BrowseInfo, Vec<Track>, plays_by_uri, next_continuation)`.
pub fn parse_playlist_page_with_plays(
    key: &str,
    value: &Value,
) -> (
    BrowseInfo,
    Vec<Track>,
    std::collections::HashMap<String, u64>,
    Option<String>,
) {
    let mut info = BrowseInfo {
        key: key.to_owned(),
        ..Default::default()
    };
    let mut tracks = Vec::new();
    let mut plays = std::collections::HashMap::new();
    let mut continuation = None;

    // Header (either twoColumnBrowseResultsRenderer or legacy header)
    let header = value
        .pointer("/contents/twoColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents/0/musicResponsiveHeaderRenderer")
        .or_else(|| value.pointer("/header/musicDetailHeaderRenderer"))
        .or_else(|| value.pointer("/header/musicEditablePlaylistDetailHeaderRenderer/header/musicDetailHeaderRenderer"))
        .or_else(|| value.pointer("/header/musicEditablePlaylistDetailHeaderRenderer/header/musicResponsiveHeaderRenderer"));

    if let Some(h) = header {
        info.title = text_runs(&h["title"]);
        let sub1 = text_runs(&h["subtitle"]);
        let sub2 = text_runs(&h["secondSubtitle"]);
        info.subtitle = match (sub1.is_empty(), sub2.is_empty()) {
            (false, false) => format!("{sub1} · {sub2}"),
            (false, true) => sub1,
            (true, false) => sub2,
            (true, true) => String::new(),
        };
        info.images = thumbnails(&h["thumbnail"]);
        let owner = h
            .pointer("/straplineTextOne")
            .map(text_runs)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "YouTube Music".to_owned());
        info.playlist = Some(PlaylistDetails {
            owner,
            owner_profile: None,
            total_tracks: None,
            format: "YouTube Music".into(),
        });
    }

    // Track shelf (twoColumnBrowseResultsRenderer secondaryContents OR singleColumnBrowseResultsRenderer OR continuationContents)
    let shelf = value
        .pointer("/contents/twoColumnBrowseResultsRenderer/secondaryContents/sectionListRenderer/contents/0/musicPlaylistShelfRenderer")
        .or_else(|| value.pointer("/contents/twoColumnBrowseResultsRenderer/secondaryContents/sectionListRenderer/contents/0/musicShelfRenderer"))
        .or_else(|| value.pointer("/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents/0/musicPlaylistShelfRenderer"))
        .or_else(|| value.pointer("/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents/0/musicShelfRenderer"))
        .or_else(|| value.pointer("/continuationContents/musicPlaylistShelfContinuation"))
        .or_else(|| value.pointer("/continuationContents/musicShelfContinuation"));

    let cache_playlist_id = key
        .strip_prefix("playlist:")
        .and_then(crate::providers::strip_ytm_id)
        .or_else(|| (key == "liked").then_some("LM"));

    if let Some(shelf) = shelf {
        continuation = find_continuation_token(shelf);
        if let Some(contents) = shelf.get("contents").and_then(Value::as_array) {
            if continuation.is_none() {
                continuation = find_item_continuation_token(contents);
            }
            for entry in contents {
                if let Some(item) = entry.get("musicResponsiveListItemRenderer")
                    && let Some(track) = parse_list_item_track(item)
                {
                    if let Some(pid) = cache_playlist_id
                        && let Some(vid) = crate::providers::strip_ytm_track_uri(&track.uri)
                        && let Some(watch_ep) = extract_watch_endpoint_from_list_item(item)
                    {
                        let set_vid = item
                            .pointer("/playlistItemData/playlistSetVideoId")
                            .and_then(Value::as_str);
                        remember_playlist_watch_endpoint(pid, vid, &watch_ep, set_vid);
                    }
                    if let Some(count) = parse_plays_from_list_item(item) {
                        plays.insert(track.uri.clone(), count);
                    }
                    tracks.push(track);
                }
            }
        }
    }

    // 2026 InnerTube playlist continuations arrive inside `onResponseReceivedActions`.
    if let Some(actions) = value
        .get("onResponseReceivedActions")
        .and_then(Value::as_array)
    {
        for action in actions {
            if let Some(items) = action
                .pointer("/appendContinuationItemsAction/continuationItems")
                .and_then(Value::as_array)
            {
                if continuation.is_none() {
                    continuation = find_item_continuation_token(items);
                }
                for entry in items {
                    if let Some(item) = entry.get("musicResponsiveListItemRenderer")
                        && let Some(track) = parse_list_item_track(item)
                    {
                        if let Some(pid) = cache_playlist_id
                            && let Some(vid) = crate::providers::strip_ytm_track_uri(&track.uri)
                            && let Some(watch_ep) = extract_watch_endpoint_from_list_item(item)
                        {
                            let set_vid = item
                                .pointer("/playlistItemData/playlistSetVideoId")
                                .and_then(Value::as_str);
                            remember_playlist_watch_endpoint(pid, vid, &watch_ep, set_vid);
                        }
                        if let Some(count) = parse_plays_from_list_item(item) {
                            plays.insert(track.uri.clone(), count);
                        }
                        tracks.push(track);
                    }
                }
            }
        }
    }

    if let Some(details) = info.playlist.as_mut() {
        let header_count = info
            .subtitle
            .split(['•', '·'])
            .map(str::trim)
            .find_map(|part| {
                let lower = part.to_ascii_lowercase();
                if lower.ends_with("songs")
                    || lower.ends_with("song")
                    || lower.ends_with("tracks")
                    || lower.ends_with("track")
                {
                    parse_count_label(part).and_then(|n| usize::try_from(n).ok())
                } else {
                    None
                }
            });
        let best = header_count.unwrap_or(0).max(tracks.len());
        if best > 0 {
            details.total_tracks = Some(best);
        }
    }

    (info, tracks, plays, continuation)
}

// --- High-level InnerTube RPC methods over YtmBridge ---

pub fn search_catalogue(bridge: &YtmBridge, query: &str) -> Result<SearchResults> {
    Ok(search_catalogue_with_plays(bridge, query)?.0)
}

const PUBLIC_YTM_CLIENT_VERSION: &str = "1.20250401.01.00";
// YouTube Music search filter for Videos only.
const YTM_SEARCH_VIDEOS_PARAMS: &str = "EgWKAQIQAWoMEAMQBBAJEAoQBRAV";

fn public_ytm_post(endpoint: &str, mut body: Value) -> Result<Value> {
    if let Some(obj) = body.as_object_mut() {
        obj.insert(
            "context".to_owned(),
            json!({
                "client": {
                    "clientName": "WEB_REMIX",
                    "clientVersion": PUBLIC_YTM_CLIENT_VERSION,
                    "hl": "en",
                    "gl": "US",
                }
            }),
        );
    }
    let client = crate::auth::http_client()?;
    let url = format!("https://music.youtube.com{endpoint}?prettyPrint=false");
    let resp = client
        .post(url)
        .header("Origin", "https://music.youtube.com")
        .header("Referer", "https://music.youtube.com/")
        .header("X-YouTube-Client-Name", "67")
        .header("X-YouTube-Client-Version", PUBLIC_YTM_CLIENT_VERSION)
        .json(&body)
        .send()
        .context("YouTube Music public request failed")?;
    anyhow::ensure!(
        resp.status().is_success(),
        "YouTube Music public request returned {}",
        resp.status()
    );
    resp.json::<Value>()
        .context("Invalid YouTube Music public JSON")
}

pub fn public_search_catalogue(query: &str) -> Result<SearchResults> {
    let response = public_ytm_post("/youtubei/v1/search", json!({ "query": query }))?;
    Ok(parse_search_response_with_plays(&response).0)
}

pub fn search_videos(bridge: &YtmBridge, query: &str) -> Result<SearchResults> {
    let response = bridge.innertube(
        "/youtubei/v1/search",
        json!({ "query": query, "params": YTM_SEARCH_VIDEOS_PARAMS }),
    )?;
    Ok(parse_search_response_with_plays(&response).0)
}

pub fn public_search_videos(query: &str) -> Result<SearchResults> {
    let response = public_ytm_post(
        "/youtubei/v1/search",
        json!({ "query": query, "params": YTM_SEARCH_VIDEOS_PARAMS }),
    )?;
    Ok(parse_search_response_with_plays(&response).0)
}

/// YouTube Music's kind of video: `MUSIC_VIDEO_TYPE_OMV` for an official
/// music video, `_UGC` for a user upload, `_ATV` for a song's audio track.
pub fn public_music_video_type(video_id: &str) -> Option<String> {
    let next = public_next(video_id)?;
    music_video_type_from_next(&next, video_id).map(str::to_owned)
}

/// The public `/next` response for a video, kept for a while: finding a song's
/// music video asks about the same few videos several times over.
fn public_next(video_id: &str) -> Option<std::sync::Arc<Value>> {
    use std::{
        collections::HashMap,
        sync::{Arc, Mutex, OnceLock, PoisonError},
        time::{Duration, Instant},
    };
    const KEEP: Duration = Duration::from_secs(15 * 60);
    const MOST: usize = 64;
    type Kept = HashMap<String, (Instant, Arc<Value>)>;
    static CACHE: OnceLock<Mutex<Kept>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    if let Some((at, next)) = cache
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(video_id)
        && at.elapsed() < KEEP
    {
        return Some(next.clone());
    }
    let next = Arc::new(public_ytm_post("/youtubei/v1/next", json!({ "videoId": video_id })).ok()?);
    let mut cache = cache.lock().unwrap_or_else(PoisonError::into_inner);
    cache.retain(|_, (at, _)| at.elapsed() < KEEP);
    if cache.len() >= MOST
        && let Some(oldest) = cache
            .iter()
            .min_by_key(|(_, (at, _))| *at)
            .map(|(id, _)| id.clone())
    {
        cache.remove(&oldest);
    }
    cache.insert(video_id.to_owned(), (Instant::now(), next.clone()));
    Some(next)
}

/// The song as YouTube Music's public English page names it. The signed-in page
/// translates names, and joins several artists with the word for "and". An
/// upload has no artists here, only its uploader.
pub(crate) fn public_english_track(video_id: &str) -> Option<Track> {
    english_track_from_next(&*public_next(video_id)?, video_id)
}

fn english_track_from_next(next: &Value, video_id: &str) -> Option<Track> {
    let item = next
        .pointer(
            "/contents/singleColumnMusicWatchNextResultsRenderer/tabbedRenderer/watchNextTabbedResultsRenderer/tabs/0/tabRenderer/content/musicQueueRenderer/content/playlistPanelRenderer/contents",
        )?
        .as_array()?
        .iter()
        .filter_map(|item| {
            item.get("playlistPanelVideoRenderer").or_else(|| {
                item.pointer("/playlistPanelVideoWrapperRenderer/primaryRenderer/playlistPanelVideoRenderer")
            })
        })
        .find(|item| item.get("videoId").and_then(Value::as_str) == Some(video_id))?;
    let kind = item
        .pointer("/navigationEndpoint/watchEndpoint/watchEndpointMusicSupportedConfigs/watchEndpointMusicConfig/musicVideoType")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let byline = item.pointer("/longBylineText/runs")?.as_array()?;
    let text = |run: &Value| run["text"].as_str().unwrap_or_default().trim().to_owned();
    let mut artists = Vec::new();
    let mut album = None;
    let mut past_artists = false;
    for (index, run) in byline.iter().enumerate() {
        let name = text(run);
        let link = run.get("navigationEndpoint");
        let page = link.and_then(browse_page_type);
        let id = link.and_then(browse_id).map(str::to_owned);
        past_artists |= name == "•";
        if page == Some("MUSIC_PAGE_TYPE_ALBUM") {
            album = id.map(|id| YtmAlbumRef { id, text: name });
        } else if !past_artists
            && !name.is_empty()
            && (page == Some("MUSIC_PAGE_TYPE_ARTIST")
                || (page.is_none() && index % 2 == 0 && kind == "MUSIC_VIDEO_TYPE_ATV"))
        {
            artists.push(YtmArtistRef { id, name });
        }
    }
    let mut track = queue_item_to_track(&YtmQueueItem {
        video_id: video_id.to_owned(),
        title: text_runs(&item["title"]),
        artists,
        album,
        duration: text_runs(&item["lengthText"]),
        ..Default::default()
    });
    track.ytm_video_type = Some(super::YtmVideoType::from_ytm_str(kind));
    (!track.name.is_empty()).then_some(track)
}

fn music_video_type_from_next<'a>(next: &'a Value, video_id: &str) -> Option<&'a str> {
    let contents = next
        .pointer(
            "/contents/singleColumnMusicWatchNextResultsRenderer/tabbedRenderer/watchNextTabbedResultsRenderer/tabs/0/tabRenderer/content/musicQueueRenderer/content/playlistPanelRenderer/contents",
        )?
        .as_array()?;
    contents.iter().find_map(|item| {
        let renderer = item
            .get("playlistPanelVideoRenderer")
            .or_else(|| item.pointer("/playlistPanelVideoWrapperRenderer/primaryRenderer/playlistPanelVideoRenderer"))?;
        if renderer.get("videoId").and_then(Value::as_str) != Some(video_id) {
            return None;
        }
        renderer
            .pointer("/navigationEndpoint/watchEndpoint/watchEndpointMusicSupportedConfigs/watchEndpointMusicConfig/musicVideoType")
            .and_then(Value::as_str)
    })
}

pub(crate) fn require_audio_for_submission(bridge: &YtmBridge, video_id: &str) -> Result<()> {
    use super::YtmVideoType;

    let live_type = bridge
        .snapshot()
        .video
        .filter(|details| details.video_id == video_id)
        .map_or(YtmVideoType::Unknown, |details| details.video_type);
    if live_type != YtmVideoType::Unknown {
        return check_submission_type(live_type);
    }

    let kind = bridge
        .innertube("/youtubei/v1/next", json!({ "videoId": video_id }))
        .ok()
        .and_then(|next| {
            music_video_type_from_next(&next, video_id).map(YtmVideoType::from_ytm_str)
        })
        .filter(|kind| *kind != YtmVideoType::Unknown)
        .or_else(|| {
            public_music_video_type(video_id)
                .as_deref()
                .map(YtmVideoType::from_ytm_str)
        });
    check_submission_type(kind.unwrap_or_default())
}

fn check_submission_type(kind: super::YtmVideoType) -> Result<()> {
    use super::YtmVideoType;

    match kind {
        YtmVideoType::MusicAudio => Ok(()),
        YtmVideoType::Unknown => {
            anyhow::bail!(
                "Couldn't verify this YouTube Music track. Play the Song version and try again."
            )
        }
        _ => anyhow::bail!("Switch to the Song version in YouTube Music to submit this sync."),
    }
}

/// Whether YouTube Music has this video as a music video (official or
/// user-uploaded) rather than a song's audio track.
pub fn public_is_music_video(video_id: &str) -> Option<bool> {
    public_music_video_type(video_id)
        .map(|kind| kind == "MUSIC_VIDEO_TYPE_OMV" || kind == "MUSIC_VIDEO_TYPE_UGC")
}

pub fn public_music_video_counterpart(video_id: &str) -> Option<String> {
    let next = public_next(video_id)?;
    let contents = next
        .pointer(
            "/contents/singleColumnMusicWatchNextResultsRenderer/tabbedRenderer/watchNextTabbedResultsRenderer/tabs/0/tabRenderer/content/musicQueueRenderer/content/playlistPanelRenderer/contents",
        )?
        .as_array()?;
    for item in contents {
        let Some(wrapper) = item.get("playlistPanelVideoWrapperRenderer") else {
            continue;
        };
        let primary = wrapper
            .pointer("/primaryRenderer/playlistPanelVideoRenderer/videoId")
            .and_then(Value::as_str);
        if primary != Some(video_id) {
            continue;
        }
        if let Some(counterparts) = wrapper.get("counterpart").and_then(Value::as_array) {
            for entry in counterparts {
                if let Some(alt) = entry
                    .pointer("/counterpartRenderer/playlistPanelVideoRenderer/videoId")
                    .and_then(Value::as_str)
                    && alt != video_id
                {
                    return Some(alt.to_owned());
                }
            }
        }
    }
    None
}

pub fn search_catalogue_with_plays(
    bridge: &YtmBridge,
    query: &str,
) -> Result<(SearchResults, std::collections::HashMap<String, u64>)> {
    let public = std::thread::spawn({
        let query = query.to_owned();
        move || public_ytm_post("/youtubei/v1/search", json!({ "query": query }))
    });
    let response = bridge.innertube("/youtubei/v1/search", json!({ "query": query }))?;
    let (mut results, mut plays) = parse_search_response_with_plays(&response);
    // Signed-in search sometimes leaves out the top result card's song that
    // the public search leads with, so songs only it found are added.
    if let Ok(Ok(public)) = public.join() {
        let (extra, extra_plays) = parse_search_response_with_plays(&public);
        for track in extra.tracks {
            if !results.tracks.iter().any(|t| t.uri == track.uri) {
                if let Some(count) = extra_plays.get(&track.uri) {
                    plays.insert(track.uri.clone(), *count);
                }
                results.tracks.push(track);
            }
        }
    }
    Ok((results, plays))
}

pub fn search_suggestions(bridge: &YtmBridge, query: &str) -> Result<crate::search::Suggestions> {
    let response = bridge.innertube(
        "/youtubei/v1/music/get_search_suggestions",
        json!({ "input": query }),
    )?;
    Ok(parse_search_suggestions(&response))
}

pub fn library_playlists(bridge: &YtmBridge) -> Result<Vec<Playlist>> {
    let response = bridge.innertube(
        "/youtubei/v1/browse",
        json!({ "browseId": "FEmusic_liked_playlists" }),
    )?;
    let mut playlists = parse_library_playlists(&response)?;
    if podcasts()
        && let Ok(shows) = bridge
            .innertube(
                "/youtubei/v1/browse",
                json!({ "browseId": "FEmusic_library_non_music_audio_list" }),
            )
            .and_then(|page| parse_library_playlists(&page))
    {
        for show in shows {
            if !playlists.iter().any(|playlist| playlist.id == show.id) {
                playlists.push(show);
            }
        }
    }
    Ok(playlists)
}

pub fn liked_tracks(bridge: &YtmBridge) -> Result<Vec<Track>> {
    let (_, tracks) = browse_playlist_all(bridge, "liked", "FEmusic_liked_videos")?;
    Ok(tracks)
}

pub fn playlist_tracks(
    bridge: &YtmBridge,
    raw_playlist_id: &str,
) -> Result<(BrowseInfo, Vec<Track>)> {
    let browse_id = if raw_playlist_id.starts_with("VL") || raw_playlist_id.starts_with("FE") {
        raw_playlist_id.to_owned()
    } else {
        format!("VL{raw_playlist_id}")
    };
    let key = format!(
        "playlist:{}",
        ytm_entity_id(normalize_playlist_id(raw_playlist_id))
    );
    browse_playlist_all(bridge, &key, &browse_id)
}

/// Streams a YouTube Music playlist or Liked Songs list page-by-page (100 songs per batch,
/// up to ~10,000 songs) so huge playlists render immediately on page 1 and keep appending cleanly.
/// Returning `false` from `on_batch` stops further continuation requests (e.g. user navigated away).
pub fn browse_playlist_streaming<F>(
    bridge: &YtmBridge,
    raw_playlist_id: &str,
    on_batch: F,
) -> Result<()>
where
    F: FnMut(Option<BrowseInfo>, Vec<Track>, std::collections::HashMap<String, u64>, bool) -> bool,
{
    let browse_id = if raw_playlist_id.starts_with("VL") || raw_playlist_id.starts_with("FE") {
        raw_playlist_id.to_owned()
    } else {
        format!("VL{raw_playlist_id}")
    };
    let key = format!(
        "playlist:{}",
        ytm_entity_id(normalize_playlist_id(raw_playlist_id))
    );
    browse_playlist_streaming_by_id(bridge, &key, &browse_id, on_batch)
}

/// Streams YouTube Music Liked Songs (`FEmusic_liked_videos`) page-by-page.
pub fn browse_liked_streaming<F>(bridge: &YtmBridge, on_batch: F) -> Result<()>
where
    F: FnMut(Option<BrowseInfo>, Vec<Track>, std::collections::HashMap<String, u64>, bool) -> bool,
{
    browse_playlist_streaming_by_id(bridge, "liked", "FEmusic_liked_videos", on_batch)
}

fn browse_playlist_streaming_by_id<F>(
    bridge: &YtmBridge,
    key: &str,
    browse_id: &str,
    mut on_batch: F,
) -> Result<()>
where
    F: FnMut(Option<BrowseInfo>, Vec<Track>, std::collections::HashMap<String, u64>, bool) -> bool,
{
    let first = bridge
        .innertube("/youtubei/v1/browse", json!({ "browseId": browse_id }))
        .context("Failed to load YouTube Music playlist")?;
    let (mut info, tracks, plays, mut next) = parse_playlist_page_with_plays(key, &first);
    // A podcast opened as a playlist lists every episode with its length, but
    // comes without the show's name and cover.
    if info.title.is_empty()
        && let Some(raw) = browse_id.strip_prefix("VL")
        && let Ok(show) = bridge.innertube(
            "/youtubei/v1/browse",
            json!({ "browseId": format!("MPSP{raw}") }),
        )
    {
        info = parse_playlist_page_with_plays(key, &show).0;
    }
    if !on_batch(Some(info), tracks, plays, next.is_some()) {
        return Ok(());
    }
    for _ in 0..MAX_CONTINUATION_PAGES {
        let Some(token) = next.take() else {
            break;
        };
        let Ok(page) = bridge.innertube("/youtubei/v1/browse", json!({ "continuation": token }))
        else {
            let _ = on_batch(None, Vec::new(), std::collections::HashMap::new(), false);
            break;
        };
        let (_, more_tracks, more_plays, more_token) = parse_playlist_page_with_plays(key, &page);
        if more_tracks.is_empty() {
            let _ = on_batch(None, Vec::new(), std::collections::HashMap::new(), false);
            break;
        }
        next = more_token;
        if !on_batch(None, more_tracks, more_plays, next.is_some()) {
            break;
        }
    }
    Ok(())
}

fn browse_playlist_all(
    bridge: &YtmBridge,
    key: &str,
    browse_id: &str,
) -> Result<(BrowseInfo, Vec<Track>)> {
    let first = bridge
        .innertube("/youtubei/v1/browse", json!({ "browseId": browse_id }))
        .context("Failed to load YouTube Music playlist")?;
    let (mut info, mut tracks, mut next) = parse_playlist_page(key, &first);
    for _ in 0..MAX_CONTINUATION_PAGES {
        let Some(token) = next.take() else {
            break;
        };
        let Ok(page) = bridge.innertube("/youtubei/v1/browse", json!({ "continuation": token }))
        else {
            break;
        };
        let (_, more_tracks, more_token) = parse_playlist_page(key, &page);
        if more_tracks.is_empty() {
            break;
        }
        tracks.extend(more_tracks);
        next = more_token;
    }
    if let Some(details) = info.playlist.as_mut() {
        details.total_tracks = Some(tracks.len());
    }
    Ok((info, tracks))
}

pub fn set_like_status(bridge: &YtmBridge, video_id: &str, saved: bool) -> Result<()> {
    rate_video(bridge, video_id, if saved { "LIKE" } else { "INDIFFERENT" })
}

/// Dislikes a song, so YouTube Music recommends it less, or takes that back.
pub fn set_disliked(bridge: &YtmBridge, video_id: &str, disliked: bool) -> Result<()> {
    let status = if disliked { "DISLIKE" } else { "INDIFFERENT" };
    rate_video(bridge, video_id, status)
}

fn rate_video(bridge: &YtmBridge, video_id: &str, status: &str) -> Result<()> {
    bridge.rpc(
        "setLikeStatus",
        json!({
            "videoId": video_id,
            "status": status,
        }),
        crate::providers::ytm::bridge::DEFAULT_RPC_TIMEOUT,
    )?;
    Ok(())
}

/// Saves or removes a YouTube Music playlist in the user's library.
pub fn set_playlist_saved(bridge: &YtmBridge, raw_playlist_id: &str, saved: bool) -> Result<()> {
    let raw = normalize_playlist_id(raw_playlist_id);
    let endpoint = if saved {
        "/youtubei/v1/like/like"
    } else {
        "/youtubei/v1/like/removelike"
    };
    bridge.innertube(endpoint, json!({ "target": { "playlistId": raw } }))?;
    Ok(())
}

/// Deletes an owned YouTube Music playlist, falling back to unsaving if it is a saved
/// third-party playlist.
pub fn delete_or_unsave_playlist(bridge: &YtmBridge, raw_playlist_id: &str) -> Result<bool> {
    let raw = normalize_playlist_id(raw_playlist_id);
    if bridge
        .innertube("/youtubei/v1/playlist/delete", json!({ "playlistId": raw }))
        .is_ok()
    {
        return Ok(true);
    }
    set_playlist_saved(bridge, raw, false)?;
    Ok(false)
}

/// Creates a private YouTube Music playlist and returns its raw playlist ID.
pub fn create_playlist(bridge: &YtmBridge, title: &str, video_ids: &[String]) -> Result<String> {
    let mut body = json!({
        "title": title.trim(),
        "privacyStatus": "PRIVATE",
    });
    if !video_ids.is_empty() {
        body["videoIds"] = json!(video_ids);
    }
    let resp = bridge
        .innertube("/youtubei/v1/playlist/create", body)
        .context("Failed to create YouTube Music playlist")?;
    let id = resp
        .get("playlistId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .context("YouTube Music did not return a playlist ID")?;
    Ok(id)
}

/// Appends one or more video IDs to an existing YouTube Music playlist.
pub fn add_playlist_videos(
    bridge: &YtmBridge,
    raw_playlist_id: &str,
    video_ids: &[String],
) -> Result<()> {
    if video_ids.is_empty() {
        return Ok(());
    }
    let raw = normalize_playlist_id(raw_playlist_id);
    let actions: Vec<Value> = video_ids
        .iter()
        .map(|vid| {
            json!({
                "action": "ACTION_ADD_VIDEO",
                "addedVideoId": vid,
            })
        })
        .collect();
    bridge
        .innertube(
            "/youtubei/v1/browse/edit_playlist",
            json!({ "playlistId": raw, "actions": actions }),
        )
        .context("Failed to add songs to YouTube Music playlist")?;
    Ok(())
}

/// Finds the `playlistSetVideoId` and next continuation token inside a playlist page/continuation.
fn extract_set_video_id_page(
    value: &Value,
    video_id: &str,
    index_hint: usize,
    base_offset: usize,
) -> (Option<String>, Option<String>, usize) {
    let mut items_slices: Vec<&[Value]> = Vec::new();
    let mut next_token: Option<String> = None;

    if let Some(shelf) = value
        .pointer("/contents/twoColumnBrowseResultsRenderer/secondaryContents/sectionListRenderer/contents/0/musicPlaylistShelfRenderer")
        .or_else(|| value.pointer("/contents/twoColumnBrowseResultsRenderer/secondaryContents/sectionListRenderer/contents/0/musicShelfRenderer"))
        .or_else(|| value.pointer("/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents/0/musicPlaylistShelfRenderer"))
        .or_else(|| value.pointer("/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents/0/musicShelfRenderer"))
        .or_else(|| value.pointer("/continuationContents/musicPlaylistShelfContinuation"))
        .or_else(|| value.pointer("/continuationContents/musicShelfContinuation"))
    {
        next_token = find_continuation_token(shelf);
        if let Some(contents) = shelf.get("contents").and_then(Value::as_array) {
            if next_token.is_none() {
                next_token = find_item_continuation_token(contents);
            }
            items_slices.push(contents.as_slice());
        }
    }
    if let Some(actions) = value
        .get("onResponseReceivedActions")
        .and_then(Value::as_array)
    {
        for action in actions {
            if let Some(items) = action
                .pointer("/appendContinuationItemsAction/continuationItems")
                .and_then(Value::as_array)
            {
                if next_token.is_none() {
                    next_token = find_item_continuation_token(items);
                }
                items_slices.push(items.as_slice());
            }
        }
    }

    let mut fallback = None;
    let mut seen = 0usize;
    for slice in items_slices {
        for entry in slice {
            let Some(item) = entry.get("musicResponsiveListItemRenderer") else {
                continue;
            };
            let idx = base_offset + seen;
            seen += 1;
            let vid = extract_video_id_from_list_item(item);
            if vid.as_deref() != Some(video_id) {
                continue;
            }
            let set_id = item
                .pointer("/playlistItemData/playlistSetVideoId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
            if idx == index_hint && set_id.is_some() {
                return (set_id, None, seen);
            }
            if fallback.is_none() {
                fallback = set_id;
            }
        }
    }
    (fallback, next_token, seen)
}

/// Removes one track from an owned YouTube Music playlist (scanning continuation pages if needed).
pub fn remove_playlist_video(
    bridge: &YtmBridge,
    raw_playlist_id: &str,
    video_id: &str,
    index_hint: usize,
) -> Result<()> {
    let raw = normalize_playlist_id(raw_playlist_id);
    let browse_id = if raw.starts_with("VL") || raw.starts_with("FE") {
        raw.to_owned()
    } else {
        format!("VL{raw}")
    };
    let first = bridge
        .innertube("/youtubei/v1/browse", json!({ "browseId": browse_id }))
        .context("Failed to inspect YouTube Music playlist")?;
    let (mut found, mut next, mut offset) =
        extract_set_video_id_page(&first, video_id, index_hint, 0);
    if found.is_none() || index_hint >= offset {
        for _ in 0..MAX_CONTINUATION_PAGES {
            let Some(token) = next.take() else {
                break;
            };
            let Ok(page) =
                bridge.innertube("/youtubei/v1/browse", json!({ "continuation": token }))
            else {
                break;
            };
            let (page_found, page_next, count) =
                extract_set_video_id_page(&page, video_id, index_hint, offset);
            if page_found.is_some() {
                found = page_found;
                if index_hint >= offset && index_hint < offset + count {
                    break;
                }
            }
            if count == 0 {
                break;
            }
            offset += count;
            next = page_next;
        }
    }
    let set_video_id =
        found.context("Could not find that song inside the YouTube Music playlist")?;
    bridge
        .innertube(
            "/youtubei/v1/browse/edit_playlist",
            json!({
                "playlistId": raw,
                "actions": [{
                    "action": "ACTION_REMOVE_VIDEO",
                    "videoId": video_id,
                    "setVideoId": set_video_id,
                }],
            }),
        )
        .context("Failed to remove song from YouTube Music playlist")?;
    Ok(())
}

/// The songs on one playlist page, as (videoId, setVideoId), and the token for
/// the next page. Rows the song list skips are skipped here too, so an index
/// means the same song in both.
fn playlist_page_entries(value: &Value) -> (Vec<(String, Option<String>)>, Option<String>) {
    let shelf = [
        "/contents/twoColumnBrowseResultsRenderer/secondaryContents/sectionListRenderer/contents/0",
        "/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents/0",
    ]
    .iter()
    .filter_map(|path| value.pointer(path))
    .find_map(|section| {
        section
            .get("musicPlaylistShelfRenderer")
            .or_else(|| section.get("musicShelfRenderer"))
    })
    .or_else(|| value.pointer("/continuationContents/musicPlaylistShelfContinuation"))
    .or_else(|| value.pointer("/continuationContents/musicShelfContinuation"));
    let mut next = shelf.and_then(find_continuation_token);
    let appended = value
        .get("onResponseReceivedActions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|action| action.pointer("/appendContinuationItemsAction/continuationItems"));
    let mut songs = Vec::new();
    for rows in shelf
        .and_then(|shelf| shelf.get("contents"))
        .into_iter()
        .chain(appended)
        .filter_map(Value::as_array)
    {
        if next.is_none() {
            next = find_item_continuation_token(rows);
        }
        for item in rows
            .iter()
            .filter_map(|row| row.get("musicResponsiveListItemRenderer"))
        {
            let Some(track) = parse_list_item_track(item) else {
                continue;
            };
            let Some(video_id) = crate::providers::strip_ytm_track_uri(&track.uri) else {
                continue;
            };
            let set_id = item
                .pointer("/playlistItemData/playlistSetVideoId")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty());
            songs.push((video_id.to_owned(), set_id.map(str::to_owned)));
        }
    }
    (songs, next)
}

/// Moves one song of an owned playlist from index `from` to index `to`.
pub fn move_playlist_video(
    bridge: &YtmBridge,
    raw_playlist_id: &str,
    video_id: &str,
    from: usize,
    to: usize,
) -> Result<()> {
    let raw = normalize_playlist_id(raw_playlist_id);
    let first = bridge
        .innertube(
            "/youtubei/v1/browse",
            json!({ "browseId": format!("VL{raw}") }),
        )
        .context("Failed to inspect YouTube Music playlist")?;
    let (mut songs, mut next) = playlist_page_entries(&first);
    // One song past both places names what the moved song goes before.
    for _ in 0..MAX_CONTINUATION_PAGES {
        if songs.len() > from.max(to) + 1 {
            break;
        }
        let Some(token) = next.take() else {
            break;
        };
        let page = bridge
            .innertube("/youtubei/v1/browse", json!({ "continuation": token }))
            .context("Failed to read the rest of the YouTube Music playlist")?;
        let (more, token) = playlist_page_entries(&page);
        if more.is_empty() {
            break;
        }
        songs.extend(more);
        next = token;
    }
    let action = move_action(songs, video_id, from, to)?;
    bridge
        .innertube(
            "/youtubei/v1/browse/edit_playlist",
            json!({ "playlistId": raw, "actions": [action] }),
        )
        .context("Failed to move the song in the YouTube Music playlist")?;
    Ok(())
}

/// The playlist edit that moves a song. Without a successor YouTube Music
/// moves it to the end.
fn move_action(
    mut songs: Vec<(String, Option<String>)>,
    video_id: &str,
    from: usize,
    to: usize,
) -> Result<Value> {
    ensure!(
        songs.get(from).is_some_and(|(id, _)| id == video_id) && to < songs.len(),
        "The playlist has changed. Open it again, then move the song"
    );
    let (_, moved) = songs.remove(from);
    let moved = moved.context("YouTube Music does not let this playlist be reordered")?;
    let mut action = json!({ "action": "ACTION_MOVE_VIDEO_BEFORE", "setVideoId": moved });
    if let Some((_, successor)) = songs.get(to) {
        action["movedSetVideoIdSuccessor"] = json!(
            successor
                .as_ref()
                .context("YouTube Music does not let this playlist be reordered")?
        );
    }
    Ok(action)
}

/// Renames or updates the description of an owned YouTube Music playlist.
pub fn edit_playlist_metadata(
    bridge: &YtmBridge,
    raw_playlist_id: &str,
    name: &str,
    description: &str,
) -> Result<()> {
    let raw = normalize_playlist_id(raw_playlist_id);
    bridge
        .innertube(
            "/youtubei/v1/browse/edit_playlist",
            json!({
                "playlistId": raw,
                "actions": [
                    { "action": "ACTION_SET_PLAYLIST_NAME", "playlistName": name.trim() },
                    { "action": "ACTION_SET_PLAYLIST_DESCRIPTION", "playlistDescription": description.trim() },
                ],
            }),
        )
        .context("Failed to update YouTube Music playlist details")?;
    Ok(())
}

/// Extracts the real subscription target `(channelIds, optional params)` from an artist
/// browse page's `subscribeButtonRenderer`, avoiding auto-generated `- Topic` browseIds when
/// the artist has an Official Artist Channel.
pub fn parse_subscribe_target(
    artist_page: &Value,
    subscribe: bool,
) -> Option<(Vec<String>, Option<String>)> {
    let header = artist_page
        .pointer("/header/musicImmersiveHeaderRenderer")
        .or_else(|| artist_page.pointer("/header/musicVisualHeaderRenderer"))?;
    let sb = header.pointer("/subscriptionButton/subscribeButtonRenderer")?;

    let endpoint = if subscribe {
        sb.get("onSubscribeEndpoints")
            .and_then(Value::as_array)
            .and_then(|eps| eps.iter().find_map(|ep| ep.get("subscribeEndpoint")))
    } else {
        sb.get("onUnsubscribeEndpoints")
            .and_then(Value::as_array)
            .and_then(|eps| {
                eps.iter().find_map(|ep| {
                    ep.get("unsubscribeEndpoint").or_else(|| {
                        ep.pointer("/signalServiceEndpoint/actions")
                            .and_then(Value::as_array)
                            .and_then(|actions| {
                                actions.iter().find_map(|act| {
                                    act.pointer(
                                        "/openPopupAction/popup/confirmDialogRenderer/confirmButton/buttonRenderer/serviceEndpoint/unsubscribeEndpoint",
                                    )
                                })
                            })
                    })
                })
            })
    };

    if let Some(ep) = endpoint {
        let ids: Vec<String> = ep
            .get("channelIds")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        if !ids.is_empty() {
            let params = ep
                .get("params")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
            return Some((ids, params));
        }
    }

    let channel_id = sb
        .get("channelId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())?;
    Some((vec![channel_id.to_owned()], None))
}

/// Extracts whether the user is currently subscribed to an artist page (`subscribeButtonRenderer.subscribed`).
pub fn parse_artist_subscribed(artist_page: &Value) -> Option<bool> {
    let header = artist_page
        .pointer("/header/musicImmersiveHeaderRenderer")
        .or_else(|| artist_page.pointer("/header/musicVisualHeaderRenderer"))?;
    header
        .pointer("/subscriptionButton/subscribeButtonRenderer/subscribed")
        .and_then(Value::as_bool)
}

/// Subscribes to or unsubscribes from a YouTube Music artist channel, resolving the artist's
/// real Official Artist Channel ID from their browse page instead of subscribing to a `- Topic` ID.
pub fn set_channel_subscription(
    bridge: &YtmBridge,
    raw_channel_id: &str,
    subscribe: bool,
) -> Result<()> {
    let (channel_ids, params) = bridge
        .innertube("/youtubei/v1/browse", json!({ "browseId": raw_channel_id }))
        .ok()
        .and_then(|page| parse_subscribe_target(&page, subscribe))
        .unwrap_or_else(|| (vec![raw_channel_id.to_owned()], None));

    let endpoint = if subscribe {
        "/youtubei/v1/subscription/subscribe"
    } else {
        "/youtubei/v1/subscription/unsubscribe"
    };
    let mut body = json!({ "channelIds": channel_ids });
    if let Some(params) = params {
        body["params"] = json!(params);
    }
    bridge
        .innertube(endpoint, body)
        .context("Failed to update YouTube Music artist subscription")?;
    Ok(())
}

/// Extracts an ISO release date (`YYYY-MM-DD` or `YYYY`) from a YouTube Music track description
/// (`Released on: YYYY-MM-DD`) or `publishDate`.
pub fn parse_release_date(description: &str, publish_date: Option<&str>) -> Option<String> {
    for line in description.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed
            .strip_prefix("Released on:")
            .or_else(|| trimmed.strip_prefix("released on:"))
        {
            let date = rest.trim();
            if date.len() >= 4 && date[..4].bytes().all(|b| b.is_ascii_digit()) {
                return Some(date.chars().take(10).collect());
            }
        }
    }
    if let Some(pub_date) = publish_date {
        let trimmed = pub_date.trim();
        if trimmed.len() >= 4 && trimmed[..4].bytes().all(|b| b.is_ascii_digit()) {
            return Some(trimmed.chars().take(10).collect());
        }
    }
    None
}

/// Parses YouTube Music `"Provided to YouTube by ..."` track description metadata into
/// Lyssna's `TrackCredits` format for the Credits dialog.
pub fn parse_track_credits(meta: &Value) -> crate::catalogue::TrackCredits {
    let name = meta
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_owned();
    let author = meta
        .get("author")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .trim_end_matches(" - Topic")
        .trim()
        .to_owned();
    let channel_id = meta
        .get("channelId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let description = meta
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or_default();

    let mut performed: Vec<(String, Vec<String>, Option<String>)> = Vec::new();
    let mut written: Vec<(String, Vec<String>, Option<String>)> = Vec::new();
    let mut produced: Vec<(String, Vec<String>, Option<String>)> = Vec::new();
    let mut other: Vec<(String, Vec<String>, Option<String>)> = Vec::new();
    let mut sources: Vec<String> = Vec::new();

    let push_credit = |list: &mut Vec<(String, Vec<String>, Option<String>)>,
                       person: &str,
                       role: &str,
                       uri: Option<String>| {
        let person = person.trim();
        if person.is_empty() {
            return;
        }
        if let Some(existing) = list
            .iter_mut()
            .find(|(n, _, _)| n.eq_ignore_ascii_case(person))
        {
            if !existing.1.iter().any(|r| r.eq_ignore_ascii_case(role)) {
                existing.1.push(role.to_owned());
            }
            if existing.2.is_none() && uri.is_some() {
                existing.2 = uri;
            }
        } else {
            list.push((person.to_owned(), vec![role.to_owned()], uri));
        }
    };

    for raw_line in description.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with("Auto-generated by YouTube") {
            continue;
        }
        if let Some(provider) = line.strip_prefix("Provided to YouTube by ") {
            let label = provider.trim();
            if !label.is_empty() && !sources.iter().any(|s| s == label) {
                sources.push(label.to_owned());
            }
            continue;
        }
        if line.starts_with('℗') || line.starts_with('©') {
            if !sources.iter().any(|s| s == line) {
                sources.push(line.to_owned());
            }
            continue;
        }
        if let Some((role_raw, person_raw)) = line.split_once(':') {
            let role = role_raw.trim();
            let person = person_raw.trim();
            if role.is_empty()
                || person.is_empty()
                || role.len() > 48
                || person.len() > 160
                || role.contains("http")
                || person.contains("http")
            {
                continue;
            }
            let lower = role.to_ascii_lowercase();
            if lower == "released on" || lower == "auto-generated" {
                continue;
            }
            if lower.contains("publisher") || lower.contains("label") {
                if !sources.iter().any(|s| s == person) {
                    sources.push(person.to_owned());
                }
            } else if lower.contains("composer")
                || lower.contains("lyricist")
                || lower.contains("writer")
                || lower.contains("author")
            {
                push_credit(&mut written, person, role, None);
            } else if lower.contains("producer") {
                push_credit(&mut produced, person, role, None);
            } else if lower.contains("artist")
                || lower.contains("vocal")
                || lower.contains("performer")
                || lower.contains("guitar")
                || lower.contains("bass")
                || lower.contains("drum")
                || lower.contains("piano")
                || lower.contains("synth")
                || lower.contains("keyboard")
            {
                let uri = if !author.is_empty() && person.eq_ignore_ascii_case(&author) {
                    channel_id.map(|cid| format!("ytm:artist:{cid}"))
                } else {
                    None
                };
                push_credit(&mut performed, person, role, uri);
            } else if lower.contains("engineer")
                || lower.contains("mix")
                || lower.contains("master")
                || lower.contains("arranger")
                || lower.contains("programming")
                || lower.contains("director")
            {
                push_credit(&mut other, person, role, None);
            }
        }
    }

    if performed.is_empty() && !author.is_empty() {
        let uri = channel_id.map(|cid| format!("ytm:artist:{cid}"));
        push_credit(&mut performed, &author, "Main Artist", uri);
    }
    if sources.is_empty() {
        sources.push("YouTube Music".into());
    }

    let to_group = |group_name: &str,
                    list: Vec<(String, Vec<String>, Option<String>)>|
     -> Option<crate::catalogue::CreditGroup> {
        if list.is_empty() {
            return None;
        }
        Some(crate::catalogue::CreditGroup {
            name: group_name.to_owned(),
            credits: list
                .into_iter()
                .map(|(name, roles, uri)| crate::catalogue::Credit { name, roles, uri })
                .collect(),
        })
    };

    let mut groups = Vec::new();
    if let Some(g) = to_group("Performed by", performed) {
        groups.push(g);
    }
    if let Some(g) = to_group("Written by", written) {
        groups.push(g);
    }
    if let Some(g) = to_group("Produced by", produced) {
        groups.push(g);
    }
    if let Some(g) = to_group("Engineered & Mixed by", other) {
        groups.push(g);
    }

    crate::catalogue::TrackCredits {
        name,
        groups,
        sources,
    }
}

pub fn track_credits(bridge: &YtmBridge, video_id: &str) -> Result<crate::catalogue::TrackCredits> {
    let meta = bridge.rpc(
        "getTrackMeta",
        json!({ "videoId": video_id }),
        crate::providers::ytm::bridge::DEFAULT_RPC_TIMEOUT,
    )?;
    Ok(parse_track_credits(&meta))
}

pub fn track_release_date(bridge: &YtmBridge, video_id: &str) -> Result<Option<String>> {
    let meta = bridge.rpc(
        "getTrackMeta",
        json!({ "videoId": video_id }),
        crate::providers::ytm::bridge::DEFAULT_RPC_TIMEOUT,
    )?;
    let desc = meta
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let pub_date = meta.get("publishDate").and_then(Value::as_str);
    Ok(parse_release_date(desc, pub_date))
}

/// Resolves a YouTube Music track's album (`MPREb_...`) via `/youtubei/v1/next` queue metadata,
/// returning `Ok(None)` cleanly for standalone music videos / UGC uploads without an album.
pub fn resolve_track_album(bridge: &YtmBridge, video_id: &str) -> Result<Option<Album>> {
    let resp = bridge.innertube("/youtubei/v1/next", json!({ "videoId": video_id }))?;
    let tabs = resp
        .pointer("/contents/singleColumnMusicWatchNextResultsRenderer/tabbedRenderer/watchNextTabbedResultsRenderer/tabs")
        .and_then(Value::as_array);
    let Some(tabs) = tabs else {
        return Ok(None);
    };
    for tab in tabs {
        let Some(items) = tab
            .pointer(
                "/tabRenderer/content/musicQueueRenderer/content/playlistPanelRenderer/contents",
            )
            .and_then(Value::as_array)
        else {
            continue;
        };
        for entry in items {
            let renderer = entry.get("playlistPanelVideoRenderer").or_else(|| {
                entry.pointer(
                    "/playlistPanelVideoWrapperRenderer/primaryRenderer/playlistPanelVideoRenderer",
                )
            });
            let Some(r) = renderer else {
                continue;
            };
            if r.get("videoId").and_then(Value::as_str) != Some(video_id) {
                continue;
            }
            if let Some(runs) = r.pointer("/longBylineText/runs").and_then(Value::as_array) {
                for run in runs {
                    if let Some(nav) = run.get("navigationEndpoint")
                        && browse_page_type(nav) == Some("MUSIC_PAGE_TYPE_ALBUM")
                        && let Some(bid) = browse_id(nav)
                    {
                        let name = run
                            .get("text")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .trim()
                            .to_owned();
                        return Ok(Some(Album {
                            id: Some(ytm_entity_id(bid)),
                            uri: format!("ytm:album:{bid}"),
                            name,
                            images: thumbnails(&r["thumbnail"]),
                            provider: Some(ProviderId::YouTubeMusic),
                            ..Default::default()
                        }));
                    }
                }
            }
        }
    }
    Ok(None)
}

/// Resolves a list of Lyssna tracks from any provider into YouTube Music video IDs,
/// automatically searching YouTube Music for non-YTM tracks (e.g. Spotify or local tracks).
pub fn resolve_tracks_to_ytm_video_ids(bridge: &YtmBridge, tracks: &[Track]) -> Vec<String> {
    let mut out = Vec::with_capacity(tracks.len());
    for track in tracks {
        if let Some(vid) = crate::providers::strip_ytm_track_uri(&track.uri) {
            out.push(vid.to_owned());
            continue;
        }
        let artist = track
            .artists
            .first()
            .map(|a| a.name.as_str())
            .unwrap_or_default();
        let query = format!("{} {artist}", track.name).trim().to_owned();
        if query.is_empty() {
            continue;
        }
        if let Ok(found) = search_catalogue(bridge, &query)
            && let Some(first) = found.tracks.into_iter().next()
            && let Some(vid) = crate::providers::strip_ytm_track_uri(&first.uri)
        {
            out.push(vid.to_owned());
        }
    }
    out
}

/// Parses YouTube Music's `ANDROID_MUSIC` timed lyrics response (adapted from `ytmdesktop` `extras.ts`),
/// falling back to plain `musicDescriptionShelfRenderer` lyrics when timed lyrics are absent.
pub fn parse_timed_lyrics(value: &Value, duration_ms: u64) -> Result<crate::lyrics::Lyrics> {
    if let Some(data) = value.pointer(
        "/contents/elementRenderer/newElement/type/componentType/model/timedLyricsModel/lyricsData",
    ) && let Some(rows) = data.get("timedLyricsData").and_then(Value::as_array)
    {
        let mut lines = Vec::with_capacity(rows.len());
        for row in rows {
            let text = row
                .get("lyricLine")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim();
            if text.is_empty() {
                continue;
            }
            let start_ms = row
                .pointer("/cueRange/startTimeMilliseconds")
                .and_then(|v| {
                    v.as_str()
                        .and_then(|s| s.parse::<u64>().ok())
                        .or_else(|| v.as_u64())
                })
                .unwrap_or(0);
            let end_ms = row
                .pointer("/cueRange/endTimeMilliseconds")
                .and_then(|v| {
                    v.as_str()
                        .and_then(|s| s.parse::<u64>().ok())
                        .or_else(|| v.as_u64())
                })
                .unwrap_or(duration_ms.max(start_ms + 3_000));
            lines.push(crate::lyrics::Line {
                start_ms,
                end_ms: end_ms.max(start_ms),
                text: text.to_owned(),
                ..Default::default()
            });
        }
        if !lines.is_empty() {
            let source = data
                .get("sourceMessage")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| format!("YouTube Music ({s})"))
                .unwrap_or_else(|| "YouTube Music".to_owned());
            return Ok(crate::lyrics::Lyrics {
                lines,
                source,
                synced: true,
                instrumental: false,
                ..Default::default()
            });
        }
    }

    // Fallback: plain lyrics in `musicDescriptionShelfRenderer` (common for older/UGC tracks).
    if let Some(shelf) = value
        .pointer("/contents/sectionListRenderer/contents/0/musicDescriptionShelfRenderer")
        .or_else(|| value.pointer("/contents/musicDescriptionShelfRenderer"))
    {
        let raw_text = text_runs(&shelf["description"]);
        let lines: Vec<crate::lyrics::Line> = raw_text
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .take(2_000)
            .map(|line| crate::lyrics::Line {
                text: line.chars().take(500).collect(),
                ..Default::default()
            })
            .collect();
        if !lines.is_empty() {
            let footer = text_runs(&shelf["footer"]);
            let source = if footer.is_empty() {
                "YouTube Music".to_owned()
            } else {
                format!("YouTube Music ({footer})")
            };
            return Ok(crate::lyrics::Lyrics {
                lines,
                source,
                synced: false,
                instrumental: false,
                ..Default::default()
            });
        }
    }

    anyhow::bail!("No YouTube Music timed lyrics available")
}

/// Fetches timed (or plain fallback) lyrics for a YouTube Music track via `YtmBridge`.
pub fn fetch_timed_lyrics(
    bridge: &YtmBridge,
    video_id: &str,
    duration_ms: u64,
) -> Result<crate::lyrics::Lyrics> {
    let raw = bridge.rpc(
        "getTimedLyrics",
        json!({ "videoId": video_id }),
        crate::providers::ytm::bridge::DEFAULT_RPC_TIMEOUT,
    )?;
    anyhow::ensure!(
        !raw.is_null(),
        "YouTube Music has no timed lyrics for this track"
    );
    parse_timed_lyrics(&raw, duration_ms)
}

fn parse_two_row_home_item(item: &Value) -> Option<crate::home::HomeItem> {
    let r = item.get("musicTwoRowItemRenderer")?;
    let name = text_runs(&r["title"]);
    if name.is_empty() {
        return None;
    }
    let subtitle = text_runs(&r["subtitle"]);
    let images = thumbnails(&r["thumbnailRenderer"]);
    let nav = &r["navigationEndpoint"];
    if let Some(browse_id) = nav
        .pointer("/browseEndpoint/browseId")
        .and_then(Value::as_str)
    {
        if browse_id.starts_with("MPREb_") {
            let id = ytm_entity_id(browse_id);
            return Some(crate::home::HomeItem {
                uri: format!("ytm:album:{browse_id}"),
                route: format!("album:{id}"),
                name,
                subtitle,
                images,
                kind: "album".into(),
                playable: true,
                format: String::new(),
            });
        }
        if browse_id.starts_with("UC") {
            let id = ytm_entity_id(browse_id);
            return Some(crate::home::HomeItem {
                uri: format!("ytm:artist:{browse_id}"),
                route: format!("artist:{id}"),
                name,
                subtitle,
                images,
                kind: "artist".into(),
                playable: true,
                format: String::new(),
            });
        }
        if is_podcast_show(browse_id) && !podcasts() {
            return None;
        }
        // An episode's own page, which holds its description.
        if let Some(video_id) = browse_id.strip_prefix("MPED") {
            return podcasts().then(|| crate::home::HomeItem {
                uri: ytm_track_uri(video_id),
                route: format!("search:{name}"),
                name,
                subtitle,
                images,
                kind: "track".into(),
                playable: true,
                format: String::new(),
            });
        }
        let norm = normalize_playlist_id(browse_id);
        if !norm.is_empty() {
            let id = ytm_entity_id(norm);
            return Some(crate::home::HomeItem {
                uri: format!("ytm:playlist:{norm}"),
                route: format!("playlist:{id}"),
                name,
                subtitle,
                images,
                kind: "playlist".into(),
                playable: true,
                format: String::new(),
            });
        }
    }
    let watch_ep = nav.get("watchEndpoint").or_else(|| {
        r.pointer(
            "/thumbnailOverlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint",
        )
    });
    if let Some(video_id) = watch_ep
        .and_then(|w| w.get("videoId"))
        .and_then(Value::as_str)
        && !video_id.is_empty()
    {
        let route = r
            .pointer("/subtitle/runs")
            .and_then(Value::as_array)
            .and_then(|runs| {
                runs.iter().find_map(|run| {
                    let bid = run
                        .pointer("/navigationEndpoint/browseEndpoint/browseId")
                        .and_then(Value::as_str)?;
                    if bid.starts_with("MPREb_") {
                        Some(format!("album:{}", ytm_entity_id(bid)))
                    } else if bid.starts_with("UC") {
                        Some(format!("artist:{}", ytm_entity_id(bid)))
                    } else {
                        None
                    }
                })
            })
            .unwrap_or_else(|| format!("search:{name}"));
        return Some(crate::home::HomeItem {
            uri: ytm_track_uri(video_id),
            route,
            name,
            subtitle,
            images,
            kind: "track".into(),
            playable: true,
            format: String::new(),
        });
    }
    let watch_playlist_id = nav
        .pointer("/watchPlaylistEndpoint/playlistId")
        .and_then(Value::as_str)
        .or_else(|| {
            watch_ep
                .and_then(|w| w.get("playlistId"))
                .and_then(Value::as_str)
        })
        .or_else(|| {
            r.pointer(
                "/thumbnailOverlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchPlaylistEndpoint/playlistId",
            )
            .and_then(Value::as_str)
        });
    if let Some(raw_pid) = watch_playlist_id {
        let norm = normalize_playlist_id(raw_pid);
        if !norm.is_empty() && crate::providers::is_valid_ytm_entity_id(norm) {
            let id = ytm_entity_id(norm);
            return Some(crate::home::HomeItem {
                uri: format!("ytm:playlist:{norm}"),
                route: format!("playlist:{id}"),
                name,
                subtitle,
                images,
                kind: "playlist".into(),
                playable: true,
                format: String::new(),
            });
        }
    }
    None
}

fn parse_two_row_album(item: &Value) -> Option<Album> {
    let r = item.get("musicTwoRowItemRenderer")?;
    let browse_id = r
        .pointer("/navigationEndpoint/browseEndpoint/browseId")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())?;
    let name = text_runs(&r["title"]);
    if name.is_empty() {
        return None;
    }
    let subtitle = text_runs(&r["subtitle"]);
    let release_date = subtitle
        .split('•')
        .map(str::trim)
        .find(|part| part.len() == 4 && part.bytes().all(|b| b.is_ascii_digit()))
        .unwrap_or_default()
        .to_owned();
    let album_type = if subtitle.to_ascii_lowercase().contains("single") {
        "single"
    } else if subtitle.to_ascii_lowercase().contains("ep") {
        "ep"
    } else {
        "album"
    };
    let mut artists = Vec::new();
    if let Some(runs) = r.pointer("/subtitle/runs").and_then(Value::as_array) {
        for run in runs {
            if let Some(bid) = run
                .pointer("/navigationEndpoint/browseEndpoint/browseId")
                .and_then(Value::as_str)
                && bid.starts_with("UC")
            {
                let aname = run
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .trim();
                if !aname.is_empty() {
                    artists.push(Artist {
                        id: Some(ytm_entity_id(bid)),
                        uri: format!("ytm:artist:{bid}"),
                        name: aname.to_owned(),
                        provider: Some(ProviderId::YouTubeMusic),
                        ..Default::default()
                    });
                }
            }
        }
    }
    Some(Album {
        id: Some(ytm_entity_id(browse_id)),
        uri: format!("ytm:album:{browse_id}"),
        name,
        images: thumbnails(&r["thumbnailRenderer"]),
        artists,
        release_date,
        album_type: album_type.into(),
        provider: Some(ProviderId::YouTubeMusic),
        ..Default::default()
    })
}

/// An episode on Home's podcast shelves. It opens its show.
fn parse_episode_home_item(item: &Value) -> Option<crate::home::HomeItem> {
    let row = item
        .get("musicMultiRowListItemRenderer")
        .filter(|_| podcasts())?;
    let video_id = row
        .pointer("/onTap/watchEndpoint/videoId")
        .and_then(Value::as_str)
        .filter(|id| crate::providers::is_valid_ytm_video_id(id))?;
    let name = text_runs(&row["title"]);
    let show = row
        .pointer("/secondTitle/runs/0/navigationEndpoint")
        .and_then(browse_id)
        .filter(|id| is_podcast_show(id));
    let subtitle = [text_runs(&row["secondTitle"]), text_runs(&row["subtitle"])]
        .into_iter()
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join(" • ");
    Some(crate::home::HomeItem {
        uri: ytm_track_uri(video_id),
        route: show.map_or_else(
            || format!("search:{name}"),
            |id| format!("playlist:{}", ytm_entity_id(normalize_playlist_id(id))),
        ),
        name,
        subtitle,
        images: thumbnails(&row["thumbnail"]),
        kind: "track".into(),
        playable: true,
        format: String::new(),
    })
}

fn parse_carousel_section(carousel: &Value, index: usize) -> Option<crate::home::HomeSection> {
    let header = carousel
        .pointer("/header/musicCarouselShelfBasicHeaderRenderer")
        .unwrap_or(&Value::Null);
    let title = text_runs(&header["title"]);
    if title.is_empty() {
        return None;
    }
    let subtitle = text_runs(&header["strapline"]);
    let header_images = thumbnails(&header["thumbnail"]);
    let mut items = Vec::new();
    if let Some(contents) = carousel.get("contents").and_then(Value::as_array) {
        for entry in contents {
            if let Some(card) =
                parse_two_row_home_item(entry).or_else(|| parse_episode_home_item(entry))
            {
                if !items
                    .iter()
                    .any(|old: &crate::home::HomeItem| old.uri == card.uri)
                {
                    items.push(card);
                }
            } else if let Some(list_item) = entry.get("musicResponsiveListItemRenderer")
                && let Some(track) = parse_list_item_track(list_item)
            {
                let route = track
                    .album
                    .id
                    .as_ref()
                    .map(|id| format!("album:{id}"))
                    .unwrap_or_else(|| format!("search:{}", track.name));
                let artists = track
                    .artists
                    .iter()
                    .map(|a| a.name.as_str())
                    .collect::<Vec<_>>()
                    .join(", ");
                let plays_label = parse_plays_text_from_list_item(list_item);
                let subtitle = match (artists.is_empty(), plays_label) {
                    (false, Some(plays)) => format!("{artists} · {plays}"),
                    (false, None) => artists,
                    (true, Some(plays)) => plays,
                    (true, None) => String::new(),
                };
                if !items
                    .iter()
                    .any(|old: &crate::home::HomeItem| old.uri == track.uri)
                {
                    items.push(crate::home::HomeItem {
                        uri: track.uri,
                        route,
                        name: track.name,
                        subtitle,
                        images: track.album.images,
                        kind: "track".into(),
                        playable: true,
                        format: String::new(),
                    });
                }
            }
        }
    }
    if items.is_empty() {
        return None;
    }
    Some(crate::home::HomeSection {
        uri: format!("ytm:home:section:{index}"),
        title,
        subtitle,
        items,
        header_images,
    })
}

fn parse_home_section_entry(entry: &Value, index: usize) -> Option<crate::home::HomeSection> {
    if let Some(carousel) = entry
        .get("musicCarouselShelfRenderer")
        .or_else(|| entry.get("musicImmersiveCarouselShelfRenderer"))
    {
        let title_lower = carousel
            .pointer("/header/musicCarouselShelfBasicHeaderRenderer/title")
            .map(text_runs)
            .unwrap_or_default()
            .to_ascii_lowercase();
        if hides_shelf(&title_lower) {
            return None;
        }
        return parse_carousel_section(carousel, index);
    }
    if let Some(shelf) = entry.get("musicShelfRenderer") {
        let title = text_runs(&shelf["title"]);
        let lower = title.to_ascii_lowercase();
        if title.is_empty() || hides_shelf(&lower) {
            return None;
        }
        let mut items = Vec::new();
        if let Some(contents) = shelf.get("contents").and_then(Value::as_array) {
            for row in contents {
                if let Some(list_item) = row.get("musicResponsiveListItemRenderer")
                    && let Some(track) = parse_list_item_track(list_item)
                    && !items
                        .iter()
                        .any(|old: &crate::home::HomeItem| old.uri == track.uri)
                {
                    let route = track
                        .album
                        .id
                        .as_ref()
                        .map(|id| format!("album:{id}"))
                        .unwrap_or_else(|| format!("search:{}", track.name));
                    let artists = track
                        .artists
                        .iter()
                        .map(|a| a.name.as_str())
                        .collect::<Vec<_>>()
                        .join(", ");
                    let plays_label = parse_plays_text_from_list_item(list_item);
                    let subtitle = match (artists.is_empty(), plays_label) {
                        (false, Some(plays)) => format!("{artists} · {plays}"),
                        (false, None) => artists,
                        (true, Some(plays)) => plays,
                        (true, None) => String::new(),
                    };
                    items.push(crate::home::HomeItem {
                        uri: track.uri,
                        route,
                        name: track.name,
                        subtitle,
                        images: track.album.images,
                        kind: "track".into(),
                        playable: true,
                        format: String::new(),
                    });
                }
            }
        }
        if !items.is_empty() {
            return Some(crate::home::HomeSection {
                uri: format!("ytm:home:section:{index}"),
                title,
                subtitle: String::new(),
                items,
                header_images: Vec::new(),
            });
        }
    }
    if let Some(grid) = entry.get("gridRenderer") {
        let title = grid
            .pointer("/header/gridHeaderRenderer/title")
            .map(text_runs)
            .unwrap_or_default();
        let lower = title.to_ascii_lowercase();
        if title.is_empty() || hides_shelf(&lower) {
            return None;
        }
        let mut items = Vec::new();
        if let Some(grid_items) = grid.get("items").and_then(Value::as_array) {
            for card in grid_items {
                if let Some(home_item) = parse_two_row_home_item(card)
                    && !items
                        .iter()
                        .any(|old: &crate::home::HomeItem| old.uri == home_item.uri)
                {
                    items.push(home_item);
                }
            }
        }
        if !items.is_empty() {
            return Some(crate::home::HomeSection {
                uri: format!("ytm:home:section:{index}"),
                title,
                subtitle: String::new(),
                items,
                header_images: Vec::new(),
            });
        }
    }
    None
}

/// Parses one page (or continuation page) of `FEmusic_home`, returning `(sections, next_continuation)`.
pub fn parse_home_sections_page(
    value: &Value,
    start_index: usize,
) -> (Vec<crate::home::HomeSection>, Option<String>) {
    let mut sections = Vec::new();
    let mut next_token: Option<String> = None;

    let mut push_entry = |entry: &Value| {
        if let Some(items) = entry
            .pointer("/itemSectionRenderer/contents")
            .and_then(Value::as_array)
        {
            for sub in items {
                let idx = start_index + sections.len();
                if let Some(section) = parse_home_section_entry(sub, idx) {
                    sections.push(section);
                }
            }
            return;
        }
        let idx = start_index + sections.len();
        if let Some(section) = parse_home_section_entry(entry, idx) {
            sections.push(section);
        }
    };

    let section_list = value
        .pointer("/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer")
        .or_else(|| value.pointer("/continuationContents/sectionListContinuation"));

    if let Some(sl) = section_list {
        next_token = find_continuation_token(sl);
        if let Some(list) = sl.get("contents").and_then(Value::as_array) {
            if next_token.is_none() {
                next_token = find_item_continuation_token(list);
            }
            for entry in list {
                push_entry(entry);
            }
        }
    }

    if let Some(actions) = value
        .get("onResponseReceivedActions")
        .and_then(Value::as_array)
    {
        for action in actions {
            if let Some(items) = action
                .pointer("/appendContinuationItemsAction/continuationItems")
                .and_then(Value::as_array)
            {
                if next_token.is_none() {
                    next_token = find_item_continuation_token(items);
                }
                for entry in items {
                    push_entry(entry);
                }
            }
        }
    }

    (sections, next_token)
}

/// Parses `FEmusic_home` InnerTube response into Lyssna's `HomePage`.
pub fn parse_home_page(account: &str, value: &Value) -> crate::home::HomePage {
    let (sections, _) = parse_home_sections_page(value, 0);
    crate::home::HomePage {
        account: account.to_owned(),
        greeting: String::new(),
        sections,
        cached: false,
    }
}

/// Parses music shelves from YouTube Music's Explore page (`FEmusic_explore`),
/// keeping New albums & singles, Top songs, Trending, and New music videos while
/// skipping podcast/episode shelves and navigation-only button grids.
pub fn parse_explore_sections(value: &Value) -> Vec<crate::home::HomeSection> {
    let mut sections = Vec::new();
    let contents = value
        .pointer(
            "/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents",
        )
        .and_then(Value::as_array);
    if let Some(list) = contents {
        for (idx, entry) in list.iter().enumerate() {
            let carousel = entry
                .get("musicCarouselShelfRenderer")
                .or_else(|| entry.get("musicImmersiveCarouselShelfRenderer"));
            let Some(carousel) = carousel else {
                continue;
            };
            let title_lower = carousel
                .pointer("/header/musicCarouselShelfBasicHeaderRenderer/title")
                .map(text_runs)
                .unwrap_or_default()
                .to_ascii_lowercase();
            if hides_shelf(&title_lower) {
                continue;
            }
            if let Some(mut section) = parse_carousel_section(carousel, idx) {
                section.uri = format!("ytm:explore:section:{idx}");
                sections.push(section);
            }
        }
    }
    sections
}

static YTM_CATEGORY_COLORS: std::sync::OnceLock<
    std::sync::Mutex<std::collections::HashMap<String, String>>,
> = std::sync::OnceLock::new();

fn remember_category_color(params: &str, color: &str) {
    let map =
        YTM_CATEGORY_COLORS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    if let Ok(mut guard) = map.lock() {
        guard.insert(params.to_owned(), color.to_owned());
    }
}

fn cached_category_color(params: &str) -> Option<String> {
    YTM_CATEGORY_COLORS
        .get()
        .and_then(|map| map.lock().ok())
        .and_then(|guard| guard.get(params).cloned())
}

fn parse_nav_button_category(button: &Value) -> Option<crate::browse::Category> {
    let title = text_runs(&button["buttonText"]);
    if title.is_empty() {
        return None;
    }
    let endpoint = button.pointer("/clickCommand/browseEndpoint")?;
    let browse_id = endpoint.get("browseId").and_then(Value::as_str)?;
    let params = endpoint.get("params").and_then(Value::as_str).unwrap_or("");
    if browse_id != "FEmusic_moods_and_genres_category" || params.is_empty() {
        return None;
    }
    if params.len() > 128
        || !params
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'='))
    {
        return None;
    }
    let color = button
        .pointer("/solid/leftStripeColor")
        .and_then(Value::as_u64)
        .map(|argb| format!("#{:06x}", argb & 0x00FF_FFFF))
        .unwrap_or_else(|| "#535353".into());
    remember_category_color(params, &color);
    Some(crate::browse::Category {
        id: format!("ytm:{params}"),
        title,
        color,
        images: Vec::new(),
    })
}

/// Parses `FEmusic_moods_and_genres` (or `FEmusic_explore`) into Lyssna Browse categories.
pub fn parse_moods_and_genres(value: &Value) -> Vec<crate::browse::Category> {
    let mut categories = Vec::new();
    let contents = value
        .pointer(
            "/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents",
        )
        .and_then(Value::as_array);
    let Some(list) = contents else {
        return categories;
    };
    for entry in list {
        let items = entry
            .pointer("/gridRenderer/items")
            .or_else(|| entry.pointer("/musicCarouselShelfRenderer/contents"))
            .and_then(Value::as_array);
        let Some(items) = items else {
            continue;
        };
        for item in items {
            if let Some(button) = item.get("musicNavigationButtonRenderer")
                && let Some(cat) = parse_nav_button_category(button)
                && !categories
                    .iter()
                    .any(|old: &crate::browse::Category| old.id == cat.id)
            {
                categories.push(cat);
            }
        }
    }
    categories
}

/// Parses a `FEmusic_moods_and_genres_category` page into Lyssna's `BrowsePage`.
pub fn parse_category_page(value: &Value, color: Option<&str>) -> crate::browse::BrowsePage {
    let title = value
        .pointer("/header/musicHeaderRenderer/title")
        .map(text_runs)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Explore".into());
    let mut sections = Vec::new();
    if let Some(list) = value
        .pointer(
            "/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents",
        )
        .and_then(Value::as_array)
    {
        for (idx, entry) in list.iter().enumerate() {
            if let Some(carousel) = entry
                .get("musicCarouselShelfRenderer")
                .or_else(|| entry.get("musicImmersiveCarouselShelfRenderer"))
            {
                if let Some(mut section) = parse_carousel_section(carousel, idx) {
                    section.uri = format!("ytm:category:section:{idx}");
                    sections.push(section);
                }
            } else if let Some(grid) = entry.get("gridRenderer") {
                let grid_title = grid
                    .pointer("/header/gridHeaderRenderer/title")
                    .map(text_runs)
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| title.clone());
                let mut items = Vec::new();
                if let Some(grid_items) = grid.get("items").and_then(Value::as_array) {
                    for card in grid_items {
                        if let Some(home_item) = parse_two_row_home_item(card)
                            && !items.iter().any(|old: &crate::home::HomeItem| old.uri == home_item.uri)
                        {
                            items.push(home_item);
                        }
                    }
                }
                if !items.is_empty() {
                    sections.push(crate::home::HomeSection {
                        uri: format!("ytm:category:grid:{idx}"),
                        title: grid_title,
                        subtitle: String::new(),
                        items,
                        header_images: Vec::new(),
                    });
                }
            }
        }
    }
    let banner_color = color
        .filter(|c| !c.is_empty())
        .unwrap_or("#282828")
        .to_owned();
    crate::browse::BrowsePage {
        title,
        color: banner_color,
        sections,
        categories: Vec::new(),
        next: None,
    }
}

pub fn moods_and_genres(bridge: &YtmBridge) -> Result<Vec<crate::browse::Category>> {
    if let Ok(value) = bridge.innertube(
        "/youtubei/v1/browse",
        json!({ "browseId": "FEmusic_moods_and_genres" }),
    ) {
        let cats = parse_moods_and_genres(&value);
        if !cats.is_empty() {
            return Ok(cats);
        }
    }
    let explore = bridge
        .innertube(
            "/youtubei/v1/browse",
            json!({ "browseId": "FEmusic_explore" }),
        )
        .context("Failed to load YouTube Music Moods & genres")?;
    Ok(parse_moods_and_genres(&explore))
}

pub fn browse_category_page(bridge: &YtmBridge, params: &str) -> Result<crate::browse::BrowsePage> {
    let value = bridge
        .innertube(
            "/youtubei/v1/browse",
            json!({
                "browseId": "FEmusic_moods_and_genres_category",
                "params": params,
            }),
        )
        .context("Failed to load YouTube Music category")?;
    let color = cached_category_color(params);
    Ok(parse_category_page(&value, color.as_deref()))
}

/// The browse request behind Home's Podcasts filter.
fn podcast_chip(home: &Value) -> Option<Value> {
    let endpoint = home
        .pointer("/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/header/chipCloudRenderer/chips")?
        .as_array()?
        .iter()
        .filter_map(|chip| chip.get("chipCloudChipRenderer"))
        .find(|chip| text_runs(&chip["text"]) == "Podcasts")?
        .pointer("/navigationEndpoint/browseEndpoint")?;
    Some(json!({
        "browseId": endpoint.get("browseId")?,
        "params": endpoint.get("params")?,
    }))
}

/// These shelves are named for their topic alone, such as "News", which among
/// music shelves does not say what they hold.
fn name_podcast_shelf(mut section: crate::home::HomeSection) -> crate::home::HomeSection {
    let title = section.title.to_ascii_lowercase();
    if !["podcast", "episode", "show"]
        .iter()
        .any(|word| title.contains(word))
    {
        section.title += " podcasts";
    }
    section
}

pub fn home_feed(bridge: &YtmBridge, account: &str) -> Result<crate::home::HomePage> {
    let value = bridge
        .innertube("/youtubei/v1/browse", json!({ "browseId": "FEmusic_home" }))
        .context("Failed to load YouTube Music Home feed")?;
    let (mut sections, mut next) = parse_home_sections_page(&value, 0);
    // Follow up to 5 Home continuation pages so personalized shelves like "Listen again",
    // "Forgotten favorites", "Quick picks", and "Mixed for you" are pulled in.
    for _ in 0..5 {
        let Some(token) = next.take() else {
            break;
        };
        let Ok(page) = bridge.innertube("/youtubei/v1/browse", json!({ "continuation": token }))
        else {
            break;
        };
        let (more_sections, more_token) = parse_home_sections_page(&page, sections.len());
        let added_any = !more_sections.is_empty();
        for section in more_sections {
            if !sections
                .iter()
                .any(|existing| existing.title.eq_ignore_ascii_case(&section.title))
            {
                sections.push(section);
            }
        }
        if !added_any {
            break;
        }
        next = more_token;
    }
    let mut page = crate::home::HomePage {
        account: account.to_owned(),
        greeting: String::new(),
        sections,
        cached: false,
    };
    if podcasts()
        && let Some(chip) = podcast_chip(&value)
        && let Ok(shelves) = bridge.innertube("/youtubei/v1/browse", chip)
    {
        let (shelves, _) = parse_home_sections_page(&shelves, page.sections.len());
        page.sections
            .extend(shelves.into_iter().map(name_podcast_shelf));
    }
    if let Ok(explore) = bridge.innertube(
        "/youtubei/v1/browse",
        json!({ "browseId": "FEmusic_explore" }),
    ) {
        for section in parse_explore_sections(&explore) {
            if !page
                .sections
                .iter()
                .any(|existing| existing.title.eq_ignore_ascii_case(&section.title))
            {
                page.sections.push(section);
            }
        }
    }
    Ok(page)
}

/// Parses a YouTube Music album browse page (`MPREb_...`) into `(BrowseInfo, Vec<Track>)`.
pub fn parse_album_page(raw_browse_id: &str, value: &Value) -> (BrowseInfo, Vec<Track>) {
    let id = ytm_entity_id(raw_browse_id);
    let key = format!("album:{id}");
    let album_uri = format!("ytm:album:{raw_browse_id}");

    let header = value
        .pointer(
            "/contents/twoColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents/0/musicResponsiveHeaderRenderer",
        )
        .or_else(|| value.pointer("/header/musicDetailHeaderRenderer"))
        .unwrap_or(&Value::Null);

    let title = text_runs(&header["title"]);
    let subtitle = text_runs(&header["subtitle"]);
    let images = thumbnails(&header["thumbnail"]);
    let release_date = subtitle
        .split('•')
        .map(str::trim)
        .find(|part| part.len() == 4 && part.bytes().all(|b| b.is_ascii_digit()))
        .unwrap_or_default()
        .to_owned();
    let album_type = if subtitle.to_ascii_lowercase().contains("single") {
        "single"
    } else if subtitle.to_ascii_lowercase().contains("ep") {
        "ep"
    } else {
        "album"
    };

    let mut header_artists = Vec::new();
    for field in ["straplineTextOne", "subtitle"] {
        if let Some(runs) = header
            .pointer(&format!("/{field}/runs"))
            .and_then(Value::as_array)
        {
            for run in runs {
                if let Some(bid) = run
                    .pointer("/navigationEndpoint/browseEndpoint/browseId")
                    .and_then(Value::as_str)
                    && bid.starts_with("UC")
                {
                    let name = run
                        .get("text")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .trim();
                    if !name.is_empty() {
                        header_artists.push(Artist {
                            id: Some(ytm_entity_id(bid)),
                            uri: format!("ytm:artist:{bid}"),
                            name: name.to_owned(),
                            provider: Some(ProviderId::YouTubeMusic),
                            ..Default::default()
                        });
                    }
                }
            }
        }
        if !header_artists.is_empty() {
            break;
        }
    }
    if header_artists.is_empty() {
        let fallback_artist = text_runs(&header["straplineTextOne"]);
        if !fallback_artist.is_empty() {
            header_artists.push(Artist {
                name: fallback_artist,
                provider: Some(ProviderId::YouTubeMusic),
                ..Default::default()
            });
        }
    }

    let sections = value
        .pointer("/contents/twoColumnBrowseResultsRenderer/secondaryContents/sectionListRenderer/contents")
        .or_else(|| {
            value.pointer(
                "/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents",
            )
        })
        .and_then(Value::as_array);

    let mut tracks = Vec::new();
    let mut streams = std::collections::HashMap::new();
    let mut more_albums = Vec::new();
    if let Some(sections) = sections {
        for section in sections {
            if let Some(rows) = section
                .pointer("/musicShelfRenderer/contents")
                .and_then(Value::as_array)
            {
                for row in rows {
                    if let Some(item) = row.get("musicResponsiveListItemRenderer")
                        && let Some(mut track) = parse_list_item_track(item)
                    {
                        if let Some(plays) = parse_plays_from_list_item(item) {
                            streams.insert(track.uri.clone(), plays);
                        }
                        if track.artists.is_empty() {
                            track.artists = header_artists.clone();
                        }
                        if track.album.name.is_empty() {
                            track.album.name = title.clone();
                        }
                        if track.album.id.is_none() {
                            track.album.id = Some(id.clone());
                        }
                        if track.album.uri.is_empty() {
                            track.album.uri = album_uri.clone();
                        }
                        if track.album.images.is_empty() {
                            track.album.images = images.clone();
                        }
                        tracks.push(track);
                    }
                }
            }
            if let Some(carousel) = section
                .pointer("/musicCarouselShelfRenderer/contents")
                .and_then(Value::as_array)
            {
                for entry in carousel {
                    if let Some(album) = parse_two_row_album(entry)
                        && !more_albums.iter().any(|old: &Album| old.uri == album.uri)
                    {
                        more_albums.push(album);
                    }
                }
            }
        }
    }

    let duration_ms: u64 = tracks.iter().map(|t| t.duration_ms).sum();
    let album = Album {
        id: Some(id),
        uri: album_uri,
        name: title.clone(),
        images: images.clone(),
        artists: header_artists,
        release_date,
        total_tracks: tracks.len() as u64,
        album_type: album_type.into(),
        provider: Some(ProviderId::YouTubeMusic),
        ..Default::default()
    };
    let details = crate::album::AlbumDetails {
        duration_ms,
        complete_duration: true,
        streams,
        more: more_albums,
        ..Default::default()
    };
    let info = BrowseInfo {
        key,
        title,
        subtitle,
        images,
        album: Some(album),
        album_details: Some(details),
        ..Default::default()
    };
    (info, tracks)
}

pub fn album_page(bridge: &YtmBridge, raw_browse_id: &str) -> Result<(BrowseInfo, Vec<Track>)> {
    album_page_with_saved(bridge, raw_browse_id).map(|(info, tracks, _)| (info, tracks))
}

/// The album, its songs, and whether it is in the listener's library.
pub fn album_page_with_saved(
    bridge: &YtmBridge,
    raw_browse_id: &str,
) -> Result<(BrowseInfo, Vec<Track>, Option<bool>)> {
    let value = browse_album(bridge, raw_browse_id)?;
    let (info, tracks) = parse_album_page(raw_browse_id, &value);
    Ok((info, tracks, parse_album_saved(&value)))
}

fn browse_album(bridge: &YtmBridge, raw_browse_id: &str) -> Result<Value> {
    bridge
        .innertube("/youtubei/v1/browse", json!({ "browseId": raw_browse_id }))
        .context("Failed to load YouTube Music album")
}

/// Reads the album header's library button, a bookmark that is filled in
/// once the album is saved.
fn parse_album_saved(value: &Value) -> Option<bool> {
    value
        .pointer(
            "/contents/twoColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents/0/musicResponsiveHeaderRenderer/buttons",
        )?
        .as_array()?
        .iter()
        .filter_map(|button| button.get("toggleButtonRenderer"))
        .find(|button| {
            button.pointer("/defaultIcon/iconType").and_then(Value::as_str)
                == Some("BOOKMARK_BORDER")
        })?
        .get("isToggled")?
        .as_bool()
}

/// The `OLAK5uy_` playlist that holds an album's songs. YouTube Music saves
/// albums and makes radios from them by this ID, not the page's `MPREb_` one.
fn parse_album_playlist_id(value: &Value) -> Option<String> {
    value
        .pointer("/microformat/microformatDataRenderer/urlCanonical")
        .and_then(Value::as_str)
        .and_then(|url| url.split_once("list=")?.1.split('&').next())
        .filter(|id| id.starts_with("OLAK5uy_"))
        .map(str::to_owned)
}

/// What YouTube Music's own "Start radio" sends to ask for a new mix.
pub const RADIO_PARAMS: &str = "wAEB";

/// Finds the radio of a `ytm:` artist, album or playlist, as the playlist ID
/// and first song to play.
pub fn context_radio(bridge: &YtmBridge, context: &str) -> Result<(String, String)> {
    let radio = if let Some(channel) = context.strip_prefix("ytm:artist:") {
        let page = bridge
            .innertube("/youtubei/v1/browse", json!({ "browseId": channel }))
            .context("Failed to load YouTube Music artist")?;
        return parse_artist_radio(&page).context("YouTube Music has no radio for this artist");
    } else if let Some(album) = context.strip_prefix("ytm:album:") {
        parse_album_playlist_id(&browse_album(bridge, album)?)
            .context("YouTube Music lists no playlist for this album")?
    } else {
        let raw = context
            .strip_prefix("ytm:playlist:")
            .context("Only YouTube Music artists, albums and playlists have a radio")?;
        normalize_playlist_id(raw).to_owned()
    };
    let radio = format!("RDAMPL{radio}");
    let mix = bridge
        .innertube(
            "/youtubei/v1/next",
            json!({ "playlistId": radio, "params": RADIO_PARAMS, "isAudioOnly": true }),
        )
        .context("Failed to load the YouTube Music radio")?;
    let first = first_queued_video(&mix).context("YouTube Music has no radio for this")?;
    Ok((radio, first))
}

/// The artist header's Start radio button.
fn parse_artist_radio(page: &Value) -> Option<(String, String)> {
    let watch = page.pointer(
        "/header/musicImmersiveHeaderRenderer/startRadioButton/buttonRenderer/navigationEndpoint/watchEndpoint",
    )?;
    let id = |key: &str| watch.get(key).and_then(Value::as_str).map(str::to_owned);
    Some((id("playlistId")?, id("videoId")?))
}

/// The first song of a `/youtubei/v1/next` queue.
fn first_queued_video(value: &Value) -> Option<String> {
    value
        .pointer("/contents/singleColumnMusicWatchNextResultsRenderer/tabbedRenderer/watchNextTabbedResultsRenderer/tabs/0/tabRenderer/content/musicQueueRenderer/content/playlistPanelRenderer/contents")?
        .as_array()?
        .iter()
        .find_map(|entry| {
            entry
                .get("playlistPanelVideoRenderer")
                .or_else(|| {
                    entry.pointer(
                        "/playlistPanelVideoWrapperRenderer/primaryRenderer/playlistPanelVideoRenderer",
                    )
                })?
                .get("videoId")?
                .as_str()
                .filter(|id| crate::providers::is_valid_ytm_video_id(id))
                .map(str::to_owned)
        })
}

/// Adds an album to the listener's library or takes it out.
pub fn set_album_saved(bridge: &YtmBridge, raw_browse_id: &str, saved: bool) -> Result<()> {
    let playlist = parse_album_playlist_id(&browse_album(bridge, raw_browse_id)?)
        .context("YouTube Music lists no playlist for this album")?;
    set_playlist_saved(bridge, &playlist, saved)
}

/// Parses compact YouTube Music audience/subscriber counts like `"6.33M monthly audience"`,
/// `"1.83M"`, `"12.5K"`, or `"45,200"` into an approximate integer count.
pub fn parse_count_label(text: &str) -> Option<u64> {
    let token = text
        .split_whitespace()
        .find(|part| part.chars().any(|c| c.is_ascii_digit()))?;
    let cleaned = token.replace(',', "");
    let (num_str, mult) = if let Some(s) = cleaned.strip_suffix(['B', 'b']) {
        (s, 1_000_000_000.0_f64)
    } else if let Some(s) = cleaned.strip_suffix(['M', 'm']) {
        (s, 1_000_000.0_f64)
    } else if let Some(s) = cleaned.strip_suffix(['K', 'k']) {
        (s, 1_000.0_f64)
    } else {
        (cleaned.as_str(), 1.0_f64)
    };
    let value: f64 = num_str.parse().ok()?;
    if !value.is_finite() || value < 0.0 {
        return None;
    }
    Some((value * mult).round() as u64)
}

/// Parses a YouTube Music artist channel page (`UC...`) into `(BrowseInfo, Vec<Track>)`.
pub fn parse_artist_page(raw_channel_id: &str, value: &Value) -> (BrowseInfo, Vec<Track>) {
    let id = ytm_entity_id(raw_channel_id);
    let key = format!("artist:{id}");
    let artist_uri = format!("ytm:artist:{raw_channel_id}");

    let header = value
        .pointer("/header/musicImmersiveHeaderRenderer")
        .or_else(|| value.pointer("/header/musicVisualHeaderRenderer"))
        .unwrap_or(&Value::Null);

    let title = text_runs(&header["title"]);
    let biography = text_runs(&header["description"]);
    let monthly_listeners = parse_count_label(&text_runs(&header["monthlyListenerCount"]));
    let subscribers = header
        .pointer("/subscriptionButton/subscribeButtonRenderer/subscriberCountText")
        .map(text_runs)
        .and_then(|s| parse_count_label(&s));
    let images = thumbnails(&header["thumbnail"])
        .into_iter()
        .chain(thumbnails(&header["foregroundThumbnail"]))
        .collect::<Vec<_>>();
    let header_image = images.last().map(|img| img.url.clone());

    let mut tracks = Vec::new();
    let mut track_plays: std::collections::HashMap<String, u64> = std::collections::HashMap::new();
    let mut discography = crate::artist::Discography::default();
    let mut sections = Vec::new();
    let mut all_albums = Vec::new();

    if let Some(contents) = value
        .pointer(
            "/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents",
        )
        .and_then(Value::as_array)
    {
        for (idx, entry) in contents.iter().enumerate() {
            if let Some(rows) = entry
                .pointer("/musicShelfRenderer/contents")
                .and_then(Value::as_array)
            {
                for row in rows {
                    if let Some(item) = row.get("musicResponsiveListItemRenderer")
                        && let Some(mut track) = parse_list_item_track(item)
                    {
                        if let Some(plays) = parse_plays_from_list_item(item) {
                            track_plays.insert(track.uri.clone(), plays);
                        }
                        if track.artists.is_empty() && !title.is_empty() {
                            track.artists.push(Artist {
                                id: Some(id.clone()),
                                uri: artist_uri.clone(),
                                name: title.clone(),
                                provider: Some(ProviderId::YouTubeMusic),
                                ..Default::default()
                            });
                        }
                        tracks.push(track);
                    }
                }
            }
            if let Some(carousel) = entry.get("musicCarouselShelfRenderer") {
                let shelf_title = text_runs(
                    carousel
                        .pointer("/header/musicCarouselShelfBasicHeaderRenderer/title")
                        .unwrap_or(&Value::Null),
                );
                let lower = shelf_title.to_ascii_lowercase();
                if lower == "albums" || lower.starts_with("singles") || lower == "eps" {
                    if let Some(list) = carousel.get("contents").and_then(Value::as_array) {
                        for item in list {
                            if let Some(album) = parse_two_row_album(item) {
                                if lower == "albums" {
                                    discography.albums.push(album.clone());
                                } else {
                                    discography.singles.push(album.clone());
                                }
                                if !all_albums.iter().any(|old: &Album| old.uri == album.uri) {
                                    all_albums.push(album);
                                }
                            }
                        }
                    }
                } else if let Some(section) = parse_carousel_section(carousel, idx) {
                    sections.push(section);
                }
            }
        }
    }

    if discography.latest.is_none() {
        discography.latest = all_albums.first().cloned();
    }
    discography.popular = all_albums.clone();

    let popular = tracks
        .iter()
        .cloned()
        .map(|track| {
            let streams = track_plays.get(&track.uri).copied();
            crate::artist::PopularTrack { track, streams }
        })
        .collect();

    let overview = crate::artist::ArtistOverview {
        avatar_image: header_image.clone(),
        header_image: header_image.clone(),
        monthly_listeners,
        followers: subscribers,
        details_loaded: true,
        biography: biography.clone(),
        popular,
        sections,
        discography,
        source_url: format!("https://music.youtube.com/channel/{raw_channel_id}"),
        ..Default::default()
    };

    let artist = Artist {
        id: Some(id),
        uri: artist_uri,
        name: title.clone(),
        images: images.clone(),
        followers: subscribers.map(|total| crate::model::Followers { total }),
        monthly_listeners,
        biography,
        header_image: header_image.clone().unwrap_or_default(),
        gallery_image: header_image.unwrap_or_default(),
        about_loaded: true,
        provider: Some(ProviderId::YouTubeMusic),
        ..Default::default()
    };
    let info = BrowseInfo {
        key,
        title,
        subtitle: "Artist".into(),
        images,
        artist: Some(artist),
        albums: all_albums,
        overview: Some(overview),
        ..Default::default()
    };
    (info, tracks)
}

pub fn artist_page(bridge: &YtmBridge, raw_channel_id: &str) -> Result<(BrowseInfo, Vec<Track>)> {
    let (info, tracks, _) = artist_page_with_subscribed(bridge, raw_channel_id)?;
    Ok((info, tracks))
}

pub fn artist_page_with_subscribed(
    bridge: &YtmBridge,
    raw_channel_id: &str,
) -> Result<(BrowseInfo, Vec<Track>, Option<bool>)> {
    let value = bridge
        .innertube("/youtubei/v1/browse", json!({ "browseId": raw_channel_id }))
        .context("Failed to load YouTube Music artist")?;
    let subscribed = parse_artist_subscribed(&value);
    let (info, tracks) = parse_artist_page(raw_channel_id, &value);
    Ok((info, tracks, subscribed))
}

/// Parses `FEmusic_liked_albums` into `Vec<Album>`.
pub fn parse_library_albums(value: &Value) -> Vec<Album> {
    let mut out = Vec::new();
    let sections = value
        .pointer(
            "/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents",
        )
        .and_then(Value::as_array);
    if let Some(sections) = sections {
        for section in sections {
            if let Some(items) = section
                .pointer("/gridRenderer/items")
                .and_then(Value::as_array)
            {
                for item in items {
                    if let Some(album) = parse_two_row_album(item)
                        && !out.iter().any(|old: &Album| old.uri == album.uri)
                    {
                        out.push(album);
                    }
                }
            }
            if let Some(rows) = section
                .pointer("/musicShelfRenderer/contents")
                .and_then(Value::as_array)
            {
                for row in rows {
                    if let Some(album) = row
                        .get("musicResponsiveListItemRenderer")
                        .and_then(parse_list_item_album)
                        && !out.iter().any(|old: &Album| old.uri == album.uri)
                    {
                        out.push(album);
                    }
                }
            }
        }
    }
    out
}

pub fn library_albums(bridge: &YtmBridge) -> Result<Vec<Album>> {
    let value = bridge
        .innertube(
            "/youtubei/v1/browse",
            json!({ "browseId": "FEmusic_liked_albums" }),
        )
        .context("Failed to load YouTube Music library albums")?;
    Ok(parse_library_albums(&value))
}

/// Parses `FEmusic_library_corpus_track_artists` / `FEmusic_library_corpus_artists` into `Vec<Artist>`.
pub fn parse_library_artists(value: &Value) -> Vec<Artist> {
    let mut out = Vec::new();
    let sections = value
        .pointer(
            "/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents",
        )
        .and_then(Value::as_array);
    if let Some(sections) = sections {
        for section in sections {
            if let Some(rows) = section
                .pointer("/musicShelfRenderer/contents")
                .and_then(Value::as_array)
            {
                for row in rows {
                    if let Some(artist) = row
                        .get("musicResponsiveListItemRenderer")
                        .and_then(parse_list_item_artist)
                        && !out.iter().any(|old: &Artist| old.uri == artist.uri)
                    {
                        out.push(artist);
                    }
                }
            }
            if let Some(items) = section
                .pointer("/gridRenderer/items")
                .and_then(Value::as_array)
            {
                for item in items {
                    if let Some(r) = item.get("musicTwoRowItemRenderer")
                        && let Some(bid) = r
                            .pointer("/navigationEndpoint/browseEndpoint/browseId")
                            .and_then(Value::as_str)
                            .filter(|id| !id.is_empty())
                    {
                        let name = text_runs(&r["title"]);
                        if !name.is_empty() {
                            let uri = format!("ytm:artist:{bid}");
                            if !out.iter().any(|old| old.uri == uri) {
                                out.push(Artist {
                                    id: Some(ytm_entity_id(bid)),
                                    uri,
                                    name,
                                    images: thumbnails(&r["thumbnailRenderer"]),
                                    provider: Some(ProviderId::YouTubeMusic),
                                    ..Default::default()
                                });
                            }
                        }
                    }
                }
            }
        }
    }
    out
}

pub fn library_artists(bridge: &YtmBridge) -> Result<Vec<Artist>> {
    let value = bridge
        .innertube(
            "/youtubei/v1/browse",
            json!({ "browseId": "FEmusic_library_corpus_track_artists" }),
        )
        .context("Failed to load YouTube Music library artists")?;
    let artists = parse_library_artists(&value);
    if !artists.is_empty() {
        return Ok(artists);
    }
    if let Ok(fallback) = bridge.innertube(
        "/youtubei/v1/browse",
        json!({ "browseId": "FEmusic_library_corpus_artists" }),
    ) {
        return Ok(parse_library_artists(&fallback));
    }
    Ok(artists)
}

fn history_section_day_offset(title: &str, section_idx: usize) -> i64 {
    let lower = title.trim().to_ascii_lowercase();
    if lower.is_empty() || lower == "today" {
        0
    } else if lower == "yesterday" {
        1
    } else if lower.contains("this week") {
        2
    } else if lower.contains("last week") {
        7
    } else if lower.contains("this month") {
        14
    } else if lower.contains("last month") {
        30
    } else {
        (section_idx as i64 * 14).max(30)
    }
}

/// Formats an `OffsetDateTime` as an RFC 3339 UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`) for `Track::added_at`.
pub fn format_utc_rfc3339(dt: time::OffsetDateTime) -> String {
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        dt.year(),
        u8::from(dt.month()),
        dt.day(),
        dt.hour(),
        dt.minute(),
        dt.second(),
    )
}

/// Parses `FEmusic_history` listening history into `Vec<Track>`, synthesizing valid RFC 3339
/// `added_at` timestamps from each shelf's date heading (`Today`, `Yesterday`, `This week`, ...)
/// so Lyssna's Recents view groups them cleanly by day instead of discarding undated rows.
pub fn parse_history_tracks(value: &Value) -> Vec<Track> {
    let now = time::OffsetDateTime::now_utc();
    let mut out = Vec::new();
    let sections = value
        .pointer(
            "/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents",
        )
        .and_then(Value::as_array);
    let mut collect_shelf = |shelf: &Value, section_idx: usize| {
        let heading = text_runs(&shelf["title"]);
        let day_offset = history_section_day_offset(&heading, section_idx);
        let base_time = now - time::Duration::days(day_offset);
        let Some(rows) = shelf.get("contents").and_then(Value::as_array) else {
            return;
        };
        for (row_idx, row) in rows.iter().enumerate() {
            if let Some(mut track) = row
                .get("musicResponsiveListItemRenderer")
                .and_then(parse_list_item_track)
            {
                let stamp = base_time - time::Duration::seconds(row_idx as i64);
                track.added_at = format_utc_rfc3339(stamp);
                if track.played_context.is_empty() && !track.album.uri.is_empty() {
                    track.played_context = track.album.uri.clone();
                }
                out.push(track);
            }
        }
    };
    if let Some(sections) = sections {
        for (section_idx, section) in sections.iter().enumerate() {
            if let Some(shelf) = section.get("musicShelfRenderer") {
                collect_shelf(shelf, section_idx);
            } else if let Some(items) = section
                .pointer("/itemSectionRenderer/contents")
                .and_then(Value::as_array)
            {
                for item in items {
                    if let Some(shelf) = item.get("musicShelfRenderer") {
                        collect_shelf(shelf, section_idx);
                    }
                }
            }
        }
    }
    out
}

pub fn history_tracks(bridge: &YtmBridge) -> Result<Vec<Track>> {
    let value = bridge
        .innertube(
            "/youtubei/v1/browse",
            json!({ "browseId": "FEmusic_history" }),
        )
        .context("Failed to load YouTube Music listening history")?;
    Ok(parse_history_tracks(&value))
}

/// Direct googlevideo streams stop after about a minute without a PO token,
/// so music videos play through YouTube's own embed player instead.
pub fn ytm_embed_url(video_id: &str) -> Option<String> {
    let valid = (8..=20).contains(&video_id.len())
        && video_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    valid.then(|| format!("https://www.youtube-nocookie.com/embed/{video_id}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn album_with_library_button(toggled: bool) -> Value {
        json!({
            "contents": { "twoColumnBrowseResultsRenderer": { "tabs": [{ "tabRenderer": {
                "content": { "sectionListRenderer": { "contents": [{
                    "musicResponsiveHeaderRenderer": { "buttons": [
                        { "buttonRenderer": { "icon": { "iconType": "SHARE" } } },
                        { "toggleButtonRenderer": {
                            "isToggled": toggled,
                            "defaultIcon": { "iconType": "BOOKMARK_BORDER" },
                        } },
                    ] },
                }] } },
            } }] } },
            "microformat": { "microformatDataRenderer": {
                "urlCanonical": "https://music.youtube.com/playlist?list=OLAK5uy_abc123",
            } },
        })
    }

    #[test]
    fn albums_are_saved_through_their_playlist() {
        assert_eq!(
            parse_album_saved(&album_with_library_button(true)),
            Some(true)
        );
        let album = album_with_library_button(false);
        assert_eq!(parse_album_saved(&album), Some(false));
        assert_eq!(parse_album_saved(&json!({})), None);
        assert_eq!(
            parse_album_playlist_id(&album).as_deref(),
            Some("OLAK5uy_abc123")
        );

        let bridge = YtmBridge::new();
        let sent = answering(&bridge, move |endpoint, _| match endpoint {
            "/youtubei/v1/browse" => album.clone(),
            _ => json!({}),
        });
        set_album_saved(&bridge, "MPREb_x", true).unwrap();
        set_album_saved(&bridge, "MPREb_x", false).unwrap();
        let target = json!({ "target": { "playlistId": "OLAK5uy_abc123" } });
        let sent = sent.lock().unwrap();
        assert_eq!(sent[1], ("/youtubei/v1/like/like".into(), target.clone()));
        assert_eq!(sent[3], ("/youtubei/v1/like/removelike".into(), target));
    }

    fn list_row(id: Value, second: &[&str]) -> Value {
        let mut row = json!({ "flexColumns": [
            { "musicResponsiveListItemFlexColumnRenderer": {
                "text": { "runs": [{ "text": "Row" }] },
            } },
            { "musicResponsiveListItemFlexColumnRenderer": {
                "text": { "runs": second.iter().map(|text| json!({ "text": text })).collect::<Vec<_>>() },
            } },
        ] });
        row.as_object_mut()
            .unwrap()
            .extend(id.as_object().unwrap().clone());
        json!({ "musicResponsiveListItemRenderer": row })
    }

    #[test]
    fn podcasts_show_only_when_turned_on() {
        let search = json!({ "contents": { "sectionListRenderer": { "contents": [
            { "itemSectionRenderer": { "contents": [
                list_row(
                    json!({ "playlistItemData": { "videoId": "Ghu6Od2nCuA" } }),
                    &["Episode", " • ", "5d ago", " • ", "Lex Fridman Podcast"],
                ),
                list_row(
                    json!({ "navigationEndpoint": { "browseEndpoint": { "browseId": "MPSPPLshow" } } }),
                    &["Podcast", " • ", "Lex Fridman"],
                ),
            ] } },
        ] } } });
        let home = json!({ "contents": { "singleColumnBrowseResultsRenderer": { "tabs": [{
            "tabRenderer": { "content": { "sectionListRenderer": { "contents": [{
                "musicCarouselShelfRenderer": {
                    "header": { "musicCarouselShelfBasicHeaderRenderer": {
                        "title": { "runs": [{ "text": "News" }] },
                    } },
                    "contents": [{ "musicMultiRowListItemRenderer": {
                        "title": { "runs": [{ "text": "Today" }] },
                        "subtitle": { "runs": [{ "text": "2d ago" }] },
                        "secondTitle": { "runs": [{
                            "text": "The Show",
                            "navigationEndpoint": { "browseEndpoint": { "browseId": "MPSPPLshow" } },
                        }] },
                        "onTap": { "watchEndpoint": { "videoId": "PWUfb3jAAaA" } },
                    } }],
                },
            }] } } },
        }] } } });

        let results = parse_search_response(&search);
        assert!(results.tracks.is_empty() && results.playlists.is_empty());
        assert!(parse_home_sections_page(&home, 0).0.is_empty());

        set_podcasts(true);
        let results = parse_search_response(&search);
        assert_eq!(results.tracks[0].uri, "ytm:track:Ghu6Od2nCuA");
        assert_eq!(results.tracks[0].artists[0].name, "Lex Fridman Podcast");
        assert_eq!(results.playlists[0].id, "ytm:PLshow");
        assert_eq!(
            results.playlists[0].owner.display_name.as_deref(),
            Some("Lex Fridman")
        );
        let shelf = name_podcast_shelf(parse_home_sections_page(&home, 0).0.remove(0));
        assert_eq!(shelf.title, "News podcasts");
        assert_eq!(shelf.items[0].uri, "ytm:track:PWUfb3jAAaA");
        assert_eq!(shelf.items[0].route, "playlist:ytm:PLshow");
        assert_eq!(shelf.items[0].subtitle, "The Show • 2d ago");
    }

    #[test]
    fn a_show_opens_as_a_playlist_with_its_own_header() {
        let bridge = YtmBridge::new();
        answering(&bridge, |_, body| {
            if body["browseId"] == "MPSPPLshow" {
                return json!({ "contents": { "twoColumnBrowseResultsRenderer": { "tabs": [{
                    "tabRenderer": { "content": { "sectionListRenderer": { "contents": [{
                        "musicResponsiveHeaderRenderer": {
                            "title": { "runs": [{ "text": "The Show" }] },
                            "straplineTextOne": { "runs": [{ "text": "The Host" }] },
                        },
                    }] } } },
                }] } } });
            }
            assert_eq!(body["browseId"], "VLPLshow");
            json!({ "contents": { "twoColumnBrowseResultsRenderer": { "secondaryContents": {
                "sectionListRenderer": { "contents": [{
                    "musicPlaylistShelfRenderer": { "contents": playlist_rows(0..2) },
                }] },
            } } } })
        });
        let mut opened = None;
        browse_playlist_streaming(&bridge, "PLshow", |info, tracks, _, more| {
            opened = Some((info.unwrap(), tracks.len(), more));
            true
        })
        .unwrap();
        let (info, episodes, more) = opened.unwrap();
        assert_eq!(
            (info.title.as_str(), episodes, more),
            ("The Show", 2, false)
        );
        assert_eq!(info.playlist.unwrap().owner, "The Host");
    }

    #[test]
    fn albums_playlists_and_artists_have_radios() {
        let bridge = YtmBridge::new();
        let sent = answering(&bridge, |endpoint, body| {
            if endpoint == "/youtubei/v1/next" {
                return json!({ "contents": { "singleColumnMusicWatchNextResultsRenderer": {
                    "tabbedRenderer": { "watchNextTabbedResultsRenderer": { "tabs": [{
                        "tabRenderer": { "content": { "musicQueueRenderer": { "content": {
                            "playlistPanelRenderer": { "contents": [
                                { "playlistPanelVideoRenderer": { "videoId": "mqgEYRtWMJU" } },
                            ] },
                        } } } },
                    }] } },
                } } });
            }
            if body["browseId"] == "UCartist" {
                return json!({ "header": { "musicImmersiveHeaderRenderer": {
                    "startRadioButton": { "buttonRenderer": { "navigationEndpoint": {
                        "watchEndpoint": { "videoId": "NOMa56y_Was", "playlistId": "RDEMxyz" },
                    } } },
                } } });
            }
            album_with_library_button(false)
        });
        let radio = |context| context_radio(&bridge, context).unwrap();
        assert_eq!(
            radio("ytm:album:MPREb_x"),
            ("RDAMPLOLAK5uy_abc123".into(), "mqgEYRtWMJU".into())
        );
        assert_eq!(
            radio("ytm:playlist:VLPLx"),
            ("RDAMPLPLx".into(), "mqgEYRtWMJU".into())
        );
        assert_eq!(
            sent.lock().unwrap().last().unwrap().1,
            json!({ "playlistId": "RDAMPLPLx", "params": "wAEB", "isAudioOnly": true })
        );
        assert_eq!(
            radio("ytm:artist:UCartist"),
            ("RDEMxyz".into(), "NOMa56y_Was".into())
        );
        assert!(context_radio(&bridge, "spotify:album:x").is_err());
    }

    fn playlist_rows(range: std::ops::Range<usize>) -> Vec<Value> {
        range
            .map(|n| {
                json!({ "musicResponsiveListItemRenderer": {
                    "playlistItemData": {
                        "videoId": format!("video{n:06}"),
                        "playlistSetVideoId": format!("SET{n}"),
                    },
                    "flexColumns": [{ "musicResponsiveListItemFlexColumnRenderer": {
                        "text": { "runs": [{ "text": format!("Song {n}") }] },
                    } }],
                } })
            })
            .collect()
    }

    #[test]
    fn a_playlist_song_moves_before_the_one_at_its_new_place() {
        let bridge = YtmBridge::new();
        let sent = answering(&bridge, |endpoint, body| {
            if endpoint != "/youtubei/v1/browse" {
                return json!({});
            }
            if body["continuation"] == "page2" {
                return json!({ "onResponseReceivedActions": [{
                    "appendContinuationItemsAction": { "continuationItems": playlist_rows(3..5) },
                }] });
            }
            let mut rows = playlist_rows(0..3);
            rows.push(
                json!({ "continuationItemRenderer": { "continuationEndpoint": {
                "continuationCommand": { "token": "page2" },
            } } }),
            );
            json!({ "contents": { "twoColumnBrowseResultsRenderer": { "secondaryContents": {
                "sectionListRenderer": { "contents": [{
                    "musicPlaylistShelfRenderer": { "contents": rows },
                }] },
            } } } })
        });
        let edits = || {
            sent.lock()
                .unwrap()
                .iter()
                .filter(|(endpoint, _)| endpoint.ends_with("edit_playlist"))
                .map(|(_, body)| body["actions"][0].clone())
                .collect::<Vec<_>>()
        };
        // Down the list, up it, and to the end.
        move_playlist_video(&bridge, "VLPLx", "video000000", 0, 2).unwrap();
        move_playlist_video(&bridge, "PLx", "video000004", 4, 1).unwrap();
        move_playlist_video(&bridge, "PLx", "video000001", 1, 4).unwrap();
        let step = "ACTION_MOVE_VIDEO_BEFORE";
        assert_eq!(
            edits(),
            [
                json!({ "action": step, "setVideoId": "SET0", "movedSetVideoIdSuccessor": "SET3" }),
                json!({ "action": step, "setVideoId": "SET4", "movedSetVideoIdSuccessor": "SET1" }),
                json!({ "action": step, "setVideoId": "SET1" }),
            ]
        );
        // The list on screen is out of date.
        assert!(move_playlist_video(&bridge, "PLx", "video000001", 0, 2).is_err());
        assert_eq!(edits().len(), 3);
    }

    type Sent = std::sync::Arc<std::sync::Mutex<Vec<(String, Value)>>>;

    /// Answers each InnerTube request with `answer` and records it.
    fn answering(
        bridge: &YtmBridge,
        answer: impl Fn(&str, &Value) -> Value + Send + Sync + 'static,
    ) -> Sent {
        let sent = Sent::default();
        let (log, host) = (sent.clone(), bridge.clone());
        bridge.attach_transport(std::sync::Arc::new(move |payload: String| {
            let request: Value = serde_json::from_str(&payload)?;
            let endpoint = request["params"]["endpoint"].as_str().unwrap_or_default();
            let body = &request["params"]["body"];
            log.lock().unwrap().push((endpoint.into(), body.clone()));
            let response = json!({
                "type": "rpcResponse",
                "id": request["id"],
                "ok": true,
                "data": answer(endpoint, body),
            });
            host.on_message("https://music.youtube.com/", &response.to_string());
            Ok(())
        }));
        sent
    }
    use serde_json::json;

    #[test]
    fn parses_account_menu_profile_and_rejects_signed_out() {
        assert!(parse_account_profile(&json!({"signedIn": false})).is_none());

        let payload = json!({
            "signedIn": true,
            "accountMenu": {
                "actions": [{
                    "openPopupAction": {
                        "popup": {
                            "multiPageMenuRenderer": {
                                "header": {
                                    "activeAccountHeaderRenderer": {
                                        "accountName": { "runs": [{ "text": "Gio" }] },
                                        "channelHandle": { "runs": [{ "text": "@toxic_cookie" }] },
                                        "accountPhoto": {
                                            "thumbnails": [
                                                { "url": "https://yt3.ggpht.com/avatar=s88", "width": 88, "height": 88 }
                                            ]
                                        }
                                    }
                                }
                            }
                        }
                    }
                }]
            }
        });
        let profile = parse_account_profile(&payload).unwrap();
        assert_eq!(profile.id, "ytm:toxic_cookie");
        assert_eq!(profile.display_name.as_deref(), Some("Gio"));
        assert_eq!(profile.provider, Some(ProviderId::YouTubeMusic));
        assert_eq!(profile.images.len(), 1);
    }

    #[test]
    fn parses_duration_strings() {
        assert_eq!(parse_duration_ms("3:45"), 225_000);
        assert_eq!(parse_duration_ms("1:02:03"), 3_723_000);
        assert_eq!(parse_duration_ms(""), 0);
        assert_eq!(parse_duration_ms("LIVE"), 0);
    }

    #[test]
    fn parses_search_response_songs_albums_artists_and_playlists() {
        let fixture: Value = serde_json::from_str(
            r#"{
            "contents": {
                "tabbedSearchResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "content": {
                                "sectionListRenderer": {
                                    "contents": [
                                        {
                                            "musicShelfRenderer": {
                                                "title": { "runs": [{ "text": "Songs" }] },
                                                "contents": [{
                                                    "musicResponsiveListItemRenderer": {
                                                        "playlistItemData": { "videoId": "4NRXx6U8ABQ" },
                                                        "thumbnail": { "musicThumbnailRenderer": { "thumbnail": { "thumbnails": [
                                                            { "url": "https://lh3.googleusercontent.com/cover=w120", "width": 120 }
                                                        ]}}},
                                                        "badges": [{ "musicInlineBadgeRenderer": { "icon": { "iconType": "MUSIC_EXPLICIT_BADGE" }}}],
                                                        "flexColumns": [
                                                            { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Blinding Lights" }] }}},
                                                            { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [
                                                                { "text": "The Weeknd", "navigationEndpoint": { "browseEndpoint": { "browseId": "UC0WP5P-ufpRfjbNrmOWwLBQ", "browseEndpointContextSupportedConfigs": { "browseEndpointContextMusicConfig": { "pageType": "MUSIC_PAGE_TYPE_ARTIST" }}}}},
                                                                { "text": " • " },
                                                                { "text": "After Hours", "navigationEndpoint": { "browseEndpoint": { "browseId": "MPREb_afterhours", "browseEndpointContextSupportedConfigs": { "browseEndpointContextMusicConfig": { "pageType": "MUSIC_PAGE_TYPE_ALBUM" }}}}},
                                                                { "text": " • " },
                                                                { "text": "3:20" }
                                                            ]}}}
                                                        ]
                                                    }
                                                }]
                                            }
                                        },
                                        {
                                            "musicShelfRenderer": {
                                                "title": { "runs": [{ "text": "Albums" }] },
                                                "contents": [{
                                                    "musicResponsiveListItemRenderer": {
                                                        "navigationEndpoint": { "browseEndpoint": { "browseId": "MPREb_afterhours", "browseEndpointContextSupportedConfigs": { "browseEndpointContextMusicConfig": { "pageType": "MUSIC_PAGE_TYPE_ALBUM" }}}},
                                                        "thumbnail": { "musicThumbnailRenderer": { "thumbnail": { "thumbnails": [{ "url": "https://lh3.googleusercontent.com/alb=w226", "width": 226 }]}}},
                                                        "flexColumns": [
                                                            { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "After Hours" }] }}},
                                                            { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Album" }, { "text": " • " }, { "text": "The Weeknd" }, { "text": " • " }, { "text": "2020" }]}}}
                                                        ]
                                                    }
                                                }]
                                            }
                                        },
                                        {
                                            "musicShelfRenderer": {
                                                "title": { "runs": [{ "text": "Artists" }] },
                                                "contents": [{
                                                    "musicResponsiveListItemRenderer": {
                                                        "navigationEndpoint": { "browseEndpoint": { "browseId": "UC0WP5P-ufpRfjbNrmOWwLBQ", "browseEndpointContextSupportedConfigs": { "browseEndpointContextMusicConfig": { "pageType": "MUSIC_PAGE_TYPE_ARTIST" }}}},
                                                        "flexColumns": [
                                                            { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "The Weeknd" }] }}}
                                                        ]
                                                    }
                                                }]
                                            }
                                        },
                                        {
                                            "musicShelfRenderer": {
                                                "title": { "runs": [{ "text": "Community playlists" }] },
                                                "contents": [{
                                                    "musicResponsiveListItemRenderer": {
                                                        "navigationEndpoint": { "browseEndpoint": { "browseId": "VLPL123456", "browseEndpointContextSupportedConfigs": { "browseEndpointContextMusicConfig": { "pageType": "MUSIC_PAGE_TYPE_PLAYLIST" }}}},
                                                        "flexColumns": [
                                                            { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Synthwave Night" }] }}},
                                                            { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Playlist" }, { "text": " • " }, { "text": "Curator" }]}}}
                                                        ]
                                                    }
                                                }]
                                            }
                                        }
                                    ]
                                }
                            }
                        }
                    }]
                }
            }
        }"#,
        )
        .unwrap();

        let res = parse_search_response(&fixture);
        assert_eq!(res.tracks.len(), 1);
        assert_eq!(res.tracks[0].uri, "ytm:track:4NRXx6U8ABQ");
        assert_eq!(res.tracks[0].name, "Blinding Lights");
        assert_eq!(res.tracks[0].duration_ms, 200_000);
        assert!(res.tracks[0].explicit);
        assert_eq!(
            res.tracks[0].artists[0].id.as_deref(),
            Some("ytm:UC0WP5P-ufpRfjbNrmOWwLBQ")
        );
        assert_eq!(
            res.tracks[0].album.id.as_deref(),
            Some("ytm:MPREb_afterhours")
        );

        assert_eq!(res.albums.len(), 1);
        assert_eq!(res.albums[0].id.as_deref(), Some("ytm:MPREb_afterhours"));
        assert_eq!(res.albums[0].release_date, "2020");

        assert_eq!(res.artists.len(), 1);
        assert_eq!(
            res.artists[0].id.as_deref(),
            Some("ytm:UC0WP5P-ufpRfjbNrmOWwLBQ")
        );

        assert_eq!(res.playlists.len(), 1);
        assert_eq!(res.playlists[0].id, "ytm:PL123456");
        assert_eq!(
            res.playlists[0].owner.display_name.as_deref(),
            Some("Curator")
        );
    }

    #[test]
    fn parses_library_playlists_and_skips_liked_music_pseudo_playlist() {
        let fixture = json!({
            "contents": {
                "singleColumnBrowseResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "content": {
                                "sectionListRenderer": {
                                    "contents": [{
                                        "gridRenderer": {
                                            "items": [
                                                {
                                                    "musicTwoRowItemRenderer": {
                                                        "title": { "runs": [{ "text": "Your Likes" }] },
                                                        "navigationEndpoint": { "browseEndpoint": { "browseId": "VLLM" } }
                                                    }
                                                },
                                                {
                                                    "musicTwoRowItemRenderer": {
                                                        "title": { "runs": [{ "text": "Road Trip" }] },
                                                        "subtitle": { "runs": [{ "text": "Playlist • Gio • 42 songs" }] },
                                                        "navigationEndpoint": { "browseEndpoint": { "browseId": "VLPLroadtrip99" } }
                                                    }
                                                }
                                            ]
                                        }
                                    }]
                                }
                            }
                        }
                    }]
                }
            }
        });
        let lists = parse_library_playlists(&fixture).unwrap();
        assert_eq!(lists.len(), 1);
        assert_eq!(lists[0].id, "ytm:PLroadtrip99");
        assert_eq!(lists[0].name, "Road Trip");
        assert_eq!(lists[0].owner.display_name.as_deref(), Some("Gio"));
    }

    #[test]
    fn playlist_library_distinguishes_an_empty_shelf_from_an_incomplete_response() {
        let response = |section| {
            json!({
                "contents": { "singleColumnBrowseResultsRenderer": { "tabs": [
                    { "tabRenderer": {} },
                    { "tabRenderer": { "content": { "sectionListRenderer": {
                        "contents": [{ "itemSectionRenderer": { "contents": [section] } }]
                    } } } }
                ] } }
            })
        };
        let unavailable = response(json!({ "messageRenderer": {} }));
        assert!(parse_library_playlists(&unavailable).is_err());
        let empty = response(json!({ "gridRenderer": { "items": [] } }));
        assert!(parse_library_playlists(&empty).unwrap().is_empty());
    }

    #[test]
    fn parses_playlist_page_and_continuation_token() {
        let fixture = json!({
            "contents": {
                "twoColumnBrowseResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "content": {
                                "sectionListRenderer": {
                                    "contents": [{
                                        "musicResponsiveHeaderRenderer": {
                                            "title": { "runs": [{ "text": "Road Trip" }] },
                                            "subtitle": { "runs": [{ "text": "Playlist • 2026" }] },
                                            "straplineTextOne": { "runs": [{ "text": "Gio" }] }
                                        }
                                    }]
                                }
                            }
                        }
                    }],
                    "secondaryContents": {
                        "sectionListRenderer": {
                            "contents": [{
                                "musicPlaylistShelfRenderer": {
                                    "continuations": [{
                                        "nextContinuationData": { "continuation": "NEXT_TOKEN_1" }
                                    }],
                                    "contents": [{
                                        "musicResponsiveListItemRenderer": {
                                            "playlistItemData": { "videoId": "dQw4w9WgXcQ" },
                                            "flexColumns": [
                                                { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Never Gonna Give You Up" }] }}},
                                                { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Rick Astley" }] }}}
                                            ],
                                            "fixedColumns": [
                                                { "musicResponsiveListItemFixedColumnRenderer": { "text": { "runs": [{ "text": "3:33" }] }}}
                                            ]
                                        }
                                    }]
                                }
                            }]
                        }
                    }
                }
            }
        });
        let (info, tracks, next) = parse_playlist_page("playlist:ytm:PLroadtrip99", &fixture);
        assert_eq!(info.title, "Road Trip");
        assert_eq!(info.playlist.unwrap().owner, "Gio");
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].uri, "ytm:track:dQw4w9WgXcQ");
        assert_eq!(tracks[0].duration_ms, 213_000);
        assert_eq!(next.as_deref(), Some("NEXT_TOKEN_1"));
    }

    #[test]
    fn parses_timed_lyrics_model() {
        let fixture = json!({
            "contents": {
                "elementRenderer": {
                    "newElement": {
                        "type": {
                            "componentType": {
                                "model": {
                                    "timedLyricsModel": {
                                        "lyricsData": {
                                            "sourceMessage": "Source: Musixmatch",
                                            "timedLyricsData": [
                                                {
                                                    "lyricLine": "I've been tryna call",
                                                    "cueRange": {
                                                        "startTimeMilliseconds": "13500",
                                                        "endTimeMilliseconds": "16200"
                                                    }
                                                },
                                                {
                                                    "lyricLine": "   ",
                                                    "cueRange": {
                                                        "startTimeMilliseconds": "16200",
                                                        "endTimeMilliseconds": "17000"
                                                    }
                                                },
                                                {
                                                    "lyricLine": "I've been on my own for long enough",
                                                    "cueRange": {
                                                        "startTimeMilliseconds": "17000",
                                                        "endTimeMilliseconds": "21000"
                                                    }
                                                }
                                            ]
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        });
        let lyrics = parse_timed_lyrics(&fixture, 200_000).unwrap();
        assert!(lyrics.synced);
        assert_eq!(lyrics.source, "YouTube Music (Source: Musixmatch)");
        assert_eq!(lyrics.lines.len(), 2);
        assert_eq!(lyrics.lines[0].start_ms, 13_500);
        assert_eq!(lyrics.lines[0].end_ms, 16_200);
        assert_eq!(lyrics.lines[0].text, "I've been tryna call");
        assert_eq!(lyrics.lines[1].start_ms, 17_000);
    }

    #[test]
    fn parses_home_feed_carousels_and_quick_picks() {
        let fixture: Value = serde_json::from_str(
            r#"{
            "contents": {
                "singleColumnBrowseResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "content": {
                                "sectionListRenderer": {
                                    "contents": [
                                        {
                                            "musicCarouselShelfRenderer": {
                                                "header": {
                                                    "musicCarouselShelfBasicHeaderRenderer": {
                                                        "title": { "runs": [{ "text": "Quick picks" }] },
                                                        "strapline": { "runs": [{ "text": "START RADIO FROM A SONG" }] }
                                                    }
                                                },
                                                "contents": [{
                                                    "musicResponsiveListItemRenderer": {
                                                        "playlistItemData": { "videoId": "4NRXx6U8ABQ" },
                                                        "flexColumns": [
                                                            { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Blinding Lights" }] }}},
                                                            { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "The Weeknd" }] }}}
                                                        ]
                                                    }
                                                }]
                                            }
                                        },
                                        {
                                            "musicCarouselShelfRenderer": {
                                                "header": {
                                                    "musicCarouselShelfBasicHeaderRenderer": {
                                                        "title": { "runs": [{ "text": "Recommended albums" }] }
                                                    }
                                                },
                                                "contents": [{
                                                    "musicTwoRowItemRenderer": {
                                                        "title": { "runs": [{ "text": "After Hours" }] },
                                                        "subtitle": { "runs": [{ "text": "Album • The Weeknd" }] },
                                                        "navigationEndpoint": {
                                                            "browseEndpoint": { "browseId": "MPREb_afterhours" }
                                                        }
                                                    }
                                                }]
                                            }
                                        }
                                    ]
                                }
                            }
                        }
                    }]
                }
            }
        }"#,
        )
        .unwrap();
        let page = parse_home_page("acc", &fixture);
        assert_eq!(page.sections.len(), 2);
        assert_eq!(page.sections[0].title, "Quick picks");
        assert_eq!(page.sections[0].items[0].uri, "ytm:track:4NRXx6U8ABQ");
        assert_eq!(page.sections[1].title, "Recommended albums");
        assert_eq!(
            page.sections[1].items[0].route,
            "album:ytm:MPREb_afterhours"
        );
    }

    #[test]
    fn submissions_allow_audio_tracks_only() {
        use crate::providers::ytm::YtmVideoType;

        assert!(check_submission_type(YtmVideoType::MusicAudio).is_ok());
        for kind in [
            "MUSIC_VIDEO_TYPE_OMV",
            "MUSIC_VIDEO_TYPE_UGC",
            "MUSIC_VIDEO_TYPE_PODCAST_EPISODE",
            "MUSIC_VIDEO_TYPE_PRIVATELY_OWNED_TRACK",
            "",
        ] {
            assert!(check_submission_type(YtmVideoType::from_ytm_str(kind)).is_err());
        }
    }

    #[test]
    fn album_artwork_uses_the_cropped_thumbnail_in_a_legacy_header() {
        let album = json!({
            "header": {
                "musicDetailHeaderRenderer": {
                    "thumbnail": {
                        "croppedSquareThumbnailRenderer": {
                            "thumbnail": { "thumbnails": [{
                                "url": "https://lh3.googleusercontent.com/album=w226-h226",
                                "width": 226
                            }]}
                        }
                    }
                }
            }
        });
        let (info, _) = parse_album_page("MPREb_album", &album);
        assert_eq!(
            info.images[0].url,
            "https://lh3.googleusercontent.com/album=w226-h226"
        );
    }

    #[test]
    fn parses_album_and_artist_pages_and_library_and_history() {
        let album_fixture: Value = serde_json::from_str(
            r#"{
            "contents": {
                "twoColumnBrowseResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "content": {
                                "sectionListRenderer": {
                                    "contents": [{
                                        "musicResponsiveHeaderRenderer": {
                                            "title": { "runs": [{ "text": "After Hours" }] },
                                            "subtitle": { "runs": [{ "text": "Album • 2020" }] },
                                            "thumbnail": {
                                                "musicThumbnailRenderer": {
                                                    "thumbnail": { "thumbnails": [{
                                                        "url": "https://lh3.googleusercontent.com/afterhours=w226-h226",
                                                        "width": 226
                                                    }]}
                                                }
                                            },
                                            "straplineTextOne": {
                                                "runs": [{
                                                    "text": "The Weeknd",
                                                    "navigationEndpoint": { "browseEndpoint": { "browseId": "UC0WP5P-ufpRfjbNrmOWwLBQ" }}
                                                }]
                                            }
                                        }
                                    }]
                                }
                            }
                        }
                    }],
                    "secondaryContents": {
                        "sectionListRenderer": {
                            "contents": [{
                                "musicShelfRenderer": {
                                    "contents": [{
                                        "musicResponsiveListItemRenderer": {
                                            "playlistItemData": { "videoId": "4NRXx6U8ABQ" },
                                            "flexColumns": [
                                                { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Blinding Lights" }] }}}
                                            ],
                                            "fixedColumns": [
                                                { "musicResponsiveListItemFixedColumnRenderer": { "text": { "runs": [{ "text": "3:20" }] }}}
                                            ]
                                        }
                                    }]
                                }
                            }]
                        }
                    }
                }
            }
        }"#,
        )
        .unwrap();
        let (album_info, album_tracks) = parse_album_page("MPREb_afterhours", &album_fixture);
        assert_eq!(album_info.key, "album:ytm:MPREb_afterhours");
        assert_eq!(album_info.title, "After Hours");
        assert_eq!(album_info.album.as_ref().unwrap().release_date, "2020");
        assert_eq!(
            album_info.images[0].url,
            "https://lh3.googleusercontent.com/afterhours=w226-h226"
        );
        assert_eq!(album_tracks.len(), 1);
        assert_eq!(album_tracks[0].artists[0].name, "The Weeknd");
        assert_eq!(album_tracks[0].album.name, "After Hours");

        let artist_fixture: Value = serde_json::from_str(
            r#"{
            "header": {
                "musicImmersiveHeaderRenderer": {
                    "title": { "runs": [{ "text": "The Weeknd" }] },
                    "description": { "runs": [{ "text": "Canadian singer and songwriter." }] }
                }
            },
            "contents": {
                "singleColumnBrowseResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "content": {
                                "sectionListRenderer": {
                                    "contents": [
                                        {
                                            "musicShelfRenderer": {
                                                "contents": [{
                                                    "musicResponsiveListItemRenderer": {
                                                        "playlistItemData": { "videoId": "4NRXx6U8ABQ" },
                                                        "flexColumns": [
                                                            { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Blinding Lights" }] }}}
                                                        ]
                                                    }
                                                }]
                                            }
                                        },
                                        {
                                            "musicCarouselShelfRenderer": {
                                                "header": { "musicCarouselShelfBasicHeaderRenderer": { "title": { "runs": [{ "text": "Albums" }] }}},
                                                "contents": [{
                                                    "musicTwoRowItemRenderer": {
                                                        "title": { "runs": [{ "text": "After Hours" }] },
                                                        "subtitle": { "runs": [{ "text": "2020" }] },
                                                        "navigationEndpoint": { "browseEndpoint": { "browseId": "MPREb_afterhours" }}
                                                    }
                                                }]
                                            }
                                        }
                                    ]
                                }
                            }
                        }
                    }]
                }
            }
        }"#,
        )
        .unwrap();
        let (artist_info, artist_tracks) =
            parse_artist_page("UC0WP5P-ufpRfjbNrmOWwLBQ", &artist_fixture);
        assert_eq!(artist_info.key, "artist:ytm:UC0WP5P-ufpRfjbNrmOWwLBQ");
        assert_eq!(artist_info.title, "The Weeknd");
        assert_eq!(artist_tracks.len(), 1);
        let overview = artist_info.overview.unwrap();
        assert!(overview.details_loaded);
        assert_eq!(overview.discography.albums.len(), 1);
        assert_eq!(overview.discography.albums[0].name, "After Hours");

        let history_fixture: Value = serde_json::from_str(
            r#"{
            "contents": {
                "singleColumnBrowseResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "content": {
                                "sectionListRenderer": {
                                    "contents": [{
                                        "musicShelfRenderer": {
                                            "contents": [{
                                                "musicResponsiveListItemRenderer": {
                                                    "playlistItemData": { "videoId": "dQw4w9WgXcQ" },
                                                    "flexColumns": [
                                                        { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Never Gonna Give You Up" }] }}},
                                                        { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Rick Astley" }] }}}
                                                    ]
                                                }
                                            }]
                                        }
                                    }]
                                }
                            }
                        }
                    }]
                }
            }
        }"#,
        )
        .unwrap();
        let history = parse_history_tracks(&history_fixture);
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].uri, "ytm:track:dQw4w9WgXcQ");
    }

    #[test]
    fn parses_2026_item_section_search_results_and_counts() {
        let fixture = json!({
            "contents": {
                "tabbedSearchResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "content": {
                                "sectionListRenderer": {
                                    "contents": [
                                        {
                                            "musicCardShelfRenderer": {
                                                "title": { "runs": [{
                                                    "text": "Lone Digger",
                                                    "navigationEndpoint": { "watchEndpoint": { "videoId": "UbQgXeY_zi4" } }
                                                }]},
                                                "subtitle": { "runs": [
                                                    { "text": "Video" },
                                                    { "text": " • " },
                                                    {
                                                        "text": "Caravan Palace",
                                                        "navigationEndpoint": {
                                                            "browseEndpoint": {
                                                                "browseId": "UCsTrW47mJCkgGMM1PzP2FlA",
                                                                "browseEndpointContextSupportedConfigs": {
                                                                    "browseEndpointContextMusicConfig": { "pageType": "MUSIC_PAGE_TYPE_ARTIST" }
                                                                }
                                                            }
                                                        }
                                                    },
                                                    { "text": " • " },
                                                    { "text": "2:51" }
                                                ]}
                                            }
                                        },
                                        {
                                            "itemSectionRenderer": {
                                                "contents": [{
                                                    "musicResponsiveListItemRenderer": {
                                                        "playlistItemData": { "videoId": "07xkAINJS44" },
                                                        "flexColumns": [
                                                            { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Lone Digger" }] }}},
                                                            { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Caravan Palace" }, { "text": " • " }, { "text": "3:50" }] }}}
                                                        ]
                                                    }
                                                }]
                                            }
                                        },
                                        {
                                            "itemSectionRenderer": {
                                                "contents": [{
                                                    "musicResponsiveListItemRenderer": {
                                                        "navigationEndpoint": {
                                                            "browseEndpoint": {
                                                                "browseId": "UCsTrW47mJCkgGMM1PzP2FlA",
                                                                "browseEndpointContextSupportedConfigs": {
                                                                    "browseEndpointContextMusicConfig": { "pageType": "MUSIC_PAGE_TYPE_ARTIST" }
                                                                }
                                                            }
                                                        },
                                                        "flexColumns": [
                                                            { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Caravan Palace" }] }}}
                                                        ]
                                                    }
                                                }]
                                            }
                                        }
                                    ]
                                }
                            }
                        }
                    }]
                }
            }
        });
        let res = parse_search_response(&fixture);
        assert_eq!(res.tracks.len(), 2);
        assert_eq!(
            res.tracks[0].artists[0].id.as_deref(),
            Some("ytm:UCsTrW47mJCkgGMM1PzP2FlA")
        );
        assert_eq!(res.tracks[1].uri, "ytm:track:07xkAINJS44");
        assert_eq!(res.artists.len(), 1);
        assert_eq!(res.artists[0].name, "Caravan Palace");

        assert_eq!(parse_count_label("6.33M monthly audience"), Some(6_330_000));
        assert_eq!(parse_count_label("1.83M"), Some(1_830_000));
        assert_eq!(parse_count_label("12.5K subscribers"), Some(12_500));
        assert_eq!(parse_count_label("45,200"), Some(45_200));
        assert_eq!(parse_count_label(""), None);
    }

    #[test]
    fn parses_search_suggestions_terms_and_items() {
        let fixture = json!({
            "contents": [{
                "searchSuggestionsSectionRenderer": {
                    "contents": [
                        {
                            "searchSuggestionRenderer": {
                                "suggestion": { "runs": [{ "text": "lone digger caravan palace" }] },
                                "navigationEndpoint": { "searchEndpoint": { "query": "lone digger caravan palace" } }
                            }
                        },
                        {
                            "musicResponsiveListItemRenderer": {
                                "playlistItemData": { "videoId": "07xkAINJS44" },
                                "flexColumns": [
                                    { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Lone Digger" }] }}},
                                    { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Caravan Palace" }] }}}
                                ]
                            }
                        }
                    ]
                }
            }]
        });
        let sugg = parse_search_suggestions(&fixture);
        assert_eq!(sugg.terms, vec!["lone digger caravan palace"]);
        assert_eq!(sugg.results.tracks.len(), 1);
        assert_eq!(sugg.results.top_results, vec!["ytm:track:07xkAINJS44"]);
    }

    #[test]
    fn parses_2026_playlist_continuation_and_plays() {
        let page1 = json!({
            "contents": {
                "twoColumnBrowseResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "content": {
                                "sectionListRenderer": {
                                    "contents": [{
                                        "musicResponsiveHeaderRenderer": {
                                            "title": { "runs": [{ "text": "Favorite Songs" }] },
                                            "subtitle": { "runs": [{ "text": "Playlist • 2025" }] },
                                            "secondSubtitle": { "runs": [{ "text": "2,541 songs" }, { "text": " • " }, { "text": "12K views" }] }
                                        }
                                    }]
                                }
                            }
                        }
                    }],
                    "secondaryContents": {
                        "sectionListRenderer": {
                            "contents": [{
                                "musicPlaylistShelfRenderer": {
                                    "contents": [
                                        {
                                            "musicResponsiveListItemRenderer": {
                                                "playlistItemData": { "videoId": "dQw4w9WgXcQ", "playlistSetVideoId": "SET1" },
                                                "flexColumns": [
                                                    { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Never Gonna Give You Up" }] }}},
                                                    { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Rick Astley" }, { "text": " • " }, { "text": "1.5B views" }] }}}
                                                ]
                                            }
                                        },
                                        {
                                            "continuationItemRenderer": {
                                                "continuationEndpoint": {
                                                    "continuationCommand": { "token": "TOKEN_PAGE_2" }
                                                }
                                            }
                                        }
                                    ]
                                }
                            }]
                        }
                    }
                }
            }
        });
        let (info, tracks, plays, next) =
            parse_playlist_page_with_plays("playlist:ytm:PL123", &page1);
        assert_eq!(info.title, "Favorite Songs");
        assert!(info.subtitle.contains("2,541 songs"));
        assert!(info.subtitle.contains("12K views"));
        assert_eq!(
            info.playlist.as_ref().and_then(|p| p.total_tracks),
            Some(2_541)
        );
        assert_eq!(tracks.len(), 1);
        assert_eq!(
            plays.get("ytm:track:dQw4w9WgXcQ").copied(),
            Some(1_500_000_000)
        );
        assert_eq!(next.as_deref(), Some("TOKEN_PAGE_2"));

        let page2 = json!({
            "onResponseReceivedActions": [{
                "appendContinuationItemsAction": {
                    "continuationItems": [
                        {
                            "musicResponsiveListItemRenderer": {
                                "playlistItemData": { "videoId": "07xkAINJS44", "playlistSetVideoId": "SET2" },
                                "flexColumns": [
                                    { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Lone Digger" }] }}},
                                    { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Caravan Palace • 420M plays" }] }}}
                                ]
                            }
                        },
                        {
                            "continuationItemRenderer": {
                                "continuationEndpoint": {
                                    "continuationCommand": { "token": "TOKEN_PAGE_3" }
                                }
                            }
                        }
                    ]
                }
            }]
        });
        let (_, tracks2, plays2, next2) =
            parse_playlist_page_with_plays("playlist:ytm:PL123", &page2);
        assert_eq!(tracks2.len(), 1);
        assert_eq!(tracks2[0].uri, "ytm:track:07xkAINJS44");
        assert_eq!(
            plays2.get("ytm:track:07xkAINJS44").copied(),
            Some(420_000_000)
        );
        assert_eq!(next2.as_deref(), Some("TOKEN_PAGE_3"));
    }

    #[test]
    fn parses_explore_shelves_and_moods_and_genres() {
        let explore = json!({
            "contents": {
                "singleColumnBrowseResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "content": {
                                "sectionListRenderer": {
                                    "contents": [
                                        {
                                            "musicCarouselShelfRenderer": {
                                                "header": { "musicCarouselShelfBasicHeaderRenderer": { "title": { "runs": [{ "text": "New albums & singles" }] } } },
                                                "contents": [{
                                                    "musicTwoRowItemRenderer": {
                                                        "title": { "runs": [{ "text": "City Blue" }] },
                                                        "subtitle": { "runs": [{ "text": "Single" }, { "text": " • " }, { "text": "Mili" }] },
                                                        "navigationEndpoint": { "browseEndpoint": { "browseId": "MPREb_cityblue" } }
                                                    }
                                                }]
                                            }
                                        },
                                        {
                                            "musicCarouselShelfRenderer": {
                                                "header": { "musicCarouselShelfBasicHeaderRenderer": { "title": { "runs": [{ "text": "Moods & genres" }] } } },
                                                "contents": [{
                                                    "musicNavigationButtonRenderer": {
                                                        "buttonText": { "runs": [{ "text": "J-Pop" }] },
                                                        "solid": { "leftStripeColor": 4294924032u64 },
                                                        "clickCommand": {
                                                            "browseEndpoint": {
                                                                "browseId": "FEmusic_moods_and_genres_category",
                                                                "params": "ggMPOg1uX1JOQWZFeDByc2Jm"
                                                            }
                                                        }
                                                    }
                                                }]
                                            }
                                        },
                                        {
                                            "musicCarouselShelfRenderer": {
                                                "header": { "musicCarouselShelfBasicHeaderRenderer": { "title": { "runs": [{ "text": "Popular episodes" }] } } },
                                                "contents": [{
                                                    "musicTwoRowItemRenderer": {
                                                        "title": { "runs": [{ "text": "Some Podcast" }] },
                                                        "navigationEndpoint": { "watchEndpoint": { "videoId": "dQw4w9WgXcQ" } }
                                                    }
                                                }]
                                            }
                                        },
                                        {
                                            "musicCarouselShelfRenderer": {
                                                "header": { "musicCarouselShelfBasicHeaderRenderer": { "title": { "runs": [{ "text": "Trending" }] } } },
                                                "contents": [{
                                                    "musicResponsiveListItemRenderer": {
                                                        "playlistItemData": { "videoId": "07xkAINJS44" },
                                                        "flexColumns": [
                                                            { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Lone Digger" }] }}},
                                                            { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Caravan Palace" }, { "text": " • " }, { "text": "10M views" }] }}}
                                                        ]
                                                    }
                                                }]
                                            }
                                        }
                                    ]
                                }
                            }
                        }
                    }]
                }
            }
        });
        let shelves = parse_explore_sections(&explore);
        let titles: Vec<_> = shelves.iter().map(|s| s.title.as_str()).collect();
        assert_eq!(titles, vec!["New albums & singles", "Trending"]);
        assert_eq!(shelves[1].items[0].subtitle, "Caravan Palace · 10M views");

        let moods = parse_moods_and_genres(&explore);
        assert_eq!(moods.len(), 1);
        assert_eq!(moods[0].id, "ytm:ggMPOg1uX1JOQWZFeDByc2Jm");
        assert_eq!(moods[0].title, "J-Pop");
        assert_eq!(moods[0].color, "#ff5700");

        let cat_page = parse_category_page(
            &json!({ "header": { "musicHeaderRenderer": { "title": { "runs": [{ "text": "J-Pop" }] } } } }),
            cached_category_color("ggMPOg1uX1JOQWZFeDByc2Jm").as_deref(),
        );
        assert_eq!(cat_page.title, "J-Pop");
        assert_eq!(cat_page.color, "#ff5700");
    }

    #[test]
    fn resolves_official_artist_channel_for_subscription_and_parses_credits_and_release_date() {
        let artist_page = json!({
            "header": {
                "musicImmersiveHeaderRenderer": {
                    "title": { "runs": [{ "text": "Caravan Palace" }] },
                    "subscriptionButton": {
                        "subscribeButtonRenderer": {
                            "channelId": "UCKH9HfYY_GEcyltl2mbD5lA",
                            "subscribed": true,
                            "onSubscribeEndpoints": [{
                                "subscribeEndpoint": {
                                    "channelIds": ["UCKH9HfYY_GEcyltl2mbD5lA"],
                                    "params": "EgIIAg=="
                                }
                            }]
                        }
                    }
                }
            }
        });
        assert_eq!(parse_artist_subscribed(&artist_page), Some(true));
        let (sub_ids, sub_params) = parse_subscribe_target(&artist_page, true).unwrap();
        assert_eq!(sub_ids, vec!["UCKH9HfYY_GEcyltl2mbD5lA"]);
        assert_eq!(sub_params.as_deref(), Some("EgIIAg=="));
        let (unsub_ids, _) = parse_subscribe_target(&artist_page, false).unwrap();
        assert_eq!(unsub_ids, vec!["UCKH9HfYY_GEcyltl2mbD5lA"]);

        let desc = "Provided to YouTube by Wagram\n\nLone Digger · Caravan Palace\n\n℗ 2015 Cafe de la Danse\n\nReleased on: 2015-10-16\n\nProducer: Hugues Payen\nComposer: Zoé Colotis\nLyricist: Zoé Colotis\nMain Artist: Caravan Palace\n";
        assert_eq!(
            parse_release_date(desc, Some("2020-01-01")).as_deref(),
            Some("2015-10-16")
        );
        assert_eq!(
            parse_release_date("No release line", Some("2018-06-12T00:00:00Z")).as_deref(),
            Some("2018-06-12")
        );

        let credits = parse_track_credits(&json!({
            "title": "Lone Digger",
            "author": "Caravan Palace - Topic",
            "channelId": "UCsTrW47mJCkgGMM1PzP2FlA",
            "description": desc,
        }));
        assert_eq!(credits.name, "Lone Digger");
        assert_eq!(credits.groups.len(), 3);
        assert_eq!(credits.groups[0].name, "Performed by");
        assert_eq!(
            credits.groups[0].credits[0].uri.as_deref(),
            Some("ytm:artist:UCsTrW47mJCkgGMM1PzP2FlA")
        );
        assert_eq!(credits.groups[1].name, "Written by");
        assert_eq!(
            credits.groups[1].credits[0].roles,
            vec!["Composer", "Lyricist"]
        );
        assert_eq!(credits.groups[2].name, "Produced by");
        assert_eq!(credits.sources, vec!["Wagram", "℗ 2015 Cafe de la Danse"]);
    }

    #[test]
    fn caches_playlist_watch_endpoints_and_sanitizes_radio_ids() {
        let playlist_page = json!({
            "contents": {
                "twoColumnBrowseResultsRenderer": {
                    "secondaryContents": {
                        "sectionListRenderer": {
                            "contents": [{
                                "musicPlaylistShelfRenderer": {
                                    "contents": [
                                        {
                                            "musicResponsiveListItemRenderer": {
                                                "playlistItemData": {
                                                    "playlistSetVideoId": "SETVID_01",
                                                    "videoId": "vidTrack001"
                                                },
                                                "overlay": {
                                                    "musicItemThumbnailOverlayRenderer": {
                                                        "content": {
                                                            "musicPlayButtonRenderer": {
                                                                "playNavigationEndpoint": {
                                                                    "watchEndpoint": {
                                                                        "videoId": "vidTrack001",
                                                                        "playlistId": "PLTestCache",
                                                                        "index": 0,
                                                                        "playlistSetVideoId": "SETVID_01",
                                                                        "params": "wAEB"
                                                                    }
                                                                }
                                                            }
                                                        }
                                                    }
                                                },
                                                "flexColumns": [{
                                                    "musicResponsiveListItemFlexColumnRenderer": {
                                                        "text": { "runs": [{ "text": "Track One" }] }
                                                    }
                                                }]
                                            }
                                        },
                                        {
                                            "musicResponsiveListItemRenderer": {
                                                "playlistItemData": {
                                                    "playlistSetVideoId": "SETVID_02",
                                                    "videoId": "vidTrack002"
                                                },
                                                "overlay": {
                                                    "musicItemThumbnailOverlayRenderer": {
                                                        "content": {
                                                            "musicPlayButtonRenderer": {
                                                                "playNavigationEndpoint": {
                                                                    "watchEndpoint": {
                                                                        "videoId": "vidTrack002",
                                                                        "playlistId": "RDAMVMvidTrack002",
                                                                        "params": "OAI%3D"
                                                                    }
                                                                }
                                                            }
                                                        }
                                                    }
                                                },
                                                "flexColumns": [{
                                                    "musicResponsiveListItemFlexColumnRenderer": {
                                                        "text": { "runs": [{ "text": "Track Two" }] }
                                                    }
                                                }]
                                            }
                                        }
                                    ]
                                }
                            }]
                        }
                    }
                }
            }
        });

        let (_, tracks, _, _) =
            parse_playlist_page_with_plays("playlist:ytm:PLTestCache", &playlist_page);
        assert_eq!(tracks.len(), 2);

        let ep1 = cached_playlist_watch_endpoint("VLPLTestCache", "vidTrack001")
            .expect("should cache native playlist watchEndpoint");
        assert_eq!(ep1["playlistId"], "PLTestCache");
        assert_eq!(ep1["playlistSetVideoId"], "SETVID_01");
        assert_eq!(ep1["index"], 0);
        assert_eq!(ep1["params"], "wAEB");

        let ep2 = cached_playlist_watch_endpoint("PLTestCache", "vidTrack002")
            .expect("should sanitize RDAM radio playlistId");
        assert_eq!(ep2["playlistId"], "PLTestCache");
        assert_eq!(ep2["playlistSetVideoId"], "SETVID_02");
        assert!(ep2.get("params").is_none());
    }

    #[test]
    fn parses_home_continuation_sections_and_watch_playlist_cards() {
        let page1 = json!({
            "contents": {
                "singleColumnBrowseResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "content": {
                                "sectionListRenderer": {
                                    "continuations": [{
                                        "nextContinuationData": { "continuation": "HOME_CONT_2" }
                                    }],
                                    "contents": [{
                                        "musicCarouselShelfRenderer": {
                                            "header": {
                                                "musicCarouselShelfBasicHeaderRenderer": {
                                                    "title": { "runs": [{ "text": "Listen again" }] }
                                                }
                                            },
                                            "contents": [{
                                                "musicTwoRowItemRenderer": {
                                                    "title": { "runs": [{ "text": "Supermix" }] },
                                                    "subtitle": { "runs": [{ "text": "Caravan Palace" }] },
                                                    "navigationEndpoint": {
                                                        "watchPlaylistEndpoint": {
                                                            "playlistId": "RDTMAK5uy_mix"
                                                        }
                                                    }
                                                }
                                            }]
                                        }
                                    }]
                                }
                            }
                        }
                    }]
                }
            }
        });
        let (s1, tok1) = parse_home_sections_page(&page1, 0);
        assert_eq!(s1.len(), 1);
        assert_eq!(s1[0].title, "Listen again");
        assert_eq!(s1[0].items[0].uri, "ytm:playlist:RDTMAK5uy_mix");
        assert_eq!(tok1.as_deref(), Some("HOME_CONT_2"));

        let page2 = json!({
            "continuationContents": {
                "sectionListContinuation": {
                    "contents": [
                        {
                            "musicCarouselShelfRenderer": {
                                "header": {
                                    "musicCarouselShelfBasicHeaderRenderer": {
                                        "title": { "runs": [{ "text": "Forgotten favorites" }] }
                                    }
                                },
                                "contents": [{
                                    "musicTwoRowItemRenderer": {
                                        "title": { "runs": [{ "text": "Lone Digger" }] },
                                        "subtitle": {
                                            "runs": [{
                                                "text": "Caravan Palace",
                                                "navigationEndpoint": {
                                                    "browseEndpoint": { "browseId": "UCKH9HfYY_GEcyltl2mbD5lA" }
                                                }
                                            }]
                                        },
                                        "navigationEndpoint": {
                                            "watchEndpoint": { "videoId": "UbQgXeY_zi4" }
                                        }
                                    }
                                }]
                            }
                        },
                        {
                            "musicCarouselShelfRenderer": {
                                "header": {
                                    "musicCarouselShelfBasicHeaderRenderer": {
                                        "title": { "runs": [{ "text": "Popular podcasts" }] }
                                    }
                                },
                                "contents": []
                            }
                        }
                    ]
                }
            }
        });
        let (s2, tok2) = parse_home_sections_page(&page2, s1.len());
        assert_eq!(s2.len(), 1);
        assert_eq!(s2[0].title, "Forgotten favorites");
        assert_eq!(s2[0].items[0].uri, "ytm:track:UbQgXeY_zi4");
        assert_eq!(s2[0].items[0].route, "artist:ytm:UCKH9HfYY_GEcyltl2mbD5lA");
        assert!(tok2.is_none());
    }

    #[test]
    fn parses_history_tracks_with_valid_descending_rfc3339_timestamps() {
        let history = json!({
            "contents": {
                "singleColumnBrowseResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "content": {
                                "sectionListRenderer": {
                                    "contents": [
                                        {
                                            "musicShelfRenderer": {
                                                "title": { "runs": [{ "text": "Today" }] },
                                                "contents": [{
                                                    "musicResponsiveListItemRenderer": {
                                                        "playlistItemData": { "videoId": "dQw4w9WgXcQ" },
                                                        "flexColumns": [{
                                                            "musicResponsiveListItemFlexColumnRenderer": {
                                                                "text": { "runs": [{ "text": "Never Gonna Give You Up" }] }
                                                            }
                                                        }]
                                                    }
                                                }]
                                            }
                                        },
                                        {
                                            "itemSectionRenderer": {
                                                "contents": [{
                                                    "musicShelfRenderer": {
                                                        "title": { "runs": [{ "text": "Yesterday" }] },
                                                        "contents": [{
                                                            "musicResponsiveListItemRenderer": {
                                                                "playlistItemData": { "videoId": "UbQgXeY_zi4" },
                                                                "flexColumns": [{
                                                                    "musicResponsiveListItemFlexColumnRenderer": {
                                                                        "text": { "runs": [{ "text": "Lone Digger" }] }
                                                                    }
                                                                }]
                                                            }
                                                        }]
                                                    }
                                                }]
                                            }
                                        }
                                    ]
                                }
                            }
                        }
                    }]
                }
            }
        });
        let tracks = parse_history_tracks(&history);
        assert_eq!(tracks.len(), 2);
        let ts0 = tracks[0].added_at.as_str();
        let ts1 = tracks[1].added_at.as_str();
        assert!(ts0.ends_with('Z') && ts0.contains('T'));
        assert!(ts1.ends_with('Z') && ts1.contains('T'));
        assert!(
            ts0 > ts1,
            "Today timestamp should sort newer than Yesterday"
        );
    }

    #[test]
    fn a_track_lists_each_of_its_artists() {
        let details: YtmVideoDetails = serde_json::from_value(json!({
            "videoId": "230sI_WxO7Y", "title": "Try Everything", "author": "Shakira",
            "channelId": "UCshakira", "videoType": "MUSIC_AUDIO",
            "artists": [{ "id": "UCshakira", "name": "Shakira" }, { "id": null, "name": "Disney" }]
        }))
        .unwrap();
        let item: YtmQueueItem = serde_json::from_value(json!({
            "videoId": "230sI_WxO7Y", "title": "Try Everything",
            "author": "Shakira a\u{a0}Disney",
            "artists": [{ "id": "UCshakira", "name": "Shakira" }, { "id": null, "name": "Disney" }]
        }))
        .unwrap();
        for track in [video_details_to_track(&details), queue_item_to_track(&item)] {
            let names: Vec<_> = track.artists.iter().map(|one| one.name.as_str()).collect();
            assert_eq!(names, ["Shakira", "Disney"]);
            assert_eq!(track.artists[0].uri, "ytm:artist:UCshakira");
            assert_eq!(track.artists[1].id, None);
        }

        let upload = YtmVideoDetails {
            video_id: "nHlzLv_a6bs".into(),
            title: "SILLYCOW - Try Everything".into(),
            author: "SILLYCOW".into(),
            channel_id: Some("UCuploader".into()),
            ..Default::default()
        };
        let track = video_details_to_track(&upload);
        assert_eq!(track.name, "Try Everything");
        assert_eq!(track.artists.len(), 1);
        assert_eq!(track.artists[0].uri, "ytm:artist:UCuploader");
    }

    #[test]
    fn the_english_page_names_each_artist() {
        let link = |page: &str, id: &str| {
            json!({ "browseEndpoint": { "browseId": id, "browseEndpointContextSupportedConfigs": {
                "browseEndpointContextMusicConfig": { "pageType": page } } } })
        };
        let next = |kind: &str, byline: Value| {
            json!({ "contents": { "singleColumnMusicWatchNextResultsRenderer": { "tabbedRenderer": {
                "watchNextTabbedResultsRenderer": { "tabs": [{ "tabRenderer": { "content": {
                "musicQueueRenderer": { "content": { "playlistPanelRenderer": { "contents": [{
                "playlistPanelVideoRenderer": {
                    "videoId": "230sI_WxO7Y",
                    "title": { "runs": [{ "text": "Try Everything" }] },
                    "lengthText": { "runs": [{ "text": "3:17" }] },
                    "longBylineText": { "runs": byline },
                    "navigationEndpoint": { "watchEndpoint": { "watchEndpointMusicSupportedConfigs": {
                        "watchEndpointMusicConfig": { "musicVideoType": kind } } } }
                } }] } } } } } }] } } } } })
        };
        let song = next(
            "MUSIC_VIDEO_TYPE_ATV",
            json!([
                { "text": "Shakira", "navigationEndpoint": link("MUSIC_PAGE_TYPE_ARTIST", "UCshakira") },
                { "text": " & " },
                { "text": "Disney" },
                { "text": " • " },
                { "text": "Zootopia", "navigationEndpoint": link("MUSIC_PAGE_TYPE_ALBUM", "MPREb_z") },
                { "text": " • " },
                { "text": "2016" }
            ]),
        );
        let track = english_track_from_next(&song, "230sI_WxO7Y").unwrap();
        let names: Vec<_> = track.artists.iter().map(|one| one.name.as_str()).collect();
        assert_eq!(names, ["Shakira", "Disney"]);
        assert_eq!(track.album.name, "Zootopia");
        assert_eq!(track.duration_ms, 197_000);

        let upload = next(
            "MUSIC_VIDEO_TYPE_UGC",
            json!([
                { "text": "SILLYCOW", "navigationEndpoint": link("MUSIC_PAGE_TYPE_USER_CHANNEL", "UCup") },
                { "text": " • " },
                { "text": "823K views" }
            ]),
        );
        let track = english_track_from_next(&upload, "230sI_WxO7Y").unwrap();
        assert!(track.artists.is_empty());
        assert_eq!(
            track.ytm_video_type,
            Some(super::super::YtmVideoType::MusicVideo)
        );
    }
}
