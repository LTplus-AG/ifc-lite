// SPDX-License-Identifier: MPL-2.0

//! Which openings that end inside their host stay as drawn (#16102). One does if
//! (a) it is a box that goes more than 1 mm into the host, which has one flat
//!     face on each side of it,
//! (b) every other opening that touches its area is a box through both faces,
//! (c) its own depth leaves more than 1 mm of the host at one end.
//!
//! Where a neighbour passes both faces the host is open anyway, and everywhere
//! else nothing but the opening itself cuts. So keeping it closes no passage.
//! Any other opening is lengthened as ever. All of this is asked once, of the
//! host and the openings of the file before any cut, and only the answer is
//! carried on, in the opening itself (`CutterKind::Cavity`).
//!
//! The boxes are merged as if none had been kept, so every other opening is cut
//! as deep as ever. One that merging joins with others goes with them: two boxes
//! join only if they have the same area or the same depth, so by (b) and (c) the
//! others pass both faces over all of its area, and no cover is left to keep.

use super::super::flush::{flush_band_at, recess_face_tol};
use super::super::geom::{mesh_point, mesh_to_frame};
use super::super::strategy::{openings_in_frame, HostPose};
use super::super::{world_host_bounds, CutterKind, VoidContext};
use super::extend::SKIN_MAX;
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::program::openings::execute::Execution;
use crate::shared_sort::sort_by_value_then_index;
use crate::{GeometryRouter, Mesh, Point3, Vector3};

use std::cell::LazyCell;

type Bounds = (Point3<f64>, Point3<f64>);

/// A door as deep as its wall ends up to 0.015 mm off the faces in real files,
/// from rounding. Within four times that it counts as passing them, provided it
/// is lengthened by itself: then no film stays in it.
const FLUSH_DOOR: f64 = 4.0 * SNAP_GRID;

/// What `main` would have been given: the same openings in the same order, none of
/// them kept, and merged again. For the second try of a route that refuses a host
/// which it might have cut without the kept ones. `None` if merging left none, or if
/// there is no other opening that could be lost with the route.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(in crate::router::voids) fn unmarked(ctx: &VoidContext) -> Option<VoidContext> {
    let kept = |opening: &CutterKind| opening.cutter().kept();
    if !ctx.merged_openings.iter().any(kept) || ctx.merged_openings.iter().all(kept) {
        return None;
    }
    let (openings, merged_openings) = with_marks(&ctx.openings, &[]);
    Some(VoidContext { openings, merged_openings, param: ctx.param.clone(), bool2d: None })
}

/// The `openings`, each marked as `kept` says and the rest not, and the same
/// merged. One copy for every list of a context.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn with_marks(openings: &[CutterKind], kept: &[bool]) -> (Vec<CutterKind>, Vec<CutterKind>) {
    let mut openings = openings.to_vec();
    for (n, opening) in openings.iter_mut().enumerate() {
        opening.mark(kept.get(n) == Some(&true));
    }
    let merged = GeometryRouter::merge_rectangular_openings(&openings);
    (openings, merged)
}

/// Whether the box passes the host on both sides along `k`.
fn passes(open: &Bounds, wall: &Bounds, k: usize) -> bool {
    open.0[k] < wall.0[k] && open.1[k] > wall.1[k]
}

/// Whether any box lies between the ends of the host along its own depth, and
/// short of one of them. No other can stay, and most openings aren't such. The
/// host is read once for all of them.
fn any_floats(host: &Mesh, openings: &[CutterKind]) -> bool {
    let ends = |values: &mut dyn Iterator<Item = f64>| values.fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), v| (a.min(v), b.max(v)));
    let sides = LazyCell::new(|| {
        [0, 1, 2].map(|k| ends(&mut host.positions.iter().skip(k).step_by(3).map(|v| f64::from(*v) + host.origin[k])))
    });
    let corners = LazyCell::new(|| {
        let mut corners: Vec<_> = host.positions.chunks_exact(3).map(|p| [p[0], p[1], p[2]].map(f32::to_bits)).collect();
        corners.sort_unstable();
        corners.dedup();
        corners
    });
    let along = |p: [f32; 3], origin: &[f64; 3], dir: &Vector3<f64>| (0..3).map(|k| (f64::from(p[k]) + origin[k]) * dir[k]).sum::<f64>();
    openings.iter().any(|opening| {
        let ((near, far), (from, to)) = match opening {
            CutterKind::Rectangular(lo, hi, Some(dir)) => {
                let k = dir.iamax();
                (sides[k], (lo[k], hi[k]))
            }
            // Without an authored depth, the wall it stands in decides on the axis.
            CutterKind::DiagonalRectangular(_, frame) if !frame.depth_is_authored => return true,
            CutterKind::DiagonalRectangular(mesh, frame) => (
                ends(&mut corners.iter().map(|p| along(p.map(f32::from_bits), &host.origin, &frame.depth))),
                ends(&mut mesh.positions.chunks_exact(3).map(|p| along([p[0], p[1], p[2]], &mesh.origin, &frame.depth))),
            ),
            _ => return false,
        };
        from > near - SKIN_MAX && to < far + SKIN_MAX && (from - near).max(far - to) > 0.5 * SKIN_MAX
    })
}

