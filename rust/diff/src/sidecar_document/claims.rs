// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Identity and lineage claims are distinct before normalization or validation.
use super::{normalize_entry, Value};
use crate::sidecar_json;
use std::collections::HashSet;

/// `JSON.stringify` of the claim tuple, the creators' duplicate key (#8088).
/// A missing field encodes as `null`, as `undefined` does in a JS array. A
/// non-string or non-array field therefore never shares a key with an empty
/// string or list (#14048).
fn signature(fields: &[&Value]) -> String {
    sidecar_json::serialize(&Value::Array(fields.iter().map(|&field| field.clone()).collect()))
}

/// Keep the first occurrence of each claim before field validation and sorting.
pub(super) fn unique_entries(input: &[Value], lineage: bool) -> Vec<Value> {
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

#[cfg(test)]
#[path = "claims_tests.rs"]
mod tests;
