// SPDX-License-Identifier: MPL-2.0
//! The units a model's project declares, as the merge compares them. Twin of
//! `packages/export/src/merged-declared-units.ts`.
//!
//! Not [`ifc_lite_core::ProjectUnits`]: that table reads an
//! `IfcContextDependentUnit` as undeclared, and does not say which unit it could
//! not resolve.

use std::{
    borrow::Cow,
    cell::RefCell,
    collections::{BTreeMap, HashSet},
};

use ifc_lite_core::{resolve_unit_by_ref, slot, DecodedEntity, EntityDecoder};

use super::guid::content_key::{content_key_normalized, MemberLookup};

const CURRENCY: &str = "MONETARYUNIT";

pub(super) struct DeclaredUnit {
    /// In SI, or NaN when the name is all there is to compare.
    pub(super) scale: f64,
    /// Uppercased; empty when the record has none. A derived unit without a
    /// readable scale goes by its content key.
    pub(super) name: String,
}

/// By `UnitType` token, and an `IfcMonetaryUnit` by [`CURRENCY`]. The first
/// declaration of a type counts.
pub(super) struct DeclaredUnits(BTreeMap<String, DeclaredUnit>);

impl DeclaredUnits {
    pub(super) fn get(&self, unit_type: &str) -> Option<&DeclaredUnit> {
        self.0.get(unit_type)
    }

    pub(super) fn unit_types(&self) -> impl Iterator<Item = &str> {
        self.0.keys().map(String::as_str)
    }

    pub(super) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// The units of each project of the model: an already merged file can have
    /// several. The first is the one its length scale comes from.
    pub(super) fn read(content: &[u8]) -> Vec<Self> {
        Self::by_project(content).into_iter().map(|(_, units)| units).collect()
    }

    /// [`Self::read`] with the id of each project; `None` for a model without one.
    pub(super) fn by_project(content: &[u8]) -> Vec<(Option<u32>, Self)> {
        let mut decoder = EntityDecoder::new(content);
        let first = decoder.project_id();
        let mut projects: Vec<u32> = first.into_iter().collect();
        projects.extend(decoder.project_ids().into_iter().filter(|&id| first != Some(id)));
        if projects.is_empty() {
            return vec![(None, Self(BTreeMap::new()))];
        }
        projects.into_iter().map(|project| (Some(project), Self::of_project(&mut decoder, project))).collect()
    }

    fn of_project(decoder: &mut EntityDecoder, project: u32) -> Self {
        let mut declared = BTreeMap::new();
        for id in assigned_units(decoder, project).unwrap_or_default() {
            let Ok(unit) = decoder.decode_by_id(id) else { continue };
            let Some((unit_type, mut name, has_scale)) = identify(&unit) else { continue };
            let derived = unit.ifc_type.as_str() == "IFCDERIVEDUNIT";
            let resolved = if has_scale { resolve_unit_by_ref(decoder, id) } else { None };
            let resolved = resolved.filter(|_| parts_resolve(decoder, id));
            let scale = resolved.map_or(f64::NAN, |(_, unit, _)| unit.si_scale);
            let scale = if scale.is_finite() && scale > 0.0 { scale } else { f64::NAN };
            if derived && scale.is_nan() {
                name = content_key(decoder, id).unwrap_or_default();
            }
            declared.entry(unit_type).or_insert(DeclaredUnit { scale, name });
        }
        Self(declared)
    }
}

fn assigned_units(decoder: &mut EntityDecoder, project: u32) -> Option<Vec<u32>> {
    let assignment = decoder.decode_by_id(project).ok()?.ref_at(slot::IfcProject::UNITS_IN_CONTEXT)?;
    let assignment = decoder.decode_by_id(assignment).ok()?;
    if assignment.ifc_type.as_str() != "IFCUNITASSIGNMENT" {
        return None;
    }
    Some(assignment.attr(slot::IfcUnitAssignment::UNITS)?.as_list()?.iter().filter_map(|unit| unit.as_entity_ref()).collect())
}

