// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The exact tail's post passes (stage D), run on the exact cut in the cut
//! frame. Their order is the statement order of [`finish`] and is part of the
//! geometry and diagnostics contract: the recut and the flap clip, for one,
//! do not commute on an open host.

use super::malformed_opening_repair::recut_malformed_openings;
use super::sweep::drop_faces_outside_host;
use super::VoidContext;
use crate::math::tol::ORTHO_EPS;
use crate::mesh_check::{bits_zero_folded, Degenerate, EdgeLedger, VertexKey};
use crate::program::openings::execute::{Execution, FailureCapture};
use crate::{Mesh, Point3};

/// What the post passes read from the frame-local cut.
pub(super) struct PostContext<'a> {
    pub(super) execution: &'a Execution,
    /// Drained first, so the failures reach the execution before any repair.
    pub(super) kernel_failures: FailureCapture<'a>,
    pub(super) ctx: &'a VoidContext,
    pub(super) element_id: u32,
    pub(super) tris_before: usize,
    pub(super) host_bounds_capture: ((f32, f32, f32), (f32, f32, f32)),
    /// The host's pre-cut bounds in the cut frame (the flap clip's box).
    pub(super) wall_min: Point3<f64>,
    pub(super) wall_max: Point3<f64>,
    /// The un-welded host, the stray-shard sweep's parity reference.
    pub(super) original_host: &'a Mesh,
    /// Whether any exact pass changed the host; gates the shard sweep.
    pub(super) host_mutated: bool,
    /// Whether an opening can end on a floor inside the host (#14980).
    pub(super) pocket_host: bool,
}

/// Failure drain, cut vertex canonicalization, malformed recut, flap clip, conditional
/// shard sweep, ulp seam closure, cut effect — in that order.
pub(super) fn finish(result: Mesh, context: PostContext<'_>) -> Mesh {
    let PostContext {
        execution,
        kernel_failures,
        ctx,
        element_id,
        tris_before,
        host_bounds_capture,
        wall_min,
        wall_max,
        original_host,
        host_mutated,
        pocket_host,
    } = context;
    // Drain whatever fallbacks the kernel logged during this element's
    // void / clip pass, attributed to the host product, so the caller can
    // surface them (e.g. flagged in a viewer overlay or asserted in
    // regression tests) once the outcome is published.
    drop(kernel_failures);

    let malformed_openings = ctx.malformed_opening_boxes();
    if !malformed_openings.is_empty() {
        execution.record_incomplete_cut();
    }
    let finish_mesh = |mut result: Mesh| {
        // UNDER-CUT REPAIR: a self-intersecting tessellated cutter (garbage
        // vertices metres from the real opening) makes the kernel UNDER-cut — a
        // wall flap bridges the opening. Re-cut each such opening with a clean
        // box (removes only the opening prism, taking the flap, while preserving
        // and re-triangulating the wall around the hole). Done HERE, in the cut
        // frame (host + cutters share it), and BEFORE the spike clip so any
        // residual protrusion is still caught. A no-op when no cutter is
        // malformed — clean openings are never reshaped.
        recut_malformed_openings(&mut result, &malformed_openings);

        // SPURIOUS-FLAP CLIP: a subtract can only remove material, so the cut is
        // mathematically contained in the host's pre-cut AABB (`wall_min/max`);
        // any triangle poking past it is provably an artifact — a malformed
        // cutter's far-flung leaked flap (self-intersecting / tessellated void,
        // surfacing once a SECOND cutter perturbs the arrangement), OR the
        // flush-cap through-extension reveal overhang (`extend_opening_mesh_
        // through_host` pushes a flush cap ~0.3·depth past the host for a clean
        // transversal cut, so the subtract emits the reveal out to it — 0.105 m
        // past a 0.35 m floor slab, #1633). `clip_triangles_to_host_aabb` bounds
        // its jitter tolerance so a large host cannot leak the overhang. A no-op
        // on clean cuts.
        result.clip_triangles_to_host_aabb(
            [wall_min.x as f32, wall_min.y as f32, wall_min.z as f32],
            [wall_max.x as f32, wall_max.y as f32, wall_max.z as f32],
        );

        // STRAY-SHARD SWEEP: see `sweep::drop_faces_outside_host` (#1788).
        if host_mutated {
            result = drop_faces_outside_host(result, original_host);
        }
        result
    };

    // Judge the emitted mesh after repair and clipping. An intermediate
    // rebuild can have over-used edges that those passes remove.
    // A short seam on a thick slab can fold exactly like a plate rim.
    // Protect the thin source shell (#14988), leaving the ordinary slab
    // rebuild to the post-repair checks below (#14136).
    let canonical = crate::facet_weld::canonicalize_cut_vertices(&result, None).filter(|mesh| {
        mesh.indices.len() == result.indices.len()
            || !crate::exact_topology::strict_closed_mesh(&result)
            || !crate::facet_weld::weld_threatens_thin_shell(&result)
    });
    let result = if let Some(canonical) = canonical {
        let mut candidate = finish_mesh(canonical);
        let exact_edges = |mesh: &Mesh| {
            EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle)
        };
        let mut rebuilt = exact_edges(&candidate);
        if rebuilt.multiplicity_defects().over_used != 0 {
            // A rebuild can leave a sub-grid triangle on a seam. Use the
            // common void cleanup to repair the seam before deciding.
            super::hygiene::clean_cut_candidate(&mut candidate);
            rebuilt = exact_edges(&candidate);
        }
        if rebuilt.multiplicity_defects().over_used == 0 {
            candidate
        } else {
            let original = finish_mesh(result);
            let valid = original.indices.iter().all(|&i| (i as usize) < original.positions.len() / 3);
            if !valid || rebuilt.overuse_increased_from(&exact_edges(&original)) {
                original
            } else {
                candidate
            }
        }
    } else {
        finish_mesh(result)
    };

    let sloped = (host_mutated || !malformed_openings.is_empty()) && has_sloped_face(original_host);
    let result = if sloped && has_unbalanced_exact_edge(&result) {
        close_ulp_seams(result, original_host, wall_min, wall_max)
    } else if host_mutated && pocket_host && !sloped {
        super::prism_cut::pocket_seams::repair_exact(original_host, &result, ctx)
            .unwrap_or(result)
    } else {
        result
    };

    // Per-host cut-effect snapshot: tris_before / tris_after lets the
    // diagnostic surface the silent-no-op case (rectangular boxes
    // processed but the host mesh came out unchanged — the box
    // probably didn't intersect the wall, e.g. wrong placement).
    execution.record_host_cut_effect(
        element_id,
        tris_before,
        result.triangle_count(),
        ctx.rect_opening_count(),
        host_bounds_capture,
    );

    result
}

