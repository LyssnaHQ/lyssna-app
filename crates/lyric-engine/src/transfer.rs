//! Version 1 settings transfer wire format: validation, bidirectional
//! plugin <-> standalone preference mapping, and lyrics deduplication.

use std::collections::HashSet;

use serde_json::{Map, Value};

pub const TRANSFER_LIMIT: usize = 100 * 1024 * 1024;

const DIRECT_FIELDS: [(&str, &str); 38] = [
    ("playbackOffset", "lyric_offset_ms"),
    ("animationFpsCap", "animation_fps_cap"),
    ("animationFpsCapEnabled", "animation_fps_cap_enabled"),
    ("coverArtAnimation", "cover_animation"),
    ("liquidGlassDialogs", "liquid_glass"),
    ("motionArtwork", "animated_covers"),
    ("showNpvDynamicBg", "npv_ambience"),
    ("spaceGravityMode", "space_gravity"),
    ("enableExperimentalWordSync", "experimental_word_sync"),
    ("rightAlignLyrics", "lyrics_right_align"),
    ("duetLinePadding", "lyrics_wide_duet"),
    ("creditsFollowLastLine", "lyrics_credits_follow"),
    ("minimalLyricsMode", "lyrics_minimal"),
    ("lineHoverBackground", "lyrics_line_hover"),
    ("showNoLyricsNotice", "lyrics_no_lyrics_notice"),
    ("showLyricsCacheActionButton", "lyrics_cache_button"),
    ("scrollLeadEnabled", "lyrics_early_scroll"),
    ("scrollLeadMs", "lyrics_early_scroll_ms"),
    ("smoothScrolling", "lyrics_smooth_scroll"),
    ("seekFadeCompensation", "lyrics_seek_compensation"),
    ("showScrollToActiveButton", "lyrics_follow_button"),
    ("releaseYearPosition", "lyrics_year_position"),
    ("disableNpvLyrics", "lyrics_hide_npv"),
    ("hideNpvLyricsWhenUnavailable", "lyrics_hide_npv_empty"),
    ("staticBackgroundBlur", "lyrics_background_blur"),
    ("animateFullscreenClose", "fullscreen_animate_close"),
    ("rememberSettingsMenuLocation", "settings_remember_place"),
    ("developerMode", "developer_mode"),
    ("allowHidingSettings", "settings_allow_hiding"),
    ("discordCreditUsernames", "lyrics_discord_usernames"),
    ("discordLookupEndpoint", "discord_lookup_url"),
    ("externalCinemaLyricsAllowed", "cinema_lyrics"),
    ("ttmlMakerMode", "ttml_creator"),
    ("experiment:lyricsSkeleton", "lyrics_skeleton"),
    ("experiment:canvasImmersive", "canvas_lyrics"),
    ("experiment:newProgressBarStyling", "glass_seek"),
    ("experiment:keepOverlappingLines", "lyrics_keep_overlaps"),
    ("experiment:romajiAsWritten", "romaji_as_written"),
];

enum ChoiceVal {
    Bool(bool),
    Str(&'static str),
}

impl ChoiceVal {
    fn to_json(&self) -> Value {
        match *self {
            ChoiceVal::Bool(b) => Value::Bool(b),
            ChoiceVal::Str(s) => Value::String(s.into()),
        }
    }

    fn matches(&self, value: &Value) -> bool {
        match *self {
            ChoiceVal::Bool(b) => value.as_bool() == Some(b),
            ChoiceVal::Str(s) => value.as_str() == Some(s),
        }
    }
}

type ChoiceSpec = (
    &'static str,
    &'static str,
    &'static [(&'static str, ChoiceVal)],
);

