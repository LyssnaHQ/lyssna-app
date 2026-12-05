//! Discord Rich Presence while the TTML Creator is open, through the Discord
//! app running on this computer. Off unless the listener turns it on.
use discord_rich_presence::activity::{Activity, ActivityType, Assets, Button, Timestamps};
use discord_rich_presence::{DiscordIpc, DiscordIpcClient};
use serde::Deserialize;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Mutex, OnceLock};

/// Lyssna's Discord application; its ID is public, and its name is what
/// Discord shows as the activity.
const APPLICATION_ID: &str = "1572519448529862686";

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Presence {
    pub song: String,
    pub artists: String,
    #[serde(default)]
    pub cover: Option<String>,
    pub timed: u32,
    pub total: u32,
    /// When the creator opened on this song, in Unix milliseconds.
    pub started_ms: i64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ListeningPresence {
    pub song: String,
    pub artists: String,
    pub album: String,
    pub cover: Option<String>,
    pub url: Option<String>,
    pub start_ms: Option<i64>,
    pub end_ms: Option<i64>,
}

enum Update {
    Ttml(Option<Presence>),
    Listening(Option<ListeningPresence>),
}

fn sender() -> &'static Mutex<Sender<Update>> {
    static SENDER: OnceLock<Mutex<Sender<Update>>> = OnceLock::new();
    SENDER.get_or_init(|| {
        let (send, receive) = channel();
        std::thread::Builder::new()
            .name("discord-presence".into())
            .spawn(move || run(receive))
            .expect("Discord presence thread");
        Mutex::new(send)
    })
}

/// Shows the presence, or clears it with None. Never blocks on Discord.
pub fn set(presence: Option<Presence>) {
    if let Ok(send) = sender().lock() {
        let _ = send.send(Update::Ttml(presence));
    }
}

pub fn set_listening(presence: Option<ListeningPresence>) {
    if let Ok(send) = sender().lock() {
        let _ = send.send(Update::Listening(presence));
    }
}

fn clip(text: &str) -> String {
    // Discord refuses fields under 2 or over 128 characters.
    let mut clipped: String = text.trim().chars().take(128).collect();
    while clipped.chars().count() < 2 {
        clipped.push(' ');
    }
    clipped
}

/// Discord drops an image link longer than this, and YouTube Music's
/// artwork links often are.
const MAX_IMAGE_URL: usize = 256;

