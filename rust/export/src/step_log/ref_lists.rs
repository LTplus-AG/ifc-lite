// SPDX-License-Identifier: MPL-2.0
//! Named-edit serialization for schema LIST/SET/ARRAY entity-reference slots (#15337).

use serde_json::Value;
use super::attrs::reference_token;

/// `serializeRefListSlot`: wraps a single `#N` into `(#N)`, accepts `()` / `(#N,#M)`,
/// refuses anything else with a warning reason.
pub(crate) fn ref_list_slot(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed == "$" {
        return Some("$".to_string());
    }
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

pub(crate) fn invalid_ref_list(value: &str) -> String {
    format!("{} is not a valid STEP reference list", Value::from(value))
}
