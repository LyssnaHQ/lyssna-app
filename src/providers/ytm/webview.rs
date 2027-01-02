//! Locked-down hidden YouTube Music WebView window (`"ytm-engine"`).
//!
//! Security & platform invariants:
//! - Never listed in `capabilities/main.json` so remote HTTPS origins receive zero Tauri IPC.
//! - Strips Tauri's injected scripts (they give an embedded page away) and injects only
//!   `script.js` at document start.
//! - Uses a dedicated persistent WebView2 `data_directory` (`<data_dir>/ytm-webview/`) on Windows
//!   so Google cookies persist cleanly and YTM browser flags never collide with the main window's
//!   `CoreWebView2Environment`.
//! - On Linux the same directory gives the window its own WebKitGTK profile, which Tauri would
//!   otherwise share with the main window. The hooks are in `webkitgtk.rs`.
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

pub(super) const YTM_SCRIPT: &str = include_str!("script.js");

/// Chromium flags for the hidden YouTube Music WebView2 instance:
/// - Allow programmatic autoplay after user action in Lyssna's UI.
/// - Prevent Chromium from throttling timers or suspending audio when hidden.
/// - Disable Chromium's MediaSession/HardwareMediaKeyHandling so `souvlaki` owns SMTC.
#[cfg(windows)]
const YTM_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,HardwareMediaKeyHandling,MediaSessionService,WebRtcHideLocalIpsWithMdns --autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

/// Dedicated WebView2 / WebKitGTK data directory for YouTube Music cookies and cache.
pub fn ytm_data_dir() -> Result<PathBuf> {
    let dir = crate::config::data_dir()?.join("ytm-webview");
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// Whether a WebView2 browser still holds the YouTube Music profile. After an
/// update restart the previous copy's browser can still be writing its
/// cookies; opening the profile then lost the Google sign-in.
#[cfg(windows)]
fn profile_in_use() -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    let Ok(dir) = crate::config::data_dir() else {
        return false;
    };
    let lock = dir.join("ytm-webview").join("EBWebView").join("lockfile");
    lock.exists()
        && std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(&lock)
            .is_err()
}
#[cfg(not(windows))]
fn profile_in_use() -> bool {
    false
}

/// Waits up to `timeout` for any other WebView2 to let go of the profile.
pub fn wait_for_profile(timeout: std::time::Duration) {
    let started = std::time::Instant::now();
    while profile_in_use() && started.elapsed() < timeout {
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
}

/// Removes persisted YouTube Music WebView cookies/profile data.
fn clear_ytm_data_dir() -> Result<()> {
    let dir = crate::config::data_dir()?.join("ytm-webview");
    if dir.exists() {
        std::fs::remove_dir_all(&dir)?;
    }
    Ok(())
}

/// The message a page posted through `__lyssnaYtmPost`. The message is JSON
/// inside a JSON string, so its escapes rule out borrowing it as `&str`.
#[cfg(any(windows, test))]
fn posted_payload(params: &str) -> Option<std::borrow::Cow<'_, str>> {
    #[derive(serde::Deserialize)]
    struct Binding<'a> {
        #[serde(borrow)]
        name: std::borrow::Cow<'a, str>,
        #[serde(borrow)]
        payload: std::borrow::Cow<'a, str>,
    }
    let binding: Binding = serde_json::from_str(params).ok()?;
    (binding.name == "__lyssnaYtmPost").then_some(binding.payload)
}

/// Manages the lifecycle of the `"ytm-engine"` WebView window.
pub struct YtmWebView {
    app: AppHandle,
    bridge: YtmBridge,
    login_visible: Arc<Mutex<bool>>,
    /// Whether WebKit has opened the profile: its files must then stay, since
    /// it keeps using them until the app exits.
    #[cfg(target_os = "linux")]
    profile_opened: std::sync::atomic::AtomicBool,
}

