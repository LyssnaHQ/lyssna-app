use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

use crate::notify::Notifier;
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signature, VerifyingKey};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::config::data_dir;

pub const BASE_URL: &str = "https://updates.lyssna.org";
const MACOS: bool = cfg!(target_os = "macos");
pub const TARGET: &str = if MACOS {
    "macos-universal"
} else {
    "windows-x86_64"
};
pub const CHANNEL: &str = if MACOS {
    "channels/stable/lyssna-macos-universal.json"
} else {
    "channels/stable/lyssna-windows-x86_64.json"
};
/// What a release publishes for this platform: the zipped app bundle on Mac.
const ARTIFACT_FILE: &str = if MACOS {
    "Lyssna.app.zip"
} else {
    "lyssna.exe"
};
/// Copies from before the rename read this channel and only accept `spotiflex.exe`.
pub const LEGACY_CHANNEL: &str = "channels/stable/windows-x86_64.json";

pub fn artifact(version: &str, executable: &str) -> String {
    format!("releases/{version}/{TARGET}/{executable}")
}
pub const SUPPORTED: bool = cfg!(any(
    all(target_os = "windows", target_arch = "x86_64"),
    target_os = "macos"
));
pub const UNSUPPORTED_MESSAGE: &str =
    "Automatic updates are unavailable on this platform. Install new builds manually.";
/// Set by `build.ps1`. A build from source must never be replaced by a
/// release; it is updated by rebuilding.
pub const LOCAL_BUILD: bool = option_env!("LYSSNA_LOCAL_BUILD").is_some();
pub const LOCAL_BUILD_MESSAGE: &str =
    "Local build: automatic updates are off. Run build.ps1 to update.";
/// A Nightly copy may go back to the release of the same version.
const NIGHTLY_BUILD: bool = crate::nightly::COMMIT.is_some();
/// Passed to a restarted copy so it starts once this one has exited.
pub const AFTER_EXIT_ARG: &str = "--after-exit";
/// Passed to a restarted copy when a song was playing, so it plays on.
pub const RESUME_ARG: &str = "--resume-playing";
static PLAYING: AtomicBool = AtomicBool::new(false);
static RESUMED: AtomicBool = AtomicBool::new(false);
/// Why automatic updates are off, if they are.
pub const DISABLED: Option<&str> = disabled(SUPPORTED, LOCAL_BUILD);
pub const PUBLIC_KEY: &str = include_str!("../config/update-public-key.base64");
const MAX_ARTIFACT: u64 = 512 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub version: String,
    pub target: String,
    pub artifact: String,
    pub sha256: String,
    pub size: u64,
    pub notes: String,
    /// The Spotify version inside an Android release.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spotify: Option<String>,
    /// Screenshots for an Android release's notes, by file name, with their hashes.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub images: BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Envelope {
    pub payload: String,
    pub signature: String,
}

#[derive(Clone)]
pub struct Update {
    pub manifest: Manifest,
    envelope: Vec<u8>,
}

pub struct ReadyUpdate {
    pub version: String,
    path: PathBuf,
    envelope: Vec<u8>,
}

pub enum Command {
    Check,
    Download(Update),
    Install(ReadyUpdate),
    Shutdown,
}
pub enum Event {
    Current,
    /// Nightly is chosen, so nothing is checked or downloaded.
    Nightly,
    Available(Update),
    Progress {
        downloaded: u64,
        total: u64,
    },
    Ready(ReadyUpdate),
    Restarted,
    Error(String),
}

pub struct Updater {
    pub commands: mpsc::Sender<Command>,
    pub events: mpsc::Receiver<Event>,
}

const fn disabled(supported: bool, local_build: bool) -> Option<&'static str> {
    if local_build {
        Some(LOCAL_BUILD_MESSAGE)
    } else if !supported {
        Some(UNSUPPORTED_MESSAGE)
    } else {
        None
    }
}

fn public_key(encoded: &str) -> Result<VerifyingKey> {
    let bytes: [u8; 32] = STANDARD
        .decode(encoded.trim())
        .context("Update signing key is not configured")?
        .try_into()
        .map_err(|_| anyhow::anyhow!("Invalid update signing key"))?;
    Ok(VerifyingKey::from_bytes(&bytes)?)
}

