// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Compact helpers for 3-element arrays and capturing comparators on wasm32.
//!
//! Each distinct element type and closure passed to `slice::sort_by` links
//! another copy of `driftsort` / `pdqsort` into the capped engine WASM. The
//! helpers here eliminate those copies without changing tie order: fixed
//! triples use a 3-compare stable network, and capturing comparators on wasm32
//! use zero-allocation stable insertion sort for `<= 16` items and
//! [`crate::math::sort_indices`] for larger slices, while native builds keep
//! `slice::sort_by`.

use std::cmp::Ordering;

/// Stable 3-element sort for `Ord` items whose equal values are
/// indistinguishable (e.g. quantized `[i64; 3]` corners).
#[inline]
pub(crate) fn sort3_ord<T: Ord>(items: &mut [T; 3]) {
    if items[0] > items[1] {
        items.swap(0, 1);
    }
    if items[1] > items[2] {
        items.swap(1, 2);
    }
    if items[0] > items[1] {
        items.swap(0, 1);
    }
}

/// Stable 3-element sort with a comparator (swaps only on `Ordering::Greater`,
/// so equal items keep their input order).
#[inline]
pub(crate) fn sort3_by<T>(items: &mut [T; 3], mut cmp: impl FnMut(&T, &T) -> Ordering) {
    if cmp(&items[0], &items[1]).is_gt() {
        items.swap(0, 1);
    }
    if cmp(&items[1], &items[2]).is_gt() {
        items.swap(1, 2);
    }
    if cmp(&items[0], &items[1]).is_gt() {
        items.swap(0, 1);
    }
}

/// `items.sort_by(cmp)` for capturing comparators. Equal items keep their
/// input order. Native builds run `slice::sort_by`; wasm32 routes through
/// [`stable_sort_by_dyn_compact`].
///
/// Do not use where `cmp` has side effects (such as charging the predicate
/// budget): on wasm32 this makes a different number of comparisons than
/// `slice::sort_by`.
#[inline]
pub(crate) fn stable_sort_by_dyn<T>(items: &mut [T], cmp: &dyn Fn(&T, &T) -> Ordering) {
    #[cfg(not(target_arch = "wasm32"))]
    items.sort_by(cmp);
    #[cfg(target_arch = "wasm32")]
    stable_sort_by_dyn_compact(items, cmp);
}

/// Compact stable sort for capturing comparators on wasm32. Small slices
/// (`<= 16`) use zero-allocation stable insertion sort; already-sorted inputs
/// return without allocating; larger unsorted slices reuse
/// [`crate::math::sort_indices`] with original index tie-breaking.
#[cfg(any(target_arch = "wasm32", test))]
pub(crate) fn stable_sort_by_dyn_compact<T>(items: &mut [T], cmp: &dyn Fn(&T, &T) -> Ordering) {
    let n = items.len();
    if n < 2 {
        return;
    }
    if n <= 16 {
        for i in 1..n {
            let mut j = i;
            while j > 0 && cmp(&items[j - 1], &items[j]).is_gt() {
                items.swap(j - 1, j);
                j -= 1;
            }
        }
        return;
    }
    if items.is_sorted_by(|a, b| cmp(a, b).is_le()) {
        return;
    }
    let mut order: Vec<usize> = (0..n).collect();
    crate::math::sort_indices(&mut order, &|i, j| {
        cmp(&items[i], &items[j]).then(i.cmp(&j))
    });
    for start in 0..n {
        let mut dst = start;
        while order[dst] != start {
            let src = order[dst];
            items.swap(dst, src);
            order[dst] = dst;
            dst = src;
        }
        order[dst] = dst;
    }
}

#[cfg(test)]
#[path = "dyn_sort_tests.rs"]
mod tests;
