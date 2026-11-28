// SPDX-License-Identifier: MPL-2.0

use super::bounded::{close_ring, resolve};
use super::parametric::{push, rectangle_input, Basis, Range, Rectangle};
use crate::math::tol::SURFACE_BOUNDARY_JOIN_EPS;
use crate::profiles::ProfileProcessor;
use crate::triangulation::triangulate_planar_face;
use crate::{scale_segments, Error, Point3, Result, TessellationQuality};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcSchema, IfcType};
use std::collections::HashMap;
use std::f64::consts::TAU;

const MAX_BOUNDARY_POINTS: usize = 65_536;

#[derive(Debug, Clone)]
pub(super) struct BoundedPatch {
    basis: Basis,
    outer: Vec<Point3<f64>>,
    holes: Vec<Vec<Point3<f64>>>,
    quality: TessellationQuality,
    rtc: (f64, f64, f64),
}

pub(super) fn lower(
    surface: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc: (f64, f64, f64),
) -> Result<BoundedPatch> {
    use slot::IfcCurveBoundedSurface as Slots;
    let basis_surface = resolve(surface.attr(Slots::BASIS_SURFACE), decoder)?;
    let implicit = surface
        .attr(Slots::IMPLICIT_OUTER)
        .and_then(AttributeValue::as_bool)
        .ok_or_else(|| Error::geometry("CurveBoundedSurface requires ImplicitOuter"))?;
    let (basis, rectangle) = if basis_surface.ifc_type == IfcType::IfcRectangularTrimmedSurface {
        let (basis, uv, senses) = rectangle_input(&basis_surface, decoder)?;
        let Rectangle { basis, uv, .. } =
            Rectangle::lower(&basis, uv, senses, decoder, quality, rtc)?;
        (basis, Some(uv))
    } else {
        (Basis::lower(&basis_surface, decoder)?, None)
    };
    let scale = basis.angle_scales(decoder);
    let mut outer = if implicit {
        let [u, v] = rectangle
            .ok_or_else(|| Error::geometry("Unsupported implicit outer surface boundary"))?;
        Some(vec![
            Point3::new(0.0, 0.0, 0.0),
            Point3::new((u[1] - u[0]).abs(), 0.0, 0.0),
            Point3::new((u[1] - u[0]).abs(), (v[1] - v[0]).abs(), 0.0),
            Point3::new(0.0, (v[1] - v[0]).abs(), 0.0),
        ])
    } else {
        None
    };
    let mut holes = Vec::new();
    let sampler = ProfileProcessor::new(IfcSchema::new());
    let boundaries = surface
        .attr(Slots::BOUNDARIES)
        .and_then(AttributeValue::as_list)
        .ok_or_else(|| Error::geometry("CurveBoundedSurface requires Boundaries"))?;
    let mut remaining = MAX_BOUNDARY_POINTS;
    for reference in boundaries {
        let boundary = resolve(Some(reference), decoder)?;
        let mut ring = sample_boundary(
            &boundary,
            basis_surface.id,
            &sampler,
            decoder,
            quality,
            remaining,
        )?;
        remaining -= ring.len();
        for point in &mut ring {
            point.x *= scale[0];
            point.y *= scale[1];
        }
        match boundary.ifc_type {
            IfcType::IfcOuterBoundaryCurve if outer.is_none() => outer = Some(ring),
            IfcType::IfcBoundaryCurve => holes.push(ring),
            _ => return Err(Error::geometry("Unexpected CurveBoundedSurface boundary")),
        }
    }
    let outer = outer
        .ok_or_else(|| Error::geometry("CurveBoundedSurface missing IfcOuterBoundaryCurve"))?;
    let mut patch = BoundedPatch {
        basis,
        outer,
        holes,
        rtc,
        quality,
    };
    if let Some([u, v]) = rectangle {
        let map = |p: &mut Point3<f64>| {
            p.x = u[0] + (u[1] - u[0]).signum() * p.x;
            p.y = v[0] + (v[1] - v[0]).signum() * p.y;
        };
        patch
            .outer
            .iter_mut()
            .chain(patch.holes.iter_mut().flatten())
            .for_each(map);
    }
    Ok(patch)
}

fn sample_boundary(
    boundary: &DecodedEntity,
    basis_id: u32,
    sampler: &ProfileProcessor,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    remaining: usize,
) -> Result<Vec<Point3<f64>>> {
    let segments = boundary
        .get(slot::IfcBoundaryCurve::SEGMENTS.index())
        .and_then(AttributeValue::as_list)
        .ok_or_else(|| Error::geometry("Boundary curve missing Segments"))?;
    let mut ring: Vec<Point3<f64>> = Vec::new();
    for attribute in segments {
        let segment = resolve(Some(attribute), decoder)?;
        let pcurve = resolve(
            segment.get(slot::IfcCompositeCurveSegment::PARENT_CURVE.index()),
            decoder,
        )?;
        if pcurve.ifc_type != IfcType::IfcPcurve
            || pcurve
                .attr(slot::IfcPcurve::BASIS_SURFACE)
                .and_then(AttributeValue::as_entity_ref)
                != Some(basis_id)
        {
            return Err(Error::geometry(
                "Boundary curve requires a p-curve on the same basis surface",
            ));
        }
        let reference = resolve(pcurve.attr(slot::IfcPcurve::REFERENCE_CURVE), decoder)?;
        let [item] = reference
            .get(slot::IfcRepresentation::ITEMS.index())
            .and_then(AttributeValue::as_list)
            .unwrap_or_default()
        else {
            return Err(Error::geometry("P-curve reference requires one curve"));
        };
        let curve = resolve(Some(item), decoder)?;
        let mut points = sampler.get_curve_points(&curve, decoder, quality)?;
        if points.len() < 2 {
            return Err(Error::geometry(
                "P-curve boundary segment has too few points",
            ));
        }
        if segment.get_bool(slot::IfcCompositeCurveSegment::SAME_SENSE.index()) == Some(false) {
            points.reverse();
        }
        if let Some(last) = ring.last() {
            if (*last - points[0]).norm() > SURFACE_BOUNDARY_JOIN_EPS {
                return Err(Error::geometry("P-curve boundary segments do not meet"));
            }
            ring.pop();
        }
        if ring.len().saturating_add(points.len()) > remaining {
            return Err(Error::geometry("P-curve boundary exceeds sampling budget"));
        }
        ring.extend(points);
    }
    close_ring(&mut ring)?;
    Ok(ring)
}

