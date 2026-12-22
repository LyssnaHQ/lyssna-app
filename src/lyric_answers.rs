//! What api.lyssna.org answered, kept for as long as each answer says it
//! holds, and the lyric sources to leave alone for a while. In memory only:
//! the lyrics themselves are saved by `lyrics::SourceCache`.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use anyhow::{Result, bail};

use crate::lyric_sources::{Busy, Missing, refused, retry_after};

const MOST_KEPT: usize = 100;
const DEFAULT_AGE: Duration = Duration::from_secs(60);
const LONGEST_PAUSE: Duration = Duration::from_secs(86_401);
/// How long a source that had no lyrics for a song isn't asked again.
const MISS: Duration = Duration::from_secs(300);

/// One answer from the API, without the connection it came over.
pub(crate) struct Reply {
    pub status: u16,
    pub etag: Option<String>,
    pub cache_control: String,
    pub age: u64,
    pub retry_after: Option<Duration>,
    pub body: String,
}

impl Reply {
    pub(crate) fn read(response: reqwest::blocking::Response) -> Result<Self> {
        let header = |name: reqwest::header::HeaderName| {
            response
                .headers()
                .get(name)
                .and_then(|value| value.to_str().ok())
                .map(str::to_owned)
        };
        Ok(Self {
            status: response.status().as_u16(),
            etag: header(reqwest::header::ETAG),
            cache_control: header(reqwest::header::CACHE_CONTROL).unwrap_or_default(),
            age: header(reqwest::header::AGE)
                .and_then(|age| age.trim().parse().ok())
                .unwrap_or(0),
            retry_after: retry_after(response.headers()),
            body: response.text()?,
        })
    }

    fn max_age(&self) -> Option<Duration> {
        self.cache_control
            .split(',')
            .find_map(|part| part.trim().strip_prefix("max-age="))
            .and_then(|seconds| seconds.trim().parse().ok())
            .map(Duration::from_secs)
    }
}

struct Kept {
    /// `None` when the answer was that there is nothing.
    body: Option<String>,
    /// Whether the answer said Apple Music has nothing either.
    apple_none: bool,
    etag: Option<String>,
    max_age: Duration,
    fresh_until: Instant,
    used: Instant,
}

#[derive(Default)]
struct Answers {
    kept: HashMap<String, Kept>,
    cooling: HashMap<String, Instant>,
    /// Set once the day's Apple Music lookups are used up.
    apple_paused: Option<Instant>,
    /// Counts clears, so an answer asked for before one isn't kept after it.
    cleared: u64,
}

static ANSWERS: LazyLock<Mutex<Answers>> = LazyLock::new(Mutex::default);

fn answers() -> MutexGuard<'static, Answers> {
    ANSWERS.lock().unwrap_or_else(|error| error.into_inner())
}

/// The next lookups ask again, whatever was kept.
pub(crate) fn forget_all() {
    let mut answers = answers();
    answers.kept.clear();
    answers.cooling.clear();
    answers.cleared += 1;
}

/// Whether a kept answer for lookups under this path says Apple Music has
/// no lyrics for the song.
pub(crate) fn apple_has_none(path: &str) -> bool {
    answers()
        .kept
        .iter()
        .any(|(url, kept)| kept.apple_none && url.contains(path))
}

