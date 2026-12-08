// SPDX-License-Identifier: MPL-2.0
//! Copy-on-write for property and quantity sets an edit reaches through a
//! SHARED `IfcRelDefinesByProperties` (`step-pset-copy-on-write.ts`, #5794).
//!
//! The edited element gets its own regenerated set and relation (the
//! generation phase writes both), it leaves the shared relation's
//! `RelatedObjects`, and every other element keeps the original set. A
//! relation is withheld only when no element this export writes is left on
//! it, and a set only when no surviving relation or type object names it
//! (#12647). The regenerated copy references the source
//! member atom of every property the session did not edit, so list,
//! enumerated, bounded, table, reference and complex members keep their class.

use std::collections::{HashMap, HashSet};

use crate::step_text::quoted;

use super::collect::is_type_class;
use super::generate::AMBIGUOUS_ENUM_MEMBER;
use super::jsval::JsVal;
use super::pass::Pass;
use super::readers;
use super::refilter::detach_related_objects;

/// Property name -> source member atom ids in set order, per regenerated set name.
pub(crate) type SourceMembers = HashMap<String, HashMap<String, Vec<u32>>>;
/// Edited property name -> each occurrence's source `Unit` reference in set order, per regenerated set name.
pub(crate) type SourceUnits = HashMap<String, HashMap<String, Vec<Option<u32>>>>;

/// `IfcProperty.Name`: a positional edit of this slot renames the member.
pub(crate) const PROPERTY_NAME_SLOT: usize = 0;
/// `IfcPropertyEnumeration.EnumerationValues`: a positional edit of this slot
/// changes what the enumeration allows.
const ENUMERATION_VALUES_SLOT: usize = 1;
/// `IfcPropertyEnumeration.Unit`: a positional edit of this slot changes the enumeration's unit.
const ENUMERATION_UNIT_SLOT: usize = 2;
/// `IfcPropertyEnumeratedValue.EnumerationReference` in every bundled schema.
const ENUMERATION_REFERENCE_SLOT: usize = 3;

/// `attributeEdit`: the session's edit of attribute `name` (slot `slot`) of `id`, positional before named as the
/// writer applies them, as its string value (`Some(None)` for any other value); `None` when none.
pub(crate) fn attribute_edit<'p>(pass: &'p Pass<'_, '_>, id: u32, slot: usize, name: &str) -> Option<Option<&'p str>> {
    match pass.overlay.positionals(id).iter().find(|(s, _)| *s == slot) {
        Some((_, v)) => Some(v.as_str()),
        None => pass.overlay.attributes.get(&id)?.iter().find(|(n, _)| n == name).map(|(_, v)| Some(v.as_str())),
    }
}

/// The session edited attribute `name` (slot `slot`) of `id`, positionally or by name.
fn attribute_edited(pass: &Pass<'_, '_>, id: u32, slot: usize, name: &str) -> bool {
    attribute_edit(pass, id, slot, name).is_some()
}

/// A source member's name: the one the session gave it in `renamed`, else its source `Name`.
fn member_name<'a>(renamed: Option<&'a HashMap<u32, String>>, member: u32, attrs: &'a [JsVal]) -> Option<&'a str> {
    renamed.and_then(|r| r.get(&member)).map(String::as_str).or_else(|| attrs.first().and_then(JsVal::as_str))
}

/// An edited `IfcPropertyEnumeratedValue`'s enumeration: its reference, member
/// tokens, optional unedited `Unit` reference (slot 2), and any edit-declared
/// `IfcValue` wrapper (`Some(Some(dt))` explicit, `Some(None)` none declared,
/// `None` direct caller falling back to `prop.data_type`).
pub(crate) struct SourceEnumeration {
    pub(crate) reference: u32,
    pub(crate) tokens: HashMap<String, String>,
    pub(crate) unit_ref: Option<u32>,
    pub(crate) declared_data_type: Option<Option<String>>,
}

/// Property name -> its enumeration, per regenerated set name.
pub(crate) type SourceEnums = HashMap<String, HashMap<String, SourceEnumeration>>;

/// The shared sets one collection pass has taken an edited owner off.
#[derive(Default)]
pub(crate) struct SharedSetDetachments {
    /// `(rel, set, detached elements)`, in first-detach order.
    by_rel: Vec<(u32, u32, HashSet<u32>)>,
    /// Type-owned set -> the type objects whose own copy replaces it.
    type_owned: Vec<(u32, HashSet<u32>)>,
}

