// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Source admission for planar boundaries and cylindrical patches.

use super::analytic_plan::{CylinderPlan, PlanarPlan};
use super::angular::{angle_apart, angular_rim_steps, full_turn_angle, wrap, Polar, Rim, RimSteps};
use super::bounds::noting_refusal;
use super::edge_loop::{extract_boundary_loops, BoundaryLoop};
use super::plan::FaceGeometry;
use super::FacePlan;
use super::shared_steps::SHORT_GAP;
use super::sloping_cuts;
use crate::math::tol;
use crate::placement::Axis2Placement;
use crate::{Error, Result, TessellationQuality};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};
use nalgebra::Matrix4;

/// Read a planar or boundary-represented face's loops.
///
/// Per IFC 4.3 `IfcAdvancedFace`, `Bounds` is a list of `IfcFaceBound` —
/// at most one is `IfcFaceOuterBound` (the outer ring), the rest are holes.
/// The previous implementation triangulated each bound as an independent
/// polygon and concatenated, which meant a face with one outer + one hole
/// emitted a solid outer quad PLUS a reversed-winding solid quad over the
/// hole — exactly coplanar, opposite normals, overlapping in the hole's
/// footprint. With the renderer running `cullMode: 'none'` ("IFC winding
/// order varies", `packages/renderer/src/pipeline.ts`), that pair surfaced
/// as a Z-fight on the door panel's glass cutout (issue #674 follow-up).
///
/// The plan shares `triangulate_planar_face` with the FacetedBrep path: the
/// outer (or first) bound and the hole bounds are projected on one basis and
/// triangulated once.
pub(super) fn lower_planar(face: &DecodedEntity, decoder: &mut EntityDecoder,
    quality: TessellationQuality, rtc_file_units: Option<(f64, f64, f64)>) -> Result<FaceGeometry> {
    Ok(FaceGeometry::of_plane(planar_plans(face, decoder, quality, rtc_file_units)?))
}

/// A planar face as one plan per region ([`super::bounds::face_regions`]); regions with no outer ring are dropped.
fn planar_plans(face: &DecodedEntity, decoder: &mut EntityDecoder, quality: TessellationQuality,
    rtc_file_units: Option<(f64, f64, f64)>) -> Result<Vec<PlanarPlan>> {
    let rtc = rtc_file_units.unwrap_or((0.0, 0.0, 0.0));
    Ok(super::bounds::face_regions(face, decoder, quality)?
        .into_iter()
        .filter_map(|bounds| bounds.outer.map(|outer| PlanarPlan { outer, hole_points: bounds.holes, rtc }))
        .collect())
}

/// A planar face as one plan per region, an empty plan for a region with no outer ring.
pub(super) fn lower_planar_regions(face: &DecodedEntity, decoder: &mut EntityDecoder,
    quality: TessellationQuality, rtc_file_units: Option<(f64, f64, f64)>) -> Result<Vec<FaceGeometry>> {
    Ok(planar_plans(face, decoder, quality, rtc_file_units)?.into_iter().map(FaceGeometry::Planar).collect())
}

#[cfg(test)]
pub(super) fn process_planar_face_rebased(face: &DecodedEntity, decoder: &mut EntityDecoder,
    quality: TessellationQuality, rtc_file_units: Option<(f64, f64, f64)>) -> Result<(Vec<f32>, Vec<u32>)> {
    lower_planar(face, decoder, quality, rtc_file_units)?.evaluate()
}

#[cfg(test)]
pub(crate) fn process_bspline_face(bspline: &DecodedEntity, decoder: &mut EntityDecoder,
    weights: Option<&[Vec<f64>]>, quality: TessellationQuality, rtc: (f64, f64, f64)) -> Result<(Vec<f32>, Vec<u32>)> {
    super::bspline_plan::lower_bspline(bspline, decoder, weights.map(<[Vec<f64>]>::to_vec), quality, rtc)?.evaluate()
}

