//! The local diagnostics log: whether it is kept, and a copy with private
//! details taken out for sharing.

use std::{
    collections::HashMap,
    sync::atomic::{AtomicBool, Ordering},
};

static KEPT: AtomicBool = AtomicBool::new(true);

pub fn set_kept(kept: bool) {
    KEPT.store(kept, Ordering::Relaxed);
}

pub fn kept() -> bool {
    KEPT.load(Ordering::Relaxed)
}

const FILES: [&str; 3] = [
    "start-times.log",
    "player-events.old.log",
    "player-events.log",
];

/// Everything logged so far, ready to share.
pub fn export(settings: &crate::config::Settings) -> anyhow::Result<String> {
    let directory = crate::config::data_dir()?.join("diagnostics");
    let mut text = format!(
        "Lyssna {} on {} {}\nExported {}\nLogging {}, Soloist {}, Liquid Glass {}, reduced motion {}\n",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH,
        time::OffsetDateTime::now_utc()
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap_or_default(),
        on(kept()),
        on(settings.soloist),
        on(settings.liquid_glass),
        on(settings.reduce_motion),
    );
    let mut redaction = Redaction::default();
    for name in FILES {
        let Ok(bytes) = std::fs::read(directory.join(name)) else {
            continue;
        };
        text += &format!("\n== {name} ==\n");
        for line in String::from_utf8_lossy(&bytes).lines() {
            if let Some(line) = redaction.line(line) {
                text += &line;
                text.push('\n');
            }
        }
    }
    Ok(text)
}

fn on(value: bool) -> &'static str {
    if value { "on" } else { "off" }
}

/// Numbers songs and other items in the order they appear, so lines about
/// the same one still match up.
#[derive(Default)]
struct Redaction {
    seen: HashMap<String, usize>,
}

impl Redaction {
    fn line(&mut self, line: &str) -> Option<String> {
        let lower = line.to_lowercase();
        if ["token", "password", "secret", "cookie", "bearer"]
            .iter()
            .any(|word| lower.contains(word))
        {
            return None;
        }
        let mut result = String::with_capacity(line.len());
        let mut rest = line;
        while let Some(first) = rest.chars().next() {
            if first == '"' {
                let end = rest[1..].find('"').map_or(rest.len(), |end| end + 2);
                result += &self.quoted(&rest[..end]);
                rest = &rest[end..];
                continue;
            }
            // A folder can hold spaces, so a path runs to the line's end.
            if starts_path(rest) {
                result += "<path>";
                break;
            }
            let end = rest
                .find(|character| !in_word(character))
                .unwrap_or(rest.len());
            if end == 0 {
                result.push(first);
                rest = &rest[first.len_utf8()..];
                continue;
            }
            result += &self.word(&rest[..end]);
            rest = &rest[end..];
        }
        Some(result)
    }

    fn quoted(&mut self, text: &str) -> String {
        let inner = text.trim_matches('"');
        if is_item(inner) {
            format!("\"{}\"", self.item(inner))
        } else {
            "\"…\"".into()
        }
    }

    fn word(&mut self, word: &str) -> String {
        let core = word.trim_end_matches(['.', ':', ',']);
        let tail = &word[core.len()..];
        let shown = if core.contains("://") {
            "<link>".into()
        } else if core.contains('@') {
            "<email>".into()
        } else if is_item(core) {
            self.item(core)
        } else if let Some((name, value)) = core.split_once('=') {
            format!("{name}={}", self.word(value))
        } else if is_address(core) {
            "<host>".into()
        } else if is_code(core) {
            "<id>".into()
        } else {
            core.into()
        };
        shown + tail
    }

    fn item(&mut self, uri: &str) -> String {
        let kind = uri.rsplit_once(':').map_or("item", |(kind, _)| kind);
        // A playlist's older form names its owner before the playlist.
        let kind = kind.split(':').take(2).collect::<Vec<_>>().join(":");
        let next = self.seen.len() + 1;
        let number = *self.seen.entry(uri.to_owned()).or_insert(next);
        format!("{kind}:#{number}")
    }
}

fn in_word(character: char) -> bool {
    character.is_alphanumeric() || "._:%@-/+=?&~".contains(character)
}

fn starts_path(text: &str) -> bool {
    let bytes = text.as_bytes();
    (bytes.len() > 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'\\' | b'/'))
        || text.starts_with("\\\\")
        || ["/Users/", "/home/", "/Volumes/", "/tmp/", "/var/"]
            .iter()
            .any(|root| text.starts_with(root))
}

fn is_item(word: &str) -> bool {
    ["spotify:", "ytm:", "youtube:", "local:"]
        .iter()
        .any(|scheme| word.starts_with(scheme))
}