impl SharedSetDetachments {
    /// `detach`: `entity` gets its own copy of the set `rel` relates it to.
    pub(crate) fn detach(&mut self, rel: u32, set: u32, entity: u32) {
        match self.by_rel.iter_mut().find(|(r, _, _)| *r == rel) {
            Some(entry) => {
                entry.2.insert(entity);
            }
            None => self.by_rel.push((rel, set, HashSet::from([entity]))),
        }
    }

    /// `withholdTypeOwned`: type object `ty` drops `set` from `HasPropertySets`.
    pub(crate) fn withhold_type_owned(&mut self, set: u32, ty: u32) {
        match self.type_owned.iter_mut().find(|(s, _)| *s == set) {
            Some(entry) => {
                entry.1.insert(ty);
            }
            None => self.type_owned.push((set, HashSet::from([ty]))),
        }
    }

    /// `settle`, on the export's own omission predicate (`isOmittedFromPassOutput`).
    pub(crate) fn settle(
        self,
        pass: &mut Pass<'_, '_>,
        related_by_rel: &HashMap<u32, Vec<u32>>,
        rels_by_entity: &HashMap<u32, Vec<(u32, u32)>>,
    ) {
        // Every touched set is a candidate; it is withheld only once no
        // surviving relation or type object names it (#9296, #12647).
        let mut candidates: HashSet<u32> = self.type_owned.iter().map(|(set, _)| *set).collect();
        let mut still_named: HashSet<u32> = HashSet::new();
        let mut touched_rels: HashSet<u32> = HashSet::new();
        for (rel, set, detached) in self.by_rel {
            touched_rels.insert(rel);
            candidates.insert(set);
            let related = related_by_rel.get(&rel).map(Vec::as_slice).unwrap_or(&[]);
            if related.iter().any(|id| !detached.contains(id) && !pass.is_omitted(*id)) {
                pass.detached.insert(rel, detached);
                still_named.insert(set);
                continue;
            }
            pass.skip.insert(rel);
        }
        // A set a narrowed relation keeps needs no scan: the usual case for a shared set.
        candidates.retain(|set| !still_named.contains(set));
        if candidates.is_empty() {
            return;
        }
        let owners_of = |set: u32| self.type_owned.iter().find(|(s, _)| *s == set).map(|(_, o)| o);
        for (&entity, rels) in rels_by_entity {
            if pass.is_omitted(entity) {
                continue;
            }
            for &(rel, set) in rels {
                if touched_rels.contains(&rel) || !candidates.contains(&set) {
                    continue;
                }
                if !pass.skip.contains(&rel) {
                    still_named.insert(set);
                }
            }
        }
        candidates.retain(|set| !still_named.contains(set));
        if candidates.is_empty() {
            return;
        }
        let live: Vec<u32> = pass
            .src
            .order
            .iter()
            .copied()
            .chain(pass.overlay.new_entities.iter().map(|e| e.express_id))
            .collect();
        for ty in live {
            if pass.is_omitted(ty) || !pass.type_of(ty).is_some_and(|t| is_type_class(&t)) {
                continue;
            }
            for set in super::collect::type_owned_ids(pass, ty) {
                if candidates.contains(&set) && !owners_of(set).is_some_and(|o| o.contains(&ty)) {
                    still_named.insert(set);
                }
            }
        }
        for set in candidates {
            if !still_named.contains(&set) {
                withhold(pass, set);
            }
        }
    }
}

/// Withhold a source set and its member atoms.
fn withhold(pass: &mut Pass<'_, '_>, set: u32) {
    pass.skip.insert(set);
    if let Some(line) = pass.src.line(set) {
        pass.skip.extend(readers::property_ids_in_set(&line));
    }
}

/// `unmodifiedSourceMembers`: property name -> source member atoms, for every
/// live member of `set` whose property the session left unedited on `entity`,
/// a renamed member under its `renamed` name. A repeated name keeps every
/// occurrence in set order.
pub(crate) fn unmodified_source_members(pass: &Pass<'_, '_>, entity: u32, set_name: &str, set: u32, renamed: Option<&HashMap<u32, String>>) -> HashMap<String, Vec<u32>> {
    let mut members: HashMap<String, Vec<u32>> = HashMap::new();
    let Some(line) = pass.src.line(set) else { return members };
    for member in readers::property_ids_in_set(&line) {
        if pass.overlay.tombstones.contains(&member) {
            continue;
        }
        let Some((_, attrs)) = pass.src.entity(member) else { continue };
        let Some(name) = member_name(renamed, member, &attrs) else { continue };
        if pass.overlay.props.contains_key(&(entity, set_name.to_string(), name.to_string())) {
            continue;
        }
        members.entry(name.to_string()).or_default().push(member);
    }
    members
}

