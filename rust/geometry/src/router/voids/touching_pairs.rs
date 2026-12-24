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
use crate::Vector3;

/// Files write lengths to about this much (metres).
const AUTHORED: f64 = 1.0e-6;

/// More comparisons than this, and the openings stay as they are stored.
const MAX_COMPARISONS: usize = 1 << 18;

/// The lower and the upper corner.
type Box3 = [[f64; 3]; 2];

/// Put the faces that touching pairs of boxes share onto one plane. The boxes
/// are in the frame `axes` around `centre`, in the coordinates they were stored in.
pub(super) fn align(openings: &mut [CutterKind], axes: &[Vector3<f64>; 3], centre: Vector3<f64>) {
    if openings.len() < 2 {
        return;
    }
    let (boxes, slots) = sweep_order(openings);
    if boxes.len() < 2 {
        return;
    }
    let furthest = |side: usize, pick: fn(f64, f64) -> f64| {
        std::array::from_fn(|k| boxes.iter().map(|b| b[side][k]).fold(boxes[0][side][k], pick))
    };
    let reach = explained(axes, centre, furthest(0, f64::min), furthest(1, f64::max));
    let mut planes: [Planes; 3] = std::array::from_fn(|k| Planes::new(&boxes, k));
    let mut comparisons = 0;
    for (a, one) in boxes.iter().enumerate() {
        for (b, other) in boxes.iter().enumerate().skip(a + 1) {
            if other[0][0] > one[1][0] + reach[0] {
                break;
            }
            comparisons += 1;
            if comparisons > MAX_COMPARISONS {
                return;
            }
            let lo: [f64; 3] = std::array::from_fn(|k| one[0][k].max(other[0][k]));
            let hi: [f64; 3] = std::array::from_fn(|k| one[1][k].min(other[1][k]));
            if (0..3).any(|k| lo[k] - hi[k] > reach[k]) {
                continue;
            }
            let near = explained(axes, centre, lo, hi);
            if let Some(k) = meeting_axis([one, other], lo, hi, near) {
                // Both are thicker than the contact: one ends where the other starts.
                let side = usize::from(one[0][k] < other[0][k]);
                planes[k].join((a, side), (b, 1 - side), near[k]);
                for j in (0..3).filter(|&j| j != k) {
                    for side in (0..2).filter(|&s| (one[s][j] - other[s][j]).abs() <= near[j]) {
                        planes[j].join((a, side), (b, side), near[j]);
                    }
                }
            }
        }
    }
    planes.iter_mut().for_each(Planes::keep_boxes_open);
    for (opening, at) in openings.iter_mut().zip(slots) {
        if let CutterKind::Rectangular(lo, hi, _) = opening {
            for (side, corner) in [lo, hi].into_iter().enumerate() {
                for (k, planes) in planes.iter_mut().enumerate() {
                    corner[k] = planes.plane((at, side)).unwrap_or(corner[k]);
                }
            }
        }
    }
}

/// Sweep by the lower corner along the run. Break ties on all remaining
/// coordinates so duplicate boxes occupy one slot in the comparison budget.
/// Keep the slot for each opening to write the planes back in file order.
fn sweep_order(openings: &[CutterKind]) -> (Vec<Box3>, Vec<usize>) {
    let mut order: Vec<_> = openings
        .iter()
        .enumerate()
        .filter_map(|(i, op)| matches!(op, CutterKind::Rectangular(..)).then_some((0.0, i)))
        .collect();

    // Stable passes from the least significant coordinate to the first give
    // lexicographic order without a separate sort specialized for whole boxes.
    for coord in (0..6).rev() {
        for (key, i) in &mut order {
            if let CutterKind::Rectangular(lo, hi, _) = &openings[*i] {
                *key = if coord < 3 { lo[coord] } else { hi[coord - 3] };
            }
        }
        super::geom::sort_by_value(&mut order);
    }

    let mut boxes = Vec::<Box3>::new();
    let mut slots = vec![0; openings.len()];
    for (_, i) in order {
        if let CutterKind::Rectangular(lo, hi, _) = &openings[i] {
            let bounds: Box3 = [(*lo).into(), (*hi).into()];
            // Match total_cmp, including its distinction between signed zeros.
            let bits = |b: &Box3| b.map(|corner| corner.map(f64::to_bits));
            if boxes.last().is_none_or(|last| bits(last) != bits(&bounds)) {
                boxes.push(bounds);
            }
            slots[i] = boxes.len() - 1;
        }
    }
    (boxes, slots)
}

