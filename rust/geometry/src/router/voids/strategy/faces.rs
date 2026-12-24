// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Faces (stage A, after Bool2d): a host and openings that are closed solids
//! with flat sides are cut face by face, each opening at its own size and turn.

use super::super::admission::min_opening_volume;
use super::super::hygiene::clean_void_output;
use super::super::prism_cut::checks::{consolidated_change_is_measurable, result_volume_within_bounds};
use super::super::geom::wall_frame_from_depth;
use super::super::{face_cut, prism_cut, world_host_bounds, CutterKind, NORMALIZE_EPSILON};
use super::{Cut, VoidContext};
use crate::program::openings::execute::Execution;
use crate::math::aabb::Aabb3;
use crate::{Mesh, Point3, Vector3};

type Axes = [Vector3<f64>; 3];

/// Takes a host with all its openings or not at all: `None` whenever one of
/// them cannot be decided or the result cannot be shown to be closed, and the
/// stages after this one then find the host and the openings unchanged. An
/// opening found clear of the host is done; only those under the volume floor
/// are passed on, for the exact path to report.
pub(super) fn try_cut(execution: &Execution, host: &Mesh, ctx: &VoidContext, element_id: u32) -> Option<Cut> {
    if !prism_cut::enabled() || ctx.merged_openings.is_empty() || host.is_empty() {
        return None;
    }
    if one_ends_short(execution, host, &ctx.merged_openings) {
        return None;
    }
    let mut outcome = face_cut::run::cut(host, ctx, min_opening_volume(execution.tessellation_quality))?;
    if outcome.small.len() == ctx.merged_openings.len() {
        return None;
    }
    if outcome.cut > 0 {
        // The cleanup every cut host gets drops thin triangles. Do it here, so
        // that a wall it would open goes to the later stages instead.
        clean_void_output(&mut outcome.mesh);
        if !face_cut::run::closed(&outcome.mesh) {
            return None;
        }
        if !consolidated_change_is_measurable(host, &outcome.mesh) {
            // Many files write a wall with its openings already in its shape and
            // list them as openings too. Such a wall is done, once shown to be.
            let cut = (0..ctx.merged_openings.len()).filter(|i| !outcome.small.contains(i));
            if !face_cut::run::all_empty(host, cut.map(|i| &ctx.merged_openings[i])) {
                return None;
            }
            outcome.mesh = host.clone();
        } else if !result_volume_within_bounds(host, &outcome.mesh, outcome.cutter_volume) {
            return None;
        }
    }
    let openings: Vec<CutterKind> = outcome.small.iter().map(|&i| ctx.merged_openings[i].clone()).collect();
    let residual = (!openings.is_empty()).then(|| VoidContext {
        merged_openings: openings.clone(),
        openings,
        param: None,
        bool2d: None,
    });
    if residual.is_none() {
        // With a residual the pass over it records the final effect.
        execution.record_host_cut_effect(
            element_id,
            host.triangle_count(),
            outcome.mesh.triangle_count(),
            ctx.rect_opening_count(),
            world_host_bounds(host),
        );
    }
    Some(Cut::Whole { mesh: outcome.mesh, residual })
}

/// Some programs write a window that ends short of both faces of its wall. The
/// later stages lengthen it to them; cut as drawn it would be a closed hollow.
/// Whether they would is asked of their own rule, in the frames they cut in, and
/// the host is then left to them. Less than a millimetre is not short: the face
/// cut takes such an end for flush or refuses it.
fn one_ends_short(execution: &Execution, host: &Mesh, openings: &[CutterKind]) -> bool {
    const WORLD: Axes = [Vector3::new(1.0, 0.0, 0.0), Vector3::new(0.0, 1.0, 0.0), Vector3::new(0.0, 0.0, 1.0)];
    let of_host = |axes: &Axes| bounds(points(host), axes);
    let world = of_host(&WORLD);
    // Most openings of a wall share its frame.
    let mut last = (WORLD, world);
    openings.iter().any(|opening| {
        let corners: Vec<Vector3<f64>> = match opening {
            CutterKind::Rectangular(lo, hi, _) => {
                (0..8).map(|c| Vector3::from_fn(|k, _| if c >> k & 1 == 0 { lo[k] } else { hi[k] })).collect()
            }
            CutterKind::DiagonalRectangular(mesh, _) | CutterKind::NonRectangular(mesh, ..) => points(mesh).collect(),
        };
        let short_in = |axes: &Axes, wall: (Point3<f64>, Point3<f64>), depth: Vector3<f64>| {
            let (min, max) = bounds(corners.iter().copied(), axes);
            let depth = Vector3::from_fn(|k, _| axes[k].dot(&depth));
            let longer = execution.extend_opening_along_direction(min, max, wall.0, wall.1, depth);
            (min - longer.0).max().max((longer.1 - max).max()) >= face_cut::NEAR
        };
        let boxed = matches!(opening, CutterKind::Rectangular(..));
        let depth = opening.cutter().depth().and_then(|d| d.try_normalize(NORMALIZE_EPSILON));
        depth.map_or(WORLD.to_vec(), |d| vec![d]).into_iter().any(|depth| {
            let turned = wall_frame_from_depth(depth);
            if (boxed || turned.is_none()) && short_in(&WORLD, world, depth) {
                return true;
            }
            turned.is_some_and(|axes| {
                if last.0 != axes {
                    last = (axes, of_host(&axes));
                }
                short_in(&axes, last.1, depth)
            })
        })
    })
}

fn points(mesh: &Mesh) -> impl Iterator<Item = Vector3<f64>> + '_ {
    mesh.positions.chunks_exact(3).map(move |c| Vector3::from_fn(|k, _| f64::from(c[k]) + mesh.origin[k]))
}

/// The box around `points` along `axes`.
fn bounds(points: impl Iterator<Item = Vector3<f64>>, axes: &Axes) -> (Point3<f64>, Point3<f64>) {
    let bounds = Aabb3::from_points(points.map(|p| axes.map(|axis| axis.dot(&p))));
    (bounds.min.into(), bounds.max.into())
}

#[cfg(test)]
impl Execution {
    /// The stage alone, for a host it takes with every opening.
    pub(in crate::router::voids) fn try_face_cut(&self, host: &Mesh, ctx: &VoidContext) -> Option<Mesh> {
        match try_cut(self, host, ctx, 1)? {
            Cut::Whole { mesh, residual: None } => Some(mesh),
            _ => None,
        }
    }
}
