// SPDX-License-Identifier: MPL-2.0
//! Effective units for legacy georeferencing property sets (#14603).

use ifc_lite_core::slot;
use ifc_lite_processing::project_units::ProjectOwners;

use super::extract::extract_entity;
use super::georef::UNPLANNED_REFUSAL;
use super::georef_set_members::final_line;
use super::jsval::JsVal;
use super::pass::Pass;
use super::values::Unwritable;

const UNREADABLE_UNIT: &str = "Cannot edit the file's IfcMapConversion: it belongs to an IfcProject whose length unit cannot be read, so the edit would be in an unknown unit. Correct the IfcUnitAssignment of that project, or replace the georeference. Nothing was written.";

// Match the TypeScript reader's one-part-per-billion relative tolerance.
const UNIT_RELATIVE_TOLERANCE: f64 = 1e-9;

pub(super) struct LengthUnit {
    /// The label readers take for exactly this unit, if one is available.
    pub(super) label: Option<String>,
    pub(super) metres: f64,
}

fn record(pass: &Pass<'_, '_>, id: u32) -> Option<(String, Vec<JsVal>)> {
    let line = final_line(pass, id).ok()??;
    extract_entity(&line).map(|(_, ty, attrs)| (ty, attrs))
}

fn token(value: Option<&JsVal>) -> String {
    value.and_then(JsVal::as_str).map(|s| s.replace('.', "").to_uppercase()).unwrap_or_default()
}

fn si_unit(ty: &str, attrs: &[JsVal]) -> Option<LengthUnit> {
    if ty != "IFCSIUNIT"
        || token(attrs.get(slot::IfcNamedUnit::UNIT_TYPE.index())) != "LENGTHUNIT"
        || token(attrs.get(slot::IfcSIUnit::NAME.index())) != "METRE"
    {
        return None;
    }
    let label = format!("{}METRE", token(attrs.get(slot::IfcSIUnit::PREFIX.index())));
    let metres = ifc_lite_core::infer_map_unit_scale(&label)?;
    Some(LengthUnit { label: Some(label), metres })
}

/// Length of the record that will be written, including authored and changed units.
pub(super) fn length_unit(pass: &Pass<'_, '_>, id: u32) -> Option<LengthUnit> {
    let (ty, attrs) = record(pass, id)?;
    if ty != "IFCCONVERSIONBASEDUNIT" {
        return si_unit(&ty, &attrs);
    }
    if token(attrs.get(slot::IfcNamedUnit::UNIT_TYPE.index())) != "LENGTHUNIT" {
        return None;
    }
    let measure_id = attrs.get(slot::IfcConversionBasedUnit::CONVERSION_FACTOR.index())?.as_num()? as u32;
    let (measure_ty, measure) = record(pass, measure_id)?;
    if measure_ty != "IFCMEASUREWITHUNIT" {
        return None;
    }
    let (base_ty, base_attrs) = record(pass, measure.get(slot::IfcMeasureWithUnit::UNIT_COMPONENT.index())?.as_num()? as u32)?;
    let base = si_unit(&base_ty, &base_attrs)?;
    let value = match measure.get(slot::IfcMeasureWithUnit::VALUE_COMPONENT.index())? {
        JsVal::Arr(typed) => {
            let [_, value, ..] = typed.as_slice() else { return None };
            value.as_num()?
        }
        other => other.as_num()?,
    };
    let metres = value * base.metres;
    if !metres.is_finite() || metres <= 0.0 {
        return None;
    }
    let name = attrs.get(slot::IfcConversionBasedUnit::NAME.index()).and_then(JsVal::as_str).unwrap_or_default();
    let label = ifc_lite_core::infer_map_unit_scale(name)
        .filter(|named| (named - metres).abs() <= UNIT_RELATIVE_TOLERANCE * named)
        .map(|_| name.to_string());
    Some(LengthUnit { label, metres })
}

