// SPDX-License-Identifier: MPL-2.0
//! Named-edit serialization for schema LIST/SET/ARRAY slots (#15337).

use serde_json::Value;
use super::attrs::{has, mask_column, not_a_number, reference_token, row};
use super::jsval::js_to_number;

/// None identifies a scalar. A refused list edit must also leave a preceding
/// positional override in place when the mutation log is replayed.
pub(super) fn named_list(upper: &str, index: usize, schema: &str, value: &str) -> Option<Result<String, String>> {
    let column = mask_column(schema);
    let masks = row(upper)?.2;
    if !has(masks.aggregates[column], index) {
        return None;
    }
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed == "$" {
        return Some(if has(masks.optional_lists[column], index) {
            Ok("$".to_string())
        } else {
            Err(format!("{} cannot clear a required list", Value::from(value)))
        });
    }
    let points = upper == "IFCOFFSETCURVEBYDISTANCES" && index == 1;
    if !points && has(masks.ref_lists[column], index) {
        return Some(match ref_list_slot(trimmed) {
            Some(token) if token == "()" && has(masks.nonempty_lists[column], index) =>
                Err(format!("{} is empty and this list requires entries", Value::from(value))),
            Some(token) => Ok(token),
            None => Err(format!("{} is not a valid STEP reference list", Value::from(value))),
        });
    }
    Some(Err(if (points || has(masks.reals[column], index)) && !js_to_number(&Value::from(trimmed)).is_finite() {
        not_a_number(value, true)
    } else {
        format!("{} is not a STEP list; use a positional array", Value::from(value))
    }))
}

/// `serializeRefListSlot`: wraps a single `#N` into `(#N)`, accepts `()` / `(#N,#M)`,
/// refuses anything else with a warning reason.
fn ref_list_slot(trimmed: &str) -> Option<String> {
    if trimmed == "*" {
        return Some("*".to_string());
    }
    if let Some(single) = reference_token(trimmed) {
        return Some(format!("({single})"));
    }
    if let Some(inner) = trimmed.strip_prefix('(').and_then(|s| s.strip_suffix(')')) {
        let inner = inner.trim();
        if inner.is_empty() {
            return Some("()".to_string());
        }
        let mut items = Vec::new();
        for part in inner.split(',') {
            items.push(reference_token(part.trim())?);
        }
        return Some(format!("({})", items.join(",")));
    }
    None
}

/// A previously accepted named list becomes the positional value behind a
/// refused edit. Keep reference digits as text, including very large ids.
pub(super) fn list_value(token: &str) -> Value {
    match token {
        "$" => Value::Null,
        "*" => Value::from("*"),
        "()" => Value::Array(Vec::new()),
        _ => Value::Array(token[1..token.len() - 1].split(',').map(Value::from).collect()),
    }
}
