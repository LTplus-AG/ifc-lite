// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A box opening turned by less than 1° against a host face it touches.
//!
//! An opening turned with its host is cut as its own box (#14569): its faces
//! are parallel to the host's or well clear of them. A recess turned against
//! its host is not: its floor or its open end crosses a host face at a flat
//! angle, the cut leaves a wedge thinner than the grid there, and the host
//! comes back torn (#11604).
//!
//! Where only open ends cross, the box keeps its size and its floor, and those
//! ends move out until they are clear of the face. Its bounds would be deeper,
//! and could join two recesses, or a recess and the far face, that the file
//! keeps apart (#14855). Where the box ends on the face of another body it is
//! cut as its bounds, which removes too much but stays closed (#14853).

use super::geom::{is_axis_aligned_direction, project_aabb_in_frame};
use super::{CutterKind, VoidContext};
use crate::{GeometryRouter, Mesh, Point3, Vector3};

/// How far an open end is moved past the host's face.
const CLEAR: f64 = 1.0e-4;

/// `ctx` with every such box replaced, or `None` when it has none and stays as
/// it is.
pub(super) fn settled(host: &Mesh, ctx: &VoidContext) -> Option<VoidContext> {
    let replace = |op: &CutterKind| match contact(host, op)? {
        Contact::OpenEnds(out) => moved_out(op, &out),
        Contact::Floor => as_bounds(op),
    };
    ctx.openings
        .iter()
        .any(|op| replace(op).is_some())
        .then(|| mapped(ctx, &|op| replace(op).unwrap_or_else(|| op.clone())))
}

/// `ctx` with each box turned by less than 1° replaced by its bounds, the way
/// it was cut before #14569.
pub(super) fn with_bounds(ctx: &VoidContext) -> VoidContext {
    mapped(ctx, &|op| as_bounds(op).unwrap_or_else(|| op.clone()))
}

fn as_bounds(op: &CutterKind) -> Option<CutterKind> {
    let (min, max) = op.cutter().frame()?.near_axis_bounds?;
    Some(CutterKind::Rectangular(min, max, op.cutter().authored_depth()))
}

fn mapped(ctx: &VoidContext, map: &dyn Fn(&CutterKind) -> CutterKind) -> VoidContext {
    let openings: Vec<CutterKind> = ctx.openings.iter().map(map).collect();
    VoidContext {
        merged_openings: GeometryRouter::merge_rectangular_openings(&openings),
        openings,
        param: ctx.param.clone(),
        bool2d: ctx.bool2d.clone().map(|mut cut| {
            cut.residual = cut.residual.map(|rest| Box::new(mapped(&rest, map)));
            cut
        }),
    }
}

/// How far the low and the high side of a box move out, along each of its axes.
type Out = [[f64; 2]; 3];

fn moved_out(op: &CutterKind, out: &Out) -> Option<CutterKind> {
    let CutterKind::DiagonalRectangular(cutter, frame) = op else { return None };
    let axes = [frame.depth, frame.cross_a, frame.cross_b];
    let (min, max) = project_aabb_in_frame(cutter, &axes, Vector3::zeros())?;
    let mut longer = cutter.clone();
    for p in longer.positions.chunks_exact_mut(3) {
        let at = Vector3::new(f64::from(p[0]), f64::from(p[1]), f64::from(p[2]));
        let mut to = at;
        for k in 0..3 {
            let along = at.dot(&axes[k]);
            to += axes[k] * if max[k] - along < along - min[k] { out[k][1] } else { -out[k][0] };
        }
        (0..3).for_each(|k| p[k] = to[k] as f32);
    }
    Some(CutterKind::DiagonalRectangular(longer, frame.clone()))
}

enum Contact {
    /// Every face crossed ends the host where the box leaves it.
    OpenEnds(Out),
    /// The box ends on the face of a body that begins there.
    Floor,
}

/// How the box meets the host faces that one of its sides crosses, if any.
fn contact(host: &Mesh, op: &CutterKind) -> Option<Contact> {
    let CutterKind::DiagonalRectangular(cutter, frame) = op else { return None };
    frame.near_axis_bounds?;
    let axes = [frame.depth, frame.cross_a, frame.cross_b];
    // Into the host's frame: `p - center` folds both origins.
    let center = Vector3::from(host.origin) - Vector3::from(cutter.origin);
    let (min, max) = project_aabb_in_frame(cutter, &axes, center)?;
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
    let mut out: Out = [[0.0; 2]; 3];
    for t in host.indices.chunks_exact(3) {
        let (Some(a), Some(b), Some(c)) = (vertex(t[0]), vertex(t[1]), vertex(t[2])) else { continue };
        let Some(normal) = (b - a).cross(&(c - a)).try_normalize(super::NORMALIZE_EPSILON) else { continue };
        // The triangle and its normal along the box's axes.
        let in_box = |v: Vector3<f64>| Vector3::from(axes.map(|axis| v.dot(&axis)));
        let normal = in_box(normal);
        if !is_axis_aligned_direction(&normal) {
            continue;
        }
        let k = normal.iamax();
        let points = [a, b, c].map(in_box);
        let [u, v] = [(k + 1) % 3, (k + 2) % 3];
        let beside = |axis: usize| {
            points.iter().all(|p| p[axis] <= min[axis]) || points.iter().all(|p| p[axis] >= max[axis])
        };
        if beside(u) || beside(v) {
            continue;
        }
        for (high, side) in [min[k], max[k]].into_iter().enumerate() {
            let corner = |at_u: f64, at_v: f64| {
                let mut p = Point3::origin();
                (p[k], p[u], p[v]) = (side, at_u, at_v);
                (p.coords - points[0]).dot(&normal)
            };
            // Both ways round: a small triangle gives a poor normal, a long
            // one a poor distance to the box's plane.
            let past = points.map(|p| p[k] - side);
            let corners =
                [corner(min[u], min[v]), corner(max[u], min[v]), corner(max[u], max[v]), corner(min[u], max[v])];
            if !crosses_zero(&past) || !crosses_zero(&corners) {
                continue;
            }
            let outward = if high == 1 { 1.0 } else { -1.0 };
            if normal[k] * outward < 0.0 {
                return Some(Contact::Floor);
            }
            // Up to the face's plane at the deepest corner, or to the end of
            // the triangle where that is nearer.
            let plane = corners.iter().fold(0.0, |far: f64, d| far.max(-d)) / normal[k].abs();
            let end = past.iter().fold(0.0, |far: f64, d| far.max(d * outward));
            out[k][high] = out[k][high].max(plane.min(end) + CLEAR);
        }
    }
    out.iter().flatten().any(|&far| far > 0.0).then_some(Contact::OpenEnds(out))
}