/// Whether every unit this one's scale is made of resolves, also the ones a
/// conversion factor is given in. Core refuses a derived unit with an element it
/// cannot read, but it still sizes a length unit by its name when the unit's own
/// factor cannot be read. The merge compares only what the file states.
fn parts_resolve(decoder: &mut EntityDecoder, unit: u32) -> bool {
    let (mut pending, mut seen) = (vec![unit], HashSet::from([unit]));
    while let Some(id) = pending.pop() {
        let Some(parts) = resolve_unit_by_ref(decoder, id).and_then(|_| parts_of(decoder, id)) else { return false };
        pending.extend(parts.into_iter().filter(|&part| seen.insert(part)));
    }
    true
}

/// The units the scale of `unit` is made of, or none when a record on the way to
/// one cannot be read.
fn parts_of(decoder: &mut EntityDecoder, unit: u32) -> Option<Vec<u32>> {
    let unit = decoder.decode_by_id(unit).ok()?;
    match unit.ifc_type.as_str() {
        "IFCDERIVEDUNIT" => {
            let elements = unit.attr(slot::IfcDerivedUnit::ELEMENTS)?.as_list()?;
            elements
                .iter()
                .map(|element| decoder.decode_by_id(element.as_entity_ref()?).ok()?.ref_at(slot::IfcDerivedUnitElement::UNIT))
                .collect()
        }
        "IFCCONVERSIONBASEDUNIT" => {
            let factor = decoder.decode_by_id(unit.ref_at(slot::IfcConversionBasedUnit::CONVERSION_FACTOR)?).ok()?;
            Some(vec![factor.ref_at(slot::IfcMeasureWithUnit::UNIT_COMPONENT)?])
        }
        _ => Some(Vec::new()),
    }
}

/// The key the merge compares unit records by, from the source bytes.
fn content_key(decoder: &mut EntityDecoder, id: u32) -> Option<String> {
    let record = decoder.get_raw_bytes(id)?;
    let decoder = RefCell::new(decoder);
    content_key_normalized(record, &|member| {
        let bytes = decoder.borrow_mut().get_raw_bytes(member);
        bytes.map_or(MemberLookup::Missing, |bytes| MemberLookup::Found(Cow::Borrowed(bytes)))
    })
}

/// A unit's type and name, and whether its record can give a scale.
fn identify(unit: &DecodedEntity) -> Option<(String, String, bool)> {
    let ty = unit.ifc_type.as_str();
    let (unit_type, name, has_scale) = match ty {
        "IFCMONETARYUNIT" => {
            let currency = unit.attr(slot::IfcMonetaryUnit::CURRENCY).and_then(|c| c.as_string().or_else(|| c.as_enum()));
            (Some(CURRENCY), currency, false)
        }
        "IFCSIUNIT" => {
            let name = unit.enum_at(slot::IfcSIUnit::NAME);
            // Kelvin and degrees Celsius share a scale but not a zero.
            (unit.enum_at(slot::IfcNamedUnit::UNIT_TYPE), name, name != Some("DEGREE_CELSIUS"))
        }
        "IFCCONVERSIONBASEDUNIT" | "IFCCONVERSIONBASEDUNITWITHOFFSET" => (
            unit.enum_at(slot::IfcNamedUnit::UNIT_TYPE),
            unit.string_at(slot::IfcConversionBasedUnit::NAME),
            ty == "IFCCONVERSIONBASEDUNIT",
        ),
        "IFCCONTEXTDEPENDENTUNIT" => {
            (unit.enum_at(slot::IfcNamedUnit::UNIT_TYPE), unit.string_at(slot::IfcContextDependentUnit::NAME), false)
        }
        "IFCDERIVEDUNIT" => (unit.enum_at(slot::IfcDerivedUnit::UNIT_TYPE), None, true),
        _ => return None,
    };
    let token = |text: &str| text.trim().to_uppercase();
    Some((token(unit_type?), token(name.unwrap_or_default()), has_scale))
}
