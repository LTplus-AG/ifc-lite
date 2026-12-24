// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The container and the binary data of a GLB, read by the rules of glTF 2.0
//! alone. Any broken rule is an error, so what can be read is also valid.

use serde_json::Value;

/// `Err` with the message unless the condition holds.
macro_rules! ensure {
    ($ok:expr, $($why:tt)*) => {
        if $ok {
        } else {
            return Err(format!($($why)*));
        }
    };
}
pub(crate) use ensure;

pub fn list<'a>(json: &'a Value, key: &str) -> &'a [Value] {
    json[key].as_array().map_or(&[], Vec::as_slice)
}

/// `json[key]` as a whole number, `None` if it is not there.
pub fn whole(json: &Value, key: &str) -> Result<Option<usize>, String> {
    match &json[key] {
        Value::Null => Ok(None),
        value => value
            .as_u64()
            .map(|n| Some(n as usize))
            .ok_or(format!("{key} is {value}, not a whole number")),
    }
}

pub fn needed(json: &Value, key: &str) -> Result<usize, String> {
    whole(json, key)?.ok_or(format!("no {key} in {json}"))
}

/// `json[key]` as `N` finite numbers, `None` if it is not there.
pub fn numbers<const N: usize>(json: &Value, key: &str) -> Result<Option<[f64; N]>, String> {
    if json[key].is_null() {
        return Ok(None);
    }
    let values: Vec<f64> = list(json, key).iter().filter_map(Value::as_f64).collect();
    let values: [f64; N] = values
        .try_into()
        .map_err(|_| format!("{key} is {}, not {N} numbers", json[key]))?;
    Ok(Some(values))
}

fn word(glb: &[u8], at: usize) -> Result<usize, String> {
    let bytes = glb.get(at..at + 4).ok_or("the file ends too early")?;
    Ok(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize)
}

fn chunk<'a>(glb: &'a [u8], at: usize, kind: &[u8; 4]) -> Result<&'a [u8], String> {
    let size = word(glb, at)?;
    ensure!(size % 4 == 0, "a chunk of {size} bytes");
    ensure!(glb[at + 4..].starts_with(kind), "no {kind:?} chunk");
    let content = glb.get(at + 8..at + 8 + size);
    content.ok_or("a chunk ends after the file".to_string())
}

/// Section 4.4: the header, a JSON chunk and a BIN chunk, all in steps of 4.
pub fn container(glb: &[u8]) -> Result<(Value, &[u8]), String> {
    ensure!(glb.starts_with(b"glTF"), "no glTF file");
    let (version, length) = (word(glb, 4)?, word(glb, 8)?);
    ensure!(version == 2, "version {version}");
    ensure!(length == glb.len(), "length {length} of {}", glb.len());
    let text = chunk(glb, 12, b"JSON")?;
    let bin = chunk(glb, 20 + text.len(), b"BIN\0")?;
    ensure!(
        28 + text.len() + bin.len() == glb.len(),
        "something follows the BIN chunk"
    );
    ensure!(
        text.first() == Some(&b'{'),
        "the JSON does not begin with {{"
    );
    let json: Value = serde_json::from_slice(text).map_err(|e| format!("JSON: {e}"))?;
    let end = text.iter().rposition(|&b| b != b' ');
    ensure!(
        end.is_some_and(|at| text[at] == b'}'),
        "the JSON is not padded with spaces"
    );
    ensure!(json["asset"]["version"] == "2.0", "asset.version");
    let [buffer] = list(&json, "buffers") else {
        return Err("a GLB has one buffer".to_string());
    };
    ensure!(buffer["uri"].is_null(), "the buffer of a GLB has a uri");
    let size = needed(buffer, "byteLength")?;
    ensure!(
        size > 0 && size <= bin.len() && bin.len() - size < 4,
        "a buffer of {size} bytes in a chunk of {}",
        bin.len()
    );
    ensure!(
        bin[size..].iter().all(|&b| b == 0),
        "the BIN chunk is not padded with zeros"
    );
    Ok((json, &bin[..size]))
}

/// One accessor with its values, as stored.
#[derive(Debug)]
pub struct Values {
    /// The number the standard has for the component type.
    pub kind: usize,
    /// Components of one element.
    pub width: usize,
    pub normalized: bool,
    pub has_bounds: bool,
    pub view: usize,
    pub stored: Vec<f64>,
}

pub const SHORT: usize = 5122;
pub const FLOAT: usize = 5126;

/// Section 3.6.2.2: bytes of a component.
fn size_of(kind: usize) -> Result<usize, String> {
    match kind {
        5120 | 5121 => Ok(1),
        SHORT | 5123 => Ok(2),
        5125 | FLOAT => Ok(4),
        _ => Err(format!("componentType {kind}")),
    }
}