fn verify(envelope: &[u8], key: &VerifyingKey) -> Result<Manifest> {
    ensure!(envelope.len() <= 65_536, "Update manifest exceeds limit");
    let envelope: Envelope = serde_json::from_slice(envelope).context("Invalid update envelope")?;
    let payload = STANDARD
        .decode(envelope.payload)
        .context("Invalid update payload")?;
    let signature = Signature::from_slice(&STANDARD.decode(envelope.signature)?)
        .context("Invalid update signature")?;
    key.verify_strict(&payload, &signature)
        .context("Update signature verification failed")?;
    let manifest: Manifest =
        serde_json::from_slice(&payload).context("Invalid signed update manifest")?;
    let version = Version::parse(&manifest.version)?;
    ensure!(
        version.pre.is_empty() && version.build.is_empty(),
        "Stable update has an invalid version"
    );
    ensure!(
        manifest.target == TARGET,
        "Update targets a different platform"
    );
    ensure!(
        manifest.artifact == artifact(&manifest.version, ARTIFACT_FILE),
        "Invalid update artifact path"
    );
    ensure!(
        manifest.size > 0 && manifest.size <= MAX_ARTIFACT,
        "Update artifact size is invalid"
    );
    ensure!(
        manifest.sha256.len() == 64 && manifest.sha256.bytes().all(|byte| byte.is_ascii_hexdigit()),
        "Invalid update checksum"
    );
    ensure!(
        manifest.notes.len() <= 16_384,
        "Update release notes exceed limit"
    );
    Ok(manifest)
}

