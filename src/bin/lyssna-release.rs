use lyssna::credential as keyring;
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};

use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signer, SigningKey};
use lyssna::updater::{
    BASE_URL, CHANNEL, Envelope, LEGACY_CHANNEL, Manifest, TARGET, artifact, file_hash,
};

fn secret(name: &str) -> Result<String> {
    if let Ok(value) = std::env::var(format!(
        "LYSSNA_RELEASE_{}",
        name.to_uppercase().replace('-', "_")
    )) {
        return Ok(value);
    }
    keyring::Entry::new("Lyssna/Release", name)?
        .get_password()
        .context("Release credentials missing; run setup-keys first")
}

fn signing_key() -> Result<SigningKey> {
    let bytes: [u8; 32] = STANDARD
        .decode(secret("signing-key")?.trim())?
        .try_into()
        .map_err(|_| anyhow::anyhow!("Invalid release signing key"))?;
    Ok(SigningKey::from_bytes(&bytes))
}

fn setup() -> Result<()> {
    for name in ["signing-key", "publish-token"] {
        let entry = keyring::Entry::new("Lyssna/Release", name)?;
        match entry.get_password() {
            Ok(_) => {}
            Err(keyring::Error::NoEntry) => {
                let mut bytes = [0u8; 32];
                getrandom::fill(&mut bytes)
                    .map_err(|_| anyhow::anyhow!("Cannot generate release credentials"))?;
                entry.set_password(&STANDARD.encode(bytes))?;
            }
            Err(error) => return Err(error.into()),
        }
    }
    let public_key = STANDARD.encode(signing_key()?.verifying_key().to_bytes());
    fs::create_dir_all("config")?;
    fs::write("config/update-public-key.base64", format!("{public_key}\n"))?;
    let path = "infra/updates/wrangler.jsonc";
    let mut configuration: serde_json::Value = serde_json::from_slice(&fs::read(path)?)?;
    configuration["vars"]["UPDATE_PUBLIC_KEY"] = public_key.into();
    fs::write(
        path,
        format!("{}\n", serde_json::to_string_pretty(&configuration)?),
    )?;
    println!(
        "Release credentials saved in OS credential store; public verification key configured."
    );
    Ok(())
}

fn github_secrets() -> Result<()> {
    for (name, key) in [
        ("LYSSNA_RELEASE_SIGNING_KEY", "signing-key"),
        ("LYSSNA_RELEASE_PUBLISH_TOKEN", "publish-token"),
    ] {
        let value = secret(key)?;
        let mut child = Command::new("gh")
            .args(["secret", "set", name, "--repo", "LyssLabs/lyssna-app"])
            .stdin(Stdio::piped())
            .spawn()?;
        child
            .stdin
            .take()
            .context("Cannot open secret input")?
            .write_all(value.as_bytes())?;
        ensure!(
            child.wait()?.success(),
            "Cannot configure GitHub release secret"
        );
    }
    println!("GitHub release secrets configured.");
    Ok(())
}

// Cloudflare refuses request bodies over 100 MB before they reach the
// worker, so larger artifacts go to R2 through wrangler. The worker still
// checks the object's size when the signed manifest is published.
const WORKER_UPLOAD_LIMIT: u64 = 95_000_000;
const RELEASE_BUCKET: &str = "spotiflex-releases";

fn upload_with_wrangler(client: &reqwest::blocking::Client, path: &str, file: &Path) -> Result<()> {
    let existing = client
        .head(format!("{BASE_URL}/{path}"))
        .send()
        .context("Cannot check for an existing release artifact")?;
    ensure!(
        existing.status() == reqwest::StatusCode::NOT_FOUND,
        "Version already exists"
    );
    let file = fs::canonicalize(file)?;
    let status = wrangler()
        .args(["r2", "object", "put"])
        .arg(format!("{RELEASE_BUCKET}/{path}"))
        .arg("--file")
        .arg(&file)
        .args([
            "--remote",
            "--content-type",
            if path.ends_with(".apk") {
                "application/vnd.android.package-archive"
            } else {
                "application/octet-stream"
            },
            "--cache-control",
            "public, max-age=31536000, immutable",
        ])
        .status()
        .context("Cannot run wrangler")?;
    ensure!(status.success(), "Release upload through wrangler failed");
    Ok(())
}