/// The body at `url`, `None` for a 404. A kept answer is used while fresh,
/// checked by its ETag after that, and still served when asking fails.
/// `anew` asks past both.
pub(crate) fn ask(
    url: &str,
    anew: bool,
    send: impl FnOnce(Option<&str>) -> Result<Reply>,
) -> Result<Option<String>> {
    let now = Instant::now();
    let apple = url.contains("source=apple_music");
    let (etag, stale, cleared) = {
        let mut answers = answers();
        let cooling = answers
            .cooling
            .get(url)
            .copied()
            .and_then(|until| until.checked_duration_since(now));
        let paused = apple && answers.apple_paused.is_some_and(|until| until > now);
        let cleared = answers.cleared;
        let kept = answers.kept.get_mut(url);
        if let Some(kept) = kept.as_ref()
            && !anew
            && kept.fresh_until > now
        {
            let body = kept.body.clone();
            if let Some(kept) = answers.kept.get_mut(url) {
                kept.used = now;
            }
            return Ok(body);
        }
        let stale = kept.as_ref().and_then(|kept| kept.body.clone());
        if paused || cooling.is_some() {
            if stale.is_some() {
                return Ok(stale);
            }
            if paused {
                bail!("Today's Apple Music lookups are used up");
            }
            return Err(Busy {
                message: "Lyssna is busy".into(),
                wait: cooling.unwrap_or_default(),
            }
            .into());
        }
        let etag = kept.filter(|_| !anew).and_then(|kept| kept.etag.clone());
        (etag, stale, cleared)
    };
    let reply = match send(etag.as_deref()) {
        Ok(reply) => reply,
        Err(error) => return stale.map(Some).ok_or(error),
    };
    let mut answers = answers();
    let max_age = reply.max_age();
    let apple_none = reply.body.contains("\"apple_music\":\"none\"");
    let body = match reply.status {
        304 => {
            let Some(kept) = answers.kept.get_mut(url) else {
                // Cleared while asking; what was checked still holds.
                return Ok(stale);
            };
            kept.max_age = max_age.unwrap_or(kept.max_age);
            kept.fresh_until = now + kept.max_age.saturating_sub(Duration::from_secs(reply.age));
            kept.used = now;
            return Ok(kept.body.clone());
        }
        404 => None,
        200..=299 => Some(reply.body),
        status => {
            let error = refused("Lyssna", status, reply.retry_after);
            if let Some(busy) = error.downcast_ref::<Busy>() {
                if apple && status == 429 && reply.body.contains("\"daily_cap\"") {
                    answers.apple_paused =
                        reply.retry_after.map(|wait| now + wait.min(LONGEST_PAUSE));
                }
                let until = now + busy.wait;
                answers.cooling.retain(|_, until| *until > now);
                answers.cooling.insert(url.to_owned(), until);
                if stale.is_some() {
                    return Ok(stale);
                }
            }
            return Err(error);
        }
    };
    if !reply.cache_control.contains("no-store") && answers.cleared == cleared {
        let max_age = max_age.unwrap_or(DEFAULT_AGE);
        answers.kept.insert(
            url.to_owned(),
            Kept {
                body: body.clone(),
                apple_none,
                etag: reply.etag,
                max_age,
                fresh_until: now + max_age.saturating_sub(Duration::from_secs(reply.age)),
                used: now,
            },
        );
        if answers.kept.len() > MOST_KEPT
            && let Some(oldest) = answers
                .kept
                .iter()
                .min_by_key(|(_, kept)| kept.used)
                .map(|(url, _)| url.clone())
        {
            answers.kept.remove(&oldest);
        }
    }
    Ok(body)
}

// ------------------------------------------------------ misses per source

struct Remembered {
    until: Instant,
    message: String,
    busy: bool,
}

static MISSES: LazyLock<Mutex<HashMap<String, Remembered>>> = LazyLock::new(Mutex::default);

fn misses() -> MutexGuard<'static, HashMap<String, Remembered>> {
    MISSES.lock().unwrap_or_else(|error| error.into_inner())
}

/// The failure a source gave for this song, while it still holds.
pub(crate) fn remembered(key: &str) -> Option<anyhow::Error> {
    let misses = misses();
    let miss = misses.get(key)?;
    let wait = miss.until.checked_duration_since(Instant::now())?;
    let message = miss.message.clone();
    Some(if miss.busy {
        Busy { message, wait }.into()
    } else {
        Missing(message).into()
    })
}

/// Keeps a confirmed miss, or a refusal for as long as the source asked.
pub(crate) fn remember(key: &str, error: &anyhow::Error) {
    let (wait, busy) = if let Some(busy) = error.downcast_ref::<Busy>() {
        (busy.wait, true)
    } else if error.is::<Missing>() {
        (MISS, false)
    } else {
        return;
    };
    let now = Instant::now();
    let mut misses = misses();
    misses.retain(|_, miss| miss.until > now);
    misses.insert(
        key.to_owned(),
        Remembered {
            until: now + wait,
            message: error.to_string(),
            busy,
        },
    );
}

/// Forgets the misses of one song, or with `None` all of them.
pub(crate) fn forget_misses(song: Option<&str>) {
    misses().retain(|key, _| song.is_some_and(|song| !key.ends_with(song)));
}

/// One lookup per song and source at a time: a second one waits, then finds
/// what the first saved.
pub(crate) fn turn(key: &str) -> Arc<Mutex<()>> {
    static TURNS: LazyLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = LazyLock::new(Mutex::default);
    let mut turns = TURNS.lock().unwrap_or_else(|error| error.into_inner());
    turns.retain(|_, turn| Arc::strong_count(turn) > 1);
    turns.entry(key.to_owned()).or_default().clone()
}

// --------------------------------------------------------- iTunes search

