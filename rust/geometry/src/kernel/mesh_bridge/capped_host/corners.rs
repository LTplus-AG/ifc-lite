// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Corners and edges of a host as numbers in the order of their positions (#14572).

use super::{sub3, SNAP_GRID};
use crate::kernel::arrangement::Tri;

/// A corner in steps of the grid from the low corner of the host's box.
pub(super) type Key = [i64; 3];

/// Where the corner `p` lies, seen from `base`.
pub(super) fn place(p: Key, base: [f64; 3]) -> [f64; 3] {
    [0, 1, 2].map(|i| base[i] + p[i] as f64 * SNAP_GRID)
}

/// A number for each corner of each triangle, the same where they meet and in the
/// order of their positions, and the position that goes with each number.
pub(super) fn number_corners(tris: &[Tri], base: [f64; 3]) -> (Vec<usize>, Vec<Key>) {
    let mut corners = vec![0; tris.len() * 3];
    for i in 0..3 {
        let mut along = Vec::with_capacity(corners.len());
        for p in tris.iter().flatten() {
            along.push(((p[i] - base[i]) / SNAP_GRID) as usize);
        }
        corners = number(&corners, &along);
    }
    let mut places = vec![[0; 3]; corners.len()];
    for (&number, p) in corners.iter().zip(tris.iter().flatten()) {
        places[number] = sub3(*p, base).map(|d| (d / SNAP_GRID) as i64);
    }
    (corners, places)
}

/// The place of each pair `(major[i], minor[i])` among all of them in their order.
/// Equal ones share a place. Pairs of numbers are what the kernel sorts anyway, and
/// each other type that is sorted adds 9 KB to the engine.
#[inline(never)]
pub(super) fn number(major: &[usize], minor: &[usize]) -> Vec<usize> {
    let mut by_minor: Vec<(usize, usize)> = minor.iter().enumerate().map(|(i, &m)| (m, i)).collect();
    by_minor.sort_unstable();
    let mut order: Vec<(usize, usize)> = by_minor.iter().enumerate().map(|(at, p)| (major[p.1], at)).collect();
    order.sort_unstable();
    let mut numbers = vec![0; major.len()];
    let (mut last, mut count) = (None, 0);
    for (high, at) in order {
        let (low, i) = by_minor[at];
        if last.is_some_and(|last| last != (high, low)) {
            count += 1;
        }
        last = Some((high, low));
        numbers[i] = count;
    }
    numbers
}
