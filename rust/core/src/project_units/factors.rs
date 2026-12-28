// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{measure_unit, resolve_unit_by_ref_walk, wire, MeasureUnit, UnitUse, UnitWalk};
use crate::{slot, AttributeValue, EntityDecoder};

/// The SI scale of an `IFCCONVERSIONBASEDUNIT.ConversionFactor`
/// (`IFCMEASUREWITHUNIT`): the value component expressed in its `UnitComponent`,
/// which per `IfcMeasureWithUnit` is any `IfcUnit` — a (possibly prefixed)
/// `IfcSIUnit`, an `IfcDerivedUnit`, or *another* `IfcConversionBasedUnit`
/// (a real-world chain, e.g. YARD defined as 3 FOOT where FOOT is itself
/// conversion-based). Resolving through the shared dispatcher folds in every
/// case uniformly instead of silently treating a non-SI component as scale 1.0.
pub(super) fn conversion_factor_scale(
    decoder: &mut EntityDecoder,
    measure_ref: u32,
    walk: &mut UnitWalk,
    expected_kind: Option<&str>,
) -> Option<f64> {
    if !walk.charge() {
        return None;
    }
    let measure = decoder.decode_by_id(measure_ref).ok()?;
    if measure.ifc_type.as_str() != "IFCMEASUREWITHUNIT" {
        return None;
    }
    // [0]=ValueComponent, [1]=UnitComponent
    let component_value = measure.attr(slot::IfcMeasureWithUnit::VALUE_COMPONENT)?;
    if walk.wire && value_kind(component_value).zip(expected_kind).is_some_and(|(kind, expected)| {
        wire::kinds_conflict(kind, expected)
    }) {
        return None;
    }
    let value = component_value.as_float()?;
    if !(value.is_finite() && value > 0.0) {
        return None;
    }
    // An unresolved UnitComponent (#4690) or a product out of range (#14048) leaves the factor unknown.
    let (kind, component, monetary) =
        resolve_unit_by_ref_walk(
            decoder,
            measure.ref_at(slot::IfcMeasureWithUnit::UNIT_COMPONENT)?,
            walk,
            UnitUse::Measure,
        )?;
    if walk.wire {
        let actual = kind.as_deref().or(monetary.then_some("MONETARYUNIT"));
        if actual.is_none_or(|actual| {
            actual == "USERDEFINED" || expected_kind.is_some_and(|expected| wire::kinds_conflict(actual, expected))
        }) {
            return None;
        }
    }
    Some(value * component?.si_scale).filter(|scale| scale.is_finite() && *scale > 0.0)
}

fn value_kind(value: &AttributeValue) -> Option<&'static str> {
    let AttributeValue::Typed { name, .. } = value else { return None };
    match measure_unit(name)? {
        MeasureUnit::Typed { unit_type, .. } => Some(unit_type),
        MeasureUnit::Monetary => Some("MONETARYUNIT"),
        MeasureUnit::Dimensionless => None,
    }
}
