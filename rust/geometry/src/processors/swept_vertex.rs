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
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcType};
use nalgebra::{Matrix4, Point3, Vector3};
use rustc_hash::FxHashSet;

/// Profile and curve references followed to the first point: composites of
/// composites and trims of trims. A longer chain, or a cycle, has no answer.
const MAX_REFERENCE_STEPS: usize = 32;

/// A point of `item` (file units, the item's own frame): `Position` applied to
/// the first profile point, or the start of a disk's directrix. `None` for an
/// item that is not one of these solids or whose frame does not read.
pub(crate) fn first_vertex(item: &DecodedEntity, decoder: &mut EntityDecoder) -> Option<(f64, f64, f64)> {
    let point = match item.ifc_type {
        IfcType::IfcExtrudedAreaSolid
        | IfcType::IfcExtrudedAreaSolidTapered
        | IfcType::IfcRevolvedAreaSolid => {
            let frame = position(item, slot::IfcSweptAreaSolid::POSITION.index(), decoder)?;
            let start = item
                .get_ref(slot::IfcSweptAreaSolid::SWEPT_AREA.index())
                .and_then(|id| profile_point(id, decoder))
                .unwrap_or_else(Point3::origin);
            frame.transform_point(&start)
        }
        IfcType::IfcSweptDiskSolid => {
            curve_point(item.get_ref(slot::IfcSweptDiskSolid::DIRECTRIX.index())?, decoder)?
        }
        IfcType::IfcBlock | IfcType::IfcSphere => {
            position(item, slot::IfcCsgPrimitive3D::POSITION.index(), decoder)?.transform_point(&Point3::origin())
        }
        _ => return None,
    };
    Some((point.x, point.y, point.z))
}

/// Whether [`boolean_base`] has a chain to follow from this item.
pub(crate) fn is_boolean(kind: &IfcType) -> bool {
    matches!(kind, IfcType::IfcBooleanResult | IfcType::IfcBooleanClippingResult | IfcType::IfcCsgSolid)
}

/// The solid a boolean or `IfcCsgSolid` starts from: down the FirstOperand and
/// tree-root references to the first other item. `None` for a cyclic or
/// broken chain.
pub(crate) fn boolean_base(item: &DecodedEntity, decoder: &mut EntityDecoder) -> Option<DecodedEntity> {
    let mut visited = FxHashSet::default();
    let mut current = item.clone();
    loop {
        if !visited.insert(current.id) {
            return None;
        }
        let next = match current.ifc_type {
            IfcType::IfcBooleanResult | IfcType::IfcBooleanClippingResult => slot::IfcBooleanResult::FIRST_OPERAND.index(),
            IfcType::IfcCsgSolid => slot::IfcCsgSolid::TREE_ROOT_EXPRESSION.index(),
            _ => return Some(current),
        };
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
    let location = point(placement.get_ref(slot::IfcPlacement::LOCATION.index())?, decoder)?;
    let mut direction = |index: usize| {
        let entity = decoder.decode_by_id(placement.get_ref(index)?).ok()?;
        EntityDecoder::direction3_of(&entity).map(Vector3::from)
    };
    let axis = direction(slot::IfcAxis2Placement3D::AXIS.index()).unwrap_or_else(Vector3::z);
    let reference = direction(slot::IfcAxis2Placement3D::REF_DIRECTION.index()).unwrap_or_else(Vector3::x);
    Some(build_axis2_matrix(location, axis, reference))
}

/// The first point of a profile in its plane (z = 0).
fn profile_point(id: u32, decoder: &mut EntityDecoder) -> Option<Point3<f64>> {
    let mut id = id;
    for _ in 0..MAX_REFERENCE_STEPS {
        let profile = decoder.decode_by_id(id).ok()?;
        match profile.ifc_type {
            IfcType::IfcArbitraryClosedProfileDef | IfcType::IfcArbitraryProfileDefWithVoids => {
                return curve_point(profile.get_ref(slot::IfcArbitraryClosedProfileDef::OUTER_CURVE.index())?, decoder);
            }
            IfcType::IfcCompositeProfileDef => id = first_ref(&profile, slot::IfcCompositeProfileDef::PROFILES.index())?,
            ref other if other.is_subtype_of(IfcType::IfcParameterizedProfileDef) => {
                return placement_location(profile.get_ref(slot::IfcParameterizedProfileDef::POSITION.index())?, decoder);
            }
            _ => return None,
        }
    }
    None
}

/// A point on, or for a conic at the centre of, the first piece of a curve.
fn curve_point(id: u32, decoder: &mut EntityDecoder) -> Option<Point3<f64>> {
    let mut id = id;
    for _ in 0..MAX_REFERENCE_STEPS {
        let curve = decoder.decode_by_id(id).ok()?;
        id = match curve.ifc_type {
            IfcType::IfcPolyline => return point(first_ref(&curve, slot::IfcPolyline::POINTS.index())?, decoder),
            IfcType::IfcIndexedPolyCurve => {
                let list = decoder.decode_by_id(curve.get_ref(slot::IfcIndexedPolyCurve::POINTS.index())?).ok()?;
                let first = list.get_list(slot::IfcCartesianPointList2D::COORD_LIST.index())?.first()?.as_list()?;
                let at = |k: usize| first.get(k).and_then(AttributeValue::as_float);
                return Some(Point3::new(at(0)?, at(1)?, at(2).unwrap_or(0.0)));
            }
            IfcType::IfcBSplineCurveWithKnots | IfcType::IfcRationalBSplineCurveWithKnots => {
                return point(first_ref(&curve, slot::IfcBSplineCurve::CONTROL_POINTS_LIST.index())?, decoder);
            }
            IfcType::IfcLine => return point(curve.get_ref(slot::IfcLine::PNT.index())?, decoder),
            IfcType::IfcCircle | IfcType::IfcEllipse => {
                return placement_location(curve.get_ref(slot::IfcConic::POSITION.index())?, decoder);
            }
            IfcType::IfcTrimmedCurve => curve.get_ref(slot::IfcTrimmedCurve::BASIS_CURVE.index())?,
            IfcType::IfcCompositeCurve => {
                let segment = first_ref(&curve, slot::IfcCompositeCurve::SEGMENTS.index())?;
                let segment = decoder.decode_by_id(segment).ok()?;
                if segment.ifc_type != IfcType::IfcCompositeCurveSegment {
                    return None;
                }
                segment.get_ref(slot::IfcCompositeCurveSegment::PARENT_CURVE.index())?
            }
            _ => return None,
        };
    }
    None
}

fn first_ref(entity: &DecodedEntity, index: usize) -> Option<u32> {
    entity.get_list(index)?.first()?.as_entity_ref()
}

fn placement_location(id: u32, decoder: &mut EntityDecoder) -> Option<Point3<f64>> {
    let placement = decoder.decode_by_id(id).ok()?;
    point(placement.get_ref(slot::IfcPlacement::LOCATION.index())?, decoder)
}

fn point(id: u32, decoder: &mut EntityDecoder) -> Option<Point3<f64>> {
    decoder.get_cartesian_point_fast(id).map(|(x, y, z)| Point3::new(x, y, z))
}

#[cfg(test)]
#[path = "swept_vertex_tests.rs"]
mod tests;
