// SPDX-License-Identifier: MPL-2.0
//! What a deleted IfcProject leaves behind in another length unit (#16082).
//!
//! The numbers of a file are in the length unit of a project. When a session
//! deletes that project, its elements and its map conversion stay in the
//! file, and readers take them in the unit of a project that is left. Nothing
//! is rescaled, so the save says how far off they are. The twin of
//! `step-deleted-project.ts`.

use std::collections::BTreeMap;

use ifc_lite_core::{slot, IfcType};

use super::extract::extract_entity;
use super::georef_context::OPERATION_SETS;
use super::georef_set_members::final_line;
use super::georef_set_units::{context_project, declared_length_unit, file_unit_unreadable, object_projects, property_set_project, record};
use super::jsval::JsVal;
use super::live_members::current_set_name;
use super::overlay::Overlay;
use super::pass::Pass;

const SYMBOLS: [(f64, &str); 7] = [(1.0, "m"), (0.001, "mm"), (0.01, "cm"), (0.1, "dm"), (1000.0, "km"), (0.3048, "ft"), (0.0254, "in")];

fn same(a: f64, b: f64) -> bool {
    (a - b).abs() <= 1e-9 * a.max(b)
}

/// Six significant digits without an exponent, or nine where six would say 1:
/// the two feet differ in the sixth decimal.
fn short(value: f64) -> String {
    let digits = |after_first: usize| format!("{value:.after_first$e}").parse::<f64>().unwrap_or(value).to_string();
    Some(digits(5)).filter(|text| text != "1").unwrap_or_else(|| digits(8))
}

fn symbol_of(metres: f64) -> String {
    SYMBOLS.iter().find(|(unit, _)| same(*unit, metres)).map_or_else(|| format!("{} m", short(metres)), |(_, symbol)| symbol.to_string())
}

/// The list of units `project` names, if it has no member.
fn has_empty_units(pass: &Pass<'_, '_>, project: u32) -> bool {
    record(pass, project)
        .and_then(|(_, attrs)| record(pass, attrs.get(slot::IfcProject::UNITS_IN_CONTEXT.index())?.as_num()? as u32))
        .is_some_and(|(ty, attrs)| ty == "IFCUNITASSIGNMENT" && attrs.get(slot::IfcUnitAssignment::UNITS.index()).and_then(JsVal::as_arr).is_some_and(<[JsVal]>::is_empty))
}

/// Whether this session gave `project` of the file another list of units, or
/// changed the list or a unit in it.
fn units_edited(opened: &Pass<'_, '_>, pass: &Pass<'_, '_>, project: u32) -> bool {
    let units = |pass: &Pass<'_, '_>| record(pass, project).and_then(|(_, attrs)| attrs.get(slot::IfcProject::UNITS_IN_CONTEXT.index())?.as_num()).map(|id| id as u32);
    let written = units(pass);
    if written != units(opened) {
        return true;
    }
    let mut seen = rustc_hash::FxHashSet::default();
    let mut next: Vec<u32> = written.into_iter().collect();
    while let Some(id) = next.pop() {
        if !seen.insert(id) {
            continue;
        }
        let (Ok(Some(now)), Ok(Some(before))) = (final_line(pass, id), final_line(opened, id)) else { return true };
        if now != before {
            return true;
        }
        // The slot of each record of a length unit that names the next one.
        let Some((_, ty, attrs)) = extract_entity(&now) else { return true };
        let named = match ty.as_str() {
            "IFCUNITASSIGNMENT" => slot::IfcUnitAssignment::UNITS.index(),
            "IFCCONVERSIONBASEDUNIT" | "IFCCONVERSIONBASEDUNITWITHOFFSET" => slot::IfcConversionBasedUnit::CONVERSION_FACTOR.index(),
            "IFCMEASUREWITHUNIT" => slot::IfcMeasureWithUnit::UNIT_COMPONENT.index(),
            _ => continue,
        };
        match attrs.get(named) {
            Some(JsVal::Arr(members)) => next.extend(members.iter().filter_map(JsVal::as_num).map(|id| id as u32)),
            other => next.extend(other.and_then(JsVal::as_num).map(|id| id as u32)),
        }
    }
    false
}

