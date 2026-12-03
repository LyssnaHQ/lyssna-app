//! Locked-down hidden YouTube Music WebView window (`"ytm-engine"`).
//!
//! Security & platform invariants:
//! - Never listed in `capabilities/main.json` so remote HTTPS origins receive zero Tauri IPC.
//! - Strips Tauri's injected scripts (matching `desktop.rs::navigate_as_chrome`) and injects only
//!   `script.js` at document start.
//! - Uses a dedicated persistent WebView2 `data_directory` (`<data_dir>/ytm-webview/`) on Windows
//!   so Google cookies persist cleanly and YTM browser flags never collide with the main window's
//!   `CoreWebView2Environment`.
//! - Disables Chromium's `MediaSessionService` & `HardwareMediaKeyHandling` so WebView2 never
//!   hijacks OS SMTC / media keys owned by `src/media.rs`.

#![cfg(feature = "desktop")]

use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};

use anyhow::{Context, Result};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use url::Url;

use crate::providers::ytm::{
    bridge::{HostTransport, YtmBridge},
    protocol::{
        YTM_HOME_URL, YTM_LOGIN_URL, is_allowed_ytm_navigation, is_premium_region_redirect,
    },
};

pub const YTM_WINDOW_LABEL: &str = "ytm-engine";

const YTM_SCRIPT: &str = include_str!("script.js");

/// Chromium flags for the hidden YouTube Music WebView2 instance:
/// - Allow programmatic autoplay after user action in Lyssna's UI.
/// - Prevent Chromium from throttling timers or suspending audio when hidden.
/// - Disable Chromium's MediaSession/HardwareMediaKeyHandling so `souvlaki` owns SMTC.
#[cfg(windows)]
const YTM_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,HardwareMediaKeyHandling,MediaSessionService --autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