impl Execution {
    /// The context with each opening marked that stays as drawn in `mesh`, which
    /// no opening has cut yet. `None` if there is none.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(in super::super) fn keep_cavities(&self, mesh: &Mesh, ctx: &VoidContext) -> Option<VoidContext> {
        if !any_floats(mesh, &ctx.openings) {
            return None;
        }
        // In the frame the host is cut in.
        let mut host = mesh.clone();
        host.origin = [0.0; 3];
        let mut local = ctx.relativized_by(mesh.origin);
        let frame = self.wall_frame(&host, &local);
        if let Some((axes, center, _)) = &frame {
            host = mesh_to_frame(&host, axes, *center);
            local = openings_in_frame(&local, axes, *center)?;
        }
        if local.openings.len() != ctx.openings.len() {
            return None;
        }
        let axes = frame.map(|(axes, ..)| axes);
        let pose = HostPose::with_world_bounds(&host, axes.is_some(), axes, world_host_bounds(mesh));
        let (lo, hi) = host.bounds();
        let wall = (lo.cast::<f64>(), hi.cast::<f64>());
        let kept: Vec<bool> = (0..local.openings.len()).map(|n| self.stays(n, &local.openings, &host, wall, &pose)).collect();
        kept.contains(&true).then(|| marked(ctx, &kept))
    }

    /// The rule above for the opening `own`.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn stays(&self, own: usize, openings: &[CutterKind], host: &Mesh, wall: Bounds, pose: &HostPose<'_>) -> bool {
        let CutterKind::Rectangular(min, max, Some(dir)) = &openings[own] else { return false };
        let (drawn, k) = ((*min, *max), dir.iamax());
        let across = [(k + 1) % 3, (k + 2) % 3];
        let lengthen = |open: Bounds, dir: Vector3<f64>| {
            self.extend_opening_along_direction(open, wall, dir, pose.world_rounding_along(&dir), &|| pose.lies_flat())
        };
        let long = lengthen(drawn, *dir);
        if long == drawn || !passes(&long, &wall, k) {
            return false;
        }
        let world_rounding = pose.world_rounding_along(dir);
        let stored = recess_face_tol(&[wall.0, wall.1], dir, 0.0).max(world_rounding).min(SKIN_MAX);
        let band = stored.max(flush_band_at(0.0)).min(SKIN_MAX);
        let area = across.map(|n| [drawn.0[n].max(wall.0[n]), drawn.1[n].min(wall.1[n])]);
        // A face that runs along the opening to within rounding, like the top of
        // a wall, is none of the two.
        let stands = band / (wall.1[k] - wall.0[k]);
        let Some([low, high]) = flat_faces(host, &area, across, k, stored, stands) else {
            return false;
        };
        let widest = |gaps: [f64; 4]| gaps.into_iter().fold(f64::NEG_INFINITY, f64::max);
        let least = |gaps: [f64; 4]| -widest(gaps.map(|gap| -gap));
        // How far it goes into the host, and what that keeps at each end.
        let inside = least(high.map(|at| at.min(drawn.1[k]))) - widest(low.map(|at| at.max(drawn.0[k])));
        let cover = least(low.map(|at| drawn.0[k] - at)).max(least(high.map(|at| at - drawn.1[k])));
        if inside <= SKIN_MAX + band || cover <= SKIN_MAX + band || area.iter().any(|[from, to]| to - from <= SKIN_MAX) {
            return false;
        }
        openings.iter().enumerate().filter(|(n, _)| *n != own).all(|(_, other)| {
            let b = other.cutter().world_bounds();
            if across.iter().any(|&n| b.0[n] > drawn.1[n] + SKIN_MAX || b.1[n] < drawn.0[n] - SKIN_MAX) {
                return true;
            }
            let CutterKind::Rectangular(_, _, along) = other else {
                return false;
            };
            let short = widest(low.map(|at| b.0[k] - at)).max(widest(high.map(|at| at - b.1[k])));
            short <= 0.0 || short <= FLUSH_DOOR && along.is_some_and(|along| passes(&lengthen(b, along), &wall, k))
        })
    }
}

