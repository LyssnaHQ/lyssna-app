//! Windows setup. The download is the app itself, so a copy started from
//! outside an install folder offers to install itself: a folder, Start menu
//! and desktop shortcuts, and an entry in Installed apps that uninstalls it.

use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

use anyhow::{Context, Result, bail};
use serde::Serialize;

pub const UNINSTALL_ARG: &str = "--uninstall";
pub const NO_SETUP_ARG: &str = "--no-setup";
const NAME: &str = "Lyssna";
const EXE: &str = "lyssna.exe";
const UNINSTALL_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Lyssna";
const SKIPPED_FILE: &str = "setup-skipped.txt";
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Whether this copy should offer to install itself before running.
pub fn needed() -> bool {
    if cfg!(debug_assertions) {
        return false;
    }
    let skip_args = [
        NO_SETUP_ARG,
        UNINSTALL_ARG,
        "--quit",
        "--set-lyrics-host",
        "--version",
        crate::updater::AFTER_EXIT_ARG,
        crate::autostart::MINIMIZED_ARG,
    ];
    if std::env::args().any(|argument| skip_args.contains(&argument.as_str())) {
        return false;
    }
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let Some(folder) = exe.parent() else {
        return false;
    };
    // Built from source: `cargo build` output runs where it is.
    if folder
        .components()
        .any(|part| part.as_os_str().eq_ignore_ascii_case("target"))
    {
        return false;
    }
    reload_icon(&exe);
    let installed = registry::read(UNINSTALL_KEY, "InstallLocation");
    if installed
        .as_deref()
        .is_some_and(|location| same_folder(Path::new(location), folder))
    {
        refresh(&exe);
        return false;
    }
    // Copies installed before setup existed, by the build script or by hand.
    if default_folder().is_some_and(|default| same_folder(&default, folder)) {
        if installed.is_none() {
            let _ = register(&exe);
            if let Some(link) = start_menu_shortcut() {
                let _ = shortcut(&link, &exe);
            }
        }
        return false;
    }
    !skipped().is_some_and(|path| same_folder(Path::new(path.trim()), &exe))
}

#[derive(Serialize)]
pub struct Defaults {
    pub folder: String,
    pub installed: Option<String>,
    pub version: &'static str,
}

/// The installed Windows executable, when setup registered one or the default
/// install folder already holds `lyssna.exe`.
pub fn installed_executable() -> Option<PathBuf> {
    let registered = registry::read(UNINSTALL_KEY, "InstallLocation")
        .map(|folder| PathBuf::from(folder).join(EXE))
        .filter(|path| path.is_file());
    registered.or_else(|| {
        let default = default_folder()?.join(EXE);
        default.is_file().then_some(default)
    })
}

pub fn defaults() -> Defaults {
    let installed = registry::read(UNINSTALL_KEY, "InstallLocation");
    let folder = installed
        .clone()
        .map(PathBuf::from)
        .or_else(default_folder)
        .unwrap_or_default();
    Defaults {
        folder: folder.to_string_lossy().into_owned(),
        installed,
        version: env!("CARGO_PKG_VERSION"),
    }
}

/// Installs this copy into `folder` and starts the installed copy.
pub fn install(folder: &str, start_menu: bool, desktop: bool) -> Result<()> {
    let source = std::env::current_exe()?;
    let folder = install_folder(folder)?;
    fs::create_dir_all(&folder).with_context(|| {
        format!(
            "Lyssna can't create {}. Pick a folder your account can write to.",
            folder.display()
        )
    })?;
    let target = folder.join(EXE);
    if !same_folder(&source, &target) {
        quit(&target);
        let staged = folder.join("lyssna.exe.new");
        fs::copy(&source, &staged).with_context(|| {
            format!(
                "Lyssna can't write to {}. Pick a folder your account can write to.",
                folder.display()
            )
        })?;
        replace(&staged, &target)?;
    }
    com_init();
    let menu = start_menu_shortcut().context("Can't find the Start menu folder")?;
    if start_menu {
        shortcut(&menu, &target)?;
    } else {
        let _ = fs::remove_file(&menu);
    }
    if let Some(link) = desktop_shortcut() {
        if desktop {
            shortcut(&link, &target)?;
        } else {
            let _ = fs::remove_file(&link);
        }
    }
    let previous = registry::read(UNINSTALL_KEY, "InstallLocation").map(PathBuf::from);
    register(&target)?;
    crate::autostart::move_to(&target);
    if let Some(previous) = previous.filter(|previous| !same_folder(previous, &folder)) {
        let old = previous.join(EXE);
        if old.is_file() {
            quit(&old);
            remove_later(&old);
        }
    }
    clear_skipped();
    Command::new(&target)
        .current_dir(&folder)
        .spawn()
        .context("Lyssna was installed but didn't start. Open it from the Start menu.")?;
    Ok(())
}

