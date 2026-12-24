//! Probes each service Lyssna talks to, so support can see which one fails
//! when one part of the app works and another does not.

use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, RecvTimeoutError},
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use reqwest::blocking::{Client, RequestBuilder, Response};
use serde::Serialize;

use crate::lyssna_account::{API, keyed};

const TIMEOUT: Duration = Duration::from_secs(4);
/// The account check can queue behind every other request waiting for a fresh
/// sign-in token, for minutes when the API hangs.
const CHECK_LIMIT: Duration = Duration::from_secs(5);
static ACCOUNT_CHECK_WAITING: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Health {
    Ok,
    Degraded,
    Down,
    Skipped,
}

#[derive(Debug, Serialize)]
pub struct Probe {
    pub id: &'static str,
    pub label: &'static str,
    pub health: Health,
    pub status: Option<u16>,
    pub latency_ms: Option<u64>,
    pub detail: String,
    /// The Lyssna API server that answered (its `Lyssna-Pop` header), such
    /// as `prague-cz-priv-100-api.lyssna.org`. Only the API probe sets it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pop: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Report {
    pub checked_at: u64,
    pub version: &'static str,
    pub os: &'static str,
    pub arch: &'static str,
    pub probes: Vec<Probe>,
}

type Check = fn(&Client, Probe) -> Probe;

const CHECKS: [(&str, &str, Check); 7] = [
    ("lyssna_api", "Lyssna API", lyssna_api),
    ("lyssna_key", "App key", lyssna_key),
    ("lyssna_account", "Lyssna account", lyssna_account),
    ("website", "lyssna.org", website),
    ("updates", "Update server", updates),
    ("spotify", "Spotify servers", spotify),
    ("lyrics_provider", "Lyrics provider", lyrics_provider),
];

pub fn run(client: &Client) -> Report {
    let mut probes = run_checks(client, &CHECKS, CHECK_LIMIT);
    probes.extend(web_api_cooldown());
    Report {
        checked_at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|time| time.as_millis() as u64)
            .unwrap_or_default(),
        version: env!("CARGO_PKG_VERSION"),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        probes,
    }
}

/// Reports a check that outlasts `limit` as timed out and leaves it behind.
fn run_checks(
    client: &Client,
    checks: &[(&'static str, &'static str, Check)],
    limit: Duration,
) -> Vec<Probe> {
    let started = Instant::now();
    let waiting: Vec<_> = checks
        .iter()
        .map(|&(id, label, check)| {
            let (sender, receiver) = mpsc::channel();
            let client = client.clone();
            thread::spawn(move || {
                let _ = sender.send(check(&client, probe(id, label)));
            });
            (id, label, receiver)
        })
        .collect();
    waiting
        .into_iter()
        .map(|(id, label, receiver)| {
            receiver
                .recv_timeout(limit.saturating_sub(started.elapsed()))
                .unwrap_or_else(|error| Probe {
                    health: Health::Down,
                    detail: match error {
                        RecvTimeoutError::Timeout => "Timed out",
                        RecvTimeoutError::Disconnected => "The check crashed",
                    }
                    .into(),
                    ..probe(id, label)
                })
        })
        .collect()
}

pub fn ping(client: &Client) -> Probe {
    let (id, label, check) = CHECKS[0];
    check(client, probe(id, label))
}

fn probe(id: &'static str, label: &'static str) -> Probe {
    Probe {
        id,
        label,
        health: Health::Skipped,
        status: None,
        latency_ms: None,
        detail: String::new(),
        pop: None,
    }
}

/// Sends the request and fills in status and timing. Network errors are
/// reported without their URL: the lyrics provider's host stays private.
fn send(mut probe: Probe, request: RequestBuilder) -> (Probe, Option<Response>) {
    let started = Instant::now();
    let result = request.timeout(TIMEOUT).send();
    probe.latency_ms = Some(started.elapsed().as_millis() as u64);
    match result {
        Ok(response) => {
            probe.status = Some(response.status().as_u16());
            (probe, Some(response))
        }
        Err(error) => {
            probe.health = Health::Down;
            probe.detail = describe(&error.without_url());
            (probe, None)
        }
    }
}

