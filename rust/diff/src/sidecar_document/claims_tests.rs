// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::{unique_entries, Value};
use serde_json::json;

// Both forms fail validation, so a public error alone cannot show whether
// deduplication preserved the two distinct claim tuples (#14203, #14175).
#[test]
fn null_and_empty_lists_survive_dedup_as_distinct_claims_14203() {
    for field in ["base", "head"] {
        let claim = |keys, reason: &str| {
            let mut entry = json!({"relation": "identity", "base": ["b"], "head": ["h"], "reason": reason});
            entry[field] = keys;
            Value::from(&entry)
        };
        for (first, second) in [(json!(null), json!([])), (json!([]), json!(null))] {
            let input = [claim(first.clone(), "first"), claim(second, "second"), claim(first, "later")];
            let unique = unique_entries(&input, true);
            assert_eq!(unique.len(), 2, "{field}: {unique:?}");
            for (got, expected) in unique.iter().zip(&input) {
                assert_eq!(got[field], expected[field]);
                assert_eq!(got["reason"], expected["reason"]);
            }
        }
    }
}
