// SPDX-License-Identifier: MPL-2.0
//! The project a georeferencing edit belongs to, in a file with several, and
//! the representation context a new map conversion converts from (#14634).

use ifc_lite_core::slot;

use super::georef::UNPLANNED_REFUSAL;
use super::georef_set_units::{context_project, file_unit_unreadable, has_file_unit, object_projects, property_set_project, record, unit_unreadable};
use super::jsval::JsVal;
use super::live_members::current_set_name;
use super::pass::Pass;
use super::values::Unwritable;

const UNREADABLE_UNIT: &str = "Cannot edit the file's georeference: it belongs to an IfcProject whose length unit cannot be read, so the edit would be in an unknown unit. Correct the IfcUnitAssignment of that project, or replace the georeference. Nothing was written.";

/// The operation sets that state a map conversion: the plain one before the
/// scaled one, as readers take them.
pub(super) const OPERATION_SETS: [&str; 2] = ["ePSet_MapConversion", "ePSet_MapConversionScaled"];

/// The project of the operation property set that places a file without a map
/// conversion record, as written. A set this session edited (`regenerated`)
/// is written anew for its object, and a set it deleted places nothing.
/// `None` in a file with one project, or without such a set.
fn operation_set_project(pass: &Pass<'_, '_>, regenerated: &[(u32, &str)]) -> Option<u32> {
    let projects = pass.of_type("IFCPROJECT");
    if projects.len() <= 1 {
        return None;
    }
    let sets: Vec<(u32, String)> = pass
        .of_type("IFCPROPERTYSET")
        .into_iter()
        .filter(|id| !pass.skip.contains(id))
        .filter_map(|id| Some((id, current_set_name(pass, id)?)))
        .collect();
    OPERATION_SETS.iter().find_map(|known| {
        if let Some((object, _)) = regenerated.iter().find(|(_, name)| name.eq_ignore_ascii_case(known)) {
            return object_projects(pass, &projects)(*object).or(projects.first().copied());
        }
        let (set, _) = sets.iter().find(|(_, name)| name.eq_ignore_ascii_case(known))?;
        property_set_project(pass, *set)
    })
}

/// Refuse georeferencing edits of a file placed by a project whose length
/// unit cannot be read: they would be in a unit nobody stated. `conversion`
/// is the map conversion they edit. Without one they create it, and the
/// numbers they start from are those of an operation property set; only a
/// host that `planned` the write has chosen another project for them.
pub(super) fn refuse_unreadable_unit(
    pass: &Pass<'_, '_>,
    conversion: Option<u32>,
    planned: bool,
    regenerated: &[(u32, &str)],
) -> Result<(), Unwritable> {
    if pass.of_type("IFCPROJECT").len() <= 1 {
        return Ok(());
    }
    let project = match conversion {
        Some(conversion) => record(pass, conversion)
            .and_then(|(_, attrs)| attrs.get(slot::IfcCoordinateOperation::SOURCE_CRS.index())?.as_num())
            .and_then(|context| context_project(pass, Some(context as u32))),
        None if planned => None,
        None => operation_set_project(pass, regenerated),
    };
    if unit_unreadable(pass, project) {
        return Err(Unwritable(format!("{UNPLANNED_REFUSAL} {UNREADABLE_UNIT}")));
    }
    Ok(())
}

/// The later project in another length unit the opened file's georeference
/// belongs to, whatever this session deleted since.
fn georeference_project(pass: &Pass<'_, '_>) -> Option<u32> {
    (pass.src.of_type("IFCPROJECT").len() > 1)
        .then(|| ifc_lite_processing::extract_georeferencing_with_units(pass.src.content))
        .flatten()
        .and_then(|(_, units)| units.project)
}

/// Whether this session deleted the project whose length unit the values of
/// the georeference are in.
pub(super) fn unit_project_deleted(pass: &Pass<'_, '_>) -> bool {
    georeference_project(pass)
        .or_else(|| pass.src.of_type("IFCPROJECT").first().copied())
        .is_some_and(|project| !pass.of_type("IFCPROJECT").contains(&project))
}

/// `findPreferredGeometricRepresentationContextId`. In a file with several
/// projects the edited georeference may belong to a later one in another
/// length unit: only a context of that project can take its values. Any other
/// is in the file's unit, which a context of a project in another one cannot
/// take. The owner is the one the opened file names, whose unit the edit is
/// in, wherever this session moved its objects since. Where this session
/// repaired the unit of the project an operation set belongs to, the edit is
/// in that unit.
pub(super) fn preferred_context(pass: &Pass<'_, '_>, regenerated: &[(u32, &str)]) -> Option<u32> {
    let owner = georeference_project(pass).or_else(|| {
        let first = pass.of_type("IFCPROJECT").first().copied();
        operation_set_project(pass, regenerated).filter(|&id| Some(id) != first && file_unit_unreadable(pass, id))
    });
    let ids: Vec<u32> = pass
        .of_type("IFCGEOMETRICREPRESENTATIONCONTEXT")
        .into_iter()
        .filter(|&id| pass.src.has(id))
        .filter(|&id| {
            let project = context_project(pass, Some(id));
            if owner.is_none() { has_file_unit(pass, project) } else { project == owner }
        })
        .collect();
    let mut first_3d = None;
    for &id in &ids {
        let Some((_, attrs)) = pass.src.entity(id) else { continue };
        let context_type = attrs
            .get(slot::IfcGeometricRepresentationContext::CONTEXT_TYPE.index())
            .and_then(JsVal::as_str)
            .map(|s| s.trim().to_uppercase())
            .unwrap_or_default();
        let dimension = attrs
            .get(slot::IfcGeometricRepresentationContext::COORDINATE_SPACE_DIMENSION.index())
            .and_then(JsVal::as_num);
        if dimension == Some(3.0) && first_3d.is_none() {
            first_3d = Some(id);
        }
        if context_type == "MODEL" && dimension == Some(3.0) {
            return Some(id);
        }
    }
    first_3d.or_else(|| ids.first().copied())
}
