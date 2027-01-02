//! The Linux half of the hidden YouTube Music window: WebKitGTK script
//! injection, the message channel back to Rust, and signing out.

#![cfg(all(feature = "desktop", target_os = "linux"))]

use std::{sync::mpsc, time::Duration};

use anyhow::{Context, Result};
use tauri::WebviewWindow;
use url::Url;
use webkit2gtk::{
    CookieManagerExt, CookiePersistentStorage, UserContentInjectedFrames, UserContentManager,
    UserContentManagerExt, UserScript, UserScriptInjectionTime, WebViewExt, WebsiteData,
    WebsiteDataManagerExt, WebsiteDataManagerExtManual, WebsiteDataTypes, gio, glib,
    glib::prelude::*,
};

use crate::providers::ytm::{bridge::YtmBridge, protocol::GOOGLE_DOMAINS};

const HANDLER: &str = "lyssnaYtm";

/// Replaces Tauri's scripts and message handler with the YouTube Music
/// bridge, then navigates.
pub(super) fn attach(window: &WebviewWindow, bridge: YtmBridge, target_url: Url) {
    let fallback = window.clone();
    let target = target_url.clone();
    let applied = window.with_webview(move |webview| {
        let view = webview.inner();
        if let Err(error) = keep_cookies_in_sqlite(&view) {
            log::warn!("YouTube Music sign-in may not be kept: {error:#}");
        }
        if let Err(error) = install(&view, bridge) {
            log::warn!("YouTube Music bridge not installed: {error:#}");
        }
        view.load_uri(target.as_str());
    });
    if applied.is_err() {
        let _ = fallback.navigate(target_url);
    }
}

/// wry saves cookies as text, and libsoup's text jar matches cookies by name,
/// value and path alone: a refreshed `SID` on youtube.com also dropped the one
/// on google.com from disk. Must run before the first page load.
fn keep_cookies_in_sqlite(view: &webkit2gtk::WebView) -> Result<()> {
    let jar = view
        .website_data_manager()
        .and_then(|data| data.cookie_manager())
        .context("the WebView has no cookie manager")?;
    let path = super::webview::ytm_data_dir()?.join("cookies.sqlite");
    let path = path.to_str().context("the profile path is not UTF-8")?;
    jar.set_persistent_storage(path, CookiePersistentStorage::Sqlite);
    Ok(())
}

fn install(view: &webkit2gtk::WebView, bridge: YtmBridge) -> Result<()> {
    let content = view
        .user_content_manager()
        .context("the WebView has no content manager")?;

    // WebKitGTK does not say which frame sent a message, and every frame can
    // reach the handler. Only the script in the top frame gets this token.
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).context("no random bytes")?;
    let token = random.map(|byte| format!("{byte:02x}")).concat();

    content.remove_all_scripts();
    content.unregister_script_message_handler("ipc");
    disconnect_message_listeners(&content);

    let page = view.downgrade();
    let expected = token.clone();
    content.connect_script_message_received(Some(HANDLER), move |_, message| {
        let Some(text) = message.js_value().map(|value| value.to_string()) else {
            return;
        };
        let Some(payload) = text.strip_prefix(&expected) else {
            return;
        };
        // The bridge checks that the page is music.youtube.com over HTTPS.
        if let Some(source) = page.upgrade().and_then(|view| view.uri()) {
            bridge.on_message(&source, payload);
        }
    });
    content.register_script_message_handler(HANDLER);

    content.add_script(&UserScript::new(
        &format!("{}\n{}", post_function(&token), super::webview::YTM_SCRIPT),
        UserContentInjectedFrames::TopFrame,
        UserScriptInjectionTime::Start,
        &["https://music.youtube.com/*"],
        &[],
    ));
    Ok(())
}

/// Defines the `__lyssnaYtmPost` that `script.js` posts through.
fn post_function(token: &str) -> String {
    format!(
        r#"(function () {{
  const handler = window.webkit?.messageHandlers?.{HANDLER};
  if (!handler) return;
  const post = handler.postMessage.bind(handler);
  Object.defineProperty(window, "__lyssnaYtmPost", {{ value: (json) => post("{token}" + json) }});
}})();"#
    )
}

