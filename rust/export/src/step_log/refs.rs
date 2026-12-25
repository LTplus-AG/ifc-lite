// SPDX-License-Identifier: MPL-2.0
//! `authoredEntityRefs`: the entity references an authored (JSON) value names.

use serde_json::Value;

use super::readers::authored_entity_refs;

/// `authoredEntityRefs`: a `"#N"` string, or the strings of a list.
pub(crate) fn authored_refs(value: &Value) -> Vec<u32> {
    match value {
        Value::Array(items) => items.iter().flat_map(authored_refs).collect(),
        Value::String(s) => authored_entity_refs(s),
        _ => Vec::new(),
    }
}
