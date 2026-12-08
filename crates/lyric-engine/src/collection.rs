//! Playlist / collection filtering, natural sorting, and deterministic FNV shuffle.

use std::cmp::Ordering;

const MINUTE_MS: f64 = 60_000.0;
const YEAR_MS: f64 = 365.25 * 86_400_000.0;

#[derive(Clone, Debug)]
pub struct TrackRow {
    pub uri: String,
    pub name: String,
    pub album: String,
    pub artists: String,
    pub genres: Vec<String>,
    pub duration_ms: f64,
    pub release_ms: Option<f64>,
    pub added_ms: Option<f64>,
    pub plays: Option<f64>,
}

/// FNV-1a over UTF-16 code units, matching JavaScript's `Math.imul` shuffle key.
pub fn shuffle_key(seed: i32, uri: &str, index: usize) -> u32 {
    let mut hash: u32 = 2_166_136_261_u32 ^ (seed as u32);
    let key = format!("{uri}:{index}");
    for unit in key.encode_utf16() {
        hash = (hash ^ unit as u32).wrapping_mul(16_777_619);
    }
    hash
}

/// Case-insensitive natural comparison (numbers ordered numerically: "2" < "10").
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let mut ai = a.chars().peekable();
    let mut bi = b.chars().peekable();
    loop {
        match (ai.peek().copied(), bi.peek().copied()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(ac), Some(bc)) if ac.is_ascii_digit() && bc.is_ascii_digit() => {
                let mut a_digits = String::new();
                while let Some(&c) = ai.peek() {
                    if !c.is_ascii_digit() {
                        break;
                    }
                    a_digits.push(c);
                    ai.next();
                }
                let mut b_digits = String::new();
                while let Some(&c) = bi.peek() {
                    if !c.is_ascii_digit() {
                        break;
                    }
                    b_digits.push(c);
                    bi.next();
                }
                let a_trimmed = a_digits.trim_start_matches('0');
                let b_trimmed = b_digits.trim_start_matches('0');
                let ord = a_trimmed
                    .len()
                    .cmp(&b_trimmed.len())
                    .then_with(|| a_trimmed.cmp(b_trimmed));
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            (Some(ac), Some(bc)) => {
                ai.next();
                bi.next();
                let ord = ac.to_lowercase().cmp(bc.to_lowercase());
                if ord != Ordering::Equal {
                    return ord;
                }
            }
        }
    }
}

fn length_band(name: &str) -> Option<(f64, f64)> {
    match name {
        "under3" => Some((0.0, 3.0 * MINUTE_MS)),
        "3to5" => Some((3.0 * MINUTE_MS, 5.0 * MINUTE_MS)),
        "5to10" => Some((5.0 * MINUTE_MS, 10.0 * MINUTE_MS)),
        "over10" => Some((10.0 * MINUTE_MS, f64::INFINITY)),
        _ => None,
    }
}

