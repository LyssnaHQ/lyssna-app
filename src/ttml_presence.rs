//! Discord Rich Presence for the TTML Creator and YouTube Music playback.
use crate::model::{Album, Artwork};
use crate::providers::strip_ytm_id;
use crate::providers::ytm::{YtmBridge, innertube};
use discord_rich_presence::activity::{Activity, ActivityType, Assets, Button, Timestamps};
use discord_rich_presence::{DiscordIpc, DiscordIpcClient};
use serde::Deserialize;
use std::collections::{HashSet, VecDeque};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use url::Url;

/// Lyssna's Discord application; its ID is public, and its name is what
/// Discord shows as the activity.
const APPLICATION_ID: &str = "1572519448529862686";
const LYSSNA_LOGO: &str =
    "https://cdn.discordapp.com/app-icons/1572519448529862686/87dda1f574fa7745bdf68a3502d30331.png";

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
    pub artwork: YtmArtwork,
    pub start_ms: Option<i64>,
    pub end_ms: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct YtmArtwork {
    video_id: String,
    album_id: Option<String>,
    player_covers: Vec<String>,
}

impl YtmArtwork {
    pub fn new(video_id: &str, album: &Album) -> Self {
        Self {
            video_id: video_id.to_owned(),
            album_id: album
                .id
                .as_deref()
                .and_then(strip_ytm_id)
                .map(str::to_owned),
            player_covers: music_cover_urls(&album.images),
        }
    }

    fn resolve(&self, bridge: &YtmBridge) -> String {
        let client = reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(3))
            .redirect(reqwest::redirect::Policy::none())
            .build();
        let Ok(client) = client else {
            return LYSSNA_LOGO.to_owned();
        };
        let album_id = self.album_id.clone().or_else(|| {
            let album = innertube::resolve_track_album(bridge, &self.video_id).ok()??;
            album
                .id
                .as_deref()
                .and_then(strip_ytm_id)
                .map(str::to_owned)
        });
        let album_covers = album_id
            .and_then(|id| innertube::album_page(bridge, &id).ok())
            .map(|(page, _)| music_cover_urls(&page.images))
            .unwrap_or_default();
        self.select_cover(album_covers, |url| {
            client.head(url).send().is_ok_and(|response| {
                response.status().is_success()
                    && response
                        .headers()
                        .get(reqwest::header::CONTENT_TYPE)
                        .and_then(|value| value.to_str().ok())
                        .is_some_and(|content_type| content_type.starts_with("image/"))
            })
        })
    }

    fn select_cover(
        &self,
        album_covers: Vec<String>,
        mut available: impl FnMut(&str) -> bool,
    ) -> String {
        // The medium thumbnail is widescreen and omits the letterboxing in hqdefault.
        let video_cover = format!("https://i.ytimg.com/vi/{}/mqdefault.jpg", self.video_id);
        let mut checked = HashSet::new();
        album_covers
            .into_iter()
            .chain(self.player_covers.iter().cloned())
            .chain([video_cover])
            .find(|url| checked.insert(url.clone()) && available(url))
            .unwrap_or_else(|| LYSSNA_LOGO.to_owned())
    }
}

enum Update {
    Ttml(Option<Presence>),
    Listening(Option<(ListeningPresence, YtmBridge)>),
    Artwork(YtmArtwork, String),
}

const ARTWORK_CACHE_SIZE: usize = 64;

#[derive(Default)]
struct ArtworkCache {
    entries: VecDeque<(YtmArtwork, String, Instant)>,
}

impl ArtworkCache {
    fn get(&self, request: &YtmArtwork, now: Instant) -> Option<&str> {
        self.entries
            .iter()
            .find(|(key, _, expires)| key == request && now < *expires)
            .map(|(_, url, _)| url.as_str())
    }