/// What `name`'s next occurrence in one regenerated set reuses from `lists` (`liveSourceIds(name)[occurrence]`).
pub(crate) fn next_occurrence<'n, T: Copy>(lists: Option<&HashMap<String, Vec<T>>>, seen: &mut HashMap<&'n str, usize>, name: &'n str) -> Option<T> {
    let items = lists?.get(name)?;
    let occurrence = seen.entry(name).or_insert(0);
    *occurrence += 1;
    items.get(*occurrence - 1).copied()
}

/// `editedSourceEnumerations`: property name -> the enumeration of each member
/// of `set` that is an `IfcPropertyEnumeratedValue` the session edited. Only
/// enumerations of string members are carried; anything else, a name several
/// source members share (one name-based edit reaches all of them) or a member
/// the session renamed (a property added under its old name is not it) is left
/// to the single-value path.
pub(crate) fn edited_source_enumerations(
    pass: &Pass<'_, '_>,
    entity: u32,
    set_name: &str,
    set: u32,
    renamed: Option<&HashMap<u32, String>>,
) -> HashMap<String, SourceEnumeration> {
    let mut found = HashMap::new();
    let Some(line) = pass.src.line(set) else { return found };
    let mut seen: HashSet<String> = HashSet::new();
    for member in readers::property_ids_in_set(&line) {
        let Some((ty, attrs)) = pass.src.entity(member) else { continue };
        let Some(name) = member_name(renamed, member, &attrs) else { continue };
        // One name-based edit reaches every member of that name, so no one of them can say whose enumeration it keeps.
        if !seen.insert(name.to_string()) {
            found.remove(name);
            continue;
        }
        if !ty.eq_ignore_ascii_case("IFCPROPERTYENUMERATEDVALUE") {
            continue;
        }
        let Some(edit) = pass.overlay.props.get(&(entity, set_name.to_string(), name.to_string())) else {
            continue;
        };
        let declared_data_type = Some(
            edit.data_type
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_ascii_uppercase),
        );
        let Some(reference) = attrs.get(ENUMERATION_REFERENCE_SLOT).and_then(JsVal::as_num).map(|n| n as u32) else { continue };
        // A member renamed where the base kept its source name is not the property edited under that name; one whose own EnumerationReference it edited names another enumeration than the source's.
        if (!renamed.is_some_and(|r| r.contains_key(&member)) && attribute_edited(pass, member, PROPERTY_NAME_SLOT, "Name")) || attribute_edited(pass, member, ENUMERATION_REFERENCE_SLOT, "EnumerationReference") {
            continue;
        }
        // A member the session retyped or deleted is no longer an enumerated value, whatever its source type says: an explicit retype stays a single value.
        if pass.overlay.tombstones.contains(&member) || pass.overlay.retypes.contains_key(&member) {
            continue;
        }
        // An enumeration whose values the same session edited, retyped or deleted is not the one in the source.
        if pass.overlay.tombstones.contains(&reference)
            || pass.overlay.retypes.contains_key(&reference)
            || attribute_edited(pass, reference, ENUMERATION_VALUES_SLOT, "EnumerationValues")
        {
            continue;
        }
        let Some((_, enum_attrs)) = pass.src.entity(reference) else { continue };
        let Some(members) = enum_attrs.get(ENUMERATION_VALUES_SLOT).and_then(JsVal::as_arr) else { continue };
        let unit_ref = (!attribute_edited(pass, reference, ENUMERATION_UNIT_SLOT, "Unit")).then(|| enum_attrs.get(ENUMERATION_UNIT_SLOT).and_then(JsVal::as_num).map(|n| n as u32)).flatten();
        let mut tokens = HashMap::new();
        let mut writable = true;
        for m in members {
            let typed = m.as_arr().and_then(|p| match p {
                [t, v] => Some((t.as_str()?, v.as_str()?)),
                _ => None,
            });
            match typed {
                Some((t, v)) if matches!(t.to_ascii_uppercase().as_str(), "IFCLABEL" | "IFCTEXT" | "IFCIDENTIFIER" | "IFCDESCRIPTIVEMEASURE" | "IFCDATE" | "IFCDATETIME" | "IFCTIME" | "IFCDURATION") => {
                    let token = format!("{}({})", t.to_ascii_uppercase(), quoted(v));
                    // One string under two wrappers (`IFCLABEL('ON')` and `IFCTEXT('ON')`) cannot say which member an edited value is:
                    // only that string is marked, so a value naming another member still keeps the enumeration.
                    let token = match tokens.get(v) {
                        Some(seen) if *seen != token => AMBIGUOUS_ENUM_MEMBER.to_string(),
                        _ => token,
                    };
                    tokens.insert(v.to_string(), token);
                }
                _ => {
                    writable = false;
                    break;
                }
            }
        }
        if writable && !tokens.is_empty() {
            found.insert(name.to_string(), SourceEnumeration { reference, tokens, unit_ref, declared_data_type });
        }
    }
    found
}

