/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

use serde_json::{Number, Value};

pub(crate) fn width(component: &str) -> Result<usize, String> {
    match component {
        "INT8" | "UINT8" => Ok(1), "INT16" | "UINT16" => Ok(2),
        "INT32" | "UINT32" | "FLOAT32" => Ok(4), "INT64" | "UINT64" | "FLOAT64" => Ok(8),
        _ => Err(format!("unsupported componentType {component}")),
    }
}
pub(crate) fn number(bytes: &[u8], index: usize, component: &str) -> Result<Value, String> {
    let width = width(component)?;
    let start = index.checked_mul(width).ok_or("numeric offset overflow")?;
    let end = start.checked_add(width).ok_or("numeric span overflow")?;
    let b = bytes.get(start..end).ok_or("numeric values outside bufferView")?;
    macro_rules! read { ($ty:ty) => { <$ty>::from_le_bytes(b.try_into().map_err(|_| "numeric width mismatch")?) }; }
    let n = match component {
        "INT8" => Number::from(b[0] as i8), "UINT8" => Number::from(b[0]),
        "INT16" => Number::from(read!(i16)), "UINT16" => Number::from(read!(u16)),
        "INT32" => Number::from(read!(i32)), "UINT32" => Number::from(read!(u32)),
        "INT64" => Number::from(read!(i64)),
        "UINT64" => Number::from(read!(u64)),
        "FLOAT32" => Number::from_f64(read!(f32) as f64).ok_or("non-finite FLOAT32")?,
        "FLOAT64" => Number::from_f64(read!(f64)).ok_or("non-finite FLOAT64")?,
        _ => return Err(format!("unsupported componentType {component}")),
    };
    Ok(Value::Number(n))
}
pub(crate) fn offset(bytes: &[u8], index: usize, component: &str) -> Result<usize, String> {
    if !matches!(component, "UINT8" | "UINT16" | "UINT32" | "UINT64") { return Err("offset type must be unsigned integer".into()); }
    let value = number(bytes, index, component)?;
    value.as_u64().and_then(|v| usize::try_from(v).ok()).ok_or("offset does not fit address space".into())
}
pub(crate) fn transform(value: Value, normalized: bool, component: &str, offset: &Value, scale: &Value) -> Result<Value, String> {
    if let Value::Array(values) = value {
        let offsets = offset.as_array(); let scales = scale.as_array();
        return values.into_iter().enumerate().map(|(i, v)| transform(v, normalized, component,
            offsets.and_then(|a| a.get(i)).unwrap_or(offset), scales.and_then(|a| a.get(i)).unwrap_or(scale)))
            .collect::<Result<Vec<_>, _>>().map(Value::Array);
    }
    let mut n = value.as_f64().ok_or("numeric transformation requires a number")?;
    if normalized {
        let divisor = match component {
            "INT8" => 127.0, "UINT8" => 255.0, "INT16" => 32767.0, "UINT16" => 65535.0,
            "INT32" => 2147483647.0, "UINT32" => 4294967295.0,
            "INT64" => i64::MAX as f64, "UINT64" => u64::MAX as f64,
            _ => return Err("normalized floating-point property unsupported".into()),
        };
        n = (n / divisor).max(-1.0);
    }
    n = n * scale.as_f64().ok_or("invalid numeric scale")? + offset.as_f64().ok_or("invalid numeric offset")?;
    Number::from_f64(n).map(Value::Number).ok_or("non-finite transformed value".into())
}

/// Whether `raw` is the schema's `noData` sentinel. Numbers compare by value in
/// the stored component type, not by JSON spelling: a FLOAT32 `-9999.0` matches
/// `-9999`, and a FLOAT32 `0.1` matches `0.1`.
pub(crate) fn is_no_data(raw: &Value, sentinel: &Value, component: &str) -> bool {
    /// Exact integer value, so 64-bit sentinels never round together. An integer
    /// outside the 64-bit range parses as a float at its edge and matches nothing.
    fn integer(n: &Number) -> Option<i128> {
        n.as_i64().map(i128::from).or_else(|| n.as_u64().map(i128::from))
            .or_else(|| n.as_f64().filter(|v| v.fract() == 0.0 && *v > i64::MIN as f64 && *v < u64::MAX as f64).map(|v| v as i128))
    }
    match (raw, sentinel) {
        (Value::Array(a), Value::Array(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| is_no_data(a, b, component)),
        (Value::Number(a), Value::Number(b)) => match component {
            "FLOAT32" => a.as_f64().zip(b.as_f64()).is_some_and(|(a, b)| a as f32 == b as f32),
            "FLOAT64" => a.as_f64().zip(b.as_f64()).is_some_and(|(a, b)| a == b),
            _ => integer(a).zip(integer(b)).is_some_and(|(a, b)| a == b),
        },
        _ => raw == sentinel,
    }
}

/// Check only after raw noData matching, so UINT64_MAX sentinels can become defaults safely.
pub(crate) fn ensure_js_safe(value: &Value) -> Result<(), String> {
    if let Some(values) = value.as_array() {
        for value in values { ensure_js_safe(value)?; }
    } else if value.as_u64().is_some_and(|v| v > 9_007_199_254_740_991)
        || value.as_i64().is_some_and(|v| v.unsigned_abs() > 9_007_199_254_740_991) {
        return Err("integer exceeds exact JavaScript integer range".into());
    }
    Ok(())
}
