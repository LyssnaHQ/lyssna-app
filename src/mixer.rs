//! Windows remembers an app's mixer level by its executable path. YouTube
//! Music plays through WebView2's shared, versioned `msedgewebview2.exe`, whose
//! remembered level other apps share and a runtime update loses, so Lyssna
//! keeps that level itself.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use windows::Win32::{
    Foundation::{CloseHandle, RPC_E_CHANGED_MODE},
    Media::Audio::{
        AudioSessionStateExpired, DEVICE_STATE_ACTIVE, IAudioSessionControl2,
        IAudioSessionManager2, IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator,
        eRender,
    },
    System::{
        Com::{CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree},
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
            TH32CS_SNAPPROCESS,
        },
    },
};
use windows::core::Interface;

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
            let mut seen = HashMap::new();
            loop {
                let _ = sweep(&load, &save, &mut seen);
                std::thread::sleep(POLL);
            }
        });
}

fn sweep(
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
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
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
