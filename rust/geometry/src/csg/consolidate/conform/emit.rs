// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Phase C of the seam conform: triangulate the (optionally conformed) rings and
//! emit, in bucket order.
//!
//! Split out of `conform.rs` to keep it under the module-size ratchet.

use super::PlanBucket;
use crate::csg::consolidate::{emit_triangle, tri_is_needle};
use crate::mesh::Mesh;
use nalgebra::{Point3, Vector3};
use rustc_hash::FxHashMap;

/// Phase C — triangulate the (optionally conformed) rings and emit, in bucket order.
/// Returns the emitted mesh and whether EVERY region triangulated.
#[cfg(test)]
pub(in crate::csg::consolidate) fn emit_plans(
    plans: &mut [PlanBucket],
    conformed: bool,
) -> (Mesh, bool) {
    let (mesh, complete, _) = emit_plans_inner(plans, conformed, false, false);
    (mesh, complete)
}

pub(in crate::csg::consolidate) fn emit_plans_tracked(
    plans: &mut [PlanBucket],
    conformed: bool,
) -> (Mesh, bool, u8) {
    emit_plans_inner(plans, conformed, false, false)
}

pub(super) fn emit_plans_retry(
    plans: &mut [PlanBucket],
    keep_raw_needles: bool,
) -> (Mesh, bool) {
    let (mesh, complete, _) = emit_plans_inner(plans, true, true, keep_raw_needles);
    (mesh, complete)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn emit_plans_inner(
    plans: &mut [PlanBucket],
    conformed: bool,
    keep_region_needles: bool,
    keep_raw_needles: bool,
) -> (Mesh, bool, u8) {
    let mut complete = true;
    let mut dropped = 0u8;
    use crate::triangulation::{
        triangulate_polygon_with_holes_refined_bounded, EARCUT_FALLBACK_MAX_VERTICES,
    };
    let mut output = Mesh::new();
    for plan in plans.iter_mut() {
        let raw = if conformed {
            plan.raw_conformed.as_ref().unwrap_or(&plan.raw)
        } else {
            &plan.raw
        };
        for t in raw {
            if keep_raw_needles {
                let base = output.vertex_count() as u32;
                for p in t {
                    output.add_vertex(*p, plan.normal);
                }
                output.add_triangle(base, base + 1, base + 2);
            } else {
                let before = output.triangle_count();
                emit_triangle(&mut output, t, &plan.normal);
                if output.triangle_count() == before {
                    dropped |= 2;
                }
            }
        }
        let basis = (plan.origin, plan.u_axis, plan.v_axis, plan.normal);
        for region in plan.regions.iter_mut() {
            crate::progress::tick();
            let (outer, holes) = if conformed {
                (&region.outer_conformed, &region.holes_conformed)
            } else {
                (&region.outer, &region.holes)
            };
            if !conformed {
                if let Some(cached) = &region.cached {
                    if emit_region(&mut output, basis, &cached.0, &cached.1, keep_region_needles) {
                        dropped |= 1;
                    }
                    continue;
                }
            }
            if conformed && !region.changed {
                match &region.cached {
                    Some(cached) => {
                        if emit_region(&mut output, basis, &cached.0, &cached.1, keep_region_needles) {
                            dropped |= 1;
                        }
                        continue;
                    }
                    None => {
                        complete = false;
                        continue;
                    }
                }
            }
            let triangulated = triangulate_polygon_with_holes_refined_bounded(
                outer,
                holes,
                EARCUT_FALLBACK_MAX_VERTICES,
            );
            let (all_2d, indices) = match triangulated {
                Ok((pts, idx)) => (pts, idx),
                Err(_) => {
                    complete = false;
                    continue;
                }
            };
            if !conformed {
                region.cached = Some(std::rc::Rc::new((all_2d, indices)));
                let cached = region.cached.as_ref().expect("just stored");
                if emit_region(&mut output, basis, &cached.0, &cached.1, keep_region_needles) {
                    dropped |= 1;
                }
                continue;
            }
            if emit_region(&mut output, basis, &all_2d, &indices, keep_region_needles) {
                dropped |= 1;
            }
        }
    }
    (output, complete, dropped)
}

/// Lift one region's 2D CDT back to 3D and append it. Shared by the fresh and the
/// cached paths so both emit byte-identically.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn emit_region(
    output: &mut Mesh,
    basis: (Point3<f64>, Vector3<f64>, Vector3<f64>, Vector3<f64>),
    all_2d: &[nalgebra::Point2<f64>],
    indices: &[usize],
    keep_needles: bool,
) -> bool {
    let (origin, u_axis, v_axis, normal) = basis;
    let verts_3d: Vec<Point3<f64>> = all_2d
        .iter()
        .map(|p| origin + u_axis * p.x + v_axis * p.y)
        .collect();
    let base = output.vertex_count() as u32;
    for vp in &verts_3d {
        output.add_vertex(*vp, normal);
    }
    let mut edge_uses: Option<FxHashMap<(usize, usize), u8>> = None;
    let mut dropped = false;
    for tri in indices.chunks_exact(3) {
        if !keep_needles {
            let v = [verts_3d[tri[0]], verts_3d[tri[1]], verts_3d[tri[2]]];
            if tri_is_needle(&v) {
                let uses = edge_uses.get_or_insert_with(|| count_edge_uses(indices));
                if !shortest_edge_is_interior(tri, &v, uses) {
                    dropped = true;
                    continue;
                }
            }
        }
        output.add_triangle(
            base + tri[0] as u32,
            base + tri[1] as u32,
            base + tri[2] as u32,
        );
    }
    dropped
}

