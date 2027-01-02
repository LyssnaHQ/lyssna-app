//! Sign-in to the user's Lyssna account (lyrics submissions, reviews and
//! notifications). The browser signs in on lyssna.org and hands a one-time
//! code back to a loopback listener; the code is exchanged with a PKCE
//! verifier for an access and refresh token pair kept in the credential store.

use std::{
    collections::BTreeMap,
    io::{BufRead, BufReader},
    net::TcpListener,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use anyhow::{Context, Result, anyhow, bail, ensure};
use reqwest::{
    StatusCode,
    blocking::{Client, RequestBuilder, Response},
};
use serde::{Deserialize, Serialize};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use url::Url;

use crate::auth::{challenge, random_string, read_target, reply};
use crate::credential::application::{Entry, Error as CredentialError};
use crate::model::Track;

pub const API: &str = "https://api.lyssna.org";
const WEB: &str = "https://lyssna.org";
const CALLBACK_PATH: &str = "/cb";

// The desktop app's project on api.lyssna.org. Builds can point at another project with
// LYSSNA_CLIENT_ID and LYSSNA_KEY. The key is publishable, not a secret: it names the project
// and anyone can read it out of the app. Requests also carry this copy's install id.
pub const CLIENT_ID: &str = match option_env!("LYSSNA_CLIENT_ID") {
    Some(id) => id,
    None => "01a1f5b3-3428-7ce0-918c-894bd775c2bd",
};
pub const PUBLISHABLE_KEY: &str = match option_env!("LYSSNA_KEY") {
    Some(key) => key,
    None => "lk_pub_4qv4iYxKjDz6pp0vDQOWJ4cAi6JM3LMb",
};

/// Adds the project's publishable key, and this copy's install id, to a request for
/// api.lyssna.org. The first call on a new install registers it.
pub(crate) fn keyed(request: RequestBuilder) -> RequestBuilder {
    let request = with_key(request, PUBLISHABLE_KEY);
    match crate::lyssna_install::header(API, PUBLISHABLE_KEY) {
        Some(install) => request.header("Lyssna-Install", install),
        None => request,
    }
}

fn with_key(request: RequestBuilder, key: &str) -> RequestBuilder {
    if key.is_empty() {
        request
    } else {
        request.header("Lyssna-Key", key)
    }
}
const CREDENTIAL_SERVICE: &str = "Lyssna/Account";
const CREDENTIAL_USER: &str = "tokens";

#[derive(Clone, Serialize, Deserialize)]
struct Tokens {
    access_token: String,
    access_expires_at: i64,
    refresh_token: String,
    refresh_expires_at: i64,
}

#[derive(Deserialize)]
struct TokenPair {
    access_token: String,
    access_expires_at: String,
    refresh_token: String,
    refresh_expires_at: String,
}

impl TryFrom<TokenPair> for Tokens {
    type Error = anyhow::Error;
    fn try_from(pair: TokenPair) -> Result<Self> {
        let unix = |text: &str| -> Result<i64> {
            Ok(OffsetDateTime::parse(text, &Rfc3339)
                .context("Lyssna sent an unreadable token expiry")?
                .unix_timestamp())
        };
        Ok(Self {
            access_expires_at: unix(&pair.access_expires_at)?,
            refresh_expires_at: unix(&pair.refresh_expires_at)?,
            access_token: pair.access_token,
            refresh_token: pair.refresh_token,
        })
    }
}

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
pub struct Account {
    pub id: String,
    pub username: String,
    pub role: String,
    pub reputation: i64,
    pub tier_name: String,
    /// The reputation tier's number; 3 is Trusted.
    #[serde(default)]
    pub tier: i64,
    pub email_verified: bool,
    /// The account signs in with Discord.
    #[serde(default)]
    pub discord: bool,
    #[serde(default)]
    pub avatar_url: Option<String>,
}

#[derive(Deserialize)]
struct MeResponse {
    user: MeUser,
    tier: MeTier,
}
#[derive(Deserialize)]
struct MeUser {
    id: String,
    username: String,
    role: String,
    reputation: i64,
    #[serde(default)]
    tier: i64,
    email_verified: bool,
    #[serde(default)]
    identities: Vec<String>,
    #[serde(default)]
    avatar_url: Option<String>,
}
#[derive(Deserialize)]
struct MeTier {
    name: String,
}

#[derive(Deserialize)]
struct ApiError {
    #[serde(default)]
    error: Option<String>,
    message: Option<String>,
}

struct TokenCache {
    loaded: bool,
    value: Option<Tokens>,
}

// Refresh tokens rotate on use, so two refreshes racing would sign the user out.
static TOKENS: Mutex<TokenCache> = Mutex::new(TokenCache {
    loaded: false,
    value: None,
});

fn now() -> i64 {
    OffsetDateTime::now_utc().unix_timestamp()
}

fn entry() -> Result<Entry> {
    Entry::new(CREDENTIAL_SERVICE, CREDENTIAL_USER).context("Credential store unavailable")
}

fn load_cached(cache: &mut TokenCache) -> Result<Option<Tokens>> {
    if cache.loaded {
        return Ok(cache.value.clone());
    }
    let found = match entry()?.get_password() {
        Ok(text) => serde_json::from_str(&text).ok(),
        Err(CredentialError::NoEntry) => None,
        Err(error) => return Err(anyhow::anyhow!("Cannot read saved Lyssna sign-in: {error}")),
    };
    cache.value = found.clone();
    cache.loaded = true;
    Ok(found)
}

fn save_cached(cache: &mut TokenCache, tokens: &Tokens) -> Result<()> {
    entry()?
        .set_password(&serde_json::to_string(tokens)?)
        .context("Cannot save Lyssna sign-in")?;
    cache.value = Some(tokens.clone());
    cache.loaded = true;
    Ok(())
}

fn forget_cached(cache: &mut TokenCache) -> Result<()> {
    match entry()?.delete_credential() {
        Ok(()) | Err(CredentialError::NoEntry) => {
            cache.value = None;
            cache.loaded = true;
            Ok(())
        }
        Err(error) => Err(anyhow::anyhow!(
            "Cannot remove saved Lyssna sign-in: {error}"
        )),
    }
}

/// An error answer from the API, read once so callers can look at its code first.
struct Rejection {
    status: StatusCode,
    retry_after: Option<String>,
    code: Option<String>,
    message: Option<String>,
}

fn rejection(response: Response) -> Rejection {
    let status = response.status();
    let retry_after = response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let body = response.json::<ApiError>().unwrap_or(ApiError {
        error: None,
        message: None,
    });
    if body.error.as_deref() == Some("install_required") {
        // the API no longer knows this install: register a new one on the next request
        crate::lyssna_install::forget();
    }
    Rejection {
        status,
        retry_after,
        code: body.error,
        message: body.message,
    }
}

/// Plain wording for the errors every route can answer with.
fn friendly(status: StatusCode, code: Option<&str>, retry_after: Option<&str>) -> Option<String> {
    if status == StatusCode::TOO_MANY_REQUESTS {
        return Some(match wait_text(retry_after) {
            Some(wait) => format!("Lyssna is busy. Try again in {wait}"),
            None => "Lyssna is busy. Try again in a moment".to_owned(),
        });
    }
    let text = match code? {
        "token_app_mismatch" => "This sign-in belongs to another app. Sign in again from Settings",
        "insufficient_scope" => "This sign-in cannot do that. Sign in again from Settings",
        "app_suspended" => "Lyssna has paused this app. Try again later",
        "blocked" => "Lyssna has blocked requests from your network",
        "invalid_key" => "This copy of Lyssna has an invalid API key. Update the app",
        "install_required" => "Lyssna needs to register this copy again. Try once more",
        _ => return None,
    };
    Some(text.to_owned())
}

impl Rejection {
    fn friendly(&self) -> Option<String> {
        friendly(
            self.status,
            self.code.as_deref(),
            self.retry_after.as_deref(),
        )
    }
    fn into_error(self) -> anyhow::Error {
        match (self.friendly(), self.message) {
            (Some(text), _) => anyhow::anyhow!("{text}"),
            (None, Some(message)) => anyhow::anyhow!("{message}"),
            (None, None) => anyhow::anyhow!("Lyssna answered {}", self.status),
        }
    }
}

fn accepted(answer: Answer) -> Result<Response> {
    answer.map_err(Rejection::into_error)
}

fn request_tokens(client: &Client, body: &serde_json::Value) -> Result<Tokens> {
    accepted(exchange(client, None, || {
        client.post(format!("{API}/v1/auth/token")).json(body)
    })?)?
    .json::<TokenPair>()?
    .try_into()
}

fn sign_in_url(client_id: &str, redirect_uri: &str, verifier: &str, state: &str) -> Result<Url> {
    let mut url = Url::parse(&format!("{WEB}/authorize"))?;
    url.query_pairs_mut().extend_pairs([
        ("client_id", client_id),
        ("redirect_uri", redirect_uri),
        ("state", state),
        ("code_challenge", &challenge(verifier)),
        ("code_challenge_method", "S256"),
    ]);
    Ok(url)
}

fn register_url(sign_in: &Url) -> Result<Url> {
    let back = &sign_in[url::Position::BeforePath..];
    Ok(Url::parse_with_params(
        &format!("{WEB}/register"),
        [("return", back)],
    )?)
}

/// The code from a loopback callback, after checking its path and state.
fn callback_code(target: &str, state: &str) -> Result<String> {
    let url = Url::parse(&format!("http://127.0.0.1{target}"))?;
    ensure!(url.path() == CALLBACK_PATH, "Unexpected callback path");
    let field = |name: &str| -> Result<Option<String>> {
        let values: Vec<_> = url.query_pairs().filter(|(key, _)| key == name).collect();
        ensure!(values.len() <= 1, "Duplicate callback parameter");
        Ok(values.first().map(|(_, value)| value.to_string()))
    };
    ensure!(
        field("state")?.as_deref() == Some(state),
        "Sign-in state did not match"
    );
    let code = field("code")?.context("Lyssna did not return a sign-in code")?;
    ensure!(!code.is_empty(), "Lyssna returned an empty sign-in code");
    Ok(code)
}

fn wait_for_code(listener: &TcpListener, state: &str, cancelled: &AtomicBool) -> Result<String> {
    listener.set_nonblocking(true)?;
    let deadline = Instant::now() + Duration::from_secs(300);
    while Instant::now() < deadline {
        ensure!(!cancelled.load(Ordering::Relaxed), "Sign-in cancelled");
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let Ok(target) = read_target(&mut stream) else {
                    reply(&mut stream, "400 Bad Request", "Invalid callback request.");
                    continue;
                };
                match callback_code(&target, state) {
                    Ok(code) => {
                        reply(
                            &mut stream,
                            "200 OK",
                            "Signed in. Return to Lyssna to finish.",
                        );
                        return Ok(code);
                    }
                    // A stray local request must not end the real sign-in.
                    Err(_) => reply(&mut stream, "400 Bad Request", "Sign-in callback rejected."),
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(50))
            }
            Err(error) => return Err(error.into()),
        }
    }
    bail!("Lyssna sign-in timed out after five minutes. Start it again from Settings.")
}

/// With `register`, the browser opens on creating an account and carries on to
/// signing the app in.
pub fn sign_in(client: &Client, cancelled: &AtomicBool, register: bool) -> Result<Account> {
    ensure!(
        !CLIENT_ID.is_empty(),
        "This build of Lyssna cannot sign in yet. Update the app"
    );
    let verifier = random_string()?;
    let state = random_string()?;
    let listener = TcpListener::bind("127.0.0.1:0").context("Cannot open a local sign-in port")?;
    let redirect_uri = format!(
        "http://127.0.0.1:{}{CALLBACK_PATH}",
        listener.local_addr()?.port()
    );
    let mut url = sign_in_url(CLIENT_ID, &redirect_uri, &verifier, &state)?;
    if register {
        url = register_url(&url)?;
    }
    webbrowser::open(url.as_str()).context("Cannot open the browser to sign in to Lyssna")?;
    let code = wait_for_code(&listener, &state, cancelled)?;
    let tokens = request_tokens(
        client,
        &serde_json::json!({
            "grant_type": "authorization_code",
            "client_id": CLIENT_ID,
            "code": code,
            "code_verifier": verifier,
            "redirect_uri": redirect_uri,
        }),
    )?;
    {
        let mut cache = TOKENS.lock().unwrap_or_else(|error| error.into_inner());
        save_cached(&mut cache, &tokens)?;
    }
    account(client)?.context("Lyssna did not accept the new sign-in")
}

/// A usable access token, refreshing it first when it is about to expire.
/// `None` when signed out or the saved sign-in is no longer accepted.
fn access_token(client: &Client) -> Result<Option<String>> {
    let mut cache = TOKENS.lock().unwrap_or_else(|error| error.into_inner());
    let Some(tokens) = load_cached(&mut cache)? else {
        return Ok(None);
    };
    if tokens.access_expires_at - now() > 60 {
        return Ok(Some(tokens.access_token));
    }
    refresh(client, &mut cache, tokens)
}

/// A token to use in place of `refused`, which the API no longer takes.
fn renewed_token(client: &Client, refused: &str) -> Result<Option<String>> {
    let mut cache = TOKENS.lock().unwrap_or_else(|error| error.into_inner());
    let Some(tokens) = load_cached(&mut cache)? else {
        return Ok(None);
    };
    // Another request got here first.
    if tokens.access_token != refused {
        return Ok(Some(tokens.access_token));
    }
    refresh(client, &mut cache, tokens)
}

