// SPDX-License-Identifier: MPL-2.0
//! Effective units for legacy georeferencing property sets (#14603).

use ifc_lite_core::slot;
use ifc_lite_processing::project_units::ProjectOwners;

use super::base::definition_refs;
use super::extract::extract_entity;
use super::georef_set_members::final_line;
use super::jsval::JsVal;
use super::pass::Pass;

// Match the TypeScript reader's one-part-per-billion relative tolerance.
const UNIT_RELATIVE_TOLERANCE: f64 = 1e-9;

pub(super) struct LengthUnit {
    /// The label readers take for exactly this unit, if one is available.
    pub(super) label: Option<String>,
    pub(super) metres: f64,
}

pub(super) fn record(pass: &Pass<'_, '_>, id: u32) -> Option<(String, Vec<JsVal>)> {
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
pub(super) fn property_set_project(pass: &Pass<'_, '_>, set: u32) -> Option<u32> {
    let projects = pass.of_type("IFCPROJECT");
    let first = projects.first().copied();
    if projects.len() <= 1 {
        return first;
    }
    let mut owner_of = object_projects(pass, &projects);
    for rel in pass.of_type("IFCRELDEFINESBYPROPERTIES") {
        let Some((_, attrs)) = record(pass, rel) else { continue };
        // One set, or several in an `IfcPropertySetDefinitionSet`.
        if !definition_refs(attrs.get(slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index())).contains(&set) {
            continue;
        }
        let objects = attrs.get(slot::IfcRelDefinesByProperties::RELATED_OBJECTS.index()).and_then(JsVal::as_arr).unwrap_or_default();
        if let Some(owner) = objects.iter().filter_map(JsVal::as_num).find_map(|id| owner_of(id as u32)) {
            return Some(owner);
        }
    }
    first
}

/// The project an object is, or is placed in, as written; `None` for an
/// object in none.
pub(super) fn object_projects<'p>(pass: &'p Pass<'_, '_>, projects: &'p [u32]) -> impl FnMut(u32) -> Option<u32> + 'p {
    let mut owners = None;
    move |object| {
        if projects.contains(&object) {
            return Some(object);
        }
        let owners = owners.get_or_insert_with(|| {
            let written = ownership_as_written(pass);
            ProjectOwners::resolve(written.as_bytes(), &mut ifc_lite_core::EntityDecoder::new(written.as_bytes()))
        });
        owners.placed_in(object)
    }
}

/// Whether list member `id` is, or may be, a length unit: one that is no
/// reference, names no record or does not say its kind may be one, as the
/// reader takes it.
pub(super) fn may_be_length_unit(pass: &Pass<'_, '_>, id: Option<u32>) -> bool {
    id.and_then(|id| record(pass, id)).is_none_or(|(ty, attrs)| {
        ty != "IFCMONETARYUNIT" && matches!(token(attrs.get(slot::IfcNamedUnit::UNIT_TYPE.index())).as_str(), "" | "LENGTHUNIT")
    })
}

/// The length unit `project` declares: `None` when it declares none,
/// `Some(None)` when that cannot be read.
pub(super) fn declared_length_unit(pass: &Pass<'_, '_>, project: Option<u32>) -> Option<Option<LengthUnit>> {
    let (_, attrs) = record(pass, project?)?;
    let assignment = attrs.get(slot::IfcProject::UNITS_IN_CONTEXT.index())?.as_num()? as u32;
    let Some((_, units)) = record(pass, assignment).filter(|(ty, _)| ty == "IFCUNITASSIGNMENT") else { return Some(None) };
    let Some(members) = units.get(slot::IfcUnitAssignment::UNITS.index()).and_then(JsVal::as_arr) else { return Some(None) };
    let mut declared = false;
    for member in members {
        let id = member.as_num().map(|id| id as u32);
        if let Some(unit) = id.and_then(|id| length_unit(pass, id)) {
            return Some(Some(unit));
        }
        declared |= may_be_length_unit(pass, id);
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
    !pass.src.has(id) || file_unit_unreadable(pass, id)
}

/// Whether a number in the file's length unit means the same for `project`,
/// as written: the first project, one that declares no readable unit of its
/// own, or one in the same unit. A georeference that belongs to no later
/// project in another unit is in that unit, also where this session deleted
/// the first project, which names it.
pub(super) fn has_file_unit(pass: &Pass<'_, '_>, project: Option<u32>) -> bool {
    if unit_unreadable(pass, project) {
        return false;
    }
    let projects = pass.of_type("IFCPROJECT");
    let first = pass.src.of_type("IFCPROJECT").first().or(projects.first()).copied();
    let deleted = project.is_some() && first.is_some_and(|first| !projects.contains(&first));
    let own = match declared_length_unit(pass, project.filter(|_| project != first)) {
        Some(Some(unit)) => unit.metres,
        // Without the first project, one that declares no unit is read in metres.
        None if deleted => 1.0,
        declared => return declared.is_none() || !deleted,
    };
    // The placeholder readers take where the first project's unit cannot be read or is not declared.
    let file = declared_length_unit(pass, first).flatten().map(|unit| unit.metres).unwrap_or_else(|| {
        let decoder = &mut ifc_lite_core::EntityDecoder::new(pass.src.content);
        first.map_or(1.0, |first| ifc_lite_core::ProjectUnits::resolve(decoder, first).length_unit().scale)
    });
    (own - file).abs() <= UNIT_RELATIVE_TOLERANCE * own.max(file)
}

/// Whether the file, before this session, declares a length unit for
/// `project` that cannot be read. A list member of no stated kind may be that
/// unit; the scale reader alone passes over it.
pub(super) fn file_unit_unreadable(pass: &Pass<'_, '_>, project: u32) -> bool {
    let decoder = &mut ifc_lite_core::EntityDecoder::new(pass.src.content);
    matches!(ifc_lite_core::project_unit_declaration(decoder, project, "LENGTHUNIT"), Some(ifc_lite_core::UnitWire::Unreadable { .. }))
        || ifc_lite_core::ProjectUnits::resolve(decoder, project)
            .length_unit_or_inherit(ifc_lite_core::LengthUnit { scale: 1.0, unusable_factor: None })
            .unusable_factor
            .is_some()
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
