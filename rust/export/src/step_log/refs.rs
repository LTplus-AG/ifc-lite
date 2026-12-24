// SPDX-License-Identifier: MPL-2.0
//! `authoredEntityRefs`: the entity references an authored (JSON) value names.

use serde_json::Value;

use super::jsval::JsVal;
use super::readers::authored_entity_refs;

/// `authoredEntityRefs`: a `"#N"` string, or the strings of a list.
pub(crate) fn authored_refs(value: &Value) -> Vec<u32> {
    match value {
        Value::Array(items) => items.iter().flat_map(authored_refs).collect(),
        Value::String(s) => authored_entity_refs(s),
        _ => Vec::new(),
    }
}

/// A slot of an effective record: the extractor's value, or an authored one.
#[derive(Debug, Clone)]
pub(crate) enum Slot {
    Source(JsVal),
    Authored(Value),
}
