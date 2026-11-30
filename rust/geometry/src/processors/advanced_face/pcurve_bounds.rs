// SPDX-License-Identifier: MPL-2.0

use super::bounded::{close_ring, resolve};
use super::parametric::{push, rectangle_input, Basis, Range, Rectangle};
use crate::math::tol::{SURFACE_BOUNDARY_JOIN_EPS, SURFACE_RECTANGLE_REL};
use crate::math::v2::signed_area_by;
use crate::profiles::ProfileProcessor;
use crate::triangulation::triangulate_planar_face;
use crate::{Error, Point3, Result, TessellationQuality};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcSchema, IfcType};
use super::bounds::{compare_ring_key, largest_ring};
use std::f64::consts::{PI, TAU};

const MAX_BOUNDARY_POINTS: usize = 65_536;

#[derive(Debug, Clone)]
pub(super) struct BoundedPatch {
    basis: Basis,
    outer: Vec<Point3<f64>>,
    holes: Vec<Vec<Point3<f64>>>,
    /// The sheet faces against the basis normal: a curve-bounded surface on
    /// a rectangular trim that runs against exactly one basis parameter.
    reversed: bool,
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
    let (basis, rectangle, reversed) =
        if basis_surface.ifc_type == IfcType::IfcRectangularTrimmedSurface {
            let (basis, uv, senses) = rectangle_input(&basis_surface, decoder)?;
            let Rectangle { basis, uv, .. } =
                Rectangle::lower(&basis, uv, senses, decoder, quality, rtc)?;
            (basis, Some(uv), senses[0] != senses[1])
        } else {
            (Basis::lower(&basis_surface, decoder)?, None, false)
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
        reversed,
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
        // IFC4 and IFC4.3 type ReferenceCurve as the 2D IfcCurve itself;
        // files that wrap it in an IfcDefinitionalRepresentation, as the
        // ISO 10303-42 pcurve does, still read through its one item.
        let reference = resolve(pcurve.attr(slot::IfcPcurve::REFERENCE_CURVE), decoder)?;
        let curve = if reference.ifc_type.is_subtype_of(IfcType::IfcCurve) {
            reference
        } else {
            let [item] = reference
                .get(slot::IfcRepresentation::ITEMS.index())
                .and_then(AttributeValue::as_list)
                .unwrap_or_default()
            else {
                return Err(Error::geometry("P-curve reference requires one curve"));
            };
            resolve(Some(item), decoder)?
        };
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
    let periodic = basis.periodic_axes();
    // Each ring is unwrapped point to point, so it stays connected across the
    // seam, then moved by whole turns to centre nearest `targets`: a vertex
    // half a turn from the target cannot jump to the far side on its own.
    let project = |ring: Vec<Point3<f64>>, targets: [Option<f64>; 2]| -> Result<Vec<_>> {
        let mut ring = ring
            .into_iter()
            .map(|point| basis.project(point))
            .collect::<Result<Vec<_>>>()?;
        for axis in (0..2).filter(|&axis| periodic[axis]) {
            for k in 1..ring.len() {
                let previous = ring[k - 1][axis];
                ring[k][axis] += ((previous - ring[k][axis]) / TAU).round() * TAU;
            }
            if let Some(target) = targets[axis] {
                let turns = ((target - centre(&ring, axis)) / TAU).round() * TAU;
                ring.iter_mut().for_each(|point| point[axis] += turns);
            }
        }
        Ok(ring)
    };
    let targets = uv.map_or([None; 2], |ranges| ranges.map(|[a, b]| Some(a.midpoint(b))));
    // An explicit outer ring, else the bound enclosing the most area (IFC
    // lets a face omit its IfcFaceOuterBound). On a curved basis that area is
    // measured in the unwrapped parameter chart: a 3D projected area shrinks
    // towards the chord once a face wraps past half a turn. A loop wound once
    // round a periodic axis is an open line in the chart, with no area there,
    // so faces with such a loop keep the 3D ranking every other face uses.
    let explicit = bounds.iter().position(|(outer, _)| *outer);
    let index = match explicit {
        Some(index) => index,
        None => {
            let mut charts = Vec::with_capacity(bounds.len());
            for (_, ring) in &bounds {
                charts.push(project(ring.clone(), targets)?);
            }
            let wound = charts.iter().any(|chart| {
                (0..2).filter(|&axis| periodic[axis]).any(|axis| match (chart.first(), chart.last()) {
                    (Some(first), Some(last)) => (last[axis] - first[axis]).abs() > PI,
                    _ => false,
                })
            });
            let areas: Vec<f64> = charts
                .iter()
                .map(|chart| signed_area_by(chart.len(), |i| [chart[i][0], chart[i][1]]).abs())
                .collect();
            // The chart ranking is only trusted when every ring has a finite
            // area there; otherwise the face keeps the 3D ranking.
            let best = if wound || areas.iter().any(|area| !area.is_finite()) {
                largest_ring(bounds.iter().map(|(_, ring)| ring.as_slice()))
            } else {
                areas
                    .iter()
                    .enumerate()
                    .max_by(|(a, area_a), (b, area_b)| {
                        area_a.total_cmp(area_b).then_with(|| compare_ring_key(&bounds[*a].1, &bounds[*b].1))
                    })
                    .map(|(index, _)| index)
            };
            match best {
                Some(index) => index,
                None => return Ok(None),
            }
        }
    };
    let (_, outer) = bounds.remove(index);
    let outer = project(outer, targets)?;
    let hole_targets = if uv.is_some() {
        targets
    } else {
        [0, 1].map(|axis| Some(centre(&outer, axis)))
    };
    let holes = bounds
        .into_iter()
        .map(|(_, ring)| project(ring, hole_targets))
        .collect::<Result<_>>()?;
    Ok(Some(BoundedPatch {
        basis,
        outer,
        holes,
        reversed: false,
        quality,
        rtc,
    }))
}

impl BoundedPatch {
    /// The sheet along the basis normal, Su x Sv, whichever way its loops
    /// run, then turned when `reversed`. A loop that runs once round a
    /// parameter rectangle is sampled on the basis grid, as a rectangular
    /// trim is, however finely the loop itself is divided.
    pub(super) fn evaluate(mut self) -> Result<(Vec<f32>, Vec<u32>)> {
        orient(&mut self.outer, true);
        for hole in &mut self.holes {
            orient(hole, false);
        }
        let reversed = self.reversed;
        let (positions, mut indices) = match rectangle_extent(&self.outer) {
            Some(uv) if self.holes.is_empty() => Rectangle {
                uv,
                basis: self.basis,
                quality: self.quality,
                rtc: self.rtc,
            }
            .evaluate()?,
            _ => self.triangulate()?,
        };
        if reversed {
            for triangle in indices.chunks_exact_mut(3) {
                triangle.swap(1, 2);
            }
        }
        Ok((positions, indices))
    }