/// Dedicated WebView2 data directory for YouTube Music cookies and cache.
pub fn ytm_data_dir() -> Result<PathBuf> {
    let dir = crate::config::data_dir()?.join("ytm-webview");
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// Removes persisted YouTube Music WebView cookies/profile data (used on disconnect).
pub fn clear_ytm_data_dir() -> Result<()> {
    let dir = crate::config::data_dir()?.join("ytm-webview");
    if dir.exists() {
        std::fs::remove_dir_all(&dir)?;
    }
    Ok(())
}

/// Manages the lifecycle of the `"ytm-engine"` WebView window.
pub struct YtmWebView {
    app: AppHandle,
    bridge: YtmBridge,
    login_visible: Arc<Mutex<bool>>,
}

impl YtmWebView {
    pub fn new(app: AppHandle, bridge: YtmBridge) -> Self {
        Self {
            app,
            bridge,
            login_visible: Arc::new(Mutex::new(false)),
        }
    }

    pub fn bridge(&self) -> &YtmBridge {
        &self.bridge
    }

    pub fn is_open(&self) -> bool {
        self.app.get_webview_window(YTM_WINDOW_LABEL).is_some()
    }

    /// Ensures the `"ytm-engine"` WebView exists and starts loading `music.youtube.com`.
    /// When `show_for_login` is true, the window is shown so the user can sign into Google.
    pub fn ensure_started(&self, show_for_login: bool) -> Result<()> {
        if let Some(window) = self.app.get_webview_window(YTM_WINDOW_LABEL) {
            if show_for_login {
                self.show_login_window(&window)?;
            }
            return Ok(());
        }

        let initial_url = Url::parse("about:blank")?;
        let target_url = Url::parse(if show_for_login {
            YTM_LOGIN_URL
        } else {
            YTM_HOME_URL
        })?;

        let app_for_nav = self.app.clone();
        let mut builder = WebviewWindowBuilder::new(
            &self.app,
            YTM_WINDOW_LABEL,
            WebviewUrl::External(initial_url),
        )
        .title("Sign in to YouTube Music")
        .inner_size(980.0, 740.0)
        .min_inner_size(520.0, 480.0)
        .visible(show_for_login)
        .skip_taskbar(!show_for_login)
        .theme(Some(tauri::Theme::Dark))
        .background_color(tauri::window::Color(0x12, 0x12, 0x12, 0xff))
        .on_navigation(move |url| {
            if is_premium_region_redirect(url) {
                if let Some(window) = app_for_nav.get_webview_window(YTM_WINDOW_LABEL)
                    && let Ok(login_url) = Url::parse(YTM_LOGIN_URL)
                {
                    let _ = window.navigate(login_url);
                }
                return false;
            }
            let allowed = is_allowed_ytm_navigation(url);
            if !allowed {
                log::info!(
                    "Blocked ytm-engine navigation to {}",
                    url.host_str().unwrap_or("unknown")
                );
            }
            allowed
        });

        #[cfg(windows)]
        {
            builder = builder
                .data_directory(ytm_data_dir()?)
                .additional_browser_args(YTM_BROWSER_ARGS);
        }

        let window = builder
            .build()
            .context("Failed to create YouTube Music WebView window")?;

        if let Ok(mut visible) = self.login_visible.lock() {
            *visible = show_for_login;
        }

        // Closing the login window hides it rather than destroying the hidden audio engine.
        let win_for_close = window.clone();
        let login_visible = self.login_visible.clone();
        window.on_window_event(move |event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if let Ok(mut visible) = login_visible.lock() {
                    *visible = false;
                }
                let _ = win_for_close.set_skip_taskbar(true);
                let _ = win_for_close.hide();
            }
        });

        // Attach host -> JS transport to YtmBridge.
        let transport = make_host_transport(window.clone());
        self.bridge.attach_transport(transport);

        // Strip Tauri globals, wire native JS -> Rust WebMessage handler, inject script.js,
        // apply Chrome/Safari UA override, and navigate to YouTube Music.
        attach_platform_hooks(&window, self.bridge.clone(), target_url);

        Ok(())
    }

    /// Brings the YTM WebView visible to complete interactive Google sign-in.
    pub fn show_login(&self) -> Result<()> {
        self.ensure_started(true)
    }

    fn show_login_window(&self, window: &WebviewWindow) -> Result<()> {
        if let Ok(mut visible) = self.login_visible.lock() {
            *visible = true;
        }
        let _ = window.set_skip_taskbar(false);
        let _ = window.show();
        let _ = window.set_focus();
        if !self.bridge.is_signed_in()
            && let Ok(login_url) = Url::parse(YTM_LOGIN_URL)
        {
            let _ = window.navigate(login_url);
        }
        Ok(())
    }

    /// Hides the YTM WebView while keeping hidden audio playback alive.
    pub fn hide(&self) {
        if let Ok(mut visible) = self.login_visible.lock() {
            *visible = false;
        }
        if let Some(window) = self.app.get_webview_window(YTM_WINDOW_LABEL) {
            let _ = window.set_skip_taskbar(true);
            let _ = window.hide();
        }
    }

    /// Permanently tears down the YTM WebView and detaches the bridge.
    pub fn shutdown(&self) {
        self.bridge.detach();
        if let Some(window) = self.app.get_webview_window(YTM_WINDOW_LABEL) {
            let _ = window.destroy();
        }
    }
}

#[cfg(windows)]
fn make_host_transport(window: WebviewWindow) -> HostTransport {
    Arc::new(move |payload: String| {
        window
            .with_webview(move |webview| unsafe {
                use windows::core::HSTRING;
                if let Ok(core) = webview.controller().CoreWebView2() {
                    let _ = core.PostWebMessageAsJson(&HSTRING::from(payload));
                }
            })
            .map_err(|error| anyhow::anyhow!("Failed to post message to YTM WebView: {error}"))
    })
}

#[cfg(not(windows))]
fn make_host_transport(window: WebviewWindow) -> HostTransport {
    Arc::new(move |payload: String| {
        let escaped = serde_json::to_string(&payload)?;
        let script =
            format!("window.__LYSSNA_YTM_RECEIVE__ && window.__LYSSNA_YTM_RECEIVE__({escaped});");
        window
            .eval(&script)
            .map_err(|error| anyhow::anyhow!("Failed to eval message in YTM WebView: {error}"))
    })
}