/// Runs this copy as it is from now on, without asking again.
pub fn skip() -> Result<()> {
    let exe = std::env::current_exe()?;
    let directory = crate::config::data_dir()?;
    fs::create_dir_all(&directory)?;
    fs::write(
        directory.join(SKIPPED_FILE),
        exe.to_string_lossy().as_bytes(),
    )?;
    Command::new(&exe).arg(NO_SETUP_ARG).spawn()?;
    Ok(())
}

pub fn pick_folder(owner: Option<isize>, start: &str) -> Option<String> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemFree};
    use windows::Win32::UI::Shell::{
        FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, FileOpenDialog, IFileOpenDialog, IShellItem,
        SHCreateItemFromParsingName, SIGDN_FILESYSPATH,
    };
    use windows::core::{HSTRING, w};

    com_init();
    unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        let options = dialog.GetOptions().ok()?;
        dialog
            .SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM)
            .ok()?;
        let _ = dialog.SetTitle(w!("Choose where to install Lyssna"));
        let mut existing = PathBuf::from(start);
        while !existing.is_dir() && existing.pop() {}
        if let Ok(item) = SHCreateItemFromParsingName::<_, _, IShellItem>(
            &HSTRING::from(existing.as_os_str()),
            None,
        ) {
            let _ = dialog.SetFolder(&item);
        }
        dialog.Show(owner.map(|handle| HWND(handle as _))).ok()?;
        let item = dialog.GetResult().ok()?;
        let path = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
        let text = path.to_string().ok();
        CoTaskMemFree(Some(path.0 as _));
        text
    }
}

/// Removes this install: shortcuts, the Installed apps entry, the startup
/// entry and the executable. Settings, sign-ins and downloads stay.
pub fn uninstall() -> Result<()> {
    use windows::Win32::UI::WindowsAndMessaging::{
        IDYES, MB_ICONQUESTION, MB_OK, MB_YESNO, MessageBoxW,
    };
    use windows::core::w;

    let answer = unsafe {
        MessageBoxW(
            None,
            w!(
                "Uninstall Lyssna?\n\nYour settings, sign-ins and downloaded songs stay on this computer."
            ),
            w!("Uninstall Lyssna"),
            MB_YESNO | MB_ICONQUESTION,
        )
    };
    if answer != IDYES {
        return Ok(());
    }
    let exe = std::env::current_exe()?;
    let _ = Command::new(&exe).arg("--quit").status();
    std::thread::sleep(Duration::from_millis(1500));
    for link in [start_menu_shortcut(), desktop_shortcut()]
        .into_iter()
        .flatten()
    {
        let _ = fs::remove_file(link);
    }
    crate::autostart::remove_for(&exe);
    let _ = crate::links::unregister();
    registry::delete(UNINSTALL_KEY);
    clear_skipped();
    unsafe {
        MessageBoxW(
            None,
            w!("Lyssna was uninstalled."),
            w!("Uninstall Lyssna"),
            MB_OK,
        );
    }
    // Only once this process is about to exit, or its file is still locked.
    remove_later(&exe);
    Ok(())
}

fn install_folder(chosen: &str) -> Result<PathBuf> {
    let chosen = PathBuf::from(chosen.trim());
    if !chosen.is_absolute() {
        bail!("Pick a full folder path, like C:\\Users\\you\\Lyssna.");
    }
    // Always its own folder, so uninstalling can never take anything else.
    Ok(
        if chosen
            .file_name()
            .is_some_and(|name| name.eq_ignore_ascii_case(NAME))
        {
            chosen
        } else {
            chosen.join(NAME)
        },
    )
}