/// `ctx` with the `kept` ones of its openings marked wherever it lists them.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn marked(ctx: &VoidContext, kept: &[bool]) -> VoidContext {
    let (openings, merged_openings) = with_marks(&ctx.openings, kept);
    let mut bool2d = ctx.bool2d.clone();
    // The 2D cut lists what it leaves over once more, from the same file.
    if let Some(rest) = bool2d.as_mut().and_then(|cut| cut.residual.as_mut()) {
        // No other opening is that same box: it would touch it, and neither would stay.
        let same = |a: &CutterKind, b: &CutterKind| {
            a.cutter().bounds() == b.cutter().bounds() && match (a.cutter().mesh(), b.cutter().mesh()) {
                (None, None) => true,
                (Some(a), Some(b)) => a.origin == b.origin && a.positions == b.positions,
                _ => false,
            }
        };
        let kept: Vec<bool> =
            rest.openings.iter().map(|o| openings.iter().any(|marked| marked.cutter().kept() && same(marked, o))).collect();
        (rest.openings, rest.merged_openings) = with_marks(&rest.openings, &kept);
    }
    VoidContext { openings, merged_openings, param: ctx.param.clone(), bool2d }
}

/// A triangle of the host and its normal.
type Face = ([Point3<f64>; 3], Vector3<f64>);

/// The depth along `k` of the plane of a face at a place across it.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn depth((face, normal): &Face, [i, j, k]: [usize; 3], [x, y]: [f64; 2]) -> f64 {
    face[0][k] - (normal[i] * (x - face[0][i]) + normal[j] * (y - face[0][j])) / normal[k]
}

/// The two faces of the host over the `area`, each as its depth at the four
/// corners, or `None` if they aren't just two planes. Every face that lies over
/// the area or only near it counts, except those that run along the opening: the
/// sine between the two is at most `stands`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn flat_faces(
    host: &Mesh, area: &[[f64; 2]; 2], [i, j]: [usize; 2], k: usize, off: f64, stands: f64,
) -> Option<[[f64; 4]; 2]> {
    let mut faces: Vec<Face> = Vec::new();
    for t in host.indices.chunks_exact(3) {
        let face = [mesh_point(host, t[0])?, mesh_point(host, t[1])?, mesh_point(host, t[2])?];
        let normal = (face[1] - face[0]).cross(&(face[2] - face[0]));
        let over = [i, j].into_iter().zip(area).all(|(n, [from, to])| {
            face.iter().any(|p| p[n] > from + off) && face.iter().any(|p| p[n] < to - off)
        });
        if over && normal[k].abs() > stands * normal.norm() {
            faces.push((face, normal));
        }
    }
    // The largest first: a small one gives the slope of its plane less exactly.
    // Equal ones keep their order.
    let mut order: Vec<(f64, usize)> = faces.iter().enumerate().map(|(n, face)| (-face.1.norm_squared(), n)).collect();
    sort_by_value_then_index(&mut order);
    let (mut first, mut second): (Option<&Face>, Option<&Face>) = (None, None);
    for (_, n) in order {
        let face = &faces[n];
        let on = |plane: &Face| face.0.iter().all(|p| (p[k] - depth(plane, [i, j, k], [p[i], p[j]])).abs() <= off);
        let plane = if first.is_none_or(on) { &mut first } else { &mut second };
        if !plane.is_none_or(on) {
            return None;
        }
        plane.get_or_insert(face);
    }
    let [[x0, x1], [y0, y1]] = *area;
    let corners = |plane: &Face| [[x0, y0], [x0, y1], [x1, y0], [x1, y1]].map(|at| depth(plane, [i, j, k], at));
    let (a, b) = (corners(first?), corners(second?));
    let below = |a: [f64; 4], b: [f64; 4]| a.iter().zip(b).all(|(a, b)| *a < b);
    below(a, b).then_some([a, b]).or(below(b, a).then_some([b, a]))
}

#[cfg(test)]
#[path = "kept_tests.rs"]
mod tests;
