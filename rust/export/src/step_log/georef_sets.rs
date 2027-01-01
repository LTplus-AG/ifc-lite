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
use rustc_hash::FxHashMap;

use crate::schema_structural_links::slot_ref;
use crate::step_text::quoted;

use super::georef_set_members::{
    conversion_values, final_conversion, final_line, nominal, read_members, said, source_crs_name, text, Member, Said, Wanted,
};
use super::georef_set_units::{length_unit, set_factors, LengthUnit, MapUnit};
use super::lines::{read_slots, replace_argument};
use super::live_members::{current_line, current_set_name};
use super::pass::Pass;
use super::values::Unwritable;
use super::wire::GeorefMutations;

const CRS_TEXTS: [&str; 6] = ["Name", "Description", "GeodeticDatum", "VerticalDatum", "MapProjection", "MapZone"];
const CRS_DETAILS: [(&str, &str, usize); 5] = [
    ("Description", "description", slot::IfcProjectedCRS::DESCRIPTION.index()),
    ("GeodeticDatum", "geodeticDatum", slot::IfcProjectedCRS::GEODETIC_DATUM.index()),
    ("VerticalDatum", "verticalDatum", slot::IfcProjectedCRS::VERTICAL_DATUM.index()),
    ("MapProjection", "mapProjection", slot::IfcProjectedCRS::MAP_PROJECTION.index()),
    ("MapZone", "mapZone", slot::IfcProjectedCRS::MAP_ZONE.index()),
];

const SESSION_EDITED: &str = "they were edited in this session and are written as edited.";
const NOT_THE_SAME_KIND: &str =
    "they describe a rigid operation or a geographic coordinate reference system, which cannot hold a map conversion.";
const NO_UNIT: &str = "the length unit of the map coordinates cannot be named or read.";
const NOT_REWRITABLE: &str =
    "one of their properties cannot be read, or states its value as something other than an IfcPropertySingleValue.";
const OTHER_COPIES: &str = "another set of the same name states another georeference.";
const EXPLICIT_UNIT: &str = "one of their georeferencing properties carries its own Unit.";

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

    /// `canTake`: whether every member can be read, and each one `wanted` names is the single value a rewrite writes.
    fn can_take(&self, wanted: &[(&'static str, String)]) -> bool {
        self.members.iter().all(|m| match (&m.ty, &m.name) {
            (None, _) => false,
            (Some(ty), Some(name)) => {
                !wanted.iter().any(|(n, _)| n == name)
                    || (ty == "IFCPROPERTYSINGLEVALUE" && m.slots.as_ref().is_some_and(|slots| slots.len() == 4))
            }
            (Some(_), None) => true,
        })
    }
}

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

fn set_names(sets: &[SetRecord]) -> Vec<String> {
    let mut names = Vec::new();
    for set in sets {
        push_new(&mut names, set.key.name().to_string());
    }
    names
}

fn collect_sets<'a>(
    pass: &mut Pass<'_, '_>,
    regenerated: impl Iterator<Item = &'a str>,
) -> Result<Option<Vec<SetRecord>>, Unwritable> {
    let mut edited: Vec<String> = Vec::new();
    for name in regenerated.filter(|name| Key::of(name).is_some()) {
        push_new(&mut edited, name.to_string());
    }
    let mut sets: Vec<SetRecord> = Vec::new();
    let mut unreadable: Vec<String> = Vec::new();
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
        let line = current_line(pass, id)?.map(Cow::into_owned);
        let members = line.as_deref().map(|line| read_members(pass, line)).transpose()?.flatten();
        match (line, members) {
            // A direct member edit bypasses setProperty, including after reattachment.
            (_, Some(members)) if members.iter().any(|m| pass.overlay.has_record_edits(m.id)) => push_new(&mut edited, name),
            (Some(line), Some(members)) => sets.push(SetRecord { id, key, line, members }),
            _ => push_new(&mut unreadable, key.name().to_string()),
        }
    }
    let mut present = set_names(&sets);
    if !edited.is_empty() {
        for name in present {
            push_new(&mut edited, name);
        }
        leave(pass, &edited, SESSION_EDITED);
        return Ok(None);
    }
    if !unreadable.is_empty() {
        for name in unreadable {
            push_new(&mut present, name);
        }
        leave(pass, &present, NOT_REWRITABLE);
        return Ok(None);
    }
    Ok((!sets.is_empty()).then_some(sets))
}

