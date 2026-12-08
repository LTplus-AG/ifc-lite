// SPDX-License-Identifier: MPL-2.0
//! Exporter compatibility rules for a swept solid's `StartParam 0., EndParam
//! 1.` on an `IfcPolyline` directrix. IFC parametrises a polyline by one unit
//! per edge, so that range is its first edge, but some exporters mean the whole
//! polyline. Each rule below says when it applies; every other range keeps
//! the standard reading.
use crate::profiles::directrix::CurveMeasure;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

/// `0., 1.` on an `IfcPolyline`.
fn is_unit_polyline_range(directrix: &IfcType, start: Option<f64>, end: Option<f64>) -> bool {
    *directrix == IfcType::IfcPolyline && start == Some(0.0) && end == Some(1.0)
}

/// #7983: Allplan emits 0..1 for the entire bounded polyline of a swept disk.
/// Limited to an Allplan owning application on the project's OwnerHistory.
pub(crate) fn effective_range(
    directrix: IfcType,
    start: Option<f64>,
    end: Option<f64>,
    decoder: &mut EntityDecoder,
) -> (Option<f64>, Option<f64>) {
    if is_unit_polyline_range(&directrix, start, end)
        && owning_application_is_allplan(decoder).unwrap_or(false)
    {
        (None, None)
    } else {
        (start, end)
    }
}

/// #12767: the `StartParam` / `EndParam` of an `IfcSurfaceCurveSweptAreaSolid`
/// or `IfcFixedReferenceSweptAreaSolid`, `None` for a directrix end. BlenderBIM
/// (IfcOpenShell 0.7) and the NIST CIS/2 translator write 0..1 for a whole
/// polyline of several edges; IfcOpenShell ignores both slots on these solids.
/// No exporter found writes it for the first edge, so unlike the Allplan rule
/// this one needs no provenance. A one-edge polyline already spans [0, 1].
pub(crate) fn surface_curve_range(
    entity: &DecodedEntity,
    directrix: &DecodedEntity,
) -> (Option<CurveMeasure>, Option<CurveMeasure>) {
    let start = CurveMeasure::read(entity, slot::IfcDirectrixCurveSweptAreaSolid::START_PARAM);
    let end = CurveMeasure::read(entity, slot::IfcDirectrixCurveSweptAreaSolid::END_PARAM);
    let parameter = |m: Option<CurveMeasure>| match m {
        Some(CurveMeasure::Parameter(v)) => Some(v),
        _ => None,
    };
    if is_unit_polyline_range(&directrix.ifc_type, parameter(start), parameter(end))
        && directrix
            .ref_list_at(slot::IfcPolyline::POINTS)
            .is_some_and(|points| points.len() > 2)
    {
        (None, None)
    } else {
        (start, end)
    }
}

/// Missing/unreadable optional provenance cannot establish the compatibility
/// rule: retain standard trimming in that case. This is a fixed three-hop
/// lookup through decoder-cached entities, never a per-solid source scan.
fn owning_application_is_allplan(decoder: &mut EntityDecoder) -> Option<bool> {
    let project_id = decoder.project_id()?;
    let project = decoder.decode_by_id(project_id).ok()?;
    let history = decoder
        .decode_by_id(project.ref_at(slot::IfcProject::OWNER_HISTORY)?)
        .ok()?;
    if history.ifc_type != IfcType::IfcOwnerHistory {
        return None;
    }
    let application = decoder
        .decode_by_id(history.ref_at(slot::IfcOwnerHistory::OWNING_APPLICATION)?)
        .ok()?;
    if application.ifc_type != IfcType::IfcApplication {
        return None;
    }
    Some(
        [
            slot::IfcApplication::APPLICATION_FULL_NAME,
            slot::IfcApplication::APPLICATION_IDENTIFIER,
        ]
        .into_iter()
        .any(|slot| {
            application
                .string_at(slot)
                .is_some_and(|name| name.eq_ignore_ascii_case("Allplan"))
        }),
    )
}