/// A YouTube Music song's artwork for Discord: the largest thumbnail, asked
/// for at 544 px, or the video's own thumbnail when that link is too long.
pub fn ytm_cover(images: &[crate::model::Artwork], video_id: &str) -> String {
    let best = images
        .iter()
        .max_by_key(|image| image.width.unwrap_or(0))
        .map(|image| match image.url.rsplit_once('=') {
            Some((base, size))
                if image.url.contains("googleusercontent.com/") && size.starts_with('w') =>
            {
                format!("{base}=w544-h544-l90-rj")
            }
            _ => image.url.clone(),
        });
    best.filter(|url| cover(Some(url)).is_some())
        .unwrap_or_else(|| format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"))
}

fn cover(url: Option<&str>) -> Option<&str> {
    url.filter(|url| {
        url.len() <= MAX_IMAGE_URL
            && (url.starts_with("https://i.scdn.co/image/")
                || url.starts_with("https://lh3.googleusercontent.com/")
                || url.starts_with("https://i.ytimg.com/"))
    })
}

/// Spotify's own Discord status already shows the song alone, so this one
/// leads with the syncing and keeps the song and artists on the line below.
fn details(presence: &Presence) -> (String, String) {
    let progress = if presence.total > 0 {
        format!(
            " · {} of {} lines",
            presence.timed.min(presence.total),
            presence.total
        )
    } else {
        String::new()
    };
    (
        "Syncing lyrics in Lyssna".into(),
        clip(&format!(
            "{} by {}{progress}",
            presence.song, presence.artists
        )),
    )
}

fn show(client: &mut DiscordIpcClient, presence: &Presence) -> bool {
    let (details, state) = details(presence);
    let mut assets = Assets::new().large_text("Lyssna TTML Creator");
    if let Some(url) = cover(presence.cover.as_deref()) {
        assets = assets.large_image(url);
    }
    let activity = Activity::new()
        .activity_type(ActivityType::Playing)
        .details(&details)
        .state(&state)
        .assets(assets)
        .timestamps(Timestamps::new().start(presence.started_ms))
        .buttons(vec![Button::new("Get Lyssna", "https://lyssna.org")]);
    client.set_activity(activity).is_ok()
}

fn show_listening(client: &mut DiscordIpcClient, presence: &ListeningPresence) -> bool {
    let details = clip(&presence.song);
    let state = clip(if presence.artists.trim().is_empty() {
        "YouTube Music"
    } else {
        &presence.artists
    });
    let large_text = clip(if presence.album.trim().is_empty() {
        "Listening on Lyssna"
    } else {
        &presence.album
    });
    let mut assets = Assets::new().large_text(&large_text);
    if let Some(url) = cover(presence.cover.as_deref()) {
        assets = assets.large_image(url);
    }
    let mut activity = Activity::new()
        .activity_type(ActivityType::Listening)
        .details(&details)
        .state(&state)
        .assets(assets);
    if let Some(start) = presence.start_ms {
        let mut ts = Timestamps::new().start(start);
        if let Some(end) = presence.end_ms
            && end > start
        {
            ts = ts.end(end);
        }
        activity = activity.timestamps(ts);
    }
    let mut buttons = Vec::new();
    if let Some(url) = presence
        .url
        .as_deref()
        .filter(|u| u.starts_with("https://music.youtube.com/watch?v="))
    {
        buttons.push(Button::new("Listen on YouTube Music", url));
    }
    buttons.push(Button::new("Get Lyssna", "https://lyssna.org"));
    activity = activity.buttons(buttons);
    client.set_activity(activity).is_ok()
}

fn run(receive: Receiver<Update>) {
    let mut client: Option<DiscordIpcClient> = None;
    let mut ttml: Option<Presence> = None;
    let mut listening: Option<ListeningPresence> = None;
    let apply = |msg: Update,
                 ttml: &mut Option<Presence>,
                 listening: &mut Option<ListeningPresence>| match msg {
        Update::Ttml(p) => *ttml = p,
        Update::Listening(p) => *listening = p,
    };
    while let Ok(first) = receive.recv() {
        apply(first, &mut ttml, &mut listening);
        // Only the latest update matters.
        while let Ok(newer) = receive.try_recv() {
            apply(newer, &mut ttml, &mut listening);
        }
        if ttml.is_none() && listening.is_none() {
            if let Some(mut open) = client.take() {
                let _ = open.clear_activity();
                let _ = open.close();
            }
            continue;
        }
        if client.is_none() {
            let mut fresh = DiscordIpcClient::new(APPLICATION_ID);
            // Discord isn't running, or this user doesn't use it.
            if fresh.connect().is_err() {
                continue;
            }
            client = Some(fresh);
        }
        if let Some(open) = client.as_mut() {
            let ok = if let Some(ref p) = ttml {
                show(open, p)
            } else if let Some(ref p) = listening {
                show_listening(open, p)
            } else {
                true
            };
            if !ok {
                // Discord restarted; the next update connects again.
                let _ = open.close();
                client = None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presence_reads_as_syncing_with_progress_and_stays_in_bounds() {
        let presence = Presence {
            song: "Bling-Bang-Bang-Born".into(),
            artists: "Creepy Nuts".into(),
            cover: None,
            timed: 50,
            total: 40,
            started_ms: 0,
        };
        assert_eq!(
            details(&presence),
            (
                "Syncing lyrics in Lyssna".into(),
                "Bling-Bang-Bang-Born by Creepy Nuts · 40 of 40 lines".into()
            )
        );
        let long = Presence {
            song: "a".repeat(400),
            total: 0,
            ..presence
        };
        assert_eq!(details(&long).1.chars().count(), 128);
        assert_eq!(clip(""), "  ");
    }

    #[test]
    fn youtube_music_artwork_is_large_and_short_enough() {
        let art = |url: &str, width| crate::model::Artwork {
            url: url.into(),
            width: Some(width),
        };
        let images = [
            art("https://lh3.googleusercontent.com/abc=w60-h60-l90-rj", 60),
            art(
                "https://lh3.googleusercontent.com/abc=w120-h120-l90-rj",
                120,
            ),
        ];
        assert_eq!(
            ytm_cover(&images, "dQw4w9WgXcQ"),
            "https://lh3.googleusercontent.com/abc=w544-h544-l90-rj"
        );
        let long = format!(
            "https://lh3.googleusercontent.com/{}=w120-h120",
            "a".repeat(300)
        );
        assert_eq!(
            ytm_cover(&[art(&long, 120)], "dQw4w9WgXcQ"),
            "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"
        );
        assert_eq!(
            ytm_cover(&[], "dQw4w9WgXcQ"),
            "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"
        );
    }

    #[test]
    fn only_spotify_artwork_reaches_discord() {
        assert!(cover(Some("https://i.scdn.co/image/ab67616d0000b273")).is_some());
        assert!(cover(Some("https://example.com/i.png")).is_none());
        assert!(cover(Some("http://i.scdn.co/image/x")).is_none());
        assert!(cover(None).is_none());
    }
}