fn describe(error: &reqwest::Error) -> String {
    let kind = if error.is_timeout() {
        "Timed out"
    } else if error.is_connect() {
        "Could not connect"
    } else if error.is_request() {
        "Request failed"
    } else {
        "Network error"
    };
    let mut chain = Vec::new();
    let mut source = std::error::Error::source(error);
    while let Some(cause) = source {
        let text = cause.to_string();
        if !chain.contains(&text) {
            chain.push(text);
        }
        source = cause.source();
    }
    if chain.is_empty() {
        kind.to_owned()
    } else {
        format!("{kind}: {}", chain.join(": "))
    }
}

fn snippet(response: Response) -> String {
    let text = response.text().unwrap_or_default();
    let text = text.trim();
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(text) {
        let error = value.get("error").unwrap_or(&value);
        let pick = |key: &str| error.get(key).and_then(|v| v.as_str()).map(str::to_owned);
        if let Some(message) = pick("message").or_else(|| pick("msg")) {
            return match pick("code") {
                Some(code) => format!("{message} ({code})"),
                None => message,
            };
        }
    }
    text.chars().take(160).collect()
}

fn by_status(mut probe: Probe, response: Response, ok: &str) -> Probe {
    let status = response.status();
    if status.is_success() || status.is_redirection() {
        probe.health = Health::Ok;
        probe.detail = ok.into();
    } else if status.as_u16() == 429 {
        probe.health = Health::Degraded;
        let retry = response
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.trim().parse::<u64>().ok());
        probe.detail = rate_limited(retry);
    } else {
        probe.health = if status.is_server_error() {
            Health::Down
        } else {
            Health::Degraded
        };
        let body = snippet(response);
        probe.detail = if body.is_empty() {
            format!("HTTP {}", status.as_u16())
        } else {
            body
        };
    }
    probe
}

fn rate_limited(retry_after: Option<u64>) -> String {
    match retry_after {
        Some(0) | None => "Rate limited".into(),
        Some(seconds) if seconds < 90 => format!("Rate limited; retry in {seconds} s"),
        Some(seconds) => format!("Rate limited; retry in {} min", seconds.div_ceil(60)),
    }
}

fn lyssna_api(client: &Client, probe: Probe) -> Probe {
    let (mut probe, response) = send(probe, client.get(format!("{API}/health")));
    probe.pop = response
        .as_ref()
        .and_then(|response| response.headers().get("lyssna-pop"))
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    match response {
        Some(response) if response.status().as_u16() == 503 => Probe {
            health: Health::Degraded,
            detail: "Reachable, but its database is down".into(),
            ..probe
        },
        Some(response) => by_status(probe, response, "Healthy"),
        None => probe,
    }
}

fn lyssna_key(client: &Client, probe: Probe) -> Probe {
    let (probe, response) = send(probe, keyed(client.get(format!("{API}/v1/stats"))));
    match response {
        Some(response) => by_status(probe, response, "Accepted"),
        None => probe,
    }
}

fn lyssna_account(client: &Client, mut probe: Probe) -> Probe {
    if !crate::lyssna_account::signed_in() {
        probe.detail = "Not signed in".into();
        return probe;
    }
    if ACCOUNT_CHECK_WAITING.swap(true, Ordering::AcqRel) {
        probe.health = Health::Down;
        probe.detail = "Timed out".into();
        return probe;
    }
    let started = Instant::now();
    let result = crate::lyssna_account::account(client);
    ACCOUNT_CHECK_WAITING.store(false, Ordering::Release);
    probe.latency_ms = Some(started.elapsed().as_millis() as u64);
    match result {
        Ok(Some(account)) => {
            probe.health = Health::Ok;
            probe.detail = format!("Signed in as {}", account.username);
        }
        Ok(None) => {
            probe.health = Health::Degraded;
            probe.detail = "Session expired; sign in again".into();
        }
        Err(error) => {
            probe.health = Health::Down;
            probe.detail = error
                .chain()
                .find_map(|cause| cause.downcast_ref::<reqwest::Error>())
                .map_or_else(|| format!("{error:#}"), describe);
        }
    }
    probe
}