/// The project whose `RepresentationContexts` lists context `source_crs`, or
/// the context it is a sub-context of: the project a map conversion belongs
/// to (#14634). The first project when there is one, or none lists it.
pub(super) fn context_project(pass: &Pass<'_, '_>, source_crs: Option<u32>) -> Option<u32> {
    let projects = pass.of_type("IFCPROJECT");
    let first = projects.first().copied();
    let (true, Some(context)) = (projects.len() > 1, source_crs) else { return first };
    // A visited set bounds the ParentContext walk, cycles included.
    let mut chain = rustc_hash::FxHashSet::default();
    let mut next = Some(context);
    while let Some(id) = next.filter(|id| chain.insert(*id)) {
        next = record(pass, id)
            .filter(|(ty, _)| ty == "IFCGEOMETRICREPRESENTATIONSUBCONTEXT")
            .and_then(|(_, attrs)| attrs.get(slot::IfcGeometricRepresentationSubContext::PARENT_CONTEXT.index())?.as_num())
            .map(|id| id as u32);
    }
    let lists = |project: u32| {
        record(pass, project)
            .and_then(|(_, attrs)| attrs.get(slot::IfcProject::REPRESENTATION_CONTEXTS.index())?.as_arr().map(<[JsVal]>::to_vec))
            .is_some_and(|contexts| contexts.iter().filter_map(JsVal::as_num).any(|id| chain.contains(&(id as u32))))
    };
    projects.iter().copied().find(|&project| lists(project)).or(first)
}

/// What `ProjectOwners` reads.
const OWNERSHIP: [&str; 12] = [
    "IFCPROJECT",
    "IFCRELCONTAINEDINSPATIALSTRUCTURE",
    "IFCRELNESTS",
    "IFCRELDECLARES",
    "IFCRELAGGREGATES",
    "IFCRELVOIDSELEMENT",
    "IFCRELFILLSELEMENT",
    "IFCRELDEFINESBYTYPE",
    "IFCRELASSIGNSTOGROUP",
    "IFCRELASSIGNSTOGROUPBYFACTOR",
    "IFCRELCONNECTSSTRUCTURALACTIVITY",
    "IFCRELSERVICESBUILDINGS",
];

/// The projects and the relationships that place an object in one, as they
/// will be written: this session may have moved the object.
fn ownership_as_written(pass: &Pass<'_, '_>) -> String {
    let created = pass.overlay.new_entities.iter().map(|entity| entity.express_id);
    let mut written = String::new();
    for id in pass.src.order.iter().copied().chain(created) {
        if pass.type_of(id).is_some_and(|ty| OWNERSHIP.contains(&ty.as_str())) {
            written.extend(final_line(pass, id).ok().flatten());
            written.push('\n');
        }
    }
    written
}

/// The project property set `set` belongs to (#14634): the object
/// `IfcRelDefinesByProperties` attaches it to, or that object's project. An
/// object in no project is passed over. The first project when there is one,
/// or none is found. The rule readers use, on the relationships as written.
fn property_set_project(pass: &Pass<'_, '_>, set: u32) -> Option<u32> {
    let projects = pass.of_type("IFCPROJECT");
    let first = projects.first().copied();
    if projects.len() <= 1 {
        return first;
    }
    let mut owners = None;
    for rel in pass.of_type("IFCRELDEFINESBYPROPERTIES") {
        let Some((_, attrs)) = record(pass, rel) else { continue };
        let to = attrs.get(slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index()).and_then(JsVal::as_num);
        if to != Some(f64::from(set)) {
            continue;
        }
        let objects = attrs.get(slot::IfcRelDefinesByProperties::RELATED_OBJECTS.index()).and_then(JsVal::as_arr).unwrap_or_default();
        for object in objects.iter().filter_map(JsVal::as_num).map(|id| id as u32) {
            if projects.contains(&object) {
                return Some(object);
            }
            let owners = owners.get_or_insert_with(|| {
                let written = ownership_as_written(pass);
                ProjectOwners::resolve(written.as_bytes(), &mut ifc_lite_core::EntityDecoder::new(written.as_bytes()))
            });
            if let Some(owner) = owners.placed_in(object) {
                return Some(owner);
            }
        }
    }
    first
}

