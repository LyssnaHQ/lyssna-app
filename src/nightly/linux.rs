use anyhow::{Context, Result, ensure};
use std::{
    env,
    fs::{self, OpenOptions},
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

fn in_desktop_session(names: &[&str]) -> bool {
    env::var("XDG_CURRENT_DESKTOP")
        .unwrap_or_default()
        .split(':')
        .any(|desktop| names.iter().any(|name| desktop.eq_ignore_ascii_case(name)))
}

fn plasma_available() -> bool {
    in_desktop_session(&["KDE", "Plasma"])
        || [
            "/usr/share/wayland-sessions/plasma.desktop",
            "/usr/share/wayland-sessions/plasmawayland.desktop",
            "/usr/share/xsessions/plasma.desktop",
            "/usr/share/xsessions/plasmax11.desktop",
        ]
        .iter()
        .any(|session| Path::new(session).is_file())
}

pub(super) fn installed_executable() -> Result<PathBuf> {
    ensure!(
        plasma_available(),
        "Linux Nightly installation requires KDE Plasma."
    );
    let dirs = directories::BaseDirs::new().context("Cannot locate your home directory")?;
    let executable = dirs.home_dir().join(".local/opt/lyssna/bin/lyssna");
    let running = env::current_exe()?;
    ensure!(
        executable.canonicalize().ok() == Some(running)
            && fs::symlink_metadata(&executable).is_ok_and(|file| file.is_file()),
        "Open the installed Lyssna at {} to build Nightly.",
        executable.display()
    );
    Ok(executable)
}

pub(super) fn register_shortcut(executable: &Path) -> Result<()> {
    let desktops = [
        "KDE",
        "Plasma",
        "GNOME",
        "XFCE",
        "X-Cinnamon",
        "Cinnamon",
        "MATE",
        "LXQt",
    ];
    if !in_desktop_session(&desktops) {
        return Ok(());
    }
    let dirs = directories::BaseDirs::new().context("Cannot locate your application menu")?;
    let applications = dirs.data_dir().join("applications");
    let desktop_file = applications.join("lyssna.desktop");
    if desktop_file.symlink_metadata().is_ok() {
        return Ok(());
    }

    let launcher = executable
        .parent()
        .and_then(Path::parent)
        .context("Cannot locate the Lyssna install directory")?
        .join("run-lyssna");
    let launcher = if launcher.is_file() {
        launcher.canonicalize()?
    } else {
        executable.to_owned()
    };
    let launcher = launcher
        .to_str()
        .context("The Lyssna launcher path is not UTF-8")?;
    ensure!(
        !launcher.chars().any(char::is_control),
        "The Lyssna launcher path contains a control character"
    );
    // Desktop entries decode string escapes before parsing the quoted Exec argument.
    let exec = launcher
        .replace('\\', r"\\\\")
        .replace('"', r#"\\""#)
        .replace('$', r"\\$")
        .replace('`', r"\\`")
        .replace('%', "%%");
    let icon_dir = dirs.data_dir().join("icons/hicolor/256x256/apps");
    fs::create_dir_all(&icon_dir)?;
    write_new(
        &icon_dir.join("lyssna.png"),
        include_bytes!("../../assets/lyssna.png"),
    )?;
    fs::create_dir_all(&applications)?;
    let only_show_in = desktops.join(";");
    write_new(
        &desktop_file,
        format!(
            "[Desktop Entry]\nType=Application\nName=Lyssna\nExec=\"{exec}\"\n\
             Icon=lyssna\nTerminal=false\nCategories=AudioVideo;Audio;Player;\n\
             StartupNotify=true\nStartupWMClass=lyssna\nOnlyShowIn={only_show_in};\n"
        )
        .as_bytes(),
    )
}

fn write_new(path: &Path, contents: &[u8]) -> Result<()> {
    match OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(mut file) => {
            if let Err(error) = file.write_all(contents) {
                let _ = fs::remove_file(path);
                return Err(error.into());
            }
            Ok(())
        }
        Err(error) if error.kind() == ErrorKind::AlreadyExists => Ok(()),
        Err(error) => Err(error.into()),
    }
}