    fn triangulate(self) -> Result<(Vec<f32>, Vec<u32>)> {
        let indices = triangulate_planar_face(&self.outer, &self.holes)?;
        let mut uv = self.outer;
        uv.extend(self.holes.into_iter().flatten());
        let indices = super::uv_refine::refine(&self.basis, self.quality, &mut uv, indices);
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

/// The middle of `ring`'s extent along `axis`.
fn centre(ring: &[Point3<f64>], axis: usize) -> f64 {
    let (low, high) = ring.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), p| {
        (low.min(p[axis]), high.max(p[axis]))
    });
    low.midpoint(high)
}

fn signed_area(ring: &[Point3<f64>]) -> f64 {
    crate::math::v2::signed_area_by(ring.len(), |i| [ring[i].x, ring[i].y])
}

/// Runs `ring` counter-clockwise in the parameters when `ccw`, else clockwise.
fn orient(ring: &mut [Point3<f64>], ccw: bool) {
    let area = signed_area(ring);
    if area != 0.0 && (area > 0.0) != ccw {
        ring.reverse();
    }
}

/// The parameter rectangle `ring` runs once round, every edge along one of
/// its sides.
fn rectangle_extent(ring: &[Point3<f64>]) -> Option<[Range; 2]> {
    let extent = |axis: usize| {
        ring.iter()
            .fold([f64::INFINITY, f64::NEG_INFINITY], |[low, high], p| {
                [low.min(p[axis]), high.max(p[axis])]
            })
    };
    let uv = [extent(0), extent(1)];
    let size = uv.map(|[low, high]| high - low);
    if !size.iter().all(|size| size.is_finite() && *size > 0.0) {
        return None;
    }
    let on_side = |p: &Point3<f64>, q: &Point3<f64>| {
        (0..2).any(|axis| {
            let tolerance = size[axis] * SURFACE_RECTANGLE_REL;
            uv[axis].iter().any(|side| {
                (p[axis] - side).abs() <= tolerance && (q[axis] - side).abs() <= tolerance
            })
        })
    };
    let mut edges = ring.iter().zip(ring.iter().cycle().skip(1));
    let full = size[0] * size[1] * (1.0 - 4.0 * SURFACE_RECTANGLE_REL);
    (edges.all(|(p, q)| on_side(p, q)) && signed_area(ring).abs() >= full).then_some(uv)
}