fn wrangler() -> Command {
    let mut command = if cfg!(windows) {
        let mut command = Command::new("cmd");
        command.args(["/C", "npx"]);
        command
    } else {
        Command::new("npx")
    };
    command
        .args(["--yes", "wrangler"])
        .current_dir(Path::new("infra").join("updates"));
    command
}

const KEEP_RELEASES: usize = 5;
const RELEASE_FILES: [&str; 7] = [
    "windows-x86_64/lyssna.exe",
    "windows-x86_64/spotiflex.exe",
    "windows-x86_64/source.zip",
    "macos-universal/Lyssna.app.zip",
    "linux-x86_64/Lyssna.AppImage",
    "linux-x86_64/lyssna.deb",
    "linux-x86_64/lyssna.tar.gz",
];
const ALL_CHANNELS: [&str; 6] = [
    CHANNEL,
    LEGACY_CHANNEL,
    MACOS_CHANNEL,
    LINUX_APPIMAGE_CHANNEL,
    LINUX_DEB_CHANNEL,
    LINUX_TAR_CHANNEL,
];

// Wrangler cannot list a bucket, so every version Cargo.toml has ever had is a
// candidate and HEAD requests show which ones were published.
fn released_versions() -> Result<Vec<semver::Version>> {
    let output = Command::new("git")
        .args(["log", "--format=", "-p", "--", "Cargo.toml"])
        .output()
        .context("Cannot read version history")?;
    ensure!(output.status.success(), "Cannot read version history");
    let mut versions: Vec<_> = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| line.strip_prefix("+version = \""))
        .filter_map(|rest| semver::Version::parse(rest.trim_end_matches('"')).ok())
        .collect();
    versions.push(semver::Version::parse(env!("CARGO_PKG_VERSION"))?);
    versions.sort();
    versions.dedup();
    Ok(versions)
}

fn channel_versions(client: &reqwest::blocking::Client, channels: &[&str]) -> Result<Vec<String>> {
    let mut versions = Vec::new();
    for channel in channels {
        let response = client
            .get(format!("{BASE_URL}/{channel}"))
            .send()
            .context("Cannot read release channel")?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            continue;
        }
        let envelope: Envelope = response.error_for_status()?.json()?;
        let manifest: Manifest = serde_json::from_slice(&STANDARD.decode(envelope.payload)?)?;
        versions.push(manifest.version);
    }
    Ok(versions)
}

fn prune(client: &reqwest::blocking::Client, dry_run: bool) -> Result<()> {
    let live = channel_versions(client, &ALL_CHANNELS)?;
    prune_files(client, released_versions()?, &RELEASE_FILES, &live, dry_run)
}

fn prune_files(
    client: &reqwest::blocking::Client,
    versions: Vec<semver::Version>,
    release_files: &[&str],
    live: &[String],
    dry_run: bool,
) -> Result<()> {
    let mut published = Vec::new();
    for version in versions {
        let mut files = Vec::new();
        for file in release_files {
            let path = format!("releases/{version}/{file}");
            let response = client
                .head(format!("{BASE_URL}/{path}"))
                .send()
                .context("Cannot check release artifact")?;
            if response.status().is_success() {
                files.push(path);
            }
        }
        if !files.is_empty() {
            published.push((version, files));
        }
    }
    let old = published.len().saturating_sub(KEEP_RELEASES);
    for (version, files) in published.into_iter().take(old) {
        if live.contains(&version.to_string()) {
            println!("Keeping {version}: a release channel still points at it.");
            continue;
        }
        if dry_run {
            println!("Would remove release {version}: {}", files.join(", "));
            continue;
        }
        for path in files {
            let status = wrangler()
                .args(["r2", "object", "delete"])
                .arg(format!("{RELEASE_BUCKET}/{path}"))
                .arg("--remote")
                .status()
                .context("Cannot run wrangler")?;
            ensure!(status.success(), "Cannot delete {path}");
        }
        println!("Removed release {version} from R2.");
    }
    Ok(())
}