fn website(client: &Client, probe: Probe) -> Probe {
    let (probe, response) = send(probe, client.get("https://lyssna.org/"));
    match response {
        Some(response) => by_status(probe, response, "Reachable"),
        None => probe,
    }
}

fn updates(client: &Client, probe: Probe) -> Probe {
    let (probe, response) = send(
        probe,
        client.get(format!(
            "{}/{}",
            crate::updater::BASE_URL,
            crate::updater::CHANNEL
        )),
    );
    match response {
        Some(response) => by_status(probe, response, "Reachable"),
        None => probe,
    }
}

fn spotify(client: &Client, probe: Probe) -> Probe {
    // How the player finds Spotify's servers when it signs in and plays.
    let (probe, response) = send(
        probe,
        client.get("https://apresolve.spotify.com/?type=accesspoint&type=spclient"),
    );
    let mut probe = match response {
        Some(response) => by_status(probe, response, "Reachable"),
        None => probe,
    };
    if probe.health == Health::Ok && librespot_playback::player::keys_throttled() {
        probe.health = Health::Degraded;
        probe.detail = "Rate limited by Spotify: songs unlock slowly after many quick skips".into();
    }
    probe
}

/// Only the developer sign-in uses Spotify's Web API, so its row appears
/// only while that API has this app waiting.
fn web_api_cooldown() -> Option<Probe> {
    let cooldown = crate::api_backoff::longest_remaining();
    (cooldown > 0).then(|| Probe {
        health: Health::Degraded,
        detail: format!(
            "{}. Playback still works",
            rate_limited(Some(cooldown)).replace("Rate limited", "Rate limited by Spotify")
        ),
        ..probe("spotify_web_api", "Spotify Web API")
    })
}

fn lyrics_provider(client: &Client, probe: Probe) -> Probe {
    let Some(url) = crate::provider::reachability_url() else {
        return Probe {
            detail: "Not configured".into(),
            ..probe
        };
    };
    let (mut probe, response) = send(probe, client.get(url));
    if let Some(response) = response {
        if response.status().is_server_error() {
            probe.health = Health::Down;
            probe.detail = format!("HTTP {}", response.status().as_u16());
        } else {
            probe.health = Health::Ok;
            probe.detail = "Reachable".into();
        }
    }
    probe
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn check_ids_are_unique() {
        let mut ids: Vec<_> = CHECKS.iter().map(|(id, ..)| *id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), CHECKS.len());
    }

    #[test]
    fn a_stuck_check_never_holds_up_the_report() {
        fn stuck(_: &Client, probe: Probe) -> Probe {
            thread::sleep(Duration::from_secs(5));
            probe
        }
        fn quick(_: &Client, probe: Probe) -> Probe {
            Probe {
                health: Health::Ok,
                ..probe
            }
        }
        let started = Instant::now();
        let probes = run_checks(
            &Client::new(),
            &[("stuck", "Stuck", stuck), ("quick", "Quick", quick)],
            Duration::from_millis(500),
        );
        assert!(started.elapsed() < Duration::from_secs(4));
        assert_eq!(probes[0].health, Health::Down);
        assert_eq!(probes[0].detail, "Timed out");
        assert_eq!(probes[1].health, Health::Ok);
    }

    #[test]
    fn rate_limit_says_when_to_retry() {
        assert_eq!(rate_limited(None), "Rate limited");
        assert_eq!(rate_limited(Some(30)), "Rate limited; retry in 30 s");
        assert_eq!(rate_limited(Some(3601)), "Rate limited; retry in 61 min");
    }

    #[test]
    fn health_serializes_in_snake_case() {
        assert_eq!(
            serde_json::to_string(&Health::Degraded).unwrap(),
            "\"degraded\""
        );
    }
}
