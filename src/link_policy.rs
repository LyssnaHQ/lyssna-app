//! Which addresses in comments may be opened, as Lyssna lists them.

use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use url::Url;

const FRESH_FOR: Duration = Duration::from_secs(10 * 60);
static LATEST: Mutex<Option<(LinkPolicy, Instant)>> = Mutex::new(None);

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct LinkPolicy {
    hosts: Vec<Host>,
}

/// A domain with everything under it, minus what forwards visitors elsewhere.
#[derive(Clone, Debug, Deserialize, Serialize)]
struct Host {
    domain: String,
    #[serde(default)]
    blocked_paths: Vec<String>,
    #[serde(default)]
    blocked_params: Vec<String>,
}

impl Default for LinkPolicy {
    fn default() -> Self {
        let host = |domain: &str, blocked: &[&str]| Host {
            domain: domain.into(),
            blocked_paths: blocked.iter().map(|path| (*path).into()).collect(),
            blocked_params: Vec::new(),
        };
        Self {
            hosts: vec![
                host("lyssna.org", &[]),
                host("open.spotify.com", &[]),
                host("genius.com", &[]),
                host("music.apple.com", &[]),
                host("youtube.com", &["/redirect"]),
            ],
        }
    }
}

impl LinkPolicy {
    pub fn allows(&self, url: &Url) -> bool {
        if !matches!(url.scheme(), "http" | "https")
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return false;
        }
        let Some(name) = url.host_str() else {
            return false;
        };
        let name = name.trim_end_matches('.').to_ascii_lowercase();
        let path = plain_path(url.path());
        let mut listed = false;
        for host in &self.hosts {
            if name != host.domain && !name.ends_with(&format!(".{}", host.domain)) {
                continue;
            }
            listed = true;
            let blocked = host.blocked_paths.iter().any(|blocked| {
                path.strip_prefix(blocked.as_str())
                    .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
            }) || url.query_pairs().any(|(key, value)| {
                host.blocked_params.iter().any(|p| *p == key) && forwards(&value)
            });
            if blocked {
                return false;
            }
        }
        listed
    }
}

/// The path in lower case, decoded and without doubled slashes.
fn plain_path(path: &str) -> String {
    let decoded = percent_encoding::percent_decode_str(path)
        .decode_utf8()
        .map_or_else(|_| path.to_owned(), |text| text.into_owned())
        .to_lowercase();
    let mut parts = Vec::new();
    for part in decoded.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            part => parts.push(part),
        }
    }
    format!("/{}", parts.join("/"))
}

fn forwards(value: &str) -> bool {
    let value = value.to_ascii_lowercase();
    ["http:", "https:", "//", "http%3a", "https%3a"]
        .iter()
        .any(|start| value.starts_with(start))
}

pub fn current() -> LinkPolicy {
    LATEST
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .as_ref()
        .map(|(policy, _)| policy.clone())
        .unwrap_or_default()
}

/// Lyssna's list, asked for again once it is a few minutes old.
pub fn refresh(client: &reqwest::blocking::Client, api: &str) -> Result<LinkPolicy> {
    let fresh = LATEST
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .as_ref()
        .filter(|(_, at)| at.elapsed() < FRESH_FOR)
        .map(|(policy, _)| policy.clone());
    if let Some(policy) = fresh {
        return Ok(policy);
    }
    let policy: LinkPolicy = client
        .get(format!("{api}/v1/link-policy"))
        .timeout(Duration::from_secs(8))
        .send()?
        .error_for_status()?
        .json()?;
    ensure!(
        policy.hosts.iter().all(|host| host.domain.contains('.')),
        "Lyssna sent an unusable link list"
    );
    *LATEST.lock().unwrap_or_else(|error| error.into_inner()) =
        Some((policy.clone(), Instant::now()));
    Ok(policy)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn allows(policy: &LinkPolicy, url: &str) -> bool {
        policy.allows(&Url::parse(url).unwrap())
    }

    #[test]
    fn links_open_only_on_listed_domains() {
        let policy = LinkPolicy::default();
        for url in [
            "https://genius.com/Artist-song-lyrics",
            "https://www.youtube.com/watch?v=abc",
            "https://open.spotify.com/track/abc",
            "https://music.apple.com/us/album/1",
        ] {
            assert!(allows(&policy, url), "{url}");
        }
        for url in [
            "https://genius.com.evil.example/",
            "https://evilgenius.com/",
            "https://user@genius.com/",
            "https://example.com/",
            "file:///C:/Windows/system32/calc.exe",
            "https://www.youtube.com/redirect?q=https://evil.example",
        ] {
            assert!(!allows(&policy, url), "{url}");
        }
    }

    #[test]
    fn lyssna_can_block_paths_and_parameters_that_forward() {
        let policy: LinkPolicy = serde_json::from_value(serde_json::json!({
            "version": "1",
            "hosts": [{
                "domain": "example.org",
                "blocked_paths": ["/out"],
                "blocked_params": ["next"],
            }],
        }))
        .unwrap();
        assert!(allows(&policy, "https://example.org/outside"));
        assert!(allows(&policy, "https://example.org/a?next=/home"));
        assert!(!allows(&policy, "https://example.org/OUT/there"));
        assert!(!allows(&policy, "https://example.org//%6fut"));
        assert!(!allows(
            &policy,
            "https://example.org/a?next=https://evil.example"
        ));
        assert!(!allows(
            &policy,
            "https://example.org/a?next=//evil.example"
        ));
        assert!(!allows(&policy, "https://genius.com/"));
    }
}