fn release_client() -> Result<reqwest::blocking::Client> {
    Ok(reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(600))
        .redirect(reqwest::redirect::Policy::none())
        .build()?)
}

fn upload(client: &reqwest::blocking::Client, path: &str, file: &Path, token: &str) -> Result<()> {
    let size = fs::metadata(file)?.len();
    if size > WORKER_UPLOAD_LIMIT && !path.starts_with("channels/") {
        return upload_with_wrangler(client, path, file);
    }
    let response = client
        .put(format!("{BASE_URL}/publish/{path}"))
        .bearer_auth(token)
        .header("Content-Length", size)
        .body(reqwest::blocking::Body::new(File::open(file)?))
        .send()
        .map_err(|_| anyhow::anyhow!("Cannot upload release artifact"))?;
    ensure!(
        response.status().is_success(),
        "Release upload failed (HTTP {})",
        response.status().as_u16()
    );
    Ok(())
}

fn signed_channel(key: &SigningKey, manifest: &Manifest, path: &Path) -> Result<()> {
    let payload = serde_json::to_vec(manifest)?;
    let envelope = Envelope {
        signature: STANDARD.encode(key.sign(&payload).to_bytes()),
        payload: STANDARD.encode(payload),
    };
    fs::write(path, serde_json::to_vec_pretty(&envelope)?)?;
    Ok(())
}

fn publish(arguments: &[String], upload_files: bool) -> Result<()> {
    let bridge = arguments.iter().any(|argument| argument == "--bridge");
    let arguments: Vec<_> = arguments
        .iter()
        .filter(|argument| *argument != "--bridge")
        .collect();
    ensure!(
        arguments.len() == 3,
        "Usage: lyssna-release prepare|publish VERSION EXE NOTES_FILE [--bridge]"
    );
    let version = semver::Version::parse(arguments[0])?;
    ensure!(
        version.pre.is_empty() && version.build.is_empty(),
        "Stable versions must use MAJOR.MINOR.PATCH"
    );
    ensure!(
        *arguments[0] == env!("CARGO_PKG_VERSION"),
        "Release version must match Cargo.toml"
    );
    let executable = Path::new(arguments[1]);
    let notes = fs::read_to_string(arguments[2])?;
    ensure!(notes.len() <= 16_384, "Release notes exceed limit");
    let directory = Path::new("dist").join(format!("{version}"));
    fs::create_dir_all(&directory)?;
    let manifest = Manifest {
        version: version.to_string(),
        target: TARGET.into(),
        artifact: artifact(&version.to_string(), "lyssna.exe"),
        sha256: file_hash(executable)?,
        size: fs::metadata(executable)?.len(),
        notes,
        spotify: None,
        images: BTreeMap::new(),
    };
    // Copies from before the rename only accept spotiflex.exe from the old
    // channel; bridging lets them update into a copy that reads the new one.
    let legacy = Manifest {
        artifact: artifact(&version.to_string(), "spotiflex.exe"),
        ..manifest.clone()
    };
    let key = signing_key()?;
    ensure!(
        STANDARD.encode(key.verifying_key().to_bytes()) == lyssna::updater::PUBLIC_KEY.trim(),
        "Release signing key does not match the compiled public key; rebuild first"
    );
    let channel = directory.join("lyssna-windows-x86_64.json");
    signed_channel(&key, &manifest, &channel)?;
    let legacy_channel = directory.join("windows-x86_64.json");
    if bridge {
        signed_channel(&key, &legacy, &legacy_channel)?;
    }
    let source = directory.join("source.zip");
    ensure!(
        Command::new("git")
            .args(["archive", "--format=zip", "--output"])
            .arg(&source)
            .arg("HEAD")
            .status()?
            .success(),
        "Cannot create corresponding source archive"
    );
    if upload_files {
        let token = secret("publish-token")?;
        let client = release_client()?;
        upload(&client, &manifest.artifact, executable, &token)?;
        upload(
            &client,
            &artifact(&version.to_string(), "source.zip"),
            &source,
            &token,
        )?;
        if bridge {
            upload(&client, &legacy.artifact, executable, &token)?;
        }
        upload(&client, CHANNEL, &channel, &token)?;
        if bridge {
            upload(&client, LEGACY_CHANNEL, &legacy_channel, &token)?;
        }
        println!("Published signed version {version} to R2.");
        prune(&client, false)?;
    } else {
        println!(
            "Prepared signed version {version} in {}.",
            directory.display()
        );
    }
    Ok(())
}