/// Apple's public search allows about 20 requests a minute.
const SEARCHES_PER_MINUTE: usize = 15;
const SEARCH_BACK_OFF: Duration = Duration::from_secs(300);

#[derive(Default)]
pub(crate) struct SearchPace {
    asked: VecDeque<Instant>,
    blocked_until: Option<Instant>,
}

pub(crate) static SEARCHES: LazyLock<Mutex<SearchPace>> = LazyLock::new(Mutex::default);

impl SearchPace {
    /// Whether a search may go out now; one that may is counted.
    pub(crate) fn take(&mut self, now: Instant) -> bool {
        if self.blocked_until.is_some_and(|until| until > now) {
            return false;
        }
        while self
            .asked
            .front()
            .is_some_and(|at| now.duration_since(*at) >= Duration::from_secs(60))
        {
            self.asked.pop_front();
        }
        if self.asked.len() >= SEARCHES_PER_MINUTE {
            return false;
        }
        self.asked.push_back(now);
        true
    }

    pub(crate) fn back_off(&mut self, now: Instant, asked: Option<Duration>) {
        self.blocked_until = Some(now + asked.unwrap_or_default().max(SEARCH_BACK_OFF));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(status: u16, body: &str, cache_control: &str) -> Reply {
        Reply {
            status,
            etag: Some("\"a\"".into()),
            cache_control: cache_control.into(),
            age: 0,
            retry_after: None,
            body: body.into(),
        }
    }
    fn unasked(_: Option<&str>) -> Result<Reply> {
        panic!("asked while the answer was fresh")
    }

    #[test]
    fn answers_are_kept_for_as_long_as_they_hold() {
        let url = "test:fresh";
        let first = ask(url, false, |etag| {
            assert!(etag.is_none());
            Ok(reply(200, "one", "private, max-age=60"))
        });
        assert_eq!(first.unwrap().as_deref(), Some("one"));
        assert_eq!(ask(url, false, unasked).unwrap().as_deref(), Some("one"));
        let anew = ask(url, true, |etag| {
            assert!(etag.is_none());
            Ok(reply(404, "", "max-age=60"))
        });
        assert_eq!(anew.unwrap(), None);
        assert_eq!(ask(url, false, unasked).unwrap(), None);
    }

    #[test]
    fn an_old_answer_is_checked_by_its_tag_and_survives_a_failure() {
        let url = "test:stale";
        ask(url, false, |_| Ok(reply(200, "one", "max-age=0"))).unwrap();
        let same = ask(url, false, |etag| {
            assert_eq!(etag, Some("\"a\""));
            Ok(reply(304, "", "max-age=0"))
        });
        assert_eq!(same.unwrap().as_deref(), Some("one"));
        let offline = ask(url, false, |_| Err(anyhow::anyhow!("offline")));
        assert_eq!(offline.unwrap().as_deref(), Some("one"));
        let gone = ask(url, false, |_| Ok(reply(404, "", "max-age=0")));
        assert_eq!(gone.unwrap(), None);
        assert!(ask(url, false, |_| Err(anyhow::anyhow!("offline"))).is_err());
    }

    #[test]
    fn a_refused_lookup_waits_before_asking_again() {
        let url = "test:busy";
        let error = ask(url, false, |_| Ok(reply(429, "", ""))).unwrap_err();
        assert!(crate::lyric_sources::unreachable(&error));
        let error = ask(url, false, unasked).unwrap_err();
        assert!(error.is::<Busy>());
    }

    #[test]
    fn misses_are_remembered_per_song() {
        remember("apple/miss-song", &Missing("none".into()).into());
        remember("apple/miss-other", &Missing("none".into()).into());
        remember("apple/miss-odd", &anyhow::anyhow!("no session yet"));
        assert!(remembered("apple/miss-song").unwrap().is::<Missing>());
        assert!(remembered("apple/miss-odd").is_none());
        forget_misses(Some("miss-song"));
        assert!(remembered("apple/miss-song").is_none());
        assert!(remembered("apple/miss-other").is_some());
    }

    #[test]
    fn searches_keep_to_apples_pace() {
        let mut pace = SearchPace::default();
        let now = Instant::now();
        for _ in 0..SEARCHES_PER_MINUTE {
            assert!(pace.take(now));
        }
        assert!(!pace.take(now));
        let later = now + Duration::from_secs(61);
        assert!(pace.take(later));
        pace.back_off(later, None);
        assert!(!pace.take(later + Duration::from_secs(299)));
        assert!(pace.take(later + Duration::from_secs(301)));
    }
}
