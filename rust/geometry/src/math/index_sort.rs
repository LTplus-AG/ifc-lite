// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Keep the CSG ordering rules and share their sorting code on wasm32.

use std::cmp::Ordering;

fn sift_down(
    arr: &mut [usize],
    mut root: usize,
    end: usize,
    cmp: &dyn Fn(usize, usize) -> Ordering,
) {
    loop {
        let mut child = root * 2 + 1;
        if child >= end {
            break;
        }
        if child + 1 < end && cmp(arr[child], arr[child + 1]).is_lt() {
            child += 1;
        }
        if !cmp(arr[root], arr[child]).is_lt() {
            break;
        }
        arr.swap(root, child);
        root = child;
    }
}

/// Compact non-generic heapsort over indices (`O(n log n)` worst-case, zero
/// extra allocation, avoids per-type `core::slice::sort*` WASM bloat).
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn sort_indices(order: &mut [usize], cmp: &dyn Fn(usize, usize) -> Ordering) {
    let n = order.len();
    if n < 2 {
        return;
    }
    for start in (0..n / 2).rev() {
        sift_down(order, start, n, cmp);
    }
    for end in (1..n).rev() {
        order.swap(0, end);
        sift_down(order, 0, end, cmp);
    }
}

/// A single index sort avoids a copy of the standard stable sort per
/// comparator in the WASM engine. The original offset breaks every tie.
pub(crate) fn stable_sort_by<T>(items: &mut [T], cmp: impl Fn(&T, &T) -> Ordering) {
    if cfg!(target_arch = "wasm32") {
        sort_by_permutation(items, cmp);
    } else {
        items.sort_by(cmp);
    }
}

/// The places below `count` in the order of `cmp`. Apart from [`sort_by_permutation`], so that
/// the WASM engine has it once and not for every type.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn sorted_places(count: usize, cmp: &dyn Fn(usize, usize) -> Ordering) -> Vec<usize> {
    let mut order: Vec<_> = (0..count).collect();
    sort_indices(&mut order, cmp);
    order
}

fn sort_by_permutation<T>(items: &mut [T], cmp: impl Fn(&T, &T) -> Ordering) {
    if items.len() < 2 {
        return;
    }
    let mut order = sorted_places(items.len(), &|i, j| {
        cmp(&items[i], &items[j]).then(i.cmp(&j))
    });

    // order[dst] is the source to bring here. Follow each cycle, marking
    // finished slots as fixed points. The last source is already in place.
    for start in 0..items.len() {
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
#[path = "index_sort_tests.rs"]
mod tests;
