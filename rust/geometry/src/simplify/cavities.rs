// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Enclosed-cavity removal.
//!
//! Detail-heavy CAD exports (SolidWorks machinery, LOD500) carry closed
//! internal shells — bolt-hole liners, machining detail, hollow-core walls —
//! that are invisible from outside but dominate the triangle budget. This
//! pass position-welds the facet soup into connectivity components, picks the
//! outer shell (largest total triangle area), and drops components whose
//! surface lies strictly inside it (axis-ray parity vote against the outer
//! shell's triangles).
//!
//! Conservative by design: any ambiguity — open (non-watertight) outer
//! shell, grazing ray hits, a component too large to plausibly be hidden
//! detail — keeps geometry. The worst case is a no-op, never a hole in
//! visible geometry. Only `indices` shrink; the vertex buffer is untouched
//! (same contract as `Mesh::drop_thin_triangles`).

mod components;

use self::components::{identify, triangle_positions, Components, Shell, UNASSIGNED};
use super::ray_parity::point_enclosed;
use crate::mesh::Mesh;

/// A component whose area exceeds this fraction of the outer shell's area is
/// never dropped — hidden detail is small by nature, and a "cavity" this
/// large is more likely a mis-classified second body.
const AREA_RATIO_MAX: f64 = 0.25;

/// Hard budget on the parity workload in ray-triangle tests
/// (sample points x 3 axis rays x outer-shell triangles). A component limit
/// alone does not bound the work — a dense outer shell multiplies every ray
/// by its triangle count, and this pass runs synchronously on the wasm/UI
/// thread. Above the budget the whole pass is a conservative no-op
/// (~tens of ns per test, so this caps the pass at well under a second).
const MAX_PARITY_RAY_TRIS: u64 = 30_000_000;

#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct CavityStats {
    pub components_dropped: u32,
    pub triangles_dropped: u32,
}

/// Drop connected components fully enclosed inside the outer shell.
/// `weld_eps` is the position-weld bucket in metres (1e-6 is safe for IFC,
/// matching `Mesh::welded_by_position`).
pub(crate) fn drop_enclosed_cavities(mesh: &mut Mesh, weld_eps: f32) -> CavityStats {
    let n_verts = mesh.positions.len() / 3;
    let n_tris = mesh.indices.len() / 3;
    if n_verts == 0 || n_tris < 8 {
        return CavityStats::default();
    }

    let Some(Components {
        shells,
        by_triangle,
        outer,
    }) = identify(mesh, weld_eps)
    else {
        return CavityStats::default();
    };
    let outer_comp = &shells[outer];
    let diag = ((outer_comp.max[0] - outer_comp.min[0]).powi(2)
        + (outer_comp.max[1] - outer_comp.min[1]).powi(2)
        + (outer_comp.max[2] - outer_comp.min[2]).powi(2))
    .sqrt();
    if !(diag > 0.0) || !diag.is_finite() {
        return CavityStats::default();
    }

    // Outer shell triangles (f64), the ray-parity target.
    let outer_tris: Vec<[[f64; 3]; 3]> = mesh
        .indices
        .chunks_exact(3)
        .zip(&by_triangle)
        .filter(|(_, &ci)| ci == outer)
        .map(|(tri, _)| triangle_positions(mesh, tri))
        .collect();

    let aabb_pad = 1e-9 * diag;
    let mut candidates = Vec::new();
    for (ci, shell) in shells.iter().enumerate() {
        if ci == outer {
            continue;
        }
        if let Some(points) = enclosure_samples(shell, outer_comp, aabb_pad) {
            candidates.push((ci, points));
        }
    }

    // Workload budget: sample points x 3 rays x outer triangles. Over budget
    // the pass is a conservative no-op (never a stalled UI thread).
    let total_points: u64 = candidates.iter().map(|(_, pts)| pts.len() as u64).sum();
    if total_points
        .saturating_mul(3)
        .saturating_mul(outer_tris.len() as u64)
        > MAX_PARITY_RAY_TRIS
    {
        return CavityStats::default();
    }

    // A single outside sample may mark a visible protrusion. Require every
    // sample to lie inside the outer shell before removing a component.
    let mut drop: Vec<bool> = vec![false; shells.len()];
    let mut components_dropped = 0u32;
    for (ci, points) in candidates {
        if points
            .iter()
            .all(|&pt| point_enclosed(pt, diag, &outer_tris))
        {
            drop[ci] = true;
            components_dropped += 1;
        }
    }
    if components_dropped == 0 {
        return CavityStats::default();
    }

    // -- Apply: index subset, vertex buffer untouched.
    let restored_set = mesh.restored_index_set();
    let mut new_restored = Vec::new();
    let mut kept: Vec<u32> = Vec::with_capacity(mesh.indices.len());
    let mut triangles_dropped = 0u32;
    for (n, (tri, &ci)) in mesh.indices.chunks_exact(3).zip(&by_triangle).enumerate() {
        if ci != UNASSIGNED && drop[ci] {
            triangles_dropped += 1;
        } else {
            if let Some(ref set) = restored_set {
                if set.contains(&(n as u32)) {
                    new_restored.push((kept.len() / 3) as u32);
                }
            }
            kept.extend_from_slice(tri);
        }
    }
    mesh.indices = kept;
    if restored_set.is_some() {
        mesh.restored_needles = new_restored;
    }
    CavityStats {
        components_dropped,
        triangles_dropped,
    }
}