/// Whether `mesh` carries any face that is neither horizontal nor vertical
/// (sloped by more than `ORTHO_EPS` rad, ~0.006°, off both horizontal and
/// vertical). Non-level slabs, pitched roofs and ramps enter the exact-edge
/// balance check (#15128). Level pockets have their own bounded check.
fn has_sloped_face(mesh: &Mesh) -> bool {
    let eps = ORTHO_EPS as f32;
    let is_sloped = |nx: f32, ny: f32, nz: f32| {
        let max = nx.max(ny).max(nz);
        max > 0.0 && nz > max * eps && (nx + ny) > max * eps
    };
    if !mesh.normals.is_empty() && mesh.normals.len() == mesh.positions.len() {
        return mesh
            .normals
            .chunks_exact(3)
            .any(|n| is_sloped(n[0].abs(), n[1].abs(), n[2].abs()));
    }
    let vertex_count = mesh.positions.len() / 3;
    if vertex_count == 0
        || !mesh.positions.len().is_multiple_of(3)
        || !mesh.indices.len().is_multiple_of(3)
    {
        return false;
    }
    let p = &mesh.positions;
    for tri in mesh.indices.chunks_exact(3) {
        let (i0, i1, i2) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
        if i0 >= vertex_count || i1 >= vertex_count || i2 >= vertex_count {
            return false;
        }
        let (b0, b1, b2) = (i0 * 3, i1 * 3, i2 * 3);
        let (ax, ay, az) = (p[b1] - p[b0], p[b1 + 1] - p[b0 + 1], p[b1 + 2] - p[b0 + 2]);
        let (bx, by, bz) = (p[b2] - p[b0], p[b2 + 1] - p[b0 + 1], p[b2 + 2] - p[b0 + 2]);
        let nx = (ay * bz - az * by).abs();
        let ny = (az * bx - ax * bz).abs();
        let nz = (ax * by - ay * bx).abs();
        if is_sloped(nx, ny, nz) {
            return true;
        }
    }
    false
}

