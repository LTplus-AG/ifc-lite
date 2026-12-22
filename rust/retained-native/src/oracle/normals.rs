// SPDX-License-Identifier: MPL-2.0
//! M11-N source normals: planes, ruled arcs and swept disks. No smoothing code,
//! retained recipe or kernel normal enters the expected direction.
use super::math;
use super::math::*;
use ifc_lite_geometry::analytic::{AnalyticCurveSegment, AnalyticExtrusion, AnalyticStatus, ProfileLoopKind};
use ifc_lite_processing::{AnalyticQuantitySources, element::retained_runtime::ShapeOnlyProduct};
#[path = "normals_sources.rs"]
mod sources;
#[path = "normals_types.rs"]
mod types;
#[path = "normals_retrace.rs"]
mod retrace;
#[path = "normals_halfspaces.rs"]
mod halfspaces;
pub use sources::surfaces;

#[path = "normals_check.rs"]
mod check;
pub use check::{Surface, Check, angle, check_mesh};
use check::{add, norm, scale};
#[cfg(test)]
#[path = "normals_tests.rs"]
mod tests;

use super::prism::sweepable;

fn extrusion(source: &AnalyticExtrusion, world: &[f64;16]) -> Option<Vec<Surface>> {
    if source.status != AnalyticStatus::Complete {return None;}
    let profile = source.profile.as_ref()?;
    if profile.status != AnalyticStatus::Complete {return None;}
    let solid = multiply(world,source.position_matrix.as_ref().unwrap_or(&IDENTITY));
    let frame = multiply(&solid,profile.profile_position.as_ref().unwrap_or(&IDENTITY));
    let direction = vector(&solid,source.axis_unit_vector?);
    let depth = source.depth?;
    let origin = transform(&frame,[0.;3]);
    let normal = unit(cross(vector(&frame,[1.,0.,0.]),vector(&frame,[0.,1.,0.])))?;
    // A direction in the profile plane (or NaN) sweeps no solid; it has no cap side.
    let along = dot(normal,direction);
    if !along.is_finite() || along == 0. || !depth.is_finite() || depth <= 0. {return None;}
    let sweep_sign = along.signum();
    let normal = scale(normal,sweep_sign);
    let mut result = vec![Surface::Plane {origin,normal:scale(normal,-1.)},
        Surface::Plane {origin:add(origin,scale(direction,depth)),normal}];
    for boundary in &profile.loops {
        let area = boundary.signed_area;
        if area == 0. || !area.is_finite() { return None; }
        let sign = sweep_sign * area.signum() * if boundary.kind == ProfileLoopKind::Outer {1.} else {-1.};
        for edge in &boundary.segments {
            if !sweepable(edge) {return None;}
            result.push(match *edge {
                AnalyticCurveSegment::Line {start,end} => Surface::Plane {
                    origin:transform(&frame,start),
                    normal:scale(unit(cross(vector(&frame,sub(end,start)),direction))?,sign),
                },
                AnalyticCurveSegment::Arc {center,normal,x_axis,radius,sweep_angle,..} => Surface::ArcWall {
                    center:transform(&frame,center),u:vector(&frame,scale(x_axis,radius)),
                    v:vector(&frame,scale(cross(normal,x_axis),radius)),d:direction,sign:sign*sweep_angle.signum()},
            });
        }
    }
    finite(result)
}
/// Finite sources can still overflow (a 1e308 placement plus a 1e308 depth); an infinite
/// or NaN surface is no source normal.
fn finite(surfaces: Vec<Surface>) -> Option<Vec<Surface>> {
    surfaces.iter().all(Surface::is_finite).then_some(surfaces)
}
fn disk(segments: &[AnalyticCurveSegment], radius: f64, inner: Option<f64>) -> Option<Vec<Surface>> {
    if !radius.is_finite() || radius <= 0. || inner.is_some_and(|r| !r.is_finite() || r <= 0. || r >= radius)
        || !segments.iter().all(sweepable) {return None;}
    let mut result = Vec::new();
    for segment in segments {
        result.push(Surface::Disk { directrix:segment.clone(),radius,sign:1. });
        if let Some(radius) = inner { result.push(Surface::Disk {directrix:segment.clone(),radius,sign:-1.}); }
    }
    // The canonical endpoint frame: it refuses an overflowing end angle and a tangent
    // that an invalid arc frame leaves zero, either of which once made a NaN or zero cap.
    let first = segments.first()?.endpoint_frame()?;
    let last = segments.last()?.endpoint_frame()?;
    for (point, tangent, outward) in [(first.start, first.start_tangent?, -1.), (last.end, last.end_tangent?, 1.)] {
        result.push(Surface::Plane {origin:add(point.origin,point.offset),normal:scale(tangent,outward)});
    }
    finite(result)
}

pub fn check(product: &ShapeOnlyProduct, source: &[Surface]) -> Result<Check,String> {
    let mut result = Check::default();
    for part in &product.parts {
        let check = check_mesh(&part.positions,&part.indices,&part.world_from_object,
            part.normals.as_ref().ok_or("missing normals")?,source)?;
        result.corners += check.corners;
        result.planar += check.planar;
        result.curved += check.curved;
        result.smoothed_curved += check.smoothed_curved;
        result.flat += check.flat;
        result.unattributed += check.unattributed;
        result.planar_radians = result.planar_radians.max(check.planar_radians);
        result.curved_radians = result.curved_radians.max(check.curved_radians);
        result.unit_error = result.unit_error.max(check.unit_error);
        result.surface_indices.extend(check.surface_indices);
    }
    Ok(result)
}
