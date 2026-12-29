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
use super::enumerated::AMBIGUOUS_ENUM_MEMBER;
use super::jsval::JsVal;
use super::live_members::LiveMember;
use super::pass::Pass;
use super::readers;
use super::relation_splits::{split_relation, DetachedBySet, RelationIndex, SplitIds};
use super::unit_kind::record_keeps_unit;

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

#[path = "cow_namesakes.rs"]
mod namesakes;
pub(crate) use namesakes::namesake_sources;

/// Source set and relationship candidates by regenerated name.
#[derive(Default)]
pub(crate) struct SourceSets<M> {
    // Use the same name-index map as the base-set lookups. The records carry
    // the per-name state so there is only one index for a set and its members.
    by_name: HashMap<String, usize>,
    records: Vec<Option<SourceSet<M>>>,
    /// The source sets that share their name with another one (#15377).
    namesakes: namesakes::Namesakes<M>,
}

pub(crate) struct SourceSet<M> {
    pub(crate) set: u32,
    pub(crate) rels: Vec<u32>,
    pub(crate) members: M,
    /// A type reaches this set by a relationship only, beside another of its name.
    pub(crate) related_only: bool,
}

impl<M: Default> SourceSets<M> {
    /// Returns a new record only on the first encounter. A second distinct
    /// set with the same name makes the source ambiguous.
    pub(crate) fn note(&mut self, name: &str, set: u32, rel: Option<u32>) -> Option<&mut M> {
        if let Some(&index) = self.by_name.get(name) {
            let slot = &mut self.records[index];
            if let Some(source) = slot {
                if source.set == set {
                    source.rels.extend(rel);
                } else {
                    *slot = None;
                }
            }
            return None;
        }

        self.by_name.insert(name.to_string(), self.records.len());
        self.records.push(Some(SourceSet { set, rels: rel.into_iter().collect(), members: M::default(), related_only: false }));
        self.records.last_mut()?.as_mut().map(|source| &mut source.members)
    }

    pub(crate) fn get(&self, name: &str) -> Option<&SourceSet<M>> {
        self.records[*self.by_name.get(name)?].as_ref()
    }
}

/// The shared sets one collection pass has taken an edited owner off.
#[derive(Default)]
pub(crate) struct SharedSetDetachments {
    /// Each relation with the elements taken off each of its sets, in first-detach order.
    by_rel: Vec<(u32, DetachedBySet)>,
    at: HashMap<u32, usize>,
    /// Type-owned set -> the type objects whose own copy replaces it.
    type_owned: Vec<(u32, HashSet<u32>)>,
}

