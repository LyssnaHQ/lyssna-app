//! Debug-only live verification harness for Issue #1 (the hidden YTM WebView spike).
//! Run with: `cargo run -- --ytm-spike` (or `--ytm-spike --hidden` to verify persisted cookies).

#![cfg(all(feature = "desktop", debug_assertions))]

use std::{
    io::{self, BufRead, Write},
    sync::Arc,
    thread,
    time::{Duration, Instant},
};

use anyhow::Result;
use serde_json::json;

use crate::providers::ytm::{YtmBridge, YtmBridgeEvent, webview::YtmWebView};

pub fn run(start_hidden: bool) -> Result<()> {
    let bridge = YtmBridge::new();
    let bridge_for_setup = bridge.clone();
    let mut context = tauri::generate_context!();
    if let Some(main) = context
        .config_mut()
        .app
        .windows
        .iter_mut()
        .find(|window| window.label == "main")
    {
        main.create = false;
    }

    tauri::Builder::default()
        .setup(move |app| {
            let handle = app.handle().clone();
            let webview = Arc::new(YtmWebView::new(handle.clone(), bridge_for_setup.clone()));
            webview.ensure_started(!start_hidden)?;

            // Print live events from the YTM WebView.
            let rx = bridge_for_setup.subscribe();
            thread::spawn(move || {
                let mut last_progress_log = Instant::now() - Duration::from_secs(10);
                while let Ok(event) = rx.recv() {
                    match event {
                        YtmBridgeEvent::Ready { signed_in } => {
                            println!("[ytm-spike] READY signed_in={signed_in}");
                        }
                        YtmBridgeEvent::AuthChanged { signed_in } => {
                            println!("[ytm-spike] AUTH_CHANGED signed_in={signed_in}");
                        }
                        YtmBridgeEvent::PlaybackChanged { state, progress_ms } => {
                            println!("[ytm-spike] PLAYBACK state={state:?} progress_ms={progress_ms}");
                        }
                        YtmBridgeEvent::Progress { progress_ms } => {
                            if last_progress_log.elapsed() >= Duration::from_secs(2) {
                                last_progress_log = Instant::now();
                                println!("[ytm-spike] PROGRESS progress_ms={progress_ms}");
                            }
                        }
                        YtmBridgeEvent::VideoChanged(details) => {
                            println!(
                                "[ytm-spike] VIDEO id={} title={:?} author={:?} album={:?} len={}s full={}",
                                details.video_id,
                                details.title,
                                details.author,
                                details.album.as_ref().map(|a| a.text.as_str()),
                                details.length_seconds,
                                details.has_full_metadata
                            );
                        }
                        YtmBridgeEvent::StoreChanged {
                            queue,
                            like_status,
                            volume,
                            muted,
                            ad_playing,
                            ..
                        } => {
                            println!(
                                "[ytm-spike] STORE queue_len={} selected={:?} repeat={:?} shuffle={} like={:?} vol={} muted={} ad={}",
                                queue.items.len(),
                                queue.selected_index,
                                queue.repeat_mode,
                                queue.shuffle_enabled,
                                like_status,
                                volume,
                                muted,
                                ad_playing
                            );
                        }
                        YtmBridgeEvent::Signal { signal, message } => {
                            println!("[ytm-spike] SIGNAL {signal:?} {message:?}");
                        }
                        YtmBridgeEvent::AudioMeters { .. } | YtmBridgeEvent::AdFrame(_) => {}
                        YtmBridgeEvent::AdChanged(ad) => {
                            println!("[ytm-spike] AD {ad:?}");
                        }
                        YtmBridgeEvent::Disconnected => {
                            println!("[ytm-spike] DISCONNECTED");
                        }
                    }
                }
            });

            // Interactive stdin command loop for testing transport & InnerTube live.
            let wv = webview.clone();
            let br = bridge_for_setup.clone();
            thread::spawn(move || {
                println!(
                    "[ytm-spike] Commands: hide | show | profile | search <q> | play | pause | next | prev | seek <sec> | vol <0-100> | like | nav <videoId> | lyrics | quit"
                );
                let stdin = io::stdin();
                for line in stdin.lock().lines().map_while(Result::ok) {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let (cmd, rest) = trimmed.split_once(' ').unwrap_or((trimmed, ""));
                    match cmd {
                        "hide" => {
                            wv.hide();
                            println!("[ytm-spike] Hidden.");
                        }
                        "show" => {
                            let _ = wv.show_login();
                            println!("[ytm-spike] Shown.");
                        }
                        "profile" => match br.rpc("getAccountProfile", json!({}), Duration::from_secs(15)) {
                            Ok(val) => println!("[ytm-spike] PROFILE: {val}"),
                            Err(err) => println!("[ytm-spike] PROFILE ERR: {err:#}"),
                        },
                        "search" => match br.innertube("/youtubei/v1/search", json!({ "query": rest })) {
                            Ok(val) => {
                                let preview = val.to_string();
                                println!("[ytm-spike] SEARCH ({} bytes): {}", preview.len(), &preview[..preview.len().min(400)]);
                            }
                            Err(err) => println!("[ytm-spike] SEARCH ERR: {err:#}"),
                        },
                        "play" => { let _ = br.send_command("play", vec![]); }
                        "pause" => { let _ = br.send_command("pause", vec![]); }
                        "next" => { let _ = br.send_command("next", vec![]); }
                        "prev" => { let _ = br.send_command("previous", vec![]); }
                        "like" => { let _ = br.send_command("toggleLike", vec![]); }
                        "seek" => {
                            if let Ok(sec) = rest.parse::<f64>() {
                                let _ = br.send_command("seekTo", vec![json!(sec)]);
                            }
                        }
                        "vol" => {
                            if let Ok(vol) = rest.parse::<u8>() {
                                let _ = br.send_command("setVolume", vec![json!(vol)]);
                            }
                        }
                        "nav" => {
                            if !rest.is_empty() {
                                let _ = br.send_command(
                                    "navigate",
                                    vec![json!({ "watchEndpoint": { "videoId": rest.trim() } })],
                                );
                            }
                        }
                        "lyrics" => match br.rpc("getTimedLyrics", json!({}), Duration::from_secs(15)) {
                            Ok(val) => {
                                let preview = val.to_string();
                                println!("[ytm-spike] LYRICS ({} bytes): {}", preview.len(), &preview[..preview.len().min(400)]);
                            }
                            Err(err) => println!("[ytm-spike] LYRICS ERR: {err:#}"),
                        },
                        "quit" => {
                            wv.shutdown();
                            handle.exit(0);
                            break;
                        }
                        _ => println!("[ytm-spike] Unknown command: {cmd}"),
                    }
                    let _ = io::stdout().flush();
                }
            });

            Ok(())
        })
        .run(context)?;
    Ok(())
}
