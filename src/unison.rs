//! Unison's public pages about the people who submit its lyrics.

use anyhow::{Context, Result, ensure};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::model::{Artist, Track};

pub const SITE: &str = "https://unison.betterlyrics.org";

/// Who submitted the lyrics shown, and the video they were made for.
#[derive(Clone, Default, Serialize, Deserialize, Debug, PartialEq)]
pub struct Submitter {
    pub key: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video: Option<String>,
}

#[derive(Clone, Serialize, Debug, PartialEq)]
pub struct Badge {
    name: String,
    image: String,
}

#[derive(Clone, Default, Serialize, Debug, PartialEq)]
pub struct Level {
    level: u64,
    /// How far into the level, from 0 to 1, and the XP left in it.
    progress: Option<f64>,
    remaining: Option<u64>,
}

#[derive(Clone, Default, Serialize, Debug, PartialEq)]
pub struct Profile {
    name: Option<String>,
    handle: Option<String>,
    avatar: Option<String>,
    banner: Option<String>,
    rank: Option<u64>,
    tier: Option<String>,
    level: Option<Level>,
    songs: Option<u64>,
    upvotes: Option<u64>,
    badge_count: Option<u64>,
    badges: Vec<Badge>,
}

#[derive(Clone, Default, Serialize, Deserialize, Debug, PartialEq)]
pub struct Submission {
    pub id: u64,
    pub video: String,
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub duration_ms: u64,
    #[serde(default)]
    pub sync: Option<String>,
}