/// The project whose length unit `project` is in, and its metres per unit:
/// the first one for a project that declares none. Without any stated unit,
/// readers take metres; `None` when the unit cannot be read.
fn read_in(opened: &Pass<'_, '_>, pass: &Pass<'_, '_>, project: Option<u32>) -> (Option<u32>, Option<f64>) {
    let first = pass.of_type("IFCPROJECT").first().copied();
    for id in [project.or(first), first].into_iter().flatten() {
        match declared_length_unit(pass, Some(id)) {
            Some(Some(unit)) => return (Some(id), Some(unit.metres)),
            // A unit this export cannot rewrite may still be one readers can
            // follow, as long as the session left it as it was.
            Some(None) if pass.src.has(id) && !file_unit_unreadable(pass, id) && !units_edited(opened, pass, id) => {
                let decoder = &mut ifc_lite_core::EntityDecoder::new(pass.src.content);
                return (Some(id), Some(ifc_lite_core::ProjectUnits::resolve(decoder, id).length_unit().scale));
            }
            Some(None) => return (Some(id), None),
            // An empty list may have been meant to state one.
            None if has_empty_units(pass, id) => return (Some(id), None),
            None => {}
        }
    }
    (first, Some(1.0))
}

#[derive(Default)]
struct Left {
    from: Option<f64>,
    to: Option<f64>,
    elements: usize,
    conversions: usize,
}

/// Warn for each deleted project in whose unit elements or a map conversion
/// stay that are now read in another one.
/// `regenerated`: the property sets this session edited, each with its object.
pub(super) fn warn(pass: &mut Pass<'_, '_>, regenerated: &[(u32, &str)]) {
    let projects = pass.of_type("IFCPROJECT");
    if pass.src.of_type("IFCPROJECT").iter().all(|id| projects.contains(id)) {
        return;
    }
    // The file as opened: the same readers, without the session's edits.
    let opened = Pass::new(pass.src, pass.schema, Overlay::default());
    let lines = lines_for(&opened, pass, &projects, regenerated);
    pass.warnings.extend(lines);
}

