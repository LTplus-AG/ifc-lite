// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::cmp::Ordering;

use super::{sort3_by, sort3_ord, stable_sort_by_dyn_compact};
use crate::cmp_f64_nan_last;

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
fn sort3_by_is_exact_and_stable_on_all_27_key_patterns() {
    for a in 0..3u8 {
        for b in 0..3u8 {
            for c in 0..3u8 {
                let mut actual = [(a, 0usize), (b, 1), (c, 2)];
                let mut expected = actual;
                sort3_by(&mut actual, |x, y| x.0.cmp(&y.0));
                expected.sort_by(|x, y| x.0.cmp(&y.0));
                assert_eq!(actual, expected, "triple ({a}, {b}, {c})");
            }
        }
    }
}

#[test]
fn sort3_ord_matches_sort_unstable_on_all_27_patterns() {
    let pts = [[-2i64, 5, 0], [1, -3, 4], [1, -3, 9]];
    for a in 0..3usize {
        for b in 0..3usize {
            for c in 0..3usize {
                let mut actual = [pts[a], pts[b], pts[c]];
                let mut expected = actual;
                sort3_ord(&mut actual);
                expected.sort_unstable();
                assert_eq!(actual, expected, "triple ({a}, {b}, {c})");
            }
        }
    }
}

#[test]
fn stable_sort_by_dyn_compact_preserves_equal_order_across_sizes() {
    let bias = 3u64;
    for n in [0, 1, 2, 3, 4, 6, 15, 16, 17, 32, 64, 257, 2000] {
        for distinct in [1, 2, 7, 1 << 40] {
            let mut actual: Vec<(u64, usize)> = keys(n, distinct).into_iter().zip(0..).collect();
            let mut expected = actual.clone();
            let cmp = |a: &(u64, usize), b: &(u64, usize)| (a.0 + bias).cmp(&(b.0 + bias));
            stable_sort_by_dyn_compact(&mut actual, &cmp);
            expected.sort_by(cmp);
            assert_eq!(actual, expected, "n {n}, distinct {distinct}");

            // Re-running on the already-sorted slice exercises the fast path.
            let mut sorted_again = actual.clone();
            stable_sort_by_dyn_compact(&mut sorted_again, &cmp);
            assert_eq!(sorted_again, expected, "already-sorted n {n}, distinct {distinct}");
        }
    }
}

#[test]
fn stable_sort_by_dyn_compact_preserves_float_zero_and_nan_ties() {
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
        0.0,
        -0.0,
        nan,
        2.0,
        -2.0,
        -nan,
        1.0,
        -1.0,
        0.0,
        -0.0,
        3.0,
    ];
    for (name, cmp) in [
        (
            "nan_last",
            (&|a: &(f64, usize), b: &(f64, usize)| cmp_f64_nan_last(a.0, b.0))
                as &dyn Fn(&(f64, usize), &(f64, usize)) -> Ordering,
        ),
        (
            "total_cmp",
            (&|a: &(f64, usize), b: &(f64, usize)| a.0.total_cmp(&b.0))
                as &dyn Fn(&(f64, usize), &(f64, usize)) -> Ordering,
        ),
    ] {
        let mut actual: Vec<(f64, usize)> = values.into_iter().zip(0..).collect();
        let mut expected = actual.clone();
        stable_sort_by_dyn_compact(&mut actual, cmp);
        expected.sort_by(cmp);
        let bits = |v: &[(f64, usize)]| v.iter().map(|&(x, i)| (x.to_bits(), i)).collect::<Vec<_>>();
        assert_eq!(bits(&actual), bits(&expected), "float order {name}");
    }
}

#[test]
fn unstable_sites_invariance_on_equal_or_unique_keys() {
    // Plain integers with duplicates: every correct sort yields the exact same bytes.
    let mut wide: Vec<u128> = keys(256, 17)
        .into_iter()
        .map(|k| (u128::from(k) << 64) | u128::from(k % 5))
        .collect();
    let mut wide_expected = wide.clone();
    super::super::sort_u128s(&mut wide);
    wide_expected.sort_unstable();
    assert_eq!(wide, wide_expected);

    let mut wide_compact = wide.clone();
    stable_sort_by_dyn_compact(&mut wide_compact, &|a, b| a.cmp(b));
    assert_eq!(wide_compact, wide_expected);

    // Canonical group ordering on unique leading IDs matches `sort_unstable_by_key`
    // regardless of input permutation (the invariant cut_cache/key.rs relies on).
    let perms = [
        [0usize, 1, 2, 3],
        [3, 1, 0, 2],
        [2, 3, 1, 0],
        [1, 0, 3, 2],
    ];
    let base: [Vec<u32>; 4] = [vec![10, 12], vec![2, 5], vec![7, 9], vec![4, 8]];
    let mut reference = base.to_vec();
    reference.sort_unstable_by_key(|g| g[0]);
    for perm in perms {
        let mut groups: Vec<Vec<u32>> = perm.into_iter().map(|i| base[i].clone()).collect();
        super::super::stable_sort_by(&mut groups, |a, b| a[0].cmp(&b[0]));
        assert_eq!(groups, reference, "perm {perm:?}");
        let mut compact: Vec<Vec<u32>> = perm.into_iter().map(|i| base[i].clone()).collect();
        stable_sort_by_dyn_compact(&mut compact, &|a, b| a[0].cmp(&b[0]));
        assert_eq!(compact, reference, "compact perm {perm:?}");
    }
}