const MACOS_TARGET: &str = "macos-universal";
const MACOS_CHANNEL: &str = "channels/stable/lyssna-macos-universal.json";
const LINUX_TARGET: &str = "linux-x86_64";
const LINUX_APPIMAGE_CHANNEL: &str = "channels/stable/lyssna-linux-x86_64.json";
const LINUX_DEB_CHANNEL: &str = "channels/stable/lyssna-linux-x86_64-deb.json";
const LINUX_TAR_CHANNEL: &str = "channels/stable/lyssna-linux-x86_64-tar.json";

/// The universal Mac app zip, on a channel of its own so Windows installs
/// never see it.
fn publish_macos(arguments: &[String], upload_files: bool) -> Result<()> {
    ensure!(
        arguments.len() == 3,
        "Usage: lyssna-release prepare-macos|publish-macos VERSION APP_ZIP NOTES_FILE"
    );
    let version = semver::Version::parse(&arguments[0])?;
    ensure!(
        version.pre.is_empty() && version.build.is_empty(),
        "Stable versions must use MAJOR.MINOR.PATCH"
    );
    ensure!(
        arguments[0] == env!("CARGO_PKG_VERSION"),
        "Release version must match Cargo.toml"
    );
    let archive = Path::new(&arguments[1]);
    ensure!(
        fs::read(archive)?.starts_with(b"PK\x03\x04"),
        "The Mac app must be a zip archive"
    );
    let notes = fs::read_to_string(&arguments[2])?;
    ensure!(notes.len() <= 16_384, "Release notes exceed limit");
    let manifest = Manifest {
        version: version.to_string(),
        target: MACOS_TARGET.into(),
        artifact: format!("releases/{version}/{MACOS_TARGET}/Lyssna.app.zip"),
        sha256: file_hash(archive)?,
        size: fs::metadata(archive)?.len(),
        notes,
        spotify: None,
        images: BTreeMap::new(),
    };
    let key = signing_key()?;
    ensure!(
        STANDARD.encode(key.verifying_key().to_bytes()) == lyssna::updater::PUBLIC_KEY.trim(),
        "Release signing key does not match the compiled public key; rebuild first"
    );
    let directory = Path::new("dist").join(format!("{version}"));
    fs::create_dir_all(&directory)?;
    let channel = directory.join("lyssna-macos-universal.json");
    signed_channel(&key, &manifest, &channel)?;
    if upload_files {
        let token = secret("publish-token")?;
        let client = release_client()?;
        upload(&client, &manifest.artifact, archive, &token)?;
        upload(&client, MACOS_CHANNEL, &channel, &token)?;
        println!("Published signed macOS version {version} to R2.");
    } else {
        println!(
            "Prepared signed macOS version {version} in {}.",
            directory.display()
        );
    }
    Ok(())
}

