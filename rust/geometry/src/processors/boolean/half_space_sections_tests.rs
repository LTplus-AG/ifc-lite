// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{f64_sort_key, sort_u64_u32};

// #15652: the two sweeps order ties by source index, including both zero
// signs and NaNs with different signs and payloads.
#[test]
fn sweep_keys_follow_numeric_order_then_source_index() {
    let values = [
        f64::NAN,
        0.0,
        f64::INFINITY,
        -0.0,
        -3.0,
        3.0,
        f64::NEG_INFINITY,
        f64::from_bits(0xfff8_0000_0000_0001),
        -f64::MIN_POSITIVE,
        f64::MIN_POSITIVE,
    ];
    let mut order: Vec<_> = values
        .iter()
        .enumerate()
        .rev()
        .map(|(i, &x)| (f64_sort_key(x), i as u32))
        .collect();
    sort_u64_u32(&mut order);
    for pair in order.windows(2) {
        let [a, b] = [pair[0].1 as usize, pair[1].1 as usize];
        assert!(
            crate::cmp_f64_nan_last(values[a], values[b])
                .then(a.cmp(&b))
                .is_lt(),
            "out of order: {a} before {b}"
        );
    }
}
