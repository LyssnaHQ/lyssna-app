//! Wire protocol and security allowlists for the hidden YouTube Music WebView engine.
//!
//! Referenced behaviorally from `ytmdesktop` (`YTMViewManager`, `PlayerStateStore`,
//! `remote.ts`), implemented natively for Tauri 2 over WebView host messaging
//! (`window.chrome.webview.postMessage` on Windows, `WKScriptMessageHandler` on macOS).

use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;

pub const YTM_HOME_URL: &str = "https://music.youtube.com/";
pub const YTM_LOGIN_URL: &str = "https://accounts.google.com/ServiceLogin?ltmpl=music&service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2Fsignin%3Faction_handle_signin%3Dtrue%26app%3Ddesktop%26next%3Dhttps%253A%252F%252Fmusic.youtube.com%252F";

/// Supported Google ccTLD suffixes for `accounts.*` and `myaccount.*` sign-in flows.
const GOOGLE_DOMAINS: &[&str] = &[
    ".google.com",
    ".google.ad",
    ".google.ae",
    ".google.com.af",
    ".google.com.ag",
    ".google.al",
    ".google.am",
    ".google.co.ao",
    ".google.com.ar",
    ".google.as",
    ".google.at",
    ".google.com.au",
    ".google.az",
    ".google.ba",
    ".google.com.bd",
    ".google.be",
    ".google.bf",
    ".google.bg",
    ".google.com.bh",
    ".google.bi",
    ".google.bj",
    ".google.com.bn",
    ".google.com.bo",
    ".google.com.br",
    ".google.bs",
    ".google.bt",
    ".google.co.bw",
    ".google.by",
    ".google.com.bz",
    ".google.ca",
    ".google.cd",
    ".google.cf",
    ".google.cg",
    ".google.ch",
    ".google.ci",
    ".google.co.ck",
    ".google.cl",
    ".google.cm",
    ".google.cn",
    ".google.com.co",
    ".google.co.cr",
    ".google.com.cu",
    ".google.cv",
    ".google.com.cy",
    ".google.cz",
    ".google.de",
    ".google.dj",
    ".google.dk",
    ".google.dm",
    ".google.com.do",
    ".google.dz",
    ".google.com.ec",
    ".google.ee",
    ".google.com.eg",
    ".google.es",
    ".google.com.et",
    ".google.fi",
    ".google.com.fj",
    ".google.fm",
    ".google.fr",
    ".google.ga",
    ".google.ge",
    ".google.gg",
    ".google.com.gh",
    ".google.com.gi",
    ".google.gl",
    ".google.gm",
    ".google.gr",
    ".google.com.gt",
    ".google.gy",
    ".google.com.hk",
    ".google.hn",
    ".google.hr",
    ".google.ht",
    ".google.hu",
    ".google.co.id",
    ".google.ie",
    ".google.co.il",
    ".google.im",
    ".google.co.in",
    ".google.iq",
    ".google.is",
    ".google.it",
    ".google.je",
    ".google.com.jm",
    ".google.jo",
    ".google.co.jp",
    ".google.co.ke",
    ".google.com.kh",
    ".google.ki",
    ".google.kg",
    ".google.co.kr",
    ".google.com.kw",
    ".google.kz",
    ".google.la",
    ".google.com.lb",
    ".google.li",
    ".google.lk",
    ".google.co.ls",
    ".google.lt",
    ".google.lu",
    ".google.lv",
    ".google.com.ly",
    ".google.co.ma",
    ".google.md",
    ".google.me",
    ".google.mg",
    ".google.mk",
    ".google.ml",
    ".google.com.mm",
    ".google.mn",
    ".google.com.mt",
    ".google.mu",
    ".google.mv",
    ".google.mw",
    ".google.com.mx",
    ".google.com.my",
    ".google.co.mz",
    ".google.com.na",
    ".google.com.ng",
    ".google.com.ni",
    ".google.ne",
    ".google.nl",
    ".google.no",
    ".google.com.np",
    ".google.nr",
    ".google.nu",
    ".google.co.nz",
    ".google.com.om",
    ".google.com.pa",
    ".google.com.pe",
    ".google.com.pg",
    ".google.com.ph",
    ".google.com.pk",
    ".google.pl",
    ".google.pn",
    ".google.com.pr",
    ".google.ps",
    ".google.pt",
    ".google.com.py",
    ".google.com.qa",
    ".google.ro",
    ".google.ru",
    ".google.rw",
    ".google.com.sa",
    ".google.com.sb",
    ".google.sc",
    ".google.se",
    ".google.com.sg",
    ".google.sh",
    ".google.si",
    ".google.sk",
    ".google.com.sl",
    ".google.sn",
    ".google.so",
    ".google.sm",
    ".google.sr",
    ".google.st",
    ".google.com.sv",
    ".google.td",
    ".google.tg",
    ".google.co.th",
    ".google.com.tj",
    ".google.tl",
    ".google.tm",
    ".google.tn",
    ".google.to",
    ".google.com.tr",
    ".google.tt",
    ".google.com.tw",
    ".google.co.tz",
    ".google.com.ua",
    ".google.co.ug",
    ".google.co.uk",
    ".google.com.uy",
    ".google.co.uz",
    ".google.com.vc",
    ".google.co.ve",
    ".google.co.vi",
    ".google.com.vn",
    ".google.vu",
    ".google.ws",
    ".google.rs",
    ".google.co.za",
    ".google.co.zm",
    ".google.co.zw",
    ".google.cat",
];

