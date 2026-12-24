//! Listening Place scenes and artist card packs. The field numbers come from
//! the generated classes in Spotify Android 9.2.4.2659
//! (com.spotify.wrapped.v1.proto.SceneTemplate$WrappedPlacesContent and
//! $ArtistCardsContent). The story's content message (Bespoke2026Content) holds
//! one template per field: 15, 16 and 17 are the artist cards intro, reveal and
//! list, and 32 and 33 are Listening Place 1 and 2.
//!
//! Everything is a reference to Spotify's CDN: no media is fetched or stored.

use super::{Fields, Picture, Song, Story, Value, field, field_text, message, text, walk};
use serde::Serialize;

pub const CONTENT_2026: u64 = 2026;
const CARDS_INTRO: u64 = 15;
const CARDS_REVEAL: u64 = 16;
const CARDS_LIST: u64 = 17;
const PLACES_1: u64 = 32;
const PLACES_2: u64 = 33;

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Scene {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video: Option<SceneVideo>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tracks: Vec<Song>,
    #[serde(rename = "top_gradient", skip_serializing_if = "Option::is_none")]
    pub top: Option<Fade>,
    #[serde(rename = "bottom_gradient", skip_serializing_if = "Option::is_none")]
    pub bottom: Option<Fade>,
    /// The colour laid over the video.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tint: Option<String>,
    /// A Rive file behind the scene.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub animation: Option<String>,
}

/// A video by a direct URL, a manifest id, or both.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct SceneVideo {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manifest_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Fade {
    pub colour: String,
    pub alpha: f32,
}

/// What an artist cards story draws around its cards.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Pack {
    /// intro, reveal or list.
    pub variant: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title_image: Option<Picture>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wrapper_image: Option<Picture>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_colour: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opening_light: Option<Picture>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub noise: Option<Picture>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sparkle: Option<Picture>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artist_border: Option<Picture>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub logo: Option<Picture>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub animation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list_background: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub list: Vec<RankRow>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct RankRow {
    pub rank: String,
    pub name: String,
}

/// One trading card with both sides. Colours and stat values are Spotify's
/// own text, unchanged.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct ArtistCard {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uri: Option<String>,
    pub name: String,
    pub rank: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<Picture>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sticker: Option<Picture>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_foil: Option<Picture>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_colour: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub colours: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub back_colours: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub stats: Vec<CardStat>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_song: Option<CardSong>,
}

/// A labelled value in a slot: front_left, front_right, back_top_left,
/// back_top_right, back_mid_left or back_mid_right.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct CardStat {
    pub slot: String,
    pub label: String,
    pub value: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secondary: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct CardSong {
    pub label: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub art: Option<Picture>,
}

fn sub<'a>(fields: &Fields<'a>, number: u64) -> Option<Fields<'a>> {
    field(fields, number).and_then(message)
}

fn own(fields: &Fields, number: u64) -> Option<String> {
    field_text(fields, number).map(str::to_owned)
}

fn image(fields: &Fields, number: u64) -> Option<Picture> {
    let picture = sub(fields, number)?;
    Some(Picture {
        url: own(&picture, 1)?,
        alt: own(&picture, 2),
    })
}

fn rive(fields: &Fields, number: u64) -> Option<String> {
    own(&sub(fields, number)?, 1)
}

fn all<'a>(fields: &Fields<'a>, number: u64) -> Vec<Fields<'a>> {
    fields
        .iter()
        .filter(|(n, _)| *n == number)
        .filter_map(|(_, value)| message(value))
        .collect()
}

fn texts(fields: &Fields, number: u64) -> Vec<String> {
    fields
        .iter()
        .filter(|(n, _)| *n == number)
        .filter_map(|(_, value)| text(value).map(str::to_owned))
        .collect()
}

/// The first line a nested styled text shows.
fn first_line(fields: &Fields, number: u64) -> Option<String> {
    let inner = sub(fields, number)?;
    let mut part = Story::default();
    walk(&inner, &mut part, 0);
    part.lines.into_iter().next().map(|line| line.text)
}