const CHOICES: [ChoiceSpec; 11] = [
    (
        "romanizationDisplay",
        "romanization_below",
        &[
            ("underLine", ChoiceVal::Bool(true)),
            ("replace", ChoiceVal::Bool(false)),
        ],
    ),
    (
        "rendererVisualStyle",
        "lyrics_simple",
        &[
            ("bloom", ChoiceVal::Bool(true)),
            ("spring", ChoiceVal::Bool(false)),
        ],
    ),
    (
        "viewControlsPosition",
        "lyrics_toolbar_bottom",
        &[
            ("Top", ChoiceVal::Bool(false)),
            ("Bottom", ChoiceVal::Bool(true)),
        ],
    ),
    (
        "hideHidingIcon",
        "settings_hide_buttons",
        &[
            ("true", ChoiceVal::Bool(false)),
            ("false", ChoiceVal::Bool(true)),
        ],
    ),
    (
        "escapeKeyFunction",
        "lyrics_escape_exits",
        &[
            ("Exit Fullscreen", ChoiceVal::Bool(false)),
            ("Exit Fully", ChoiceVal::Bool(true)),
        ],
    ),
    (
        "memeFormat",
        "lyrics_word_filter",
        &[
            ("Off", ChoiceVal::Str("off")),
            ("Sentence case", ChoiceVal::Str("sentence")),
            ("Gibberish", ChoiceVal::Str("gibberish")),
            ("all lowercase", ChoiceVal::Str("lower")),
            ("ALL UPPERCASE", ChoiceVal::Str("upper")),
        ],
    ),
    (
        "pinnedFooterMode",
        "lyrics_pinned_footer",
        &[
            ("Off", ChoiceVal::Str("off")),
            ("No Writers", ChoiceVal::Str("no_writers")),
            ("Full", ChoiceVal::Str("full")),
        ],
    ),
    (
        "alwaysShowInFullscreen",
        "fullscreen_always_show",
        &[
            ("None", ChoiceVal::Str("none")),
            ("Controls", ChoiceVal::Str("controls")),
            ("Time", ChoiceVal::Str("time")),
            ("Both", ChoiceVal::Str("both")),
        ],
    ),
    (
        "showVolumeSliderFullscreen",
        "fullscreen_volume",
        &[
            ("Off", ChoiceVal::Str("off")),
            ("Left", ChoiceVal::Str("left")),
            ("Right", ChoiceVal::Str("right")),
            ("Below", ChoiceVal::Str("below")),
        ],
    ),
    (
        "lyricsCacheAction",
        "lyrics_cache_action",
        &[
            ("all-current", ChoiceVal::Str("song")),
            ("current-state", ChoiceVal::Str("reload")),
            ("stored-cache", ChoiceVal::Str("all")),
        ],
    ),
    (
        "staticBackgroundMode",
        "lyrics_background",
        &[
            ("off", ChoiceVal::Str("animated")),
            ("artistHeader", ChoiceVal::Str("artist")),
            ("coverArt", ChoiceVal::Str("cover")),
            ("color", ChoiceVal::Str("color")),
            ("none", ChoiceVal::Str("none")),
            ("legacy", ChoiceVal::Str("static")),
            ("default", ChoiceVal::Str("animated")),
            ("auto", ChoiceVal::Str("artist")),
        ],
    ),
];

fn has_unsafe_key(value: &Value) -> bool {
    match value {
        Value::Object(map) => map.iter().any(|(k, v)| {
            matches!(k.as_str(), "__proto__" | "prototype" | "constructor") || has_unsafe_key(v)
        }),
        Value::Array(items) => items.iter().any(has_unsafe_key),
        _ => false,
    }
}

fn require_object<'a>(
    value: Option<&'a Value>,
    name: &str,
) -> Result<&'a Map<String, Value>, String> {
    value
        .and_then(Value::as_object)
        .ok_or_else(|| format!("Invalid {name} in the settings file."))
}

