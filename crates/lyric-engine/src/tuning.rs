//! Animator presets, parameter bounds, clamping, and SLP1/SLAP1 share codes.

use serde_json::{Map, Value};

#[derive(Clone, Copy)]
pub struct ParameterSpec {
    pub id: &'static str,
    pub group: &'static str,
    pub level: &'static str,
    pub label: &'static str,
    pub description: &'static str,
    pub min: f64,
    pub max: f64,
    pub step: f64,
    pub typed_min: f64,
    pub typed_max: f64,
    pub unit: Option<&'static str>,
    pub default_value: f64,
    pub legacy_value: f64,
}

pub const PARAMETERS: [ParameterSpec; 11] = [
    ParameterSpec {
        id: "wordPeakScale",
        group: "Words",
        level: "Basic",
        label: "Word peak scale",
        description: "Peak word scale during timing animation.",
        min: 0.0,
        max: 2.0,
        step: 0.005,
        typed_min: -100.0,
        typed_max: 100.0,
        unit: None,
        default_value: 1.0505,
        legacy_value: 1.075,
    },
    ParameterSpec {
        id: "letterPeakScale",
        group: "Letters",
        level: "Basic",
        label: "Emphasis peak scale",
        description: "Peak emphasis-letter scale during timing animation.",
        min: 0.0,
        max: 2.0,
        step: 0.005,
        typed_min: -100.0,
        typed_max: 100.0,
        unit: None,
        default_value: 1.175,
        legacy_value: 1.175,
    },
    ParameterSpec {
        id: "verticalStrength",
        group: "Motion",
        level: "Basic",
        label: "Vertical-motion strength",
        description: "Multiplies existing vertical curve output. 1 is current behavior.",
        min: 0.0,
        max: 3.0,
        step: 0.01,
        typed_min: -100.0,
        typed_max: 100.0,
        unit: None,
        default_value: 1.0,
        legacy_value: 1.0,
    },
    ParameterSpec {
        id: "glowStrength",
        group: "Glow",
        level: "Basic",
        label: "Glow strength",
        description: "Multiplies existing glow curve output. 1 is current behavior.",
        min: 0.0,
        max: 3.0,
        step: 0.01,
        typed_min: -100.0,
        typed_max: 100.0,
        unit: None,
        default_value: 1.0,
        legacy_value: 1.0,
    },
    ParameterSpec {
        id: "blurStrength",
        group: "Blur",
        level: "Basic",
        label: "Blur strength",
        description: "Multiplies existing blur output. 1 is current behavior.",
        min: 0.0,
        max: 3.0,
        step: 0.01,
        typed_min: -100.0,
        typed_max: 100.0,
        unit: None,
        default_value: 1.0,
        legacy_value: 1.0,
    },
    ParameterSpec {
        id: "scaleFrequency",
        group: "Words",
        level: "Advanced",
        label: "Scale spring frequency",
        description: "Word and letter scale spring frequency.",
        min: 0.1,
        max: 10.0,
        step: 0.05,
        typed_min: 0.001,
        typed_max: 1000.0,
        unit: Some("Hz"),
        default_value: 0.88,
        legacy_value: 0.88,
    },
    ParameterSpec {
        id: "scaleDamping",
        group: "Words",
        level: "Advanced",
        label: "Scale spring damping",
        description: "Word and letter scale spring damping ratio.",
        min: 0.05,
        max: 2.0,
        step: 0.01,
        typed_min: 0.0,
        typed_max: 100.0,
        unit: None,
        default_value: 0.64,
        legacy_value: 0.64,
    },
    ParameterSpec {
        id: "verticalFrequency",
        group: "Motion",
        level: "Advanced",
        label: "Vertical spring frequency",
        description: "Vertical-motion spring frequency.",
        min: 0.1,
        max: 10.0,
        step: 0.05,
        typed_min: 0.001,
        typed_max: 1000.0,
        unit: Some("Hz"),
        default_value: 1.45,
        legacy_value: 1.45,
    },
    ParameterSpec {
        id: "verticalDamping",
        group: "Motion",
        level: "Advanced",
        label: "Vertical spring damping",
        description: "Vertical-motion spring damping ratio.",
        min: 0.05,
        max: 2.0,
        step: 0.01,
        typed_min: 0.0,
        typed_max: 100.0,
        unit: None,
        default_value: 0.4,
        legacy_value: 0.4,
    },
    ParameterSpec {
        id: "glowFrequency",
        group: "Glow",
        level: "Advanced",
        label: "Glow spring frequency",
        description: "Glow spring frequency.",
        min: 0.1,
        max: 10.0,
        step: 0.05,
        typed_min: 0.001,
        typed_max: 1000.0,
        unit: Some("Hz"),
        default_value: 1.18,
        legacy_value: 1.18,
    },
    ParameterSpec {
        id: "glowDamping",
        group: "Glow",
        level: "Advanced",
        label: "Glow spring damping",
        description: "Glow spring damping ratio.",
        min: 0.05,
        max: 2.0,
        step: 0.01,
        typed_min: 0.0,
        typed_max: 100.0,
        unit: None,
        default_value: 0.56,
        legacy_value: 0.56,
    },
];

