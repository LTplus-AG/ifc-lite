// SPDX-License-Identifier: MPL-2.0
//! Authored values in SELECT slots (`select-qualification.ts`'s
//! `serializeAuthoredSelectSlot`): positional edits and created-entity slots (#14996).

use ifc_lite_core::step_encoding::decode_step_literal;
use serde_json::{json, Value};

use super::attrs::is_step_number;
use super::counts::WriteAs;
use super::entities::is_entity_name;
use super::jsval::{js_number_to_string, js_to_number, js_trim, json_to_js_string};
use super::rounded::Notes;
use super::select_named::{
    has_entity_member, invalid_member, is_enum_token, is_numeric_base, is_qualifiable_string, is_ref, named_select,
    normalize_ref, qualifying_member, schema_bit, select_leaves, select_name, NamedSelect,
};
use super::values::{typed_marker_in, typed_token, Unwritable};

/// The attributes no schema declares OPTIONAL whose SELECT holds measures and no text: `(class, slot, schemas)`,
/// with the schema bits of `SELECT_SLOTS`. Blank text clears any other measure. These have no unset form
/// (`isOptionalSlot`).
const REQUIRED_MEASURES: &[(&str, usize, u8)] = &[
    ("IFCCURVESEGMENT", 2, 4),
    ("IFCCURVESEGMENT", 3, 4),
    ("IFCFILLAREASTYLEHATCHING", 1, 7),
    ("IFCPOINTBYDISTANCEEXPRESSION", 0, 4),
];

fn qualified_select_in(
    leaves: &[(&str, &str)],
    value: &Value,
    to: WriteAs,
    notes: &mut Notes,
) -> Result<Option<String>, Unwritable> {
    let families: &[&str] = match value {
        Value::Bool(_) => &["BOOLEAN", "LOGICAL"],
        Value::Number(n) if n.as_f64().is_some_and(f64::is_finite) => &["REAL", "NUMBER", "INTEGER"],
        Value::String(s) if is_qualifiable_string(s) => &["STRING", "BINARY"],
        _ => return Ok(None),
    };
    match qualifying_member(leaves, families) {
        Some(member) => typed_marker_in(member, value, to, notes).map(Some),
        None => Ok(None),
    }
}

/// A `{ typed }` marker in a SELECT with a numeric member: written as the member it names, refused if it names
/// none or its value does not fit.
fn typed_member(
    select: &str,
    leaves: &[(&str, &str)],
    typed: &Value,
    to: WriteAs,
    notes: &mut Notes,
) -> Result<NamedSelect, Unwritable> {
    let type_name = typed.get("type").map(json_to_js_string).unwrap_or_default();
    let token = typed_token(&type_name);
    // The writer refuses the whole export for a malformed STEP identifier.
    if !is_entity_name(&token) {
        return Ok(NamedSelect::NotNumericSelect);
    }
    let inner = typed.get("value").unwrap_or(&Value::Null);
    let matched = leaves.iter().find(|(member, _)| member.eq_ignore_ascii_case(&token));
    let Some((member, base)) = matched.filter(|_| !inner.is_array()) else {
        return Ok(NamedSelect::Rejected(invalid_member(&type_name, select)));
    };
    let text = json_to_js_string(inner);
    let word = js_trim(&text).to_ascii_uppercase();
    let logical = *base == "LOGICAL";
    let fits = if inner.is_string() && (logical || *base == "BOOLEAN") {
        matches!(word.as_str(), "TRUE" | "FALSE" | "T" | "F" | "0" | "1" | ".T." | ".F.")
            || (logical && matches!(word.as_str(), "UNKNOWN" | "U" | ".U."))
    } else {
        // A value with no finite number (`'wrong'`) goes on to the typed writer, which refuses the export
        // (#7679, shared vector `typed-real-with-no-finite-value`).
        !is_numeric_base(base)
            || !js_to_number(inner).is_finite()
            || (!inner.is_boolean() && is_step_number(js_trim(&text)))
    };
    if !fits {
        return Ok(NamedSelect::Rejected(invalid_member(&text, select)));
    }
    typed_marker_in(member, inner, to, notes).map(NamedSelect::Written)
}