impl YtmWebView {
    pub fn new(app: AppHandle, bridge: YtmBridge) -> Self {
        Self {
            app,
            bridge,
            login_visible: Arc::new(Mutex::new(false)),
            #[cfg(target_os = "linux")]
            profile_opened: Default::default(),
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
        let builder = WebviewWindowBuilder::new(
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
        let builder = builder
            .data_directory(ytm_data_dir()?)
            .additional_browser_args(YTM_BROWSER_ARGS);
        #[cfg(target_os = "macos")]
        let builder = builder.user_agent(&crate::desktop::safari_user_agent());
        #[cfg(target_os = "linux")]
        let builder = builder.data_directory(ytm_data_dir()?);

        #[cfg(windows)]
        std::thread::spawn(crate::chrome_release::current);
        let window = builder
            .build()
            .context("Failed to create YouTube Music WebView window")?;
        #[cfg(target_os = "linux")]
        self.profile_opened
            .store(true, std::sync::atomic::Ordering::Release);

        if let Ok(mut visible) = self.login_visible.lock() {
            *visible = show_for_login;
        }
        #[cfg(windows)]
        if !show_for_login {
            set_memory_target(&window, true);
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
                #[cfg(windows)]
                set_memory_target(&win_for_close, true);
                let _ = win_for_close.set_skip_taskbar(true);
                let _ = win_for_close.hide();
            }
        });

        // Attach host -> JS transport to YtmBridge.
        let transport = make_host_transport(window.clone());
        self.bridge.attach_transport(transport);

        // Replace Tauri's scripts and message handler with the YTM bridge before navigating.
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
        #[cfg(windows)]
        {
            set_memory_target(window, false);
            if let Ok(raw) = window.hwnd() {
                set_off_screen(windows::Win32::Foundation::HWND(raw.0 as _), false);
            }
        }
        let _ = window.set_skip_taskbar(false);
        let _ = window.show();
        let _ = window.center();
        let _ = window.set_focus();
        if !self.bridge.is_signed_in()
            && let Ok(login_url) = Url::parse(YTM_LOGIN_URL)
        {
            let _ = window.navigate(login_url);
        }
        Ok(())
    }

    /// Chromium presents a hidden page's video in bursts on a slow timer,
    /// which made the streamed music video stutter. While it streams, the
    /// window is shown off-screen instead: out of the taskbar and Alt+Tab and
    /// never focused, but painting every frame.
    pub fn keep_painting(&self, on: bool) {
        if self.login_visible.lock().map(|v| *v).unwrap_or(false) {
            return;
        }
        let Some(window) = self.app.get_webview_window(YTM_WINDOW_LABEL) else {
            return;
        };
        #[cfg(windows)]
        {
            set_memory_target(&window, !on);
            if let Ok(raw) = window.hwnd() {
                set_off_screen(windows::Win32::Foundation::HWND(raw.0 as _), on);
            }
        }
        #[cfg(not(windows))]
        let _ = (window, on);
    }