fn publish_linux(arguments: &[String], upload_files: bool) -> Result<()> {
    ensure!(
        arguments.len() == 5,
        "Usage: lyssna-release prepare-linux|publish-linux VERSION APPIMAGE DEB TAR_GZ NOTES_FILE"
    );
    let version = semver::Version::parse(&arguments[0])?;
    ensure!(
        version.pre.is_empty() && version.build.is_empty(),
        "Stable versions must use MAJOR.MINOR.PATCH"
    );
    ensure!(
        arguments[0] == env!("CARGO_PKG_VERSION"),
        "Release version must match Cargo.toml"
    );
    let appimage = Path::new(&arguments[1]);
    let deb = Path::new(&arguments[2]);
    let tarball = Path::new(&arguments[3]);
    ensure!(
        fs::read(appimage)?.starts_with(b"\x7fELF"),
        "The AppImage must be an ELF executable"
    );
    ensure!(
        fs::read(deb)?.starts_with(b"!<arch>\n"),
        "The .deb package must be a Debian archive"
    );
    ensure!(
        fs::read(tarball)?.starts_with(b"\x1f\x8b"),
        "The tarball must be a gzip archive"
    );
    let notes = fs::read_to_string(&arguments[4])?;
    ensure!(notes.len() <= 16_384, "Release notes exceed limit");
    let key = signing_key()?;
    ensure!(
        STANDARD.encode(key.verifying_key().to_bytes()) == lyssna::updater::PUBLIC_KEY.trim(),
        "Release signing key does not match the compiled public key; rebuild first"
    );
    let directory = Path::new("dist").join(format!("{version}"));
    fs::create_dir_all(&directory)?;
    let appimage_manifest = Manifest {
        version: version.to_string(),
        target: LINUX_TARGET.into(),
        artifact: format!("releases/{version}/{LINUX_TARGET}/Lyssna.AppImage"),
        sha256: file_hash(appimage)?,
        size: fs::metadata(appimage)?.len(),
        notes: notes.clone(),
        spotify: None,
        images: BTreeMap::new(),
    };
    let deb_manifest = Manifest {
        version: version.to_string(),
        target: LINUX_TARGET.into(),
        artifact: format!("releases/{version}/{LINUX_TARGET}/lyssna.deb"),
        sha256: file_hash(deb)?,
        size: fs::metadata(deb)?.len(),
        notes: notes.clone(),
        spotify: None,
        images: BTreeMap::new(),
    };
    let tar_manifest = Manifest {
        version: version.to_string(),
        target: LINUX_TARGET.into(),
        artifact: format!("releases/{version}/{LINUX_TARGET}/lyssna.tar.gz"),
        sha256: file_hash(tarball)?,
        size: fs::metadata(tarball)?.len(),
        notes,
        spotify: None,
        images: BTreeMap::new(),
    };
    let appimage_channel = directory.join("lyssna-linux-x86_64.json");
    let deb_channel = directory.join("lyssna-linux-x86_64-deb.json");
    let tar_channel = directory.join("lyssna-linux-x86_64-tar.json");
    signed_channel(&key, &appimage_manifest, &appimage_channel)?;
    signed_channel(&key, &deb_manifest, &deb_channel)?;
    signed_channel(&key, &tar_manifest, &tar_channel)?;
    if upload_files {
        let token = secret("publish-token")?;
        let client = release_client()?;
        upload(&client, &appimage_manifest.artifact, appimage, &token)?;
        upload(&client, &deb_manifest.artifact, deb, &token)?;
        upload(&client, &tar_manifest.artifact, tarball, &token)?;
        upload(&client, LINUX_APPIMAGE_CHANNEL, &appimage_channel, &token)?;
        upload(&client, LINUX_DEB_CHANNEL, &deb_channel, &token)?;
        upload(&client, LINUX_TAR_CHANNEL, &tar_channel, &token)?;
        println!("Published signed Linux version {version} to R2.");
    } else {
        println!(
            "Prepared signed Linux version {version} in {}.",
            directory.display()
        );
    }
    Ok(())
}

const ANDROID_TARGET: &str = "android-arm64";
const ANDROID_CHANNEL: &str = "channels/stable/lyssna-android-arm64.json";
const ANDROID_FILES: [&str; 7] = [
    "android-arm64/Lyssna.apk",
    "android-arm64/notes-1.webp",
    "android-arm64/notes-2.webp",
    "android-arm64/notes-3.webp",
    "android-arm64/notes-4.webp",
    "android-arm64/notes-5.webp",
    "android-arm64/notes-6.webp",
];
const MAX_SCREENSHOTS: usize = 6;
const MAX_SCREENSHOT: u64 = 2 * 1024 * 1024;