/// `updateGeoreferencingPropertySets`. `regenerated` holds the names of the
/// property sets the session's own edits rewrite.
pub(crate) fn update<'a>(
    pass: &mut Pass<'_, '_>,
    g: &GeorefMutations,
    regenerated: impl Iterator<Item = &'a str>,
) -> Result<(), Unwritable> {
    if pass.georef_lines.is_empty()
        && g.map_conversion.as_ref().is_none_or(serde_json::Map::is_empty)
        && g.projected_crs.as_ref().is_none_or(serde_json::Map::is_empty)
    {
        return Ok(());
    }
    let Some(conversion) = final_conversion(pass)? else { return Ok(()) };
    let Some(crs_id) = conversion.get(slot::IfcCoordinateOperation::TARGET_CRS.index()).and_then(|s| slot_ref(s)) else {
        return Ok(());
    };

    let Some(sets) = collect_sets(pass, regenerated)? else { return Ok(()) };
    let present = set_names(&sets);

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
    let requested_unit = g.projected_crs.as_ref().and_then(|c| c.get("mapUnit"));
    let unit = unit_ref.and_then(|id| length_unit(pass, id));
    let source_crs = conversion.get(slot::IfcCoordinateOperation::SOURCE_CRS.index()).and_then(|s| slot_ref(s));
    let factors_of = |set: Option<u32>| {
        resolve_unit_factors(pass, projected, (source_crs, set), unit_ref.is_some(), requested_unit.is_some(), unit.as_ref())
    };
    // Each operation set in the unit of its own project: two of them need not be in the same one.
    let in_use = sets.iter().filter(|set| operation.contains(&set.key));
    let factors: Option<FxHashMap<u32, (f64, f64)>> = in_use.map(|set| Some((set.id, factors_of(Some(set.id))?))).collect();
    let Some(factors) = factors.filter(|_| !operation.is_empty() || factors_of(None).is_some()) else {
        leave(pass, &present, NO_UNIT);
        return Ok(());
    };

    let target = ("TargetCRS", text(crs.first(), "Name"));
    let mut naming: FxHashMap<u32, Wanted> = FxHashMap::default();
    for (&set, &own) in &factors {
        let mut values = conversion_values(&conversion, own)?;
        values.push(target.clone());
        naming.insert(set, values);
    }
    let mut reference: Wanted = CRS_TEXTS.iter().enumerate().map(|(i, name)| (*name, text(crs.get(i), name))).collect();
    let label = unit.and_then(|u| u.label).map_or_else(|| "$".to_string(), |label| format!("IFCLABEL({})", quoted(&label)));
    reference.push(("MapUnit", label));

    let source_name = source_crs_name(pass, crs_id);
    let crs_edited = edited_crs_details(pass, g, crs_id);
    let wanted_for = |set: &SetRecord| -> Option<Wanted> {
        if set.key == Key::Projected {
            Some(crs_wanted(set, &reference, source_name.as_ref(), &crs_edited))
        } else {
            naming.get(&set.id).cloned()
        }
    };

    // Before anything is rewritten: a value in another form (IfcPropertyListValue, ...) holds more than one value could keep.
    if sets.iter().any(|set| wanted_for(set).is_some_and(|wanted| !set.can_take(&wanted))) {
        leave(pass, &present, NOT_REWRITABLE);
        return Ok(());
    }

    if sets.iter().any(|set| {
        wanted_for(set).is_some_and(|wanted| {
            set.members.iter().any(|member| {
                member.name.as_deref().is_some_and(|name| wanted.iter().any(|(key, _)| *key == name)) && member.has_unit()
            })
        })
    }) {
        leave(pass, &present, EXPLICIT_UNIT);
        return Ok(());
    }

    // The set that takes a value neither operation set has yet: the plain one, which readers prefer. A set in another
    // unit does not complete it (`sets_share_length_unit` in ifc-lite-core).
    let home = operation.last().copied();
    let own = |key: Key| first(key).map(|at| &sets[at]).map(|set| (set, factors.get(&set.id)));
    let home_factors = home.and_then(own).map(|(_, own)| own);
    let completing: Vec<&SetRecord> =
        operation.iter().filter_map(|&key| own(key)).filter(|(_, own)| Some(*own) == home_factors).map(|(set, _)| set).collect();
    let stated = |name: &str| (projected && name == "TargetCRS") || completing.iter().any(|set| set.has(name));
    let mut others = false;
    let mut retained_members = Vec::new();
    for (at, set) in sets.iter().enumerate() {
        let Some(set_wanted) = wanted_for(set) else { continue };
        let lead = first(set.key).unwrap_or(at);
        if lead != at && !same_values(set, &sets[lead]) {
            others = true;
            continue;
        }
        let missing: Vec<&str> = if set.key == Key::Projected {
            set_wanted.iter().map(|(name, _)| *name).filter(|name| !set.has(name)).collect()
        } else if home == Some(set.key) {
            set_wanted.iter().map(|(name, _)| *name).filter(|name| !stated(name)).collect()
        } else {
            Vec::new()
        };
        retained_members.extend(rewrite_set(pass, set, &set_wanted, &missing)?);
    }
    // These containers leave the source pass. Keep atoms their replacement lines
    // still name after every rewrite has nominated its omissions.
    for id in retained_members {
        pass.skip.remove(&id);
    }
    if others {
        leave(pass, &present, OTHER_COPIES);
    }
    Ok(())
}

