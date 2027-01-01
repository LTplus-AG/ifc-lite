// SPDX-License-Identifier: MPL-2.0

//! A blind opening leaves a floor whose rim is shared by several plane
//! buckets. Grid closure can hide both a split corner and a T-junction
//! (#14980). Check the emitted edges before accepting any replacement.

use super::super::post::{close_ulp_seams, has_unbalanced_exact_edge};
use super::super::VoidContext;
use super::checks::result_volume_within_bounds;
use super::tjunction_close::close_split_seams;
use super::{finish_cut_verdict, mesh_from_ptris, Mesh, PTri, V3};
use crate::csg::{is_level_plate, ConsolidationBoundary};
use crate::mesh_check::{closed_enough_to_emit, Degenerate, EdgeLedger, VertexKey};

/// Bound both the seam walk and the possible rebuild. The existing
/// split-seam repair also limits the number of edge/endpoint pairs.
const MAX_FACES: usize = 2048;

fn bounded(mesh: &Mesh) -> bool {
    mesh.indices.len() <= 3 * MAX_FACES && mesh.positions.len() <= 9 * MAX_FACES
}

/// The exact tail operates in the host frame. Walls are left out: their door
/// openings end inside the height as a pocket does (see [`is_level_plate`]).
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(in crate::router::voids) fn repair_exact(
    host: &Mesh,
    cut: &Mesh,
    ctx: &VoidContext,
) -> Option<Mesh> {
    if !is_level_plate(host) {
        return None;
    }
    repair(host, cut, &mut pocket_spans(ctx), None)
}

fn pocket_spans(ctx: &VoidContext) -> impl Iterator<Item = (f64, f64)> + '_ {
    ctx.merged_openings.iter().take(MAX_FACES).filter_map(|op| {
        let cutter = op.cutter();
        if cutter
            .depth()
            .is_some_and(|d| d.z.abs() < d.x.abs().max(d.y.abs()))
            || cutter.mesh().is_some_and(|mesh| !bounded(mesh))
        {
            return None;
        }
        let (lo, hi) = cutter.bounds();
        Some((lo.z, hi.z))
    })
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn valid_repair(cut: &Mesh, candidate: &Mesh) -> bool {
    !candidate.is_empty()
        && bounded(candidate)
        && !candidate.needs_degenerate_cleanup()
        && [VertexKey::Bits, VertexKey::BitsZeroFolded]
            .into_iter()
            .all(|key| {
                let ledger = EdgeLedger::build(candidate, key, Degenerate::Reject);
                !ledger.rejected() && !ledger.is_empty() && ledger.strictly_paired()
            })
        && closed_enough_to_emit(candidate)
        && result_volume_within_bounds(cut, candidate, 0.0)
}

fn is_pocket_span((a, b): (f64, f64), bottom: f32, top: f32) -> bool {
    let inside = |z| f64::from(bottom) < z && z < f64::from(top);
    inside(a) != inside(b)
}

/// Require one end within the host's height and the other outside.
/// Reject through-cuts and wholly internal cavities before the edge walk.
/// The boxes only scope the check. They never determine a floor height.
fn has_pocket(
    spans: &mut dyn Iterator<Item = (f64, f64)>,
    limit: usize,
    bottom: f32,
    top: f32,
) -> bool {
    for _ in 0..limit {
        let Some(span) = spans.next() else {
            return false;
        };
        if is_pocket_span(span, bottom, top) {
            return true;
        }
    }
    false
}

/// #14980: an extruded cap can already have a T-junction between hole
/// corners. Require one three-edge seam mirrored in reverse on the other
/// cap before any subtraction can introduce unrelated endpoints.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(in crate::router::voids) fn repair_host(host: &Mesh, ctx: &VoidContext) -> Option<Mesh> {
    if !bounded(host)
        || !is_level_plate(host)
        || !has_unbalanced_exact_edge(host)
        || !host.positions.iter().all(|p| p.is_finite())
    {
        return None;
    }
    let (lo, hi) = host.bounds();
    // The split radius must not reach the opposite cap.
    if f64::from(hi.z) - f64::from(lo.z) <= crate::kernel::mesh_bridge::SNAP_GRID
        || !has_pocket(&mut pocket_spans(ctx), MAX_FACES, lo.z, hi.z)
        || host
            .positions
            .chunks_exact(3)
            .any(|p| p[2] != lo.z && p[2] != hi.z)
    {
        return None;
    }
    let key = VertexKey::BitsZeroFolded;
    let bottom = key.point([0., 0., lo.z])?[2];
    let top = key.point([0., 0., hi.z])?[2];
    let edges = EdgeLedger::build(host, key, Degenerate::Reject);
    if edges.rejected() || !edges.each_direction_once() || edges.unbalanced().count() != 6 {
        return None;
    }
    for ([x, y, z], [u, v, w], _) in edges.unbalanced() {
        let other = if z == bottom { top } else { bottom };
        if z != w || edges.net([u, v, other], [x, y, other]) != 1 {
            return None;
        }
    }
    // All corners are host anchors. Allow just one forward split per cap.
    let mut closed = close_split_seams(host, host)?;
    closed.instance_meta = None;
    (closed.triangle_count() == host.triangle_count() + 2
        && closed.positions.starts_with(&host.positions)
        && valid_repair(host, &closed))
    .then_some(closed)
}

