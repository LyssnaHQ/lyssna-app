![Lyssna playing a song, with its Spotify Canvas behind word-synced lyrics](.github/assets/app.avif)

<div align="center">

# Lyssna

**A faster, lighter Spotify client, with lyrics synced to every word.**

[![Release](https://img.shields.io/badge/release-0.2.0-1ed760?style=for-the-badge)](#get-started)
[![Windows · macOS](https://img.shields.io/badge/Windows%20%C2%B7%20macOS-2b2b2b?style=for-the-badge)](#build-from-source)
[![Built with Rust](https://img.shields.io/badge/built%20with-Rust-dea584?style=for-the-badge&logo=rust&logoColor=white)](Cargo.toml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue?style=for-the-badge)](LICENSE)

[Download](https://updates.lyssna.org/latest/lyssna_setup.exe) · [Build from source](#build-from-source) · [Credits](#credits)

</div>

> [!IMPORTANT]
> **Spotify Premium is required.** librespot, which Lyssna streams through, cannot play on free accounts.

> [!WARNING]
> **Newer Spotify accounts may not play.** Spotify changed how it hands out audio decryption keys, and accounts created after an apparent cutoff (around 2023–2024) no longer get them through librespot. Songs fail with an audio key error. This is a Spotify-side restriction that affects every librespot version, and no workaround is known; see [librespot #1649](https://github.com/librespot-org/librespot/issues/1649).
>
> On Windows and Apple silicon Macs, Lyssna can play these accounts through Spotify Soloist, Spotify's official background player. Turn on **Play through Spotify Soloist** in Settings. It needs a free Soloist API key from Spotify for Developers and a one-time pick of the device in the Spotify app.

## What it is

A Spotify client written in Rust. It streams through [librespot](https://github.com/librespot-org/librespot) and draws its own interface in Spotify's layout, so it needs neither the Spotify app nor Spicetify.

| Feature | What you get |
| --- | --- |
| **Lyrics** | Word- and syllable-synced lyrics from seven sources (Lyssna, Apple Music, lrc.red, Spotify, YouTube Music, Unison, LRCLIB), word-by-word animation you can tune, Space Gravity, full screen (F11), your own LRC and TTML files, and community credits |
| **Canvas** | The song's Spotify Canvas beside the lyrics, tinting the background and the Now Playing panel |
| **Listening** | Gapless playback, crossfade from 1 to 12 seconds, media keys, Spotify Connect, and optional playback from the tray after closing the window |
| **Library** | Every playlist and Spotify folder, plus saved albums and followed artists, in Spotify's Recents order |
| **Updates** | Signed automatic updates on Windows, checked against an Ed25519 signature and SHA-256 hash before installing |

Press **F11** for full-screen lyrics over the Canvas. The controls fade out until you move the mouse:

![Full-screen lyrics over a Spotify Canvas](.github/assets/fullscreen.avif)

> [!NOTE]
> **Early development.** Some of Spotify's features are still missing.

## Get started

1. **Install.** On Windows 10 or 11 (x64), download [the latest version](https://updates.lyssna.org/latest/lyssna_setup.exe). On macOS 12 or later, [build from source](#build-from-source).
2. **Sign in.** Choose **Sign in with Spotify** and approve the connection in your browser. The setup window stays up until Spotify confirms the account.
3. **Play something.** Your playlists, albums and artists load into the library on the left.
4. **Make it yours.** Open **Settings** from the account menu for lyrics sources, the animator, crossfade and tray behaviour.

Sign-in uses OAuth with PKCE through a state-checked loopback callback. No Spotify developer app is needed, and later launches reuse the saved session.

On macOS, Lyssna sends stereo playback through AVFoundation with stereo spatialization enabled. On an Apple silicon Mac with compatible AirPods, play a song, open the AirPods menu in the menu bar, and choose **Fixed** or **Head Tracked** under **Spatialize Stereo**. macOS controls the effect; the decoded music remains stereo. Availability depends on your Mac, headphones, and system settings. See [Apple's Spatial Audio guide](https://support.apple.com/guide/airpods/control-spatial-audio-and-head-tracking-dev00eb7e0a3/web).

## Transfer settings between Lyssna apps

Open **Settings → Advanced → Import and export settings** to export a `.lyssna.json` file or import one from Lyssna Lyrics or another standalone installation. Review the settings and lyric counts, then choose **Apply import**.

The file includes preferences, animator presets, per-song timing offsets, window and editor preferences, and saved local lyrics with their track associations. Compatible settings apply immediately. App-specific settings are kept in subsequent exports so they can be restored when moving back. Matching songs are replaced; other saved lyrics remain. Each import saves a backup, available through **Download previous backup**.

Lyssna Lyrics applies TTML files and preserves standalone LRC and older JSON lyric entries for future exports. Window and editor preferences take effect when reopened. Spotify sign-in sessions and standalone provider credentials stay local; custom font files must also be available on the destination. Files exported by the plugin can contain saved provider tokens, so keep transfer files private.

## Privacy

Spotify credentials stay on your computer in Windows Credential Manager on Windows and AES-256-GCM encrypted files on Linux and macOS. Lyrics sources are sent only what they need to find a song.

<details>
<summary>Lyrics lookups: who receives what</summary>

Depending on the source, that is the track ID, the song's ISRC, or its title, artist, album and length. **Settings > Sources** lists what each one receives, and you can turn any of them off. Answers are cached on disk for three days, separately for each source; **Settings > Storage** clears them.

Community credits show the maker's Discord username by looking up their Discord ID on an unofficial third-party service. Turn off **Discord usernames in credits** in Settings to stop this.

Self-hosted lyrics deployments can still be provisioned through standard input. That legacy mode asks for explicit consent before it sends a short-lived Spotify access token to the configured host, and it never sends refresh tokens or client secrets:

```powershell
Read-Host 'HTTPS lyrics host' | .\target\debug\lyssna.exe --set-lyrics-host --allow-spotify-access-token
```

The host is kept in the credential store, not in source. Your DNS and network traffic still reveal where requests go.

</details>

<details>
<summary>Spotify services and the optional developer connection</summary>

Browsing, library changes, audio and Connect control go through the librespot session, using the same internal services as Spotify's desktop client. Those services are undocumented and can change; this is not an approved Spotify SDK integration.

An optional developer connection keeps the older Web API login. Create an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), register `http://127.0.0.1:43821/callback`, and enter its Client ID in setup. Spotify's development-mode allowlist and quotas apply to it. No client secret is needed.

</details>

## Build from source

Windows needs Rust, Node.js 24, WebView2, the Visual Studio C++ build tools, CMake and LLVM (for libclang). Then:

```powershell
.\build.ps1          # build and install the latest main
.\build.ps1 local    # build the current checkout, uncommitted changes included
```

On macOS, install the Xcode Command Line Tools, Rustup, Node.js 24 and CMake (`brew install cmake`), then run `./build.sh` or `./build.sh local`.

On x86-64 Linux with KDE Plasma installed, **Settings > Builds > Nightly**
updates an existing per-user install at `~/.local/opt/lyssna/bin/lyssna`.
The build uses your distribution's C/C++ compiler, pkg-config, and development
packages for WebKitGTK 4.1, GTK 3, ALSA and D-Bus. Lyssna builds and checks
the new executable before replacing the installed copy.

<details>
<summary>What the build scripts do</summary>

By default each script requires a clean worktree, switches to `main`, fast-forwards from `origin/main`, restores npm dependencies, and builds a release. It installs the Rust version that `Cargo.toml` requires unless `RUSTUP_TOOLCHAIN` is set, and restores your original branch afterwards, including on failure. Nothing is pushed, and credentials and app data are left alone.

- **Windows** installs to `%LOCALAPPDATA%\Programs\Lyssna\lyssna.exe`, closes a running copy first, and starts the new one. `-NoLaunch` installs without starting it. Run the script again to update a local build on the Stable channel. If PowerShell blocks the script, use `powershell -ExecutionPolicy Bypass -File .\build.ps1`. The script finds Visual Studio's bundled CMake and LLVM's default folder; otherwise put CMake on `PATH` and set `LIBCLANG_PATH` to the folder that contains `libclang.dll`.
- **macOS** signs the bundle with a reusable self-signed certificate (an explicit `APPLE_SIGNING_IDENTITY` or `APPLE_CERTIFICATE` takes precedence, and `LYSSNA_ADHOC_SIGNING=1` opts out), replaces `/Applications/Lyssna.app` (and removes an old `/Applications/Lyssna.app`) and opens it. Credentials live encrypted under `~/Library/Application Support/Lyssna/credentials/`; keep `device.key` with them when backing up.
- `.\build.ps1 <branch>` or `./build.sh <branch>` builds another branch; a commit hash builds that commit.
- Builds from a Git checkout record its commit history so Lyssna can tell whether it already contains the latest Nightly.

To build by hand:

```powershell
npm ci
npm run build
cargo build --release --locked
.\target\release\lyssna.exe
```

</details>

<details>
<summary>Releases and CI</summary>

The release workflow builds and tests the client, signs the update manifest, uploads the executable and source archive to the `spotiflex-releases` bucket (it keeps the old name for compatibility), and activates the stable channel last. [docs/UPDATES.md](docs/UPDATES.md) has the maintainer steps. The **Build macOS app** workflow produces ad-hoc signed Apple Silicon and Intel `.app.zip` files when dispatched by hand; they are not notarized, and macOS builds do not update automatically.

</details>

## Development

```powershell
npm test                 # frontend unit tests (Vitest)
npm run test:e2e         # browser tests against a mocked desktop bridge (Playwright)
cargo fmt --check
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
```

At the time of writing, 234 Rust tests, 185 frontend unit tests and 183 browser tests pass. The browser tests use a mocked bridge, so they do not prove live Spotify behaviour. Keep `Cargo.lock` when updating dependencies: it pins `vergen` to 9.0.6 because librespot 0.8's build script breaks with vergen 9.1.0.

<details>
<summary>Current limits</summary>

- Remote-device commands and audio quality on other computers have not been verified by hand.
- Sign-in has not been tested end to end on an account outside the developer app's allowlist.
- Library ordering uses the last 50 played contexts from Spotify's play history; older items are ordered by when they were added.
- Spotify's public API does not expose folder metadata, so folders are read from Spotify's rootlist service.

</details>

## Credits

<div align="center">
<table>
  <tr>
    <td align="center" valign="top" width="200">
      <a href="https://github.com/Stormanzanii"><img src="https://images.weserv.nl/?url=github.com/Stormanzanii.png&w=200&h=200&fit=cover&mask=circle&output=png" width="96" alt="Arashii"></a><br>
      <b>Arashii</b><br>
      <sub>Creator of Lyssna</sub>
    </td>
    <td align="center" valign="top" width="200">
      <a href="https://github.com/iPixelGalaxy"><img src="https://images.weserv.nl/?url=github.com/iPixelGalaxy.png&w=200&h=200&fit=cover&mask=circle&output=png" width="96" alt="iPixelGalaxy"></a><br>
      <b>iPixelGalaxy</b><br>
      <sub>Lyssna Lyrics</sub>
    </td>
    <td align="center" valign="top" width="200">
      <a href="https://github.com/Arimodu"><img src="https://images.weserv.nl/?url=github.com/Arimodu.png&w=200&h=200&fit=cover&mask=circle&output=png" width="96" alt="Arimodu"></a><br>
      <b>Arimodu</b><br>
      <sub>Lyssna API</sub>
    </td>
    <td align="center" valign="top" width="200">
      <a href="https://github.com/DemonQueenIshino"><img src="https://images.weserv.nl/?url=github.com/DemonQueenIshino.png&w=200&h=200&fit=cover&mask=circle&output=png" width="96" alt="DemonQueenIshino"></a><br>
      <b>DemonQueenIshino</b><br>
      <sub>Volume and normalisation</sub>
    </td>
  </tr>
  <tr>
    <td align="center" valign="top" width="200">
      <a href="https://github.com/Toxic-Cookie"><img src="https://images.weserv.nl/?url=github.com/Toxic-Cookie.png&w=200&h=200&fit=cover&mask=circle&output=png" width="96" alt="Toxic_Cookie"></a><br>
      <b>Toxic_Cookie</b><br>
      <sub>YouTube Music integration</sub>
    </td>
    <td align="center" valign="top" width="200">
      <a href="https://github.com/jevk"><img src="https://images.weserv.nl/?url=github.com/jevk.png&w=200&h=200&fit=cover&mask=circle&output=png" width="96" alt="Jevk"></a><br>
      <b>Jevk</b><br>
      <sub>YouTube Music and TTML fixes</sub>
    </td>
  </tr>
</table>
</div>

**Built on**

- **[librespot](https://github.com/librespot-org/librespot)** · librespot contributors · MIT<br>Spotify playback and Connect.
- **[spr](https://github.com/Fraktality/spr)** · Fraktality · MIT<br>The spring that animates lyrics.
- **[Kawarp](https://github.com/better-lyrics/kawarp)** · Better Lyrics · MIT<br>The warped artwork and Canvas ambience.

## License

Lyssna is free software under the [GNU AGPL v3](LICENSE). [NOTICE.md](NOTICE.md) records each upstream project Lyssna references, and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) holds the licences of bundled dependencies. Spotify is a trademark of Spotify AB; Lyssna is not affiliated with Spotify.
