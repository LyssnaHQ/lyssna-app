//! YouTube Music InnerTube JSON parsers and request builders.
//!
//! All undocumented YTM schema extraction is isolated here with fixture-based unit tests
//! so any upstream YouTube Music format drift is trivial to diagnose and patch.

use serde_json::Value;

use crate::{
    model::{Album, Artist, Artwork, Profile, Track},
    providers::{
        ProviderId,
        ytm::protocol::{YtmQueueItem, YtmThumbnail, YtmVideoDetails},
        ytm_entity_id, ytm_track_uri,
    },
};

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
        .get("thumbnails")
        .and_then(Value::as_array)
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
    let header = value
        .pointer("/accountMenu/actions/0/openPopupAction/popup/multiPageMenuRenderer/header/activeAccountHeaderRenderer");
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

/// Converts live `YtmVideoDetails` from the YTM WebView player into a Lyssna `Track`.
pub fn video_details_to_track(details: &YtmVideoDetails) -> Track {
    let images = map_proto_thumbs(&details.thumbnails);
    let artist = Artist {
        id: details.channel_id.as_deref().map(ytm_entity_id),
        uri: details
            .channel_id
            .as_deref()
            .map(|id| format!("ytm:artist:{id}"))
            .unwrap_or_default(),
        name: details.author.clone(),
        provider: Some(ProviderId::YouTubeMusic),
        ..Default::default()
    };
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
        artists: vec![artist.clone()],
        provider: Some(ProviderId::YouTubeMusic),
        ..Default::default()
    };
    Track {
        id: Some(ytm_entity_id(&details.video_id)),
        uri: ytm_track_uri(&details.video_id),
        name: details.title.clone(),
        artists: if details.author.is_empty() {
            Vec::new()
        } else {
            vec![artist]
        },
        album,
        duration_ms: (details.length_seconds.max(0.0) * 1000.0).round() as u64,
        provider: Some(ProviderId::YouTubeMusic),
        ..Default::default()
    }
}

/// Converts a YTM queue entry into a Lyssna `Track` for the Queue panel.
pub fn queue_item_to_track(item: &YtmQueueItem) -> Track {
    let images = map_proto_thumbs(&item.thumbnails);
    let artist = Artist {
        name: item.author.clone(),
        provider: Some(ProviderId::YouTubeMusic),
        ..Default::default()
    };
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
        name: item.title.clone(),
        artists: if item.author.is_empty() {
            Vec::new()
        } else {
            vec![artist]
        },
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

#[cfg(test)]
mod tests {
    use super::*;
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
        assert_eq!(profile.images[0].url, "https://yt3.ggpht.com/avatar=s88");
    }

    #[test]
    fn parses_duration_strings() {
        assert_eq!(parse_duration_ms("3:45"), 225_000);
        assert_eq!(parse_duration_ms("1:02:03"), 3_723_000);
        assert_eq!(parse_duration_ms(""), 0);
        assert_eq!(parse_duration_ms("LIVE"), 0);
    }
}
