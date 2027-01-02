// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A box opening turned by less than 1° against a host face it touches.
//!
//! An opening turned with its host is cut as its own box (#14569): its faces
//! are parallel to the host's or well clear of them. A recess turned against
//! its host is not: its floor or its open end crosses a host face at a flat
//! angle, the cut leaves a wedge thinner than the grid there, and the host
//! can come back torn (#11604). Keep the conservative bounds except for
//! a single recess in a split wall. Its bounds can cut through the core
//! (#14853). The prism stage can repair a coincident interface and
//! closed_cut still checks the result before accepting it.

use super::geom::{is_axis_aligned_direction, project_aabb_in_frame};
use super::{CutterKind, VoidContext};
use crate::{GeometryRouter, Mesh, Point3, Vector3};

/// `ctx` with every such box replaced by its bounds, or `None` when it has
/// none and stays as it is.
pub(super) fn as_bounds(host: &Mesh, ctx: &VoidContext) -> Option<VoidContext> {
    let crosses = |op: &CutterKind| crosses_host_face(host, op);
    if !ctx.openings.iter().any(crosses) || split_layers(host, ctx) {
        return None;
    }
    Some(with_bounds(ctx, &crosses))
}

/// A covering AABB only excludes the recess shortcut. Keep the real cutter
/// so the ordinary solid containment check decides whether to consume the
/// host (#14853). Compare both meshes in the host frame, including RTC.
pub(super) fn split_recess(host: &Mesh, ctx: &VoidContext) -> bool {
    use super::admission::{aabb_engulfs, ENGULF_TOLERANCE};
    if !split_layers(host, ctx) {
        return false;
    }
    let [CutterKind::DiagonalRectangular(tool, _)] = ctx.openings.as_slice() else { return false };
    let (lo, hi) = tool.bounds();
    let (min, max) = host.bounds();
    let local = |p: Point3<f32>| std::array::from_fn(|i| {
        (tool.origin[i] - host.origin[i]) + f64::from(p[i])
    });
    !aabb_engulfs(
        local(lo), local(hi),
        std::array::from_fn(|i| f64::from(min[i])),
        std::array::from_fn(|i| f64::from(max[i])),
        ENGULF_TOLERANCE,
    )
}

/// The two rectangular wall items can have different lengths. In particular,
/// the finish may stop at the jamb and have no whole face in common with the
/// core. Only the interface repair needs a complete shared face.
fn split_layers(host: &Mesh, ctx: &VoidContext) -> bool {
    let [CutterKind::DiagonalRectangular(_, frame)] = ctx.openings.as_slice() else {
        return false;
    };
    if frame.near_axis_bounds.is_none() || host.indices.len() != 72 {
        return false;
    }
    let Some(ranges) = crate::mesh_check::EdgeLedger::closed_shell_ranges(host) else {
        return false;
    };
    let [a, b] = ranges.as_slice() else { return false };
    if a.len() != 36 || b.len() != 36 {
        return false;
    }
    let triangle = |indices: &[u32]| {
        [indices[0], indices[1], indices[2]].map(|i| {
            Vector3::from(std::array::from_fn::<_, 3, _>(|k| {
                f64::from(host.positions[3 * i as usize + k])
            }))
        })
    };
    host.indices[a.clone()].chunks_exact(3).any(|lhs| {
        let left = triangle(lhs);
        host.indices[b.clone()].chunks_exact(3).any(|rhs| faces_overlap(left, triangle(rhs)))
    })
}

/// A finish inset at both ends shares no vertices with the core. Require
/// oppositely wound coplanar triangles with positive overlap on every
/// separating axis in their plane. A common point or edge is insufficient.
fn faces_overlap(a: [Vector3<f64>; 3], b: [Vector3<f64>; 3]) -> bool {
    let normal = |p: [Vector3<f64>; 3]| (p[1] - p[0]).cross(&(p[2] - p[0]));
    let Some(n) = normal(a).try_normalize(super::NORMALIZE_EPSILON) else { return false };
    let Some(m) = normal(b).try_normalize(super::NORMALIZE_EPSILON) else { return false };
    let eps = crate::kernel::mesh_bridge::SNAP_GRID * 0.5;
    if n.dot(&m) > -0.999999 || b.iter().any(|p| (p - a[0]).dot(&n).abs() > eps)
        || a.iter().any(|p| (p - b[0]).dot(&m).abs() > eps)
    {
        return false;
    }
    [a, b].iter().all(|tri| (0..3).all(|i| {
        let edge = tri[(i + 1) % 3] - tri[i];
        let Some(axis) = n.cross(&edge).try_normalize(super::NORMALIZE_EPSILON) else { return false };
        let span = |p: [Vector3<f64>; 3]| {
            let [x, y, z] = p.map(|q| (q - a[0]).dot(&axis));
            (x.min(y).min(z), x.max(y).max(z))
        };
        let (lo, hi) = span(a);
        let (other_lo, other_hi) = span(b);
        hi.min(other_hi) - lo.max(other_lo) > eps
    }))
}