/// `editedSourceMemberUnits`: property name -> the source member's `Unit`
/// reference, for every member the session EDITED without naming a unit of its
/// own. An edit changes the value, not the unit it is measured in, and a
/// regenerated member can only name a length unit from the symbol it carries.
/// A repeated name lists every live occurrence in set order, `None` where that
/// occurrence carries no unit to keep, as the base lists the rows.
pub(crate) fn edited_source_member_units(pass: &Pass<'_, '_>, entity: u32, set_name: &str, set: u32, renamed: Option<&HashMap<u32, String>>) -> HashMap<String, Vec<Option<u32>>> {
    let mut units: HashMap<String, Vec<Option<u32>>> = HashMap::new();
    let Some(line) = pass.src.line(set) else { return units };
    for member in readers::property_ids_in_set(&line) {
        if pass.overlay.tombstones.contains(&member) {
            continue;
        }
        let Some((ty, attrs)) = pass.src.entity(member) else { continue };
        let Some(name) = member_name(renamed, member, &attrs) else { continue };
        let Some(edit) = pass.overlay.props.get(&(entity, set_name.to_string(), name.to_string())) else { continue };
        if edit.unit.is_some() {
            continue;
        }
        let slot = match ty.to_uppercase().as_str() {
            "IFCPROPERTYBOUNDEDVALUE" => Some(4),
            "IFCPROPERTYSINGLEVALUE" | "IFCPROPERTYLISTVALUE" => Some(3),
            _ => None,
        };
        // A member renamed where the base kept its source name is not the property edited under that name.
        let unit = slot.and_then(|s| attrs.get(s)).and_then(JsVal::as_num).map(|n| n as u32).filter(|_| {
            renamed.is_some_and(|r| r.contains_key(&member)) || !attribute_edited(pass, member, PROPERTY_NAME_SLOT, "Name")
        });
        units.entry(name.to_string()).or_default().push(unit);
    }
    units.retain(|_, list| list.iter().any(Option::is_some));
    units
}

/// `reuseSourceMembers` for one element: keyed by set NAME, so a name two
/// distinct source sets share on the element reuses nothing.
#[derive(Default)]
pub(crate) struct ReuseByName {
    pub(crate) members: SourceMembers,
    pub(crate) enums: SourceEnums,
    pub(crate) units: SourceUnits,
    seen: HashMap<String, u32>,
}

impl ReuseByName {
    pub(crate) fn offer(&mut self, pass: &Pass<'_, '_>, regenerated: &HashSet<String>, entity: u32, name: &str, set: u32, renamed: Option<&HashMap<u32, String>>) {
        if !regenerated.contains(name) {
            return;
        }
        match self.seen.get(name) {
            Some(&seen) if seen == set => {}
            Some(_) => {
                self.members.insert(name.to_string(), HashMap::new());
                self.enums.insert(name.to_string(), HashMap::new());
                self.units.insert(name.to_string(), HashMap::new());
            }
            None => {
                self.seen.insert(name.to_string(), set);
                self.members.insert(name.to_string(), unmodified_source_members(pass, entity, name, set, renamed));
                self.enums.insert(name.to_string(), edited_source_enumerations(pass, entity, name, set, renamed));
                self.units.insert(name.to_string(), edited_source_member_units(pass, entity, name, set, renamed));
            }
        }
    }
}

/// `retainReusedSourceMembers`: keep every atom a regenerated copy references.
pub(crate) fn retain_reused_source_members<'m>(pass: &mut Pass<'_, '_>, all: impl Iterator<Item = &'m SourceMembers>) {
    for members in all {
        for id in members.values().flat_map(HashMap::values).flatten() {
            pass.skip.remove(id);
        }
    }
}

/// `detachRelatedObjects`: the elements that got their own copy leave a
/// shared relation's `RelatedObjects`. `None` withholds the line.
pub(crate) fn detach(pass: &Pass<'_, '_>, id: u32, line: String) -> Option<String> {
    match pass.detached.get(&id) {
        Some(detached) => detach_related_objects(&line, detached),
        None => Some(line),
    }
}