/// Returns true only when `source` is an `https://music.youtube.com` origin on default port 443.
pub fn is_allowed_message_origin(source: &str) -> bool {
    let Ok(url) = Url::parse(source) else {
        return false;
    };
    url.scheme() == "https"
        && url.host_str() == Some("music.youtube.com")
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
}

/// Returns true if `url` is a Google Accounts sign-in host (`accounts.<google>` or `myaccount.<google>`).
pub fn is_google_accounts_url(url: &Url) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    for prefix in ["accounts", "myaccount"] {
        if let Some(rest) = host.strip_prefix(prefix)
            && GOOGLE_DOMAINS.contains(&rest)
        {
            return true;
        }
    }
    false
}

/// Returns true when the `"ytm-engine"` WebView is permitted to navigate to `url`.
///
/// Mirrors `ytmdesktop`'s `isPreventedNavOrRedirect` allowlist so sign-in, consent,
/// and YouTube Music pages work while blocking arbitrary external navigation.
pub fn is_allowed_ytm_navigation(url: &Url) -> bool {
    if url.as_str() == "about:blank" {
        return true;
    }
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    if matches!(
        host,
        "music.youtube.com"
            | "consent.youtube.com"
            | "accounts.youtube.com"
            | "consent.google.com"
            | "gds.google.com"
    ) {
        return true;
    }
    if matches!(host, "www.youtube.com" | "youtube.com")
        && matches!(
            url.path(),
            "/signin" | "/premium" | "/musicpremium" | "/signin_prompt"
        )
    {
        return true;
    }
    is_google_accounts_url(url)
}

/// Regions that require YouTube Music Premium redirect unauthenticated sessions to
/// `/premium` or `/musicpremium`; redirect those straight to Google ServiceLogin.
pub fn is_premium_region_redirect(url: &Url) -> bool {
    url.scheme() == "https"
        && matches!(url.host_str(), Some("www.youtube.com" | "youtube.com"))
        && matches!(url.path(), "/premium" | "/musicpremium")
}

/// Validates that an InnerTube endpoint path is strictly under `/youtubei/v1/`.
pub fn is_valid_innertube_endpoint(endpoint: &str) -> bool {
    endpoint.starts_with("/youtubei/v1/")
        && endpoint.len() <= 128
        && !endpoint.contains("..")
        && !endpoint.contains('?')
        && !endpoint.contains('#')
        && endpoint
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'_' | b'-'))
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum YtmVideoState {
    #[default]
    Unknown,
    Unstarted,
    Ended,
    Playing,
    Paused,
    Buffering,
    Cued,
}

impl YtmVideoState {
    pub fn from_player_code(code: i32) -> Self {
        match code {
            -1 => Self::Unstarted,
            0 => Self::Ended,
            1 => Self::Playing,
            2 => Self::Paused,
            3 => Self::Buffering,
            5 => Self::Cued,
            _ => Self::Unknown,
        }
    }