/// The values a SELECT with a numeric member admits only as one of its members: booleans, enumeration tokens,
/// lists and `{ typed }` markers. `None` for any other value.
fn strict_member(
    (upper, index, select): (&str, usize, &str),
    leaves: &[(&str, &str)],
    value: &Value,
    to: WriteAs,
    notes: &mut Notes,
) -> Result<Option<NamedSelect>, Unwritable> {
    if !leaves.iter().any(|(_, base)| is_numeric_base(base)) {
        return Ok(None);
    }
    let token = match value {
        Value::Bool(true) => ".T.",
        Value::Bool(false) => ".F.",
        Value::String(s) if is_enum_token(s.trim()) => s.as_str(),
        Value::Array(_) => return Ok(Some(NamedSelect::Rejected(invalid_member("list", select)))),
        _ => {
            let Some(typed) = value.as_object().and_then(|m| m.get("typed")) else { return Ok(None) };
            return typed_member(select, leaves, typed, to, notes).map(Some);
        }
    };
    named_select(upper, index, token, to, notes).map(Some)
}

/// `serializeAuthoredSelectSlot`: positional edits and created-entity slots targeting a SELECT (#14996).
pub(super) fn authored_select(
    upper: &str,
    index: usize,
    value: &Value,
    to: WriteAs,
    notes: &mut Notes,
) -> Result<NamedSelect, Unwritable> {
    let bit = schema_bit(to.schema);
    let Some(select) = select_name(upper, index, bit) else {
        return Ok(NamedSelect::NotNumericSelect);
    };
    let leaves = select_leaves(select, bit);
    if let Some(result) = strict_member((upper, index, select), &leaves, value, to, notes)? {
        return Ok(result);
    }
    let has_numeric = leaves.iter().any(|(_, base)| is_numeric_base(base));
    if let Value::String(s) = value {
        let trimmed = s.trim();
        if is_ref(trimmed) {
            return if has_entity_member(select, bit) {
                Ok(NamedSelect::Written(normalize_ref(trimmed)))
            } else {
                Ok(NamedSelect::Rejected(invalid_member(s, select)))
            };
        }
    }
    // REAL specifies a number format, not a SELECT member. A quoted literal
    // must remain text even when it looks like a reference, number or sentinel.
    if let Some(literal) = value.as_object().and_then(|m| m.get("literal")) {
        let text = json_to_js_string(literal);
        let strings: Vec<&str> = leaves.iter().filter(|(_, b)| *b == "STRING").map(|(m, _)| *m).collect();
        if let [one] = strings.as_slice() {
            return typed_marker_in(one, &Value::String(text), to, notes).map(NamedSelect::Written);
        }
        if strings.is_empty() && has_numeric {
            return Ok(NamedSelect::Rejected(invalid_member(&text, select)));
        }
        return Ok(NamedSelect::NotNumericSelect);
    }
    let unwrapped;
    let effective = if let Some(real) = value.as_object().and_then(|m| m.get("real")) {
        // IfcValue preserves explicit REAL markers in the shared step-log format
        // (#14996, positional-typed-markers). Narrow measure SELECTs still need a member.
        if select == "IfcValue" {
            return Ok(NamedSelect::NotNumericSelect);
        }
        let Some(n) = real.as_f64().filter(|n| n.is_finite()) else {
            return Ok(NamedSelect::NotNumericSelect);
        };
        unwrapped = serde_json::Number::from_f64(n).map_or(Value::Null, Value::Number);
        &unwrapped
    } else {
        value
    };
    if let Some(token) = qualified_select_in(&leaves, effective, to, notes)? {
        return Ok(NamedSelect::Written(token));
    }
    if let Some(n) = effective.as_f64().filter(|n| n.is_finite()) {
        return named_select(upper, index, &js_number_to_string(n), to, notes);
    }
    if let Value::String(s) = effective {
        if is_qualifiable_string(s) && !leaves.iter().any(|(_, b)| matches!(*b, "STRING" | "BINARY")) {
            let required = REQUIRED_MEASURES.iter().any(|r| r.0 == upper && r.1 == index && (r.2 & bit) != 0);
            if required && s.trim().is_empty() {
                return Ok(NamedSelect::Rejected(invalid_member(s, select)));
            }
            return named_select(upper, index, s, to, notes);
        }
    }
    Ok(NamedSelect::NotNumericSelect)
}

/// Each `TYPE(value)` of `members`, as a named edit or a record spells a SELECT member, as the `{ typed }` marker
/// a positional edit gives. A SELECT with a text member reads the plain string as text.
pub(super) fn typed_markers(members: [&str; 2]) -> impl Iterator<Item = Value> {
    members.map(typed_marker).into_iter().flatten()
}

fn typed_marker(member: &str) -> Option<Value> {
    let (type_name, rest) = member.trim().split_once('(')?;
    let inner = rest.strip_suffix(')')?.trim();
    let value = decode_step_literal(inner.as_bytes()).map_or_else(|| inner.to_string(), |text| text.into_owned());
    Some(json!({ "typed": { "type": type_name.trim_end(), "value": value } }))
}
