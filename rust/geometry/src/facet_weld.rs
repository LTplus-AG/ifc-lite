// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Deterministic near-coplanar facet weld for faceted-BREP host meshes.
//!
//! ## Why this exists (issue #1007, host #1112)
//!
//! A faceted-BREP roof slope is authored as ONE flat plane in the modeller, but
//! the f32 import re-quantises every facet vertex independently. The facets that
//! were authored exactly coplanar come back with NEARLY identical normals but
//! their plane OFFSET jittered by ~10–15 µm (verified on host #1112: the two
//! slope normals `(0, ∓0.521, 0.854)` each carry 4 facets spread across 3
//! distinct 1 µm offset buckets, while a genuinely-different parallel slope at
//! the same normal sits 0.4 m away — clearly separable).
//!
//! The fix is at the ROOT: cluster the facets of each authored plane (same
//! quantised normal, offsets within a tight jitter tolerance) and project their
//! vertices onto one fitted plane per edge-connected patch BEFORE the cut
//! (#7633). After welding, those facets share an EXACT offset, so
//! `consolidate_coplanar` coalesces them into one region and the CDT refines
//! the slope-with-opening-hole without sliver fans.
//!
//! ## Geometry-faithful (over-weld guard)
//!
//! Two guards keep the weld from flattening a real feature: facets must share a
//! quantised normal (~0.06° resolution) and offsets within `MAX_OFFSET_JITTER`,
//! and every per-vertex projection is hard-capped by `MAX_VERTEX_MOVE`.
//!
//! Facet passes assume the router's index-only source cleanup (#4797); they
//! neither replace it nor promise hygienic output.
//!
//! ## Determinism & Watertightness
//!
//! - All arithmetic is plain FMA-free `f64` over `BTreeMap` / `total_cmp` keys.
//! - Welding moves SHARED canonical vertices (deduped on a 100 µm cell), so
//!   every incident facet moves with it; non-welded vertices stay bit-identical
//!   (#4698).

use crate::mesh::Mesh;

mod cluster;
mod components;
mod cut_vertices;
mod eligibility;
mod fit;
pub(crate) use cut_vertices::canonicalize_cut_vertices;

/// f32-snap / kernel-reconcile grid (metres). Power of two ⇒ `(c/G).round()*G`
/// is an EXACT f64 op, bit-deterministic across targets.
use crate::kernel::mesh_bridge::SNAP_GRID;

/// Normal-direction quantisation for the plane bucket (~0.057° resolution).
use crate::grid::NORMAL_QUANT_F64 as NORMAL_QUANT;
use crate::math::v3;

/// Max plane-offset jitter (metres) for two same-normal facets to weld into one
/// plane cluster (50 µm spans ~15 µm f32 jitter while separating real planes).
const MAX_OFFSET_JITTER: f64 = 50.0e-6;

/// Hard cap on how far (metres) any single vertex may be moved by the weld.
const MAX_VERTEX_MOVE: f64 = 200.0e-6;

/// Position dedup grid (metres) for recognising shared facet corners.
const POSITION_DEDUP_GRID: f64 = 1.0e-4;

#[inline]
fn snap_grid(c: f64) -> f64 {
    (c / SNAP_GRID).round() * SNAP_GRID
}

#[inline]
fn dedup_key(c: f64) -> i64 {
    (c / POSITION_DEDUP_GRID).round() as i64
}

/// Dedup cell of a vertex, or `None` for a non-finite one: `NaN as i64` is 0,
/// so keying it would alias it into the origin cell and let it stand in for
/// (or be replaced by) a finite vertex there. Such a vertex stays its own
/// canonical vertex instead.
#[inline]
fn dedup_cell(p: [f64; 3]) -> Option<(i64, i64, i64)> {
    p.iter()
        .all(|c| c.is_finite())
        .then(|| (dedup_key(p[0]), dedup_key(p[1]), dedup_key(p[2])))
}

