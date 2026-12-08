//! Artwork header colour extraction and spectrogram colour palettes.

use std::collections::HashMap;

fn to_hsl(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let red = r / 255.0;
    let green = g / 255.0;
    let blue = b / 255.0;
    let max = red.max(green).max(blue);
    let min = red.min(green).min(blue);
    let lightness = (max + min) / 2.0;
    if max == min {
        return (0.0, 0.0, lightness);
    }
    let delta = max - min;
    let saturation = if lightness > 0.5 {
        delta / (2.0 - max - min)
    } else {
        delta / (max + min)
    };
    let hue = if max == red {
        (green - blue) / delta + if green < blue { 6.0 } else { 0.0 }
    } else if max == green {
        (blue - red) / delta + 2.0
    } else {
        (red - green) / delta + 4.0
    };
    (hue / 6.0, saturation, lightness)
}

fn hsl_to_rgb(h: f64, s: f64, l: f64) -> [u8; 3] {
    if s == 0.0 {
        let gray = (l * 255.0).round().clamp(0.0, 255.0) as u8;
        return [gray, gray, gray];
    }
    let q = if l < 0.5 {
        l * (1.0 + s)
    } else {
        l + s - l * s
    };
    let p = 2.0 * l - q;
    let channel = |t: f64| -> u8 {
        let x = if t < 0.0 {
            t + 1.0
        } else if t > 1.0 {
            t - 1.0
        } else {
            t
        };
        let value = if x < 1.0 / 6.0 {
            p + (q - p) * 6.0 * x
        } else if x < 0.5 {
            q
        } else if x < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - x) * 6.0
        } else {
            p
        };
        (value * 255.0).round().clamp(0.0, 255.0) as u8
    };
    [channel(h + 1.0 / 3.0), channel(h), channel(h - 1.0 / 3.0)]
}

/// Picks a header colour from RGBA pixels: the most common vivid hue,
/// darkened enough for white text to stay readable.
pub fn header_color(pixels: &[u8]) -> [u8; 3] {
    let mut buckets: HashMap<i32, (f64, [f64; 3])> = HashMap::new();
    for chunk in pixels.as_chunks::<4>().0 {
        if chunk[3] < 128 {
            continue;
        }
        let rgb = [chunk[0] as f64, chunk[1] as f64, chunk[2] as f64];
        let (hue, saturation, lightness) = to_hsl(rgb[0], rgb[1], rgb[2]);
        let mid = 1.0 - (lightness - 0.5).abs() * 1.6;
        let weight = 0.05 + saturation * mid * mid;
        let key = if saturation < 0.12 {
            -1
        } else {
            ((hue * 12.0).round() as i32) % 12
        };
        let entry = buckets.entry(key).or_insert((0.0, [0.0; 3]));
        entry.0 += weight;
        entry.1[0] += rgb[0] * weight;
        entry.1[1] += rgb[1] * weight;
        entry.1[2] += rgb[2] * weight;
    }
    let Some((weight, sum)) = buckets.into_values().max_by(|a, b| a.0.total_cmp(&b.0)) else {
        return [83, 83, 83];
    };
    let (hue, saturation, lightness) = to_hsl(sum[0] / weight, sum[1] / weight, sum[2] / weight);
    hsl_to_rgb(hue, saturation.min(0.62), lightness.clamp(0.22, 0.38))
}

#[derive(Clone, Debug)]
pub struct ColorStop {
    pub position: f64,
    pub rgb: [u8; 3],
}

fn hex_to_rgb(color: &str) -> Option<[u8; 3]> {
    let hex = color.strip_prefix('#')?;
    if hex.len() != 6 {
        return None;
    }
    let value = u32::from_str_radix(hex, 16).ok()?;
    Some([
        ((value >> 16) & 255) as u8,
        ((value >> 8) & 255) as u8,
        (value & 255) as u8,
    ])
}

fn ramp(colors: &[&str]) -> Vec<ColorStop> {
    let denom = (colors.len().saturating_sub(1)).max(1) as f64;
    colors
        .iter()
        .enumerate()
        .filter_map(|(index, color)| {
            Some(ColorStop {
                position: index as f64 / denom,
                rgb: hex_to_rgb(color)?,
            })
        })
        .collect()
}

fn default_stops() -> Vec<ColorStop> {
    vec![
        ColorStop {
            position: 0.0,
            rgb: [0, 0, 0],
        },
        ColorStop {
            position: 0.1,
            rgb: [0x26, 0x00, 0x66],
        },
        ColorStop {
            position: 0.5,
            rgb: [0xff, 0x00, 0x00],
        },
        ColorStop {
            position: 0.975,
            rgb: [0xff, 0xff, 0x00],
        },
        ColorStop {
            position: 1.0,
            rgb: [0xff, 0xff, 0xff],
        },
    ]
}

fn builtin_stops(palette: &str) -> Option<Vec<ColorStop>> {
    match palette {
        "inferno" => Some(ramp(&[
            "#000004", "#320a5e", "#781c6d", "#bb3654", "#ed6825", "#fbb41a", "#fcffa4",
        ])),
        "viridis" => Some(ramp(&[
            "#440154", "#443983", "#31688e", "#21918c", "#35b779", "#90d743", "#fde725",
        ])),
        "magma" => Some(ramp(&[
            "#000004", "#2d1161", "#721f81", "#b73779", "#f1605d", "#feb078", "#fcfdbf",
        ])),
        "heat" => Some(default_stops()),
        _ => None,
    }
}