fn refresh(client: &Client, cache: &mut TokenCache, tokens: Tokens) -> Result<Option<String>> {
    if tokens.refresh_expires_at <= now() {
        forget_cached(cache)?;
        return Ok(None);
    }
    let response = match exchange(client, None, || {
        client
            .post(format!("{API}/v1/auth/token"))
            .json(&serde_json::json!({
                "grant_type": "refresh_token",
                "client_id": CLIENT_ID,
                "refresh_token": tokens.refresh_token,
            }))
    })? {
        Ok(response) => response,
        Err(rejected) if ends_sign_in(&rejected) => {
            forget_cached(cache)?;
            return Ok(None);
        }
        Err(rejected) => return Err(rejected.into_error()),
    };
    let fresh: Tokens = response.json::<TokenPair>()?.try_into()?;
    save_cached(cache, &fresh)?;
    Ok(Some(fresh.access_token))
}

/// Whether a refused refresh means the sign-in itself is over. Anything else,
/// such as a bad API key or an outage, says nothing about it.
fn ends_sign_in(rejected: &Rejection) -> bool {
    matches!(
        rejected.status,
        StatusCode::BAD_REQUEST | StatusCode::UNAUTHORIZED
    ) && rejected.code.as_deref() == Some("invalid_grant")
}

/// Whether a refused request may go through with a fresh access token.
fn wants_fresh_token(rejected: &Rejection) -> bool {
    rejected.status == StatusCode::UNAUTHORIZED
        && !matches!(
            rejected.code.as_deref(),
            Some("invalid_key" | "install_required")
        )
}

type Answer = std::result::Result<Response, Rejection>;

struct Cooldown {
    until: Instant,
    pause: Duration,
}

const FIRST_PAUSE: Duration = Duration::from_secs(30);
const LONGEST_PAUSE: Duration = Duration::from_secs(15 * 60);
static COOLDOWNS: Mutex<BTreeMap<String, Cooldown>> = Mutex::new(BTreeMap::new());

fn cooldowns() -> MutexGuard<'static, BTreeMap<String, Cooldown>> {
    COOLDOWNS.lock().unwrap_or_else(|error| error.into_inner())
}

/// What Lyssna limits together: a method and path, whichever item it names.
fn route(method: &reqwest::Method, url: &Url) -> String {
    let path = url
        .path()
        .split('/')
        .enumerate()
        .map(|(at, part)| {
            let named = at > 1
                && part
                    .bytes()
                    .any(|byte| byte.is_ascii_digit() || byte.is_ascii_uppercase());
            if named { "*" } else { part }
        })
        .collect::<Vec<_>>()
        .join("/");
    format!("{method} {path}")
}

/// How long to leave a route alone after a 429 that followed `last`.
fn next_pause(last: Option<Duration>, asked: Option<u64>) -> Duration {
    match asked {
        Some(seconds) => Duration::from_secs(seconds.max(1)),
        None => last.map_or(FIRST_PAUSE, |pause| pause * 2),
    }
    .min(LONGEST_PAUSE)
}

fn attempt(
    client: &Client,
    token: Option<&str>,
    build: &impl Fn() -> RequestBuilder,
) -> Result<Answer> {
    let mut request = keyed(build());
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    let request = request.build()?;
    let route = route(request.method(), request.url());
    let paused = cooldowns()
        .get(&route)
        .and_then(|cooldown| cooldown.until.checked_duration_since(Instant::now()));
    if let Some(left) = paused {
        return Ok(Err(Rejection {
            status: StatusCode::TOO_MANY_REQUESTS,
            retry_after: Some((left.as_secs() + 1).to_string()),
            code: Some("rate_limited".to_owned()),
            message: None,
        }));
    }
    let response = client.execute(request).context("Cannot reach Lyssna")?;
    if response.status().is_success() {
        cooldowns().remove(&route);
        return Ok(Ok(response));
    }
    let rejected = rejection(response);
    if rejected.status == StatusCode::TOO_MANY_REQUESTS
        && rejected.code.as_deref() != Some("open_limit")
    {
        let mut cooldowns = cooldowns();
        let pause = next_pause(
            cooldowns.get(&route).map(|cooldown| cooldown.pause),
            seconds(rejected.retry_after.as_deref()),
        );
        cooldowns.insert(
            route,
            Cooldown {
                until: Instant::now() + pause,
                pause,
            },
        );
    }
    Ok(Err(rejected))
}

/// Sends a request, again when the API wanted a new install or a fresh access
/// token first. The inner error is its refusal.
fn exchange(
    client: &Client,
    token: Option<&str>,
    build: impl Fn() -> RequestBuilder,
) -> Result<Answer> {
    let mut answer = attempt(client, token, &build)?;
    if answer
        .as_ref()
        .is_err_and(|rejected| rejected.code.as_deref() == Some("install_required"))
    {
        answer = attempt(client, token, &build)?;
    }
    if let (Err(rejected), Some(token)) = (&answer, token)
        && wants_fresh_token(rejected)
        && let Some(fresh) = renewed_token(client, token)?
    {
        return attempt(client, Some(&fresh), &build);
    }
    Ok(answer)
}

/// The signed-in account, or `None` when signed out.
pub fn account(client: &Client) -> Result<Option<Account>> {
    let Some(token) = access_token(client)? else {
        return Ok(None);
    };
    let response = match exchange(client, Some(&token), || client.get(format!("{API}/v1/me")))? {
        Ok(response) => response,
        // The refresh ended the sign-in.
        Err(_) if !signed_in() => return Ok(None),
        Err(rejected) => return Err(rejected.into_error()),
    };
    let me: MeResponse = response.json()?;
    Ok(Some(Account {
        id: me.user.id,
        username: me.user.username,
        role: me.user.role,
        reputation: me.user.reputation,
        tier_name: me.tier.name,
        tier: me.user.tier,
        email_verified: me.user.email_verified,
        discord: me
            .user
            .identities
            .iter()
            .any(|identity| identity == "discord"),
        avatar_url: me.user.avatar_url.filter(|url| url.starts_with("https://")),
    }))
}

/// What Lyssna made of an uploaded TTML.
#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub struct Submission {
    pub id: String,
    #[serde(default)]
    pub song_id: Option<String>,
    pub song_title: String,
    /// `new` or `edit`.
    pub kind: String,
    /// `approved` when the submitter's role skips review, otherwise `pending`.
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_revision_id: Option<String>,
}

/// The account's own submission that new lyrics replace, and the version they
/// were made from.
#[derive(Debug, Clone, Deserialize)]
pub struct Resend {
    pub id: String,
    pub revision: String,
}

// The API takes authored dates from 2015 on, and not in the future.
const EARLIEST_AUTHORED: i64 = 1_420_070_400;
// A little slack so a file saved just now is not ahead of the server's clock.
const AUTHORED_SLACK: i64 = 60;

/// The RFC 3339 time the lyrics were made, or `None` when it is unreadable or out of the API's range.
fn authored_at(text: &str, now: OffsetDateTime) -> Option<String> {
    let at = OffsetDateTime::parse(text.trim(), &Rfc3339).ok()?;
    let seconds = at.unix_timestamp();
    if seconds < EARLIEST_AUTHORED || seconds > now.unix_timestamp() - AUTHORED_SLACK {
        return None;
    }
    at.to_offset(time::UtcOffset::UTC).format(&Rfc3339).ok()
}

/// The IDs an upload is filed under.
#[derive(Debug, Default)]
pub struct Recording {
    pub isrcs: Vec<String>,
    pub spotify_id: Option<String>,
}

/// Lyrics, or `None` for a song with no lyrics: an instrumental.
fn submission_body(
    ttml: Option<&str>,
    track: &Track,
    recording: &Recording,
    authored: Option<&str>,
) -> Result<serde_json::Value> {
    let mut seen = std::collections::HashSet::new();
    let isrcs: Vec<_> = recording
        .isrcs
        .iter()
        .filter_map(|isrc| crate::local_isrc::normalize(isrc))
        .filter(|isrc| seen.insert(isrc.clone()))
        .collect();
    let primary = isrcs.first().context(if track.is_local {
        "Match this local file to an ISRC before submitting lyrics"
    } else {
        "Couldn't confirm an ISRC for this recording"
    })?;
    let mut links = vec![serde_json::json!({ "platform": "isrc", "external_id": primary })];
    if let Some(id) = &recording.spotify_id {
        links.push(serde_json::json!({ "platform": "spotify", "external_id": id }));
    }
    let mut body = serde_json::json!({
        "links": links,
        "extra_isrcs": isrcs,
        "title": track.name,
        "artists": track.artists.iter().map(|artist| &artist.name).collect::<Vec<_>>(),
    });
    match ttml {
        Some(ttml) => {
            let ttml = crate::lyric_bulk::without_spotify_id(ttml);
            body["ttml"] = crate::lyrics::repair_container_timing(&ttml).into();
        }
        None => body["instrumental"] = true.into(),
    }
    if !track.album.name.is_empty() {
        body["album"] = track.album.name.clone().into();
    }
    if let Some(at) = authored.and_then(|text| authored_at(text, OffsetDateTime::now_utc())) {
        body["authored_at"] = at.into();
    }
    Ok(body)
}

/// The API's open_limit message ("you have 3 open submissions; your tier
/// allows 3") carries the numbers only in its wording.
fn open_limit_text(message: Option<&str>) -> String {
    let numbers: Vec<u64> = message
        .unwrap_or_default()
        .split(|c: char| !c.is_ascii_digit())
        .filter_map(|part| part.parse().ok())
        .collect();
    let reached = match numbers.as_slice() {
        [_, 1] => "You already have a submission waiting for review, and your account can have 1 open at a time".to_owned(),
        [open, limit] => format!(
            "You have {open} submissions waiting for review, and your account can have {limit} open at a time"
        ),
        _ => "You have as many submissions waiting for review as your account can have open at a time".to_owned(),
    };
    format!(
        "{reached}. Submit this once a reviewer approves or rejects one of them. The limit goes up as more of your lyrics are approved"
    )
}

const MISSING_SONGWRITERS: &str = "Songwriter credits are missing. Add the credited writers in the TTML Creator under Metadata, as Songwriter";
const LARGEST_TTML: usize = 2_000_000;

fn check_size(body: &serde_json::Value) -> Result<()> {
    let size = body["ttml"].as_str().map_or(0, str::len);
    ensure!(
        size <= LARGEST_TTML,
        "These lyrics are over Lyssna's 2 MB limit"
    );
    Ok(())
}

fn submit_failure(rejected: Rejection) -> anyhow::Error {
    match rejected.code.as_deref() {
        Some("open_limit") => {
            return anyhow::anyhow!("{}", open_limit_text(rejected.message.as_deref()));
        }
        Some("rate_limited") => {
            return anyhow::anyhow!(
                "{}",
                match wait_text(rejected.retry_after.as_deref()) {
                    Some(wait) => format!("You're submitting too quickly. Try again in {wait}"),
                    None => "You're submitting too quickly. Try again in a moment".to_owned(),
                }
            );
        }
        _ => {}
    }
    let known = match rejected.code.as_deref() {
        Some("unauthorized") => Some("Sign in to Lyssna again in Settings to submit lyrics"),
        Some("invalid_ttml") => {
            Some("Lyssna couldn't read these lyrics. Your draft is still saved")
        }
        Some("missing_songwriters") => Some(MISSING_SONGWRITERS),
        Some("apple_original_changed") => Some(
            "Lyssna no longer has the Apple Music version these lyrics started from. Your draft is still saved",
        ),
        Some("invalid_apple_original") => Some(
            "Lyssna couldn't verify the Apple Music sync these lyrics started from. Your draft is still saved",
        ),
        Some("isrc_not_linked") => Some(
            "The Apple Music sync these lyrics started from isn't linked to this song on Lyssna. Your draft is still saved",
        ),
        Some("unverified") => Some("Confirm your email on lyssna.org before submitting lyrics"),
        Some("pending_exists") => Some("This song already has lyrics waiting for review"),
        Some("own_open_edit") => Some("You already have an open submission for this song"),
        Some("head_changed") => Some(
            "This submission changed since you opened it. Open it again from Sync feedback. Your draft is still saved",
        ),
        Some("no_changes") => Some("These lyrics match what Lyssna already has"),
        Some("has_lyrics") => Some("This song already has lyrics on Lyssna"),
        Some("missing_isrc") => Some("Lyssna could not verify the recording's ISRC"),
        Some("format_check_failed") => {
            Some("Fix the problems the formatting reviewer found before submitting")
        }
        _ => None,
    };
    match known {
        Some(text) => anyhow::anyhow!("{text}"),
        None => rejected.into_error(),
    }
}

/// Sends the cover of a song that has none anywhere else, such as one from a
/// file on disk. The API accepts it only from the song's submitter while it
/// has no Spotify link and no cover, or from reviewers.
pub fn upload_cover(client: &Client, song_id: &str, picture: Vec<u8>, mime: &str) -> Result<()> {
    let Some(token) = access_token(client)? else {
        bail!("Sign in to Lyssna first");
    };
    accepted(exchange(client, Some(&token), || {
        client
            .put(format!("{API}/v1/songs/{song_id}/cover"))
            .header(reqwest::header::CONTENT_TYPE, mime)
            .body(picture.clone())
    })?)?;
    Ok(())
}

/// Uploads a TTML for the song, linked by its ISRC and Spotify ID.
/// Every ISRC of the recording goes along, so the song is found under any of them.
/// The submitter's answers to the formatting reviewer: which version of the
/// song the lyrics are of, and flagged problems they say are right.
#[derive(Debug, Default, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FormatChoice {
    #[serde(default)]
    pub content_version: Option<String>,
    #[serde(default)]
    pub disputes: Vec<serde_json::Value>,
}