fn is_sha256_hex(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn parse_transfer(text: &str) -> Result<Value, String> {
    if text.len() > TRANSFER_LIMIT {
        return Err("Settings files must be under 100 MB.".into());
    }
    let value: Value = serde_json::from_str(text).map_err(|err| err.to_string())?;
    if has_unsafe_key(&value) {
        return Err("Unsafe key in the settings file.".into());
    }
    let root = require_object(Some(&value), "file")?;
    let format_ok = root.get("format").and_then(Value::as_str) == Some("lyssna-settings");
    let version_ok = root.get("version").and_then(Value::as_f64) == Some(1.0);
    if !format_ok || !version_ok {
        return Err("Choose a supported Lyssna settings export (version 1).".into());
    }
    let source = root
        .get("source")
        .and_then(Value::as_str)
        .filter(|s| matches!(*s, "plugin" | "standalone"))
        .ok_or_else(|| "Unknown settings source.".to_owned())?;
    let source_present = root.get(source).is_some_and(|v| !v.is_null());
    let any_present = root.get("plugin").is_some_and(|v| !v.is_null())
        || root.get("standalone").is_some_and(|v| !v.is_null());
    if !source_present || !any_present {
        return Err("The export is missing its settings.".into());
    }

    if let Some(plugin_val) = root.get("plugin") {
        let plugin = require_object(Some(plugin_val), "plugin preferences")?;
        for key in ["settings", "uiState", "songOffsets", "enhancements"] {
            require_object(plugin.get(key), key)?;
        }
        if !plugin.get("playlistFolders").is_some_and(Value::is_array) {
            return Err("Invalid playlist folders.".into());
        }
        if let Some(offsets) = plugin.get("songOffsets").and_then(Value::as_object) {
            for (uri, offset) in offsets {
                let valid = !uri.is_empty()
                    && uri.chars().count() <= 512
                    && offset
                        .as_f64()
                        .is_some_and(|v| v.is_finite() && v.abs() <= 10_000.0);
                if !valid {
                    return Err("Invalid per-song offset.".into());
                }
            }
        }
    }

    if let Some(standalone_val) = root.get("standalone") {
        let standalone = require_object(Some(standalone_val), "standalone preferences")?;
        require_object(standalone.get("settings"), "standalone settings")?;
        if let Some(storage_val) = standalone.get("storage") {
            let storage = require_object(Some(storage_val), "window preferences")?;
            for (key, item) in storage {
                if !key.starts_with("lyssna.") || !item.is_string() {
                    return Err("Invalid window preferences.".into());
                }
            }
        }
    }

    let lyrics = root
        .get("lyrics")
        .and_then(Value::as_array)
        .filter(|arr| arr.len() <= 10_000)
        .ok_or_else(|| "Invalid local lyrics database (maximum 10,000 songs).".to_owned())?;

    let mut seen = HashSet::new();
    for item_val in lyrics {
        let item = require_object(Some(item_val), "lyric entry")?;
        let uri = item
            .get("uri")
            .and_then(Value::as_str)
            .filter(|s| s.chars().count() <= 512 && !s.bytes().any(|b| b < 0x20))
            .ok_or_else(|| "Invalid lyric track URI.".to_owned())?;
        let key = match item.get("key") {
            None => None,
            Some(v) => {
                let k = v
                    .as_str()
                    .filter(|s| is_sha256_hex(s))
                    .ok_or_else(|| "Invalid lyric key.".to_owned())?;
                Some(k)
            }
        };
        if uri.is_empty() && key.is_none() {
            return Err("A lyric entry has no track association.".into());
        }
        let kind_ok = item
            .get("kind")
            .and_then(Value::as_str)
            .is_some_and(|k| matches!(k, "ttml" | "lrc" | "json"));
        let text_ok = item
            .get("text")
            .and_then(Value::as_str)
            .is_some_and(|t| t.len() <= 2_000_000);
        if !kind_ok || !text_ok {
            return Err("Invalid lyric file (maximum 2 MB per song).".into());
        }
        for meta_key in ["name", "artists", "image"] {
            if let Some(v) = item.get(meta_key)
                && !v.as_str().is_some_and(|s| s.chars().count() <= 4096)
            {
                return Err("Invalid lyric metadata.".into());
            }
        }
        let identity = if !uri.is_empty() { uri } else { key.unwrap() };
        if !seen.insert(identity.to_owned()) {
            return Err("The export contains duplicate lyric tracks.".into());
        }
    }

    Ok(value)
}

fn value_as_js_string(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::Null => "null".into(),
        other => other.to_string(),
    }
}