impl SharedSetDetachments {
    /// `detach`: `entity` gets its own copy of the set `rel` relates it to.
    pub(crate) fn detach(&mut self, rel: u32, set: u32, entity: u32) {
        let at = *self.at.entry(rel).or_insert_with(|| {
            self.by_rel.push((rel, DetachedBySet::new()));
            self.by_rel.len() - 1
        });
        self.by_rel[at].1.entry(set).or_default().insert(entity);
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
    pub(crate) fn settle(self, pass: &mut Pass<'_, '_>, index: &RelationIndex) -> Result<(), super::values::Unwritable> {
        // Every touched set is a candidate; it is withheld only once no
        // surviving relation or type object names it (#9296, #12647).
        let mut candidates: HashSet<u32> = self.type_owned.iter().map(|(set, _)| *set).collect();
        let mut still_named: HashSet<u32> = HashSet::new();
        let mut ids = SplitIds::default();
        for (rel, detached) in &self.by_rel {
            candidates.extend(detached.keys());
            let relation = index.get(*rel);
            let split = relation.and_then(|relation| {
                split_relation(relation, detached, &|id| !pass.is_omitted(id), &mut |part| ids.mint(pass, *rel, part), pass.target_ifc2x3)
            });
            let (Some(relation), Some(split)) = (relation, split) else {
                pass.skip.insert(*rel);
                continue;
            };
            pass.splits.insert(*rel, split);
            let kept = |gone: &HashSet<u32>| relation.related.iter().any(|id| !gone.contains(id) && !pass.is_omitted(*id));
            still_named.extend(detached.iter().filter(|(_, gone)| kept(gone)).map(|(set, _)| *set));
        }
        // A set a narrowed relation keeps needs no scan: the usual case for a shared set.
        candidates.retain(|set| !still_named.contains(set));
        if candidates.is_empty() {
            return Ok(());
        }
        let owners_of = |set: u32| self.type_owned.iter().find(|(s, _)| *s == set).map(|(_, o)| o);
        for (rel, relation) in index.iter() {
            if pass.skip.contains(rel) || relation.related.iter().all(|id| pass.is_omitted(*id)) {
                continue;
            }
            // For a set detached on this relation, the surviving owners were
            // checked above. Other sets on the same relation still have owners.
            let detached = self.at.get(rel).map(|&at| &self.by_rel[at].1);
            for &set in &relation.set_ids {
                if candidates.contains(&set) && detached.is_none_or(|sets| !sets.contains_key(&set)) {
                    still_named.insert(set);
                }
            }
        }
        candidates.retain(|set| !still_named.contains(set));
        if candidates.is_empty() {
            return Ok(());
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
            for set in super::collect::type_owned_ids(pass, ty)? {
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
        Ok(())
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
/// live member whose property the session left unedited on `entity`, in set
/// order, so a repeated name keeps every occurrence.
pub(crate) fn unmodified_source_members(pass: &Pass<'_, '_>, entity: u32, set_name: &str, members: &[LiveMember]) -> HashMap<String, Vec<u32>> {
    let mut found: HashMap<String, Vec<u32>> = HashMap::new();
    for m in members {
        if !pass.overlay.props.contains_key(&(entity, set_name.to_string(), m.name.clone())) {
            found.entry(m.name.clone()).or_default().push(m.id);
        }
    }
    found
}

/// What `name`'s next occurrence in one regenerated set reuses from `lists`, the n-th live member of that name.
pub(crate) fn next_occurrence<'n, T: Copy>(lists: Option<&HashMap<String, Vec<T>>>, seen: &mut HashMap<&'n str, usize>, name: &'n str) -> Option<T> {
    let items = lists?.get(name)?;
    let occurrence = seen.entry(name).or_insert(0);
    *occurrence += 1;
    items.get(*occurrence - 1).copied()
}

/// `editedSourceEnumerations`: property name -> the enumeration of each live
/// member that is an `IfcPropertyEnumeratedValue` the session edited. Only
/// enumerations of string members are carried; anything else, or a name
/// several live members share (one name-based edit reaches all of them), is
/// left to the single-value path.
pub(crate) fn edited_source_enumerations(pass: &Pass<'_, '_>, entity: u32, set_name: &str, members: &[LiveMember]) -> HashMap<String, SourceEnumeration> {
    let mut found = HashMap::new();
    let mut seen: HashSet<&str> = HashSet::new();
    for m in members {
        let (member, name) = (m.id, m.name.as_str());
        // One name-based edit reaches every member of that name, so no one of them can say whose enumeration it keeps.
        if !seen.insert(name) {
            found.remove(name);
            continue;
        }
        let Some(edit) = pass.overlay.props.get(&(entity, set_name.to_string(), name.to_string())) else {
            continue;
        };
        if m.ty != "IFCPROPERTYENUMERATEDVALUE" {
            continue;
        }
        let declared_data_type = Some(
            edit.data_type
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_ascii_uppercase),
        );
        let Some(reference) = m.attrs.get(ENUMERATION_REFERENCE_SLOT).and_then(JsVal::as_num).map(|n| n as u32) else { continue };
        // A member whose own EnumerationReference the session edited is not reused against an enumeration it was pointed at.
        if attribute_edited(pass, member, ENUMERATION_REFERENCE_SLOT, "EnumerationReference") {
            continue;
        }
        // A member the session retyped stays a single value, even one retyped into an enumerated value.
        if pass.overlay.retypes.contains_key(&member) {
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

/// `editedSourceMemberUnits`: property name -> the live member's `Unit`
/// reference as its record carries it, for every member the session EDITED without naming a unit of its
/// own. An edit changes the value, not the unit it is measured in, and a
/// regenerated member can only name a length unit from the symbol it carries.
/// An edit to another kind of measure, or to text, leaves the unit behind (#14996).
/// A repeated name lists every live occurrence in set order, `None` where that
/// occurrence carries no unit to keep, as the rows list them.
pub(crate) fn edited_source_member_units(pass: &Pass<'_, '_>, entity: u32, set_name: &str, members: &[LiveMember]) -> HashMap<String, Vec<Option<u32>>> {
    let mut units: HashMap<String, Vec<Option<u32>>> = HashMap::new();
    for m in members {
        let Some(edit) = pass.overlay.props.get(&(entity, set_name.to_string(), m.name.clone())) else { continue };
        if edit.unit.is_some() {
            continue;
        }
        let ty = m.ty.to_uppercase();
        let slot = match ty.as_str() {
            "IFCPROPERTYBOUNDEDVALUE" => Some(4),
            "IFCPROPERTYSINGLEVALUE" | "IFCPROPERTYLISTVALUE" => Some(3),
            _ => None,
        };
        let slot = slot.filter(|_| record_keeps_unit(&ty, &m.attrs, edit));
        let unit = slot.and_then(|s| m.attrs.get(s)?.as_num()).map(|n| n as u32);
        units.entry(m.name.clone()).or_default().push(unit);
    }
    units.retain(|_, list| list.iter().any(Option::is_some));
    units
}

#[derive(Default)]
pub(crate) struct PropertyMembers {
    /// Property name -> the source atom of each unedited live occurrence, in set order.
    pub(crate) atoms: HashMap<String, Vec<u32>>,
    /// Edited property name -> its enumeration.
    pub(crate) enums: HashMap<String, SourceEnumeration>,
    /// Edited property name -> each live occurrence's source `Unit` reference, in set order.
    pub(crate) units: HashMap<String, Vec<Option<u32>>>,
}

pub(crate) type ReuseByName = SourceSets<PropertyMembers>;

/// Whether set `name` was deleted in the overlay, blocking reuse of its deleted
/// members, enumerations, units, and unwritable member edits by a recreated namesake.
pub(crate) fn is_deleted_self_set(pass: &Pass<'_, '_>, entity: u32, name: &str) -> bool {
    pass.overlay.deleted_psets.contains(&(entity, name.to_string()))
}

impl ReuseByName {
    /// Note source set `set` (reached through `rel`) for regenerated set `name`, reading what it reuses from `live`.
    #[inline(never)] // Kept out of line for the engine WASM size (#12655).
    pub(crate) fn offer(&mut self, pass: &Pass<'_, '_>, entity: u32, name: &str, set: u32, rel: Option<u32>, live: &[LiveMember]) {
        if let Some(members) = self.note(name, set, rel) {
            if is_deleted_self_set(pass, entity, name) {
                // A restored set gives just the members the session's own set left out (`merge_restored`, #15365).
                for member in live.iter().filter(|_| pass.overlay.attachments.is_restored(entity, (set, rel))) {
                    members.atoms.entry(member.name.clone()).or_default().push(member.id);
                }
            } else {
                members.atoms = unmodified_source_members(pass, entity, name, live);
                members.enums = edited_source_enumerations(pass, entity, name, live);
                members.units = edited_source_member_units(pass, entity, name, live);
            }
        }
    }
}

/// `retainReusedSourceMembers`: keep every atom a regenerated copy references.
pub(crate) fn retain_reused_source_members<'m>(pass: &mut Pass<'_, '_>, all: impl Iterator<Item = &'m ReuseByName>) {
    for sets in all {
        for source in sets.records.iter().flatten().chain(sets.namesakes.values()) {
            for id in source.members.atoms.values().flatten() {
                pass.skip.remove(id);
            }
        }
    }
}