fn lines_for(opened: &Pass<'_, '_>, pass: &Pass<'_, '_>, projects: &[u32], regenerated: &[(u32, &str)]) -> Vec<String> {
    let in_file = opened.of_type("IFCPROJECT");
    let (mut before, mut now) = (BTreeMap::new(), BTreeMap::new());
    let mut groups: BTreeMap<(u32, String), Left> = BTreeMap::new();
    let mut note = |owner: Option<u32>, reader: Option<u32>, conversion: bool| {
        let &mut (unit_of, from) = before.entry(owner).or_insert_with(|| read_in(opened, opened, owner));
        // Their own project, or the one that gave it its unit.
        let Some(deleted) = [owner, unit_of].into_iter().flatten().find(|id| !projects.contains(id)) else { return };
        let &mut (_, to) = now.entry(reader).or_insert_with(|| read_in(opened, pass, reader));
        if from.zip(to).is_some_and(|(from, to)| same(from, to)) {
            return;
        }
        let left = groups.entry((deleted, to.map(symbol_of).unwrap_or_default())).or_default();
        (left.from, left.to) = (from, to);
        *(if conversion { &mut left.conversions } else { &mut left.elements }) += 1;
    };

    let (mut owner_of, mut reader_of) = (object_projects(opened, &in_file), object_projects(pass, projects));
    for &id in &pass.src.order {
        let product = || pass.src.type_of(id).is_some_and(|ty| ifc_lite_core::ifc_type_from_keyword(&ty).is_subtype_of(IfcType::IfcProduct));
        if pass.will_be_emitted(id) && product() {
            note(owner_of(id), reader_of(id), false);
        }
    }
    for (owner, reader) in conversions_left(opened, pass, regenerated) {
        note(owner, reader, true);
    }

    let mut lines = Vec::new();
    for ((id, read_in), Left { from, to, elements, conversions }) in groups {
        let name = record(opened, id).and_then(|(_, attrs)| attrs.get(slot::IfcRoot::NAME.index())?.as_str().map(str::to_string));
        let project = format!("IfcProject #{id}{} was deleted, but its", name.filter(|name| !name.is_empty()).map_or(String::new(), |name| format!(" \"{name}\"")));
        let Some((from, to)) = from.zip(to) else {
            if elements > 0 {
                lines.push(format!("{project} elements stay in the file. The length unit of their numbers or the one they are now read in cannot be read, so sizes may be wrong (elements affected: {elements})."));
            }
            if conversions > 0 {
                lines.push(format!("{project} map conversion stays in the file. The length unit it is meant for or the one it is now used for cannot be read, so place and size on the map may be wrong."));
            }
            continue;
        };
        let (unit, factor) = (symbol_of(from), short(to / from));
        if elements > 0 {
            lines.push(format!("{project} elements stay in the file. Their numbers are in {unit} and are now read in {read_in}, so they have {factor} times their real size (elements affected: {elements})."));
        }
        if conversions > 0 {
            lines.push(format!("{project} map conversion stays in the file. It is meant for lengths in {unit} and is now used for lengths in {read_in}, so place and size on the map are wrong (factor {factor})."));
        }
    }
    lines
}

/// The project each map conversion of the file was in, and the one it is now
/// read in. Property sets count only without a record.
fn conversions_left(opened: &Pass<'_, '_>, pass: &Pass<'_, '_>, regenerated: &[(u32, &str)]) -> Vec<(Option<u32>, Option<u32>)> {
    const RECORDS: [&str; 2] = ["IFCMAPCONVERSION", "IFCMAPCONVERSIONSCALED"];
    if RECORDS.iter().any(|ty| !pass.of_type(ty).is_empty()) {
        return RECORDS
            .iter()
            .flat_map(|ty| pass.of_type(ty))
            .filter(|&id| !pass.is_overlay_created(id))
            .map(|id| {
                let project = |pass: &Pass<'_, '_>| {
                    let context = record(pass, id).and_then(|(_, attrs)| attrs.get(slot::IfcCoordinateOperation::SOURCE_CRS.index())?.as_num());
                    context_project(pass, context.map(|context| context as u32))
                };
                (project(opened), project(pass))
            })
            .collect();
    }
    if pass.georef_lines.iter().any(|(_, line)| line.contains("=IFCMAPCONVERSION")) {
        return Vec::new();
    }
    let operation = |name: &str| OPERATION_SETS.iter().any(|known| name.eq_ignore_ascii_case(known));
    let (kept, replaced): (Vec<u32>, Vec<u32>) = pass
        .of_type("IFCPROPERTYSET")
        .into_iter()
        .filter(|&id| !pass.is_overlay_created(id) && current_set_name(pass, id).is_some_and(|name| operation(&name)))
        .partition(|id| !pass.skip.contains(id));
    let mut left: Vec<_> = kept.into_iter().map(|id| (property_set_project(opened, id), property_set_project(pass, id))).collect();
    // A set the session edited is written anew for its object; its other values are still in the unit of the file.
    if !replaced.is_empty() {
        let (in_file, live) = (opened.of_type("IFCPROJECT"), pass.of_type("IFCPROJECT"));
        let (mut owner_of, mut reader_of) = (object_projects(opened, &in_file), object_projects(pass, &live));
        left.extend(regenerated.iter().filter(|(_, name)| operation(name)).map(|(object, _)| (owner_of(*object), reader_of(*object))));
    }
    left
}
