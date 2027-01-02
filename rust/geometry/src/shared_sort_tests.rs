// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::cmp_f64_nan_last;

/// Deterministic sequence with many repeated keys (xorshift).
fn keys(n: usize, distinct: u64) -> Vec<u64> {
    let mut x = 0x9E37_79B9_7F4A_7C15_u64;
    (0..n)
        .map(|_| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            x % distinct
        })
        .collect()
}

#[test]
fn equal_keys_keep_their_input_order() {
    for n in [0, 1, 2, 3, 20, 21, 33, 64, 257, 5000] {
        for distinct in [1, 2, 7, 1 << 40] {
            let mut items: Vec<(u64, usize)> = keys(n, distinct).into_iter().zip(0..).collect();
            // The input position is the second field, so ordering by both is
            // the one stable result.
            let mut expected = items.clone();
            expected.sort_unstable();
            stable_sort_by(&mut items, |a, b| a.0.cmp(&b.0));
            assert_eq!(items, expected, "n {n}, distinct {distinct}");
            stable_sort_by(&mut items, |a, b| b.0.cmp(&a.0));
            assert!(items
                .windows(2)
                .all(|w| w[0].0 > w[1].0 || (w[0].0 == w[1].0 && w[0].1 < w[1].1)));
        }
    }
}

#[test]
fn float_orders_keep_zeros_and_nan_in_place() {
    let nan = f64::NAN.copysign(1.0);
    let values = [
        nan,
        0.0,
        -1.0,
        -0.0,
        f64::INFINITY,
        0.0,
        -nan,
        -0.0,
        f64::NEG_INFINITY,
    ];
    let order = |cmp: fn(&(f64, usize), &(f64, usize)) -> Ordering| {
        let mut items: Vec<(f64, usize)> = values.into_iter().zip(0..).collect();
        stable_sort_by(&mut items, cmp);
        items.into_iter().map(|(_, at)| at).collect::<Vec<_>>()
    };
    // NaN last in input order, the signed zeros one key in input order.
    assert_eq!(
        order(|a, b| cmp_f64_nan_last(a.0, b.0)),
        [8, 2, 1, 3, 5, 7, 4, 0, 6]
    );
    // `total_cmp`: the negative NaN first, -0.0 before +0.0.
    assert_eq!(
        order(|a, b| a.0.total_cmp(&b.0)),
        [6, 8, 2, 3, 7, 1, 5, 4, 0]
    );
}

#[test]
fn owned_items_move_with_their_keys() {
    let mut items: Vec<(u64, String)> = keys(300, 11)
        .into_iter()
        .enumerate()
        .map(|(at, k)| (k, format!("{k}:{at}")))
        .collect();
    let mut expected = items.clone();
    expected.sort_by_key(|item| item.0);
    stable_sort_by(&mut items, |a, b| a.0.cmp(&b.0));
    assert_eq!(items, expected);
}

#[test]
fn shared_integer_and_value_sorts_match_the_standard_ones() {
    let mut wide: Vec<u128> = keys(500, 40)
        .into_iter()
        .map(|k| u128::from(k) << 60 | u128::from(k))
        .collect();
    let mut expected = wide.clone();
    expected.sort_unstable();
    sort_u128s(&mut wide);
    assert_eq!(wide, expected);

    let mut pairs = [(1.0, 2), (0.0, 3), (1.0, 0), (-0.0, 4), (0.0, 1)];
    sort_by_value_then_index(&mut pairs);
    assert_eq!(pairs.map(|p| p.1), [4, 1, 3, 0, 2]);
}