fn default_folder() -> Option<PathBuf> {
    Some(
        directories::BaseDirs::new()?
            .data_local_dir()
            .join("Programs")
            .join(NAME),
    )
}

fn start_menu_shortcut() -> Option<PathBuf> {
    Some(
        directories::BaseDirs::new()?
            .data_dir()
            .join(r"Microsoft\Windows\Start Menu\Programs")
            .join("Lyssna.lnk"),
    )
}

fn desktop_shortcut() -> Option<PathBuf> {
    Some(
        directories::UserDirs::new()?
            .desktop_dir()?
            .join("Lyssna.lnk"),
    )
}

fn same_folder(a: &Path, b: &Path) -> bool {
    let a = a.canonicalize().unwrap_or_else(|_| a.to_path_buf());
    let b = b.canonicalize().unwrap_or_else(|_| b.to_path_buf());
    a.as_os_str().eq_ignore_ascii_case(b.as_os_str())
}

fn skipped() -> Option<String> {
    fs::read_to_string(crate::config::data_dir().ok()?.join(SKIPPED_FILE)).ok()
}

fn clear_skipped() {
    if let Ok(directory) = crate::config::data_dir() {
        let _ = fs::remove_file(directory.join(SKIPPED_FILE));
    }
}

/// Asks a running copy at `exe` to close and waits until it has, so its
/// file can be replaced and a newly started copy isn't handed to it.
fn quit(exe: &Path) {
    if !exe.is_file() {
        return;
    }
    let _ = Command::new(exe).arg("--quit").status();
    // A running executable can't be opened for writing.
    for _ in 0..40 {
        if fs::OpenOptions::new().write(true).open(exe).is_ok() {
            return;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

fn replace(staged: &Path, target: &Path) -> Result<()> {
    // A copy that was just asked to quit can hold its file for a moment.
    for _ in 0..40 {
        if fs::rename(staged, target).is_ok() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    let _ = fs::remove_file(staged);
    bail!(
        "Lyssna is still open from {}. Close it and try again.",
        target.display()
    )
}

/// Deletes `exe`, and its folder once empty, after this process exits.
fn remove_later(exe: &Path) {
    use std::os::windows::process::CommandExt;
    let Some(folder) = exe.parent() else { return };
    let script = format!(
        "ping 127.0.0.1 -n 3 >nul & del /f /q \"{}\" & rmdir \"{}\"",
        exe.display(),
        folder.display()
    );
    let _ = Command::new("cmd")
        .args(["/d", "/c"])
        .raw_arg(script)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
}

fn register(exe: &Path) -> Result<()> {
    let folder = exe.parent().context("No install folder")?;
    let exe_text = exe.to_string_lossy();
    let size_kb = fs::metadata(exe).map(|meta| meta.len() / 1024).unwrap_or(0);
    for (name, value) in [
        ("DisplayName", "Lyssna".to_owned()),
        ("DisplayVersion", env!("CARGO_PKG_VERSION").to_owned()),
        ("Publisher", "Lyssna".to_owned()),
        ("DisplayIcon", format!("\"{exe_text}\",0")),
        ("InstallLocation", folder.to_string_lossy().into_owned()),
        ("UninstallString", format!("\"{exe_text}\" {UNINSTALL_ARG}")),
        (
            "QuietUninstallString",
            format!("\"{exe_text}\" {UNINSTALL_ARG}"),
        ),
        ("URLInfoAbout", "https://lyssna.org".to_owned()),
    ] {
        registry::write_string(UNINSTALL_KEY, name, &value)?;
    }
    registry::write_dword(UNINSTALL_KEY, "NoModify", 1)?;
    registry::write_dword(UNINSTALL_KEY, "NoRepair", 1)?;
    registry::write_dword(UNINSTALL_KEY, "EstimatedSize", size_kb as u32)?;
    Ok(())
}

/// After an update swaps the executable, the taskbar can keep a small,
/// off-centre copy of its icon unless told to read the file again.
fn reload_icon(exe: &Path) {
    use windows::Win32::UI::Shell::{SHCNE_UPDATEITEM, SHCNF_PATHW, SHChangeNotify};
    let path = windows::core::HSTRING::from(exe.as_os_str());
    unsafe {
        SHChangeNotify(
            SHCNE_UPDATEITEM,
            SHCNF_PATHW,
            Some(path.as_ptr().cast()),
            None,
        );
    }
}

/// Updates replace only the executable, so the version shown in Installed
/// apps follows the copy that runs.
fn refresh(exe: &Path) {
    if registry::read(UNINSTALL_KEY, "DisplayVersion").as_deref() != Some(env!("CARGO_PKG_VERSION"))
    {
        let _ = register(exe);
    }
}

fn com_init() {
    use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx};
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }
}

fn shortcut(link: &Path, target: &Path) -> Result<()> {
    use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, IPersistFile};
    use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
    use windows::core::{HSTRING, Interface};

    com_init();
    if let Some(parent) = link.parent() {
        fs::create_dir_all(parent)?;
    }
    unsafe {
        let shell: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        shell.SetPath(&HSTRING::from(target.as_os_str()))?;
        if let Some(folder) = target.parent() {
            shell.SetWorkingDirectory(&HSTRING::from(folder.as_os_str()))?;
        }
        shell.SetDescription(&HSTRING::from("Lyssna"))?;
        shell.SetIconLocation(&HSTRING::from(target.as_os_str()), 0)?;
        shell
            .cast::<IPersistFile>()?
            .Save(&HSTRING::from(link.as_os_str()), true)?;
    }
    Ok(())
}

mod registry {
    use anyhow::{Result, bail};
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        HKEY_CURRENT_USER, REG_DWORD, REG_SZ, RRF_RT_REG_SZ, RegDeleteTreeW, RegGetValueW,
        RegSetKeyValueW,
    };
    use windows::core::{HSTRING, PCWSTR};

    pub fn read(key: &str, name: &str) -> Option<String> {
        let (key, name) = (HSTRING::from(key), HSTRING::from(name));
        let mut buffer = vec![0u16; 2048];
        let mut size = (buffer.len() * 2) as u32;
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                PCWSTR(key.as_ptr()),
                PCWSTR(name.as_ptr()),
                RRF_RT_REG_SZ,
                None,
                Some(buffer.as_mut_ptr().cast()),
                Some(&mut size),
            )
        };
        if status != ERROR_SUCCESS {
            return None;
        }
        let length = (size as usize / 2).saturating_sub(1).min(buffer.len());
        Some(String::from_utf16_lossy(&buffer[..length])).filter(|value| !value.is_empty())
    }

    pub fn write_string(key: &str, name: &str, value: &str) -> Result<()> {
        let mut data: Vec<u16> = value.encode_utf16().collect();
        data.push(0);
        let bytes =
            unsafe { std::slice::from_raw_parts(data.as_ptr().cast::<u8>(), data.len() * 2) };
        set(key, name, REG_SZ.0, bytes)
    }

    pub fn write_dword(key: &str, name: &str, value: u32) -> Result<()> {
        set(key, name, REG_DWORD.0, &value.to_le_bytes())
    }

    fn set(key: &str, name: &str, kind: u32, bytes: &[u8]) -> Result<()> {
        let (key, name) = (HSTRING::from(key), HSTRING::from(name));
        let status = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                PCWSTR(key.as_ptr()),
                PCWSTR(name.as_ptr()),
                kind,
                Some(bytes.as_ptr().cast()),
                bytes.len() as u32,
            )
        };
        if status != ERROR_SUCCESS {
            bail!("Can't add Lyssna to Installed apps");
        }
        Ok(())
    }

    pub fn delete(key: &str) {
        let key = HSTRING::from(key);
        unsafe {
            let _ = RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn install_folder_always_ends_in_its_own_folder() {
        assert_eq!(
            install_folder(r"D:\Apps").unwrap(),
            PathBuf::from(r"D:\Apps\Lyssna")
        );
        assert_eq!(
            install_folder(r"D:\Apps\lyssna").unwrap(),
            PathBuf::from(r"D:\Apps\lyssna")
        );
        assert!(install_folder("Apps").is_err());
    }
}