fn mapped(input: &Map<String, Value>, to_standalone: bool) -> Result<Map<String, Value>, String> {
    let mut output = Map::new();
    for (plugin, standalone) in DIRECT_FIELDS {
        let from = if to_standalone { plugin } else { standalone };
        let to = if to_standalone { standalone } else { plugin };
        if let Some(val) = input.get(from) {
            output.insert(to.into(), val.clone());
        }
    }
    for (plugin, standalone, choices) in CHOICES {
        let from = if to_standalone { plugin } else { standalone };
        let to = if to_standalone { standalone } else { plugin };
        let Some(val) = input.get(from) else {
            continue;
        };
        if to_standalone {
            let key_str = value_as_js_string(val);
            if let Some((_, item)) = choices.iter().find(|(k, _)| *k == key_str) {
                output.insert(to.into(), item.to_json());
            }
        } else if let Some((key, _)) = choices.iter().find(|(_, item)| item.matches(val)) {
            let out_val = if plugin == "hideHidingIcon" {
                Value::Bool(*key == "true")
            } else {
                Value::String((*key).into())
            };
            output.insert(to.into(), out_val);
        }
    }
    let size_key = if to_standalone {
        "lyricsSize"
    } else {
        "lyric_size"
    };
    if let Some(size) = input.get(size_key).and_then(Value::as_f64)
        && size.is_finite()
    {
        let converted = if to_standalone {
            (size * 36.0 / 100.0).clamp(18.0, 72.0)
        } else {
            (size * 100.0 / 36.0).clamp(60.0, 200.0)
        };
        output.insert(
            if to_standalone {
                "lyric_size"
            } else {
                "lyricsSize"
            }
            .into(),
            serde_json::json!(converted),
        );
    }

    for (plugin, standalone) in [
        ("lyricsSourceOrder", "lyrics_source_order"),
        ("disabledLyricsSources", "lyrics_sources_disabled"),
    ] {
        let from = if to_standalone { plugin } else { standalone };
        let to = if to_standalone { standalone } else { plugin };
        let Some(val) = input.get(from) else {
            continue;
        };
        let parsed: Value = if to_standalone && let Some(s) = val.as_str() {
            serde_json::from_str(s).map_err(|_| "Invalid lyrics source preferences.".to_owned())?
        } else {
            val.clone()
        };
        let Some(list) = parsed.as_array() else {
            return Err("Invalid lyrics source preferences.".into());
        };
        if list.iter().any(|item| !item.is_string()) {
            return Err("Invalid lyrics source preferences.".into());
        }
        output.insert(
            to.into(),
            if to_standalone {
                Value::Array(list.clone())
            } else {
                Value::String(Value::Array(list.clone()).to_string())
            },
        );
    }

    let animator_fields = [
        ("animatorPreset", "preset"),
        ("animatorDetail", "detail"),
        ("animatorCustom", "custom"),
        ("savedAnimatorPresets", "saved"),
        ("selectedAnimatorPresetId", "selected"),
    ];
    let mut animator = Map::new();
    let standalone_anim = input.get("lyrics_animator").and_then(Value::as_object);
    for (plugin, standalone) in animator_fields {
        let val = if to_standalone {
            input.get(plugin)
        } else {
            standalone_anim.and_then(|obj| obj.get(standalone))
        };
        let Some(val) = val else {
            continue;
        };
        let converted = if standalone != "preset" {
            val.clone()
        } else if let Some(s) = val.as_str() {
            let mapped_name = if to_standalone {
                match s {
                    "Pixel" => "Lyssna",
                    "Default" => "Legacy",
                    other => other,
                }
            } else {
                match s {
                    "Lyssna" => "Pixel",
                    "Legacy" => "Default",
                    other => other,
                }
            };
            Value::String(mapped_name.into())
        } else {
            val.clone()
        };
        if to_standalone {
            animator.insert(standalone.into(), converted);
        } else {
            output.insert(plugin.into(), converted);
        }
    }
    if to_standalone && !animator.is_empty() {
        output.insert("lyrics_animator".into(), Value::Object(animator));
    }

    if to_standalone && let Some(enabled) = input.get("customFontEnabled").and_then(Value::as_bool)
    {
        let font = input
            .get("customFont")
            .and_then(Value::as_str)
            .unwrap_or("");
        output.insert("lyrics_font_enabled".into(), Value::Bool(enabled));
        output.insert("lyric_font".into(), Value::String(font.into()));
    }
    if !to_standalone && let Some(font) = input.get("lyric_font").and_then(Value::as_str) {
        output.insert("customFont".into(), Value::String(font.into()));
        let enabled = input
            .get("lyrics_font_enabled")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        output.insert(
            "customFontEnabled".into(),
            Value::Bool(enabled && !font.is_empty()),
        );
    }
    Ok(output)
}