pub(super) fn lower_topological(
    face: &DecodedEntity,
    basis: Basis,
    uv: Option<[Range; 2]>,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc: (f64, f64, f64),
) -> Result<Option<BoundedPatch>> {
    let mut bounds = super::bounds::read_bounds(face, decoder, quality)?;
    // An explicit outer ring, or the sole bound of a simply connected face.
    // Project each point into a common parameter chart before triangulation.
    let Some(index) = bounds
        .iter()
        .position(|(outer, _)| *outer)
        .or_else(|| (bounds.len() == 1).then_some(0))
    else {
        return Ok(None);
    };
    let (_, outer) = bounds.remove(index);
    let periodic = basis.periodic_axes();
    let project = |ring: Vec<Point3<f64>>, mut anchors: [Option<f64>; 2]| -> Result<Vec<_>> {
        ring.into_iter()
            .map(|point| {
                let mut point = basis.project(point)?;
                for axis in 0..2 {
                    if periodic[axis] {
                        if let Some(anchor) = anchors[axis] {
                            point[axis] += ((anchor - point[axis]) / TAU).round() * TAU;
                        }
                        if uv.is_none() {
                            anchors[axis] = Some(point[axis]);
                        }
                    }
                }
                Ok(point)
            })
            .collect()
    };
    let anchors = uv.map_or([None; 2], |ranges| ranges.map(|[a, b]| Some(a.midpoint(b))));
    let outer = project(outer, anchors)?;
    let hole_anchors = if uv.is_some() {
        anchors
    } else {
        [Some(outer[0].x), Some(outer[0].y)]
    };
    let holes = bounds
        .into_iter()
        .map(|(_, ring)| project(ring, hole_anchors))
        .collect::<Result<_>>()?;
    Ok(Some(BoundedPatch {
        basis,
        outer,
        holes,
        quality,
        rtc,
    }))
}

impl BoundedPatch {
    pub(super) fn evaluate(self) -> Result<(Vec<f32>, Vec<u32>)> {
        let mut indices = triangulate_planar_face(&self.outer, &self.holes)?;
        let mut uv = self.outer;
        uv.extend(self.holes.into_iter().flatten());
        // Refining in UV preserves both the outer loop and holes. Shared
        // edges use the same midpoints so adjacent triangles meet on the sheet.
        let depth = self.basis.refinement_depth(&uv, self.quality);
        if indices.len().saturating_mul(4_usize.pow(depth)) > 3 * 262_144 {
            return Err(Error::geometry("Bounded surface exceeds triangle budget"));
        }
        for _ in 0..depth {
            indices = refine(&mut uv, &indices);
        }
        let mut positions = Vec::with_capacity(uv.len() * 3);
        for point in uv {
            push(
                &mut positions,
                self.basis.point(point.x, point.y)?,
                self.rtc,
            )?;
        }
        Ok((positions, indices))
    }
}

impl Basis {
    fn refinement_depth(&self, points: &[Point3<f64>], quality: TessellationQuality) -> u32 {
        let mut max_span: f64 = 0.0;
        for (axis, angular) in self.angular_axes().into_iter().enumerate() {
            if angular {
                let [min, max] = points
                    .iter()
                    .fold([f64::INFINITY, f64::NEG_INFINITY], |[min, max], point| {
                        [min.min(point[axis]), max.max(point[axis])]
                    });
                max_span = max_span.max(max - min);
            }
        }
        let steps = scale_segments((max_span / (TAU / 72.0)).ceil() as usize, 1, 128, quality);
        steps.next_power_of_two().trailing_zeros()
    }
}

fn refine(uv: &mut Vec<Point3<f64>>, indices: &[u32]) -> Vec<u32> {
    let mut midpoints = HashMap::new();
    let mut midpoint = |a: u32, b: u32| {
        *midpoints.entry((a.min(b), a.max(b))).or_insert_with(|| {
            let index = uv.len() as u32;
            uv.push(uv[a as usize].lerp(&uv[b as usize], 0.5));
            index
        })
    };
    let mut refined = Vec::with_capacity(indices.len() * 4);
    for triangle in indices.chunks_exact(3) {
        let [a, b, c] = [triangle[0], triangle[1], triangle[2]];
        let (ab, bc, ca) = (midpoint(a, b), midpoint(b, c), midpoint(c, a));
        refined.extend([a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca]);
    }
    refined
}
