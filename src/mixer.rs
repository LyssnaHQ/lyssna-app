//! Windows remembers an app's mixer level by its executable path. YouTube
//! Music plays through WebView2's shared, versioned `msedgewebview2.exe`, whose
//! remembered level other apps share and a runtime update loses, so Lyssna
//! keeps that level itself.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use windows::Win32::{
    Foundation::{CloseHandle, RPC_E_CHANGED_MODE},
    Media::Audio::{
        AudioSessionStateExpired, DEVICE_STATE_ACTIVE, IAudioSessionControl, IAudioSessionControl2,
        IAudioSessionManager2, IAudioSessionNotification, IAudioSessionNotification_Impl,
        IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator, eRender,
    },
    System::{
        Com::{CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree},
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
            TH32CS_SNAPPROCESS,
        },
    },
};
use windows::core::{Interface, Ref, implement};

// New sessions are caught by notification at once; the poll notices level
// changes made in the mixer.
const POLL: Duration = Duration::from_secs(2);
const SAME_LEVEL: f32 = 0.005;

/// Restores the saved level on each new WebView2 audio session of this app and
/// saves any level the listener sets in the mixer.
pub fn keep_webview_level(
    load: impl Fn() -> Option<f32> + Send + 'static,
    save: impl Fn(f32) + Send + 'static,
) {
    let _ = std::thread::Builder::new()
        .name("mixer-level".into())
        .spawn(move || {
            let initialized = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            if initialized.is_err() && initialized != RPC_E_CHANGED_MODE {
                return;
            }
            let Ok(devices) = (unsafe {
                CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
            }) else {
                return;
            };
            let (created, wake) = std::sync::mpsc::channel();
            // Kept alive so their notifications keep arriving.
            let _managers = watch_new_sessions(&devices, created);
            let mut seen = HashMap::new();
            loop {
                let _ = sweep(&devices, &load, &save, &mut seen);
                if seen.is_empty() {
                    // No WebView2 audio session exists; OnSessionCreated wakes
                    // us instantaneously when one starts, avoiding 2s process snapshots.
                    if wake.recv().is_err() {
                        break;
                    }
                } else {
                    let _ = wake.recv_timeout(POLL);
                }
                while wake.try_recv().is_ok() {}
            }
        });
}

#[implement(IAudioSessionNotification)]
struct SessionCreated(std::sync::mpsc::Sender<()>);

impl IAudioSessionNotification_Impl for SessionCreated_Impl {
    fn OnSessionCreated(
        &self,
        _session: Ref<'_, IAudioSessionControl>,
    ) -> windows::core::Result<()> {
        let _ = self.0.send(());
        Ok(())
    }
}

/// A WebView2 session starts at Windows' remembered level, often full volume,
/// so it is caught as it is created rather than at the next poll.
fn watch_new_sessions(
    devices: &IMMDeviceEnumerator,
    created: std::sync::mpsc::Sender<()>,
) -> Vec<IAudioSessionManager2> {
    let mut managers = Vec::new();
    let notification: IAudioSessionNotification = SessionCreated(created).into();
    unsafe {
        let Ok(endpoints) = devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) else {
            return managers;
        };
        for index in 0..endpoints.GetCount().unwrap_or(0) {
            let Ok(manager) = endpoints
                .Item(index)
                .and_then(|endpoint| endpoint.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None))
            else {
                continue;
            };
            // Windows only sends notifications after a first enumeration.
            let _ = manager.GetSessionEnumerator();
            if manager.RegisterSessionNotification(&notification).is_ok() {
                managers.push(manager);
            }
        }
    }
    managers
}

fn sweep(
    devices: &IMMDeviceEnumerator,
    load: &impl Fn() -> Option<f32>,
    save: &impl Fn(f32),
    seen: &mut HashMap<String, f32>,
) -> windows::core::Result<()> {
    let children = descendants();
    if children.is_empty() {
        return Ok(());
    }
    let mut live = HashSet::new();
    unsafe {
        let endpoints = devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
        for index in 0..endpoints.GetCount()? {
            let Ok(manager) = endpoints
                .Item(index)?
                .Activate::<IAudioSessionManager2>(CLSCTX_ALL, None)
            else {
                continue;
            };
            let sessions = manager.GetSessionEnumerator()?;
            for index in 0..sessions.GetCount()? {
                let Ok(control) = sessions
                    .GetSession(index)
                    .and_then(|session| session.cast::<IAudioSessionControl2>())
                else {
                    continue;
                };
                // Sessions shared by several processes report no single owner.
                let Ok(pid) = control.GetProcessId() else {
                    continue;
                };
                if !children.contains(&pid) || control.GetState()? == AudioSessionStateExpired {
                    continue;
                }
                let raw = control.GetSessionInstanceIdentifier()?;
                let id = raw.to_string().unwrap_or_default();
                CoTaskMemFree(Some(raw.0 as _));
                let volume: ISimpleAudioVolume = control.cast()?;
                let level = volume.GetMasterVolume()?;
                live.insert(id.clone());
                match seen.get(&id) {
                    None => {
                        let target = load().unwrap_or(level).clamp(0.0, 1.0);
                        if (target - level).abs() > SAME_LEVEL {
                            volume.SetMasterVolume(target, std::ptr::null())?;
                        }
                        seen.insert(id, target);
                    }
                    Some(known) if (known - level).abs() > SAME_LEVEL => {
                        save(level);
                        seen.insert(id, level);
                    }
                    Some(_) => {}
                }
            }
        }
    }
    seen.retain(|id, _| live.contains(id));
    Ok(())
}

/// Every process started under this one, such as WebView2's audio process.
fn descendants() -> HashSet<u32> {
    let mut parents = Vec::new();
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return HashSet::new();
        };
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        if Process32FirstW(snapshot, &mut entry).is_ok() {
            loop {
                parents.push((entry.th32ProcessID, entry.th32ParentProcessID));
                if Process32NextW(snapshot, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snapshot);
    }
    let mut found = HashSet::new();
    let mut frontier = vec![std::process::id()];
    while let Some(parent) = frontier.pop() {
        for &(pid, ppid) in &parents {
            if ppid == parent && pid != parent && found.insert(pid) {
                frontier.push(pid);
            }
        }
    }
    found
}