/// A small component inside the outer bounds still needs a parity vote at
/// its centre and at each distinct surface extreme.
/// Non-finite measurements keep the component: an all-NaN shell has an
/// inverted `[+inf, -inf]` box that passes any containment comparison, and a
/// NaN area fails every `>` test.
fn enclosure_samples(comp: &Shell, outer_comp: &Shell, aabb_pad: f64) -> Option<Vec<[f64; 3]>> {
    let inside_aabb = (0..3).all(|k| {
        comp.min[k].is_finite()
            && comp.max[k].is_finite()
            && comp.min[k] <= comp.max[k]
            && comp.min[k] >= outer_comp.min[k] - aabb_pad
            && comp.max[k] <= outer_comp.max[k] + aabb_pad
    });
    if !inside_aabb {
        return None;
    }
    if !(comp.area.is_finite() && comp.area <= AREA_RATIO_MAX * outer_comp.area) {
        return None;
    }
    let center = [
        0.5 * (comp.min[0] + comp.max[0]),
        0.5 * (comp.min[1] + comp.max[1]),
        0.5 * (comp.min[2] + comp.max[2]),
    ];
    let mut points: Vec<[f64; 3]> = Vec::with_capacity(7);
    points.push(center);
    for e in comp.extremes {
        if !points.contains(&e) {
            points.push(e);
        }
    }
    Some(points)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::simplify::boxify::box_from_corners;

    #[test]
    fn cavity_filter_preserves_unassigned_triangles_and_multiply_used_edges_13373() {
        // The outer shell occurs between two cavities. A repeated bottom
        // triangle gives three edges a third use. None is a boundary edge.
        let cube = |lo, hi| box_from_corners(&Mesh::new(), [lo; 3], [hi; 3]);
        let mut mesh = cube(1.0, 2.0);
        let inner_indices = mesh.indices.len();
        let outer_vertex = (mesh.positions.len() / 3) as u32;
        let mut outer = cube(0.0, 10.0);
        outer.indices.extend_from_within(..3);
        // Counting the collapsed edge would put 1 of 19 edges on the
        // boundary, just over the 5% limit for accepting the outer shell.
        outer.indices.extend_from_slice(&[0, 0, 1]);
        mesh.merge(&outer);
        // The first edge bridges the cavity and the outer shell. The invalid
        // third index must prevent that union while preserving the triangle.
        mesh.indices.extend_from_slice(&[0, outer_vertex, u32::MAX]);
        let expected = mesh.indices[inner_indices..].to_vec();
        mesh.merge(&cube(7.0, 8.0));
        let positions = mesh.positions.clone();

        let stats = drop_enclosed_cavities(&mut mesh, 1e-6);

        assert_eq!(stats.components_dropped, 2);
        assert_eq!(stats.triangles_dropped, 24);
        assert_eq!(mesh.indices, expected);
        assert_eq!(mesh.positions, positions);
    }

    fn shell(min: [f64; 3], max: [f64; 3], area: f64) -> Shell {
        Shell { area, min, max, extremes: [[0.0; 3]; 6] }
    }

    /// An all-NaN component leaves its shell at the `Shell::new` box
    /// `[+inf, -inf]` with NaN area; a partly NaN one keeps a finite box but
    /// a NaN area. Neither may become a drop candidate.
    #[test]
    fn non_finite_shells_are_never_enclosure_candidates() {
        let outer = shell([-5.0; 3], [5.0; 3], 600.0);
        let finite = shell([1.0; 3], [2.0; 3], 6.0);
        assert!(enclosure_samples(&finite, &outer, 0.0).is_some(), "control: a small inner box is a candidate");
        let all_nan = shell([f64::INFINITY; 3], [f64::NEG_INFINITY; 3], f64::NAN);
        assert!(enclosure_samples(&all_nan, &outer, 0.0).is_none());
        let nan_area = shell([1.0; 3], [2.0; 3], f64::NAN);
        assert!(enclosure_samples(&nan_area, &outer, 0.0).is_none());
    }
}