    pub fn is_playing(self) -> bool {
        matches!(self, Self::Playing | Self::Buffering)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum YtmRepeatMode {
    #[default]
    None,
    All,
    One,
}

impl YtmRepeatMode {
    pub fn to_lyssna_str(self) -> &'static str {
        match self {
            Self::None => "off",
            Self::All => "context",
            Self::One => "track",
        }
    }

    pub fn from_lyssna_str(value: &str) -> Option<Self> {
        match value {
            "off" => Some(Self::None),
            "context" => Some(Self::All),
            "track" => Some(Self::One),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum YtmLikeStatus {
    #[default]
    Unknown,
    Indifferent,
    Like,
    Dislike,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum YtmVideoType {
    #[default]
    Unknown,
    MusicAudio,
    MusicVideo,
    MusicUploaded,
    PodcastEpisode,
}

impl YtmVideoType {
    pub fn from_ytm_str(value: &str) -> Self {
        match value {
            "MUSIC_VIDEO_TYPE_ATV" => Self::MusicAudio,
            "MUSIC_VIDEO_TYPE_OMV" | "MUSIC_VIDEO_TYPE_UGC" => Self::MusicVideo,
            "MUSIC_VIDEO_TYPE_PRIVATELY_OWNED_TRACK" => Self::MusicUploaded,
            "MUSIC_VIDEO_TYPE_PODCAST_EPISODE" => Self::PodcastEpisode,
            _ => Self::Unknown,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtmThumbnail {
    pub url: String,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtmAlbumRef {
    pub id: String,
    pub text: String,
}

/// One of a song's artists. Those without a YouTube Music page have no ID.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtmArtistRef {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtmVideoDetails {
    pub video_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub channel_id: Option<String>,
    /// Empty when only `author` is known, such as an upload's channel.
    #[serde(default)]
    pub artists: Vec<YtmArtistRef>,
    #[serde(default)]
    pub album: Option<YtmAlbumRef>,
    #[serde(default)]
    pub length_seconds: f64,
    #[serde(default)]
    pub thumbnails: Vec<YtmThumbnail>,
    #[serde(default)]
    pub playlist_id: Option<String>,
    #[serde(default)]
    pub video_type: YtmVideoType,
    #[serde(default)]
    pub like_status: YtmLikeStatus,
    #[serde(default)]
    pub has_full_metadata: bool,
    #[serde(default)]
    pub is_live: bool,
    #[serde(default)]
    pub view_count: Option<u64>,
    #[serde(default)]
    pub like_count: Option<u64>,
    #[serde(default)]
    pub release_date: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtmQueueItem {
    pub video_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub author: String,
    /// Empty when only `author` is known, such as an upload's channel.
    #[serde(default)]
    pub artists: Vec<YtmArtistRef>,
    #[serde(default)]
    pub duration: String,
    #[serde(default)]
    pub duration_ms: u64,
    #[serde(default)]
    pub selected: bool,
    #[serde(default)]
    pub thumbnails: Vec<YtmThumbnail>,
    #[serde(default)]
    pub album: Option<YtmAlbumRef>,
    #[serde(default)]
    pub playlist_id: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtmQueueSnapshot {
    #[serde(default)]
    pub items: Vec<YtmQueueItem>,
    #[serde(default)]
    pub automix_items: Vec<YtmQueueItem>,
    #[serde(default)]
    pub selected_index: Option<usize>,
    /// How many of the next items the listener queued.
    #[serde(default)]
    pub queued: usize,
    #[serde(default)]
    pub autoplay: bool,
    #[serde(default)]
    pub is_infinite: bool,
    #[serde(default)]
    pub repeat_mode: YtmRepeatMode,
    #[serde(default)]
    pub shuffle_enabled: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum YtmSignal {
    NewPlayback,
    Ended,
    HookError,
}

/// Messages posted from `script.js` inside `https://music.youtube.com` to Rust.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum InboundMessage {
    Ready {
        #[serde(default)]
        signed_in: bool,
    },
    AuthChanged {
        signed_in: bool,
    },
    PlayerState {
        state: YtmVideoState,
        #[serde(default, rename = "progressSeconds")]
        progress_seconds: Option<f64>,
    },
    Progress {
        #[serde(rename = "progressSeconds")]
        progress_seconds: f64,
    },
    StoreState {
        #[serde(default)]
        queue: YtmQueueSnapshot,
        /// The song `like_status` and `like_count` are about.
        #[serde(default, rename = "videoId")]
        video_id: String,
        #[serde(default, rename = "likeStatus")]
        like_status: YtmLikeStatus,
        #[serde(default, rename = "likeCount")]
        like_count: Option<u64>,
        #[serde(default)]
        volume: u8,
        #[serde(default)]
        muted: bool,
        #[serde(default, rename = "adPlaying")]
        ad_playing: bool,
    },
    VideoDetails {
        details: YtmVideoDetails,
    },
    Signal {
        signal: YtmSignal,
        #[serde(default)]
        message: Option<String>,
    },
    RpcResponse {
        id: String,
        ok: bool,
        #[serde(default)]
        data: Option<Value>,
        #[serde(default)]
        error: Option<String>,
    },
    Log {
        level: String,
        message: String,
    },
    AudioMeters {
        #[serde(default)]
        levels: Vec<u8>,
        #[serde(default)]
        spectrum: Vec<u8>,
    },
    AdState {
        #[serde(default)]
        ad: Option<crate::model::AdInfo>,
    },
    /// A JPEG data URL of the ad's current frame, sent several times a second.
    AdFrame {
        frame: String,
    },
}

/// Messages sent from Rust to `script.js` inside `https://music.youtube.com`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum OutboundMessage {
    Command {
        command: String,
        #[serde(default)]
        args: Vec<Value>,
    },
    RpcRequest {
        id: String,
        method: String,
        #[serde(default)]
        params: Value,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn message_origin_allows_only_https_music_youtube_com() {
        assert!(is_allowed_message_origin("https://music.youtube.com/"));
        assert!(is_allowed_message_origin(
            "https://music.youtube.com/watch?v=dQw4w9WgXcQ"
        ));
        assert!(!is_allowed_message_origin("http://music.youtube.com/"));
        assert!(!is_allowed_message_origin(
            "https://music.youtube.com:8443/"
        ));
        assert!(!is_allowed_message_origin("https://accounts.google.com/"));
        assert!(!is_allowed_message_origin("https://evil.example/"));
        assert!(!is_allowed_message_origin("about:blank"));
    }

    #[test]
    fn navigation_allowlist_matches_ytmdesktop_rules() {
        for allowed in [
            "about:blank",
            "https://music.youtube.com/",
            "https://music.youtube.com/watch?v=abc",
            "https://accounts.google.com/ServiceLogin",
            "https://accounts.google.co.uk/signin",
            "https://myaccount.google.com/",
            "https://consent.youtube.com/m",
            "https://accounts.youtube.com/accounts/SetSID",
            "https://www.youtube.com/signin",
            "https://www.youtube.com/musicpremium",
        ] {
            let url = Url::parse(allowed).unwrap();
            assert!(is_allowed_ytm_navigation(&url), "should allow {allowed}");
        }
        for blocked in [
            "http://music.youtube.com/",
            "https://www.youtube.com/watch?v=abc",
            "https://evil.google.com/",
            "https://accounts.evil.com/",
            "https://example.com/",
            "javascript:alert(1)",
        ] {
            let url = Url::parse(blocked).unwrap();
            assert!(!is_allowed_ytm_navigation(&url), "should block {blocked}");
        }
    }

    #[test]
    fn premium_region_redirect_detects_only_youtube_premium_paths() {
        assert!(is_premium_region_redirect(
            &Url::parse("https://www.youtube.com/premium").unwrap()
        ));
        assert!(is_premium_region_redirect(
            &Url::parse("https://youtube.com/musicpremium").unwrap()
        ));
        assert!(!is_premium_region_redirect(
            &Url::parse("https://music.youtube.com/").unwrap()
        ));
    }

    #[test]
    fn innertube_endpoint_validation_rejects_traversal_and_external_paths() {
        assert!(is_valid_innertube_endpoint("/youtubei/v1/browse"));
        assert!(is_valid_innertube_endpoint("/youtubei/v1/search"));
        assert!(is_valid_innertube_endpoint(
            "/youtubei/v1/account/account_menu"
        ));
        assert!(!is_valid_innertube_endpoint("/youtubei/v1/../other"));
        assert!(!is_valid_innertube_endpoint("https://evil.example/api"));
        assert!(!is_valid_innertube_endpoint("/youtubei/v1/browse?key=x"));
    }

    #[test]
    fn inbound_and_outbound_messages_round_trip_json() {
        let ready = r#"{"type":"ready","signed_in":true}"#;
        let parsed: InboundMessage = serde_json::from_str(ready).unwrap();
        assert_eq!(parsed, InboundMessage::Ready { signed_in: true });

        let progress = r#"{"type":"progress","progressSeconds":42.5}"#;
        let parsed: InboundMessage = serde_json::from_str(progress).unwrap();
        assert_eq!(
            parsed,
            InboundMessage::Progress {
                progress_seconds: 42.5
            }
        );

        let outbound = OutboundMessage::RpcRequest {
            id: "1".into(),
            method: "innertube".into(),
            params: serde_json::json!({"endpoint": "/youtubei/v1/search"}),
        };
        let encoded = serde_json::to_string(&outbound).unwrap();
        let decoded: OutboundMessage = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded, outbound);
    }
}