fn value(kind: usize, b: &[u8]) -> f64 {
    match kind {
        5120 => f64::from(b[0] as i8),
        5121 => f64::from(b[0]),
        SHORT => f64::from(i16::from_le_bytes([b[0], b[1]])),
        5123 => f64::from(u16::from_le_bytes([b[0], b[1]])),
        5125 => f64::from(u32::from_le_bytes([b[0], b[1], b[2], b[3]])),
        _ => f64::from(f32::from_le_bytes([b[0], b[1], b[2], b[3]])),
    }
}

impl Values {
    pub fn count(&self) -> usize {
        self.stored.len() / self.width
    }

    /// The values as meant: section 3.6.2.2 for normalized whole numbers.
    pub fn triples(&self) -> impl Iterator<Item = [f64; 3]> + '_ {
        let meant = |v: f64| match (self.normalized, self.kind) {
            (true, 5120) => (v / 127.0).max(-1.0),
            (true, SHORT) => (v / 32767.0).max(-1.0),
            _ => v,
        };
        self.stored
            .chunks_exact(3)
            .map(move |v| [meant(v[0]), meant(v[1]), meant(v[2])])
    }

    fn read(json: &Value, views: &[Value], bin: &[u8]) -> Result<Self, String> {
        ensure!(
            json["sparse"].is_null(),
            "a sparse accessor, not known here"
        );
        let kind = needed(json, "componentType")?;
        let size = size_of(kind)?;
        let width = match json["type"].as_str() {
            Some("SCALAR") => 1,
            Some("VEC2") => 2,
            Some("VEC3") => 3,
            Some("VEC4") => 4,
            _ => return Err(format!("type {}", json["type"])),
        };
        let count = needed(json, "count")?;
        ensure!(count > 0, "count 0");
        let view_number = needed(json, "bufferView")?;
        let view = views
            .get(view_number)
            .ok_or(format!("bufferView {view_number} is missing"))?;
        let (first, offset) = (
            whole(view, "byteOffset")?.unwrap_or(0),
            whole(json, "byteOffset")?.unwrap_or(0),
        );
        ensure!(
            offset % size == 0 && (first + offset) % size == 0,
            "starts at {first} + {offset}, which is no multiple of {size}"
        );
        let stride = whole(view, "byteStride")?.unwrap_or(size * width);
        ensure!(
            stride >= size * width && stride % size == 0,
            "stride {stride}"
        );
        let end = offset + stride * (count - 1) + size * width;
        ensure!(
            end <= needed(view, "byteLength")?,
            "ends at {end}, after bufferView {view_number}"
        );
        let mut stored = Vec::with_capacity(count * width);
        for element in 0..count {
            for part in 0..width {
                let at = first + offset + stride * element + size * part;
                stored.push(value(kind, &bin[at..at + size]));
            }
        }
        ensure!(
            stored.iter().all(|v| v.is_finite()),
            "a value is not finite"
        );
        let values = Self {
            kind,
            width,
            normalized: json["normalized"] == true,
            has_bounds: !json["min"].is_null() && !json["max"].is_null(),
            view: view_number,
            stored,
        };
        values.check_bounds(json)?;
        Ok(values)
    }

    /// Section 3.6.2.5: `min` and `max` are those of the stored values. Floats
    /// are compared as `f32`, for JSON holds the shortest text of one.
    fn check_bounds(&self, json: &Value) -> Result<(), String> {
        for (key, sign) in [("min", 1.0), ("max", -1.0)] {
            if json[key].is_null() {
                continue;
            }
            let written = list(json, key);
            ensure!(written.len() == self.width, "{key} is {}", json[key]);
            for (part, written) in written.iter().enumerate() {
                let column = self.stored.iter().skip(part).step_by(self.width);
                let least = column.fold(f64::INFINITY, |least, v| least.min(sign * v));
                let written = written.as_f64().map(|v| v as f32);
                ensure!(
                    written == Some((sign * least) as f32),
                    "{key}[{part}] is {written:?}, the values say {}",
                    sign * least
                );
            }
        }
        Ok(())
    }
}

/// Section 3.6: every view and every accessor of the file.
pub fn accessors(json: &Value, bin: &[u8]) -> Result<Vec<Values>, String> {
    let views = list(json, "bufferViews");
    for (i, view) in views.iter().enumerate() {
        let (first, size) = (
            whole(view, "byteOffset")?.unwrap_or(0),
            needed(view, "byteLength")?,
        );
        ensure!(needed(view, "buffer")? == 0, "bufferView {i}: buffer");
        ensure!(
            size > 0 && first + size <= bin.len(),
            "bufferView {i}: {first} + {size} of {}",
            bin.len()
        );
        if let Some(stride) = whole(view, "byteStride")? {
            ensure!(
                (4..=252).contains(&stride) && stride % 4 == 0,
                "bufferView {i}: stride {stride}"
            );
        }
        let target = whole(view, "target")?;
        ensure!(
            matches!(target, None | Some(34962 | 34963)),
            "bufferView {i}: target {target:?}"
        );
    }
    list(json, "accessors")
        .iter()
        .enumerate()
        .map(|(i, accessor)| {
            Values::read(accessor, views, bin).map_err(|e| format!("accessor {i}: {e}"))
        })
        .collect()
}
