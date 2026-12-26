// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Openings authored face to face, put back on one plane (#14697).
//!
//! A doorway is often authored as two half-depth boxes that meet inside the
//! wall. World positions are f32, so in the wall's frame the two faces land
//! micrometres apart, and so do the jambs the boxes share. The boxes then no
//! longer fold into one opening, and a sheet of wall can stay between them in a
//! cut that is closed, which nothing downstream can tell from a wall.
//!
//! Two faces are one when rounding explains the distance AT that place, measured
//! in the direction between them: a wall 300 m out in plan keeps its 0.1 mm
//! features in height. Rounding is that of the coordinates the openings were
//! stored in, which need not be the wall's: a wall is kept relative to its own
//! origin in the browser, its openings only from 1 km out. Faces
//! that several pairs join move together or not at all, so the order of the
//! openings does not matter, and each by at most half the explained distance.

use super::CutterKind;
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::{Point3, Vector3};

/// Files write lengths to about this much (metres).
const AUTHORED: f64 = 1.0e-6;

/// More comparisons than this, and the openings stay as they are stored.
const MAX_COMPARISONS: usize = 1 << 18;

/// The lower and the upper corner.
type Box3 = [[f64; 3]; 2];

/// A box in the wall frame, with the wall centre expressed in the coordinates
/// in which this particular cutter's vertices were rounded.
#[derive(Clone, Copy)]
pub(super) struct StoredBox {
    pub(super) bounds: Box3,
    pub(super) centre: Vector3<f64>,
}

impl StoredBox {
    fn key(&self, i: usize) -> f64 {
        if i < 6 { self.bounds.as_flattened()[i] } else { self.centre[i - 6] }
    }
}

/// Put the faces that touching pairs of boxes share onto one plane.
pub(super) fn align(openings: &mut [CutterKind], axes: &[Vector3<f64>; 3], stored: &[StoredBox]) {
    if openings.len() < 2 {
        return;
    }
    let (mut boxes, slots) = sweep_order(openings, stored);
    if boxes.len() < 2 {
        return;
    }
    // The broad phase may use the coarsest frame. Only the two boxes at
    // a contact can determine whether that contact is within rounding.
    let mut reach = [0.0_f64; 3];
    for b in &boxes {
        let limit = allowance(axes, b.centre, &b.bounds);
        for k in 0..3 {
            reach[k] = reach[k].max(2.0 * limit[k]);
        }
    }
    let mut planes = Planes::new(&boxes);
    let mut comparisons = 0;
    for (a, first) in boxes.iter().enumerate() {
        let one = &first.bounds;
        for (b, second) in boxes.iter().enumerate().skip(a + 1) {
            let other = &second.bounds;
            if other[0][0] > one[1][0] + reach[0] {
                break;
            }
            comparisons += 1;
            if comparisons > MAX_COMPARISONS {
                return;
            }
            let mut shared = *one;
            for k in 0..3 {
                shared[0][k] = one[0][k].max(other[0][k]);
                shared[1][k] = one[1][k].min(other[1][k]);
            }
            if (0..3).any(|k| shared[0][k] - shared[1][k] > reach[k]) {
                continue;
            }
            // Each face contributes half an f32 step in its own storage frame.
            let left = allowance(axes, first.centre, &shared);
            let right = allowance(axes, second.centre, &shared);
            let near = std::array::from_fn(|k| left[k] + right[k]);
            if let Some(meeting) = meeting_axis([one, other], &shared, near) {
                for face in 0..6 {
                    let (side, k) = (face / 3, face % 3);
                    // Both are thicker than the contact: one ends where the other starts.
                    let opposite = if k == meeting { 1 - side } else { side };
                    let joined = if k == meeting {
                        side == usize::from(one[0][k] < other[0][k])
                    } else {
                        (one[side][k] - other[side][k]).abs() <= near[k]
                    };
                    if joined {
                        planes.join(6 * a + face, 6 * b + 3 * opposite + k, near[k]);
                    }
                }
            }
        }
    }
    planes.keep_boxes_open();
    for (face, at) in boxes.iter_mut().flat_map(|b| b.bounds.as_flattened_mut()).enumerate() {
        *at = planes.plane(face).unwrap_or(*at);
    }
    for (opening, slot) in openings.iter_mut().zip(slots) {
        if let CutterKind::Rectangular(lo, hi, _) = opening {
            [*lo, *hi] = boxes[slot].bounds.map(Point3::from);
        }
    }
}

