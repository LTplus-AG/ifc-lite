// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Creation, parsing, validation and serialization of lossless sidecar documents.
use std::collections::HashSet;
use std::fmt;
use crate::sidecar_value::{DocumentValue as Value, JsString};
use crate::sidecar_json;
pub use crate::sidecar_parse::parse_ordered_json;
use crate::sidecar_validation::{validate_identity_document, validate_lineage_document};

#[derive(Debug, Clone, Copy)]
pub enum SidecarKind { Identity, Lineage }
impl SidecarKind {
    fn format(self) -> &'static str { match self { Self::Identity => "ifc-lite/identity-map", Self::Lineage => "ifc-lite/lineage" } }
    fn label(self) -> &'static str { match self { Self::Identity => "identity-map", Self::Lineage => "lineage" } }
}
/// The JS boundary decodes this JSON string to retain any lone code units in
/// diagnostics. Display remains usable by native callers with scalar strings.
#[derive(Debug)]
pub struct SidecarDocumentError { message: JsString }
impl SidecarDocumentError {
    pub fn to_json(&self) -> String { serialize_sidecar(&Value::String(self.message.clone())) }
    fn validation(kind: SidecarKind, errors: Vec<JsString>) -> Self {
        let mut units: Vec<_> = format!("Invalid {} sidecar: ", kind.label()).encode_utf16().collect();
        for (index, error) in errors.iter().enumerate() {
            if index > 0 { units.extend("; ".encode_utf16()); }
            units.extend_from_slice(error.units());
        }
        Self { message: JsString::from_units(units) }
    }
}
impl fmt::Display for SidecarDocumentError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { fmt::Display::fmt(&self.message, f) }
}
impl std::error::Error for SidecarDocumentError {}
fn errors(value: &Value, kind: SidecarKind, valid_date: impl Fn(&str) -> bool) -> Vec<JsString> {
    match kind { SidecarKind::Identity => validate_identity_document(value, valid_date),
        SidecarKind::Lineage => validate_lineage_document(value, valid_date) }
}
fn validate(value: &Value, kind: SidecarKind, valid_date: impl Fn(&str) -> bool) -> Result<(), SidecarDocumentError> {
    let errors = errors(value, kind, valid_date);
    if errors.is_empty() { Ok(()) } else { Err(SidecarDocumentError::validation(kind, errors)) }
}
/// Ordered JS diagnostics as a lossless JSON value, suitable for host decoding.
pub fn validate_sidecar_document(value: &Value, kind: SidecarKind, valid_date: impl Fn(&str) -> bool) -> Value {
    Value::Array(errors(value, kind, valid_date).into_iter().map(Value::String).collect())
}
fn select(value: &Value, required: &[&str], optional: &[&str]) -> Value {
    let mut fields: Vec<_> = required.iter().map(|&key| (key.into(), value[key].clone())).collect();
    fields.extend(optional.iter().filter_map(|&key| value.get(key).map(|v| (key.into(), v.clone()))));
    Value::Object(fields)
}
fn key(value: &Value) -> &[u16] { value.as_string().map(JsString::units).unwrap_or(&[]) }
/// `JSON.stringify` of the claim tuple, the creators' duplicate key (#8088).
/// A missing field encodes as `null`, as `undefined` does in a JS array. A
/// non-string or non-array field therefore never shares a key with an empty
/// string or list (#14048).
fn signature(fields: &[&Value]) -> String {
    sidecar_json::serialize(&Value::Array(fields.iter().map(|&field| field.clone()).collect()))
}
/// JavaScript truthiness, as the creators test `if (entry.shares)`.
fn truthy(value: &Value) -> bool {
    match value {
        Value::Null | Value::Bool(false) => false,
        Value::Number(n) => *n != 0.0 && !n.is_nan(),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}
/// The items `[...value]` yields: array elements, or a string's code points
/// (a lone surrogate is one item). `None` where spread would throw; callers
/// keep such a value for validation to reject.
fn spread(value: &Value) -> Option<Vec<Value>> {
    match value {
        Value::Array(items) => Some(items.clone()),
        Value::String(text) => {
            let units = text.units();
            let mut items = vec![];
            let mut at = 0;
            while at < units.len() {
                let pair = (0xd800..0xdc00).contains(&units[at])
                    && units.get(at + 1).is_some_and(|next| (0xdc00..0xe000).contains(next));
                let end = at + if pair { 2 } else { 1 };
                items.push(Value::String(JsString::from_units(units[at..end].to_vec())));
                at = end;
            }
            Some(items)
        }
        _ => None,
    }
}
fn spread_or_keep(value: &Value) -> Value { spread(value).map_or_else(|| value.clone(), Value::Array) }
/// The creators' entry projection: lineage copies its lists by spread and
/// keeps `shares` only when truthy, as `diffCreateSidecarValue` does (#14048).
fn normalize_entry(entry: &Value, lineage: bool) -> Value {
    if !lineage { return select(entry, &["base", "here", "reason"], &[]); }
    let mut fields = vec![
        ("base".into(), spread_or_keep(&entry["base"])),
        ("head".into(), spread_or_keep(&entry["head"])),
        ("relation".into(), entry["relation"].clone()),
        ("reason".into(), entry["reason"].clone()),
    ];
    if truthy(&entry["shares"]) { fields.push(("shares".into(), spread_or_keep(&entry["shares"]))); }
    Value::Object(fields)
}
/// `[...new Set(init.deleted ?? [])]` before sorting: strings are unique by
/// code units. A value spread cannot iterate is kept for validation to reject.
fn deleted_keys(value: &Value) -> Value {
    let items = match value {
        Value::Null => vec![],
        _ => match spread(value) { Some(items) => items, None => return value.clone() },
    };
    let mut seen = HashSet::new();
    let mut deleted: Vec<_> = items.into_iter()
        .filter(|v| v.as_string().is_none_or(|s| seen.insert(s.clone()))).collect();
    deleted.sort_by(|a, b| key(a).cmp(key(b)));
    Value::Array(deleted)
}
/// Keep the first occurrence of each claim before field validation and sorting.
fn unique_entries(input: &[Value], lineage: bool) -> Vec<Value> {
    let mut seen = HashSet::new();
    let mut entries = vec![];
    for entry in input {
        // Structural tuples retain field/array boundaries and lossless UTF-16
        // keys, including delimiter code units (#8088). Provenance is first-wins.
        let tuple = if lineage { signature(&[&entry["relation"], &entry["base"], &entry["head"]]) }
            else { signature(&[&entry["base"], &entry["here"]]) };
        if !seen.insert(tuple) { continue; }
        entries.push(normalize_entry(entry, lineage));
    }
    entries
}

/// Native scalar callers retain the existing input and error types.
pub fn create_sidecar(init: &serde_json::Value, kind: SidecarKind, valid_date: impl Fn(&str) -> bool) -> Result<Value, String> {
    create_sidecar_document(&init.into(), kind, valid_date).map_err(|error| error.to_string())
}
/// Normalize and validate without projecting JS strings through scalar-only JSON.
pub fn create_sidecar_document(init: &Value, kind: SidecarKind, valid_date: impl Fn(&str) -> bool) -> Result<Value, SidecarDocumentError> {
    let lineage = matches!(kind, SidecarKind::Lineage);
    let Some(input) = init["entries"].as_array() else {
        return Err(SidecarDocumentError { message: format!("Invalid {} sidecar: entries must be an array", kind.label()).into() });
    };
    let mut entries = unique_entries(input, lineage);
    entries.sort_by(|a, b| {
        let (ab, bb, ah, bh) = if lineage { (&a["base"][0], &b["base"][0], &a["head"][0], &b["head"][0]) }
            else { (&a["base"], &b["base"], &a["here"], &b["here"]) };
        key(ab).cmp(key(bb)).then_with(|| key(ah).cmp(key(bh)))
    });
    let mut fields = vec![
        ("format".into(), Value::String(kind.format().into())),
        ("version".into(), Value::Number(if init.get("keyProperty").is_some() { 2.0 } else { 1.0 })),
        ("base".into(), select(&init["base"], &["hash"], &["path"])),
        ("head".into(), select(&init["head"], &["hash"], &["path"])),
        ("entries".into(), Value::Array(entries)),
    ];
    if lineage { fields.push(("deleted".into(), deleted_keys(&init["deleted"]))); }
    for field in ["created", "keyProperty"] { if let Some(value) = init.get(field) { fields.push((field.into(), value.clone())); } }
    let result = Value::Object(fields);
    validate(&result, kind, valid_date)?;
    Ok(result)
}
/// Syntax diagnostics are host-specific; structural diagnostics retain their order.
pub fn parse_sidecar(text: &str, kind: SidecarKind, valid_date: impl Fn(&str) -> bool) -> Result<Value, String> {
    let value = parse_ordered_json(text).map_err(|e| format!("Invalid {} sidecar: not JSON ({e})", kind.label()))?;
    validate(&value, kind, valid_date).map_err(|error| error.to_string())?;
    Ok(value)
}
pub fn serialize_sidecar(value: &Value) -> String { sidecar_json::serialize(value) }

#[cfg(test)]
#[path = "sidecar_document_tests.rs"]
mod tests;
