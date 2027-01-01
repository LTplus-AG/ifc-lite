// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! An opening cut on the finer grid, for operands the snap grid folds (#14980).
//!
//! Rounding to [`super::SNAP_GRID`] can move a corner of a thin triangle across
//! its long side. The triangle then lies upside down on its neighbours, and a cut
//! through it can stay open. Here every corner of host and cutters keeps its place.
//! Moving only the folded corners is no way out: they leave the plane of the flat
//! face they are in, and that face tears.
//!
//! The snap grid also makes faces meet that were drawn flush, so this is a second
//! attempt and never the first (`csg::folded_cut`).

use super::solid_boolean::{cross3, dot3, sub3};
use super::{
    difference_all, orient_outward, promote_subtract_cutter_onto_host_faces, snap,
    tris_to_mesh_without_plane_tags, Tri,
};
use crate::kernel::{abutting::merge_abutting_components, budget};
use crate::mesh::Mesh;

/// `2^36`, the finer scale of the exact predicates (`kernel::fixed`). An f32 of
/// 0.12 mm or more is on this grid as it is.
const FINE_SCALE: f64 = 68_719_476_736.0;

/// The triangles of `m` as they are. One without three finite corners is left out,
/// as in [`super::mesh_to_tris`].
fn unsnapped(m: &Mesh) -> impl Iterator<Item = Tri> + '_ {
    let corner = |i: u32| {
        // Checked: a wasm32 index past 2^32/3 must drop, not wrap (#7688).
        let b = (i as usize).checked_mul(3)?;
        let p = m.positions.get(b..b.checked_add(3)?)?;
        p.iter().all(|c| c.is_finite()).then(|| [p[0], p[1], p[2]].map(f64::from))
    };
    m.indices.chunks_exact(3).filter_map(move |t| Some([corner(t[0])?, corner(t[1])?, corner(t[2])?]))
}

/// Whether the snap grid turns a triangle of `m` over, or flattens one whose
/// corners stay apart. Corners that fall together are a weld, not a fold.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn folds_on_grid(m: &Mesh) -> bool {
    let normal = |t: &Tri| cross3(sub3(t[1], t[0]), sub3(t[2], t[0]));
    unsnapped(m).any(|tri| {
        let [a, b, c] = tri.map(|p| p.map(snap));
        let before = normal(&tri);
        a != b && b != c && c != a && before != [0.0; 3] && dot3(before, normal(&[a, b, c])) <= 0.0
    })
}

/// `host` minus the openings `cutters` on the finer grid. `None` where that is no
/// sure cut, or where the element has no work left for a second one
/// ([`budget::second_try`]).
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn subtract_on_fine_grid(host: &Mesh, cutters: &[&Mesh]) -> Option<Mesh> {
    let cutting = cutters.iter().map(|c| c.triangle_count()).fold(0, usize::saturating_add);
    let fine = |m: &Mesh| -> Vec<Tri> {
        // Plus zero turns a negative zero into a positive one.
        unsnapped(m).map(|t| t.map(|p| p.map(|c| (c * FINE_SCALE).round() / FINE_SCALE + 0.0))).collect()
    };
    budget::second_try(host.triangle_count().saturating_mul(cutting), || {
        let host = orient_outward(fine(host));
        let mut parts = Vec::with_capacity(cutters.len());
        for cutter in cutters {
            let mut part = fine(cutter);
            promote_subtract_cutter_onto_host_faces(&mut part, &host);
            if budget::tripped() {
                return None;
            }
            parts.push(orient_outward(part));
        }
        let parts = merge_abutting_components(parts);
        let refs: Vec<&[Tri]> = parts.iter().map(Vec::as_slice).collect();
        let (cut, changed) = difference_all(&host, &refs)?;
        (changed && !budget::tripped()).then(|| tris_to_mesh_without_plane_tags(&cut))
    })
}