pub(super) fn lower_cylindrical(
    face: &DecodedEntity,
    surface: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc: (f64, f64, f64),
) -> Result<Option<CylinderPlan>> {
    // Radius (attribute 1) is an IfcPositiveLengthMeasure. A zero one leaves
    // no cylinder and a negative one mirrors the patch to the far side of the
    // axis from its bounds, so either refuses the face, counted (D3) like
    // every other refusal here: the brep skips a refused face, and uncounted
    // it vanished without a trace.
    let radius = noting_refusal(face, surface
        .attr(slot::IfcCylindricalSurface::RADIUS)
        .and_then(|v| v.as_float())
        .filter(|r| r.is_finite() && *r > 0.0)
        .ok_or_else(|| Error::geometry("CylindricalSurface Radius is missing or not a positive length".to_string())))?;

    let pos_id = noting_refusal(face, surface
        .attr(slot::IfcCylindricalSurface::POSITION)
        .and_then(|attr| attr.as_entity_ref())
        .ok_or_else(|| Error::geometry("CylindricalSurface Position requires a placement reference".to_string())))?;
    let axis_transform = noting_refusal(face, Axis2Placement::read_id(pos_id, decoder).map_err(Into::into))?.matrix();

    // Extract boundary points using the shared edge-loop sampler so that
    // B-spline and circle edges contribute interpolated points (instead of
    // collapsing the boundary to vertex corners). This is critical for the
    // glazing-mullion fillet faces in IFC4 door exports, where each
    // cylindrical face has B-spline edge curves running along the surface.
    let mut loops = extract_boundary_loops(face, decoder, quality)?;

    if loops.iter().all(Vec::is_empty) {
        return Ok(None);
    }

    // Transform boundary points to local cylinder coordinates
    let inv_transform = axis_transform
        .try_inverse()
        .unwrap_or(Matrix4::identity());
    let authored = sloping_cuts::following(&loops);
    for p in loops.iter_mut().flatten() {
        p.point = inv_transform.transform_point(&p.point);
    }

    let Some((min_z, max_z)) = z_bounds(&loops) else {
        return Ok(None);
    };
    let z_eps = ((max_z - min_z) * tol::ANALYTIC_RIM_REL).max(tol::LENGTH_ZERO_EPS);
    let min_radius = radius * tol::CYLINDER_AXIS_REL;
    let mut rims = angular_rim_steps(&loops, quality, &|p| {
        let r = p.x.hypot(p.y);
        let angle = (r.is_finite() && r > min_radius)
            .then(|| full_turn_angle(p.y, p.x))
            .filter(|a| a.is_finite());
        let rim = if !p.z.is_finite() {
            None
        } else if p.z <= min_z + z_eps && (p.z - min_z) <= (max_z - p.z) {
            Some(Rim::First)
        } else if p.z >= max_z - z_eps {
            Some(Rim::Second)
        } else {
            None
        };
        Polar { radius: r, angle, rim }
    });

    let mut sloping = false;
    for ring in &loops {
        for p in ring {
            sloping |= p.follows_curve && p.point.z > min_z + z_eps && p.point.z < max_z - z_eps;
        }
    }
    let edge_rims = authored.and_then(|points| sloping_cuts::take(&loops, &points, &mut rims, radius, decoder.length_unit_scale()));
    let level_at_slope = sloping && edge_rims.is_none();
    let refined = edge_rims.is_none() && refine_point_rims(&mut rims, &loops, min_z, max_z, z_eps, quality);
    let RimSteps { first: bottom_rim, second: top_rim, full_turn, bare } = rims;
    let bare = bare && bottom_rim.last().is_some_and(|&(span, _)| span <= SHORT_GAP);

    let (start_mid_heights, end_mid_heights) = if full_turn || edge_rims.is_some() {
        (Vec::new(), Vec::new())
    } else {
        let start_angle = bottom_rim.first().map(|&(_, a)| a);
        let end_angle = bottom_rim.last().map(|&(_, a)| a);
        (
            start_angle.map_or_else(Vec::new, |a| {
                generator_mid_heights(&loops, a, min_z, max_z, z_eps, min_radius)
            }),
            end_angle.map_or_else(Vec::new, |a| {
                generator_mid_heights(&loops, a, min_z, max_z, z_eps, min_radius)
            }),
        )
    };

    let interior_heights = if refined && (!start_mid_heights.is_empty() || !end_mid_heights.is_empty()) {
        let span = bottom_rim[bottom_rim.len() - 1].0;
        let pitch = radius * (span / bottom_rim.len() as f64);
        interior_heights(min_z, max_z, pitch)
    } else {
        Vec::new()
    };
    let plan = CylinderPlan {
        interior_heights,
        radius,
        axis_transform,
        min_z,
        max_z,
        bottom_rim,
        top_rim,
        start_mid_heights,
        end_mid_heights,
        full_turn,
        bare,
        level_at_slope,
        edge_rims,
        rtc,
    };
    noting_refusal(face, plan.checked_counts())?;
    Ok(Some(plan))
}

/// A sloping trim can touch each height extreme at just one point.
/// With no cap arc to sample, retain the cylinder's quality-scaled angular
/// resolution. A single full-span chord flattens narrow patches (#14983).
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn refine_point_rims(
    rims: &mut RimSteps,
    loops: &[BoundaryLoop],
    min_z: f64,
    max_z: f64,
    z_eps: f64,
    quality: TessellationQuality,
) -> bool {
    if rims.full_turn {
        return false;
    }
    let (Some(&(_, start)), Some(&(span, end))) = (rims.first.first(), rims.first.last()) else {
        return false;
    };
    let segments = round_segments(span, quality);
    // A short rim without edge points already has these steps.
    let most = segments + usize::from(span <= SHORT_GAP);
    if rims.first.len().max(rims.second.len()) > most {
        return false;
    }

    // Only replace synthesized stations. An interior angle or a second
    // point on either rim can belong to a neighbour and must stay intact.
    let mut counts = [0, 0];
    for p in loops.iter().flatten().map(|sample| &sample.point) {
        let side = if p.z <= min_z + z_eps {
            0
        } else if p.z >= max_z - z_eps {
            1
        } else {
            continue;
        };
        counts[side] += 1;
        let angle = full_turn_angle(p.y, p.x);
        if counts[side] > 1 || !angle.is_finite()
            || angle_apart(angle, start).min(angle_apart(angle, end)) >= tol::ANGLE_EPS
        {
            return false;
        }
    }
    if counts != [1, 1] {
        return false;
    }

    step_both(&mut rims.first, &mut rims.second, segments);
    true
}

