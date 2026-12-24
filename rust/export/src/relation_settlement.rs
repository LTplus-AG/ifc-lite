// SPDX-License-Identifier: MPL-2.0
//! Which `IfcRelDefinesByProperties` names a property set in IFC2X3, where one
//! relation at most may (`IfcPropertySetDefinition.PropertyDefinitionOf` is
//! `SET [0:1]`, #14635). The twin of `relation-set-settlement.ts`, and the one
//! rule the mutation-log, plain and merged writers share.
//!
//! In the order of the file, each relation takes the first of its sets that no
//! earlier one took, and keeps its record and GlobalId for it. One left without
//! a set is not written. A set left without a relation gets a new one beside
//! the first that named it. Whatever names a set lists every element that carries it.

use std::collections::{HashMap, HashSet};

/// What an `IfcRelDefinesByProperties` names.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct DefinedRelation {
    pub(crate) related: Vec<u32>,
    pub(crate) set_ids: Vec<u32>,
}

/// A relation in the order it is written, with what it names before it is settled.
pub(crate) struct NamedSets {
    pub(crate) rel: u32,
    pub(crate) groups: Vec<DefinedRelation>,
}

/// A set, the elements that carry it, and the first relation that named it.
struct Carrier {
    part: DefinedRelation,
    first: u32,
}

/// The place of a set among the relations: the relation's, then the one beside it.
type Place = (usize, usize);

pub(crate) struct Settlement {
    carriers: Vec<Carrier>,
    /// Relation -> the carrier its own line names.
    own: HashMap<u32, usize>,
    /// Relation -> the carriers that get a new relation beside it.
    added: HashMap<u32, Vec<usize>>,
}

/// Which of `relations` take part: those over several sets, over a set another one names, or listing an element twice.
pub(crate) fn involved<'r>(relations: impl Iterator<Item = &'r DefinedRelation>) -> Vec<bool> {
    let relations: Vec<_> = relations.collect();
    let shared = shared_sets(relations.iter().copied());
    relations
        .iter()
        .map(|r| r.set_ids.len() > 1 || r.set_ids.iter().any(|id| shared.contains(id)) || r.related.iter().collect::<HashSet<_>>().len() < r.related.len())
        .collect()
}

/// The sets that two of `relations` name; each relation lists a set once.
pub(crate) fn shared_sets<'r>(relations: impl Iterator<Item = &'r DefinedRelation>) -> HashSet<u32> {
    let mut seen = HashSet::new();
    relations.flat_map(|r| &r.set_ids).copied().filter(|&id| !seen.insert(id)).collect()
}

/// Whether the list `related` holds every element of `own`, each once: the relation can then keep its own spelling of it.
pub(crate) fn lists_all(related: &[u32], own: &DefinedRelation) -> bool {
    let listed: HashSet<u32> = related.iter().copied().collect();
    listed.len() == related.len() && own.related.iter().all(|id| listed.contains(id))
}

impl Settlement {
    /// Settle `relations`, given in the order they are written, one group per set.
    pub(crate) fn of(relations: &[NamedSets]) -> Self {
        let mut carriers: Vec<Carrier> = Vec::new();
        let mut at: HashMap<u32, usize> = HashMap::new();
        let mut listed: HashSet<(usize, u32)> = HashSet::new();
        let mut own = HashMap::new();
        let mut taken = HashSet::new();
        for NamedSets { rel, groups } in relations {
            for group in groups {
                let Some(&set) = group.set_ids.first() else { continue };
                let carrier = *at.entry(set).or_insert_with(|| {
                    carriers.push(Carrier { part: DefinedRelation { related: Vec::new(), set_ids: vec![set] }, first: *rel });
                    carriers.len() - 1
                });
                let related = &mut carriers[carrier].part.related;
                related.extend(group.related.iter().copied().filter(|&id| listed.insert((carrier, id))));
                if !own.contains_key(rel) && taken.insert(carrier) {
                    own.insert(*rel, carrier);
                }
            }
        }
        let mut added: HashMap<u32, Vec<usize>> = HashMap::new();
        for (carrier, Carrier { first, .. }) in carriers.iter().enumerate() {
            if !taken.contains(&carrier) {
                added.entry(*first).or_default().push(carrier);
            }
        }
        Settlement { carriers, own, added }
    }

    /// What `rel`'s own line names; `None` when the relation is not written.
    pub(crate) fn own(&self, rel: u32) -> Option<&DefinedRelation> {
        self.own.get(&rel).map(|&at| &self.carriers[at].part)
    }

    /// The relations to write right after `rel`.
    pub(crate) fn added(&self, rel: u32) -> impl Iterator<Item = &DefinedRelation> {
        self.added.get(&rel).into_iter().flatten().map(|&at| &self.carriers[at].part)
    }