const SHARE_PREFIX: &str = "SLP1:";
const LEGACY_SHARE_PREFIX: &str = "SLAP1:";

fn spec_of(id: &str) -> Option<&'static ParameterSpec> {
    PARAMETERS.iter().find(|spec| spec.id == id)
}

pub fn parameters_json() -> String {
    Value::Array(
        PARAMETERS
            .iter()
            .map(|spec| {
                let mut obj = Map::new();
                obj.insert("id".into(), Value::String(spec.id.into()));
                obj.insert("group".into(), Value::String(spec.group.into()));
                obj.insert("level".into(), Value::String(spec.level.into()));
                obj.insert("label".into(), Value::String(spec.label.into()));
                obj.insert("description".into(), Value::String(spec.description.into()));
                obj.insert("min".into(), serde_json::json!(spec.min));
                obj.insert("max".into(), serde_json::json!(spec.max));
                obj.insert("step".into(), serde_json::json!(spec.step));
                obj.insert("typedMin".into(), serde_json::json!(spec.typed_min));
                obj.insert("typedMax".into(), serde_json::json!(spec.typed_max));
                if let Some(unit) = spec.unit {
                    obj.insert("unit".into(), Value::String(unit.into()));
                }
                obj.insert("defaultValue".into(), serde_json::json!(spec.default_value));
                Value::Object(obj)
            })
            .collect(),
    )
    .to_string()
}

pub fn clamp_value(id: &str, value: f64) -> f64 {
    let Some(spec) = spec_of(id) else {
        return value;
    };
    if !value.is_finite() {
        return spec.default_value;
    }
    let clamped = value.clamp(spec.typed_min, spec.typed_max);
    (clamped * 10_000.0).round() / 10_000.0
}

pub fn clean_values_map(input: &Value) -> Map<String, Value> {
    let mut out = Map::new();
    let Some(obj) = input.as_object() else {
        return out;
    };
    for spec in &PARAMETERS {
        if let Some(val) = obj.get(spec.id).and_then(Value::as_f64)
            && val.is_finite()
        {
            out.insert(spec.id.into(), serde_json::json!(clamp_value(spec.id, val)));
        }
    }
    out
}

/// Bouncy Lyrics, over the defaults.
const BOUNCY: [(&str, f64); 7] = [
    ("wordPeakScale", 1.2),
    ("letterPeakScale", 1.5),
    ("verticalStrength", 15.0),
    ("scaleFrequency", 4.0),
    ("scaleDamping", 0.28),
    ("verticalFrequency", 4.0),
    ("verticalDamping", 0.28),
];

pub fn resolved_values_map(preset: &str, custom: Option<&Value>) -> Map<String, Value> {
    let mut out = Map::new();
    if preset == "Legacy" {
        for spec in &PARAMETERS {
            out.insert(spec.id.into(), serde_json::json!(spec.legacy_value));
        }
        return out;
    }
    for spec in &PARAMETERS {
        out.insert(spec.id.into(), serde_json::json!(spec.default_value));
    }
    if preset == "Custom"
        && let Some(raw) = custom
    {
        for (k, v) in clean_values_map(raw) {
            out.insert(k, v);
        }
    }
    if preset == "Bouncy" {
        for (id, value) in BOUNCY {
            out.insert(id.into(), serde_json::json!(value));
        }
    }
    out
}

fn format_js_number(value: f64) -> String {
    if value == 0.0 {
        return "0".into();
    }
    let s = format!("{value}");
    s
}

fn pct_encode_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for &b in input.as_bytes() {
        let unreserved = b.is_ascii_alphanumeric()
            || matches!(
                b,
                b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')'
            );
        if unreserved {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn pct_decode_component(input: &str) -> Result<String, ()> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err(());
            }
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).map_err(|_| ())?;
            let byte = u8::from_str_radix(hex, 16).map_err(|_| ())?;
            out.push(byte);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| ())
}