/// Drops wry's listener, which hears every handler name and hands each message
/// to Tauri's IPC.
fn disconnect_message_listeners(content: &UserContentManager) {
    use glib::{gobject_ffi, translate::IntoGlib};

    let object: *mut gobject_ffi::GObject = content.as_ptr().cast();
    // SAFETY: `content` is a live GObject for the length of the loop, and each
    // handler ID is disconnected as soon as it is found.
    unsafe {
        let signal = gobject_ffi::g_signal_lookup(
            c"script-message-received".as_ptr(),
            content.type_().into_glib(),
        );
        loop {
            let handler = gobject_ffi::g_signal_handler_find(
                object,
                gobject_ffi::G_SIGNAL_MATCH_ID,
                signal,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            );
            if handler == 0 {
                break;
            }
            gobject_ffi::g_signal_handler_disconnect(object, handler);
        }
    }
}

/// Removes every cookie and stored byte of the window's own profile, waiting
/// until WebKit has done it. Must not be called on the main thread.
pub(super) fn clear_profile(window: &WebviewWindow) -> Result<()> {
    let (done, wait) = mpsc::channel();
    window.with_webview(move |webview| {
        let view = webview.inner();
        // Nothing the page says while it is being signed out counts.
        if let Some(content) = view.user_content_manager() {
            content.unregister_script_message_handler(HANDLER);
        }
        let Some(data) = view.website_data_manager() else {
            return;
        };
        data.clear(
            WebsiteDataTypes::ALL,
            glib::TimeSpan::from_seconds(0),
            None::<&gio::Cancellable>,
            move |result| {
                let _ = done.send(result);
            },
        );
    })?;
    wait.recv_timeout(Duration::from_secs(10))
        .context("WebKit did not clear the YouTube Music profile")??;
    Ok(())
}

/// Removes Google and YouTube cookies from the main window's profile. Before
/// the hidden window had a profile of its own, a Google sign-in was saved
/// there. Nothing else in that profile is touched.
pub(super) fn forget_google_cookies(main: &WebviewWindow) {
    let _ = main.with_webview(|webview| {
        let Some(data) = webview.inner().website_data_manager() else {
            return;
        };
        let manager = data.clone();
        data.fetch(
            WebsiteDataTypes::COOKIES,
            None::<&gio::Cancellable>,
            move |result| {
                let sites = result.unwrap_or_default();
                let google: Vec<&WebsiteData> = sites
                    .iter()
                    .filter(|site| site.name().is_some_and(|name| is_google_site(&name)))
                    .collect();
                if google.is_empty() {
                    return;
                }
                manager.remove(
                    WebsiteDataTypes::COOKIES,
                    &google,
                    None::<&gio::Cancellable>,
                    |result| {
                        if let Err(error) = result {
                            log::warn!("Old Google sign-in not removed: {error}");
                        }
                    },
                );
            },
        );
    });
}

fn is_google_site(name: &str) -> bool {
    let name = name.trim_start_matches('.');
    std::iter::once(&".youtube.com")
        .chain(GOOGLE_DOMAINS)
        .any(|domain| name == &domain[1..] || name.ends_with(domain))
}

#[cfg(test)]
mod tests {
    use super::{is_google_site, post_function};

    #[test]
    fn only_google_and_youtube_sites_are_forgotten() {
        for name in [
            "google.com",
            ".google.pl",
            "accounts.google.com",
            "youtube.com",
        ] {
            assert!(is_google_site(name), "{name}");
        }
        for name in [
            "youtube-nocookie.com",
            "googlevideo.com",
            "notgoogle.com",
            "google.com.evil.example",
            "localhost",
            "tauri",
        ] {
            assert!(!is_google_site(name), "{name}");
        }
    }

    #[test]
    fn posted_messages_carry_the_token() {
        assert!(post_function("abc123").contains(r#"post("abc123" + json)"#));
    }
}