/// Branchless zero-allocation exact-bit directed-edge balance check
/// (`VertexKey::BitsZeroFolded`, `Degenerate::SkipTriangle`).
///
/// For each triangle `(a, b, c)`, every directed edge `(u, v)` adds the
/// anti-symmetric bilinear term `rotl(hu, 17)*hv - rotl(hv, 17)*hu`. Because
/// `f(u, v) == -f(v, u)` and `f(a, a) == 0`, opposite edges cancel identically
/// AND degenerate triangles (`a == b || b == c || c == a`) contribute `0` with
/// zero branches in the inner loop.
pub(super) fn has_unbalanced_exact_edge(mesh: &Mesh) -> bool {
    if mesh.positions.is_empty()
        || !mesh.positions.len().is_multiple_of(3)
        || !mesh.indices.len().is_multiple_of(3)
    {
        return false;
    }
    let positions = &mesh.positions;
    let mut sum: u64 = 0;
    for tri in mesh.indices.chunks_exact(3) {
        let b0 = (tri[0] as usize).saturating_mul(3);
        let b1 = (tri[1] as usize).saturating_mul(3);
        let b2 = (tri[2] as usize).saturating_mul(3);
        let (Some(pa), Some(pb), Some(pc)) = (
            positions.get(b0..b0.saturating_add(3)),
            positions.get(b1..b1.saturating_add(3)),
            positions.get(b2..b2.saturating_add(3)),
        ) else {
            return false;
        };
        let ha = vertex_tag(pa);
        let hb = vertex_tag(pb);
        let hc = vertex_tag(pc);
        sum = sum
            .wrapping_add(ha.rotate_left(17).wrapping_mul(hb))
            .wrapping_sub(hb.rotate_left(17).wrapping_mul(ha))
            .wrapping_add(hb.rotate_left(17).wrapping_mul(hc))
            .wrapping_sub(hc.rotate_left(17).wrapping_mul(hb))
            .wrapping_add(hc.rotate_left(17).wrapping_mul(ha))
            .wrapping_sub(ha.rotate_left(17).wrapping_mul(hc));
    }
    sum != 0
}

#[inline]
fn vertex_tag(p: &[f32]) -> u64 {
    let x = u64::from((p[0] + 0.0_f32).to_bits());
    let y = u64::from((p[1] + 0.0_f32).to_bits());
    let z = u64::from((p[2] + 0.0_f32).to_bits());
    let h = x.wrapping_mul(0x9e37_79b9_7f4a_7c15)
        ^ y.wrapping_mul(0xbf58_476d_1ce4_e5b9)
        ^ z.wrapping_mul(0x94d0_49bb_1331_11eb);
    h ^ (h >> 31)
}

/// Whether the unbalanced-edge endpoints contain at least one distinct pair
/// within `2 * weld_tolerance` (triangle-inequality bound covering both direct
/// and host-anchored 4-ulp merges). When no such pair exists, 4-ulp welding
/// cannot reduce the unbalanced-edge count, so skip cloning and welding.
fn has_ulp_near_pair(before: &EdgeLedger, wall_min: Point3<f64>, wall_max: Point3<f64>) -> bool {
    let mut keys: Vec<[u32; 3]> = Vec::new();
    for (lo, hi, _) in before.unbalanced() {
        keys.push([lo[0] as u32, lo[1] as u32, lo[2] as u32]);
        keys.push([hi[0] as u32, hi[1] as u32, hi[2] as u32]);
    }
    if keys.len() < 2 {
        return false;
    }
    keys.sort_unstable();
    keys.dedup();
    let mut mag = 1.0_f64
        .max(wall_min.x.abs())
        .max(wall_min.y.abs())
        .max(wall_min.z.abs())
        .max(wall_max.x.abs())
        .max(wall_max.y.abs())
        .max(wall_max.z.abs());
    let mut pts: Vec<[f64; 3]> = Vec::with_capacity(keys.len());
    for k in keys {
        let p = [
            f64::from(f32::from_bits(k[0])),
            f64::from(f32::from_bits(k[1])),
            f64::from(f32::from_bits(k[2])),
        ];
        mag = mag.max(p[0].abs()).max(p[1].abs()).max(p[2].abs());
        pts.push(p);
    }
    let two_tol = 2.0 * mag * (4.0 / 8_388_608.0);
    let two_tol2 = two_tol * two_tol;
    pts.sort_unstable_by(|a, b| a[0].total_cmp(&b[0]));
    for i in 0..pts.len() {
        let a = pts[i];
        for &b in &pts[i + 1..] {
            let dx = b[0] - a[0];
            if dx > two_tol {
                break;
            }
            let dy = b[1] - a[1];
            let dz = b[2] - a[2];
            if dx * dx + dy * dy + dz * dz <= two_tol2 {
                return true;
            }
        }
    }
    false
}