    fn insert(&mut self, request: YtmArtwork, url: String, now: Instant) {
        self.entries
            .retain(|(key, _, expires)| key != &request && now < *expires);
        if self.entries.len() == ARTWORK_CACHE_SIZE {
            self.entries.pop_front();
        }
        // Retry the album cover sooner when YouTube Music only produced a fallback.
        let lifetime = if url == LYSSNA_LOGO || url.starts_with("https://i.ytimg.com/") {
            Duration::from_secs(45)
        } else {
            Duration::from_secs(30 * 60)
        };
        self.entries.push_back((request, url, now + lifetime));
    }
}

fn sender() -> &'static Mutex<Sender<Update>> {
    static SENDER: OnceLock<Mutex<Sender<Update>>> = OnceLock::new();
    SENDER.get_or_init(|| {
        let (send, receive) = channel();
        let updates = send.clone();
        std::thread::Builder::new()
            .name("discord-presence".into())
            .spawn(move || run(receive, updates))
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

pub fn set_listening(presence: Option<ListeningPresence>, bridge: &YtmBridge) {
    if let Ok(send) = sender().lock() {
        let _ = send.send(Update::Listening(presence.map(|p| (p, bridge.clone()))));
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

fn music_cover_urls(images: &[Artwork]) -> Vec<String> {
    let mut ranked: Vec<_> = images.iter().collect();
    ranked.sort_by_key(|image| std::cmp::Reverse(image.width.unwrap_or(0)));
    let mut covers = Vec::new();
    for image in ranked {
        let Ok(mut url) = Url::parse(&image.url) else {
            continue;
        };
        if url.scheme() != "https"
            || !matches!(
                url.host_str(),
                Some(
                    "lh3.googleusercontent.com"
                        | "lh4.googleusercontent.com"
                        | "lh5.googleusercontent.com"
                        | "lh6.googleusercontent.com"
                )
            )
            || !url.username().is_empty()
            || url.password().is_some()
            || url.port().is_some()
            || url.path().starts_with("/ytc/")
            || url.path() == "/"
        {
            continue;
        }
        url.set_fragment(None);
        let original = url.to_string();
        let path = url
            .path()
            .rsplit_once('=')
            .map_or_else(|| url.path(), |(base, _)| base);
        // Google image URLs use -p to crop the source to fill the requested box.
        url.set_path(&format!("{path}=w544-h544-p"));
        covers.extend(
            [url.into(), original]
                .into_iter()
                .filter(|url: &String| url.len() <= MAX_IMAGE_URL),
        );
    }
    covers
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

fn show_listening(
    client: &mut DiscordIpcClient,
    presence: &ListeningPresence,
    cover: Option<&str>,
) -> bool {
    let details = clip(&presence.song);
    let state = clip(if presence.artists.trim().is_empty() {
        "YouTube Music"
    } else {
        &presence.artists
    });
    let mut activity = Activity::new()
        .activity_type(ActivityType::Listening)
        .details(&details)
        .state(&state);
    let large_text;
    if let Some(cover) = cover {
        large_text = clip(if presence.album.trim().is_empty() {
            "Listening on Lyssna"
        } else {
            &presence.album
        });
        activity = activity.assets(Assets::new().large_text(&large_text).large_image(cover));
    }
    if let Some(start) = presence.start_ms {
        let mut ts = Timestamps::new().start(start);
        if let Some(end) = presence.end_ms
            && end > start
        {
            ts = ts.end(end);
        }
        activity = activity.timestamps(ts);
    }
    let url = format!(
        "https://music.youtube.com/watch?v={}",
        presence.artwork.video_id
    );
    activity = activity.buttons(vec![
        Button::new("Listen on YouTube Music", &url),
        Button::new("Get Lyssna", "https://lyssna.org"),
    ]);
    client.set_activity(activity).is_ok()
}

fn run(receive: Receiver<Update>, updates: Sender<Update>) {
    let mut client: Option<DiscordIpcClient> = None;
    let mut ttml: Option<Presence> = None;
    let mut listening = None;
    let mut artwork = ArtworkCache::default();
    let mut artwork_pending = false;
    while let Ok(first) = receive.recv() {
        // Only the latest update matters.
        for update in std::iter::once(first).chain(receive.try_iter()) {
            match update {
                Update::Ttml(p) => ttml = p,
                Update::Listening(p) => listening = p,
                Update::Artwork(request, cover) => {
                    artwork.insert(request, cover, Instant::now());
                    artwork_pending = false;
                }
            }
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
            } else if let Some((presence, bridge)) = &listening {
                let resolved = artwork.get(&presence.artwork, Instant::now());
                // Publish the song immediately. Discord can use the app icon while the cover loads.
                let sent = show_listening(open, presence, resolved);
                if sent && resolved.is_none() && !artwork_pending {
                    let request = presence.artwork.clone();
                    let bridge = bridge.clone();
                    let updates = updates.clone();
                    // Keep the Discord IPC responsive while YouTube Music resolves the cover.
                    artwork_pending = std::thread::Builder::new()
                        .name("discord-artwork".into())
                        .spawn(move || {
                            let cover = request.resolve(&bridge);
                            let _ = updates.send(Update::Artwork(request, cover));
                        })
                        .is_ok();
                }
                sent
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
    fn youtube_music_artwork_is_cropped_to_fill_and_short_enough() {
        let art = |url: &str, width| Artwork {
            url: url.into(),
            width: Some(width),
        };
        let long = format!(
            "https://lh3.googleusercontent.com/{}=w120-h120",
            "a".repeat(300)
        );
        let images = [
            art("https://lh3.googleusercontent.com/small=w60-h60", 60),
            art(
                "https://lh3.googleusercontent.com/large=w120-h120?example=1",
                120,
            ),
            art(&long, 226),
            art("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", 480),
        ];
        assert_eq!(
            music_cover_urls(&images),
            [
                "https://lh3.googleusercontent.com/large=w544-h544-p?example=1",
                "https://lh3.googleusercontent.com/large=w120-h120?example=1",
                "https://lh3.googleusercontent.com/small=w544-h544-p",
                "https://lh3.googleusercontent.com/small=w60-h60",
            ]
        );
    }

    #[test]
    fn listening_presence_falls_back_in_artwork_order() {
        let album_cover = "https://lh3.googleusercontent.com/album=w544-h544-p";
        let player_cover = "https://lh3.googleusercontent.com/song=w544-h544-p";
        let video_cover = "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg";
        let request = YtmArtwork {
            video_id: "dQw4w9WgXcQ".into(),
            album_id: Some("MPREb_example".into()),
            player_covers: vec![player_cover.into()],
        };
        let album = || vec![album_cover.into()];
        assert_eq!(request.select_cover(album(), |_| true), album_cover);
        assert_eq!(
            request.select_cover(album(), |url| url != album_cover),
            player_cover
        );
        assert_eq!(
            request.select_cover(album(), |url| url == video_cover),
            video_cover
        );
        assert_eq!(request.select_cover(album(), |_| false), LYSSNA_LOGO);
    }

    #[test]
    fn ttml_presence_filters_cover_urls() {
        assert!(cover(Some("https://i.scdn.co/image/ab67616d0000b273")).is_some());
        assert!(cover(Some("https://example.com/i.png")).is_none());
        assert!(cover(Some("http://i.scdn.co/image/x")).is_none());
        assert!(cover(None).is_none());
    }

    #[test]
    fn artwork_cache_reuses_recent_covers_and_expires_fallbacks_first() {
        let now = Instant::now();
        let mut cache = ArtworkCache::default();
        let first = YtmArtwork::new("4NRXx6U8ABQ", &Album::default());
        let second = YtmArtwork::new("dQw4w9WgXcQ", &Album::default());
        let album_cover = "https://lh3.googleusercontent.com/album=w544-h544-p";

        cache.insert(first.clone(), album_cover.into(), now);
        cache.insert(second.clone(), LYSSNA_LOGO.into(), now);
        assert_eq!(cache.get(&first, now), Some(album_cover));
        assert_eq!(cache.get(&second, now), Some(LYSSNA_LOGO));

        let after_a_minute = now + Duration::from_secs(60);
        assert_eq!(cache.get(&first, after_a_minute), Some(album_cover));
        assert_eq!(cache.get(&second, after_a_minute), None);
    }
}