    /// Hides the YTM WebView while keeping hidden audio playback alive.
    pub fn hide(&self) {
        if let Ok(mut visible) = self.login_visible.lock() {
            *visible = false;
        }
        if let Some(window) = self.app.get_webview_window(YTM_WINDOW_LABEL) {
            #[cfg(windows)]
            set_memory_target(&window, true);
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

    /// Signs the YouTube Music window out of Google and tears it down. Must
    /// not be called on the main thread.
    pub fn forget_session(&self) {
        #[cfg(target_os = "linux")]
        {
            use crate::providers::ytm::webkitgtk;
            if let Some(window) = self.app.get_webview_window(YTM_WINDOW_LABEL) {
                if let Err(error) = webkitgtk::clear_profile(&window) {
                    log::warn!("YouTube Music sign-out incomplete: {error:#}");
                }
            } else if !self
                .profile_opened
                .load(std::sync::atomic::Ordering::Acquire)
            {
                let _ = clear_ytm_data_dir();
            }
            if let Some(main) = self.app.get_webview_window("main") {
                webkitgtk::forget_google_cookies(&main);
            }
            self.shutdown();
        }
        #[cfg(not(target_os = "linux"))]
        {
            self.shutdown();
            let _ = clear_ytm_data_dir();
        }
    }

    pub fn click_at(&self, x: f64, y: f64) {
        #[cfg(windows)]
        if let Some(window) = self.app.get_webview_window(YTM_WINDOW_LABEL) {
            let _ = window.with_webview(move |webview| unsafe {
                use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
                use windows::core::{HSTRING, w};

                let Ok(core) = webview.controller().CoreWebView2() else {
                    return;
                };
                for kind in ["mousePressed", "mouseReleased"] {
                    let params = serde_json::json!({
                        "type": kind,
                        "x": x,
                        "y": y,
                        "button": "left",
                        "clickCount": 1,
                    })
                    .to_string();
                    let done =
                        CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
                    let _ = core.CallDevToolsProtocolMethod(
                        w!("Input.dispatchMouseEvent"),
                        &HSTRING::from(params),
                        &done,
                    );
                }
            });
        }
        #[cfg(not(windows))]
        let _ = (x, y);
    }
}

fn make_host_transport(window: WebviewWindow) -> HostTransport {
    Arc::new(move |payload: String| {
        let escaped = serde_json::to_string(&payload)?;
        let script =
            format!("window.__LYSSNA_YTM_RECEIVE__ && window.__LYSSNA_YTM_RECEIVE__({escaped});");
        window
            .eval(&script)
            .map_err(|error| anyhow::anyhow!("Failed to deliver message to YTM WebView: {error}"))
    })
}

#[cfg(windows)]
fn attach_platform_hooks(window: &WebviewWindow, bridge: YtmBridge, target_url: Url) {
    let fallback = window.clone();
    let target = target_url.to_string();
    let applied = window.with_webview(move |webview| unsafe {
        use webview2_com::{
            AddScriptToExecuteOnDocumentCreatedCompletedHandler,
            CallDevToolsProtocolMethodCompletedHandler, DevToolsProtocolEventReceivedEventHandler,
        };
        use windows::core::{HSTRING, PWSTR, w};

        let Ok(core) = webview.controller().CoreWebView2() else {
            return;
        };

        if let Ok(settings) = core.Settings() {
            let _ = settings.SetAreDefaultContextMenusEnabled(false);
        }

        // Subscribe to Chromium CDP `Runtime.bindingCalled` for CSP-immune JS -> Rust messaging
        // that does not depend on `window.chrome.webview` on remote Google origins.
        if let Ok(receiver) = core.GetDevToolsProtocolEventReceiver(w!("Runtime.bindingCalled")) {
            let bridge_for_cdp = bridge.clone();
            let mut cdp_token = 0i64;
            let cdp_handler =
                DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |wv, args| {
                    let (Some(wv), Some(args)) = (wv, args) else {
                        return Ok(());
                    };
                    let mut source_ptr = PWSTR::null();
                    let source = if wv.Source(&mut source_ptr).is_ok() && !source_ptr.is_null() {
                        let s = source_ptr.to_string().unwrap_or_default();
                        windows::Win32::System::Com::CoTaskMemFree(Some(source_ptr.0 as *const _));
                        s
                    } else {
                        String::new()
                    };
                    let mut param_ptr = PWSTR::null();
                    let params = if args.ParameterObjectAsJson(&mut param_ptr).is_ok()
                        && !param_ptr.is_null()
                    {
                        let s = param_ptr.to_string().unwrap_or_default();
                        windows::Win32::System::Com::CoTaskMemFree(Some(param_ptr.0 as *const _));
                        s
                    } else {
                        String::new()
                    };
                    if let Some(payload) = posted_payload(&params) {
                        bridge_for_cdp.on_message(&source, &payload);
                    }
                    Ok(())
                }));
            let _ = receiver.add_DevToolsProtocolEventReceived(&cdp_handler, &mut cdp_token);
        }

        let noop_enable =
            CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
        let _ = core.CallDevToolsProtocolMethod(w!("Runtime.enable"), w!("{}"), &noop_enable);
        let noop_bind = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
        let _ = core.CallDevToolsProtocolMethod(
            w!("Runtime.addBinding"),
            w!("{\"name\":\"__lyssnaYtmPost\"}"),
            &noop_bind,
        );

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
fn attach_platform_hooks(window: &WebviewWindow, bridge: YtmBridge, target_url: Url) {
    use objc2::{
        DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
        runtime::ProtocolObject,
    };
    use objc2_foundation::{NSObject, NSObjectProtocol, NSString, ns_string};
    use objc2_web_kit::{
        WKScriptMessage, WKScriptMessageHandler, WKUserContentController, WKUserScript,
        WKUserScriptInjectionTime, WKWebView,
    };

    define_class!(
        // NSObject has no subclassing requirements. WebKit calls the handler on the main thread.
        #[unsafe(super = NSObject)]
        #[thread_kind = MainThreadOnly]
        #[ivars = YtmBridge]
        struct LyssnaYtmMessageHandler;

        unsafe impl NSObjectProtocol for LyssnaYtmMessageHandler {}

        unsafe impl WKScriptMessageHandler for LyssnaYtmMessageHandler {
            #[unsafe(method(userContentController:didReceiveScriptMessage:))]
            fn did_receive(
                &self,
                _controller: &WKUserContentController,
                message: &WKScriptMessage,
            ) {
                let frame = unsafe { message.frameInfo() };
                if !unsafe { frame.isMainFrame() } {
                    return;
                }
                let origin = unsafe { frame.securityOrigin() };
                // WebKit reports 0 when the origin uses the default port.
                if unsafe { origin.protocol() }.isEqualToString(ns_string!("https"))
                    && unsafe { origin.host() }.isEqualToString(ns_string!("music.youtube.com"))
                    && matches!(unsafe { origin.port() }, 0 | 443)
                    && let Ok(payload) = unsafe { message.body() }.downcast::<NSString>()
                {
                    self.ivars().on_message(YTM_HOME_URL, &payload.to_string());
                }
            }
        }
    );

    let _ = window.with_webview(move |webview| unsafe {
        let Some(main) = MainThreadMarker::new() else {
            return;
        };
        let view = &*webview.inner().cast::<WKWebView>();
        let content = view.configuration().userContentController();
        content.removeAllUserScripts();
        content.removeAllScriptMessageHandlers();
        let handler = main.alloc::<LyssnaYtmMessageHandler>().set_ivars(bridge);
        let handler: objc2::rc::Retained<LyssnaYtmMessageHandler> = msg_send![super(handler), init];
        content.addScriptMessageHandler_name(
            ProtocolObject::from_ref(&*handler),
            ns_string!("lyssnaYtm"),
        );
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

#[cfg(target_os = "linux")]
use crate::providers::ytm::webkitgtk::attach as attach_platform_hooks;

/// Lower WebView2's memory target while hidden without calling `SetIsVisible(false)`,
/// which suspends Chromium's media pipeline and prevents YouTube Music from starting playback.
#[cfg(windows)]
fn set_memory_target(window: &WebviewWindow, low: bool) {
    let _ = window.with_webview(move |webview| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL, ICoreWebView2_19,
        };
        use windows::core::Interface;
        if let Ok(core) = webview.controller().CoreWebView2()
            && let Ok(core) = core.cast::<ICoreWebView2_19>()
        {
            let _ = core.SetMemoryUsageTargetLevel(if low {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
            } else {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
            });
        }
    });
}

#[cfg(windows)]
fn set_off_screen(hwnd: windows::Win32::Foundation::HWND, on: bool) {
    use windows::Win32::UI::WindowsAndMessaging::{
        GWL_EXSTYLE, GetWindowLongPtrW, HWND_BOTTOM, SW_HIDE, SWP_NOACTIVATE, SWP_NOSIZE,
        SWP_SHOWWINDOW, SetWindowLongPtrW, SetWindowPos, ShowWindow, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW,
    };
    let flags = (WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0) as isize;
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        if on {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style | flags);
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_BOTTOM),
                -32000,
                -32000,
                0,
                0,
                SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        } else {
            let _ = ShowWindow(hwnd, SW_HIDE);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style & !flags);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::posted_payload;

    #[test]
    fn reads_messages_with_escaped_quotes() {
        let message = r#"{"type":"ready","signedIn":true}"#;
        let params = serde_json::json!({
            "name": "__lyssnaYtmPost",
            "payload": message,
            "executionContextId": 3
        })
        .to_string();
        assert_eq!(posted_payload(&params).as_deref(), Some(message));
        let other = serde_json::json!({"name": "other", "payload": message}).to_string();
        assert_eq!(posted_payload(&other), None);
    }
}
