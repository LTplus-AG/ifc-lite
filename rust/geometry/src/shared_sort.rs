// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! One home for sorts that do not need their own copy of the standard sort.
//!
//! Each element type and closure given to `slice::sort_by` links another 5 to
//! 14 KB into the engine WASM. On wasm32 these functions run the index sort
//! the cut code already links. Native builds keep the standard sorts.
//!
//! Do not use them where the comparator has side effects, such as charging the
//! predicate budget: the index sort makes a different number of comparisons.
//! Hot sorts of large slices keep the standard sort as well.

use std::cmp::Ordering;

/// `items.sort_by(cmp)`: stable, so equal items keep their input order. `cmp`
/// must be a total preorder without side effects.
#[inline]
pub fn stable_sort_by<T>(items: &mut [T], cmp: fn(&T, &T) -> Ordering) {
    #[cfg(not(target_arch = "wasm32"))]
    items.sort_by(cmp);
    #[cfg(target_arch = "wasm32")]
    crate::router::voids::compact_sort_by(items, cmp);
}

/// `items.sort_unstable()` for integers, whose equal values cannot be told
/// apart: every correct sort returns the same slice.
#[inline]
pub(crate) fn sort_u128s(items: &mut [u128]) {
    #[cfg(not(target_arch = "wasm32"))]
    items.sort_unstable();
    #[cfg(target_arch = "wasm32")]
    crate::router::voids::compact_sort_by(items, Ord::cmp);
}

/// Ascending by value, then by index: facet clusters and cap holes.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn sort_by_value_then_index(items: &mut [(f64, usize)]) {
    stable_sort_by(items, |a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
}

mod dyn_sort;

pub(crate) use dyn_sort::{sort3_by, sort3_ord, stable_sort_by_dyn};

#[cfg(test)]
#[path = "shared_sort_tests.rs"]
mod tests;
