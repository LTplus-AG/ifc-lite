// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Refuse sparse/omitted composite segments before the permissive renderer sampler.
use crate::curve_segment::placement::SegmentPlacement;
use crate::{Error, Result};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use rustc_hash::FxHashSet;

pub(super) fn validate_composite(curve: &DecodedEntity, decoder: &mut EntityDecoder) -> Result<()> {
    validate_composite_with_budget(curve, decoder, 100_000)
}

pub(super) fn validate_composite_with_budget(
    curve: &DecodedEntity, decoder: &mut EntityDecoder, max_work: usize,
) -> Result<()> {
    let _budget = crate::curve_segment::budget::scope();
    let mut stack = vec![(curve.id, false, false)];
    let mut visited = FxHashSet::default();
    let mut work = 1usize;
    charge_references(&mut work, 0, max_work)?;
    while let Some((id, segment_required, vertical)) = stack.pop() {
        // Validation depends on the segment plane as well as its ID; geometry accumulation remains canonical.
        let item = decoder.decode_by_id(id)?;
        if segment_required && !matches!(item.ifc_type,
            IfcType::IfcCurveSegment | IfcType::IfcCompositeCurveSegment) {
            return Err(Error::geometry_fmt(format_args!("Unsupported composite segment {}", item.ifc_type)));
        }
        if !visited.insert((id, vertical)) { continue; }
        match item.ifc_type {
            IfcType::IfcGradientCurve | IfcType::IfcCompositeCurve => {
                // Keep all members for validation. A typed reference list
                // would silently drop malformed entries.
                let refs = item
                    .attr(slot::IfcCompositeCurve::SEGMENTS)
                    .and_then(|v| v.as_list())
                    .ok_or_else(|| Error::geometry("Composite/gradient curve missing Segments"))?;
                // Charge before enqueue, including repeated references. This
                // bounds both validation work and the pending stack's breadth.
                charge_references(&mut work, refs.len(), max_work)?;
                let gradient = item.ifc_type == IfcType::IfcGradientCurve;
                for attr in refs {
                    stack.push((attr.as_entity_ref()
                        .ok_or_else(|| Error::geometry("Curve segment must be a reference"))?, true, gradient));
                }
                if gradient {
                    charge_references(&mut work, 1, max_work)?;
                    stack.push((item.ref_at(slot::IfcGradientCurve::BASE_CURVE)
                        .ok_or_else(|| Error::geometry("GradientCurve missing BaseCurve"))?, false, false));
                }
            }
            IfcType::IfcCurveSegment => {
                validate_segment_placement(&item, decoder)?;
                if item.real_at(slot::IfcCurveSegment::SEGMENT_START)
                    .is_none_or(|v| !v.is_finite())
                    || item.real_at(slot::IfcCurveSegment::SEGMENT_LENGTH)
                        .is_none_or(|v| !v.is_finite())
                {
                    return Err(Error::geometry_fmt(format_args!("CurveSegment #{} missing finite start/length", id)));
                }
                let points = crate::curve_segment::sample_in_plane(&item, decoder, vertical)
                    .transpose()?
                    .ok_or_else(|| Error::geometry_fmt(format_args!("CurveSegment #{} is unsupported or incomplete; sparse fallback refused", id)))?;
                if points.len() < 2 || points.iter().any(|p| !p.iter().all(|v| v.is_finite())) {
                    return Err(Error::geometry_fmt(format_args!("Invalid sampled CurveSegment #{}", id)));
                }
            }
            IfcType::IfcCompositeCurveSegment | IfcType::IfcTrimmedCurve => {
                charge_references(&mut work, 1, max_work)?;
                let parent = if item.ifc_type == IfcType::IfcTrimmedCurve {
                    slot::IfcTrimmedCurve::BASIS_CURVE
                } else {
                    slot::IfcCompositeCurveSegment::PARENT_CURVE
                };
                stack.push((item.ref_at(parent)
                    .ok_or_else(|| Error::geometry("Curve segment missing parent/basis curve"))?, false, false));
            }
            IfcType::IfcPolyline => { crate::AlignmentCurve::parse_for_sampling(&item, decoder)?; }
            _ => {}
        }
    }
    Ok(())
}

fn charge_references(work: &mut usize, additional: usize, max_work: usize) -> Result<()> {
    if additional > max_work.saturating_sub(*work) || *work > max_work {
        return Err(Error::geometry("Alignment validation exceeded curve-reference work budget"));
    }
    *work += additional;
    Ok(())
}

/// Validate references the planar canonical evaluator would otherwise default.
pub(super) fn validate_segment_placement(
    segment: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<()> {
    // The gradient walk can supply a composite segment here. Keep the
    // missing-placement diagnostic even for that unexpected record type.
    let entity = decoder.decode_by_id(
        segment
            .ref_at(slot::IfcCurveSegment::PLACEMENT.index())
            .ok_or_else(|| Error::geometry("CurveSegment missing Placement"))?,
    )?;
    let placement = SegmentPlacement::read(&entity)
        .ok_or_else(|| Error::geometry("CurveSegment Placement must be an axis placement"))?;
    let dimension = placement.dimension;
    let location = decoder.decode_by_id(
        placement.location()
            .ok_or_else(|| Error::geometry("CurveSegment placement missing Location"))?,
    )?;
    validate_primitive(&location, IfcType::IfcCartesianPoint, dimension)?;
    if let Some(attr) = placement.ref_direction().filter(|a| !a.is_null()) {
        let direction = decoder.decode_by_id(
            attr.as_entity_ref()
                .ok_or_else(|| Error::geometry("Curve direction must be a reference"))?,
        )?;
        let ratios = validate_primitive(&direction, IfcType::IfcDirection, dimension)?;
        if ratios[0].hypot(ratios[1]) <= 1e-12 || (dimension == 3 && ratios[2].abs() > 1e-12) {
            return Err(Error::geometry(
                "Curve segment direction must be a nondegenerate horizontal direction",
            ));
        }
    }
    if let Some(attr) = placement.axis.filter(|a| !a.is_null()) {
        let direction = decoder.decode_by_id(
            attr.as_entity_ref()
                .ok_or_else(|| Error::geometry("Curve Axis must be a reference"))?,
        )?;
        let ratios = validate_primitive(&direction, IfcType::IfcDirection, 3)?;
        if ratios[0].abs() > 1e-12 || ratios[1].abs() > 1e-12 || ratios[2] <= 0. {
            return Err(Error::geometry(
                "Tilted curve-segment placement is unsupported by the planar evaluator",
            ));
        }
    }
    Ok(())
}

fn validate_primitive(
    entity: &DecodedEntity,
    expected: IfcType,
    dimension: usize,
) -> Result<Vec<f64>> {
    if entity.ifc_type != expected {
        return Err(Error::geometry_fmt(format_args!(
            "Expected {expected}, got {}",
            entity.ifc_type
        )));
    }
    let values = entity
        .list_at(if expected == IfcType::IfcDirection {
            slot::IfcDirection::DIRECTION_RATIOS
        } else {
            slot::IfcCartesianPoint::COORDINATES
        })
        .ok_or_else(|| Error::geometry("Missing curve placement coordinates/ratios"))?;
    if values.len() != dimension {
        return Err(Error::geometry("Curve placement dimensionality mismatch"));
    }
    values
        .iter()
        .map(|v| {
            v.as_float()
                .filter(|v| v.is_finite())
                .ok_or_else(|| Error::geometry("Invalid curve placement coordinate/ratio"))
        })
        .collect()
}
