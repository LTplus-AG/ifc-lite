// SPDX-License-Identifier: MPL-2.0
//! The swept range of an `IfcSurfaceCurveSweptAreaSolid` /
//! `IfcFixedReferenceSweptAreaSolid`: `StartParam` / `EndParam` (slots 3, 4).
use crate::profiles::directrix::CurveMeasure;
use ifc_lite_core::{slot, DecodedEntity, IfcType};

/// The range to sweep, `None` for an end of the directrix.
///
/// IFC says these "are not normalized by default, they depend upon the
/// parameterization of the curve": an `IfcPolyline` of N points runs over
/// `[0, N-1]`, one unit per segment. One exception (#12767): a range of
/// exactly `0.` to `1.` on a polyline of more than one segment is the whole
/// directrix. BlenderBIM (IfcOpenShell 0.7) writes that range on every
/// surface-curve sweep, and ISSUE_171's closed parapet and footing outlines
/// otherwise sweep their first side only. IfcOpenShell 0.8 ignores both
/// slots on these solids. A one-segment polyline already spans `[0, 1]`, and
/// every other range keeps the standard reading. `IfcSweptDiskSolid` keeps it
/// too: Revit and Tekla write its range in the curve's own parameter (#5566).
pub(super) fn sweep_range(
    entity: &DecodedEntity, directrix: &DecodedEntity,
) -> (Option<CurveMeasure>, Option<CurveMeasure>) {
    let start = CurveMeasure::read(entity, slot::IfcDirectrixCurveSweptAreaSolid::START_PARAM);
    let end = CurveMeasure::read(entity, slot::IfcDirectrixCurveSweptAreaSolid::END_PARAM);
    let unit_range =
        start == Some(CurveMeasure::Parameter(0.0)) && end == Some(CurveMeasure::Parameter(1.0));
    let multi_segment_polyline = directrix.ifc_type == IfcType::IfcPolyline
        && directrix.ref_list_at(slot::IfcPolyline::POINTS).is_some_and(|points| points.len() > 2);
    if unit_range && multi_segment_polyline {
        (None, None)
    } else {
        (start, end)
    }
}