impl FormatChoice {
    fn apply(&self, body: &mut serde_json::Value) {
        if let Some(version) = self
            .content_version
            .as_deref()
            .filter(|version| matches!(*version, "explicit" | "clean"))
        {
            body["content_version"] = version.into();
        }
        if !self.disputes.is_empty() {
            body["disputes"] = self.disputes.clone().into();
        }
    }
}

/// Downloads a public English guide, `syllables` or `capitals`, and its ETag.
pub fn guide(
    client: &Client,
    name: &str,
    etag: Option<String>,
) -> Result<Option<(String, String)>> {
    let mut request = client.get(format!("{API}/v1/{name}/en"));
    if let Some(tag) = etag {
        request = request.header("If-None-Match", tag);
    }
    let response = request.send()?.error_for_status()?;
    if response.status() == StatusCode::NOT_MODIFIED {
        return Ok(None);
    }
    let tag = response
        .headers()
        .get("etag")
        .and_then(|h| h.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    Ok(Some((tag, response.text()?)))
}

/// Runs Lyssna's formatting reviewer on a draft. `None` when the reviewer is
/// not running on the server.
pub fn format_check(
    client: &Client,
    ttml: &str,
    isrcs: &[String],
    title: &str,
    artists: &[String],
    album: Option<&str>,
    choice: &FormatChoice,
) -> Result<Option<serde_json::Value>> {
    let ttml = crate::lyric_bulk::without_spotify_id(ttml);
    let mut body = serde_json::json!({ "ttml": crate::lyrics::repair_container_timing(&ttml) });
    let mut seen = std::collections::HashSet::new();
    let isrcs: Vec<_> = isrcs
        .iter()
        .filter_map(|isrc| crate::local_isrc::normalize(isrc))
        .filter(|isrc| seen.insert(isrc.clone()))
        .collect();
    if let Some(primary) = isrcs.first() {
        body["links"] = serde_json::json!([{ "platform": "isrc", "external_id": primary }]);
        body["extra_isrcs"] = isrcs.clone().into();
    }
    if !title.is_empty() {
        body["title"] = title.into();
    }
    if !artists.is_empty() {
        body["artists"] = artists.into();
    }
    if let Some(album) = album.filter(|album| is_spotify_album(album)) {
        body["spotify_album_id"] = album.into();
    }
    choice.apply(&mut body);
    let token = access_token(client)?;
    let response = match exchange(client, token.as_deref(), || {
        client.post(format!("{API}/v1/format-check")).json(&body)
    })? {
        Ok(response) => response,
        Err(rejected) if rejected.status == StatusCode::SERVICE_UNAVAILABLE => return Ok(None),
        Err(rejected) => return Err(rejected.into_error()),
    };
    let version = response
        .headers()
        .get("Lyssna-Syllables")
        .and_then(|h| h.to_str().ok())
        .map(str::to_owned);
    let mut report: serde_json::Value = response.json()?;
    if let (Some(version), Some(fields)) = (version, report.as_object_mut()) {
        fields.insert("syllable_version".into(), version.into());
    }
    Ok(Some(report))
}

/// Lyrics on their way to Lyssna, for review or for a credit estimate.
#[derive(Default)]
pub struct Upload {
    /// Missing for an instrumental.
    pub ttml: Option<String>,
    pub authored_at: Option<String>,
    pub apple_original: Option<crate::lyrics::AppleOriginal>,
    pub format: Option<FormatChoice>,
    /// What the creator did for the person.
    pub assist: Option<serde_json::Value>,
}

fn assist_tool() -> serde_json::Value {
    serde_json::json!({ "name": "lyssna-desktop", "version": env!("CARGO_PKG_VERSION") })
}

impl Upload {
    fn body(&self, track: &Track, recording: &Recording) -> Result<serde_json::Value> {
        let ttml = self.ttml.as_deref();
        let mut body = submission_body(ttml, track, recording, self.authored_at.as_deref())?;
        check_size(&body)?;
        if ttml.is_none() {
            return Ok(body);
        }
        if let Some(choice) = &self.format {
            choice.apply(&mut body);
        }
        // An edit of Apple Music's sync names it, so Apple keeps the credit for what it timed.
        if let Some(apple) = &self.apple_original {
            body["apple_original"] =
                serde_json::json!({ "apple_id": apple.apple_id, "sha256": apple.sha256 });
        }
        if let Some(assist) = self.assist.as_ref().filter(|assist| assist.is_object()) {
            body["assist"] = assist.clone();
            body["assist"]["tool"] = assist_tool();
        }
        Ok(body)
    }
}

/// What the account's share of the song's credit would be were these lyrics
/// approved now. `None` on a server without estimates.
pub fn credit_preview(
    client: &Client,
    upload: &Upload,
    track: &Track,
    recording: &Recording,
    acting: Option<&ActAs>,
) -> Result<Option<serde_json::Value>> {
    let mut body = upload.body(track, recording)?;
    let Some(token) = access_token(client)? else {
        bail!("Sign in to Lyssna to estimate your credit");
    };
    let path = with_act_as("/v1/credit-preview", acting);
    loop {
        still_acting_as(acting)?;
        let rejected = match exchange(client, Some(&token), || {
            client.post(format!("{API}{path}")).json(&body)
        })? {
            Ok(response) => return Ok(Some(response.json()?)),
            Err(rejected) => rejected,
        };
        if drops_apple_credit(&rejected, &mut body)
            || drops_spotify_link(&rejected, &mut body)
            || drops_assist(&rejected, &mut body)
        {
            continue;
        }
        if rejected.status == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        return Err(rejected.into_error());
    }
}

pub fn submit(
    client: &Client,
    upload: &Upload,
    track: &Track,
    recording: &Recording,
    resend: Option<&Resend>,
    acting: Option<&ActAs>,
) -> Result<Submission> {
    let ttml = upload.ttml.as_deref();
    let mut body = upload.body(track, recording)?;
    let Some(token) = access_token(client)? else {
        bail!("Sign in to Lyssna in Settings to submit lyrics");
    };
    if let (Some(resend), Some(_)) = (resend, ttml) {
        let revision = Some(resend.revision.as_str());
        let mut answer = update_submission(client, &token, &resend.id, revision, &body, acting)?;
        if answer
            .as_ref()
            .is_err_and(|rejected| drops_assist(rejected, &mut body))
        {
            answer = update_submission(client, &token, &resend.id, revision, &body, acting)?;
        }
        match answer {
            Ok(updated) => return Ok(updated),
            // Decided meanwhile, so the changes go in as a new submission.
            Err(rejected) if rejected.code.as_deref() == Some("closed") => {}
            Err(rejected) => return Err(submit_failure(rejected)),
        }
    }
    let path = submissions_path(acting);
    let rejected = loop {
        still_acting_as(acting)?;
        let rejected = match exchange(client, Some(&token), || {
            client.post(format!("{API}{path}")).json(&body)
        })? {
            Ok(response) => return Ok(response.json()?),
            Err(rejected) => rejected,
        };
        // Lyssna credits Apple Music only for its word-synced lyrics; a draft
        // saved from its line-synced ones goes up without the credit.
        if !drops_apple_credit(&rejected, &mut body)
            && !drops_spotify_link(&rejected, &mut body)
            && !drops_assist(&rejected, &mut body)
        {
            break rejected;
        }
    };
    // The token may have been renewed above.
    let token = access_token(client)?.unwrap_or(token);
    if ttml.is_some()
        && matches!(
            rejected.code.as_deref(),
            Some("pending_exists" | "own_open_edit")
        )
        && let Some(updated) = update_own_open(client, &token, &body, recording, acting)?
    {
        return Ok(updated);
    }
    Err(submit_failure(rejected))
}

#[derive(Deserialize)]
struct OpenSubmission {
    id: String,
    song_id: String,
    status: String,
    #[serde(default)]
    instrumental: bool,
    #[serde(default)]
    head_revision_id: Option<String>,
    #[serde(default)]
    proposed_links: Option<Vec<SongLink>>,
}

/// Refuses when the chosen account changed since the upload began, so nothing
/// is filed under the wrong one.
fn still_acting_as(acting: Option<&ActAs>) -> Result<()> {
    ensure!(
        act_as().map(|act| act.id).as_ref() == acting.map(|act| &act.id),
        "The account you act as changed. Your draft is still saved"
    );
    Ok(())
}

fn with_act_as(path: &str, acting: Option<&ActAs>) -> String {
    match acting {
        Some(act) => format!(
            "{path}{}as={}",
            if path.contains('?') { '&' } else { '?' },
            act.id
        ),
        None => path.to_owned(),
    }
}

/// The song is already waiting for review because the same account sent it
/// earlier: the new lyrics replace that submission's instead of being refused.
fn update_own_open(
    client: &Client,
    token: &str,
    body: &serde_json::Value,
    recording: &Recording,
    acting: Option<&ActAs>,
) -> Result<Option<Submission>> {
    still_acting_as(acting)?;
    let mut wanted: Vec<(String, String)> = body["extra_isrcs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|isrc| isrc.as_str())
        .map(|isrc| ("isrc".to_owned(), isrc.to_owned()))
        .collect();
    if let Some(id) = &recording.spotify_id {
        wanted.push(("spotify".to_owned(), id.clone()));
    }
    let same_recording = |links: &[SongLink]| {
        links.iter().any(|link| {
            wanted
                .iter()
                .any(|(platform, id)| *platform == link.platform && *id == link.external_id)
        })
    };
    let open: Vec<OpenSubmission> = get_page(
        client,
        token,
        &with_act_as("/v1/me/submissions?limit=200", acting),
    )?;
    let mut matches = Vec::new();
    for submission in open {
        if submission.instrumental
            || submission.head_revision_id.is_none()
            || !matches!(submission.status.as_str(), "pending" | "changes_requested")
        {
            continue;
        }
        let linked = submission
            .proposed_links
            .as_deref()
            .is_some_and(same_recording)
            || {
                let song: Result<LinkedSong> =
                    get_page(client, token, &format!("/v1/songs/{}", submission.song_id));
                song.is_ok_and(|song| same_recording(&song.links))
            };
        if linked {
            matches.push(submission.id);
        }
    }
    let [id] = matches.as_slice() else {
        if matches.len() > 1 {
            bail!("More than one of your submissions matches this song");
        }
        return Ok(None);
    };
    update_submission(client, token, id, None, body, acting)?
        .map(Some)
        .map_err(submit_failure)
}

/// Replaces an open submission's lyrics with those in `body`. With a
/// `revision`, Lyssna refuses when the submission has a newer version.
fn update_submission(
    client: &Client,
    token: &str,
    id: &str,
    revision: Option<&str>,
    body: &serde_json::Value,
    acting: Option<&ActAs>,
) -> Result<std::result::Result<Submission, Rejection>> {
    still_acting_as(acting)?;
    ensure!(is_id(id), "Invalid submission");
    let update = submission_update(body, revision);
    let path = with_act_as(&format!("/v1/submissions/{id}/ttml"), acting);
    Ok(
        match exchange(client, Some(token), || {
            client.put(format!("{API}{path}")).json(&update)
        })? {
            Ok(response) => Ok(response.json()?),
            Err(rejected) => Err(rejected),
        },
    )
}

fn submission_update(body: &serde_json::Value, revision: Option<&str>) -> serde_json::Value {
    let mut update = serde_json::json!({ "ttml": body["ttml"] });
    for field in ["authored_at", "content_version", "disputes", "assist"] {
        if let Some(value) = body.get(field) {
            update[field] = value.clone();
        }
    }
    if let Some(revision) = revision {
        update["expected_head_revision_id"] = revision.into();
    }
    update
}

/// Takes the Apple Music credit off `body` when Lyssna refused it because
/// Apple's lyrics for the song are not word-synced.
fn drops_apple_credit(rejected: &Rejection, body: &mut serde_json::Value) -> bool {
    rejected.code.as_deref() == Some("apple_not_word_synced")
        && body
            .as_object_mut()
            .and_then(|fields| fields.remove("apple_original"))
            .is_some()
}

/// The report of what the creator did is only a hint; a refused one never
/// holds up the lyrics.
fn drops_assist(rejected: &Rejection, body: &mut serde_json::Value) -> bool {
    let dropped = rejected.code.as_deref() == Some("invalid_assist")
        && body
            .as_object_mut()
            .and_then(|fields| fields.remove("assist"))
            .is_some();
    if dropped {
        crate::native::diagnostic("Lyssna refused the assisted-edit report");
    }
    dropped
}

/// Lyssna can hold the ISRC and the Spotify ID as two songs and refuses an
/// upload naming both; the ISRC alone says which one is meant.
fn drops_spotify_link(rejected: &Rejection, body: &mut serde_json::Value) -> bool {
    if rejected.code.as_deref() != Some("links_conflict") {
        return false;
    }
    let Some(links) = body["links"].as_array_mut() else {
        return false;
    };
    let before = links.len();
    links.retain(|link| link["platform"] != "spotify");
    links.len() < before
}

/// Asks Lyssna for lyrics for a Spotify song, counted once per account, or
/// per install when signed out. Answers how many people want them.
pub fn request_lyrics(client: &Client, track: &Track) -> Result<i64> {
    let Some(id) = crate::lyssna_lyrics::spotify_id(track) else {
        bail!("Only Spotify songs can be requested");
    };
    let token = access_token(client)?;
    let response = exchange(client, token.as_deref(), || {
        client.post(format!("{API}/v1/tracks/spotify/{id}/request"))
    })?
    .map_err(|rejected| match rejected.code.as_deref() {
        Some("has_lyrics") => anyhow!("This song already has lyrics on Lyssna"),
        Some("instrumental") => anyhow!("Lyssna has this song as instrumental"),
        Some("no_isrc") => anyhow!("Spotify has no ISRC for this song"),
        _ => rejected.into_error(),
    })?;
    #[derive(Deserialize)]
    struct Requested {
        requests: i64,
    }
    Ok(response.json::<Requested>()?.requests)
}

/// Tally of an ISRC backfill over every song on Lyssna.
#[derive(Clone, Serialize, Debug, Default, PartialEq)]
pub struct IsrcBackfill {
    pub songs: usize,
    pub added: usize,
    pub already: usize,
    pub no_spotify: usize,
    pub no_isrc: usize,
    /// Songs whose ISRC is already linked to a different Lyssna song: likely duplicates.
    pub taken: Vec<String>,
    pub failed: Vec<String>,
}

#[derive(Deserialize)]
struct Listed {
    id: String,
}
#[derive(Deserialize)]
struct Credit {
    song_id: String,
}
#[derive(Deserialize)]
struct LinkedSong {
    title: String,
    #[serde(default)]
    links: Vec<SongLink>,
}
#[derive(Deserialize)]
struct SongLink {
    platform: String,
    external_id: String,
    #[serde(default)]
    offset_ms: i64,
}

const PAGE: usize = 50;

fn get_page<T: serde::de::DeserializeOwned>(client: &Client, token: &str, path: &str) -> Result<T> {
    let response = match exchange(client, Some(token), || client.get(format!("{API}{path}")))? {
        Ok(response) => response,
        Err(rejected)
            if rejected.status == StatusCode::FORBIDDEN && rejected.friendly().is_none() =>
        {
            bail!("Only Lyssna admins can add ISRC links to every song")
        }
        Err(rejected) => return Err(rejected.into_error()),
    };
    Ok(response.json()?)
}

fn every<T: serde::de::DeserializeOwned>(
    client: &Client,
    token: &str,
    path: &str,
) -> Result<Vec<T>> {
    let mut found = Vec::new();
    loop {
        let separator = if path.contains('?') { '&' } else { '?' };
        let page: Vec<T> = get_page(
            client,
            token,
            &format!("{path}{separator}limit={PAGE}&offset={}", found.len()),
        )?;
        let done = page.len() < PAGE;
        found.extend(page);
        if done {
            return Ok(found);
        }
    }
}

/// Video IDs already linked or tried this run, so a song is checked once.
static LINKED_VIDEOS: std::sync::Mutex<Option<std::collections::HashSet<String>>> =
    std::sync::Mutex::new(None);

/// Lists a YouTube Music video on the song whose lyrics it was given by ISRC,
/// so the song page shows it and its timing can be fixed apart from Spotify's.
/// It starts at the offset it plays with now. Only accounts whose changes apply
/// at once send it: anyone else's would fill the reviewers' queue.
pub fn link_youtube_music(client: &Client, song_id: &str, video_id: &str, offset_ms: i64) {
    let fresh = LINKED_VIDEOS.lock().is_ok_and(|mut seen| {
        seen.get_or_insert_with(Default::default)
            .insert(video_id.to_owned())
    });
    if !fresh {
        return;
    }
    let _ = (|| -> Result<()> {
        let Some(me) = account(client)? else {
            return Ok(());
        };
        if !applies_at_once(&me) {
            return Ok(());
        }
        let Some(token) = access_token(client)? else {
            return Ok(());
        };
        let song: LinkedSong = get_page(client, &token, &format!("/v1/songs/{song_id}"))?;
        if song
            .links
            .iter()
            .any(|link| link.platform == "youtube_music" && link.external_id == video_id)
        {
            return Ok(());
        }
        accepted(exchange(client, Some(&token), || {
            client
                .post(format!("{API}/v1/songs/{song_id}/link-proposals"))
                .json(&serde_json::json!({
                    "action": "add",
                    "platform": "youtube_music",
                    "external_id": video_id,
                    "offset_ms": offset_ms,
                    "note": "Linked by the desktop app from the song's ISRC",
                }))
        })?)?;
        Ok(())
    })();
}

#[derive(Serialize)]
pub struct YtmTiming {
    pub signed_in: bool,
    /// The video's own offset; none while the song has no link to it.
    pub linked_offset_ms: Option<i64>,
    /// Reviewers' and trusted accounts' changes apply without review.
    pub applies_at_once: bool,
}

fn applies_at_once(me: &Account) -> bool {
    matches!(me.role.as_str(), "reviewer" | "moderator" | "admin") || me.tier >= 3
}

fn youtube_music_link(
    client: &Client,
    token: &str,
    song_id: &str,
    video_id: &str,
) -> Result<Option<i64>> {
    let song: LinkedSong = get_page(client, token, &format!("/v1/songs/{song_id}"))?;
    Ok(song
        .links
        .iter()
        .find(|link| link.platform == "youtube_music" && link.external_id == video_id)
        .map(|link| link.offset_ms))
}

pub fn youtube_music_timing(client: &Client, song_id: &str, video_id: &str) -> Result<YtmTiming> {
    let (Some(me), Some(token)) = (account(client)?, access_token(client)?) else {
        return Ok(YtmTiming {
            signed_in: false,
            linked_offset_ms: None,
            applies_at_once: false,
        });
    };
    Ok(YtmTiming {
        signed_in: true,
        linked_offset_ms: youtube_music_link(client, &token, song_id, video_id)?,
        applies_at_once: applies_at_once(&me),
    })
}

/// The YouTube Music videos linked to a song, with their offsets. Song pages
/// are public, so this works signed out too.
pub fn youtube_music_links(client: &Client, song_id: &str) -> Result<Vec<(String, i64)>> {
    let token = access_token(client).ok().flatten();
    let song: LinkedSong = accepted(exchange(client, token.as_deref(), || {
        client.get(format!("{API}/v1/songs/{song_id}"))
    })?)?
    .json()?;
    Ok(song
        .links
        .into_iter()
        .filter(|link| link.platform == "youtube_music")
        .map(|link| (link.external_id, link.offset_ms))
        .collect())
}

/// Sets the video's offset on the song, linking it first if it is not yet.
/// Returns whether the change applied at once rather than waiting for review.
pub fn set_youtube_music_offset(
    client: &Client,
    song_id: &str,
    video_id: &str,
    offset_ms: i64,
) -> Result<bool> {
    let (Some(me), Some(token)) = (account(client)?, access_token(client)?) else {
        bail!("Sign in to Lyssna in Settings first");
    };
    let linked = youtube_music_link(client, &token, song_id, video_id)?.is_some();
    accepted(exchange(client, Some(&token), || {
        client
            .post(format!("{API}/v1/songs/{song_id}/link-proposals"))
            .json(&serde_json::json!({
                "action": if linked { "offset" } else { "add" },
                "platform": "youtube_music",
                "external_id": video_id,
                "offset_ms": offset_ms,
                "note": "Timed in the desktop app",
            }))
    })?)?;
    Ok(applies_at_once(&me))
}

// The syncs pulled at one source's request; their authors may want copies.
const PULL_ID: &str = "01a251fa-638f-7758-a7c5-f61436211478";

fn notified_of_pull(notifications: &serde_json::Value) -> bool {
    notifications.as_array().is_some_and(|entries| {
        entries
            .iter()
            .any(|entry| entry["kind"] == "lyrics.pulled" && entry["payload"]["pull_id"] == PULL_ID)
    })
}

fn authored_pulled(contributions: &[serde_json::Value], account: &str) -> bool {
    contributions
        .iter()
        .any(|entry| entry["pull"]["pull_id"] == PULL_ID && entry["pull"]["author_id"] == account)
}

/// The signed-in account's id when some of its syncs were in the pull.
pub fn pulled_syncs(client: &Client) -> Result<Option<String>> {
    if act_as().is_some() {
        return Ok(None);
    }
    let Some(me) = account(client)? else {
        return Ok(None);
    };
    let Some(token) = access_token(client)? else {
        return Ok(None);
    };
    let notifications: serde_json::Value =
        get_page(client, &token, "/v1/me/notifications?limit=200")?;
    let affected = notified_of_pull(&notifications)
        || authored_pulled(
            &every::<serde_json::Value>(
                client,
                &token,
                &format!("/v1/users/{}/contributions", me.id),
            )?,
            &me.id,
        );
    Ok(affected.then_some(me.id))
}

pub fn link_policy(client: &Client) -> Result<crate::link_policy::LinkPolicy> {
    crate::link_policy::refresh(client, API)
}

/// Adds an `isrc` link to every song that only has a Spotify one. There is no
/// endpoint listing all songs, so they are gathered from every account's credits.
pub fn backfill_isrc(
    client: &Client,
    isrc_for: impl Fn(&str) -> Option<String>,
    progress: impl Fn(usize, usize),
) -> Result<IsrcBackfill> {
    let Some(token) = access_token(client)? else {
        bail!("Sign in to Lyssna in Settings first");
    };
    let mut songs = std::collections::BTreeSet::new();
    for user in every::<Listed>(client, &token, "/v1/users")? {
        for credit in every::<Credit>(
            client,
            &token,
            &format!("/v1/users/{}/contributions", user.id),
        )? {
            songs.insert(credit.song_id);
        }
    }
    let mut report = IsrcBackfill {
        songs: songs.len(),
        ..IsrcBackfill::default()
    };
    let total = songs.len();
    for (done, id) in songs.into_iter().enumerate() {
        progress(done, total);
        let song: LinkedSong = match get_page(client, &token, &format!("/v1/songs/{id}")) {
            Ok(song) => song,
            Err(error) => {
                report.failed.push(format!("{id}: {error:#}"));
                continue;
            }
        };
        if song.links.iter().any(|link| link.platform == "isrc") {
            report.already += 1;
            continue;
        }
        let Some(spotify) = song.links.iter().find(|link| link.platform == "spotify") else {
            report.no_spotify += 1;
            continue;
        };
        let Some(isrc) = isrc_for(&spotify.external_id) else {
            report.no_isrc += 1;
            continue;
        };
        match exchange(client, Some(&token), || {
            client
                .post(format!("{API}/v1/songs/{id}/links"))
                .json(&serde_json::json!({ "platform": "isrc", "external_id": isrc }))
        })? {
            Ok(_) => report.added += 1,
            Err(rejected) if rejected.status == StatusCode::CONFLICT => {
                report.taken.push(format!("{} ({isrc})", song.title))
            }
            Err(rejected) => {
                report
                    .failed
                    .push(format!("{}: {}", song.title, rejected.into_error()))
            }
        }
    }
    Ok(report)
}

/// A request the TTML Creator's Review tab makes for a reviewer.
#[derive(Debug, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum ReviewMethod {
    Get,
    Post,
    Put,
    Patch,
    Delete,
}

const REVIEW_LANES: [&str; 2] = ["priority", "backlog"];
const REVIEW_ACTIONS: [&str; 3] = ["approve", "reject", "request-changes"];

fn is_spotify_album(text: &str) -> bool {
    text.len() == 22 && text.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

fn is_id(text: &str) -> bool {
    text.len() == 36
        && text.bytes().enumerate().all(|(at, byte)| match at {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

fn page_parameter(key: &str, value: &str) -> bool {
    match key {
        "limit" => value
            .parse::<u16>()
            .is_ok_and(|limit| (1..=200).contains(&limit)),
        "offset" => value.parse::<u32>().is_ok_and(|offset| offset <= 100_000),
        _ => false,
    }
}

/// Checks a request against the few the Review tab and What's New's Sync
/// feedback need, so the command can't be steered at the rest of the API.
fn review_request(method: ReviewMethod, path: &str) -> Result<Url> {
    let url = Url::parse(&format!("{API}{path}")).context("Invalid review request")?;
    ensure!(
        url.origin() == Url::parse(API)?.origin() && url.fragment().is_none(),
        "Invalid review request"
    );
    let parts: Vec<&str> = url.path().trim_start_matches('/').split('/').collect();
    let query: Vec<(String, String)> = url.query_pairs().into_owned().collect();
    let plain = query.is_empty();
    let parameter = |name: &str| {
        query
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    };
    let allowed = match (method, parts.as_slice()) {
        (ReviewMethod::Get, ["v1", "format-check", "rules"]) => plain,
        (ReviewMethod::Patch, ["v1", "admin", "format-check", "rules", "line_capital"]) => plain,
        (ReviewMethod::Get, ["v1", "queue"]) => {
            query.iter().all(|(key, value)| match key.as_str() {
                "lane" => REVIEW_LANES.contains(&value.as_str()),
                "limit" => value
                    .parse::<u16>()
                    .is_ok_and(|limit| (1..=200).contains(&limit)),
                _ => false,
            })
        }
        (ReviewMethod::Get, ["v1", "submissions", "pending"]) => {
            query.iter().all(|(key, value)| page_parameter(key, value))
        }
        (ReviewMethod::Get, ["v1", "submissions" | "songs" | "revisions", id]) => {
            plain && is_id(id)
        }
        (ReviewMethod::Get, ["v1", "submissions"]) => {
            query.len() == 3
                && matches!(parameter("status"), Some("all" | "open" | "approved"))
                && parameter("limit")
                    .and_then(|value| value.parse::<u16>().ok())
                    .is_some_and(|limit| (1..=200).contains(&limit))
                && parameter("offset")
                    .and_then(|value| value.parse::<u32>().ok())
                    .is_some_and(|offset| offset <= 100_000)
        }
        (ReviewMethod::Get, ["v1", "sync-queue"]) => {
            query.iter().all(|(key, value)| match key.as_str() {
                "pool" => matches!(value.as_str(), "0" | "1" | "2" | "3"),
                "hidden" => value == "true",
                _ => page_parameter(key, value),
            })
        }
        (ReviewMethod::Post, ["v1", "sync-queue", "claims"]) => plain,
        (ReviewMethod::Delete, ["v1", "sync-queue", "claims", id]) => plain && is_id(id),
        (ReviewMethod::Put | ReviewMethod::Delete, ["v1", "sync-queue", "high-quality", isrc]) => {
            plain
                && isrc.len() == 12
                && isrc
                    .bytes()
                    .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit())
        }
        (ReviewMethod::Get, ["v1", "me", list @ ("submissions" | "notifications")]) => {
            query.iter().all(|(key, value)| match key.as_str() {
                "limit" => value
                    .parse::<u16>()
                    .is_ok_and(|limit| (1..=200).contains(&limit)),
                "unread" => *list == "notifications" && value == "true",
                "before" => *list == "notifications" && is_id(value),
                _ => false,
            })
        }
        (ReviewMethod::Post, ["v1", "me", "notifications", "read"]) => plain,
        (ReviewMethod::Get | ReviewMethod::Patch, ["v1", "me", "settings"]) => plain,
        (ReviewMethod::Get, ["v1", "users", id]) => plain && is_id(id),
        (ReviewMethod::Get, ["v1", "users", id, "contributions"]) => {
            is_id(id) && query.iter().all(|(key, value)| page_parameter(key, value))
        }
        (ReviewMethod::Get, ["v1", "submissions", id, "comments" | "timeline"]) => {
            plain && is_id(id)
        }
        (ReviewMethod::Get, ["v1", "revisions", id, "ttml"])
        | (ReviewMethod::Put, ["v1", "submissions", id, "ttml"]) => plain && is_id(id),
        (ReviewMethod::Post, ["v1", "submissions", id, "comments" | "restore-lines"]) => {
            plain && is_id(id)
        }
        (ReviewMethod::Post | ReviewMethod::Delete, ["v1", "submissions", id, "review-lock"]) => {
            plain && is_id(id)
        }
        (ReviewMethod::Post, ["v1", "submissions", id, action]) => {
            plain && is_id(id) && REVIEW_ACTIONS.contains(action)
        }
        (
            ReviewMethod::Put,
            [
                "v1",
                "admin",
                "format-check",
                "styles" | "spelling-regions" | "album-styles",
            ],
        ) => plain,
        (ReviewMethod::Get, ["v1", "admin", "format-check", "album-styles"]) => {
            query.len() == 1 && parameter("spotify_album_id").is_some_and(is_spotify_album)
        }
        (ReviewMethod::Delete, ["v1", "admin", "format-check", "album-styles", id]) => {
            plain && is_id(id)
        }
        (ReviewMethod::Post, ["v1", "syllables", "en", "suggestions"]) => plain,
        (ReviewMethod::Put, ["v1", "admin", "syllables", "words", word]) => {
            // Lowercase letters, with single straight apostrophes between them.
            plain
                && word.len() <= 40
                && word
                    .split('\'')
                    .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_lowercase()))
        }
        // Percent-encoded: 200 characters of up to four bytes each.
        (ReviewMethod::Put | ReviewMethod::Delete, ["v1", "voice-colors", name]) => {
            plain && (1..=2400).contains(&name.len())
        }
        _ => false,
    };
    ensure!(allowed, "Invalid review request");
    Ok(url)
}

/// Someone an admin acts as gets their own syncs and notifications. Everything
/// else stays the admin's own.
fn acted_for(method: ReviewMethod, mut url: Url, acting: Option<&ActAs>) -> Url {
    let theirs = matches!(url.path(), "/v1/me/submissions" | "/v1/me/notifications");
    if let Some(act) = acting.filter(|_| theirs && method == ReviewMethod::Get) {
        url.query_pairs_mut().append_pair("as", &act.id);
    }
    url
}

/// A reviewer's request to the API: JSON back, or a revision's TTML as a string.
pub fn review(
    client: &Client,
    method: ReviewMethod,
    path: &str,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value> {
    let url = acted_for(method, review_request(method, path)?, act_as().as_ref());
    let Some(token) = access_token(client)? else {
        bail!("Sign in to Lyssna in Settings first");
    };
    let ttml = method == ReviewMethod::Get && url.path().ends_with("/ttml");
    let notifications = method == ReviewMethod::Get && url.path() == "/v1/me/notifications";
    let body = body.unwrap_or_else(|| serde_json::json!({}));
    let mut body = body;
    if url.path() == "/v1/admin/format-check/rules/line_capital" {
        ensure!(
            act_as().is_none(),
            "Stop acting as another user before changing formatting"
        );
        let exceptions = body["params"]["exceptions"]
            .as_array()
            .context("Missing exceptions")?;
        ensure!(
            !exceptions.is_empty() && exceptions.iter().all(|item| item.is_string()),
            "Invalid exceptions"
        );
        body = serde_json::json!({ "params": { "exceptions": exceptions } });
    }
    if body["assist"].is_object() {
        body["assist"]["tool"] = assist_tool();
    }
    check_size(&body)?;
    let send = |body: &serde_json::Value| {
        exchange(client, Some(&token), || match method {
            ReviewMethod::Get => client.get(url.clone()),
            ReviewMethod::Post => client.post(url.clone()).json(body),
            ReviewMethod::Put => client.put(url.clone()).json(body),
            ReviewMethod::Patch => client.patch(url.clone()).json(body),
            ReviewMethod::Delete => client.delete(url.clone()),
        })
    };
    let mut answer = send(&body)?;
    // Suggestions are member requests. Preserve the API's explanation
    // instead of translating errors into reviewer permission messages.
    if url.path() == "/v1/syllables/en/suggestions" {
        let rejected = match answer {
            Ok(response) if matches!(response.status(), StatusCode::OK | StatusCode::CREATED) => {
                return Ok(serde_json::Value::Null);
            }
            Ok(response) => rejection(response),
            Err(rejected) => rejected,
        };
        let message = rejected.message.as_deref().unwrap_or_default();
        if rejected.status == StatusCode::UNAUTHORIZED {
            let prompt = "Sign in to Lyssna in Settings to suggest a split.";
            if message.is_empty() {
                bail!("{prompt}");
            }
            bail!("{message} {prompt}");
        }
        if !message.is_empty() {
            bail!("{message}");
        }
        return Err(rejected.into_error());
    }
    if answer
        .as_ref()
        .is_err_and(|rejected| drops_assist(rejected, &mut body))
    {
        answer = send(&body)?;
    }
    let response = match answer {
        Ok(response) => response,
        Err(rejected) => match rejected.code.as_deref() {
            Some("forbidden") => bail!("Your Lyssna account can't review lyrics"),
            Some("head_changed") => {
                bail!("This submission changed. Open it again from the queue")
            }
            Some("takeover_banned") => {
                bail!("An admin has barred your account from taking over reviews")
            }
            Some("format_check_failed") => bail!(
                "Open this in the editor and fix or dispute what Check flags before approving"
            ),
            Some("missing_songwriters") => bail!(MISSING_SONGWRITERS),
            Some("invalid_ttml") => bail!("Lyssna couldn't read these lyrics"),
            _ => return Err(rejected.into_error()),
        },
    };
    if notifications {
        let unread = response
            .headers()
            .get("Lyssna-Unread")
            .and_then(|value| value.to_str().ok())
            .and_then(|text| text.parse::<u64>().ok());
        return Ok(serde_json::json!({
            "entries": response.json::<serde_json::Value>()?,
            "unread": unread,
        }));
    }
    if ttml {
        return Ok(serde_json::Value::String(response.text()?));
    }
    if response.status() == StatusCode::NO_CONTENT {
        return Ok(serde_json::Value::Null);
    }
    Ok(response.json()?)
}

/// Checks an event stream against those the Lyssna sidebar follows: every
/// review lock for the queue, one submission's lock while it is open, and
/// changes to the wanted songs.
fn review_stream(path: &str) -> Result<Url> {
    let url = Url::parse(&format!("{API}{path}")).context("Invalid review stream")?;
    ensure!(
        url.origin() == Url::parse(API)?.origin()
            && url.fragment().is_none()
            && url.query().is_none(),
        "Invalid review stream"
    );
    let parts: Vec<&str> = url.path().trim_start_matches('/').split('/').collect();
    let allowed = match parts.as_slice() {
        ["v1", "queue" | "sync-queue", "events"] | ["v1", "me", "sync", "events"] => true,
        ["v1", "submissions", id, "review-lock", "events"] => is_id(id),
        _ => false,
    };
    ensure!(allowed, "Invalid review stream");
    Ok(url)
}

const STREAM_PAUSE: Duration = Duration::from_secs(3);
const LONGEST_STREAM_PAUSE: Duration = Duration::from_secs(60);
static REVIEW_WATCHES: Mutex<Vec<(String, Arc<AtomicBool>)>> = Mutex::new(Vec::new());

/// Follows a review event stream on a thread of its own, passing each event's
/// name and data on, and reconnecting when the stream ends. Watching under a
/// name already in use replaces that watch. An open stream of a submission
/// keeps the reviewer's lock on it alive.
pub fn watch_review(
    name: String,
    path: &str,
    mut emit: impl FnMut(&str, serde_json::Value) + Send + 'static,
) -> Result<()> {
    let url = review_stream(path)?;
    let stop = Arc::new(AtomicBool::new(false));
    {
        let mut watches = REVIEW_WATCHES
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        watches.retain(|(watched, flag)| {
            let same = *watched == name;
            if same {
                flag.store(true, Ordering::Relaxed);
            }
            !same
        });
        watches.push((name, stop.clone()));
    }
    thread::spawn(move || {
        // no overall timeout: the stream stays open for up to an hour
        let Ok(stream_client) = Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(None)
            .redirect(reqwest::redirect::Policy::none())
            .user_agent("Lyssna/0.1.0")
            .build()
        else {
            return;
        };
        let mut pause = STREAM_PAUSE;
        while !stop.load(Ordering::Relaxed) {
            let mut answered = false;
            if let Err(error) = read_review_stream(&stream_client, &url, &stop, |event, data| {
                answered = true;
                emit(event, data);
            }) {
                log::debug!("review stream {url}: {error:#}");
            }
            pause = if answered {
                STREAM_PAUSE
            } else {
                (pause * 2).min(LONGEST_STREAM_PAUSE)
            };
            for _ in 0..pause.as_millis() / 100 {
                if stop.load(Ordering::Relaxed) {
                    break;
                }
                thread::sleep(Duration::from_millis(100));
            }
        }
    });
    Ok(())
}

/// Stops following a review event stream.
pub fn unwatch_review(name: &str) {
    let mut watches = REVIEW_WATCHES
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    watches.retain(|(watched, flag)| {
        let same = watched == name;
        if same {
            flag.store(true, Ordering::Relaxed);
        }
        !same
    });
}

/// Reads one connection of an event stream until it ends or is stopped.
fn read_review_stream(
    client: &Client,
    url: &Url,
    stop: &AtomicBool,
    mut emit: impl FnMut(&str, serde_json::Value),
) -> Result<()> {
    let Some(token) = access_token(&crate::auth::http_client()?)? else {
        bail!("Signed out");
    };
    let response = accepted(exchange(client, Some(&token), || {
        client
            .get(url.clone())
            .header(reqwest::header::ACCEPT, "text/event-stream")
    })?)?;
    let mut event = String::new();
    let mut data = String::new();
    for line in BufReader::new(response).lines() {
        if stop.load(Ordering::Relaxed) {
            return Ok(());
        }
        let line = line?;
        if line.is_empty() {
            if !event.is_empty() {
                emit(
                    &event,
                    serde_json::from_str(&data).unwrap_or(serde_json::Value::Null),
                );
            }
            event.clear();
            data.clear();
        } else if let Some(name) = line.strip_prefix("event:") {
            event = name.trim().to_owned();
        } else if let Some(text) = line.strip_prefix("data:") {
            if !data.is_empty() {
                data.push('\n');
            }
            data.push_str(text.trim_start());
        }
    }
    Ok(())
}

/// A reviewer's decision that a song's recordings are instrumental (`true`),
/// have vocals (`false`), or go back to undecided (`None`). Lyssna then
/// answers lookups of those ISRCs with its decision.
pub fn set_instrumental(
    client: &Client,
    isrcs: &[String],
    instrumental: Option<bool>,
) -> Result<serde_json::Value> {
    ensure!(!isrcs.is_empty(), "Spotify has no ISRC for this song");
    let Some(token) = access_token(client)? else {
        bail!("Sign in to Lyssna in Settings to mark songs instrumental");
    };
    match exchange(client, Some(&token), || {
        client
            .put(format!("{API}/v1/instrumental"))
            .json(&instrumental_body(isrcs, instrumental))
    })? {
        Ok(response) => Ok(response.json()?),
        Err(rejected) if rejected.code.as_deref() == Some("forbidden") => {
            bail!("Only Trusted Lyssna members and up can mark songs instrumental")
        }
        Err(rejected) => Err(rejected.into_error()),
    }
}

fn instrumental_body(isrcs: &[String], instrumental: Option<bool>) -> serde_json::Value {
    serde_json::json!({ "instrumental": instrumental, "isrcs": isrcs })
}

pub fn mark_winter(
    client: &Client,
    song_id: Option<&str>,
    isrcs: &[String],
    fits: Option<bool>,
) -> Result<serde_json::Value> {
    let body = winter_body(song_id, isrcs, fits)?;
    let Some(token) = access_token(client)? else {
        bail!("Sign in to Lyssna in Settings to mark winter songs");
    };
    match exchange(client, Some(&token), || {
        client.put(format!("{API}/v1/gimmicks/winter")).json(&body)
    })? {
        Ok(response) => Ok(response.json()?),
        Err(rejected) if rejected.code.as_deref() == Some("forbidden") => {
            bail!("Only Lyssna reviewers and admins can mark winter songs")
        }
        Err(rejected) => Err(rejected.into_error()),
    }
}

fn winter_body(
    song_id: Option<&str>,
    isrcs: &[String],
    fits: Option<bool>,
) -> Result<serde_json::Value> {
    Ok(match song_id {
        Some(id) => {
            ensure!(is_id(id), "Invalid Lyssna song");
            serde_json::json!({ "fits": fits, "songs": [id] })
        }
        None => {
            ensure!(!isrcs.is_empty(), "Spotify has no ISRC for this song");
            serde_json::json!({ "fits": fits, "isrcs": isrcs })
        }
    })
}

/// The account an admin uploads as for a while. Kept in memory only, so it
/// ends with the app, on sign-out or after four hours; the API honours it
/// only for admins.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ActAs {
    pub id: String,
    pub username: String,
    /// When it ends, Unix milliseconds.
    pub until: i64,
}

const ACT_AS_FOR: Duration = Duration::from_secs(4 * 60 * 60);
static ACT_AS: Mutex<Option<(ActAs, Instant)>> = Mutex::new(None);

pub fn act_as() -> Option<ActAs> {
    let mut chosen = ACT_AS.lock().unwrap_or_else(|error| error.into_inner());
    match chosen.as_ref() {
        Some((_, ends)) if Instant::now() >= *ends => {
            *chosen = None;
            None
        }
        other => other.map(|(act, _)| act.clone()),
    }
}

pub fn set_act_as(id: &str, username: &str) -> Result<ActAs> {
    ensure!(is_user_id(id), "Not a Lyssna user ID");
    let until = OffsetDateTime::now_utc() + ACT_AS_FOR;
    let act = ActAs {
        id: id.to_ascii_lowercase(),
        username: username.trim().to_owned(),
        until: (until.unix_timestamp_nanos() / 1_000_000) as i64,
    };
    *ACT_AS.lock().unwrap_or_else(|error| error.into_inner()) =
        Some((act.clone(), Instant::now() + ACT_AS_FOR));
    Ok(act)
}

pub fn clear_act_as() {
    *ACT_AS.lock().unwrap_or_else(|error| error.into_inner()) = None;
}

fn is_user_id(id: &str) -> bool {
    id.len() == 36
        && id.char_indices().all(|(at, c)| match at {
            8 | 13 | 18 | 23 => c == '-',
            _ => c.is_ascii_hexdigit(),
        })
}

/// The upload path, naming the chosen account when an admin uploads as one.
fn submissions_path(act: Option<&ActAs>) -> String {
    match act {
        Some(act) => format!("/v1/submissions?as={}", act.id),
        None => "/v1/submissions".to_owned(),
    }
}

#[derive(Debug, Deserialize, Serialize)]
pub struct ActAsMatch {
    pub id: String,
    pub username: String,
    #[serde(default)]
    pub reserved: bool,
}

/// Accounts an admin may act as: by part of the name or a user ID,
/// reserved accounts first.
pub fn find_act_as(client: &Client, query: &str) -> Result<Vec<ActAsMatch>> {
    let Some(token) = access_token(client)? else {
        bail!("Sign in to Lyssna first");
    };
    match exchange(client, Some(&token), || {
        client
            .get(format!("{API}/v1/users/act-as"))
            .query(&[("limit", "8"), ("q", query.trim())])
    })? {
        Ok(response) => Ok(response.json()?),
        Err(rejected) if rejected.status == StatusCode::FORBIDDEN => {
            bail!("Only admins can act as another account")
        }
        Err(rejected) => Err(rejected.into_error()),
    }
}

pub fn signed_in() -> bool {
    let mut cache = TOKENS.lock().unwrap_or_else(|error| error.into_inner());
    matches!(load_cached(&mut cache), Ok(Some(_)))
}

pub fn sign_out(client: &Client) -> Result<()> {
    clear_act_as();
    let mut cache = TOKENS.lock().unwrap_or_else(|error| error.into_inner());
    if let Some(tokens) = load_cached(&mut cache)? {
        // Best effort: the server session also expires on its own.
        let _ = keyed(client.post(format!("{API}/v1/auth/logout")))
            .bearer_auth(&tokens.access_token)
            .json(&serde_json::json!({}))
            .send();
    }
    forget_cached(&mut cache)
}

/// Lyssna found no Genius song for the title and artist asked for.
#[derive(Debug)]
pub struct GeniusNotFound;

impl std::fmt::Display for GeniusNotFound {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Genius has no lyrics for this song")
    }
}

impl std::error::Error for GeniusNotFound {}

pub const GENIUS_SIGN_IN: &str = "Sign in to Lyssna in Settings to use Genius";

fn seconds(retry_after: Option<&str>) -> Option<u64> {
    crate::lyric_sources::retry_seconds(retry_after?).filter(|seconds| *seconds > 0)
}

fn wait_text(retry_after: Option<&str>) -> Option<String> {
    Some(match seconds(retry_after)? {
        1 => "1 second".to_owned(),
        wait @ 2..=90 => format!("{wait} seconds"),
        wait => format!("{} minutes", wait.div_ceil(60)),
    })
}

/// Plain wording for the Genius routes' own errors; the rest fall back to
/// what every route answers.
fn genius_failure(rejected: Rejection) -> anyhow::Error {
    let wait = |busy: &str| match wait_text(rejected.retry_after.as_deref()) {
        Some(wait) => anyhow!("{busy}. Try again in {wait}"),
        None => anyhow!("{busy}. Try again in a moment"),
    };
    match (rejected.status, rejected.code.as_deref()) {
        (StatusCode::NOT_FOUND, _) => GeniusNotFound.into(),
        (StatusCode::TOO_MANY_REQUESTS, _) => wait("Too many Genius requests"),
        (StatusCode::SERVICE_UNAVAILABLE, _) => wait("Genius is busy"),
        (StatusCode::BAD_GATEWAY, _) => anyhow!("Genius could not be reached. Try again later"),
        (StatusCode::UNAUTHORIZED, code) if code != Some("invalid_key") => anyhow!(GENIUS_SIGN_IN),
        _ => rejected.into_error(),
    }
}

/// One request to Lyssna's Genius routes as the signed-in user.
fn genius_call(client: &Client, build: impl Fn() -> RequestBuilder) -> Result<serde_json::Value> {
    let Some(token) = access_token(client)? else {
        bail!(GENIUS_SIGN_IN);
    };
    Ok(exchange(client, Some(&token), build)?
        .map_err(genius_failure)?
        .json()?)
}

#[derive(Clone, Copy)]
pub enum GeniusRoute {
    /// Lyrics with italic and bold marked as U+E000…U+E003.
    Lyrics,
    /// Genius Romanizations' page for the song, in plain text.
    Romanized,
    /// The lyrics beside Genius's English translation, both plain; `original`
    /// and `english` are null when it has none or is already in English.
    Translation,
}

pub fn genius_lookup(
    client: &Client,
    route: GeniusRoute,
    song: &[(&str, String)],
) -> Result<serde_json::Value> {
    let (path, romanized) = match route {
        GeniusRoute::Lyrics => ("lyrics", None),
        GeniusRoute::Romanized => ("lyrics", Some(("romanized", "1"))),
        GeniusRoute::Translation => ("translation", None),
    };
    genius_call(client, || {
        client
            .get(format!("{API}/v1/genius/{path}"))
            .query(song)
            .query(&romanized.as_slice())
    })
}

fn genius_match_url(isrc: &str) -> Result<String> {
    let isrc = crate::local_isrc::normalize(isrc).context("Invalid ISRC")?;
    Ok(format!("{API}/v1/genius/matches/{isrc}"))
}

/// The Genius page Lyssna keeps for a recording, if any; a null `genius_id`
/// marks it as having none.
pub fn genius_match(client: &Client, isrc: &str) -> Result<Option<serde_json::Value>> {
    let url = genius_match_url(isrc)?;
    match genius_call(client, || client.get(&url)) {
        Ok(mut answer) => Ok(Some(answer["match"].take()).filter(|found| !found.is_null())),
        Err(error) if error.is::<GeniusNotFound>() => Ok(None),
        Err(error) => Err(error),
    }
}

/// Points every client at another Genius page for a recording, or, without
/// one, forgets the page so the next lookup searches again.
pub fn set_genius_match(
    client: &Client,
    isrc: &str,
    page: Option<serde_json::Value>,
) -> Result<()> {
    let url = genius_match_url(isrc)?;
    let Some(token) = access_token(client)? else {
        bail!(GENIUS_SIGN_IN);
    };
    let answer = exchange(client, Some(&token), || match &page {
        Some(page) => client.put(&url).json(page),
        None => client.delete(&url),
    })?;
    let Err(rejected) = answer else {
        return Ok(());
    };
    match (rejected.status, rejected.code.as_deref()) {
        (_, Some("match_locked")) => bail!("Only reviewers can change this Genius link"),
        (StatusCode::NOT_FOUND, _) if page.is_none() => Ok(()),
        (StatusCode::NOT_FOUND, _) => bail!("Genius has no lyrics on that page"),
        (StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY, _) => {
            bail!("Check the Genius link or song ID")
        }
        _ => Err(genius_failure(rejected)),
    }
}

/// The colours stored for these artists, which anyone may read.
pub fn voice_colors(client: &Client, names: &[String]) -> Result<serde_json::Value> {
    ensure!((1..=100).contains(&names.len()), "Invalid singer names");
    let query: Vec<(&str, &str)> = names.iter().map(|name| ("name", name.as_str())).collect();
    Ok(accepted(exchange(client, None, || {
        client.get(format!("{API}/v1/voice-colors")).query(&query)
    })?)?
    .json()?)
}

/// Genius's sections, lyrics fixes or a fresh draft for the creator's lines.
pub fn genius_align(client: &Client, body: &serde_json::Value) -> Result<serde_json::Value> {
    genius_call(client, || {
        client.post(format!("{API}/v1/genius/align")).json(body)
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn pulled_syncs_come_from_the_notice_or_the_author_credit() {
        let notice = serde_json::json!([
            { "kind": "lyrics.pulled", "payload": { "pull_id": PULL_ID } }
        ]);
        assert!(notified_of_pull(&notice));
        assert!(!notified_of_pull(&serde_json::json!([
            { "kind": "lyrics.pulled", "payload": { "pull_id": "other" } }
        ])));
        let credits = [serde_json::json!({ "pull": { "pull_id": PULL_ID, "author_id": "me" } })];
        assert!(authored_pulled(&credits, "me"));
        assert!(!authored_pulled(&credits, "someone-else"));
    }

    use super::*;

    #[test]
    fn an_upload_carries_what_the_creator_did() {
        let track = Track {
            name: "Song".into(),
            ..Default::default()
        };
        let recording = Recording {
            isrcs: vec!["USUM71703861".into()],
            spotify_id: None,
        };
        let mut upload = Upload {
            ttml: Some("<tt/>".into()),
            format: Some(FormatChoice {
                content_version: Some("clean".into()),
                ..Default::default()
            }),
            assist: Some(serde_json::json!({ "version": 1, "features": ["auto_split"] })),
            ..Default::default()
        };
        let mut body = upload.body(&track, &recording).unwrap();
        assert_eq!(body["content_version"], "clean");
        assert_eq!(body["assist"]["features"][0], "auto_split");
        assert_eq!(body["assist"]["tool"]["name"], "lyssna-desktop");
        let refused = Rejection {
            status: StatusCode::UNPROCESSABLE_ENTITY,
            retry_after: None,
            code: Some("invalid_assist".into()),
            message: None,
        };
        assert!(submission_update(&body, None)["assist"].is_object());
        assert!(drops_assist(&refused, &mut body));
        assert!(body.get("assist").is_none());
        assert!(!drops_assist(&refused, &mut body));
        upload.ttml = None;
        assert!(upload.body(&track, &recording).unwrap()["assist"].is_null());
    }

    #[test]
    fn uploads_go_to_the_chosen_account_until_cleared() {
        assert!(set_act_as("not-an-id", "Someone").is_err());
        let act = set_act_as("0B1C2D3E-4F50-6172-8394-A5B6C7D8E9F0", " Reserved ").unwrap();
        assert_eq!(act.id, "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0");
        assert_eq!(act.username, "Reserved");
        assert_eq!(act_as(), Some(act.clone()));
        assert_eq!(
            submissions_path(Some(&act)),
            "/v1/submissions?as=0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0"
        );
        clear_act_as();
        assert_eq!(act_as(), None);
        assert_eq!(submissions_path(None), "/v1/submissions");
    }

    #[test]
    fn review_requests_stay_on_the_review_routes() {
        let id = "0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44";
        let ok = |method, path: &str| review_request(method, path).is_ok();
        assert!(ok(ReviewMethod::Get, "/v1/queue?lane=priority&limit=50"));
        assert!(ok(
            ReviewMethod::Get,
            "/v1/submissions?status=all&limit=100&offset=100000"
        ));
        for query in [
            "status=pending&limit=100&offset=0",
            "status=all&limit=201&offset=0",
            "status=all&limit=100&offset=100001",
            "status=all&status=pending&limit=100&offset=0",
        ] {
            assert!(!ok(ReviewMethod::Get, &format!("/v1/submissions?{query}")));
        }
        assert!(ok(ReviewMethod::Get, &format!("/v1/submissions/{id}")));
        assert!(ok(ReviewMethod::Get, &format!("/v1/revisions/{id}/ttml")));
        assert!(ok(ReviewMethod::Put, &format!("/v1/submissions/{id}/ttml")));
        assert!(!ok(ReviewMethod::Put, &format!("/v1/revisions/{id}/ttml")));
        assert!(!ok(ReviewMethod::Put, "/v1/submissions/mine/ttml"));
        assert!(ok(
            ReviewMethod::Post,
            &format!("/v1/submissions/{id}/approve")
        ));
        assert!(ok(
            ReviewMethod::Post,
            &format!("/v1/submissions/{id}/request-changes")
        ));
        assert!(ok(
            ReviewMethod::Post,
            &format!("/v1/submissions/{id}/comments")
        ));
        assert!(ok(
            ReviewMethod::Post,
            &format!("/v1/submissions/{id}/restore-lines")
        ));
        assert!(ok(
            ReviewMethod::Post,
            &format!("/v1/submissions/{id}/review-lock")
        ));
        assert!(ok(
            ReviewMethod::Delete,
            &format!("/v1/submissions/{id}/review-lock")
        ));
        assert!(!ok(
            ReviewMethod::Delete,
            &format!("/v1/submissions/{id}/comments")
        ));
        assert!(ok(ReviewMethod::Get, "/v1/me/settings"));
        assert!(ok(ReviewMethod::Patch, "/v1/me/settings"));
        assert!(!ok(ReviewMethod::Get, "/v1/me/settings?user=me"));
        assert!(!ok(ReviewMethod::Delete, "/v1/me/settings"));
        assert!(!ok(ReviewMethod::Patch, "/v1/me"));
        assert!(!ok(ReviewMethod::Get, "/v1/queue?lane=links"));
        assert!(ok(
            ReviewMethod::Get,
            "/v1/submissions?status=open&limit=200&offset=0"
        ));
        assert!(!ok(
            ReviewMethod::Get,
            "/v1/submissions?status=rejected&limit=200&offset=0"
        ));
        assert!(ok(
            ReviewMethod::Get,
            "/v1/submissions/pending?limit=100&offset=100"
        ));
        assert!(!ok(ReviewMethod::Get, "/v1/submissions/pending?user=me"));
        assert!(ok(
            ReviewMethod::Get,
            "/v1/sync-queue?pool=3&offset=30&limit=30&hidden=true"
        ));
        assert!(!ok(ReviewMethod::Get, "/v1/sync-queue?pool=4"));
        assert!(ok(ReviewMethod::Post, "/v1/sync-queue/claims"));
        assert!(ok(
            ReviewMethod::Delete,
            &format!("/v1/sync-queue/claims/{id}")
        ));
        assert!(!ok(ReviewMethod::Delete, "/v1/sync-queue/claims/all"));
        assert!(ok(
            ReviewMethod::Put,
            "/v1/sync-queue/high-quality/USUM72012345"
        ));
        assert!(!ok(
            ReviewMethod::Put,
            "/v1/sync-queue/high-quality/usum72012345"
        ));
        assert!(!ok(ReviewMethod::Get, "/v1/queue?limit=5000"));
        assert!(!ok(ReviewMethod::Get, "/v1/me"));
        assert!(ok(ReviewMethod::Get, "/v1/me/submissions?limit=200"));
        assert!(ok(ReviewMethod::Get, "/v1/me/notifications?limit=200"));
        assert!(ok(ReviewMethod::Post, "/v1/me/notifications/read"));
        assert!(ok(ReviewMethod::Get, &format!("/v1/users/{id}")));
        assert!(ok(
            ReviewMethod::Get,
            &format!("/v1/submissions/{id}/timeline")
        ));
        assert!(ok(
            ReviewMethod::Get,
            "/v1/submissions?status=approved&limit=200&offset=0"
        ));
        assert!(ok(
            ReviewMethod::Get,
            &format!("/v1/users/{id}/contributions?limit=200&offset=200")
        ));
        assert!(!ok(
            ReviewMethod::Get,
            &format!("/v1/users/{id}/contributions?as={id}")
        ));
        assert!(!ok(ReviewMethod::Get, "/v1/me/notifications?offset=50"));
        assert!(!ok(ReviewMethod::Get, "/v1/me/submissions?status=all"));
        assert!(!ok(ReviewMethod::Get, "/v1/me/notifications?limit=999"));
        assert!(ok(
            ReviewMethod::Get,
            &format!("/v1/me/notifications?limit=50&unread=true&before={id}")
        ));
        assert!(!ok(ReviewMethod::Get, "/v1/me/submissions?unread=true"));
        assert!(!ok(ReviewMethod::Get, "/v1/me/notifications?before=x"));
        assert!(!ok(ReviewMethod::Post, "/v1/me/notifications"));
        assert!(!ok(ReviewMethod::Get, "/v1/users/someone"));
        assert!(ok(ReviewMethod::Put, "/v1/admin/syllables/words/beautiful"));
        assert!(!ok(
            ReviewMethod::Put,
            "/v1/admin/syllables/words/Beautiful"
        ));
        assert!(ok(ReviewMethod::Put, "/v1/admin/syllables/words/don't"));
        for word in ["don%27t", "'cause", "goin'", "don''t", ""] {
            let path = format!("/v1/admin/syllables/words/{word}");
            assert!(!ok(ReviewMethod::Put, &path), "{word}");
        }
        assert!(!ok(
            ReviewMethod::Get,
            "/v1/admin/syllables/words/beautiful"
        ));
        assert!(!ok(ReviewMethod::Get, "/v1/me/sessions"));
        assert!(!ok(
            ReviewMethod::Post,
            &format!("/v1/submissions/{id}/withdraw")
        ));
        assert!(!ok(ReviewMethod::Post, &format!("/v1/songs/{id}/revert")));
        assert!(!ok(ReviewMethod::Get, "/v1/submissions/../me"));
        assert!(!ok(ReviewMethod::Get, &format!("/v1/submissions/{id}?x=1")));
        assert!(!ok(ReviewMethod::Get, "//evil.example/v1/queue"));
        assert!(!ok(ReviewMethod::Get, "@evil.example/v1/queue"));
        assert!(ok(ReviewMethod::Put, "/v1/admin/format-check/styles"));
        assert!(ok(ReviewMethod::Put, "/v1/admin/format-check/album-styles"));
        assert!(ok(
            ReviewMethod::Get,
            "/v1/admin/format-check/album-styles?spotify_album_id=4yP0hdKOZPNshxUOjY0cZj"
        ));
        assert!(!ok(
            ReviewMethod::Get,
            "/v1/admin/format-check/album-styles?q=everything"
        ));
        assert!(ok(
            ReviewMethod::Delete,
            &format!("/v1/admin/format-check/album-styles/{id}")
        ));
        assert!(!ok(
            ReviewMethod::Delete,
            "/v1/admin/format-check/album-styles/all"
        ));
        assert!(ok(
            ReviewMethod::Put,
            "/v1/admin/format-check/spelling-regions"
        ));
        assert!(!ok(
            ReviewMethod::Put,
            "/v1/admin/format-check/rules/spelling"
        ));
        assert!(!ok(ReviewMethod::Put, "/v1/admin/format-check/enforce"));
        for method in [ReviewMethod::Put, ReviewMethod::Delete] {
            assert!(ok(method, "/v1/voice-colors/AC%2FDC"));
            assert!(!ok(method, "/v1/voice-colors/"));
            assert!(!ok(method, "/v1/voice-colors/AC/DC"));
            assert!(!ok(method, "/v1/voice-colors/Mira?x=1"));
        }
        assert!(!ok(ReviewMethod::Post, "/v1/voice-colors/Mira"));
    }

    #[test]
    fn only_the_sidebar_event_streams_are_followed() {
        let id = "0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44";
        assert!(review_stream("/v1/queue/events").is_ok());
        assert!(review_stream("/v1/sync-queue/events").is_ok());
        assert!(review_stream(&format!("/v1/submissions/{id}/review-lock/events")).is_ok());
        assert!(review_stream("/v1/me/sync/events").is_ok());
        assert!(review_stream("/v1/queue/events?x=1").is_err());
        assert!(review_stream("/v1/imports/x/events").is_err());
        assert!(review_stream("/v1/submissions/nope/review-lock/events").is_err());
        assert!(review_stream("//evil.example/v1/queue/events").is_err());
    }

    fn refused(status: u16, code: &str) -> super::Rejection {
        super::Rejection {
            status: reqwest::StatusCode::from_u16(status).unwrap(),
            retry_after: None,
            code: Some(code.to_owned()),
            message: None,
        }
    }

    #[test]
    fn only_a_refused_refresh_token_ends_the_sign_in() {
        assert!(super::ends_sign_in(&refused(400, "invalid_grant")));
        assert!(super::ends_sign_in(&refused(401, "invalid_grant")));
        for (status, code) in [
            (401, "invalid_key"),
            (401, "install_required"),
            (400, "bad_request"),
            (403, "app_suspended"),
            (429, "rate_limited"),
            (500, "invalid_grant"),
        ] {
            assert!(!super::ends_sign_in(&refused(status, code)), "{code}");
        }
    }

    #[test]
    fn a_limited_route_waits_alone_and_longer_each_time() {
        let route = |method, path: &str| {
            super::route(
                &method,
                &url::Url::parse(&format!("{}{path}", super::API)).unwrap(),
            )
        };
        let get = reqwest::Method::GET;
        let id = "0b9f6c1e-8a51-4e8f-9a52-3a1f0d6e2c44";
        assert_eq!(
            route(get.clone(), &format!("/v1/submissions/{id}?x=1")),
            "GET /v1/submissions/*"
        );
        assert_ne!(
            route(get.clone(), "/v1/queue"),
            route(reqwest::Method::POST, "/v1/queue")
        );
        let first = super::next_pause(None, None);
        assert_eq!(first, super::FIRST_PAUSE);
        assert_eq!(super::next_pause(Some(first), None), first * 2);
        assert_eq!(super::next_pause(Some(first), Some(5)).as_secs(), 5);
        assert_eq!(
            super::next_pause(Some(super::LONGEST_PAUSE), None),
            super::LONGEST_PAUSE
        );
    }

    #[test]
    fn oversized_lyrics_are_refused_before_sending() {
        let body = |size: usize| serde_json::json!({ "ttml": "a".repeat(size) });
        assert!(super::check_size(&body(super::LARGEST_TTML)).is_ok());
        assert!(super::check_size(&body(super::LARGEST_TTML + 1)).is_err());
        assert!(super::check_size(&serde_json::json!({ "instrumental": true })).is_ok());
    }

    #[test]
    fn an_expired_access_token_is_worth_a_retry() {
        assert!(super::wants_fresh_token(&refused(401, "unauthorized")));
        assert!(!super::wants_fresh_token(&refused(401, "invalid_key")));
        assert!(!super::wants_fresh_token(&refused(401, "install_required")));
        assert!(!super::wants_fresh_token(&refused(403, "forbidden")));
    }

    #[test]
    fn a_resend_names_the_version_it_was_made_from() {
        let body = serde_json::json!({
            "ttml": "<tt/>",
            "title": "Song",
            "links": [],
            "content_version": "clean",
        });
        assert_eq!(
            super::submission_update(&body, Some("rev")),
            serde_json::json!({
                "ttml": "<tt/>",
                "content_version": "clean",
                "expected_head_revision_id": "rev",
            })
        );
        assert_eq!(
            super::submission_update(&body, None),
            serde_json::json!({ "ttml": "<tt/>", "content_version": "clean" })
        );
    }

    #[test]
    fn sign_in_url_carries_the_desktop_request() {
        let url = sign_in_url("proj1", "http://127.0.0.1:5000/cb", "verifier", "state").unwrap();
        assert_eq!(url.host_str(), Some("lyssna.org"));
        assert_eq!(url.path(), "/authorize");
        let query: Vec<(String, String)> = url.query_pairs().into_owned().collect();
        assert!(query.contains(&("client_id".into(), "proj1".into())));
        assert!(query.contains(&("redirect_uri".into(), "http://127.0.0.1:5000/cb".into())));
        assert!(query.contains(&("code_challenge".into(), challenge("verifier"))));
        assert!(query.contains(&("code_challenge_method".into(), "S256".into())));
        assert!(query.contains(&("state".into(), "state".into())));
        assert!(
            !query
                .iter()
                .any(|(key, _)| key == "client" || key == "scope")
        );
    }

    #[test]
    fn creating_an_account_returns_to_the_desktop_request() {
        let sign_in =
            sign_in_url("proj1", "http://127.0.0.1:5000/cb", "verifier", "state").unwrap();
        let url = super::register_url(&sign_in).unwrap();
        assert_eq!(url.path(), "/register");
        let (_, back) = url.query_pairs().next().unwrap();
        assert!(back.starts_with("/authorize?"));
        assert_eq!(url.join(&back).unwrap(), sign_in);
    }

    #[test]
    fn acting_as_someone_reads_only_their_syncs_and_notices() {
        use super::{ReviewMethod::*, acted_for, review_request};
        let act = super::ActAs {
            id: "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0".into(),
            username: "Someone".into(),
            until: 0,
        };
        let sent = |method, path: &str, act| {
            acted_for(method, review_request(method, path).unwrap(), act).to_string()
        };
        let suffix = format!("as={}", act.id);
        assert!(sent(Get, "/v1/me/submissions?limit=200", Some(&act)).ends_with(&suffix));
        assert!(sent(Get, "/v1/me/notifications?limit=200", Some(&act)).ends_with(&suffix));
        assert!(!sent(Get, "/v1/queue?limit=200", Some(&act)).contains("as="));
        assert!(!sent(Post, "/v1/me/notifications/read", Some(&act)).contains("as="));
        assert!(!sent(Get, "/v1/me/submissions?limit=200", None).contains("as="));
    }

    #[test]
    fn callback_requires_matching_state_and_path() {
        assert_eq!(callback_code("/cb?code=abc&state=s1", "s1").unwrap(), "abc");
        assert!(callback_code("/cb?code=abc&state=other", "s1").is_err());
        assert!(callback_code("/other?code=abc&state=s1", "s1").is_err());
        assert!(callback_code("/cb?code=abc&code=def&state=s1", "s1").is_err());
        assert!(callback_code("/cb?state=s1", "s1").is_err());
        assert!(callback_code("/cb?code=&state=s1", "s1").is_err());
    }

    #[test]
    fn token_expiry_reads_go_timestamps() {
        let tokens: Tokens = TokenPair {
            access_token: "a".into(),
            access_expires_at: "2026-11-18T10:00:00.123456789Z".into(),
            refresh_token: "r".into(),
            refresh_expires_at: "2026-12-18T10:00:00+01:00".into(),
        }
        .try_into()
        .unwrap();
        assert_eq!(
            tokens.refresh_expires_at - tokens.access_expires_at,
            30 * 86_400 - 3_600
        );
    }

    #[test]
    fn me_reads_the_username() {
        let me: MeResponse = serde_json::from_str(
            r#"{"user":{"id":"u1","username":"Arashii","role":"admin","reputation":5,
                "email_verified":true,"avatar_source":"discord","identities":["discord"]},"tier":{"level":0,"name":"New"}}"#,
        )
        .unwrap();
        assert_eq!(me.user.username, "Arashii");
        assert_eq!(me.user.identities, ["discord"]);
        assert_eq!(me.user.avatar_url, None);
        assert_eq!(me.tier.name, "New");
    }

    fn by_isrc(isrc: &str) -> Recording {
        Recording {
            isrcs: vec![isrc.into()],
            spotify_id: None,
        }
    }

    #[test]
    fn a_spotify_link_filed_under_another_song_comes_off_the_submission() {
        let conflict = Rejection {
            status: StatusCode::CONFLICT,
            code: Some("links_conflict".into()),
            message: None,
            retry_after: None,
        };
        let isrc = serde_json::json!({ "platform": "isrc", "external_id": "GBAHT0600097" });
        let mut body = serde_json::json!({ "links": [
            isrc,
            { "platform": "spotify", "external_id": "4cOdK2wGLETKBW3PvgPWqT" },
        ] });
        assert!(drops_spotify_link(&conflict, &mut body));
        assert_eq!(body["links"], serde_json::json!([isrc]));
        assert!(!drops_spotify_link(&conflict, &mut body));
    }

    #[test]
    fn submission_names_the_isrc_and_the_spotify_id() {
        let track = Track {
            id: Some("4cOdK2wGLETKBW3PvgPWqT".into()),
            name: "Uprising".into(),
            artists: vec![crate::model::Artist {
                name: "Muse".into(),
                ..Default::default()
            }],
            ..Track::default()
        };
        let body = submission_body(
            Some(r#"<tt><head><metadata><meta key="spotifyId" value="4cOdK2wGLETKBW3PvgPWqT"/><meta key="musicName" value="Uprising"/></metadata></head></tt>"#),
            &track,
            &Recording {
                isrcs: vec![
                    "gb-aht-06-00097".into(),
                    "GBAHT0600097".into(),
                    "GBAHT0600098".into(),
                    "not-an-isrc".into(),
                ],
                spotify_id: Some("4cOdK2wGLETKBW3PvgPWqT".into()),
            },
            None,
        )
        .unwrap();
        assert_eq!(
            body["links"],
            serde_json::json!([
                { "platform": "isrc", "external_id": "GBAHT0600097" },
                { "platform": "spotify", "external_id": "4cOdK2wGLETKBW3PvgPWqT" },
            ])
        );
        assert!(submission_body(Some("<tt/>"), &track, &Recording::default(), None).is_err());
        let ttml = body["ttml"].as_str().unwrap();
        assert!(!ttml.contains("4cOdK2wGLETKBW3PvgPWqT"));
        assert!(ttml.contains(r#"key="musicName" value="Uprising""#));
        assert_eq!(
            body["extra_isrcs"],
            serde_json::json!(["GBAHT0600097", "GBAHT0600098"])
        );
        assert_eq!(body["title"], "Uprising");
        assert_eq!(body["artists"][0], "Muse");
        assert!(body.get("album").is_none());

        let local = Track {
            is_local: true,
            ..track
        };
        assert!(submission_body(Some("<tt/>"), &local, &Recording::default(), None).is_err());
    }

    #[test]
    fn the_key_header_is_sent_only_when_there_is_a_key() {
        let client = Client::new();
        let with = with_key(client.get("https://api.lyssna.org/v1/me"), "pk_test")
            .build()
            .unwrap();
        assert_eq!(with.headers()["Lyssna-Key"], "pk_test");
        let without = with_key(client.get("https://api.lyssna.org/v1/me"), "")
            .build()
            .unwrap();
        assert!(without.headers().get("Lyssna-Key").is_none());
    }

    #[test]
    fn authored_at_keeps_only_dates_the_api_accepts() {
        let now = OffsetDateTime::parse("2026-11-19T12:00:00Z", &Rfc3339).unwrap();
        assert_eq!(
            authored_at("2026-05-01T10:00:00+02:00", now).as_deref(),
            Some("2026-05-01T08:00:00Z")
        );
        assert_eq!(
            authored_at("2015-01-01T00:00:00Z", now).as_deref(),
            Some("2015-01-01T00:00:00Z")
        );
        assert!(authored_at("2014-12-31T23:59:59Z", now).is_none());
        assert!(authored_at("1970-01-01T00:00:00Z", now).is_none());
        assert!(authored_at("2026-11-20T00:00:00Z", now).is_none());
        assert!(authored_at("2026-11-19T11:59:30Z", now).is_none());
        assert!(authored_at("2026-11-19T11:58:00Z", now).is_some());
        assert!(authored_at("yesterday", now).is_none());
    }

    #[test]
    fn winter_marks_name_the_song_or_else_its_isrcs() {
        let song = "0b7e2f7c-1d2a-4c55-9a7e-2d8b6a1f3c11";
        assert_eq!(
            winter_body(Some(song), &["USRC17607839".into()], Some(true)).unwrap(),
            serde_json::json!({"fits": true, "songs": [song]})
        );
        assert_eq!(
            winter_body(None, &["USRC17607839".into()], None).unwrap(),
            serde_json::json!({"fits": null, "isrcs": ["USRC17607839"]})
        );
        assert!(winter_body(None, &[], Some(false)).is_err());
        assert!(winter_body(Some("../x"), &[], Some(false)).is_err());
    }

    #[test]
    fn instrumental_marks_name_every_isrc_and_can_be_taken_back() {
        let isrcs = vec!["USUM71900001".to_owned(), "GBUM71900002".to_owned()];
        assert_eq!(
            instrumental_body(&isrcs, Some(true)),
            serde_json::json!({"instrumental": true, "isrcs": ["USUM71900001", "GBUM71900002"]})
        );
        assert_eq!(
            instrumental_body(&isrcs, None)["instrumental"],
            serde_json::Value::Null
        );
    }

    #[test]
    fn a_song_without_lyrics_is_submitted_as_instrumental_with_its_isrcs() {
        let track = Track {
            id: Some("4cOdK2wGLETKBW3PvgPWqT".into()),
            name: "Theme".into(),
            ..Track::default()
        };
        let body = submission_body(None, &track, &by_isrc("GBAHT0600097"), None).unwrap();
        assert_eq!(body["instrumental"], true);
        assert!(body.get("ttml").is_none());
        assert_eq!(body["extra_isrcs"][0], "GBAHT0600097");
        assert!(submission_body(None, &track, &Recording::default(), None).is_err());
    }

    #[test]
    fn submission_carries_a_valid_authored_date_only() {
        let track = Track {
            id: Some("4cOdK2wGLETKBW3PvgPWqT".into()),
            ..Track::default()
        };
        let isrcs = by_isrc("GBAHT0600097");
        let body = submission_body(
            Some("<tt/>"),
            &track,
            &isrcs,
            Some("2024-03-01T09:30:00.000Z"),
        )
        .unwrap();
        assert_eq!(body["authored_at"], "2024-03-01T09:30:00Z");
        let early =
            submission_body(Some("<tt/>"), &track, &isrcs, Some("2001-01-01T00:00:00Z")).unwrap();
        assert!(early.get("authored_at").is_none());
        let none = submission_body(Some("<tt/>"), &track, &isrcs, None).unwrap();
        assert!(none.get("authored_at").is_none());
    }

    #[test]
    fn api_errors_get_plain_wording() {
        let forbidden = StatusCode::FORBIDDEN;
        for code in [
            "token_app_mismatch",
            "insufficient_scope",
            "app_suspended",
            "blocked",
        ] {
            assert!(friendly(forbidden, Some(code), None).is_some(), "{code}");
        }
        assert!(friendly(StatusCode::UNAUTHORIZED, Some("invalid_key"), None).is_some());
        assert!(friendly(forbidden, Some("something_else"), None).is_none());
        assert!(friendly(forbidden, None, None).is_none());
        assert_eq!(
            friendly(StatusCode::TOO_MANY_REQUESTS, None, Some("12")).as_deref(),
            Some("Lyssna is busy. Try again in 12 seconds")
        );
        assert_eq!(
            friendly(StatusCode::TOO_MANY_REQUESTS, None, Some("soon")).as_deref(),
            Some("Lyssna is busy. Try again in a moment")
        );
    }

    #[test]
    fn submission_reads_what_lyssna_made_of_it() {
        let submission: Submission = serde_json::from_str(
            r#"{"id":"s1","song_id":"x","song_title":"Uprising","kind":"new","status":"pending","priority":false}"#,
        )
        .unwrap();
        assert_eq!(submission.status, "pending");
        assert_eq!(submission.kind, "new");
    }

    #[test]
    fn an_apple_credit_lyssna_refuses_comes_off_the_submission() {
        let refused = |code: &str| Rejection {
            status: StatusCode::UNPROCESSABLE_ENTITY,
            retry_after: None,
            code: Some(code.into()),
            message: None,
        };
        let mut body = serde_json::json!({"ttml": "<tt/>", "apple_original": {"apple_id": "1"}});
        assert!(drops_apple_credit(
            &refused("apple_not_word_synced"),
            &mut body
        ));
        assert!(body.get("apple_original").is_none());
        assert!(!drops_apple_credit(
            &refused("apple_not_word_synced"),
            &mut body
        ));
        let mut other = serde_json::json!({"apple_original": {}});
        assert!(!drops_apple_credit(&refused("no_changes"), &mut other));
        assert!(other.get("apple_original").is_some());
    }

    #[test]
    fn the_open_submission_limit_says_what_to_do() {
        let refused = |message: &str, retry_after: Option<&str>| {
            submit_failure(Rejection {
                status: StatusCode::TOO_MANY_REQUESTS,
                retry_after: retry_after.map(str::to_owned),
                code: Some("open_limit".into()),
                message: Some(message.into()),
            })
            .to_string()
        };
        assert_eq!(
            refused(
                "you have 3 open submissions; your tier allows 3",
                Some("60")
            ),
            "You have 3 submissions waiting for review, and your account can have 3 open at a time. Submit this once a reviewer approves or rejects one of them. The limit goes up as more of your lyrics are approved"
        );
        assert!(
            refused("you have 1 open submissions; your tier allows 1", None)
                .starts_with("You already have a submission waiting for review, and your account can have 1 open at a time.")
        );
        assert!(refused("something else", None).starts_with("You have as many submissions"));
        let fast = submit_failure(Rejection {
            status: StatusCode::TOO_MANY_REQUESTS,
            retry_after: Some("12".into()),
            code: Some("rate_limited".into()),
            message: None,
        });
        assert_eq!(
            fast.to_string(),
            "You're submitting too quickly. Try again in 12 seconds"
        );
    }

    #[test]
    fn genius_errors_get_plain_wording() {
        let rejected = |status: StatusCode, code: &str, retry_after: Option<&str>| Rejection {
            status,
            retry_after: retry_after.map(str::to_owned),
            code: Some(code.into()),
            message: Some("server wording".into()),
        };
        let text = |status, code, retry_after| {
            genius_failure(rejected(status, code, retry_after)).to_string()
        };
        assert!(
            genius_failure(rejected(StatusCode::NOT_FOUND, "genius_not_found", None))
                .is::<GeniusNotFound>()
        );
        assert_eq!(
            text(StatusCode::TOO_MANY_REQUESTS, "rate_limited", Some("15")),
            "Too many Genius requests. Try again in 15 seconds"
        );
        assert_eq!(
            text(StatusCode::SERVICE_UNAVAILABLE, "genius_busy", None),
            "Genius is busy. Try again in a moment"
        );
        assert_eq!(
            text(StatusCode::BAD_GATEWAY, "genius_unavailable", None),
            "Genius could not be reached. Try again later"
        );
        assert_eq!(
            text(StatusCode::UNAUTHORIZED, "unauthorized", None),
            GENIUS_SIGN_IN
        );
        assert_eq!(
            text(StatusCode::UNAUTHORIZED, "invalid_key", None),
            "This copy of Lyssna has an invalid API key. Update the app"
        );
        assert_eq!(
            text(StatusCode::FORBIDDEN, "insufficient_scope", None),
            "This sign-in cannot do that. Sign in again from Settings"
        );
        assert_eq!(
            text(StatusCode::PAYLOAD_TOO_LARGE, "too_large", None),
            "server wording"
        );
    }
}