fn edge_key(a: usize, b: usize) -> (usize, usize) {
    (a.min(b), a.max(b))
}

/// How many triangles of one region's triangulation use each undirected edge.
fn count_edge_uses(indices: &[usize]) -> FxHashMap<(usize, usize), u8> {
    // A triangulation of T triangles has at most 1.5 T distinct edges.
    let mut uses = FxHashMap::with_capacity_and_hasher(indices.len() / 2, Default::default());
    for tri in indices.chunks_exact(3) {
        for k in 0..3 {
            let count: &mut u8 = uses.entry(edge_key(tri[k], tri[(k + 1) % 3])).or_default();
            *count = count.saturating_add(1);
        }
    }
    uses
}

/// Whether the shortest edge of `tri` is shared with another triangle of the
/// same region, as opposed to lying on one of the region's rings. Ties keep
/// the first edge in index order. A zero-length or non-finite edge is never
/// interior: that triangle is degenerate, not a neck.
fn shortest_edge_is_interior(
    tri: &[usize],
    v: &[Point3<f64>; 3],
    uses: &FxHashMap<(usize, usize), u8>,
) -> bool {
    let len2 = |k: usize| (v[k] - v[(k + 1) % 3]).norm_squared();
    let mut shortest = 0;
    for k in 1..3 {
        if len2(k) < len2(shortest) {
            shortest = k;
        }
    }
    (0..3).all(|k| len2(k).is_finite())
        && len2(shortest) > 0.0
        && uses.get(&edge_key(tri[shortest], tri[(shortest + 1) % 3])).is_some_and(|&n| n >= 2)
}

#[cfg(test)]
mod tests {
    use super::*;
    use nalgebra::Point2;

    fn emitted(points: &[[f64; 2]], indices: &[usize]) -> Mesh {
        let points: Vec<Point2<f64>> = points.iter().map(|p| Point2::new(p[0], p[1])).collect();
        let basis = (Point3::origin(), Vector3::x(), Vector3::y(), Vector3::z());
        let mut mesh = Mesh::new();
        emit_region(&mut mesh, basis, &points, indices, false);
        mesh
    }

    fn emitted_triangles(points: &[[f64; 2]], indices: &[usize]) -> usize {
        emitted(points, indices).triangle_count()
    }

    /// #8156: two needles across a 100 um neck share their short edge. Each
    /// long edge belongs to a neighbour that stays, so both are kept.
    #[test]
    fn issue_8156_needles_sharing_their_short_edge_are_kept() {
        let points = [[0.0, 0.0], [1.0e-4, 0.0], [5.0, 1.0], [-5.0, -1.0]];
        assert_eq!(emitted_triangles(&points, &[0, 1, 2, 1, 0, 3]), 2);
    }

    /// The backstop's original case: the short edge lies on a ring, between
    /// two near-duplicate rim vertices. The needle goes, its neighbour stays.
    #[test]
    fn a_needle_whose_short_edge_is_on_a_ring_is_still_dropped() {
        let points = [[0.0, 0.0], [1.0e-4, 0.0], [5.0, 1.0], [2.0, 3.0]];
        assert_eq!(emitted_triangles(&points, &[0, 1, 2, 0, 2, 3]), 1);
    }

    /// Two indices at one position give zero-area triangles with a shared
    /// zero-length edge: degenerate, and dropped as before.
    #[test]
    fn a_shared_zero_length_edge_is_still_dropped() {
        let points = [[0.0, 0.0], [0.0, 0.0], [5.0, 1.0], [-5.0, -1.0]];
        assert_eq!(emitted_triangles(&points, &[0, 1, 2, 1, 0, 3]), 0);
    }

    /// Known limit: "shared short edge means a neck" is read in f64. A 10 nm
    /// neck at x = 3 m is below f32 resolution there, so both needles are kept
    /// and come out with zero area. The later `clean_degenerate` removes them.
    #[test]
    fn a_shared_short_edge_below_f32_resolution_emits_zero_area_triangles() {
        let points = [[3.0, 0.0], [3.0 + 1.0e-8, 0.0], [8.0, 1.0], [-2.0, -1.0]];
        let mut mesh = emitted(&points, &[0, 1, 2, 1, 0, 3]);
        assert_eq!(mesh.triangle_count(), 2);
        assert_eq!(mesh.positions[0..3], mesh.positions[3..6], "the neck collapses in f32");
        mesh.clean_degenerate();
        assert_eq!(mesh.triangle_count(), 0);
    }
}