/// Fills the story's scene, pack and cards from a Bespoke2026 template.
pub fn read_template(number: u64, template: &Fields, story: &mut Story) {
    match number {
        PLACES_1 | PLACES_2 => story.scene = scene(template),
        CARDS_INTRO | CARDS_REVEAL | CARDS_LIST => cards(number, template, story),
        _ => {}
    }
}

fn scene(fields: &Fields) -> Option<Scene> {
    // Listening Place 1 has only its animation; Listening Place 2 the rest.
    let video = sub(fields, 5)
        .map(|video| SceneVideo {
            manifest_id: own(&video, 1).or_else(|| manifest_in(field_text(&video, 3)?)),
            thumbnail: own(&video, 2),
            url: own(&video, 3),
        })
        .filter(|video| *video != SceneVideo::default());
    let tracks = [6, 7]
        .into_iter()
        .filter_map(|number| sub(fields, number))
        .map(|track| Song {
            title: first_line(&track, 1).unwrap_or_default(),
            artists: first_line(&track, 2).unwrap_or_default(),
            uri: own(&track, 3).unwrap_or_default(),
            image: image(&track, 4).map(|picture| picture.url),
            preview: own(&track, 5),
        })
        .filter(|song| !song.uri.is_empty() || !song.title.is_empty() || song.preview.is_some())
        .collect();
    let scene = Scene {
        animation: rive(fields, 1),
        video,
        tracks,
        tint: own(fields, 4),
        top: fade(fields, 13),
        bottom: fade(fields, 14),
    };
    (scene != Scene::default()).then_some(scene)
}

/// The id in a link to a video's manifest.
fn manifest_in(url: &str) -> Option<String> {
    let id = url.split_once("/sources/")?.1.split('/').next()?;
    super::is_video_id(id).then(|| id.to_owned())
}

fn fade(fields: &Fields, number: u64) -> Option<Fade> {
    let fade = sub(fields, number)?;
    Some(Fade {
        colour: own(&fade, 1)?,
        alpha: match field(&fade, 2) {
            Some(Value::Fixed32(bytes)) => f32::from_le_bytes(*bytes),
            _ => 1.0,
        },
    })
}

fn cards(number: u64, fields: &Fields, story: &mut Story) {
    let mut pack = Pack::default();
    let (mut cards_field, mut list_field) = (None, None);
    match number {
        CARDS_INTRO => {
            pack.variant = "intro".into();
            pack.animation = rive(fields, 4);
            pack.logo = image(fields, 5);
            wrapper(fields, 3, &mut pack);
        }
        CARDS_REVEAL => {
            pack.variant = "reveal".into();
            wrapper(fields, 4, &mut pack);
            pack.animation = rive(fields, 6);
            pack.opening_light = image(fields, 11);
            pack.artist_border = image(fields, 13);
            pack.logo = image(fields, 14);
            pack.noise = image(fields, 16);
            pack.sparkle = image(fields, 17);
            cards_field = Some(3);
        }
        _ => {
            pack.variant = "list".into();
            pack.animation = rive(fields, 5);
            pack.list_background = rive(fields, 6);
            pack.artist_border = image(fields, 7);
            pack.logo = image(fields, 8);
            pack.noise = image(fields, 10);
            pack.sparkle = image(fields, 11);
            (cards_field, list_field) = (Some(2), Some(3));
        }
    }
    if let Some(number) = list_field {
        pack.list = all(fields, number)
            .iter()
            .filter_map(|row| {
                Some(RankRow {
                    rank: first_line(row, 1).unwrap_or_default(),
                    name: first_line(row, 2)?,
                })
            })
            .collect();
    }
    if let Some(number) = cards_field {
        story.cards.extend(all(fields, number).iter().map(card));
    }
    story.pack = Some(pack);
}

