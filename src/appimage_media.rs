//! GStreamer remembers what it found in each plugin by the plugin's path. An
//! AppImage mounts somewhere new on every launch, so all of its plugins would be
//! scanned again each time, holding the window up for seconds. A link that stays
//! in one place, with a registry of Lyssna's own, lets the scan happen once.

use std::{fs, io, os::unix::fs::symlink, path::Path};

/// Points GStreamer at the link when running from an AppImage.
///
/// # Safety
///
/// Changes environment variables, so call it before any thread starts.
pub unsafe fn use_stable_plugin_path() {
    let Some(plugins) = bundled_plugins() else {
        return;
    };
    let Some(dirs) = directories::ProjectDirs::from("", "", "Lyssna") else {
        return;
    };
    let cache = dirs.cache_dir().join("gstreamer");
    let link = cache.join("plugins");
    // Without the link, the paths the AppImage set still work, only slower.
    if fs::create_dir_all(&cache).is_err() || !claim(&link, &plugins).unwrap_or(false) {
        return;
    }
    unsafe {
        std::env::set_var("GST_PLUGIN_SYSTEM_PATH_1_0", &link);
        std::env::set_var("GST_PLUGIN_PATH_1_0", &link);
        std::env::set_var("GST_REGISTRY_1_0", cache.join("registry.bin"));
    }
}

/// The plugin folder of the AppImage this executable runs from.
fn bundled_plugins() -> Option<std::path::PathBuf> {
    // An extracted copy stays put and needs no link. A link into its folder
    // would never come free for the AppImage again.
    std::env::var_os("APPIMAGE")?;
    let appdir = fs::canonicalize(std::env::var_os("APPDIR")?).ok()?;
    // Another AppImage's APPDIR is inherited by whatever is started from it.
    if !std::env::current_exe().ok()?.starts_with(&appdir) {
        return None;
    }
    let plugins = appdir.join("usr/lib/gstreamer-1.0");
    plugins.is_dir().then_some(plugins)
}

/// Makes `link` lead to `plugins`, unless another running copy still uses it:
/// taking it over would leave that copy without plugins once this one exits.
fn claim(link: &Path, plugins: &Path) -> io::Result<bool> {
    match fs::read_link(link) {
        Ok(target) if target == plugins => return Ok(true),
        Ok(_) if link.is_dir() => return Ok(false),
        // The mount it led to is gone.
        Ok(_) => fs::remove_file(link)?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    symlink(plugins, link)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn link_follows_the_live_mount_only() {
        let root = std::env::temp_dir().join(format!("lyssna-gst-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (first, second, link) = (root.join("first"), root.join("second"), root.join("link"));
        fs::create_dir_all(&first).unwrap();
        fs::create_dir_all(&second).unwrap();

        assert!(claim(&link, &first).unwrap());
        assert!(claim(&link, &first).unwrap());
        // A second copy leaves a running copy's link alone.
        assert!(!claim(&link, &second).unwrap());
        assert_eq!(fs::read_link(&link).unwrap(), first);

        fs::remove_dir(&first).unwrap();
        assert!(claim(&link, &second).unwrap());
        assert_eq!(fs::read_link(&link).unwrap(), second);
        fs::remove_dir_all(&root).unwrap();
    }
}