fn spectrum_hsl(hue: f64, saturation: f64, light: f64) -> [u8; 3] {
    let chroma = (1.0 - (2.0 * light - 1.0).abs()) * saturation;
    let sector = hue.rem_euclid(360.0) / 60.0;
    let second = chroma * (1.0 - (sector % 2.0 - 1.0).abs());
    let (r, g, b) = match (sector.floor() as usize).min(5) {
        0 => (chroma, second, 0.0),
        1 => (second, chroma, 0.0),
        2 => (0.0, chroma, second),
        3 => (0.0, second, chroma),
        4 => (second, 0.0, chroma),
        _ => (chroma, 0.0, second),
    };
    let base = light - chroma / 2.0;
    [
        ((r + base) * 255.0).round().clamp(0.0, 255.0) as u8,
        ((g + base) * 255.0).round().clamp(0.0, 255.0) as u8,
        ((b + base) * 255.0).round().clamp(0.0, 255.0) as u8,
    ]
}

fn legacy_color(palette: &str, level: f64) -> [u8; 3] {
    if palette == "gray" {
        let v = (level * 255.0).round().clamp(0.0, 255.0) as u8;
        return [v, v, v];
    }
    if palette == "green" {
        return spectrum_hsl(120.0, 1.0, (200.0 * level / 255.0).min(1.0));
    }
    let hue = (-128.0 * level + 191.0).rem_euclid(256.0) * (360.0 / 255.0);
    spectrum_hsl(hue, (128.0 * level + 127.0).min(255.0) / 255.0, level)
}

/// Builds the 256×4 RGBA lookup table for a spectrogram palette.
pub fn palette_table(palette: &str, custom_positions: &[f64], custom_colors: &[String]) -> Vec<u8> {
    let mut table = vec![0_u8; 256 * 4];
    let stops = if palette == "custom" {
        let parsed: Vec<ColorStop> = custom_positions
            .iter()
            .zip(custom_colors.iter())
            .filter_map(|(&position, color)| {
                Some(ColorStop {
                    position,
                    rgb: hex_to_rgb(color)?,
                })
            })
            .collect();
        Some(if parsed.len() >= 2 {
            parsed
        } else {
            default_stops()
        })
    } else {
        builtin_stops(palette)
    };

    let sorted = stops.map(|mut list| {
        list.sort_by(|a, b| a.position.total_cmp(&b.position));
        list
    });

    let mut right = 0_usize;
    for index in 0..256 {
        let level = index as f64 / 255.0;
        let rgb = match &sorted {
            None => legacy_color(palette, level),
            Some(stops) => {
                while right < stops.len() - 1 && stops[right].position <= level {
                    right += 1;
                }
                let high = &stops[right];
                let low = &stops[right.saturating_sub(1)];
                let spread = high.position - low.position;
                let mix = if spread > 0.0 {
                    ((level - low.position) / spread).clamp(0.0, 1.0)
                } else {
                    1.0
                };
                [
                    (low.rgb[0] as f64 + mix * (high.rgb[0] as f64 - low.rgb[0] as f64))
                        .round()
                        .clamp(0.0, 255.0) as u8,
                    (low.rgb[1] as f64 + mix * (high.rgb[1] as f64 - low.rgb[1] as f64))
                        .round()
                        .clamp(0.0, 255.0) as u8,
                    (low.rgb[2] as f64 + mix * (high.rgb[2] as f64 - low.rgb[2] as f64))
                        .round()
                        .clamp(0.0, 255.0) as u8,
                ]
            }
        };
        let base = index * 4;
        table[base] = rgb[0];
        table[base + 1] = rgb[1];
        table[base + 2] = rgb[2];
        table[base + 3] = 255;
    }
    table
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_color_prefers_vivid_hue_and_darkens_bright_artwork() {
        let mut pixels = Vec::new();
        for _ in 0..60 {
            pixels.extend_from_slice(&[240, 240, 240, 255]);
        }
        for _ in 0..40 {
            pixels.extend_from_slice(&[120, 60, 220, 255]);
        }
        for _ in 0..10 {
            pixels.extend_from_slice(&[10, 10, 10, 255]);
        }
        let [r, g, b] = header_color(&pixels);
        assert!(b > r && b > g);

        let bright: Vec<u8> = [255, 220, 40, 255].repeat(100);
        let dark = header_color(&bright);
        assert!(*dark.iter().max().unwrap() < 200);

        assert_eq!(header_color(&[0, 0, 0, 0]), [83, 83, 83]);
    }

    #[test]
    fn palette_table_generates_256_rgba_entries() {
        let gray = palette_table("gray", &[], &[]);
        assert_eq!(gray.len(), 256 * 4);
        assert_eq!(&gray[0..4], &[0, 0, 0, 255]);
        assert_eq!(&gray[255 * 4..256 * 4], &[255, 255, 255, 255]);

        let custom = palette_table("custom", &[0.0, 1.0], &["#000000".into(), "#ffffff".into()]);
        assert_eq!(&custom[0..4], &[0, 0, 0, 255]);
        assert_eq!(&custom[255 * 4..256 * 4], &[255, 255, 255, 255]);
    }
}