fn is_key(key: &str) -> bool {
    key.len() == 64 && key.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn is_video(id: &str) -> bool {
    id.len() == 11
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn is_slug(text: &str) -> bool {
    !text.is_empty()
        && text
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

fn text(value: &Value) -> Option<String> {
    let text = value.as_str()?.trim();
    (!text.is_empty()).then(|| text.chars().take(200).collect())
}

fn picture(value: &Value) -> Option<String> {
    text(value).filter(|url| url.starts_with("https://"))
}

/// The submitter in a lyrics answer.
pub fn submitter(data: &Value) -> Option<Submitter> {
    let submitter = &data["submitter"];
    Some(Submitter {
        key: text(&submitter["keyId"]).filter(|key| is_key(key))?,
        name: text(&submitter["displayName"])?,
        avatar: picture(&submitter["avatarUrl"]),
        video: text(&data["videoId"]).filter(|id| is_video(id)),
    })
}

fn read(client: &Client, path: &str) -> Result<Value> {
    let mut answer: Value = client
        .get(format!("{SITE}{path}"))
        .timeout(std::time::Duration::from_secs(6))
        .send()
        .context("Unison is unreachable")?
        .error_for_status()
        .context("Unison refused the request")?
        .json()
        .context("Unison returned invalid data")?;
    ensure!(answer["success"] == true, "Unison has nothing to show");
    Ok(answer["data"].take())
}

pub fn profile(client: &Client, key: &str) -> Result<Profile> {
    ensure!(is_key(key), "Invalid Unison profile");
    Ok(parse_profile(&read(
        client,
        &format!("/leaderboard/users/{key}"),
    )?))
}

fn parse_profile(data: &Value) -> Profile {
    // The shared community account has no standing of its own.
    let community = data["community"] == true;
    let counts = |key: &str| data[key].as_u64();
    let level = counts("level").map(|level| {
        let span = match (counts("xp"), counts("xpFloor"), counts("xpForNext")) {
            (Some(xp), Some(floor), Some(next)) if !community && floor <= xp && xp < next => {
                Some((xp, floor, next))
            }
            _ => None,
        };
        Level {
            level,
            progress: span.map(|(xp, floor, next)| (xp - floor) as f64 / (next - floor) as f64),
            remaining: span.map(|(xp, _, next)| next - xp),
        }
    });
    let badges = data["featured"]
        .as_array()
        .into_iter()
        .flatten()
        .take(5)
        .filter_map(|badge| {
            let key = badge["key"].as_str().filter(|key| is_slug(key))?;
            let tier = badge["tier"]
                .as_u64()
                .filter(|tier| *tier > 0)
                .map_or_else(String::new, |tier| format!("&tier={tier}"));
            Some(Badge {
                name: text(&badge["name"])?,
                image: format!("{SITE}/badges/{key}/image.svg?variant=color&bg=none&v=2{tier}"),
            })
        })
        .collect();
    Profile {
        name: text(&data["displayName"]),
        handle: text(&data["handle"]).filter(|handle| {
            (3..=20).contains(&handle.len())
                && handle
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        }),
        avatar: picture(&data["avatarUrl"]),
        banner: picture(&data["banner"]["artworkUrl"]),
        rank: counts("rank").filter(|_| data["ranked"] == true),
        tier: text(&data["tier"]).filter(|_| !community),
        level,
        songs: counts("submissionCount"),
        upvotes: counts("totalUpvotes"),
        badge_count: counts("badgeCount"),
        badges,
    }
}

pub fn submissions(client: &Client, key: &str) -> Result<Vec<Submission>> {
    ensure!(is_key(key), "Invalid Unison profile");
    Ok(parse_submissions(&read(
        client,
        &format!("/users/{key}/submissions?limit=4"),
    )?))
}

fn parse_submissions(data: &Value) -> Vec<Submission> {
    data["submissions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|row| row["hidden"] != true)
        .take(4)
        .filter_map(|row| {
            Some(Submission {
                id: row["id"].as_u64()?,
                video: text(&row["videoId"]).filter(|id| is_video(id))?,
                title: text(&row["song"])?,
                artist: text(&row["artist"]).unwrap_or_default(),
                duration_ms: row["duration"].as_u64().unwrap_or_default() * 1000,
                sync: match row["syncType"].as_str() {
                    Some("richsync") => Some("Word synced".into()),
                    Some("linesync") => Some("Line synced".into()),
                    Some("plain") => Some("Plain lyrics".into()),
                    _ => None,
                },
            })
        })
        .collect()
}

/// The recording a submission's lyrics were made for, when Unison knows it.
pub fn submission_isrc(client: &Client, song: &Submission) -> Option<String> {
    let data = read(client, &format!("/lyrics/{}", song.id)).ok()?;
    (data["videoId"] == song.video.as_str())
        .then(|| crate::local_isrc::normalize(data["isrc"].as_str()?))
        .flatten()
}

impl Submission {
    pub fn video_uri(&self) -> Result<String> {
        ensure!(is_video(&self.video), "Invalid Unison song");
        Ok(format!("ytm:track:{}", self.video))
    }

    /// The song as it may be credited on Spotify: under the whole artist
    /// text, then under its first name when it lists several.
    pub fn recordings(&self) -> Vec<Track> {
        let first = self.artist.split([',', '、']).next().unwrap_or_default();
        let mut artists = vec![self.artist.trim(), first.trim()];
        artists.dedup();
        artists
            .into_iter()
            .filter(|artist| !artist.is_empty())
            .map(|artist| Track {
                name: self.title.clone(),
                artists: vec![Artist {
                    name: artist.into(),
                    ..Artist::default()
                }],
                duration_ms: self.duration_ms,
                ..Track::default()
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_profile_keeps_only_what_can_be_shown() {
        let profile = parse_profile(&json!({
            "ranked": true, "rank": 206, "community": false, "tier": "elite",
            "level": 2, "xp": 145, "xpFloor": 50, "xpForNext": 150, "badgeCount": 5,
            "submissionCount": 197, "totalUpvotes": 61, "displayName": " someone ",
            "handle": "some one", "avatarUrl": "http://example.com/a.png",
            "banner": { "artworkUrl": "https://example.com/b.jpg" },
            "featured": [
                { "key": "prolific", "name": "Prolific", "tier": 3 },
                { "key": "../bad", "name": "Bad" }
            ]
        }));
        assert_eq!(profile.name.as_deref(), Some("someone"));
        assert_eq!(profile.handle, None);
        assert_eq!(profile.avatar, None);
        assert!(profile.banner.is_some());
        assert_eq!(profile.rank, Some(206));
        let level = profile.level.unwrap();
        assert_eq!((level.level, level.remaining), (2, Some(5)));
        assert!((level.progress.unwrap() - 0.95).abs() < 1e-9);
        assert_eq!(profile.badges.len(), 1);
        assert!(profile.badges[0].image.ends_with("&tier=3"));
    }

    #[test]
    fn the_community_account_has_no_standing() {
        let profile = parse_profile(&json!({
            "community": true, "ranked": false, "rank": 1, "tier": "elite",
            "level": 1, "xp": 1, "xpFloor": 0, "xpForNext": 2
        }));
        assert_eq!((profile.rank, profile.tier), (None, None));
        assert_eq!(profile.level.unwrap().progress, None);
    }

    #[test]
    fn submissions_leave_out_hidden_and_malformed_rows() {
        let rows = parse_submissions(&json!({ "submissions": [
            { "id": 1, "videoId": "Gz8BXRmjiM4", "song": "Ten", "artist": "Central Cee, Skepta",
              "duration": 123, "syncType": "richsync" },
            { "id": 2, "videoId": "Gz8BXRmjiM4", "song": "Hidden", "hidden": true },
            { "id": 3, "videoId": "../x", "song": "Bad" }
        ]}));
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].sync.as_deref(), Some("Word synced"));
        assert_eq!(rows[0].video_uri().unwrap(), "ytm:track:Gz8BXRmjiM4");
        let names: Vec<_> = rows[0]
            .recordings()
            .into_iter()
            .map(|track| track.artists[0].name.clone())
            .collect();
        assert_eq!(names, ["Central Cee, Skepta", "Central Cee"]);
    }
}