/// The ten-degree step and six-segment floor used before rim sampling.
fn round_segments(span: f64, quality: TessellationQuality) -> usize {
    crate::scale_segments((span / (std::f64::consts::PI / 18.0)).ceil() as usize, 6, 32, quality)
}

/// Both rims in `segments` even steps between the ends of the first.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn step_both(first: &mut Vec<(f64, f64)>, second: &mut Vec<(f64, f64)>, segments: usize) {
    let (Some(&(_, start)), Some(&(span, end))) = (first.first(), first.last()) else {
        return;
    };
    // Preserve both endpoints exactly for the generator height lookup.
    first.truncate(1);
    for k in 1..segments {
        let offset = span * k as f64 / segments as f64;
        first.push((offset, wrap(start + offset)));
    }
    first.push((span, end));
    second.clone_from(first);
}

/// The faces of a surface model before `conform` fits them to their edges. It
/// can decline, and does at most densities. A bare strip then stays as round as
/// it was before rim sampling (#14983). The faces of a solid keep their rims.
pub(in crate::processors) fn step_bare_strip(plan: &mut FacePlan, quality: TessellationQuality) {
    if let FaceGeometry::Cylinder(c) = &mut plan.geometry {
        if c.bare {
            let segments = round_segments(c.bottom_rim[c.bottom_rim.len() - 1].0, quality);
            step_both(&mut c.bottom_rim, &mut c.top_rim, segments);
        }
    }
}

/// Limit the height of the interior bands on tall strips. A target aspect
/// of 32 leaves room below the 50:1 sliver screen for diagonals and rounding.
/// Bound growth independently of trim complexity and extreme aspect ratios.
fn interior_heights(low: f64, high: f64, pitch: f64) -> Vec<f64> {
    const TARGET_ASPECT: f64 = 32.0;
    const MAX_BANDS: usize = 8;
    let height = high - low;
    if pitch <= 0.0 || height <= TARGET_ASPECT * pitch {
        return Vec::new();
    }
    let bands = ((height / pitch / TARGET_ASPECT).ceil() as usize).min(MAX_BANDS);
    // Leave half a cell at each rim for the staggered end triangles.
    (0..=bands)
        .map(|i| low + pitch * 0.5 + (height - pitch) * i as f64 / bands as f64)
        .collect()
}

fn z_bounds(loops: &[BoundaryLoop]) -> Option<(f64, f64)> {
    let mut min_z = f64::INFINITY;
    let mut max_z = f64::NEG_INFINITY;
    for p in loops.iter().flatten() {
        if p.point.z.is_finite() {
            min_z = min_z.min(p.point.z);
            max_z = max_z.max(p.point.z);
        }
    }
    let height = max_z - min_z;
    (min_z.is_finite() && max_z.is_finite() && height.is_finite() && height > 0.0)
        .then_some((min_z, max_z))
}

/// Strictly interior finite heights in `(min_z, max_z)` lying on one vertical
/// boundary generator at `target_angle`, sorted ascending and deduplicated
/// (#14983). Each generator keeps its own heights so asymmetric stacked flat
/// sides meet the cylinder without T-junctions on the opposite side.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn generator_mid_heights(
    loops: &[BoundaryLoop],
    target_angle: f64,
    min_z: f64,
    max_z: f64,
    z_eps: f64,
    min_radius: f64,
) -> Vec<f64> {
    let mut zs = Vec::new();
    for p in loops.iter().flatten() {
        if !p.point.z.is_finite() || p.point.z <= min_z + z_eps || p.point.z >= max_z - z_eps {
            continue;
        }
        let r = p.point.x.hypot(p.point.y);
        if !r.is_finite() || r <= min_radius {
            continue;
        }
        let a = full_turn_angle(p.point.y, p.point.x);
        if a.is_finite() && angle_apart(a, target_angle) < tol::ANGLE_EPS {
            zs.push(p.point.z);
        }
    }
    crate::float_order::sort_nan_last(&mut zs);
    zs.dedup_by(|a, b| (*b - *a).abs() < z_eps);
    zs
}

#[cfg(test)]
#[path = "surfaces_tests.rs"]
mod tests;
