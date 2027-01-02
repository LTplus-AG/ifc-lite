// SPDX-License-Identifier: MPL-2.0
//! Unit resolution and physical-value comparison for authored quantities.

use ifc_lite_processing::data_model::quantity::QuantityKind;
use ifc_lite_core::{EntityDecoder, ProjectUnits, ResolvedUnit, resolve_unit_by_ref};

use super::{AuthoredQuantity, QuantityUnit};

pub(super) fn express_kind(kind: &str) -> Option<&'static str> {
    QuantityKind::parse(kind).map(QuantityKind::ifc_entity)
}

fn quantity_measure(kind: &str) -> Option<(&'static str, &'static str)> {
    match kind {
        "IfcQuantityLength" => Some(("IfcLengthMeasure", "LENGTHUNIT")),
        "IfcQuantityArea" => Some(("IfcAreaMeasure", "AREAUNIT")),
        "IfcQuantityVolume" => Some(("IfcVolumeMeasure", "VOLUMEUNIT")),
        "IfcQuantityWeight" => Some(("IfcMassMeasure", "MASSUNIT")),
        "IfcQuantityTime" => Some(("IfcTimeMeasure", "TIMEUNIT")),
        _ => None,
    }
}

fn display_unit(unit: ResolvedUnit, source: &'static str, unit_id: Option<u32>,
    unit_type: Option<String>) -> QuantityUnit {
    QuantityUnit { symbol: unit.symbol, si_scale: unit.si_scale, source, unit_id, UnitType: unit_type }
}

pub(super) fn resolve_quantity_unit(
    decoder: &mut EntityDecoder, project_units: &ProjectUnits, kind: &str,
    unit_id: Option<u32>, invalid_unit_ref: bool,
) -> (Option<QuantityUnit>, Option<String>) {
    if invalid_unit_ref {
        return (None, Some("Unit is not an entity reference".into()));
    }
    if let Some(unit_id) = unit_id {
        return match (quantity_measure(kind), resolve_unit_by_ref(decoder, unit_id)) {
            (None, Some((unit_type, resolved, false)))
                if matches!(kind, "IfcQuantityCount" | "IfcQuantityNumber") =>
                    (Some(display_unit(resolved, "explicit", Some(unit_id), unit_type)), None),
            (Some((_, expected)), Some((Some(actual), resolved, false))) if actual == expected =>
                (Some(display_unit(resolved, "explicit", Some(unit_id), Some(actual))), None),
            _ => (None, Some(format!("unsupported or dimensionally mismatched Unit #{unit_id}"))),
        };
    }
    if matches!(kind, "IfcQuantityCount" | "IfcQuantityNumber") {
        return (Some(QuantityUnit { symbol: "1".into(), si_scale: 1.0,
            source: "dimensionless", unit_id: None, UnitType: None }), None);
    }
    if let Some((measure, unit_type)) = quantity_measure(kind) {
        return match project_units.unit_for_measure(measure) {
            Some(resolved) => {
                let derived_from_length = matches!(unit_type, "AREAUNIT" | "VOLUMEUNIT")
                    && project_units.resolved_for_unit_type("LENGTHUNIT").is_some();
                let source = if project_units.resolved_for_unit_type(unit_type).is_some()
                    || derived_from_length
                {
                    "project"
                } else {
                    "si_default"
                };
                (Some(display_unit(resolved, source, None, Some(unit_type.into()))), None)
            }
            None => (None, Some(format!("unresolved project unit for {kind}"))),
        };
    }
    (None, Some(format!("unsupported quantity kind {kind}")))
}

pub(super) fn same_physical_value(a: &AuthoredQuantity, b: &AuthoredQuantity) -> bool {
    if a.kind != b.kind { return false; }
    let (Some(a_unit), Some(b_unit)) = (&a.unit, &b.unit) else { return false; };
    if matches!(a.kind, "IfcQuantityCount" | "IfcQuantityNumber") {
        // The shared resolver exposes UnitType but does not certify a named
        // unit's dimensional exponents. Only the same source unit entity proves
        // equivalence for these leaf types, whose explicit unit is unrestricted.
        let same_dimension = match (a_unit.source, b_unit.source) {
            ("dimensionless", "dimensionless") => true,
            ("explicit", "explicit") =>
                a_unit.unit_id.is_some() && a_unit.unit_id == b_unit.unit_id,
            _ => false,
        };
        if !same_dimension { return false; }
    }
    let a_si = a.value * a_unit.si_scale;
    let b_si = b.value * b_unit.si_scale;
    a_si.is_finite() && b_si.is_finite() &&
        (a_si - b_si).abs() <= 1e-12 + 1e-9 * a_si.abs().max(b_si.abs())
}

#[cfg(test)]
mod tests {
    use super::*;

    const MM_ONLY: &str = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('0Proj00000000000000001',$,$,$,$,$,$,$,#2);\n#2=IFCUNITASSIGNMENT((#3));\n#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\nENDSEC;\nEND-ISO-10303-21;\n";
    const NO_UNITS: &str = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('0Proj00000000000000001',$,$,$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;\n";

    #[test]
    fn omitted_area_and_volume_following_length_report_project_source() {
        let mut decoder = EntityDecoder::new(MM_ONLY.as_bytes());
        let units = ProjectUnits::resolve_file(&mut decoder);

        let (area, area_err) = resolve_quantity_unit(&mut decoder, &units, "IfcQuantityArea", None, false);
        assert_eq!(area_err, None);
        let area = area.expect("mm-only area unit resolves");
        assert_eq!(area.symbol, "mm²");
        assert!((area.si_scale - 1e-6).abs() < 1e-18);
        assert_eq!(area.source, "project");

        let (vol, vol_err) = resolve_quantity_unit(&mut decoder, &units, "IfcQuantityVolume", None, false);
        assert_eq!(vol_err, None);
        let vol = vol.expect("mm-only volume unit resolves");
        assert_eq!(vol.symbol, "mm³");
        assert!((vol.si_scale - 1e-9).abs() < 1e-21);
        assert_eq!(vol.source, "project");
    }

    #[test]
    fn omitted_area_and_volume_without_any_units_stay_si_default() {
        let mut decoder = EntityDecoder::new(NO_UNITS.as_bytes());
        let units = ProjectUnits::resolve_file(&mut decoder);

        let (area, area_err) = resolve_quantity_unit(&mut decoder, &units, "IfcQuantityArea", None, false);
        assert_eq!(area_err, None);
        let area = area.expect("unitless area unit resolves");
        assert_eq!(area.symbol, "m²");
        assert!((area.si_scale - 1.0).abs() < 1e-12);
        assert_eq!(area.source, "si_default");

        let (vol, vol_err) = resolve_quantity_unit(&mut decoder, &units, "IfcQuantityVolume", None, false);
        assert_eq!(vol_err, None);
        let vol = vol.expect("unitless volume unit resolves");
        assert_eq!(vol.symbol, "m³");
        assert!((vol.si_scale - 1.0).abs() < 1e-12);
        assert_eq!(vol.source, "si_default");
    }
}