/// Settings Lyssna Lyrics keeps as one choice and this app as two switches:
/// its name, ours, and each choice's switches.
type SplitChoice = (
    &'static str,
    [&'static str; 2],
    [(&'static str, [bool; 2]); 3],
);
const SPLIT_CHOICES: [SplitChoice; 2] = [
    (
        "lyrics_section_display",
        ["lyrics_sections", "lyrics_section_headings"],
        [
            ("off", [false, false]),
            ("colors", [true, false]),
            ("on", [true, true]),
        ],
    ),
    (
        "apple_animated_artwork",
        ["animated_covers", "animated_covers_in_cover"],
        [
            ("off", [false, false]),
            ("canvas", [true, false]),
            ("cover", [true, true]),
        ],
    ),
];

/// Adds Lyssna Lyrics' names for settings the two apps store differently.
/// `cinema_lyrics` is its pop-out button; this app's Cinema button is its
/// `cinema_window`.
pub fn shared_settings(settings: &Value) -> Result<Value, String> {
    let mut shared = require_object(Some(settings), "settings")?.clone();
    let on = |key: &str| settings.get(key).and_then(Value::as_bool);
    for (name, [first, second], choices) in SPLIT_CHOICES {
        let Some(shown) = on(first) else {
            continue;
        };
        let switches = [shown, shown && on(second).unwrap_or(false)];
        if let Some((choice, _)) = choices.iter().find(|(_, value)| *value == switches) {
            shared.insert(name.into(), Value::String((*choice).into()));
        }
    }
    if let (Some(cinema), Some(popout)) = (on("cinema_lyrics"), on("lyrics_popout_button")) {
        shared.insert("cinema_window".into(), Value::Bool(cinema));
        shared.insert("cinema_lyrics".into(), Value::Bool(popout));
    }
    Ok(Value::Object(shared))
}

/// Reads Lyssna Lyrics' names back. Files from before this app wrote them
/// have no `cinema_window`, and their `cinema_lyrics` is the Cinema button.
fn read_shared(own: &Map<String, Value>, result: &mut Map<String, Value>) {
    for (name, keys, choices) in SPLIT_CHOICES {
        let Some(chosen) = own.get(name).and_then(Value::as_str) else {
            continue;
        };
        if let Some((_, switches)) = choices.iter().find(|(choice, _)| *choice == chosen) {
            for (key, on) in keys.into_iter().zip(switches) {
                result.insert(key.into(), Value::Bool(*on));
            }
        }
    }
    if let Some(cinema) = own.get("cinema_window").filter(|value| value.is_boolean()) {
        result.insert("cinema_lyrics".into(), cinema.clone());
        if let Some(popout) = own.get("cinema_lyrics").filter(|value| value.is_boolean()) {
            result.insert("lyrics_popout_button".into(), popout.clone());
        }
    }
    for key in ["lyrics_font_enabled", "custom_fonts_enabled"] {
        if let Some(on) = own.get(key).filter(|value| value.is_boolean()) {
            result.insert("lyrics_font_enabled".into(), on.clone());
            break;
        }
    }
}

pub fn plugin_preferences(file: &Value) -> Result<Value, String> {
    let default_own = || {
        serde_json::json!({
            "settings": {},
            "uiState": {},
            "songOffsets": {},
            "enhancements": {},
            "playlistFolders": [],
        })
    };
    let own = file
        .get("plugin")
        .filter(|v| v.is_object())
        .cloned()
        .unwrap_or_else(default_own);
    let source = file.get("source").and_then(Value::as_str);
    let Some(standalone_settings) = file
        .get("standalone")
        .and_then(|s| s.get("settings"))
        .and_then(Value::as_object)
    else {
        return Ok(own);
    };
    if source == Some("plugin") {
        return Ok(own);
    }

    let mut result = own.as_object().cloned().unwrap_or_default();
    let mut settings = result
        .get("settings")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    for (k, v) in mapped(standalone_settings, false)? {
        settings.insert(k, v);
    }
    let mut ui_state = result
        .get("uiState")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    for (plugin, key) in [
        ("romanization", "romanized"),
        ("isNowBarOpen", "now_playing_open"),
        ("forceCompactMode", "lyrics_compact"),
    ] {
        if let Some(b) = standalone_settings.get(key).and_then(Value::as_bool) {
            ui_state.insert(plugin.into(), Value::Bool(b));
        }
    }
    let song_offsets = standalone_settings
        .get("lyric_song_offsets")
        .filter(|v| v.is_object())
        .cloned()
        .or_else(|| result.get("songOffsets").cloned())
        .unwrap_or_else(|| Value::Object(Map::new()));
    let mut enhancements = result
        .get("enhancements")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    if let Some(folders) = standalone_settings
        .get("spotify_plus")
        .and_then(Value::as_object)
        .and_then(|sp| sp.get("playlist_folders"))
        .filter(|v| v.is_array())
    {
        enhancements.insert("playlistOverrideFolderIds".into(), folders.clone());
    }
    result.insert("settings".into(), Value::Object(settings));
    result.insert("uiState".into(), Value::Object(ui_state));
    result.insert("songOffsets".into(), song_offsets);
    result.insert("enhancements".into(), Value::Object(enhancements));
    Ok(Value::Object(result))
}

pub fn standalone_preferences(file: &Value) -> Result<Value, String> {
    let own = file
        .get("standalone")
        .and_then(|s| s.get("settings"))
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let source = file.get("source").and_then(Value::as_str);
    let mut result = own.clone();
    let plugin = file
        .get("plugin")
        .and_then(Value::as_object)
        .filter(|_| source != Some("standalone"));
    let Some(plugin) = plugin else {
        read_shared(&own, &mut result);
        return Ok(Value::Object(result));
    };
    if let Some(plugin_settings) = plugin.get("settings").and_then(Value::as_object) {
        for (k, v) in mapped(plugin_settings, true)? {
            result.insert(k, v);
        }
    }
    if let Some(ui_state) = plugin.get("uiState").and_then(Value::as_object) {
        for (key, standalone) in [
            ("romanization", "romanized"),
            ("isNowBarOpen", "now_playing_open"),
            ("forceCompactMode", "lyrics_compact"),
        ] {
            if let Some(b) = ui_state.get(key).and_then(Value::as_bool) {
                result.insert(standalone.into(), Value::Bool(b));
            }
        }
    }
    if let Some(offsets) = plugin.get("songOffsets") {
        result.insert("lyric_song_offsets".into(), offsets.clone());
    }
    if let Some(folders) = plugin
        .get("enhancements")
        .and_then(Value::as_object)
        .and_then(|e| e.get("playlistOverrideFolderIds"))
        .filter(|v| v.is_array())
    {
        result.insert(
            "spotify_plus".into(),
            serde_json::json!({ "playlist_folders": folders }),
        );
    }
    read_shared(&own, &mut result);
    Ok(Value::Object(result))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_and_maps_plugin_to_standalone_round_trip() {
        let raw = serde_json::json!({
            "format": "lyssna-settings",
            "version": 1,
            "source": "plugin",
            "exportedAt": "2026-01-01T00:00:00Z",
            "plugin": {
                "settings": {
                    "playbackOffset": 50,
                    "romanizationDisplay": "underLine",
                    "hideHidingIcon": true,
                    "lyricsSize": 100,
                    "animatorPreset": "Pixel",
                    "customFontEnabled": true,
                    "customFont": "Inter"
                },
                "uiState": { "romanization": true },
                "songOffsets": { "spotify:track:1": -120 },
                "enhancements": { "playlistOverrideFolderIds": ["f1"] },
                "playlistFolders": []
            },
            "lyrics": []
        })
        .to_string();
        let parsed = parse_transfer(&raw).unwrap();
        let standalone = standalone_preferences(&parsed).unwrap();
        assert_eq!(standalone["lyric_offset_ms"], 50);
        assert_eq!(standalone["romanization_below"], true);
        assert_eq!(standalone["settings_hide_buttons"], false);
        assert_eq!(standalone["lyric_size"], 36.0);
        assert_eq!(standalone["lyrics_animator"]["preset"], "Lyssna");
        assert_eq!(standalone["lyric_font"], "Inter");
        assert_eq!(standalone["romanized"], true);
        assert_eq!(standalone["spotify_plus"]["playlist_folders"][0], "f1");
    }

    fn file(source: &str, settings: Value) -> Value {
        serde_json::json!({
            "source": source,
            "plugin": {
                "settings": { "externalCinemaLyricsAllowed": true, "motionArtwork": true },
                "uiState": {}, "songOffsets": {}, "enhancements": {}, "playlistFolders": []
            },
            "standalone": { "settings": settings },
        })
    }

    #[test]
    fn reads_the_extensions_own_names() {
        let read = standalone_preferences(&file(
            "plugin",
            serde_json::json!({
                "lyrics_section_display": "colors",
                "lyrics_sections": true,
                "apple_animated_artwork": "off",
                "cinema_lyrics": true,
                "cinema_window": false,
                "custom_fonts_enabled": false,
                "something_newer": 3,
            }),
        ))
        .unwrap();
        assert_eq!(read["lyrics_sections"], true);
        assert_eq!(read["lyrics_section_headings"], false);
        assert_eq!(read["animated_covers"], false);
        assert_eq!(read["cinema_lyrics"], false);
        assert_eq!(read["lyrics_popout_button"], true);
        assert_eq!(read["lyrics_font_enabled"], false);
        assert_eq!(read["something_newer"], 3);
    }

    #[test]
    fn shared_names_survive_a_round_trip_and_replace_stale_ones() {
        let settings = serde_json::json!({
            "lyrics_sections": true,
            "lyrics_section_headings": true,
            "lyrics_section_display": "off",
            "animated_covers": true,
            "animated_covers_in_cover": true,
            "cinema_lyrics": true,
            "lyrics_popout_button": false,
        });
        let shared = shared_settings(&settings).unwrap();
        assert_eq!(shared["lyrics_section_display"], "on");
        assert_eq!(shared["apple_animated_artwork"], "cover");
        assert_eq!(shared["cinema_lyrics"], false);
        assert_eq!(shared["cinema_window"], true);
        let read = standalone_preferences(&file("standalone", shared)).unwrap();
        for key in [
            "lyrics_sections",
            "lyrics_section_headings",
            "animated_covers",
            "animated_covers_in_cover",
            "cinema_lyrics",
            "lyrics_popout_button",
        ] {
            assert_eq!(read[key], settings[key], "{key}");
        }
    }

    #[test]
    fn older_files_keep_the_cinema_button() {
        let read = standalone_preferences(&file(
            "standalone",
            serde_json::json!({ "cinema_lyrics": true }),
        ))
        .unwrap();
        assert_eq!(read["cinema_lyrics"], true);
        assert!(read.get("lyrics_popout_button").is_none());
    }

    #[test]
    fn rejects_unsafe_keys_and_duplicate_lyrics() {
        assert_eq!(
            parse_transfer(r#"{"__proto__":{}}"#).unwrap_err(),
            "Unsafe key in the settings file."
        );
        let dup = serde_json::json!({
            "format": "lyssna-settings",
            "version": 1,
            "source": "standalone",
            "exportedAt": "2026-01-01T00:00:00Z",
            "standalone": { "settings": {} },
            "lyrics": [
                { "uri": "spotify:track:1", "kind": "lrc", "text": "a" },
                { "uri": "spotify:track:1", "kind": "lrc", "text": "b" }
            ]
        })
        .to_string();
        assert_eq!(
            parse_transfer(&dup).unwrap_err(),
            "The export contains duplicate lyric tracks."
        );
    }
}