/// `ctx` with each box that `picked` names replaced by its bounds, if it is one
/// turned by less than 1°. Such a box was cut that way before #14569.
pub(super) fn with_bounds(ctx: &VoidContext, picked: &dyn Fn(&CutterKind) -> bool) -> VoidContext {
    let openings: Vec<CutterKind> = ctx
        .openings
        .iter()
        .map(|op| match op.cutter().frame().and_then(|frame| frame.near_axis_bounds) {
            Some((min, max)) if picked(op) => {
                CutterKind::boxed(min, max, op.cutter().authored_depth(), op.cutter().kept())
            }
            _ => op.clone(),
        })
        .collect();
    VoidContext {
        merged_openings: GeometryRouter::merge_rectangular_openings(&openings),
        openings,
        param: ctx.param.clone(),
        bool2d: ctx.bool2d.clone().map(|mut cut| {
            cut.residual = cut.residual.map(|rest| Box::new(with_bounds(&rest, picked)));
            cut
        }),
    }
}

fn crosses_host_face(host: &Mesh, op: &CutterKind) -> bool {
    let CutterKind::DiagonalRectangular(cutter, frame) = op else { return false };
    if frame.near_axis_bounds.is_none() {
        return false;
    }
    // #14855: after declining a snapped parametric cut, the bounding box
    // would erase the same slope again at a shallow breakout. Try the
    // authored cutter on a single box, including a tessellated wall.
    // closed_cut still retries with bounds if the result tears or gives up.
    if host.indices.len() == 36
        && super::geom::is_rectangular_box_mesh(host)
        && crate::mesh_check::EdgeLedger::closed_shell_ranges(host)
            .is_some_and(|ranges| ranges.len() == 1)
    {
        return false;
    }
    let axes = [frame.depth, frame.cross_a, frame.cross_b];
    // Into the host's frame: `p - center` folds both origins.
    let center = Vector3::from(host.origin) - Vector3::from(cutter.origin);
    let Some((min, max)) = project_aabb_in_frame(cutter, &axes, center) else { return false };
    // What f32 storage can move a corner or a host vertex. The grid would be
    // too wide: a box turned by less than a grid step still tears.
    let stored = [cutter.bounds(), host.bounds()];
    let magnitude = stored.iter().flat_map(|(lo, hi)| [lo.coords.amax(), hi.coords.amax()]).fold(1.0f32, f32::max);
    let noise = 4.0 * f64::from(f32::EPSILON) * f64::from(magnitude);
    // Whether `values` reach zero without all lying on it.
    let crosses_zero = |values: &[f64]| {
        let (lo, hi) = values.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), &v| (lo.min(v), hi.max(v)));
        lo <= noise && hi >= -noise && hi - lo > noise
    };
    let vertex = |i: u32| {
        let at = i as usize * 3;
        let p = host.positions.get(at..at + 3)?;
        Some(Vector3::new(f64::from(p[0]), f64::from(p[1]), f64::from(p[2])))
    };
    host.indices.chunks_exact(3).any(|t| {
        let (Some(a), Some(b), Some(c)) = (vertex(t[0]), vertex(t[1]), vertex(t[2])) else { return false };
        let Some(normal) = (b - a).cross(&(c - a)).try_normalize(super::NORMALIZE_EPSILON) else { return false };
        // The triangle and its normal along the box's axes.
        let in_box = |v: Vector3<f64>| Vector3::from(axes.map(|axis| v.dot(&axis)));
        let normal = in_box(normal);
        if !is_axis_aligned_direction(&normal) {
            return false;
        }
        let k = normal.iamax();
        let points = [a, b, c].map(in_box);
        let [u, v] = [(k + 1) % 3, (k + 2) % 3];
        let beside = |axis: usize| {
            points.iter().all(|p| p[axis] <= min[axis]) || points.iter().all(|p| p[axis] >= max[axis])
        };
        if beside(u) || beside(v) {
            return false;
        }
        let over = over(&points, u, v, (&min, &max));
        [min[k], max[k]].into_iter().any(|side| {
            let corner = |at_u: f64, at_v: f64| {
                let mut p = Point3::origin();
                (p[k], p[u], p[v]) = (side, at_u, at_v);
                (p.coords - points[0]).dot(&normal)
            };
            // Both ways round: a small triangle gives a poor normal, a long
            // one a poor distance to the box's plane.
            crosses_zero(&points.map(|p| p[k] - side))
                && over.iter().any(|p| p[k] - side <= noise)
                && over.iter().any(|p| p[k] - side >= -noise)
                && crosses_zero(&[
                    corner(min[u], min[v]), corner(max[u], min[v]), corner(max[u], max[v]), corner(min[u], max[v]),
                ])
        })
    })
}

/// The part of a triangle whose `u` and `v` lie within the box's. Its bounds can
/// overlap the box where it does not.
fn over(triangle: &[Vector3<f64>; 3], u: usize, v: usize, (min, max): (&Point3<f64>, &Point3<f64>)) -> Vec<Vector3<f64>> {
    let mut part = triangle.to_vec();
    for (axis, limit, inwards) in [(u, min[u], 1.0), (u, max[u], -1.0), (v, min[v], 1.0), (v, max[v], -1.0)] {
        let inside = |p: &Vector3<f64>| (p[axis] - limit) * inwards;
        let mut kept = Vec::with_capacity(part.len() + 1);
        for (i, a) in part.iter().enumerate() {
            let b = &part[(i + 1) % part.len()];
            let (da, db) = (inside(a), inside(b));
            if da >= 0.0 {
                kept.push(*a);
            }
            if (da > 0.0 && db < 0.0) || (da < 0.0 && db > 0.0) {
                kept.push(a + (b - a) * (da / (da - db)));
            }
        }
        part = kept;
    }
    part
}
