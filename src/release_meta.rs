//! A song's release details as the TTML Creator writes them into a file.

use librespot_core::SpotifyId;
use librespot_protocol::metadata::{Album, Date, ExternalId, Track, copyright};
use serde::Serialize;

#[derive(Debug, PartialEq, Serialize)]
pub struct Field {
    pub key: &'static str,
    pub values: Vec<String>,
}

fn id(gid: &[u8]) -> Option<String> {
    Some(SpotifyId::from_raw(gid).ok()?.to_base62())
}

fn date(date: &Date) -> Option<String> {
    let year = (date.year() > 0).then(|| format!("{:04}", date.year()))?;
    Some(match (date.month(), date.day()) {
        (month @ 1..=12, day @ 1..=31) => format!("{year}-{month:02}-{day:02}"),
        (month @ 1..=12, _) => format!("{year}-{month:02}"),
        _ => year,
    })
}

fn external(ids: &[ExternalId], kind: &str) -> Option<String> {
    ids.iter()
        .find(|id| id.type_().eq_ignore_ascii_case(kind))
        .map(|id| id.id().to_owned())
}

fn number(value: i32) -> Option<String> {
    (value > 0).then(|| value.to_string())
}

pub fn fields(track: &Track, album: &Album) -> Vec<Field> {
    let notices = |kind: copyright::Type| {
        album
            .copyright
            .iter()
            .filter(|notice| notice.type_() == kind)
            .map(|notice| notice.text().to_owned())
            .collect()
    };
    let songs = album
        .disc
        .iter()
        .map(|disc| disc.track.len())
        .sum::<usize>();
    let kind = match album.type_str() {
        "" if album.has_type() => format!("{:?}", album.type_()),
        kind => kind.to_owned(),
    };
    let one = |value: Option<String>| value.into_iter().collect::<Vec<_>>();
    [
        (
            "isrc",
            one(external(&track.external_id, "isrc").map(|isrc| isrc.to_ascii_uppercase())),
        ),
        ("spotifyAlbumId", one(id(album.gid()))),
        (
            "spotifyArtistId",
            track.artist.iter().filter_map(|a| id(a.gid())).collect(),
        ),
        (
            "albumArtists",
            album.artist.iter().map(|a| a.name().to_owned()).collect(),
        ),
        ("releaseDate", one(album.date.as_ref().and_then(date))),
        ("trackNumber", one(number(track.number()))),
        ("discNumber", one(number(track.disc_number()))),
        ("trackTotal", one(number(songs as i32))),
        ("albumType", vec![kind.to_ascii_lowercase()]),
        ("label", vec![album.label().to_owned()]),
        ("upc", one(external(&album.external_id, "upc"))),
        ("ean", one(external(&album.external_id, "ean"))),
        ("copyright", notices(copyright::Type::C)),
        ("phonographicCopyright", notices(copyright::Type::P)),
        ("explicit", vec![track.explicit().to_string()]),
    ]
    .into_iter()
    .filter_map(|(key, values)| {
        let mut kept: Vec<String> = Vec::new();
        for value in values {
            let value = value.trim();
            if !value.is_empty() && !kept.iter().any(|old| old == value) {
                kept.push(value.to_owned());
            }
        }
        (!kept.is_empty()).then_some(Field { key, values: kept })
    })
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use librespot_protocol::metadata::{Artist, Copyright, Disc};

    fn external_id(kind: &str, value: &str) -> ExternalId {
        let mut id = ExternalId::new();
        id.set_type(kind.into());
        id.set_id(value.into());
        id
    }

    #[test]
    fn release_details_come_from_the_song_and_its_album() {
        let mut artist = Artist::new();
        artist.set_gid(vec![0; 16]);
        artist.set_name("Someone".into());
        let mut track = Track::new();
        track.artist.push(artist.clone());
        track.set_number(3);
        track.set_explicit(true);
        track.external_id.push(external_id("isrc", "usum71703861"));
        let mut album = Album::new();
        album.artist = vec![artist.clone(), artist];
        album.set_type(librespot_protocol::metadata::album::Type::EP);
        let mut released = Date::new();
        released.set_year(2020);
        released.set_month(7);
        album.date = Some(released).into();
        let mut disc = Disc::new();
        disc.track = vec![Track::new(), Track::new()];
        album.disc = vec![disc.clone(), disc];
        let mut notice = Copyright::new();
        notice.set_type(copyright::Type::C);
        notice.set_text("2020 Label".into());
        album.copyright.push(notice);
        album.external_id.push(external_id("upc", "00602435"));
        let found = fields(&track, &album);
        let value = |key: &str| {
            found
                .iter()
                .find(|field| field.key == key)
                .map(|field| field.values.join("|"))
        };
        assert_eq!(value("isrc").as_deref(), Some("USUM71703861"));
        assert_eq!(
            value("spotifyArtistId").as_deref(),
            Some("0000000000000000000000")
        );
        assert_eq!(value("albumArtists").as_deref(), Some("Someone"));
        assert_eq!(value("releaseDate").as_deref(), Some("2020-07"));
        assert_eq!(value("trackNumber").as_deref(), Some("3"));
        assert_eq!(value("discNumber"), None);
        assert_eq!(value("trackTotal").as_deref(), Some("4"));
        assert_eq!(value("albumType").as_deref(), Some("ep"));
        assert_eq!(value("label"), None);
        assert_eq!(value("upc").as_deref(), Some("00602435"));
        assert_eq!(value("copyright").as_deref(), Some("2020 Label"));
        assert_eq!(value("phonographicCopyright"), None);
        assert_eq!(value("explicit").as_deref(), Some("true"));
    }
}
