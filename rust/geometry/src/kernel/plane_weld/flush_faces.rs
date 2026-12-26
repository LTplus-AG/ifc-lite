// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Move a flush cutter FACE onto the host plane as a whole.
//!
//! [`super::promotion`] decides per corner, and three of its rules can part the
//! corners of one face: an admitted Q20 lift reaches one plane and leaves the
//! corner's second plane a snap step away, a lift out of range of the first
//! coplanar host triangle is dropped, and the transversal veto reads a cap's
//! internal diagonals. On a mitred steel section, cut by a brep of the same
//! section a snap step slimmer, some corners of a flange face then lie on the
//! host's flange and others beside it. The tilted face is no longer the host's
//! face, and a loose sheet of the flange stays behind.
//!
//! An axis-aligned face needs no lift. Setting one coordinate is exact, and
//! every triangle that shares a corner follows it, so a closed cutter stays closed.

use super::incidence::ExactFaceIncidences;
use super::separate_incidence::{key, Key};
use crate::kernel::{
    arrangement::Tri,
    near_band::{exact_vertex_set, vertex_bits, NearBand},
    retriangulate::projection_axis,
};
use rustc_hash::FxHashSet;

/// Is `t` a nondegenerate triangle with one coordinate along `axis`?
fn is_flat(t: &Tri, axis: usize) -> bool {
    t[0][axis] == t[1][axis] && t[0][axis] == t[2][axis] && projection_axis(t).is_some()
}

/// Move every axis-aligned cutter face that lies within the weld band of a
/// parallel host plane onto that plane. Returns the number of vertices moved.
///
/// The gate is the plane and the band [`super::promotion`] already uses. A face
/// stays put when it is exactly on a host plane, when one of its corners is a
/// host vertex (#3353), when a corner would leave another face it shares exactly
/// with the host, such as a chamfer (#7292), or when faces at two different
/// coordinates are bound for the same plane. The corner rules then decide alone.
/// They flatten a cutter thinner than the band, and so does this step when the
/// cutter's other side is on the plane already.
///
/// One axis at a time, each against the ORIGINAL cutter: a corner that stays on a
/// shared plane along each of its axes stays on it along all of them. Plain loops
/// over containers the engine already has, because this step is also a download.
pub(super) fn align(cutter: &mut [Tri], host: &[Tri]) -> usize {
    let band = NearBand::from_operands(cutter, host);
    let original = cutter.to_vec();
    // Built for the first face in reach of a plane. Most cutters have none.
    let mut kept = None;
    for axis in 0..3 {
        let mut planes: Vec<f64> = Vec::new();
        for t in host {
            if is_flat(t, axis) {
                planes.push(t[0][axis]);
            }
        }
        planes.sort_by(f64::total_cmp);
        planes.dedup();
        let mut normal = [0.0; 3];
        normal[axis] = 1.0;
        let band2 = band.scaled_band2(normal, 1.0);
        // The place in `planes` of the nearest plane, unless `value` is on it or out
        // of its reach. On a tie the lower plane wins, whatever the face order.
        let nearest = |value: f64| -> Option<usize> {
            let above = planes.partition_point(|&v| v < value);
            let below = above.saturating_sub(1);
            let offset = |i: usize| planes.get(i).map_or(f64::INFINITY, |plane| (plane - value).abs());
            let i = if offset(below) <= offset(above) { below } else { above };
            let reach = offset(i);
            (reach != 0.0 && reach * reach <= band2).then_some(i)
        };
        // Per host plane, the one cutter coordinate that may move onto it. The plane
        // itself while there is none. NaN, which equals nothing, once a second
        // coordinate or a corner that must stay forbids the move.
        let mut sources = planes.clone();
        for t in &original {
            if !is_flat(t, axis) {
                continue;
            }
            let value = t[0][axis];
            let Some(i) = nearest(value) else { continue };
            let (vertices, shared) = kept.get_or_insert_with(|| {
                (exact_vertex_set(host), ExactFaceIncidences::new(&original, host))
            });
            if sources[i] == planes[i] {
                sources[i] = value;
            }
            for corner in t {
                let mut foot = *corner;
                foot[axis] = planes[i];
                if sources[i] != value
                    || vertices.contains(&vertex_bits(corner))
                    || !shared.admits(*corner, foot, host)
                {
                    sources[i] = f64::NAN;
                }
            }
        }
        let mut moving = FxHashSet::<Key>::default();
        for t in &original {
            let value = t[0][axis];
            if is_flat(t, axis) && nearest(value).is_some_and(|i| sources[i] == value) {
                for corner in t {
                    moving.insert(key(corner));
                }
            }
        }
        for (t, from) in cutter.iter_mut().zip(&original) {
            for (corner, from) in t.iter_mut().zip(from) {
                if moving.contains(&key(from)) {
                    if let Some(i) = nearest(from[axis]) {
                        corner[axis] = planes[i];
                    }
                }
            }
        }
    }
    let mut moved = 0;
    for (t, from) in cutter.iter().zip(&original) {
        for (corner, from) in t.iter().zip(from) {
            moved += usize::from(corner != from);
        }
    }
    moved
}

#[cfg(test)]
#[path = "flush_faces_tests.rs"]
mod tests;
