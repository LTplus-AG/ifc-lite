// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::{canonical_order, JsString};

#[test]
fn normalization_visits_original_keys_in_javascript_order_14315() {
    // JS compares D800 before its extension D800 DC00, then DC00 and E000.
    let keys = vec![
        ("\u{e000}".into(), "bmp"),
        (JsString::from_units(vec![0xdc00]), "low"),
        ("\u{10000}".into(), "pair"),
        (JsString::from_units(vec![0xd800]), "high"),
        ("a".into(), "ascii"),
    ];
    assert_eq!(canonical_order(keys).collect::<Vec<_>>(), ["ascii", "high", "pair", "low", "bmp"]);
}