/// Android versions are counted on their own, so they come from the arguments
/// and not from Cargo.toml.
fn android_manifest(
    version: &semver::Version,
    apk: &Path,
    notes: &Path,
    spotify: &str,
    screenshots: &[PathBuf],
) -> Result<Manifest> {
    ensure!(
        version.pre.is_empty() && version.build.is_empty(),
        "Stable versions must use MAJOR.MINOR.PATCH"
    );
    // The build names the APK after the version compiled into it. A mismatch
    // would offer the same update again after every install.
    ensure!(
        apk.file_name()
            .is_some_and(|name| name == format!("Lyssna-{version}.apk").as_str()),
        "Expected the build's Lyssna-{version}.apk"
    );
    ensure!(
        notes
            .file_name()
            .is_some_and(|name| name == format!("{version}.md").as_str()),
        "Release notes must be named {version}.md"
    );
    ensure!(
        !spotify.is_empty() && spotify.chars().all(|c| c.is_ascii_digit() || c == '.'),
        "Give the Spotify version inside the APK, such as 9.2.4.2659"
    );
    let bytes = fs::read(apk)?;
    ensure!(bytes.starts_with(b"PK\x03\x04"), "The app must be an APK");
    // Android only installs an update signed with the same key as the app it replaces.
    ensure!(
        memmem(&bytes, b"APK Sig Block 42") && !memmem(&bytes, b"Android Debug"),
        "The APK must be signed with the release key, not the Android debug key"
    );
    let text = fs::read_to_string(notes)?;
    ensure!(text.len() <= 16_384, "Release notes exceed limit");
    ensure!(
        screenshots.len() <= MAX_SCREENSHOTS,
        "At most {MAX_SCREENSHOTS} screenshots fit in the release notes"
    );
    let mut images = BTreeMap::new();
    for (index, screenshot) in screenshots.iter().enumerate() {
        let image = fs::read(screenshot)?;
        ensure!(
            image.starts_with(b"RIFF") && image.get(8..12) == Some(b"WEBP"),
            "{} is not a WebP image",
            screenshot.display()
        );
        ensure!(
            image.len() as u64 <= MAX_SCREENSHOT,
            "{} is over 2 MB",
            screenshot.display()
        );
        images.insert(format!("notes-{}.webp", index + 1), file_hash(screenshot)?);
    }
    Ok(Manifest {
        version: version.to_string(),
        target: ANDROID_TARGET.into(),
        artifact: format!("releases/{version}/{ANDROID_TARGET}/Lyssna.apk"),
        sha256: file_hash(apk)?,
        size: bytes.len() as u64,
        notes: text,
        spotify: Some(spotify.into()),
        images,
    })
}

fn memmem(bytes: &[u8], needle: &[u8]) -> bool {
    bytes
        .iter()
        .enumerate()
        .any(|(index, byte)| *byte == needle[0] && bytes[index..].starts_with(needle))
}

/// Versions with release notes beside this one's.
fn android_versions(notes: &Path) -> Result<Vec<semver::Version>> {
    let folder = notes
        .parent()
        .context("Cannot find the release notes folder")?;
    let mut versions: Vec<_> = fs::read_dir(folder)?
        .filter_map(|entry| {
            let name = entry.ok()?.file_name().into_string().ok()?;
            semver::Version::parse(name.strip_suffix(".md")?).ok()
        })
        .collect();
    versions.sort();
    Ok(versions)
}

fn publish_android(arguments: &[String], upload_files: bool) -> Result<()> {
    ensure!(
        arguments.len() >= 4,
        "Usage: lyssna-release prepare-android|publish-android VERSION APK NOTES_FILE SPOTIFY_VERSION [SCREENSHOT.webp...]"
    );
    let version = semver::Version::parse(&arguments[0])?;
    let apk = Path::new(&arguments[1]);
    let notes = fs::canonicalize(&arguments[2])?;
    let screenshots: Vec<PathBuf> = arguments[4..].iter().map(PathBuf::from).collect();
    let manifest = android_manifest(&version, apk, &notes, &arguments[3], &screenshots)?;
    let key = signing_key()?;
    ensure!(
        STANDARD.encode(key.verifying_key().to_bytes()) == lyssna::updater::PUBLIC_KEY.trim(),
        "Release signing key does not match the compiled public key; rebuild first"
    );
    let directory = Path::new("dist").join(format!("android-{version}"));
    fs::create_dir_all(&directory)?;
    let channel = directory.join("lyssna-android-arm64.json");
    signed_channel(&key, &manifest, &channel)?;
    if upload_files {
        let token = secret("publish-token")?;
        let client = release_client()?;
        for (index, screenshot) in screenshots.iter().enumerate() {
            let path = format!(
                "releases/{version}/{ANDROID_TARGET}/notes-{}.webp",
                index + 1
            );
            upload(&client, &path, screenshot, &token)?;
        }
        upload(&client, &manifest.artifact, apk, &token)?;
        upload(&client, ANDROID_CHANNEL, &channel, &token)?;
        println!("Published signed Android version {version} to R2.");
        prune_files(
            &client,
            android_versions(&notes)?,
            &ANDROID_FILES,
            &channel_versions(&client, &[ANDROID_CHANNEL])?,
            false,
        )?;
    } else {
        println!(
            "Prepared signed Android version {version} in {}.",
            directory.display()
        );
    }
    Ok(())
}

