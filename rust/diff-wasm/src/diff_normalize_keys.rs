// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Canonicalize the normalizer's keys without changing the order in which
//! transport reads the same object's properties.
use crate::diff_transport::{object_keys, string};
use ifc_lite_diff::JsString;
use js_sys::Array;
use wasm_bindgen::JsValue;

pub(super) fn sorted_host_keys(value: &JsValue) -> Result<Array, JsValue> {
    let keys = object_keys(value)?.iter().map(|key| {
        string(&key).map(|units| (units, key))
    }).collect::<Result<Vec<_>, _>>()?;
    let sorted = Array::new();
    for key in canonical_order(keys) { sorted.push(&key); }
    Ok(sorted)
}

// Keep each original host key alongside its lossless sort key. A scalar
// conversion can reject lone surrogates and puts astral characters after U+E000.
fn canonical_order<T>(mut keys: Vec<(JsString, T)>) -> impl Iterator<Item = T> {
    keys.sort_by(|a, b| a.0.units().cmp(b.0.units()));
    keys.into_iter().map(|(_, key)| key)
}

#[cfg(test)]
#[path = "diff_normalize_keys_tests.rs"]
mod tests;