fn wrapper(fields: &Fields, number: u64, pack: &mut Pack) {
    let Some(wrapper) = sub(fields, number) else {
        return;
    };
    pack.title_image = image(&wrapper, 1);
    pack.wrapper_image = image(&wrapper, 2);
    pack.subtitle = own(&wrapper, 3);
    pack.text_colour = own(&wrapper, 5);
}

fn card(fields: &Fields) -> ArtistCard {
    let mut card = ArtistCard {
        name: own(fields, 1).unwrap_or_default(),
        rank: match field(fields, 2) {
            Some(Value::Varint(rank)) => *rank,
            _ => 0,
        },
        image: image(fields, 3),
        colours: texts(fields, 11),
        sticker: image(fields, 13),
        text_foil: image(fields, 17),
        text_colour: own(fields, 18),
        back_colours: texts(fields, 25),
        uri: own(fields, 26),
        audio: sub(fields, 15).and_then(|audio| own(&audio, 1)),
        ..ArtistCard::default()
    };
    let mut stat = |source: &Fields, number: u64, slot: &str| {
        let Some(stat) = sub(source, number) else {
            return;
        };
        let label = own(&stat, 1).unwrap_or_default();
        let value = own(&stat, 2).unwrap_or_default();
        if !label.is_empty() || !value.is_empty() {
            card.stats.push(CardStat {
                slot: slot.into(),
                label,
                value,
                secondary: own(&stat, 5),
            });
        }
    };
    stat(fields, 4, "front_left");
    if let Some(back) = sub(fields, 21) {
        stat(&back, 1, "front_right");
        stat(&back, 2, "back_top_left");
        stat(&back, 3, "back_top_right");
        stat(&back, 4, "back_mid_left");
        stat(&back, 5, "back_mid_right");
        card.top_song = sub(&back, 6).map(|song| CardSong {
            label: own(&song, 1).unwrap_or_default(),
            name: own(&song, 2).unwrap_or_default(),
            art: image(&song, 3),
        });
    }
    card
}

#[cfg(test)]
mod tests {
    use super::super::{LAYOUT, parse_feed, put_bytes, put_varint};
    use super::*;

    fn bytes(field: u64, data: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        put_bytes(field, data, &mut out);
        out
    }
    fn number(field: u64, value: u64) -> Vec<u8> {
        let mut out = Vec::new();
        put_varint(field << 3, &mut out);
        put_varint(value, &mut out);
        out
    }
    fn image(url: &str) -> Vec<u8> {
        bytes(1, url.as_bytes())
    }
    fn feed(id: &str, template: u64, body: &[u8]) -> Vec<u8> {
        let card = [
            bytes(1, id.as_bytes()),
            bytes(3, b"Label"),
            bytes(CONTENT_2026, &bytes(template, body)),
        ]
        .concat();
        let layout = [bytes(1, id.as_bytes()), bytes(6, &card)].concat();
        bytes(
            2,
            &[bytes(1, LAYOUT.as_bytes()), bytes(2, &layout)].concat(),
        )
    }

    #[test]
    fn a_manifest_link_names_its_video() {
        let id = "0123456789abcdef0123456789abcdef";
        let link = format!(
            "https://spclient.wg.spotify.com/manifests/v9/json/sources/{id}/options/supports_drm"
        );
        assert_eq!(manifest_in(&link).as_deref(), Some(id));
        assert_eq!(manifest_in("https://a.scdn.co/sources/../x"), None);
        assert_eq!(manifest_in("https://a.scdn.co/clip.mp4"), None);
    }

