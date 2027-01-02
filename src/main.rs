#![cfg_attr(windows, windows_subsystem = "windows")]

fn main() -> Result<(), Box<dyn std::error::Error>> {
    // Checked by a Nightly build before it replaces the running copy.
    if std::env::args().any(|argument| argument == "--version") {
        match lyssna::nightly::COMMIT {
            Some(commit) => println!(
                "Lyssna {} Nightly {}",
                env!("CARGO_PKG_VERSION"),
                &commit[..7.min(commit.len())]
            ),
            None => println!("Lyssna {}", env!("CARGO_PKG_VERSION")),
        }
        return Ok(());
    }
    lyssna::process_priority::restore();
    lyssna::updater::wait_for_previous();
    lyssna::updater::cleanup_old_executables();
    // Lyssna was SpotiFlex: an install updated in place moves to Lyssna's
    // folder, then SpotiFlex's data moves to Lyssna's names.
    #[cfg(windows)]
    if !std::env::args().any(|argument| matches!(argument.as_str(), "--quit" | "--set-lyrics-host"))
        && lyssna::rename::relocate()
    {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    if !std::env::args().any(|argument| matches!(argument.as_str(), "--quit" | "--set-lyrics-host"))
        && lyssna::mac_bundle::relocate()
    {
        return Ok(());
    }
    lyssna::rename::migrate();
    // After the previous copy has quit and released its mount, and after old data has
    // moved into the cache folder this writes to.
    // SAFETY: nothing has started a thread yet.
    #[cfg(target_os = "linux")]
    unsafe {
        lyssna::appimage_media::use_stable_plugin_path()
    };
    #[cfg(windows)]
    lyssna::rename::remove_former_install();
    if std::env::args().any(|argument| argument == "--set-lyrics-host") {
        use std::io::Read;
        let mut host = String::new();
        std::io::stdin().take(2048).read_to_string(&mut host)?;
        let consent = std::env::args().any(|argument| argument == "--allow-spotify-access-token");
        lyssna::provider::configure(host.trim(), consent)?;
        println!("Protected lyrics provider saved.");
        return Ok(());
    }
    let _ = dotenvy::from_filename(".env");
    #[cfg(all(feature = "desktop", debug_assertions))]
    if std::env::args().any(|argument| argument == "--ytm-spike") {
        let hidden = std::env::args().any(|argument| argument == "--hidden");
        lyssna::providers::ytm::spike::run(hidden)?;
        return Ok(());
    }
    #[cfg(windows)]
    if std::env::args().any(|argument| argument == lyssna::setup::UNINSTALL_ARG) {
        lyssna::setup::uninstall()?;
        return Ok(());
    }
    #[cfg(all(windows, feature = "desktop"))]
    if lyssna::setup::needed() {
        lyssna::desktop::run_setup()?;
        return Ok(());
    }
    #[cfg(feature = "desktop")]
    lyssna::desktop::run()?;
    #[cfg(all(not(feature = "desktop"), feature = "legacy-ui"))]
    run_legacy()?;
    Ok(())
}

#[cfg(all(not(feature = "desktop"), feature = "legacy-ui"))]
fn run_legacy() -> Result<(), Box<dyn std::error::Error>> {
    let options = eframe::NativeOptions {
        viewport: eframe::egui::ViewportBuilder::default()
            .with_title("Lyssna")
            .with_inner_size([1440.0, 900.0])
            .with_min_inner_size([760.0, 560.0])
            .with_icon(std::sync::Arc::new(eframe::egui::IconData {
                rgba: lyssna::ui::icon_pixels::icon_rgba(256),
                width: 256,
                height: 256,
            })),
        ..Default::default()
    };
    eframe::run_native(
        "Lyssna",
        options,
        Box::new(|context| Ok(Box::new(lyssna::app::Lyssna::new(context)))),
    )?;
    Ok(())
}
