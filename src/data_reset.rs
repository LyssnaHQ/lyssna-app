//! Reset all Lyssna data: what Lyssna gathered or saved on this computer.
//! Sign-ins to music services, settings, downloads and local music stay.

use anyhow::{Context, Result};
use std::{fs, io::ErrorKind, path::Path};

/// Names in the data folder that hold saved lyrics, caches and logs.
const ENTRIES: [&str; 12] = [
    "lyrics",
    "artists",
    "browse-cache",
    "browse-info",
    "home",
    "library",
    "diagnostics",
    "motion-covers.json",
    "dj-recent-starts.json",
    "local-isrc.json",
    "transfer-preserved.json",
    "transfer-backup.json",
];

/// Deletes everything it can, then reports the first thing it could not.
pub fn clear() -> Result<()> {
    let lyrics = crate::lyrics::clear_all();
    crate::motion_cover::forget_all();
    let files = clear_in(&crate::config::data_dir()?);
    let audio = crate::audio_cache::clear().map(|_| ());
    lyrics.and(files).and(audio)
}

fn clear_in(root: &Path) -> Result<()> {
    let mut first = Ok(());
    for name in ENTRIES {
        let path = root.join(name);
        let removed = match fs::symlink_metadata(&path) {
            Ok(found) if found.is_dir() => fs::remove_dir_all(&path),
            Ok(_) => fs::remove_file(&path),
            Err(error) => Err(error),
        };
        if let Err(error) = removed
            && error.kind() != ErrorKind::NotFound
            && first.is_ok()
        {
            first = Err(error).with_context(|| format!("Cannot delete {name}"));
        }
    }
    first
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deletes_saved_data_and_keeps_accounts_settings_and_local_music() {
        let root = std::env::temp_dir().join(format!("lyssna-reset-test-{}", std::process::id()));
        fs::create_dir_all(root.join("lyrics").join("local")).unwrap();
        fs::write(root.join("lyrics").join("local").join("a.ttml"), "x").unwrap();
        fs::write(root.join("motion-covers.json"), "{}").unwrap();
        fs::create_dir_all(root.join("local-files")).unwrap();
        for kept in ["settings.json", "accounts.json"] {
            fs::write(root.join(kept), "{}").unwrap();
        }
        clear_in(&root).unwrap();
        clear_in(&root).unwrap();
        let mut left = fs::read_dir(&root)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect::<Vec<_>>();
        left.sort();
        assert_eq!(left, ["accounts.json", "local-files", "settings.json"]);
        fs::remove_dir_all(root).unwrap();
    }
}