    #[test]
    fn listening_place_scene() {
        let cdn = "https://campaigns-service.spotifycdn.com/";
        let track = |uri: &str, preview: &str| {
            [
                bytes(
                    1,
                    &bytes(1, &bytes(1, &[bytes(1, b"Title"), number(3, 3)].concat())),
                ),
                bytes(3, uri.as_bytes()),
                bytes(4, &image("https://i.scdn.co/image/ab67616d00001e02aa")),
                bytes(5, preview.as_bytes()),
            ]
            .concat()
        };
        let body = [
            bytes(4, b"#112233"),
            bytes(
                5,
                &[
                    bytes(1, b"0123456789abcdef0123456789abcdef"),
                    bytes(2, format!("{cdn}thumb.jpg").as_bytes()),
                ]
                .concat(),
            ),
            bytes(
                6,
                &track(
                    "spotify:track:aaaaaaaaaaaaaaaaaaaaaa",
                    "https://p.scdn.co/mp3-preview/a",
                ),
            ),
            bytes(
                7,
                &track(
                    "spotify:track:bbbbbbbbbbbbbbbbbbbbbb",
                    "https://p.scdn.co/mp3-preview/b",
                ),
            ),
            bytes(
                13,
                &[bytes(1, b"#000000"), vec![0x15, 0, 0, 0, 0x3f]].concat(),
            ),
        ]
        .concat();
        let wrapped = parse_feed(&feed("wrapped-places-2", PLACES_2, &body));
        let scene = wrapped.stories[0].scene.as_ref().unwrap();
        let video = scene.video.as_ref().unwrap();
        assert_eq!(
            video.manifest_id.as_deref(),
            Some("0123456789abcdef0123456789abcdef")
        );
        assert_eq!(
            video.thumbnail.as_deref(),
            Some(&*format!("{cdn}thumb.jpg"))
        );
        assert_eq!(scene.tracks.len(), 2);
        assert_eq!(scene.tracks[0].title, "Title");
        assert_eq!(scene.tracks[1].uri, "spotify:track:bbbbbbbbbbbbbbbbbbbbbb");
        assert_eq!(scene.top.as_ref().unwrap().alpha, 0.5);
        assert_eq!(scene.tint.as_deref(), Some("#112233"));
    }

    #[test]
    fn artist_card_pack() {
        let cdn = "https://campaigns-service.spotifycdn.com/";
        let url = |name: &str| image(&format!("{cdn}{name}"));
        let stat = |label: &str, value: &str| {
            [bytes(1, label.as_bytes()), bytes(2, value.as_bytes())].concat()
        };
        let back = [
            bytes(1, &stat("Fans", "5%")),
            bytes(
                6,
                &[
                    bytes(1, b"Top song"),
                    bytes(2, b"Song A"),
                    bytes(3, &url("song.png")),
                ]
                .concat(),
            ),
        ]
        .concat();
        let front = [
            bytes(1, b"Artist One"),
            number(2, 1),
            bytes(3, &url("artist.png")),
            bytes(4, &stat("Minutes", "1,234")),
            bytes(11, b"#111111"),
            bytes(11, b"#222222"),
            bytes(15, &bytes(1, b"https://p.scdn.co/mp3-preview/z")),
            bytes(21, &back),
            bytes(26, b"spotify:artist:abcdefghijklmnopqrstuv"),
        ]
        .concat();
        let body = [
            bytes(3, &front),
            bytes(
                4,
                &[bytes(1, &url("title.png")), bytes(2, &url("back.png"))].concat(),
            ),
            bytes(11, &url("light.png")),
        ]
        .concat();
        let story = &parse_feed(&feed("artist-cards-reveal-1", CARDS_REVEAL, &body)).stories[0];
        let pack = story.pack.as_ref().unwrap();
        assert_eq!(pack.variant, "reveal");
        assert_eq!(
            pack.title_image.as_ref().unwrap().url,
            format!("{cdn}title.png")
        );
        assert_eq!(
            pack.opening_light.as_ref().unwrap().url,
            format!("{cdn}light.png")
        );
        let card = &story.cards[0];
        assert_eq!((card.name.as_str(), card.rank), ("Artist One", 1));
        assert_eq!(card.colours.len(), 2);
        assert_eq!(
            card.audio.as_deref(),
            Some("https://p.scdn.co/mp3-preview/z")
        );
        let slots: Vec<_> = card.stats.iter().map(|stat| stat.slot.as_str()).collect();
        assert_eq!(slots, ["front_left", "front_right"]);
        assert_eq!(card.top_song.as_ref().unwrap().name, "Song A");
    }
}
