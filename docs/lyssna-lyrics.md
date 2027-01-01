# Lyssna Lyrics changes for desktop

This branch covers shared behavior from [plugin v1.9.2 through e4f50c8a](https://github.com/LyssnaHQ/lyssna-lyrics/compare/v1.9.2...e4f50c8a). The desktop starting point was b9b88bf7.

## Changes to review

- Creator keeps intentional lowercase openings and joins adjacent selected words without losing syllable timing.
- Only exact dictionary entries supply automatic splits. The API dictionary can load from cache. Manual splitting remains available. Old personal splits stay in storage and are excluded from sync.
- Admins can confirm a case-sensitive prefix exception for all songs. Disputing one issue stays separate. The API replaces the exception list, so simultaneous edits from different clients can conflict.
- Only an active section pins, including in the lyrics popout. Lyric text blur can be disabled. Resting lines keep their final position.
- Combined characters animate together. Rebuild the lyric engine for the Space Gravity timing change. Desktop includes local CJK font subsets for offline use and rechecks line positions when fonts load.
- Seasonal effects support a device-only UTC offset and clock. Calendar lookups retry sooner after failures and the clock refreshes on focus.

## Existing desktop behavior

The desktop app already has compact lyric seeking preferences, separate Space Gravity fade timers, a 24-hour countdown, city time zones, Shift for free spectrogram dragging and timing shortcuts during Genius review. Auto translate is outside the cloud preference list.

## Audio recovery follow-up

- The plugin now retries a short recording gap with a wider contiguous survey after its ordinary retries fail. It can replace an unverified start or end of a saved section when the other side matches, and requires independent takes to agree before replacing existing audio.
- Desktop already has a manual whole-song fallback: **Sync** records the song again from the start and checks timing with short playback probes. It restores the snapshot when a pass is cancelled or stops with an error.
- Automatic wider gap recovery is not ported. The desktop recording is an in-memory Soloist output with stretch placement and soft edges, not the plugin's IndexedDB gap-repair pipeline. Replacing only part of the native recording, or automatically re-recording a missing section twice and comparing the takes, still needs a native design. No desktop code was changed for this follow-up.

## Scope

Spotify host controls, DJ playback metadata, sidebar transitions, Canvas preloading, Spotify audio capture retries, plugin delivery and performance-only changes stay outside this backfill. Desktop uses its own playback and window integration. Desktop builds and runtime checks are pending maintainer review.