fn main() -> Result<()> {
    let arguments: Vec<_> = std::env::args().skip(1).collect();
    match arguments.first().map(String::as_str) {
        Some("setup-keys") => setup(),
        Some("sync-github") => github_secrets(),
        // Deployment automation consumes this through a protected pipe only.
        Some("deploy-token") => {
            print!("{}", secret("publish-token")?);
            Ok(())
        }
        Some("prepare") => publish(&arguments[1..], false),
        Some("publish") => publish(&arguments[1..], true),
        Some("prepare-macos") => publish_macos(&arguments[1..], false),
        Some("publish-macos") => publish_macos(&arguments[1..], true),
        Some("prepare-linux") => publish_linux(&arguments[1..], false),
        Some("publish-linux") => publish_linux(&arguments[1..], true),
        Some("prepare-android") => publish_android(&arguments[1..], false),
        Some("publish-android") => publish_android(&arguments[1..], true),
        Some("prune") => prune(
            &release_client()?,
            arguments.iter().any(|argument| argument == "--dry-run"),
        ),
        _ => bail!(
            "Commands: setup-keys, sync-github, prepare, publish, prepare-macos, publish-macos, prepare-linux, publish-linux, prepare-android, publish-android, prune"
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn android_releases_need_a_release_signature_and_matching_names() {
        let folder = std::env::temp_dir().join(format!("lyssna-android-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let version = semver::Version::new(0, 2, 0);
        let (apk, notes) = (folder.join("Lyssna-0.2.0.apk"), folder.join("0.2.0.md"));
        let image = folder.join("sheet.webp");
        fs::write(&notes, "Highlights\n- Updates\n").unwrap();
        fs::write(folder.join("0.1.0.md"), "First").unwrap();
        fs::write(&image, b"RIFF\x04\0\0\0WEBPVP8 ").unwrap();
        fs::write(&apk, b"PK\x03\x04 CN=Lyssna APK Sig Block 42").unwrap();
        let build = |spotify: &str, images: &[PathBuf]| {
            android_manifest(&version, &apk, &notes, spotify, images)
        };

        let manifest = build("9.2.4.2659", std::slice::from_ref(&image)).unwrap();
        assert_eq!(manifest.artifact, "releases/0.2.0/android-arm64/Lyssna.apk");
        assert_eq!(manifest.spotify.as_deref(), Some("9.2.4.2659"));
        assert_eq!(manifest.images["notes-1.webp"], file_hash(&image).unwrap());
        assert!(build("latest", &[]).is_err());
        assert!(build("9.2.4.2659", std::slice::from_ref(&notes)).is_err());
        assert!(
            android_manifest(&semver::Version::new(0, 3, 0), &apk, &notes, "9.2.4", &[]).is_err()
        );
        assert_eq!(
            android_versions(&notes).unwrap(),
            [semver::Version::new(0, 1, 0), version.clone()]
        );

        fs::write(&apk, b"PK\x03\x04 CN=Android Debug APK Sig Block 42").unwrap();
        assert!(build("9.2.4.2659", &[]).is_err());
        fs::write(&apk, b"PK\x03\x04 unsigned").unwrap();
        assert!(build("9.2.4.2659", &[]).is_err());
        fs::remove_dir_all(folder).unwrap();
    }
}