/// The length unit `project` declares: `None` when it declares none,
/// `Some(None)` when that cannot be read.
fn declared_length_unit(pass: &Pass<'_, '_>, project: Option<u32>) -> Option<Option<LengthUnit>> {
    let (_, attrs) = record(pass, project?)?;
    let assignment = attrs.get(slot::IfcProject::UNITS_IN_CONTEXT.index())?.as_num()? as u32;
    let Some((_, units)) = record(pass, assignment).filter(|(ty, _)| ty == "IFCUNITASSIGNMENT") else { return Some(None) };
    let Some(members) = units.get(slot::IfcUnitAssignment::UNITS.index()).and_then(JsVal::as_arr) else { return Some(None) };
    let mut declared = false;
    for id in members.iter().filter_map(JsVal::as_num) {
        if let Some(unit) = length_unit(pass, id as u32) {
            return Some(Some(unit));
        }
        // A member that names no record may be a length unit, as the reader takes it.
        declared |= record(pass, id as u32)
            .is_none_or(|(_, attrs)| token(attrs.get(slot::IfcNamedUnit::UNIT_TYPE.index())) == "LENGTHUNIT");
    }
    declared.then_some(None)
}

/// Whether `project` is a later project with a length unit that cannot be
/// read, neither as the readers read the file nor as it is written: a repair
/// in this session counts (#14634).
pub(super) fn unit_unreadable(pass: &Pass<'_, '_>, project: Option<u32>) -> bool {
    let first = pass.of_type("IFCPROJECT").first().copied();
    let Some(id) = project.filter(|_| project != first) else { return false };
    if !matches!(declared_length_unit(pass, project), Some(None)) {
        return false;
    }
    let content = pass.src.content;
    !pass.src.has(id)
        || ifc_lite_core::ProjectUnits::resolve(&mut ifc_lite_core::EntityDecoder::new(content), id)
            .length_unit_or_inherit(ifc_lite_core::LengthUnit { scale: 1.0, unusable_factor: None })
            .unusable_factor
            .is_some()
}

/// Refuse edits of map conversion `conversion` when it belongs to a project
/// in such a unit: they would be in a unit nobody stated.
pub(super) fn refuse_unreadable_unit(pass: &Pass<'_, '_>, conversion: Option<u32>) -> Result<(), Unwritable> {
    let Some(conversion) = conversion.filter(|_| pass.of_type("IFCPROJECT").len() > 1) else { return Ok(()) };
    let source_crs = record(pass, conversion)
        .and_then(|(_, attrs)| attrs.get(slot::IfcCoordinateOperation::SOURCE_CRS.index())?.as_num())
        .map(|id| id as u32);
    if source_crs.is_some() && unit_unreadable(pass, context_project(pass, source_crs)) {
        return Err(Unwritable(format!("{UNPLANNED_REFUSAL} {UNREADABLE_UNIT}")));
    }
    Ok(())
}

/// The project whose length unit `project` is in: itself, or the first one
/// when it declares none.
fn length_unit_project(pass: &Pass<'_, '_>, project: Option<u32>) -> Option<u32> {
    let first = pass.of_type("IFCPROJECT").first().copied();
    if project == first || declared_length_unit(pass, project).is_some() { project } else { first }
}

/// What the map unit of a written conversion is.
#[derive(Clone, Copy)]
pub(super) enum MapUnit {
    /// Unset: the length unit of the conversion's project.
    Project,
    Metres(f64),
}

/// What the conversion's offsets and Scale are multiplied by to say the same
/// in the operation set `set`; `None` when a unit it takes cannot be read.
/// The CRS set names the map unit (`named`); without one the offsets have to
/// be in the length unit of the set's own project, which may not be the
/// project the conversion belongs to (#14634).
pub(super) fn set_factors(pass: &Pass<'_, '_>, source_crs: Option<u32>, set: Option<u32>, map_unit: MapUnit, named: bool) -> Option<(f64, f64)> {
    let conversion_project = length_unit_project(pass, context_project(pass, source_crs));
    let set_project = set.map_or(conversion_project, |set| length_unit_project(pass, property_set_project(pass, set)));
    let metres = |project| declared_length_unit(pass, project).flatten().map(|unit| unit.metres);
    if set_project == conversion_project {
        return match map_unit {
            MapUnit::Metres(unit) if !named => metres(set_project).map(|project| (unit / project, unit / project)),
            _ => Some((1.0, 1.0)),
        };
    }
    let (from, to) = (metres(conversion_project)?, metres(set_project)?);
    Some(match map_unit {
        // The set says the offsets in the same unit as the record, and Scale for its own project's unit.
        MapUnit::Metres(_) if named => (1.0, to / from),
        MapUnit::Metres(unit) => (unit / to, unit / from),
        MapUnit::Project => (from / to, 1.0),
    })
}
