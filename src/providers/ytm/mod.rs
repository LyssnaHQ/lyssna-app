//! YouTube Music provider engine (WebView + `YTMHook` + InnerTube).

pub mod bridge;
pub mod innertube;
pub mod protocol;
#[cfg(all(feature = "desktop", debug_assertions))]
pub mod spike;
#[cfg(all(feature = "desktop", target_os = "linux"))]
mod webkitgtk;
#[cfg(feature = "desktop")]
pub mod webview;

pub use bridge::{YtmBridge, YtmBridgeEvent, YtmLiveState};
pub use protocol::{
    YtmAlbumRef, YtmLikeStatus, YtmQueueItem, YtmQueueSnapshot, YtmRepeatMode, YtmSignal,
    YtmThumbnail, YtmVideoDetails, YtmVideoState, YtmVideoType,
};