/// `set_factors` of the written conversion, `None` where its map unit cannot be named or read.
fn resolve_unit_factors(
    pass: &Pass<'_, '_>,
    projected: bool,
    (source_crs, set): (Option<u32>, Option<u32>),
    has_unit: bool,
    requested_unit: bool,
    unit: Option<&LengthUnit>,
) -> Option<(f64, f64)> {
    let map_unit = match unit {
        _ if !has_unit && !requested_unit => MapUnit::Project,
        Some(unit) if !projected || unit.label.is_some() => MapUnit::Metres(unit.metres),
        _ => return None,
    };
    set_factors(pass, source_crs, set, map_unit, projected)
}

fn edited_crs_details(pass: &Pass<'_, '_>, g: &GeorefMutations, crs_id: u32) -> Vec<&'static str> {
    CRS_DETAILS
        .iter()
        .filter(|&&(attr, key, idx)| {
            g.projected_crs.as_ref().is_some_and(|c| c.contains_key(key))
                || pass.attribute_edits(crs_id).is_some_and(|edits| edits.iter().any(|(n, _)| n == attr))
                || pass.overlay.positionals(crs_id).iter().any(|(i, _)| *i == idx)
        })
        .map(|&(attr, _, _)| attr)
        .collect()
}

/// Preserve optional CRS-set details when the record leaves them unset for the same CRS and the edit did not clear them.
fn crs_wanted(set: &SetRecord, reference: &[(&'static str, String)], source_name: Option<&String>, edited: &[&str]) -> Wanted {
    let final_name = reference.iter().find(|(n, _)| *n == "Name").map(|(_, v)| v);
    let set_name = set.members.iter().find(|m| m.name.as_deref() == Some("Name")).and_then(nominal);
    let same_crs = match said(set_name) {
        Said::Nothing => said(source_name) == said(final_name),
        current => current == said(final_name),
    };
    if !same_crs {
        return reference.to_vec();
    }
    reference
        .iter()
        .filter(|(name, value)| !(value == "$" && CRS_DETAILS.iter().any(|(d, _, _)| d == name) && !edited.contains(name)))
        .cloned()
        .collect()
}

fn same_values(a: &SetRecord, b: &SetRecord) -> bool {
    a.members.len() == b.members.len()
        && a.members.iter().zip(&b.members).all(|(x, y)| x.name == y.name && said(nominal(x)) == said(nominal(y)))
}

/// `rewriteSet`: `set` with the `wanted` values, adding those in `missing`; nothing when it already says them.
fn rewrite_set(
    pass: &mut Pass<'_, '_>,
    set: &SetRecord,
    wanted: &[(&'static str, String)],
    missing: &[&str],
) -> Result<Vec<u32>, Unwritable> {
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
        return Ok(Vec::new());
    }
    let list = ids.iter().map(|id| format!("#{id}")).collect::<Vec<_>>().join(",");
    let slot = slot::IfcPropertySet::HAS_PROPERTIES.index();
    let Some(line) = replace_argument(&set.line, slot, &format!("({list})")) else { return Ok(Vec::new()) };
    // The set's own line leaves the source pass and is written here instead; a replaced property goes with it unless
    // another set lists it (`retain_shared_atoms`).
    pass.skip.insert(set.id);
    pass.skip.extend(replaced);
    pass.georef_lines.append(&mut lines);
    pass.georef_lines.push((set.id, line));
    Ok(ids)
}