/// Close exact-bit open edges left by per-bucket float scatter on non-level
/// exact cuts (#15128).
///
/// The analytic prism path already runs [`super::prism_cut::dedup_cut_vertices`]
/// in `prism_cut/finish.rs`, pinning host corners to `original_host` and
/// merging cut-rim copies within 4 f32 ulps. The exact tail only ran the
/// coarser `canonicalize_cut_vertices` when a sliver was present, leaving
/// well-shaped tilted cuts with ulp-scale corner mismatches across adjacent
/// consolidation plane buckets.
///
/// Sloped hosts and bounded pocket candidates both pass the zero-allocation
/// `has_unbalanced_exact_edge` check first. Adopts the welded mesh only when
/// exact-bit unbalanced edges strictly decrease without increasing multiplicity
/// defects.
pub(super) fn close_ulp_seams(
    result: Mesh,
    original_host: &Mesh,
    wall_min: Point3<f64>,
    wall_max: Point3<f64>,
) -> Mesh {
    if result.positions.iter().any(|v| !v.is_finite()) {
        return result;
    }
    let before = EdgeLedger::build(&result, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle);
    if before.directed_closed() || !has_ulp_near_pair(&before, wall_min, wall_max) {
        return result;
    }
    let before_open = before.unbalanced().count();
    let before_defects = before.multiplicity_defects();

    let mut welded = super::prism_cut::dedup_cut_vertices(&result, original_host);
    strip_collapsed_triangles(&mut welded);

    let after = EdgeLedger::build(&welded, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle);
    let after_open = after.unbalanced().count();
    let after_defects = after.multiplicity_defects();
    if !after.is_empty()
        && after_open < before_open
        && !after.overuse_increased_from(&before)
        && after_defects.over_used <= before_defects.over_used
        && after_defects.same_direction <= before_defects.same_direction
    {
        welded.plane_tags = None;
        welded.instance_meta = None;
        welded
    } else {
        result
    }
}

/// Drop only triangles whose welded vertices collapsed to duplicate
/// zero-folded `f32` positions, remapping `restored_needles` when anything is
/// removed. Leaves `indices` untouched when no triangle collapsed.
fn strip_collapsed_triangles(mesh: &mut Mesh) {
    let key = |index: u32| {
        let base = index as usize * 3;
        bits_zero_folded([
            mesh.positions[base],
            mesh.positions[base + 1],
            mesh.positions[base + 2],
        ])
    };
    let any_collapsed = mesh.indices.chunks_exact(3).any(|tri| {
        let (a, b, c) = (key(tri[0]), key(tri[1]), key(tri[2]));
        a == b || b == c || c == a
    });
    if !any_collapsed {
        return;
    }
    let marked = mesh.restored_index_set().unwrap_or_default();
    let mut kept = Vec::with_capacity(mesh.indices.len());
    let mut restored = Vec::new();
    for (tri_idx, tri) in mesh.indices.chunks_exact(3).enumerate() {
        let (a, b, c) = (key(tri[0]), key(tri[1]), key(tri[2]));
        if a == b || b == c || c == a {
            continue;
        }
        if marked.contains(&(tri_idx as u32)) {
            restored.push((kept.len() / 3) as u32);
        }
        kept.extend_from_slice(tri);
    }
    mesh.indices = kept;
    mesh.restored_needles = restored;
    mesh.plane_tags = None;
}

#[cfg(test)]
#[path = "post_tests.rs"]
mod tests;