fn client() -> Result<reqwest::blocking::Client> {
    Ok(reqwest::blocking::Client::builder()
        .user_agent(concat!("Lyssna/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(300))
        .redirect(reqwest::redirect::Policy::none())
        .build()?)
}

/// Nightly copies are built from source and never download updates.
static NIGHTLY: AtomicBool = AtomicBool::new(false);

/// Follow "stable" or "nightly"; anything else is Stable.
pub fn set_channel(channel: &str) {
    NIGHTLY.store(channel == "nightly", Ordering::Relaxed);
}

fn check(client: &reqwest::blocking::Client) -> Result<Option<Update>> {
    let response = client
        .get(format!("{BASE_URL}/{CHANNEL}"))
        .timeout(Duration::from_secs(15))
        .send()
        .map_err(|_| anyhow::anyhow!("Cannot reach update service"))?;
    // No channel is published until the first signed release is uploaded.
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    ensure!(
        response.status().is_success(),
        "Update service returned HTTP {}",
        response.status().as_u16()
    );
    let mut envelope = Vec::new();
    response.take(65_537).read_to_end(&mut envelope)?;
    let manifest = verify(&envelope, &public_key(PUBLIC_KEY)?)?;
    if !newer(&manifest.version)? {
        return Ok(None);
    }
    Ok(Some(Update { manifest, envelope }))
}

pub fn file_hash(path: &Path) -> Result<String> {
    let mut file = File::open(path)?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 65_536];
    loop {
        let size = file.read(&mut buffer)?;
        if size == 0 {
            break;
        }
        hash.update(&buffer[..size]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn verify_file(path: &Path, manifest: &Manifest) -> Result<()> {
    ensure!(
        fs::metadata(path)?.len() == manifest.size,
        "Update download size mismatch"
    );
    ensure!(
        file_hash(path)?.eq_ignore_ascii_case(&manifest.sha256),
        "Update download checksum mismatch"
    );
    Ok(())
}

fn download(
    client: &reqwest::blocking::Client,
    update: &Update,
    mut progress: impl FnMut(u64, u64),
) -> Result<ReadyUpdate> {
    if let Some(message) = DISABLED {
        anyhow::bail!(message);
    }
    let manifest = verify(&update.envelope, &public_key(PUBLIC_KEY)?)?;
    ensure!(
        newer(&manifest.version)?,
        "Refusing to install an older version"
    );
    let directory = data_dir()?.join("updates");
    fs::create_dir_all(&directory)?;
    let path = directory.join(format!(
        "lyssna-{}-{}.{}",
        manifest.version,
        &manifest.sha256[..16],
        if MACOS { "zip" } else { "exe" }
    ));
    if path.exists() && verify_file(&path, &manifest).is_ok() {
        return Ok(ReadyUpdate {
            version: manifest.version,
            path,
            envelope: update.envelope.clone(),
        });
    }
    let partial = path.with_extension("download");
    let result = (|| -> Result<()> {
        let mut response = client
            .get(format!("{BASE_URL}/{}", manifest.artifact))
            .send()
            .map_err(|_| anyhow::anyhow!("Cannot download update"))?;
        ensure!(
            response.status().is_success(),
            "Update download returned HTTP {}",
            response.status().as_u16()
        );
        if let Some(size) = response.content_length() {
            ensure!(size == manifest.size, "Update download size mismatch");
        }
        let mut file = File::create(&partial)?;
        let mut buffer = [0u8; 65_536];
        let mut downloaded = 0;
        let mut last_progress = Instant::now();
        loop {
            let size = response.read(&mut buffer)?;
            if size == 0 {
                break;
            }
            downloaded += size as u64;
            ensure!(
                downloaded <= manifest.size,
                "Update exceeded signed size limit"
            );
            file.write_all(&buffer[..size])?;
            if last_progress.elapsed() >= Duration::from_millis(200) {
                progress(downloaded, manifest.size);
                last_progress = Instant::now();
            }
        }
        file.sync_all()?;
        drop(file);
        verify_file(&partial, &manifest)?;
        fs::rename(&partial, &path)?;
        progress(manifest.size, manifest.size);
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&partial);
    }
    result?;
    Ok(ReadyUpdate {
        version: manifest.version,
        path,
        envelope: update.envelope.clone(),
    })
}

fn install(update: ReadyUpdate) -> Result<()> {
    if let Some(message) = DISABLED {
        anyhow::bail!(message);
    }
    let manifest = verify(&update.envelope, &public_key(PUBLIC_KEY)?)?;
    ensure!(
        newer(&manifest.version)?,
        "Refusing to install an older version"
    );
    verify_file(&update.path, &manifest)?;
    let executable = std::env::current_exe()?;
    if MACOS {
        install_app(&update.path)?;
        return relaunch(&executable).context("Update installed; restart Lyssna to finish");
    }
    let updates = data_dir()?.join("updates");
    fs::create_dir_all(&updates)?;
    if let Err(error) = fs::copy(&executable, updates.join("previous-lyssna.exe")) {
        log::warn!("Cannot back up the current executable: {error:#}");
    }
    #[cfg(windows)]
    replace_windows_executable(&executable, &update.path)?;
    #[cfg(not(windows))]
    self_replace::self_replace(&update.path)
        .context("Cannot install update. Run Lyssna from a folder your account can write to.")?;
    relaunch(&executable).context("Update installed; restart Lyssna to finish")
}

/// Replaces `target` with `staged` on Windows using a same-folder rename-aside
/// swap with retries and rollback. Avoids spawning a temporary self-deleting
/// executable in `%TEMP%` (which real-time AV frequently blocks) and retries
/// briefly if Defender is scanning the freshly copied binary.
#[cfg(windows)]
pub fn replace_windows_executable(target: &Path, staged: &Path) -> Result<()> {
    let folder = target
        .parent()
        .context("Cannot locate Lyssna's installation folder")?;
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("lyssna.exe");
    let pid = std::process::id();
    let incoming = folder.join(format!(".lyssna-update-{pid}.exe"));
    let _ = fs::remove_file(&incoming);
    fs::copy(staged, &incoming).with_context(|| {
        format!(
            "Cannot write update to {}. Run Lyssna from a folder your account can write to.",
            folder.display()
        )
    })?;

    let backup = {
        let primary = folder.join(format!("{name}.old"));
        let _ = fs::remove_file(&primary);
        if primary.exists() {
            folder.join(format!("{name}.old.{pid}"))
        } else {
            primary
        }
    };
    let _ = fs::remove_file(&backup);

    let had_target = target.exists();
    if had_target {
        let mut renamed = None;
        for _ in 0..20 {
            match fs::rename(target, &backup) {
                Ok(()) => {
                    renamed = Some(Ok(()));
                    break;
                }
                Err(error) => {
                    renamed = Some(Err(error));
                    thread::sleep(Duration::from_millis(150));
                }
            }
        }
        if let Some(Err(error)) = renamed {
            let _ = fs::remove_file(&incoming);
            return Err(error).with_context(|| {
                format!(
                    "Cannot move running executable {} aside. Run Lyssna from a folder your account can write to.",
                    target.display()
                )
            });
        }
    }

    let mut installed = None;
    for _ in 0..30 {
        match fs::rename(&incoming, target) {
            Ok(()) => {
                installed = Some(Ok(()));
                break;
            }
            Err(error) => {
                installed = Some(Err(error));
                thread::sleep(Duration::from_millis(150));
            }
        }
    }
    if let Some(Err(error)) = installed {
        if had_target {
            let _ = fs::rename(&backup, target);
        }
        let _ = fs::remove_file(&incoming);
        return Err(error).with_context(|| {
            format!(
                "Cannot install update at {} (a scanner or another copy may be holding the file).",
                target.display()
            )
        });
    }
    Ok(())
}

/// Removes leftover `.old` / staging executables left behind by a previous
/// Windows update once the old process has exited.
pub fn cleanup_old_executables() {
    #[cfg(windows)]
    {
        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        let Some(folder) = exe.parent() else {
            return;
        };
        let Ok(entries) = fs::read_dir(folder) else {
            return;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let text = name.to_string_lossy();
            let removable = text.starts_with(".lyssna-update-")
                || text.contains(".exe.old")
                || text.ends_with(".__relocated__.exe")
                || text.ends_with(".__temp__.exe");
            if removable {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
}

/// The `.app` bundle an executable runs from: `Lyssna.app/Contents/MacOS/lyssna`.
fn app_bundle(executable: &Path) -> Option<PathBuf> {
    let bundle = executable.parent()?.parent()?.parent()?;
    (bundle.extension()? == "app").then(|| bundle.to_path_buf())
}

/// Swaps the running app bundle for the one in `archive`, putting the old
/// one back if the swap fails. A running Mac app keeps working after its
/// bundle is replaced, and the download carries no quarantine flag, so the
/// new copy opens without Gatekeeper asking again.
fn install_app(archive: &Path) -> Result<()> {
    let bundle = app_bundle(&std::env::current_exe()?)
        .context("Cannot install update: Lyssna isn't running from its app")?;
    let folder = bundle
        .parent()
        .context("Cannot install update: the app has no folder")?;
    let staging = folder.join(".Lyssna-update");
    let _ = fs::remove_dir_all(&staging);
    let unpacked = std::process::Command::new("/usr/bin/ditto")
        .args(["-x", "-k"])
        .arg(archive)
        .arg(&staging)
        .status()
        .is_ok_and(|status| status.success());
    let fresh = staging.join("Lyssna.app");
    if !unpacked || !fresh.join("Contents").join("Info.plist").is_file() {
        let _ = fs::remove_dir_all(&staging);
        anyhow::bail!(
            "Cannot install update. Move Lyssna to a folder your account can write to, like Applications."
        );
    }
    let previous = folder.join(".Lyssna-previous.app");
    let _ = fs::remove_dir_all(&previous);
    fs::rename(&bundle, &previous)
        .context("Cannot install update. Move Lyssna to a folder your account can write to.")?;
    if let Err(failure) = fs::rename(&fresh, &bundle) {
        let _ = fs::rename(&previous, &bundle);
        let _ = fs::remove_dir_all(&staging);
        return Err(failure).context("Cannot install update");
    }
    let _ = fs::remove_dir_all(&staging);
    let _ = fs::remove_dir_all(&previous);
    Ok(())
}

/// Whether a published version should replace this copy.
fn newer(version: &str) -> Result<bool> {
    let version = Version::parse(version)?;
    let current = Version::parse(env!("CARGO_PKG_VERSION"))?;
    Ok(version > current || (NIGHTLY_BUILD && version == current))
}

/// Start this executable again; the new copy waits for this one to exit,
/// so it never finds it still running and hands over to it.
pub fn relaunch(executable: &Path) -> Result<()> {
    // Through Launch Services on Mac, so the new copy is a proper app.
    let mut command = match app_bundle(executable).filter(|_| MACOS) {
        Some(bundle) => {
            let mut open = std::process::Command::new("/usr/bin/open");
            open.arg("-n").arg(bundle).arg("--args");
            open
        }
        None => {
            let mut cmd = std::process::Command::new(executable);
            if let Some(folder) = executable.parent() {
                cmd.current_dir(folder);
            }
            cmd
        }
    };
    command
        .arg(AFTER_EXIT_ARG)
        .arg(std::process::id().to_string());
    if PLAYING.load(Ordering::SeqCst) {
        command.arg(RESUME_ARG);
    }
    command.spawn()?;
    Ok(())
}

/// Whether the copy started by `relaunch` should carry on playing.
pub fn keep_playing(playing: bool) {
    PLAYING.store(playing, Ordering::SeqCst);
}

/// Whether this copy was restarted mid-song and should play on; true once.
pub fn resumes_playing() -> bool {
    std::env::args().any(|argument| argument == RESUME_ARG) && !RESUMED.swap(true, Ordering::SeqCst)
}

/// In a relaunched copy, wait up to 20 seconds for the previous one to exit.
pub fn wait_for_previous() {
    let mut arguments = std::env::args().skip_while(|argument| argument != AFTER_EXIT_ARG);
    let Some(pid) = arguments.nth(1).and_then(|pid| pid.parse::<u32>().ok()) else {
        return;
    };
    #[cfg(windows)]
    unsafe {
        use windows::Win32::{
            Foundation::CloseHandle,
            System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject},
        };
        if let Ok(process) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
            WaitForSingleObject(process, 20_000);
            let _ = CloseHandle(process);
        }
    }
    #[cfg(not(windows))]
    {
        let deadline = Instant::now() + Duration::from_secs(20);
        while Instant::now() < deadline
            && std::process::Command::new("kill")
                .args(["-0", &pid.to_string()])
                .status()
                .is_ok_and(|status| status.success())
        {
            thread::sleep(Duration::from_millis(200));
        }
    }
}

impl Updater {
    pub fn start(context: Notifier) -> Self {
        let (commands, receiver) = mpsc::channel();
        let (sender, events) = mpsc::channel();
        thread::spawn(move || {
            let emit = |event| {
                let _ = sender.send(event);
                context.request_repaint();
            };
            // The signed update service publishes Windows and Mac builds only,
            // and a local build must not be replaced by a release. Never query
            // a channel or stage an update in either case.
            if let Some(message) = DISABLED {
                emit(Event::Error(message.into()));
                for command in receiver {
                    if matches!(command, Command::Shutdown) {
                        break;
                    }
                    emit(Event::Error(message.into()));
                }
                return;
            }
            let Ok(client) = client() else {
                emit(Event::Error("Cannot initialize update service".into()));
                return;
            };
            let mut next_check = Instant::now();
            loop {
                let command = match receiver.recv_timeout(Duration::from_millis(500)) {
                    Ok(command) => Some(command),
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(mpsc::RecvTimeoutError::Timeout) if Instant::now() >= next_check => {
                        Some(Command::Check)
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => None,
                };
                let Some(command) = command else {
                    continue;
                };
                let result = match command {
                    Command::Shutdown => break,
                    Command::Check if NIGHTLY.load(Ordering::Relaxed) => {
                        next_check = Instant::now() + Duration::from_secs(30 * 60);
                        emit(Event::Nightly);
                        Ok(())
                    }
                    Command::Check => {
                        next_check = Instant::now() + Duration::from_secs(30 * 60);
                        match check(&client) {
                            Ok(Some(update)) => {
                                emit(Event::Available(update));
                                Ok(())
                            }
                            Ok(None) => {
                                emit(Event::Current);
                                Ok(())
                            }
                            Err(error) => Err(error),
                        }
                    }
                    Command::Download(update) => {
                        match download(&client, &update, |downloaded, total| {
                            emit(Event::Progress { downloaded, total })
                        }) {
                            Ok(ready) => {
                                emit(Event::Ready(ready));
                                Ok(())
                            }
                            Err(error) => Err(error),
                        }
                    }
                    Command::Install(update) => match install(update) {
                        Ok(()) => {
                            emit(Event::Restarted);
                            break;
                        }
                        Err(error) => Err(error),
                    },
                };
                if let Err(error) = result {
                    emit(Event::Error(error.to_string()));
                }
            }
        });
        Self { commands, events }
    }
}

impl Drop for Updater {
    fn drop(&mut self) {
        let _ = self.commands.send(Command::Shutdown);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    #[test]
    fn finds_the_app_bundle_around_a_mac_executable() {
        assert_eq!(
            app_bundle(Path::new("/Applications/Lyssna.app/Contents/MacOS/lyssna")),
            Some(PathBuf::from("/Applications/Lyssna.app"))
        );
        assert_eq!(app_bundle(Path::new("/usr/local/bin/lyssna")), None);
    }

    #[test]
    fn only_nightly_stops_update_checks() {
        set_channel("nightly");
        assert!(NIGHTLY.load(Ordering::Relaxed));
        set_channel("beta");
        assert!(!NIGHTLY.load(Ordering::Relaxed));
        set_channel("stable");
        assert!(!NIGHTLY.load(Ordering::Relaxed));
    }

    fn signed(manifest: &Manifest) -> (Vec<u8>, VerifyingKey) {
        let key = SigningKey::from_bytes(&[7; 32]);
        let payload = serde_json::to_vec(manifest).unwrap();
        let signature = key.sign(&payload);
        (
            serde_json::to_vec(&Envelope {
                payload: STANDARD.encode(payload),
                signature: STANDARD.encode(signature.to_bytes()),
            })
            .unwrap(),
            key.verifying_key(),
        )
    }

    fn manifest() -> Manifest {
        Manifest {
            version: "0.2.0".into(),
            target: TARGET.into(),
            artifact: artifact("0.2.0", "lyssna.exe"),
            sha256: "a".repeat(64),
            size: 10,
            notes: "Release notes".into(),
            spotify: None,
            images: BTreeMap::new(),
        }
    }

    #[test]
    fn signed_updates_reject_tampering_wrong_keys_and_foreign_paths() {
        let (bytes, key) = signed(&manifest());
        assert_eq!(verify(&bytes, &key).unwrap().version, "0.2.0");
        assert!(verify(&bytes, &SigningKey::from_bytes(&[8; 32]).verifying_key()).is_err());
        let mut envelope: Envelope = serde_json::from_slice(&bytes).unwrap();
        envelope.payload = STANDARD.encode(b"tampered");
        assert!(verify(&serde_json::to_vec(&envelope).unwrap(), &key).is_err());
        let mut bad = manifest();
        bad.artifact = "https://elsewhere.example.com/app.exe".into();
        let (bytes, key) = signed(&bad);
        assert!(verify(&bytes, &key).is_err());
        bad.artifact = artifact("0.2.0", "spotiflex.exe");
        let (bytes, key) = signed(&bad);
        assert!(verify(&bytes, &key).is_err());
    }

    #[test]
    fn local_builds_never_update() {
        assert_eq!(disabled(true, true), Some(LOCAL_BUILD_MESSAGE));
        assert_eq!(disabled(false, true), Some(LOCAL_BUILD_MESSAGE));
        assert_eq!(disabled(false, false), Some(UNSUPPORTED_MESSAGE));
        assert_eq!(disabled(true, false), None);
    }

    #[test]
    fn signed_updates_reject_wrong_platform_and_excess_size() {
        let mut bad = manifest();
        bad.target = "other-platform".into();
        let (bytes, key) = signed(&bad);
        assert!(verify(&bytes, &key).is_err());
        bad = manifest();
        bad.size = MAX_ARTIFACT + 1;
        let (bytes, key) = signed(&bad);
        assert!(verify(&bytes, &key).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn windows_executable_swap_replaces_target_and_keeps_backup() {
        let dir = std::env::temp_dir().join(format!("lyssna-swap-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("lyssna.exe");
        let staged = dir.join("staged.exe");
        fs::write(&target, b"old-binary").unwrap();
        fs::write(&staged, b"new-binary").unwrap();

        replace_windows_executable(&target, &staged).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"new-binary");
        assert_eq!(fs::read(dir.join("lyssna.exe.old")).unwrap(), b"old-binary");
        assert!(
            !dir.join(format!(".lyssna-update-{}.exe", std::process::id()))
                .exists()
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