#[allow(clippy::too_many_arguments)]
pub fn filter_sort_indices(
    rows: &[TrackRow],
    query: &str,
    genre: &str,
    age: &str,
    length: &str,
    sort: &str,
    seed: i32,
    now_ms: f64,
) -> Vec<u32> {
    let needle = query.trim().to_lowercase();
    let band = length_band(length);

    let mut kept: Vec<usize> = rows
        .iter()
        .enumerate()
        .filter(|(_, row)| {
            if !needle.is_empty() {
                let haystack = format!("{} {} {}", row.name, row.album, row.artists).to_lowercase();
                if !haystack.contains(&needle) {
                    return false;
                }
            }
            if !genre.is_empty() {
                let matches = if genre == "unknown" {
                    row.genres.is_empty()
                } else {
                    row.genres.iter().any(|g| g == genre)
                };
                if !matches {
                    return false;
                }
            }
            if !age.is_empty() {
                let Some(rel) = row.release_ms.filter(|v| v.is_finite()) else {
                    return false;
                };
                let years = (now_ms - rel) / YEAR_MS;
                if !years.is_finite() {
                    return false;
                }
                let ok = match age {
                    "year" => years <= 1.0,
                    "five" => years > 1.0 && years <= 5.0,
                    "ten" => years > 5.0 && years <= 10.0,
                    "older" => years > 10.0,
                    _ => true,
                };
                if !ok {
                    return false;
                }
            }
            if let Some((min_ms, max_ms)) = band
                && !(row.duration_ms >= min_ms && row.duration_ms < max_ms)
            {
                return false;
            }
            true
        })
        .map(|(index, _)| index)
        .collect();

    if sort == "order" {
        return kept.into_iter().map(|i| i as u32).collect();
    }

    if sort == "random" {
        let keys: Vec<u32> = kept
            .iter()
            .map(|&index| shuffle_key(seed, &rows[index].uri, index))
            .collect();
        let mut pairs: Vec<(usize, u32)> = kept.into_iter().zip(keys).collect();
        pairs.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
        return pairs.into_iter().map(|(index, _)| index as u32).collect();
    }

    kept.sort_by(|&a, &b| {
        let ord = match sort {
            "title_asc" => natural_cmp(&rows[a].name, &rows[b].name),
            "title_desc" => natural_cmp(&rows[b].name, &rows[a].name),
            "album_asc" => natural_cmp(&rows[a].album, &rows[b].album),
            "album_desc" => natural_cmp(&rows[b].album, &rows[a].album),
            _ => {
                let value = |row: &TrackRow| -> Option<f64> {
                    match sort {
                        "longest" | "shortest" => {
                            row.duration_ms.is_finite().then_some(row.duration_ms)
                        }
                        "popular" => row.plays.filter(|v| v.is_finite()),
                        "recent" | "added_oldest" => row.added_ms.filter(|v| v.is_finite()),
                        _ => row.release_ms.filter(|v| v.is_finite()),
                    }
                };
                match (value(&rows[a]), value(&rows[b])) {
                    (Some(left), Some(right)) => {
                        if matches!(sort, "oldest" | "added_oldest" | "shortest") {
                            left.total_cmp(&right)
                        } else {
                            right.total_cmp(&left)
                        }
                    }
                    (Some(_), None) => Ordering::Less,
                    (None, Some(_)) => Ordering::Greater,
                    (None, None) => Ordering::Equal,
                }
            }
        };
        ord.then_with(|| a.cmp(&b))
    });

    kept.into_iter().map(|i| i as u32).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(uri: &str, name: &str, album: &str, duration_ms: f64) -> TrackRow {
        TrackRow {
            uri: uri.into(),
            name: name.into(),
            album: album.into(),
            artists: String::new(),
            genres: Vec::new(),
            duration_ms,
            release_ms: None,
            added_ms: None,
            plays: None,
        }
    }

    #[test]
    fn natural_sort_and_deterministic_shuffle() {
        let rows = vec![
            row("a", "Track 10", "Beta", 180_000.0),
            row("b", "track 2", "alpha", 120_000.0),
            row("c", "Track 1", "alpha", 240_000.0),
        ];
        assert_eq!(
            filter_sort_indices(&rows, "", "", "", "", "title_asc", 0, 0.0),
            vec![2, 1, 0]
        );
        assert_eq!(
            filter_sort_indices(&rows, "", "", "", "", "album_asc", 0, 0.0),
            vec![1, 2, 0]
        );
        let many: Vec<TrackRow> = (0..30)
            .map(|i| row(&format!("t{i}"), "Song", "Alb", 180_000.0))
            .collect();
        let s1 = filter_sort_indices(&many, "", "", "", "", "random", 1, 0.0);
        let s1_again = filter_sort_indices(&many, "", "", "", "", "random", 1, 0.0);
        let s2 = filter_sort_indices(&many, "", "", "", "", "random", 2, 0.0);
        assert_eq!(s1, s1_again);
        assert_ne!(s1, s2);
    }
}
