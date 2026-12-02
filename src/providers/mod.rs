//! Multi-provider music backend registry and implementations.
//!
//! Designed so Spotify, YouTube Music, and future providers (such as SoundCloud)
//! share one unified interface, URI routing model, and aggregation layer.

pub mod ytm;