/// Per frame axis, the largest distance rounding explains between two faces that
/// meet in the box between `lo` and `hi`: each stored coordinate was rounded to
/// f32 on both, and the host may have been put on the kernel grid.
fn explained(axes: &[Vector3<f64>; 3], centre: Vector3<f64>, lo: [f64; 3], hi: [f64; 3]) -> [f64; 3] {
    let moved: [f64; 3] = std::array::from_fn(|c| {
        let (mut min, mut max) = (centre[c], centre[c]);
        for k in 0..3 {
            let (a, b) = (axes[k][c] * lo[k], axes[k][c] * hi[k]);
            min += a.min(b);
            max += a.max(b);
        }
        let far = min.abs().max(max.abs()) as f32;
        // Half a step of f32 for each of the two faces.
        0.5 * SNAP_GRID + f64::from(far - far.next_down())
    });
    std::array::from_fn(|k| (0..3).map(|c| axes[k][c].abs() * moved[c]).sum::<f64>() + AUTHORED)
}

/// The axis on which two boxes touch: the end of one is the start of the other
/// there, and on the other two they share an area. `lo..hi` is what they share.
fn meeting_axis(pair: [&Box3; 2], lo: [f64; 3], hi: [f64; 3], near: [f64; 3]) -> Option<usize> {
    let thick = |k: usize| pair.iter().all(|b| b[1][k] - b[0][k] > 2.0 * near[k]);
    if (0..3).any(|k| hi[k] - lo[k] < -near[k] || !thick(k)) {
        return None;
    }
    let mut meeting = (0..3).filter(|&k| hi[k] - lo[k] <= near[k]);
    meeting.next().filter(|_| meeting.next().is_none())
}

/// One face of a box on some axis: the box, and 0 for the lower side or 1.
type Face = (usize, usize);

/// The faces of all boxes on one axis, in groups of faces that are one.
struct Planes {
    parent: Vec<usize>,
    /// Per root: lowest and highest face, and the least any of its pairs explains.
    spans: Vec<(f64, f64, f64)>,
}

impl Planes {
    fn new(boxes: &[Box3], k: usize) -> Self {
        let spans: Vec<_> = boxes.iter().flat_map(|b| [b[0][k], b[1][k]]).map(|at| (at, at, f64::INFINITY)).collect();
        Self { parent: (0..spans.len()).collect(), spans }
    }

    fn root(&mut self, (index, side): Face) -> usize {
        let mut at = 2 * index + side;
        while self.parent[at] != at {
            self.parent[at] = self.parent[self.parent[at]];
            at = self.parent[at];
        }
        at
    }

    fn join(&mut self, a: Face, b: Face, explained: f64) {
        let (a, b) = (self.root(a), self.root(b));
        let ((lo, hi, least), (other_lo, other_hi, other)) = (self.spans[a], self.spans[b]);
        self.parent[a.max(b)] = a.min(b);
        self.spans[a.min(b)] = (lo.min(other_lo), hi.max(other_hi), least.min(other).min(explained));
    }

    /// Rule out the groups that hold both faces of one box.
    fn keep_boxes_open(&mut self) {
        for index in 0..self.parent.len() / 2 {
            let (lower, upper) = (self.root((index, 0)), self.root((index, 1)));
            if lower == upper {
                self.spans[lower].2 = f64::NEG_INFINITY;
            }
        }
    }

    /// Where the group of `face` lies, if rounding explains all of its spread.
    fn plane(&mut self, face: Face) -> Option<f64> {
        let root = self.root(face);
        let (lo, hi, explained) = self.spans[root];
        (explained.is_finite() && hi - lo <= explained).then_some((lo + hi) / 2.0)
    }
}

#[cfg(test)]
#[path = "touching_pairs_tests.rs"]
mod tests;