    /// Set -> the relation it stands with, and its place there.
    fn homes(&self) -> HashMap<u32, (u32, usize)> {
        let own = self.own.iter().map(|(&rel, &at)| (at, (rel, 0)));
        let added = self.added.iter().flat_map(|(&rel, parts)| parts.iter().enumerate().map(move |(i, &at)| (at, (rel, i + 1))));
        own.chain(added).map(|(at, home)| (self.carriers[at].part.set_ids[0], home)).collect()
    }

    /// `swappedSetWarnings`: one warning for each name that two sets of an
    /// element share which change places. A reader takes the sets in the order
    /// of their relations, and an edit by name reaches the first one. `all` is
    /// only called when a set has moved, and gives every relation written, in
    /// file order; `name_of` says what a set is, as [`set_label`] spells it.
    pub(crate) fn swapped_sets(&self, settled: &[NamedSets], all: impl FnOnce() -> Vec<NamedSets>, mut name_of: impl FnMut(u32) -> Option<String>) -> Vec<String> {
        let homes = self.homes();
        let mut affected: HashSet<u32> = HashSet::new();
        for NamedSets { rel, groups } in settled {
            for group in groups.iter().filter(|g| g.set_ids.iter().any(|id| homes.get(id).is_some_and(|home| home.0 != *rel))) {
                affected.extend(&group.related);
            }
        }
        if affected.is_empty() {
            return Vec::new();
        }
        let relations = all();
        let position: HashMap<u32, usize> = relations.iter().enumerate().map(|(i, r)| (r.rel, i)).collect();
        let movable: HashSet<u32> = settled.iter().map(|r| r.rel).collect();
        // Element -> its sets in the order they were read, each with its place once settled.
        let mut placed: Vec<(u32, Vec<(u32, Place)>)> = Vec::new();
        let mut at: HashMap<u32, usize> = HashMap::new();
        for (i, NamedSets { rel, groups }) in relations.iter().enumerate() {
            for (part, DefinedRelation { related, set_ids }) in groups.iter().enumerate() {
                for &element in related.iter().filter(|id| affected.contains(id)) {
                    let slot = *at.entry(element).or_insert_with(|| {
                        placed.push((element, Vec::new()));
                        placed.len() - 1
                    });
                    for (k, set) in set_ids.iter().enumerate() {
                        let home = homes.get(set).filter(|_| movable.contains(rel));
                        let place = home.map_or((i, part + k), |(to, part)| (position.get(to).copied().unwrap_or(i), *part));
                        match placed[slot].1.iter_mut().find(|(id, _)| id == set) {
                            Some((_, known)) => *known = place.min(*known),
                            None => placed[slot].1.push((*set, place)),
                        }
                    }
                }
            }
        }
        let mut names: HashMap<u32, Option<String>> = HashMap::new();
        let mut swapped: Vec<(String, Vec<u32>)> = Vec::new();
        for (element, sets) in placed.iter().filter(|(_, sets)| sets.len() > 1) {
            // Name -> the place of its last set, and whether it is reported.
            let mut last: HashMap<String, (Place, bool)> = HashMap::new();
            for (set, place) in sets {
                let Some(name) = names.entry(*set).or_insert_with(|| name_of(*set)).clone() else { continue };
                let (previous, reported) = last.get(&name).copied().unwrap_or((*place, false));
                let swaps = *place < previous && !reported;
                if swaps {
                    match swapped.iter_mut().find(|(known, _)| *known == name) {
                        Some((_, elements)) => elements.push(*element),
                        None => swapped.push((name.clone(), vec![*element])),
                    }
                }
                last.insert(name, (*place, reported || swaps));
            }
        }
        swapped.iter().map(|(name, elements)| swap_warning(name, elements)).collect()
    }
}

/// What a warning calls the set named `name`.
pub(crate) fn set_label(quantity: bool, name: &str) -> String {
    format!("{} sets named \"{name}\"", if quantity { "quantity" } else { "property" })
}

fn swap_warning(name: &str, elements: &[u32]) -> String {
    const NAMED_ELEMENTS: usize = 10;
    let list: Vec<String> = elements.iter().take(NAMED_ELEMENTS).map(|id| format!("#{id}")).collect();
    let more = elements.len().saturating_sub(NAMED_ELEMENTS);
    let more = if more > 0 { format!(" and {more} more") } else { String::new() };
    format!(
        "IFC2X3 lets only one relation name a set, so the {name} changed places on {}{more}. All of them were written, but an edit by that name can now reach a different one.",
        list.join(", ")
    )
}