/// Sweep along the wall. Break ties on the remaining coordinates and
/// storage frame so duplicates count once regardless of their file order.
fn sweep_order(openings: &[CutterKind], stored: &[StoredBox]) -> (Vec<StoredBox>, Vec<usize>) {
    let mut order = Vec::new();
    for (i, opening) in openings.iter().enumerate() {
        if matches!(opening, CutterKind::Rectangular(..)) {
            order.push((0.0, i));
        }
    }
    for key in (0..9).rev() {
        sort_by_key(&mut order, stored, key);
    }
    // Like total_cmp, tell the signed zeros apart.
    let differ = |a: &StoredBox, b: &StoredBox| (0..9).any(|i| a.key(i).to_bits() != b.key(i).to_bits());
    let mut boxes = Vec::new();
    let mut slots = vec![0; openings.len()];
    for (_, i) in order {
        if boxes.last().is_none_or(|last| differ(last, &stored[i])) {
            boxes.push(stored[i]);
        }
        slots[i] = boxes.len() - 1;
    }
    (boxes, slots)
}

/// One stable pass of [`sweep_order`]. Out of line, or it is compiled once per key.
#[inline(never)]
fn sort_by_key(order: &mut [(f64, usize)], stored: &[StoredBox], index: usize) {
    for (key, i) in order.iter_mut() {
        *key = stored[*i].key(index);
    }
    super::geom::sort_by_value(order);
}

/// One cutter's contribution to the distance two faces may move apart at
/// their contact. Charge half a step of f32 in this cutter's coordinates,
/// splitting the grid and file tolerances equally between the two cutters.
fn allowance(axes: &[Vector3<f64>; 3], centre: Vector3<f64>, at: &Box3) -> [f64; 3] {
    let mut near = [0.0; 3];
    for c in 0..3 {
        let (mut min, mut max) = (centre[c], centre[c]);
        for k in 0..3 {
            let (a, b) = (axes[k][c] * at[0][k], axes[k][c] * at[1][k]);
            min += a.min(b);
            max += a.max(b);
        }
        let far = min.abs().max(max.abs()) as f32;
        let moved = 0.5 * SNAP_GRID + f64::from(far - far.next_down());
        for k in 0..3 {
            near[k] += axes[k][c].abs() * moved;
        }
    }
    near.map(|distance| 0.5 * (distance + AUTHORED))
}

/// The axis on which two boxes touch: the end of one is the start of the other
/// there, and on the other two they share an area. `shared` is what they share.
fn meeting_axis(pair: [&Box3; 2], shared: &Box3, near: [f64; 3]) -> Option<usize> {
    let mut meeting = None;
    for k in 0..3 {
        let width = shared[1][k] - shared[0][k];
        let thick = pair.iter().all(|b| b[1][k] - b[0][k] > 2.0 * near[k]);
        if width < -near[k] || !thick || (width <= near[k] && meeting.replace(k).is_some()) {
            return None;
        }
    }
    meeting
}

/// A face, and as the root of a group what holds for the whole group.
#[derive(Clone, Copy)]
struct Plane {
    parent: usize,
    /// The lowest and the highest face.
    lo: f64,
    hi: f64,
    /// The least any of its pairs explains.
    explained: f64,
}

/// The faces of all boxes, in groups of faces that are one. Box `i` has the faces
/// `6 * i..6 * i + 6`: its lower side on the three axes, then its upper side.
struct Planes(Vec<Plane>);

impl Planes {
    fn new(boxes: &[StoredBox]) -> Self {
        let faces = boxes.iter().flat_map(|b| b.bounds.as_flattened()).enumerate();
        Self(faces.map(|(parent, &at)| Plane { parent, lo: at, hi: at, explained: f64::INFINITY }).collect())
    }

    fn root(&mut self, mut at: usize) -> usize {
        while self.0[at].parent != at {
            self.0[at].parent = self.0[self.0[at].parent].parent;
            at = self.0[at].parent;
        }
        at
    }

    fn join(&mut self, a: usize, b: usize, explained: f64) {
        let (a, b) = (self.root(a), self.root(b));
        let (one, other) = (self.0[a], self.0[b]);
        self.0[a.max(b)].parent = a.min(b);
        self.0[a.min(b)] = Plane {
            parent: a.min(b),
            lo: one.lo.min(other.lo),
            hi: one.hi.max(other.hi),
            explained: one.explained.min(other.explained).min(explained),
        };
    }

    /// Rule out the groups that hold both faces of one box on an axis.
    fn keep_boxes_open(&mut self) {
        for face in (0..self.0.len()).filter(|face| face % 6 < 3) {
            let lower = self.root(face);
            if lower == self.root(face + 3) {
                self.0[lower].explained = f64::NEG_INFINITY;
            }
        }
    }

    /// Where the group of `face` lies, if rounding explains all of its spread.
    fn plane(&mut self, face: usize) -> Option<f64> {
        let root = self.root(face);
        let Plane { lo, hi, explained, .. } = self.0[root];
        (explained.is_finite() && hi - lo <= explained).then_some((lo + hi) / 2.0)
    }
}

#[cfg(test)]
#[path = "touching_pairs_tests.rs"]
mod tests;
