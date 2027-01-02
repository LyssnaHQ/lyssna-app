# Lyssna Lyrics changes for desktop

This branch covers shared behavior from [plugin v1.9.2 through e4f50c8a](https://github.com/LyssnaHQ/lyssna-lyrics/compare/v1.9.2...e4f50c8a). The desktop starting point was b9b88bf7.

## Changes to review

- **Suggest a split...** sends the selected parts and optional Lyssna song ID for moderation. The local dictionary changes only when an approved update arrives.
- Creator searches Genius without redundant artist credits. Desktop and web imports skip conflicting automatic remix and medley matches while preserving manual links and reviewer decisions.
- Creator keeps intentional lowercase openings and joins adjacent selected words without losing syllable timing.
- Only exact dictionary entries supply automatic splits. The API dictionary can load from cache. Manual splitting remains available. Old personal splits stay in storage and are excluded from sync.
- Admins can confirm a case-sensitive prefix exception for all songs. Disputing one issue stays separate. The API replaces the exception list, so simultaneous edits from different clients can conflict.
- Only an active section pins, including in the lyrics popout. Lyric text blur can be disabled. Resting lines keep their final position.
- Combined characters animate together. Rebuild the lyric engine for the Space Gravity timing change. Desktop includes local CJK font subsets for offline use and rechecks line positions when fonts load.
- Seasonal effects support a device-only UTC offset and clock. Calendar lookups retry sooner after failures and the clock refreshes on focus.

## Existing desktop behavior

The desktop app already has compact lyric seeking preferences, separate Space Gravity fade timers, a 24-hour countdown, city time zones, Shift for free spectrogram dragging and timing shortcuts during Genius review. Auto translate is outside the cloud preference list.

## Scope

Spotify host controls, DJ playback metadata, sidebar transitions, Canvas preloading, Spotify audio capture retries, plugin delivery and performance-only changes stay outside this backfill. Desktop uses its own playback and window integration. Desktop builds and runtime checks are pending maintainer review.