/// A strip lost beside a large solid may leave a perfectly paired mesh.
/// Measure each original closed shell whose triangles would collapse,
/// including interleaved shells and shells that only meet at a point.
/// The caller has already checked exact closure and all corner indices.
#[inline(never)]
pub(crate) fn weld_threatens_thin_shell(mesh: &Mesh) -> bool {
    use crate::kernel::signed_volume::tetra_volume6;

    let Some(mut sets) = mesh.closed_face_components() else {
        return true;
    };
    let (faces, _) = mesh.indices.as_chunks::<3>();
    let vertex = |i: u32| {
        let start = i as usize * 3;
        [0, 1, 2].map(|k| mesh.positions[start + k])
    };

    #[derive(Clone, Copy, Default)]
    struct Shell {
        volume6: f64,
        area2: f64,
        loses_face: bool,
    }
    let point = |j| vertex(j).map(f64::from);
    let mut shells = vec![Shell::default(); faces.len()];
    for (i, face) in (0_u32..).zip(faces) {
        let root = sets.find(i) as usize;
        let shell = &mut shells[root];
        let origin = point(faces[root][0]);
        let [a, b, c] = face.map(point);
        shell.volume6 += tetra_volume6(&a, &b, &c, &origin);
        shell.area2 += v3::norm(v3::tri_normal(a, b, c));
        if !shell.loses_face {
            let [x, y, z] = [a, b, c].map(dedup_cell);
            shell.loses_face = x == y || y == z || x == z;
        }
    }

    // 2|V|/A is the effective thickness of a plate (as in finer_cut).
    // Two points in one weld cell can be up to its diagonal apart.
    let diagonal = 3.0_f64.sqrt() * POSITION_DEDUP_GRID;
    shells.iter().any(|s| s.loses_face && 2.0 * s.volume6.abs() <= 3.0 * s.area2 * diagonal)
}

#[inline]
fn qnorm(c: f64) -> i64 {
    (c * NORMAL_QUANT).round() as i64
}

/// Unit normal of a triangle (FMA-free f64) + twice its area (the fit weight).
/// Returns `None` for a degenerate (zero-area) triangle.
#[inline]
fn tri_normal(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> Option<([f64; 3], f64)> {
    let n = v3::tri_normal(a, b, c);
    let len = v3::norm(n);
    // A non-finite length (a NaN / infinite corner) is refused too: passing it
    // through bucketed NaN facets together and overwrote their finite shared
    // corners with NaN (`NaN` comparisons never trip the move guards).
    if !len.is_finite() || len <= 0.0 {
        return None;
    }
    Some(([n[0] / len, n[1] / len, n[2] / len], len))
}

/// Weld near-coplanar facets (same quantised normal, offsets within the jitter
/// tolerance) of a faceted host mesh to a common fitted plane, correcting f32
/// import jitter, BEFORE the exact-kernel opening cut.
///
/// Returns the input mesh unchanged when nothing welds — a safe no-op for
/// already-planar extrusion hosts and for meshes whose facets are genuinely
/// distinct planes (the offset / move guards keep real features apart).
///
/// The returned mesh keeps the SAME topology (same indices); only vertices in
/// welded dedup cells move, snapped to the kernel grid.
///
/// Preserve the router's source cleanup; this is no hygiene guarantee (#4797).
pub fn weld_near_coplanar_facets(mesh: &Mesh) -> Mesh {
    let vertex_count = mesh.positions.len() / 3;
    let tri_count = mesh.indices.len() / 3;
    if vertex_count < 3 || tri_count < 2 {
        return mesh.clone();
    }

    let (canon_of, canon_pos) = cluster::dedup_canonical_vertices(mesh, vertex_count);
    let anchor = cluster::compute_local_anchor(mesh, &canon_of, &canon_pos);
    let facets = cluster::collect_anchored_facets(mesh, vertex_count, &canon_of, &canon_pos, anchor);
    if facets.len() < 2 {
        return mesh.clone();
    }

    let normal_buckets = cluster::bucket_by_quantized_normal(&facets);
    let vertex_moves = cluster::project_normal_buckets(
        mesh,
        &facets,
        &normal_buckets,
        &canon_of,
        &canon_pos,
        anchor,
    );
    let welded = cluster::average_and_snap_welds(&canon_pos, &vertex_moves);

    let mut out = mesh.clone();
    for (dst, &cv) in out.positions.chunks_exact_mut(3).zip(&canon_of) {
        if let Some(p) = welded[cv] {
            dst.copy_from_slice(&p);
        }
    }
    out
}

// This test entry point also exists on the parent revision so the revert
// oracle can run the same invariants against the previous bisection path.
#[cfg(test)]
fn refine_high_aspect_slivers_within(mesh: &Mesh, boxes: &[([f64; 3], [f64; 3])]) -> Mesh {
    canonicalize_cut_vertices(mesh, Some(boxes)).unwrap_or_else(|| mesh.clone())
}

#[cfg(test)]
#[path = "facet_weld_scoped_tests.rs"]
mod facet_weld_scoped_tests;

#[cfg(test)]
#[path = "facet_weld/remote_tests.rs"]
mod remote_tests;
