// SPDX-License-Identifier: MPL-2.0
//! The `ePSet_MapConversion` / `ePSet_ProjectedCRS` property sets beside a
//! written IfcMapConversion (`step-georef-property-sets.ts`, #14603).
//!
//! A georeferencing edit writes IfcProjectedCRS and IfcMapConversion records.
//! A file that also carries the IFC2X3 property sets would then state two
//! positions, so the sets the file has take the records' values. No set is
//! ever created, a property the convention does not name is left alone, and a
//! property the record leaves unset keeps its place without a value.
//!
//! The offsets stay the record's numbers in the record's map unit, which the
//! CRS set's `MapUnit` label names. Without a CRS set the convention reads
//! them in the project length unit, so they are converted to that. Where the
//! sets cannot say what the records do, all of them stay as they are and the
//! export warns.

use std::borrow::Cow;

use ifc_lite_core::slot;

use crate::schema_ifc2x3_records::num;
use crate::schema_structural_links::{slot_ref, slot_unset};
use crate::schema_structural_values::step_string;
use crate::step_text::quoted;

use super::georef_set_units::{length_unit, project_length_unit, written_unit};
use super::jsval::{json_to_js_string, to_step_real};
use super::lines::{read_slots, replace_argument};
use super::live_members::{current_line, current_set_name};
use super::pass::Pass;
use super::readers::hash_ids;
use super::values::Unwritable;
use super::wire::GeorefMutations;

const CONVERSIONS: [&str; 2] = ["IFCMAPCONVERSION", "IFCMAPCONVERSIONSCALED"];
const OFFSETS: [&str; 3] = ["Eastings", "Northings", "OrthogonalHeight"];
/// The attributes of IfcMapConversion(Scaled) after its three offsets.
const RATIOS: [&str; 6] = ["XAxisAbscissa", "XAxisOrdinate", "Scale", "FactorX", "FactorY", "FactorZ"];
const CRS_TEXTS: [&str; 6] = ["Name", "Description", "GeodeticDatum", "VerticalDatum", "MapProjection", "MapZone"];

const SESSION_EDITED: &str = "they were edited in this session and are written as edited.";
const NOT_THE_SAME_KIND: &str = "they describe a rigid operation or a geographic coordinate reference system, which cannot hold a map conversion.";
const NO_UNIT: &str = "the length unit of the map coordinates cannot be named or read.";
const OTHER_COPIES: &str = "another set of the same name states another georeference.";

/// `GEOREF_PSET_NAMES`, matched in any casing.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Key {
    Conversion,
    ConversionScaled,
    Rigid,
    Projected,
    Geographic,
}

impl Key {
    const ALL: [(Key, &'static str); 5] = [
        (Key::Conversion, "ePSet_MapConversion"),
        (Key::ConversionScaled, "ePSet_MapConversionScaled"),
        (Key::Rigid, "ePSet_RigidOperation"),
        (Key::Projected, "ePSet_ProjectedCRS"),
        (Key::Geographic, "ePSet_GeographicCRS"),
    ];

    fn of(name: &str) -> Option<Key> {
        Key::ALL.iter().find(|(_, known)| known.eq_ignore_ascii_case(name)).map(|(key, _)| *key)
    }

    fn name(self) -> &'static str {
        Key::ALL.iter().find(|(key, _)| *key == self).map_or("", |(_, name)| name)
    }
}

struct Member {
    id: u32,
    slots: Option<Vec<String>>,
    /// The Name between its quotes, as written.
    name: Option<String>,
}

struct SetRecord {
    id: u32,
    key: Key,
    line: String,
    members: Vec<Member>,
}

impl SetRecord {
    fn has(&self, name: &str) -> bool {
        self.members.iter().any(|m| m.name.as_deref() == Some(name))
    }
}

