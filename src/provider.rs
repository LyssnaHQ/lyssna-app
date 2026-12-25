//! Deployment configuration stays in the app's credential store.
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use url::Url;

use crate::credential::application as keyring;

const SERVICE: &str = "Lyssna/Lyrics";

#[derive(Serialize, Deserialize)]
struct Provider {
    host: String,
    share_access_token: bool,
}

fn validate_host(host: &str) -> Result<Url> {
    let url = Url::parse(host).map_err(|_| anyhow::anyhow!("Enter a valid HTTPS lyrics host"))?;
    ensure!(
        url.scheme() == "https"
            && url
                .domain()
                .is_some_and(|domain| domain.contains('.') && domain != "localhost")
            && url.username().is_empty()
            && url.password().is_none()
            && url.port_or_known_default() == Some(443)
            && url.query().is_none()
            && url.fragment().is_none()
            && url.path() == "/",
        "Lyrics host must be an HTTPS domain without a path, credentials, or custom port"
    );
    Ok(url)
}

pub fn configure(host: &str, allow_access_token: bool) -> Result<()> {
    let host = validate_host(host.trim())?;
    let configuration = Provider {
        host: host.as_str().to_owned(),
        share_access_token: allow_access_token,
    };
    keyring::Entry::new(SERVICE, "provider")?
        .set_password(&serde_json::to_string(&configuration)?)
        .map_err(|_| anyhow::anyhow!("Cannot store protected lyrics configuration"))
}

pub fn configured() -> bool {
    keyring::Entry::new(SERVICE, "provider")
        .and_then(|entry| entry.get_password())
        .is_ok_and(|saved| {
            serde_json::from_str::<Provider>(&saved)
                .is_ok_and(|provider| validate_host(&provider.host).is_ok())
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_rejects_plaintext_credentials_paths_and_redirect_parameters() {
        assert!(validate_host("https://lyrics.example.com").is_ok());
        for host in [
            "http://lyrics.example.com",
            "https://name:password@lyrics.example.com",
            "https://lyrics.example.com/path",
            "https://lyrics.example.com?redirect=somewhere",
            "https://127.0.0.1",
            "https://lyrics.example.com:444",
        ] {
            assert!(validate_host(host).is_err());
        }
    }
}
