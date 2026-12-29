// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which sides of a kept triangle the T-junction repair splits when source
//! cleanup keeps authored corners (#14343), plus compact split storage and
//! sorting helpers for the T-junction plan.

use super::height;
use super::plan::{canon, Apex, Key, Side};
use rustc_hash::FxHashMap;

/// The apexes to split at, by long edge. Interns exact vertex keys into dense
/// `u32` IDs so WASM reuses existing `FxHashMap<[u32; 3], u32>` and
/// `FxHashMap<(u32, u32), u32>` tables instead of monomorphizing 24-byte-key
/// maps and sets.
#[derive(Default)]
pub(super) struct Splits {
    vid: FxHashMap<Key, u32>,
    slots: FxHashMap<(u32, u32), u32>,
    lists: Vec<Vec<Apex>>,
}

impl Splits {
    pub(super) fn from_parts(
        vid: FxHashMap<Key, u32>,
        slots: FxHashMap<(u32, u32), u32>,
        lists: Vec<Vec<Apex>>,
    ) -> Self {
        if lists.is_empty() {
            Self::default()
        } else {
            Self { vid, slots, lists }
        }
    }

    #[inline(never)]
    pub(super) fn get(&self, &(a, b): &Side) -> Option<&[Apex]> {
        let &va = self.vid.get(&a)?;
        let &vb = self.vid.get(&b)?;
        let edge = if va <= vb { (va, vb) } else { (vb, va) };
        let &slot = self.slots.get(&edge)?;
        let list = &self.lists[slot as usize];
        (!list.is_empty()).then_some(list.as_slice())
    }

    #[inline(never)]
    pub(super) fn remove(&mut self, &(a, b): &Side) {
        if let (Some(&va), Some(&vb)) = (self.vid.get(&a), self.vid.get(&b)) {
            let edge = if va <= vb { (va, vb) } else { (vb, va) };
            if let Some(&slot) = self.slots.get(&edge) {
                self.lists[slot as usize].clear();
            }
        }
    }

    pub(super) fn is_empty(&self) -> bool {
        self.lists.iter().all(Vec::is_empty)
    }

    pub(super) fn lists(&self) -> &[Vec<Apex>] {
        &self.lists
    }
}

pub(super) fn intern_key(vid: &mut FxHashMap<Key, u32>, key: Key) -> u32 {
    let next = vid.len() as u32;
    *vid.entry(key).or_insert(next)
}

pub(super) fn pack_undir(a: u32, b: u32) -> u64 {
    let (lo, hi) = if a <= b { (a, b) } else { (b, a) };
    (u64::from(lo) << 32) | u64::from(hi)
}

/// Sort apexes by `(t, key)` using an in-place O(n log n) heapsort so WASM
/// avoids pulling std's full closure-specialized `driftsort_main` for `Apex`.
/// Keys within one long edge are unique, so the order is a strict total order.
#[inline(never)]
pub(super) fn sort_apexes(a: &mut [Apex]) {
    let n = a.len();
    if n < 2 {
        return;
    }
    let less = |x: &Apex, y: &Apex| {
        x.t.total_cmp(&y.t).then_with(|| x.key.cmp(&y.key)).is_lt()
    };
    let sift_down = |a: &mut [Apex], mut root: usize, end: usize| loop {
        let mut child = root * 2 + 1;
        if child >= end {
            break;
        }
        if child + 1 < end && less(&a[child], &a[child + 1]) {
            child += 1;
        }
        if less(&a[root], &a[child]) {
            a.swap(root, child);
            root = child;
        } else {
            break;
        }
    };
    for start in (0..n / 2).rev() {
        sift_down(a, start, n);
    }
    for end in (1..n).rev() {
        a.swap(0, end);
        sift_down(a, 0, end);
    }
}

/// Whether a split of the side with these points, end to end, gives a triangle
/// below the grid with the third corner `w`.
pub(super) fn too_thin(points: &[[f64; 3]], w: [f64; 3], h_eps: f64) -> bool {
    points.windows(2).any(|s| height(s[0], s[1], w).is_none_or(|h| h < h_eps))
}

pub(super) fn point(key: Key) -> [f64; 3] {
    key.map(|c| f32::from_bits(c) as f64)
}

/// The sides the grid-based cleanup splits a triangle along, and those with
/// apexes it refuses to split.
#[derive(Default)]
pub(super) struct GridWalk {
    pub(super) split: Vec<Side>,
    pub(super) refused: Vec<Side>,
}

/// Walk triangle `tri` as the grid-based cleanup does, counting every apex.
#[cold]
#[inline(never)]
pub(super) fn grid_split_sides(at: &Splits, tri: [Key; 3], h_eps: f64) -> GridWalk {
    let mut sides = GridWalk::default();
    walk(at, tri, 0, h_eps, &mut sides);
    sides
}

/// The same walk as `emit`, on positions only.
#[cold]
#[inline(never)]
fn walk(at: &Splits, tri: [Key; 3], depth: u32, h_eps: f64, sides: &mut GridWalk) {
    for e in 0..3 {
        let (u, v, w) = (tri[e], tri[(e + 1) % 3], tri[(e + 2) % 3]);
        let Some(list) = at.get(&canon(u, v)) else {
            continue;
        };
        let mut chain: Vec<Key> = list.iter().map(|a| a.key).collect();
        if u > v {
            chain.reverse();
        }
        chain.insert(0, u);
        chain.push(v);
        let points: Vec<_> = chain.iter().copied().map(point).collect();
        if depth == 4 || too_thin(&points, point(w), h_eps) {
            sides.refused.push(canon(u, v));
            continue;
        }
        sides.split.push(canon(u, v));
        for s in chain.windows(2) {
            walk(at, [s[0], s[1], w], depth + 1, h_eps, sides);
        }
        return;
    }
}
