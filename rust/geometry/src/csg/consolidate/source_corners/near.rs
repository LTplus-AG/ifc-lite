// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The points of a list that lie beside a position, without a pass over the
//! whole list for each position asked about.
//!
//! A face with many seam ends is asked for the source vertex beside each of
//! them, and every output vertex is asked whether a seam end lies beside it. A
//! pass over the list for each made that the product of the two counts, and a
//! list sorted along one axis did the same wherever the points share that
//! coordinate, as the corners of an axis-aligned face do (#15450).
//!
//! Each point is filed under the cell of a cubic lattice it lies in. The step of
//! the lattice is twice the distance asked about, so the quotients of two
//! coordinates within that distance differ by no more than a half, and after
//! rounding their cells differ by no more than one. Past 2^53 steps, where a
//! quotient rounds to even numbers only, two coordinates that close are the
//! same number. A point within that distance of a position on every axis is
//! therefore in the position's cell or in one of the 26 around it.

use super::super::ring_ops::sort_indices;
use super::reach;

type Cell = [i64; 3];

/// A NaN lands in cell 0, where no test of distance accepts it. An infinite or
/// very far coordinate lands in the last cell, with everything else that far.
fn cell_of(at: [f64; 3], step: f64) -> Cell {
    at.map(|v| (v / step).floor() as i64)
}

pub(super) struct Near {
    step: f64,
    /// The cell and the bits of each point, by its place in the list.
    keys: Vec<(Cell, [u64; 3])>,
    /// The places of the points in order of cell, one for each position that
    /// occurs: the first to hold it. A vertex many triangles share is one entry.
    order: Vec<usize>,
}

impl Near {
    /// `within` is at least the distance along an axis inside which any caller
    /// accepts a point, and more than zero.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn new(points: &mut dyn Iterator<Item = [f64; 3]>, within: f64) -> Self {
        let step = 2.0 * within;
        let mut keys = Vec::new();
        for p in points { keys.push((cell_of(p, step), p.map(f64::to_bits))); }
        let mut order: Vec<usize> = (0..keys.len()).collect();
        sort_indices(&mut order, &|a, b| (keys[a], a) < (keys[b], b));
        order.dedup_by(|later, first| keys[*later].1 == keys[*first].1);
        Self { step, keys, order }
    }

    /// Call `visit` with the place of every point that may lie within the reach
    /// of `at`, and of no point twice. The caller tests the distance itself.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn each(&self, at: [f64; 3], visit: &mut dyn FnMut(usize)) {
        let [x, y, z] = cell_of(at, self.step);
        for dx in -1..=1 {
            for dy in -1..=1 {
                // The three cells of one column along z lie together in `order`.
                let (cx, cy) = (x.wrapping_add(dx), y.wrapping_add(dy));
                let low = [cx, cy, z.saturating_sub(1)];
                let from = self.order.partition_point(|&i| self.keys[i].0 < low);
                for &i in &self.order[from..] {
                    let [px, py, pz] = self.keys[i].0;
                    if px != cx || py != cy || pz > z.saturating_add(1) { break; }
                    visit(i);
                }
            }
        }
    }
}

/// Seam ends as emitted, and which of them lie beside a position.
pub(super) struct Ends {
    pub(super) at: Vec<[f32; 3]>,
    near: Near,
}

impl Ends {
    /// A position within `reach` of an end lies barely farther out than the end
    /// does, so its reach is under twice that of the farthest coordinate.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn of(at: Vec<[f32; 3]>) -> Self {
        let mut far = 0.0_f32;
        for end in &at { for v in end { far = far.max(v.abs()); } }
        let widest = 2.0 * f64::from(reach(far));
        let near = Near::new(&mut at.iter().map(|end| end.map(f64::from)), widest);
        Self { at, near }
    }

    /// Call `visit` with the place and position of every end that may lie within
    /// `reach` of `p`. Of ends with the same bits, only the first is visited.
    ///
    /// The ends were once a list sorted by x, cut to the stretch within `reach`
    /// of `p` along x. The same bounds still apply, so that an end on the very
    /// edge of that stretch is in or out exactly as it was.
    pub(super) fn each(&self, p: [f32; 3], visit: &mut dyn FnMut(usize, [f32; 3])) {
        let r = reach(p[0]);
        let (low, high) = (p[0] - r, p[0] + r);
        self.near.each(p.map(f64::from), &mut |i| {
            let end = self.at[i];
            if !(end[0] < low) && end[0] <= high { visit(i, end); }
        });
    }
}
