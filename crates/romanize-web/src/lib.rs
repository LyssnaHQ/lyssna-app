use wasm_bindgen::prelude::*;

/// `romanize_lyrics`'s arguments and answer, as JSON, like the app's command.
#[wasm_bindgen]
pub fn romanize(lines: &str, options: &str) -> Result<String, String> {
    let lines: Vec<lyric_romanize::Line> =
        serde_json::from_str(lines).map_err(|error| error.to_string())?;
    let options: lyric_romanize::Options =
        serde_json::from_str(options).map_err(|error| error.to_string())?;
    serde_json::to_string(&lyric_romanize::romanize_lines(&lines, options))
        .map_err(|error| error.to_string())
}
