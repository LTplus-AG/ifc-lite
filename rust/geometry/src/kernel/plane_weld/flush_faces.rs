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
    near_band::{vertex_bits, NearBand},
    retriangulate::projection_axis,
};
use rustc_hash::FxHashMap;

/// The axis and coordinate of a nondegenerate axis-aligned triangle.
fn axis_plane(t: &Tri) -> Option<(usize, f64)> {
    let axis = (0..3).find(|&k| t[0][k] == t[1][k] && t[0][k] == t[2][k])?;
    projection_axis(t)?;
    Some((axis, t[0][axis]))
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
pub(super) fn align(cutter: &mut [Tri], host: &[Tri]) -> usize {
    let mut planes: [Vec<f64>; 3] = Default::default();
    for (axis, value) in host.iter().filter_map(axis_plane) {
        planes[axis].push(value);
    }
    for values in &mut planes {
        values.sort_unstable_by(f64::total_cmp);
        values.dedup();
    }
    let band = NearBand::from_operands(cutter, host);
    let nearest = |axis: usize, value: f64| -> Option<f64> {
        let mut normal = [0.0; 3];
        normal[axis] = 1.0;
        let values = &planes[axis];
        let at = values.partition_point(|&v| v < value);
        // On a tie the lower plane wins, whatever the face order.
        let plane = values[at.saturating_sub(1)..values.len().min(at + 1)]
            .iter()
            .copied()
            .min_by(|a, b| (a - value).abs().total_cmp(&(b - value).abs()))?;
        let offset = plane - value;
        (offset != 0.0 && offset * offset <= band.scaled_band2(normal, 1.0)).then_some(plane)
    };
    let mut flush: Vec<(usize, usize, f64)> = Vec::new();
    // Per host plane, the one cutter coordinate that may move onto it. `None`
    // once a second coordinate, a host vertex or a shared host face forbids it.
    let mut sources: FxHashMap<(usize, u64), Option<f64>> = FxHashMap::default();
    let host_vertices = crate::kernel::near_band::exact_vertex_set(host);
    for (i, t) in cutter.iter().enumerate() {
        let Some((axis, value)) = axis_plane(t) else { continue };
        let Some(plane) = nearest(axis, value) else { continue };
        flush.push((i, axis, plane));
        let source = sources.entry((axis, plane.to_bits())).or_insert(Some(value));
        if *source != Some(value) || t.iter().any(|p| host_vertices.contains(&vertex_bits(p))) {
            *source = None;
        }
    }
    if flush.is_empty() {
        return 0;
    }
    // One axis at a time is enough: a corner that stays on a shared plane along
    // each of its axes stays on it along all of them.
    let shared = ExactFaceIncidences::new(cutter, host);
    for &(i, axis, plane) in &flush {
        let leaves_shared_face = |corner: &[f64; 3]| {
            let mut foot = *corner;
            foot[axis] = plane;
            !shared.admits(*corner, foot, host)
        };
        if cutter[i].iter().any(leaves_shared_face) {
            sources.insert((axis, plane.to_bits()), None);
        }
    }
    flush.retain(|&(_, axis, plane)| sources[&(axis, plane.to_bits())].is_some());
    let mut targets: FxHashMap<Key, [f64; 3]> = FxHashMap::default();
    for (i, axis, plane) in flush {
        for corner in &cutter[i] {
            targets.entry(key(corner)).or_insert(*corner)[axis] = plane;
        }
    }
    let mut moved = 0;
    for corner in cutter.iter_mut().flatten() {
        if let Some(target) = targets.get(&key(corner)) {
            *corner = *target;
            moved += 1;
        }
    }
    moved
}

#[cfg(test)]
#[path = "flush_faces_tests.rs"]
mod tests;
