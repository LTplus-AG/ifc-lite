/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

use serde_json::Value;
use crate::{index, obj, scalar, view, MAX_BYTES, MAX_CELLS};

fn charge(total: &mut usize, n: usize) -> Result<(), String> {
    let next = total.checked_add(n).filter(|v| *v <= MAX_CELLS).ok_or("metadata value budget exceeded")?;
    *total = next; Ok(())
}
/// Charge text that will be copied into `rows` rows. A refused charge is not kept,
/// so one oversized property cannot use up the budget of the properties after it.
pub(crate) fn expand(total: &mut usize, bytes: usize, rows: usize, what: &str) -> Result<(), String> {
    let next = bytes.checked_mul(rows).and_then(|n| total.checked_add(n)).filter(|v| *v <= MAX_BYTES)
        .ok_or_else(|| format!("{what} expansion budget exceeded"))?;
    *total = next; Ok(())
}
fn offsets(bytes: &[u8], count: usize, component: &str, maximum: usize) -> Result<Vec<usize>, String> {
    let count = count.checked_add(1).ok_or("offset count overflow")?;
    if count > MAX_CELLS + 1 { return Err("offset budget exceeded".into()); }
    let mut result = Vec::with_capacity(count);
    for i in 0..count {
        let offset = scalar::offset(bytes, i, component)?;
        if offset > maximum || result.last().is_some_and(|last| *last > offset) { return Err("offsets are not monotonic or exceed values".into()); }
        result.push(offset);
    }
    if result.first() != Some(&0) { return Err("first offset must be zero".into()); }
    Ok(result)
}

pub(crate) fn decode(definition: &Value, storage: Option<&Value>, rows: usize, views: &[&[u8]], cells: &mut usize, expanded_bytes: &mut usize) -> Result<Vec<Value>, String> {
    let definition = obj(Some(definition), "property schema")?;
    let default = definition.get("default").cloned().unwrap_or(Value::Null);
    scalar::ensure_js_safe(&default)?;
    let default_bytes = serde_json::to_vec(&default).map_err(|e| e.to_string())?.len();
    expand(expanded_bytes, default_bytes, rows, "default")?;
    let kind = definition.get("type").and_then(Value::as_str).ok_or("property type missing")?;
    let components = match kind { "SCALAR" | "STRING" | "BOOLEAN" => 1, "VEC2" => 2, "VEC3" => 3, "VEC4" | "MAT2" => 4, "MAT3" => 9, "MAT4" => 16, _ => return Err(format!("unsupported property type {kind}")) };
    let Some(storage) = storage else {
        if definition.get("required").and_then(Value::as_bool) == Some(true) { return Err("required property has no storage".into()); }
        return Ok(vec![default; rows]);
    };
    let storage = obj(Some(storage), "property storage")?;
    let values = view(views, storage.get("values"))?;
    let array = definition.get("array").and_then(Value::as_bool).unwrap_or(false);
    let fixed_count = definition.get("count").map(|v| index(Some(v), "array count")).transpose()?;
    if fixed_count == Some(0) { return Err("array count must be positive".into()); }
    let array_offsets = if array && fixed_count.is_none() {
        Some(offsets(view(views, storage.get("arrayOffsets"))?, rows, storage.get("arrayOffsetType").and_then(Value::as_str).unwrap_or("UINT32"), MAX_CELLS)?)
    } else { None };
    let elements = if !array { rows } else if let Some(count) = fixed_count { rows.checked_mul(count).ok_or("array count overflow")? } else { *array_offsets.as_ref().and_then(|a| a.last()).ok_or("array offsets missing")? };
    let scalar_count = elements.checked_mul(components).ok_or("component count overflow")?;
    charge(cells, scalar_count)?;
    let string_offsets = if kind == "STRING" {
        Some(offsets(view(views, storage.get("stringOffsets"))?, elements, storage.get("stringOffsetType").and_then(Value::as_str).unwrap_or("UINT32"), values.len())?)
    } else { None };
    // Properties may share one bufferView, so every copy counts.
    if let Some(copied) = string_offsets.as_ref().and_then(|o| o.last()) { expand(expanded_bytes, *copied, 1, "string")?; }
    let component = definition.get("componentType").and_then(Value::as_str).unwrap_or("");
    let normalized = definition.get("normalized").and_then(Value::as_bool).unwrap_or(false);
    let offset = storage.get("offset").or_else(|| definition.get("offset"));
    let scale = storage.get("scale").or_else(|| definition.get("scale"));
    // A fixed-length array has one offset and scale per element, nested like its values.
    if fixed_count.is_some() && components > 1 && [offset, scale].into_iter().flatten()
        .any(|v| v.as_array().is_some_and(|a| a.iter().any(|e| !e.is_array()))) {
        return Err("array offset/scale must be nested like the property".into());
    }
    let zero = Value::from(0); let one = Value::from(1);
    let read_element = |element: usize| -> Result<Value, String> {
        if kind == "STRING" {
            let offsets = string_offsets.as_ref().ok_or("string offsets missing")?;
            let bytes = values.get(offsets[element]..offsets[element + 1]).ok_or("string span outside values")?;
            return std::str::from_utf8(bytes).map(|v| Value::String(v.into())).map_err(|_| "invalid UTF-8 string".into());
        }
        if kind == "BOOLEAN" {
            let byte = values.get(element / 8).ok_or("boolean bit outside values")?;
            return Ok(Value::Bool(byte & (1 << (element % 8)) != 0));
        }
        let start = element.checked_mul(components).ok_or("component offset overflow")?;
        if components == 1 { scalar::number(values, start, component) }
        else { (start..start + components).map(|i| scalar::number(values, i, component)).collect::<Result<Vec<_>, _>>().map(Value::Array) }
    };
    let mut output = Vec::with_capacity(rows);
    for row in 0..rows {
        let mut raw = if array {
            let (start, end) = if let Some(count) = fixed_count { (row * count, (row + 1) * count) }
                else { let o = array_offsets.as_ref().ok_or("array offsets missing")?; (o[row], o[row + 1]) };
            (start..end).map(read_element).collect::<Result<Vec<_>, _>>().map(Value::Array)?
        } else { read_element(row)? };
        if definition.get("noData").is_some_and(|n| scalar::is_no_data(&raw, n, component)) { raw = default.clone(); }
        else {
          scalar::ensure_js_safe(&raw)?;
          if kind != "STRING" && kind != "BOOLEAN" && (normalized || offset.is_some() || scale.is_some()) {
            // noData comparison precedes normalization/scale/offset, and defaults are already final values.
            if array && fixed_count.is_none() {
                let entries = raw.as_array().ok_or("array property malformed")?;
                raw = entries.iter().cloned().map(|v| scalar::transform(v, normalized, component, offset.unwrap_or(&zero), scale.unwrap_or(&one))).collect::<Result<Vec<_>, _>>().map(Value::Array)?;
            } else { raw = scalar::transform(raw, normalized, component, offset.unwrap_or(&zero), scale.unwrap_or(&one))?; }
        }
          }
        output.push(raw);
    }
    Ok(output)
}