fn decode_base64_url(input: &str) -> Result<Vec<u8>, ()> {
    let mut out = Vec::with_capacity(input.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;
    for b in input.bytes() {
        if b == b'=' {
            break;
        }
        let val = match b {
            b'A'..=b'Z' => (b - b'A') as u32,
            b'a'..=b'z' => (b - b'a' + 26) as u32,
            b'0'..=b'9' => (b - b'0' + 52) as u32,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b' ' | b'\n' | b'\r' | b'\t' => continue,
            _ => return Err(()),
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Ok(out)
}

pub fn share_code(name: &str, source: &Value) -> String {
    let mut values = resolved_values_map("Custom", Some(source));
    let label = name.trim();
    let label = if label.is_empty() {
        "Shared Preset"
    } else {
        label
    };
    let nums: Vec<String> = PARAMETERS
        .iter()
        .map(|spec| {
            let v = values
                .remove(spec.id)
                .and_then(|v| v.as_f64())
                .unwrap_or(spec.default_value);
            format_js_number(v)
        })
        .collect();
    format!(
        "{SHARE_PREFIX}{}|{}",
        pct_encode_component(label),
        nums.join(",")
    )
}

pub fn parse_share_code(code: &str) -> Result<(String, Map<String, Value>), &'static str> {
    if code.len() > 65_536 {
        return Err("Preset code is too large.");
    }
    let (raw_name, raw_values): (Option<String>, Value) = if let Some(rest) =
        code.strip_prefix(SHARE_PREFIX)
    {
        let Some((encoded_name, vals_str)) = rest.split_once('|') else {
            return Err("Preset code is invalid or damaged.");
        };
        let name =
            pct_decode_component(encoded_name).map_err(|_| "Preset code is invalid or damaged.")?;
        let parts: Vec<&str> = vals_str.split(',').collect();
        if parts.len() != PARAMETERS.len() {
            return Err("Preset code has missing animator values.");
        }
        let mut map = Map::new();
        for (spec, part) in PARAMETERS.iter().zip(parts) {
            let trimmed = part.trim();
            if trimmed.is_empty() {
                return Err("Preset code has invalid animator values.");
            }
            let num: f64 = trimmed
                .parse()
                .map_err(|_| "Preset code has invalid animator values.")?;
            if !num.is_finite() {
                return Err("Preset code has invalid animator values.");
            }
            map.insert(spec.id.into(), serde_json::json!(num));
        }
        (Some(name), Value::Object(map))
    } else if let Some(rest) = code.strip_prefix(LEGACY_SHARE_PREFIX) {
        let bytes = decode_base64_url(rest).map_err(|_| "Preset code is invalid or damaged.")?;
        let parsed: Value =
            serde_json::from_slice(&bytes).map_err(|_| "Preset code is invalid or damaged.")?;
        let Some(obj) = parsed.as_object() else {
            return Err("Preset code has no preset data.");
        };
        let name = obj.get("name").and_then(Value::as_str).map(str::to_owned);
        let values = obj.get("values").cloned().unwrap_or(Value::Null);
        (name, values)
    } else {
        return Err("Not an animator preset.");
    };

    let cleaned = clean_values_map(&raw_values);
    if cleaned.is_empty() {
        return Err("Preset has no recognized animator values.");
    }
    let base_name = raw_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(80).collect::<String>())
        .unwrap_or_else(|| "Imported Preset".into());

    let mut full = resolved_values_map("Lyssna", None);
    for (k, v) in cleaned {
        full.insert(k, v);
    }
    Ok((base_name, full))
}

pub fn randomize_values(custom: &Value, ids: &[String], rolls: &[f64]) -> Map<String, Value> {
    let mut next = resolved_values_map("Custom", Some(custom));
    for (id, &roll) in ids.iter().zip(rolls.iter()) {
        if let Some(spec) = spec_of(id) {
            let steps = ((spec.max - spec.min) / spec.step).round();
            let picked = spec.min + (roll * (steps + 1.0)).floor() * spec.step;
            let rounded = (picked * 100.0).round() / 100.0;
            next.insert(spec.id.into(), serde_json::json!(rounded));
        }
    }
    next
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_values_and_round_trips_share_codes() {
        assert_eq!(clamp_value("glowStrength", 1e9), 100.0);
        assert_eq!(clamp_value("glowStrength", f64::NAN), 1.0);

        let code = share_code("Bouncy", &serde_json::json!({ "verticalDamping": 0.2 }));
        assert!(code.starts_with("SLP1:Bouncy|1.0505,1.175,"));
        let (name, values) = parse_share_code(&code).unwrap();
        assert_eq!(name, "Bouncy");
        assert_eq!(values["verticalDamping"].as_f64(), Some(0.2));

        assert_eq!(
            parse_share_code("SLP1:x|1,2").unwrap_err(),
            "Preset code has missing animator values."
        );
        assert_eq!(
            parse_share_code("hello").unwrap_err(),
            "Not an animator preset."
        );
    }

    #[test]
    fn decodes_legacy_slap1_codes() {
        // {"name":"Old","values":{"glowStrength":2}}
        let code = "SLAP1:eyJuYW1lIjoiT2xkIiwidmFsdWVzIjp7Imdsb3dTdHJlbmd0aCI6Mn19";
        let (name, values) = parse_share_code(code).unwrap();
        assert_eq!(name, "Old");
        assert_eq!(values["glowStrength"].as_f64(), Some(2.0));
    }

    #[test]
    fn randomizes_only_requested_parameters() {
        let next = randomize_values(&Value::Null, &["wordPeakScale".into()], &[0.999999]);
        assert_eq!(next["wordPeakScale"].as_f64(), Some(2.0));
        assert_eq!(next["scaleFrequency"].as_f64(), Some(0.88));
    }
}
