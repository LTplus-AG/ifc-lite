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

use super::collect::is_type_class;
use super::jsval::JsVal;
use super::pass::Pass;
use super::readers;
use super::refilter::detach_related_objects;

/// Source set and relationship candidates by regenerated name.
#[derive(Default)]
pub(crate) struct SourceSets<M> {
    // Use the same name-index map as the base-set lookups. The records carry
    // the per-name state so there is only one index for a set and its members.
    by_name: HashMap<String, usize>,
    records: Vec<Option<SourceSet<M>>>,
}

pub(crate) struct SourceSet<M> {
    pub(crate) set: u32,
    pub(crate) rels: Vec<u32>,
    pub(crate) members: M,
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
        self.records.push(Some(SourceSet { set, rels: rel.into_iter().collect(), members: M::default() }));
        self.records.last_mut()?.as_mut().map(|source| &mut source.members)
    }

    pub(crate) fn get(&self, name: &str) -> Option<&SourceSet<M>> {
        self.records[*self.by_name.get(name)?].as_ref()
    }
}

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

/// Keep an unedited property's source atom, or an edited property's own Unit
/// when the edit leaves it unspecified. The first member with a given name wins.
fn read_source_members(pass: &Pass<'_, '_>, entity: u32, set_name: &str, set: u32, members: &mut PropertyMembers) {
    let Some(line) = pass.src.line(set) else { return };
    let mut seen = HashSet::new();
    for member in readers::property_ids_in_set(&line) {
        let Some((ty, attrs)) = pass.src.entity(member) else { continue };
        let Some(name) = attrs.first().and_then(JsVal::as_str) else { continue };
        if !seen.insert(name.to_string()) {
            continue;
        }
        let Some(edit) = pass.overlay.props.get(&(entity, set_name.to_string(), name.to_string())) else {
            members.atoms.insert(name.to_string(), member);
            continue;
        };
        if edit.unit.is_some() {
            continue;
        }
        let slot = match ty.as_str() {
            "IFCPROPERTYBOUNDEDVALUE" => 4,
            "IFCPROPERTYSINGLEVALUE" | "IFCPROPERTYLISTVALUE" => 3,
            _ => continue,
        };
        if let Some(JsVal::Num(n)) = attrs.get(slot) {
            members.units.insert(name.to_string(), *n as u32);
        }
    }
}

#[derive(Default)]
pub(crate) struct PropertyMembers {
    pub(crate) atoms: HashMap<String, u32>,
    pub(crate) units: HashMap<String, u32>,
}

pub(crate) type ReuseByName = SourceSets<PropertyMembers>;

impl ReuseByName {
    #[inline(never)] // Both relationship and type-owned sets use this collection path.
    pub(crate) fn offer(&mut self, pass: &Pass<'_, '_>, regenerated: &HashSet<String>, entity: u32, name: &str, set: u32, rel: Option<u32>) {
        if !regenerated.contains(name) {
            return;
        }
        if let Some(members) = self.note(name, set, rel) {
            read_source_members(pass, entity, name, set, members);
        }
    }
}

/// `retainReusedSourceMembers`: keep every atom a regenerated copy references.
pub(crate) fn retain_reused_source_members<'m>(pass: &mut Pass<'_, '_>, all: impl Iterator<Item = &'m ReuseByName>) {
    for sets in all {
        for source in sets.records.iter().flatten() {
            for id in source.members.atoms.values() {
                pass.skip.remove(id);
            }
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
