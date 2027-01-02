// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::sort_by_permutation;

// #15652: touching faces and projected seam corners keep source order on ties.
// Compare the compact wasm32 path directly with the native stable sort.
#[test]
fn compact_sort_preserves_every_ternary_key_order_through_seven_items() {
    for len in 0..=7 {
        for mut code in 0..3usize.pow(len) {
            let mut items: Vec<_> = (0..len)
                .map(|source| {
                    let key = code % 3;
                    code /= 3;
                    (key, source)
                })
                .collect();
            let mut expected = items.clone();
            expected.sort_by_key(|item| item.0);
            sort_by_permutation(&mut items, |a, b| a.0.cmp(&b.0));
            assert_eq!(items, expected);
        }
    }
}

#[test]
fn sweep_ties_keep_signed_zero_and_nan_payloads_in_input_order() {
    let mut values = [f64::NAN, 0.0, 2.0, -0.0, -f64::NAN, f64::NEG_INFINITY, 2.0];
    let mut expected = values;
    expected.sort_by(|a, b| crate::cmp_f64_nan_last(*a, *b));
    sort_by_permutation(&mut values, |a, b| crate::cmp_f64_nan_last(*a, *b));
    assert_eq!(values.map(f64::to_bits), expected.map(f64::to_bits));
}
