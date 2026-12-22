// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Where a swept solid, a CSG primitive or a boolean of them sits: one point
//! of it, read in f64 without sampling a curve or meshing anything.
//!
//! The RTC vote and the f64 rebase probe need a magnitude, not a boundary, so
//! an analytic curve answers with its Position and a profile kind that is not
//! read here with the solid's own Position. Nothing here counts a refusal: the
//! solid's own lowering reads the same records and does.

use crate::placement::build_axis2_matrix;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use nalgebra::{Matrix4, Point3, Vector3};
use rustc_hash::FxHashSet;

/// References followed from a profile or curve to its first point: composites of
/// composites and trims of trims. A longer chain, or a cycle, has no answer.
const MAX_REFERENCE_STEPS: usize = 128;

/// A point of `item` (file units, the item's own frame): `Position` applied to
/// the first profile point, or the start of a disk's directrix. `None` for an
/// item that is not one of these solids or whose frame does not read.
pub(crate) fn first_vertex(item: &DecodedEntity, decoder: &mut EntityDecoder) -> Option<(f64, f64, f64)> {
    let (position_index, start) = match item.ifc_type {
        IfcType::IfcExtrudedAreaSolid
        | IfcType::IfcExtrudedAreaSolidTapered
        | IfcType::IfcRevolvedAreaSolid => {
            (slot::IfcSweptAreaSolid::POSITION.index(), item.get_ref(slot::IfcSweptAreaSolid::SWEPT_AREA.index()))
        }
        IfcType::IfcSweptDiskSolid => {
            return first_point(item.get_ref(slot::IfcSweptDiskSolid::DIRECTRIX.index())?, decoder);
        }
        IfcType::IfcBlock | IfcType::IfcSphere => (slot::IfcCsgPrimitive3D::POSITION.index(), None),
        _ => return None,
    };
    let frame = position(item, position_index, decoder)?;
    let (x, y, z) = start.and_then(|id| first_point(id, decoder)).unwrap_or_default();
    let point = frame.transform_point(&Point3::new(x, y, z));
    Some((point.x, point.y, point.z))
}

/// The solid a boolean or `IfcCsgSolid` starts from: down the FirstOperand and
/// tree-root references to the first other item. `None` for a cyclic or
/// broken chain.
pub(crate) fn boolean_base(item: &DecodedEntity, decoder: &mut EntityDecoder) -> Option<DecodedEntity> {
    let mut visited = FxHashSet::default();
    let mut current = item.clone();
    loop {
        let next = match current.ifc_type {
            IfcType::IfcBooleanResult | IfcType::IfcBooleanClippingResult => slot::IfcBooleanResult::FIRST_OPERAND.index(),
            IfcType::IfcCsgSolid => slot::IfcCsgSolid::TREE_ROOT_EXPRESSION.index(),
            _ => return Some(current),
        };
        if !visited.insert(current.id) {
            return None;
        }
        current = decoder.decode_by_id(current.get_ref(next)?).ok()?;
    }
}

/// An optional `IfcAxis2Placement3D` attribute as a frame; `$` is the identity.
fn position(item: &DecodedEntity, index: usize, decoder: &mut EntityDecoder) -> Option<Matrix4<f64>> {
    let placement = match item.get(index) {
        Some(attr) if !attr.is_null() => decoder.decode_by_id(attr.as_entity_ref()?).ok()?,
        _ => return Some(Matrix4::identity()),
    };
    if placement.ifc_type != IfcType::IfcAxis2Placement3D {
        return None;
    }
    // The point reader takes any record that lists numbers, an IfcDirection too.
    let mut numbers = |index: usize| {
        let (x, y, z) = decoder.get_cartesian_point_fast(placement.get_ref(index)?)?;
        Some(Vector3::new(x, y, z))
    };
    let location = numbers(slot::IfcPlacement::LOCATION.index())?;
    let axis = numbers(slot::IfcAxis2Placement3D::AXIS.index()).unwrap_or_else(Vector3::z);
    let reference = numbers(slot::IfcAxis2Placement3D::REF_DIRECTION.index()).unwrap_or_else(Vector3::x);
    Some(build_axis2_matrix(location.into(), axis, reference))
}

/// The first point of a profile (z = 0) or curve, or the centre of a conic or a
/// parameterized profile, from the first member of every composite.
fn first_point(mut id: u32, decoder: &mut EntityDecoder) -> Option<(f64, f64, f64)> {
    for _ in 0..MAX_REFERENCE_STEPS {
        let entity = decoder.decode_by_id(id).ok()?;
        let first_ref = |index: usize| entity.get_list(index)?.first()?.as_entity_ref();
        id = match entity.ifc_type {
            // These end at a point.
            IfcType::IfcPolyline => {
                return decoder.get_cartesian_point_fast(first_ref(slot::IfcPolyline::POINTS.index())?);
            }
            IfcType::IfcBSplineCurveWithKnots | IfcType::IfcRationalBSplineCurveWithKnots => {
                return decoder.get_cartesian_point_fast(first_ref(slot::IfcBSplineCurve::CONTROL_POINTS_LIST.index())?);
            }
            IfcType::IfcLine => return decoder.get_cartesian_point_fast(entity.get_ref(slot::IfcLine::PNT.index())?),
            IfcType::IfcAxis2Placement2D | IfcType::IfcAxis2Placement3D => {
                return decoder.get_cartesian_point_fast(entity.get_ref(slot::IfcPlacement::LOCATION.index())?);
            }
            IfcType::IfcCartesianPointList2D | IfcType::IfcCartesianPointList3D => {
                let first = entity.get_list(slot::IfcCartesianPointList2D::COORD_LIST.index())?.first()?.as_list()?;
                let at = |k: usize| first.get(k)?.as_float();
                // Two numbers lie at z = 0. Anything but two or three numbers is no point.
                let z = match first.len() {
                    2 => 0.0,
                    3 => at(2)?,
                    _ => return None,
                };
                return Some((at(0)?, at(1)?, z));
            }
            // These name the record that does.
            IfcType::IfcArbitraryClosedProfileDef | IfcType::IfcArbitraryProfileDefWithVoids => {
                entity.get_ref(slot::IfcArbitraryClosedProfileDef::OUTER_CURVE.index())?
            }
            IfcType::IfcCompositeProfileDef => first_ref(slot::IfcCompositeProfileDef::PROFILES.index())?,
            IfcType::IfcIndexedPolyCurve => entity.get_ref(slot::IfcIndexedPolyCurve::POINTS.index())?,
            IfcType::IfcCircle | IfcType::IfcEllipse => entity.get_ref(slot::IfcConic::POSITION.index())?,
            IfcType::IfcTrimmedCurve => entity.get_ref(slot::IfcTrimmedCurve::BASIS_CURVE.index())?,
            IfcType::IfcCompositeCurve => first_ref(slot::IfcCompositeCurve::SEGMENTS.index())?,
            IfcType::IfcCompositeCurveSegment => entity.get_ref(slot::IfcCompositeCurveSegment::PARENT_CURVE.index())?,
            ref other if other.is_subtype_of(IfcType::IfcParameterizedProfileDef) => {
                entity.get_ref(slot::IfcParameterizedProfileDef::POSITION.index())?
            }
            _ => return None,
        };
    }
    None
}

#[cfg(test)]
#[path = "swept_vertex_tests.rs"]
mod tests;
