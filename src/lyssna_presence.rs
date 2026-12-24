//! Tells Lyssna this copy of the app is open, for the online count on its
//! website. Only the install id every Lyssna request already carries is sent.

use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, SystemTime},
};

use reqwest::{StatusCode, blocking::Response, header::RETRY_AFTER};

use crate::lyssna_account::{API, keyed};

const MINUTE: Duration = Duration::from_secs(60);
const HOUR: Duration = Duration::from_secs(3600);

static ONLINE: AtomicBool = AtomicBool::new(false);

pub fn start() {
    let _ = thread::Builder::new()
        .name("lyssna-presence".into())
        .spawn(|| {
            let mut failures = 0;
            while let Some(wait) = hello(&mut failures) {
                // Wall-clock time, so a computer that slept says hello on waking.
                let from = SystemTime::now();
                while from.elapsed().is_ok_and(|passed| passed < wait) {
                    thread::sleep(MINUTE.min(wait));
                }
            }
        });
}

/// Takes this copy off the count, holding up the exit for a second at most.
pub fn leave() {
    if !ONLINE.swap(false, Ordering::Relaxed) {
        return;
    }
    let (done, finished) = mpsc::channel();
    thread::spawn(move || {
        if let Ok(client) = crate::auth::http_client() {
            let _ = keyed(client.delete(format!("{API}/v1/presence")))
                .timeout(Duration::from_secs(1))
                .send();
        }
        let _ = done.send(());
    });
    let _ = finished.recv_timeout(Duration::from_secs(1));
}

/// How long until the next hello, or `None` when Lyssna does not want one.
fn hello(failures: &mut u32) -> Option<Duration> {
    let response = crate::auth::http_client()
        .ok()
        .and_then(|client| keyed(client.post(format!("{API}/v1/presence"))).send().ok());
    let (status, timeout, retry_after) = match &response {
        Some(response) => (
            Some(response.status()),
            seconds(response, "Lyssna-Presence"),
            seconds(response, RETRY_AFTER.as_str()),
        ),
        None => (None, None, None),
    };
    if status == Some(StatusCode::UNAUTHORIZED)
        && response
            .and_then(|response| response.json::<serde_json::Value>().ok())
            .is_some_and(|body| body["error"] == "install_required")
    {
        crate::lyssna_install::forget();
    }
    if status.is_some_and(|status| status.is_success()) {
        ONLINE.store(true, Ordering::Relaxed);
    }
    next(status, timeout, retry_after, failures)
}

fn seconds(response: &Response, name: &str) -> Option<Duration> {
    let value = response.headers().get(name)?.to_str().ok()?;
    value.trim().parse().ok().map(Duration::from_secs)
}

fn next(
    status: Option<StatusCode>,
    timeout: Option<Duration>,
    retry_after: Option<Duration>,
    failures: &mut u32,
) -> Option<Duration> {
    if status.is_some_and(|status| status.is_success()) {
        *failures = 0;
        // An answer without a timeout means this project is not counted.
        return timeout.map(|timeout| timeout.clamp(5 * MINUTE, 24 * HOUR) - MINUTE);
    }
    let again = status.is_none_or(|status| {
        status.is_server_error()
            || status == StatusCode::TOO_MANY_REQUESTS
            || status == StatusCode::UNAUTHORIZED
    });
    if !again {
        return None;
    }
    let wait = (MINUTE * 2u32.pow((*failures).min(6))).min(HOUR);
    *failures += 1;
    Some(wait.max(retry_after.unwrap_or_default().min(24 * HOUR)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_hello_again_a_minute_before_the_timeout() {
        let mut failures = 3;
        let ok = Some(StatusCode::OK);
        assert_eq!(
            next(ok, Some(HOUR), None, &mut failures),
            Some(HOUR - MINUTE)
        );
        assert_eq!(failures, 0);
        assert_eq!(
            next(ok, Some(Duration::ZERO), None, &mut failures),
            Some(4 * MINUTE)
        );
        assert_eq!(next(ok, None, None, &mut failures), None);
    }

    #[test]
    fn retries_slow_down_and_refusals_stop() {
        let mut failures = 0;
        assert_eq!(next(None, None, None, &mut failures), Some(MINUTE));
        assert_eq!(next(None, None, None, &mut failures), Some(2 * MINUTE));
        let busy = Some(StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(
            next(busy, None, Some(10 * MINUTE), &mut failures),
            Some(10 * MINUTE)
        );
        for _ in 0..100 {
            next(None, None, None, &mut failures);
        }
        assert_eq!(next(None, None, None, &mut failures), Some(HOUR));
        let refused = Some(StatusCode::FORBIDDEN);
        assert_eq!(next(refused, None, None, &mut failures), None);
    }
}