fn is_address(word: &str) -> bool {
    let host = word.split(['/', ':']).next().unwrap_or_default();
    if host.parse::<std::net::IpAddr>().is_ok() || word.parse::<std::net::IpAddr>().is_ok() {
        return true;
    }
    let mut labels = host.rsplit('.');
    let last = labels.next().unwrap_or_default();
    labels.next().is_some_and(|label| !label.is_empty())
        && last.len() >= 2
        && last.chars().all(char::is_alphabetic)
}

/// Item and device ids, ISRCs and account names Spotify makes up.
fn is_code(word: &str) -> bool {
    let plain = word
        .chars()
        .all(|character| character.is_ascii_alphanumeric() || character == '-' || character == '_');
    let digits = word.bytes().filter(u8::is_ascii_digit).count();
    let letters = word.bytes().filter(u8::is_ascii_alphabetic).count();
    let isrc = word.len() == 12
        && word.bytes().take(2).all(|byte| byte.is_ascii_uppercase())
        && word.bytes().skip(5).all(|byte| byte.is_ascii_digit());
    // A YouTube video id: 11 characters of mixed case.
    let video = word.len() == 11
        && word.bytes().any(|byte| byte.is_ascii_lowercase())
        && word.bytes().skip(1).any(|byte| byte.is_ascii_uppercase())
        && (digits > 0 || word.contains(['-', '_']));
    plain && (isrc || video || (word.len() >= 8 && digits >= 2 && letters >= 2 && !timing(word)))
}

/// `1234567ms` and the like.
fn timing(word: &str) -> bool {
    let unit = word.trim_start_matches(|character: char| character.is_ascii_digit());
    unit.len() < word.len() && unit.len() <= 4 && unit.chars().all(char::is_alphabetic)
}

#[cfg(test)]
mod tests {
    use super::Redaction;

    fn shown(line: &str) -> String {
        Redaction::default().line(line).unwrap()
    }

    #[test]
    fn songs_become_numbers_that_still_match_up() {
        let mut redaction = Redaction::default();
        let mut line = |text| redaction.line(text).unwrap();
        assert_eq!(
            line("2026-12-10T03:28:11.354543Z event playing spotify:track:0123456789abcdefghijkl"),
            "2026-12-10T03:28:11.354543Z event playing spotify:track:#1"
        );
        assert_eq!(
            line("event preloaded spotify:track:abcdefghijkl0123456789"),
            "event preloaded spotify:track:#2"
        );
        assert_eq!(
            line("by Some(Uri(\"spotify:track:0123456789abcdefghijkl\")), using"),
            "by Some(Uri(\"spotify:track:#1\")), using"
        );
        assert_eq!(
            line("open spotify:user:someone:playlist:0123456789abcdefghijkl"),
            "open spotify:user:#3"
        );
    }

    #[test]
    fn names_places_and_ids_are_taken_out() {
        assert_eq!(
            shown("seek to 1200ms shown: device Some(\"a1b2c3\") \"Sam's laptop\""),
            "seek to 1200ms shown: device Some(\"…\") \"…\""
        );
        assert_eq!(
            shown(r"open failed: C:\Users\Sam Lee\Music\Song.mp3 is busy"),
            "open failed: <path>"
        );
        assert_eq!(
            shown("cannot reach https://example.com/a?b=c or lyrics.example.com:443."),
            "cannot reach <link> or <host>."
        );
        assert_eq!(
            shown("signed in as sam@example.com"),
            "signed in as <email>"
        );
        assert_eq!(shown("peer 192.168.0.12:4070 closed"), "peer <host> closed");
        assert_eq!(
            shown("isrc lookup USRC17607839 failed"),
            "isrc lookup <id> failed"
        );
        assert_eq!(
            shown("ytm music video ready: dQw4w9WgXcQ"),
            "ytm music video ready: <id>"
        );
        assert_eq!(
            shown("active device now 1ef45a2b (this computer)"),
            "active device now <id> (this computer)"
        );
        assert_eq!(Redaction::default().line("access token expired"), None);
    }

    #[test]
    fn timings_and_module_names_stay() {
        for line in [
            "librespot WARN librespot_connect::spirc: SetVolume(32768) will be ignored",
            "browse sent artist 50 songs 1234567ms after asking",
            "video audio level: video -9.1 LUFS, gain 2.5 dB",
            "playback speed 100%",
            "command play-list",
        ] {
            assert_eq!(shown(line), line);
        }
    }

    #[test]
    #[ignore = "reads this computer's own log"]
    fn exports_this_computers_log() {
        let settings = crate::config::Settings::default();
        let text = super::export(&settings).unwrap();
        std::fs::write("target/diagnostics/export.txt", text).unwrap();
    }
}