#[cfg(windows)]
fn attach_platform_hooks(window: &WebviewWindow, bridge: YtmBridge, target_url: Url) {
    let fallback = window.clone();
    let target = target_url.to_string();
    let applied = window.with_webview(move |webview| unsafe {
        use webview2_com::{
            AddScriptToExecuteOnDocumentCreatedCompletedHandler,
            CallDevToolsProtocolMethodCompletedHandler, WebMessageReceivedEventHandler,
        };
        use windows::core::{HSTRING, PWSTR, w};

        let Ok(core) = webview.controller().CoreWebView2() else {
            return;
        };

        // Enable WebMessage delivery and subscribe JS -> Rust messages.
        if let Ok(settings) = core.Settings() {
            let _ = settings.SetIsWebMessageEnabled(true);
            let _ = settings.SetAreDefaultContextMenusEnabled(false);
        }

        let bridge_for_msg = bridge.clone();
        let mut token = 0i64;
        let msg_handler = WebMessageReceivedEventHandler::create(Box::new(move |_wv, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut source_ptr = PWSTR::null();
            let mut msg_ptr = PWSTR::null();
            let source = if args.Source(&mut source_ptr).is_ok() && !source_ptr.is_null() {
                let s = source_ptr.to_string().unwrap_or_default();
                windows::Win32::System::Com::CoTaskMemFree(Some(source_ptr.0 as *const _));
                s
            } else {
                String::new()
            };
            let body = if args.TryGetWebMessageAsString(&mut msg_ptr).is_ok() && !msg_ptr.is_null()
            {
                let s = msg_ptr.to_string().unwrap_or_default();
                windows::Win32::System::Com::CoTaskMemFree(Some(msg_ptr.0 as *const _));
                s
            } else {
                String::new()
            };
            if !body.is_empty() {
                bridge_for_msg.on_message(&source, &body);
            }
            Ok(())
        }));
        let _ = core.add_WebMessageReceived(&msg_handler, &mut token);

        // Inject script.js as the sole startup script, strip Tauri's scripts, apply Chrome UA,
        // and navigate to YouTube Music.
        let target_h = HSTRING::from(target);
        let fallback_core = (core.clone(), target_h.clone());
        let ready = core.clone();
        let added =
            AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(move |_, id| {
                if let Ok(own) = id.parse::<u32>() {
                    for earlier in 1..own {
                        let _ = ready.RemoveScriptToExecuteOnDocumentCreated(&HSTRING::from(
                            earlier.to_string(),
                        ));
                    }
                }
                let next = ready.clone();
                let then = target_h.clone();
                let handler =
                    CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |_, _| {
                        next.Navigate(&then)
                    }));
                if ready
                    .CallDevToolsProtocolMethod(
                        w!("Emulation.setUserAgentOverride"),
                        &HSTRING::from(crate::chrome_release::cached().override_params()),
                        &handler,
                    )
                    .is_err()
                {
                    ready.Navigate(&target_h)?;
                }
                Ok(())
            }));

        if core
            .AddScriptToExecuteOnDocumentCreated(&HSTRING::from(YTM_SCRIPT), &added)
            .is_err()
        {
            let _ = fallback_core.0.Navigate(&fallback_core.1);
        }
    });

    if applied.is_err() {
        let _ = fallback.navigate(target_url);
    }
}

#[cfg(target_os = "macos")]
fn attach_platform_hooks(window: &WebviewWindow, _bridge: YtmBridge, target_url: Url) {
    let _ = window.with_webview(move |webview| unsafe {
        use objc2::MainThreadMarker;
        use objc2_foundation::NSString;
        use objc2_web_kit::{WKUserScript, WKUserScriptInjectionTime, WKWebView};

        let Some(main) = MainThreadMarker::new() else {
            return;
        };
        let view = &*webview.inner().cast::<WKWebView>();
        let content = view.configuration().userContentController();
        content.removeAllUserScripts();
        content.removeAllScriptMessageHandlers();
        let own = WKUserScript::initWithSource_injectionTime_forMainFrameOnly(
            main.alloc(),
            &NSString::from_str(YTM_SCRIPT),
            WKUserScriptInjectionTime::AtDocumentStart,
            true,
        );
        content.addUserScript(&own);
    });
    let _ = window.navigate(target_url);
}

#[cfg(not(any(windows, target_os = "macos")))]
fn attach_platform_hooks(window: &WebviewWindow, _bridge: YtmBridge, target_url: Url) {
    let _ = window.navigate(target_url);
}