/// Property name -> its NominalValue token, `$` when the record has no value for it.
type Wanted = Vec<(&'static str, String)>;

fn push_new(names: &mut Vec<String>, name: String) {
    if !names.contains(&name) {
        names.push(name);
    }
}

fn leave(pass: &mut Pass<'_, '_>, names: &[String], reason: &str) {
    pass.warnings.push(format!(
        "The georeferencing property sets of this file ({}) were not updated and still state their earlier values beside the written IfcMapConversion: {reason}",
        names.join(", ")
    ));
}

/// `updateGeoreferencingPropertySets`. `regenerated` holds the names of the
/// property sets the session's own edits rewrite.
pub(crate) fn update(pass: &mut Pass<'_, '_>, g: &GeorefMutations, regenerated: &[String]) -> Result<(), Unwritable> {
    let Some(conversion) = final_conversion(pass)? else { return Ok(()) };
    let Some(crs_id) = conversion.get(slot::IfcCoordinateOperation::TARGET_CRS.index()).and_then(|s| slot_ref(s)) else {
        return Ok(());
    };

    let mut edited: Vec<String> = Vec::new();
    for name in regenerated.iter().filter(|name| Key::of(name).is_some()) {
        push_new(&mut edited, name.clone());
    }
    let mut sets: Vec<SetRecord> = Vec::new();
    for id in pass.of_type("IFCPROPERTYSET") {
        if pass.skip.contains(&id) {
            continue;
        }
        let Some(name) = current_set_name(pass, id) else { continue };
        let Some(key) = Key::of(&name) else { continue };
        if pass.is_overlay_created(id) {
            push_new(&mut edited, name);
            continue;
        }
        let Some(line) = current_line(pass, id)?.map(Cow::into_owned) else { continue };
        let Some(members) = read_members(pass, &line)? else { continue };
        sets.push(SetRecord { id, key, line, members });
    }
    let mut present: Vec<String> = Vec::new();
    for set in &sets {
        push_new(&mut present, set.key.name().to_string());
    }
    if !edited.is_empty() {
        for name in present {
            push_new(&mut edited, name);
        }
        leave(pass, &edited, SESSION_EDITED);
        return Ok(());
    }
    if sets.is_empty() {
        return Ok(());
    }

    // `georefPsetsInUse` over the first set of each name.
    let first = |key: Key| sets.iter().position(|s| s.key == key);
    let operation: Vec<Key> = [Key::ConversionScaled, Key::Conversion].into_iter().filter(|&key| first(key).is_some()).collect();
    let projected = first(Key::Projected).is_some();
    let crs = match final_line(pass, crs_id)? {
        Some(line) => read_slots(&line).filter(|(ty, _)| ty == "IFCPROJECTEDCRS").map(|(_, slots)| slots),
        None => None,
    };
    let rigid_in_use = operation.is_empty() && first(Key::Rigid).is_some();
    let crs = match crs {
        Some(crs) if !rigid_in_use && (projected || !operation.is_empty()) => crs,
        _ => {
            leave(pass, &present, NOT_THE_SAME_KIND);
            return Ok(());
        }
    };

    let unit_ref = crs.get(slot::IfcProjectedCRS::MAP_UNIT.index()).and_then(|s| slot_ref(s));
    let unit = match (unit_ref, g.projected_crs.as_ref().and_then(|c| c.get("mapUnit"))) {
        (None, _) => None,
        (Some(_), Some(name)) => written_unit(&json_to_js_string(name)),
        (Some(id), None) => length_unit(pass, id),
    };
    // The CRS set names the unit; without one the offsets have to be in the project's.
    let mut factor = 1.0;
    if unit_ref.is_some() {
        let readable = if projected {
            unit.as_ref().is_some_and(|u| u.label.is_some())
        } else {
            match (&unit, project_length_unit(pass)) {
                (Some(unit), Some(project)) => {
                    factor = unit.metres / project.metres;
                    true
                }
                _ => false,
            }
        };
        if !readable {
            leave(pass, &present, NO_UNIT);
            return Ok(());
        }
    }

    let target = ("TargetCRS", text(crs.first(), "Name"));
    let mut placement = conversion_values(&conversion, factor)?;
    if !projected {
        placement.push(target.clone());
    }
    let mut reference: Wanted = CRS_TEXTS.iter().enumerate().map(|(i, name)| (*name, text(crs.get(i), name))).collect();
    let label = unit.and_then(|u| u.label).map_or_else(|| "$".to_string(), |label| format!("IFCLABEL({})", quoted(&label)));
    reference.push(("MapUnit", label));

    // The set that takes a value neither operation set has yet: the plain one, which readers prefer.
    let home = operation.last().copied();
    let stated = |name: &str| operation.iter().filter_map(|&key| first(key)).any(|at| sets[at].has(name));
    let mut naming = placement.clone();
    if projected {
        naming.push(target);
    }
    let mut others = false;
    for (at, set) in sets.iter().enumerate() {
        if set.key != Key::Projected && !operation.contains(&set.key) {
            continue;
        }
        let lead = first(set.key).unwrap_or(at);
        if lead != at && !same_values(set, &sets[lead]) {
            others = true;
            continue;
        }
        if set.key == Key::Projected {
            let missing: Vec<&str> = reference.iter().map(|(name, _)| *name).filter(|name| !set.has(name)).collect();
            rewrite_set(pass, set, &reference, &missing)?;
        } else {
            let missing: Vec<&str> = if home == Some(set.key) {
                placement.iter().map(|(name, _)| *name).filter(|name| !stated(name)).collect()
            } else {
                Vec::new()
            };
            rewrite_set(pass, set, &naming, &missing)?;
        }
    }
    if others {
        leave(pass, &present, OTHER_COPIES);
    }
    Ok(())
}

/// `finalConversion`: the slots of the map conversion this export writes, the new one, else the edited source one.
fn final_conversion(pass: &Pass<'_, '_>) -> Result<Option<Vec<String>>, Unwritable> {
    for (_, line) in &pass.georef_lines {
        if let Some((ty, slots)) = read_slots(line) {
            if CONVERSIONS.contains(&ty.as_str()) {
                return Ok(Some(slots));
            }
        }
    }
    let Some(id) = CONVERSIONS.iter().flat_map(|ty| pass.of_type(ty)).next() else { return Ok(None) };
    Ok(final_line(pass, id)?.and_then(|line| read_slots(&line)).map(|(_, slots)| slots))
}

/// `finalLine`: record `id` as this export writes it, the georeferencing edits included.
fn final_line(pass: &Pass<'_, '_>, id: u32) -> Result<Option<String>, Unwritable> {
    if let Some((_, line)) = pass.georef_lines.iter().find(|(written, _)| *written == id) {
        return Ok(Some(line.clone()));
    }
    if !pass.has(id) {
        return Ok(None);
    }
    let line = match pass.overlay.created(id) {
        Some(created) => created.authored_line(pass.schema)?,
        None => match pass.src.line(id) {
            Some(line) => line.into_owned(),
            None => return Ok(None),
        },
    };
    Ok(Some(pass.mutated_line(id, &line, &mut Vec::new())?.0))
}

fn read_members(pass: &Pass<'_, '_>, line: &str) -> Result<Option<Vec<Member>>, Unwritable> {
    let Some((_, slots)) = read_slots(line) else { return Ok(None) };
    let Some(list) = slots.get(slot::IfcPropertySet::HAS_PROPERTIES.index()) else { return Ok(None) };
    let mut members = Vec::new();
    for id in hash_ids(list) {
        let slots = current_line(pass, id)?.and_then(|line| read_slots(&line)).map(|(_, slots)| slots);
        let name = slots.as_ref().and_then(|s| inner_text(s.first()?)).map(str::to_string);
        members.push(Member { id, slots, name });
    }
    Ok(Some(members))
}

/// `stepString`: the text of a STEP string token between its quotes, as written.
fn inner_text(token: &str) -> Option<&str> {
    step_string(token)?.strip_prefix('\'')?.strip_suffix('\'')
}

/// A string slot as a property value.
fn text(token: Option<&String>, name: &str) -> String {
    match token.and_then(|t| inner_text(t)).filter(|value| !value.is_empty()) {
        Some(value) => format!("{}('{value}')", if name == "Description" { "IFCTEXT" } else { "IFCLABEL" }),
        None => "$".to_string(),
    }
}

/// `conversionValues`: `factor` project units to the map unit (1 keeps every token as it is).
fn conversion_values(slots: &[String], factor: f64) -> Result<Wanted, Unwritable> {
    let value = |measure: &str, at: usize, by: f64| -> Result<Option<String>, Unwritable> {
        let Some((token, number)) = slots.get(at).and_then(|s| Some((s, num(s)?))).filter(|(_, n)| n.is_finite()) else {
            return Ok(None);
        };
        let number = if by == 1.0 { token.trim().to_string() } else { to_step_real(number * by)? };
        Ok(Some(format!("{measure}({number})")))
    };
    let unset = || "$".to_string();
    let mut out = Wanted::new();
    for (i, name) in OFFSETS.iter().enumerate() {
        out.push((*name, value("IFCLENGTHMEASURE", 2 + i, factor)?.unwrap_or_else(unset)));
    }
    for (i, name) in RATIOS.iter().enumerate() {
        let by = if *name == "Scale" { factor } else { 1.0 };
        let token = match value("IFCREAL", 5 + i, by)? {
            Some(token) => token,
            // An absent Scale is 1, which a change of unit makes a number of its own.
            None if by != 1.0 => format!("IFCREAL({})", to_step_real(by)?),
            None => unset(),
        };
        out.push((*name, token));
    }
    Ok(out)
}

/// What a NominalValue says, without its measure type.
#[derive(PartialEq)]
enum Said<'a> {
    Nothing,
    Number(f64),
    Text(&'a str),
    Other(&'a str),
}

fn said(token: Option<&String>) -> Said<'_> {
    let Some(token) = token.filter(|t| !slot_unset(t)) else { return Said::Nothing };
    let trimmed = token.trim();
    let inner = trimmed
        .split_once('(')
        .filter(|(ty, _)| {
            let ty = ty.trim();
            !ty.is_empty() && ty.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        })
        .and_then(|(_, rest)| rest.strip_suffix(')'))
        .unwrap_or(token);
    match inner_text(inner) {
        Some("") => Said::Nothing,
        Some(value) => Said::Text(value),
        None => match num(inner).filter(|n| n.is_finite()) {
            Some(n) => Said::Number(n),
            None => Said::Other(inner),
        },
    }
}

fn nominal(member: &Member) -> Option<&String> {
    member.slots.as_ref()?.get(slot::IfcPropertySingleValue::NOMINAL_VALUE.index())
}

fn same_values(a: &SetRecord, b: &SetRecord) -> bool {
    a.members.len() == b.members.len()
        && a.members.iter().zip(&b.members).all(|(x, y)| x.name == y.name && said(nominal(x)) == said(nominal(y)))
}

/// `rewriteSet`: `set` with the `wanted` values, adding those in `missing`; nothing when it already says them.
fn rewrite_set(pass: &mut Pass<'_, '_>, set: &SetRecord, wanted: &[(&'static str, String)], missing: &[&str]) -> Result<(), Unwritable> {
    let wanted_for = |name: &str| wanted.iter().rev().find(|(n, _)| *n == name).map(|(_, value)| value);
    let mut lines: Vec<(u32, String)> = Vec::new();
    let mut replaced = Vec::new();
    let mut ids = Vec::new();
    for member in &set.members {
        let value = member.name.as_deref().and_then(wanted_for);
        match (value, &member.slots) {
            (Some(value), Some(slots)) if slots.len() > 1 && said(nominal(member)) != said(Some(value)) => {
                replaced.push(member.id);
                let id = pass.allocate()?;
                lines.push((id, format!("#{id}=IFCPROPERTYSINGLEVALUE({},{},{value},$);", slots[0], slots[1])));
                ids.push(id);
            }
            _ => ids.push(member.id),
        }
    }
    for name in missing {
        let Some(value) = wanted_for(name).filter(|value| *value != "$") else { continue };
        let id = pass.allocate()?;
        lines.push((id, format!("#{id}=IFCPROPERTYSINGLEVALUE('{name}',$,{value},$);")));
        ids.push(id);
    }
    if lines.is_empty() {
        return Ok(());
    }
    let list = ids.iter().map(|id| format!("#{id}")).collect::<Vec<_>>().join(",");
    let slot = slot::IfcPropertySet::HAS_PROPERTIES.index();
    let Some(line) = replace_argument(&set.line, slot, &format!("({list})")) else { return Ok(()) };
    // The set's own line leaves the source pass and is written here instead; a replaced property goes with it unless
    // another set lists it (`retain_shared_atoms`).
    pass.skip.insert(set.id);
    pass.skip.extend(replaced);
    pass.georef_lines.append(&mut lines);
    pass.georef_lines.push((set.id, line));
    Ok(())
}