/// As [`repair_exact`], for an analytic cut and the triangles it was merged from.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn repair_prism(
    host: &Mesh, cut: &Mesh, boxes: &[(V3, V3)], tris: &[PTri], boundary: ConsolidationBoundary,
) -> Option<Mesh> {
    if !is_level_plate(host) {
        return None;
    }
    repair(host, cut, &mut boxes.iter().map(|(lo, hi)| (lo[2], hi[2])), Some((tris, boundary)))
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn repair(
    host: &Mesh,
    cut: &Mesh,
    spans: &mut dyn Iterator<Item = (f64, f64)>,
    analytic: Option<(&[PTri], ConsolidationBoundary)>,
) -> Option<Mesh> {
    if !bounded(host) || !bounded(cut) || cut.is_empty() {
        return None;
    }
    let first = spans.next()?;
    let (lo, hi) = host.bounds();
    if !(is_pocket_span(first, lo.z, hi.z) || has_pocket(spans, MAX_FACES - 1, lo.z, hi.z))
        || !has_unbalanced_exact_edge(cut)
    {
        return None;
    }

    let acceptable = |candidate: &Mesh| {
        valid_repair(cut, candidate)
            && analytic.is_none_or(|(_, boundary)| boundary.accepts(candidate))
    };

    // Analytic cuts have already had the same ULP weld in finish_cut_verdict.
    let welded;
    let source = if analytic.is_none() {
        welded = close_ulp_seams(cut.clone(), host, lo.cast(), hi.cast());
        if acceptable(&welded) {
            return Some(welded);
        }
        &welded
    } else {
        cut
    };
    if let Some(closed) = close_split_seams(source, host).filter(acceptable) {
        return Some(closed);
    }

    // As in reconsolidate, a clean pre-merge surface is preferable to
    // an open merge. Certify the actual final mesh, including cleanup.
    let (tris, boundary) = analytic?;
    if tris.len() > MAX_FACES {
        return None;
    }
    let (raw, _) = finish_cut_verdict(mesh_from_ptris(tris, host), host, boundary)?;
    acceptable(&raw).then_some(raw)
}

#[cfg(test)]
mod tests {
    use super::*;
    use nalgebra::{Point3, Vector3};

    /// A tetrahedron whose face A-B-D is split at M, the midpoint of A-B, while
    /// the face across A-B is not: one T-junction, 2 open directed edges.
    fn t_junction_tetrahedron(far: f64) -> Mesh {
        let mut mesh = Mesh::new();
        let (a, b, c, d) = ([far, 0.0, 0.0], [far + 1.0, 0.0, 0.0], [far, 1.0, 0.0], [far, 0.0, 1.0]);
        let m = [far + 0.5, 0.0, 0.0];
        for p in [a, b, c, d, m] {
            mesh.add_vertex(Point3::new(p[0], p[1], p[2]), Vector3::zeros());
        }
        let (a, b, c, d, m) = (0, 1, 2, 3, 4);
        for t in [[a, c, b], [a, m, d], [m, b, d], [b, c, d], [a, d, c]] {
            mesh.add_triangle(t[0], t[1], t[2]);
        }
        mesh
    }

    /// #14980: resolve the same split on a pocket even when a grid closure
    /// decision has already accepted the two different subdivisions.
    #[test]
    fn a_pocket_rim_can_be_split_without_moving_a_corner_14980() {
        let cut = t_junction_tetrahedron(3.0);
        let attempt = |span| repair(&cut, &cut, &mut std::iter::once(span), None);
        assert!(attempt((-0.5, 1.5)).is_none(), "through");
        assert!(attempt((0.25, 0.75)).is_none(), "cavity");
        let closed = attempt((0.5, 1.5)).expect("split at the existing midpoint");
        assert_eq!(closed.positions[..cut.positions.len()], cut.positions);
        assert_eq!(closed.triangle_count(), cut.triangle_count() + 1);
        for key in [VertexKey::Bits, VertexKey::BitsZeroFolded] {
            assert!(EdgeLedger::build(&closed, key, Degenerate::Reject).strictly_paired());
        }
    }
}
