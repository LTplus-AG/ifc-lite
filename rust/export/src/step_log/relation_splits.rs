// SPDX-License-Identifier: MPL-2.0
//! How an `IfcRelDefinesByProperties` is written once some of its elements have
//! their own copy of, or no longer carry, some of its property sets (#14625).
//! The twin of `step-relation-splits.ts`, whose header states the rules:
//!
//! - One relation can name several sets, and an edit takes an element off ONE
//!   of them. That element gets a relation of its own for the sets it keeps,
//!   written right after the original; every other element stays on the
//!   original, which keeps all its sets.
//! - Every relation this export writes or rewrites spells several sets as the
//!   typed `IFCPROPERTYSETDEFINITIONSET((#a,#b))`.
//! - IFC2X3 has no such set: there each set of a relation gets a relation of
//!   its own.

use std::collections::{HashMap, HashSet};

use ifc_lite_core::slot;

use crate::deterministic_global_id;
use crate::step_reference_list::{reference_list, slot_references, typed_property_definitions, unique, with_property_definitions};

use super::generate::source_global_id;
use super::lines::{read_slots, replace_argument};
use super::live_members::current_line;
use super::pass::Pass;
use super::readers;
use super::refilter::without_references;
use super::values::Unwritable;

pub(crate) const RELATION: &str = "IFCRELDEFINESBYPROPERTIES";
const RELATED_OBJECTS: usize = slot::IfcRelDefinesByProperties::RELATED_OBJECTS.index();
const DEFINITION: usize = slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index();

/// What an effective `IfcRelDefinesByProperties` names.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct DefinedRelation {
    pub(crate) related: Vec<u32>,
    pub(crate) set_ids: Vec<u32>,
}

/// A relation's own line after a split, and the relations written beside it.
#[derive(Debug, PartialEq)]
pub(crate) struct RelationSplit {
    /// The related objects the relation's own line gives up.
    leaving: HashSet<u32>,
    /// The sets its own line keeps, or `None` when it keeps them all.
    set_ids: Option<Vec<u32>>,
    /// The relations written beside it, each with its GlobalId.
    parts: Vec<(String, DefinedRelation)>,
}

/// Set id -> the elements taken off it.
pub(crate) type DetachedBySet = HashMap<u32, HashSet<u32>>;

/// `buildRelDefinesByPropertiesIndex`: every effective relation in file order,
/// and element -> the relations (and each of their sets) that relate it.
#[derive(Default)]
pub(crate) struct RelationIndex {
    relations: Vec<(u32, DefinedRelation)>,
    at: HashMap<u32, usize>,
    pub(crate) by_entity: HashMap<u32, Vec<(u32, u32)>>,
}

impl RelationIndex {
    pub(crate) fn build(pass: &Pass<'_, '_>) -> Self {
        let mut index = Self::default();
        for rel in pass.of_type(RELATION) {
            // An edit that cannot be written is refused by the pass that writes
            // the line; until then the source still names its sets.
            let line = current_line(pass, rel).unwrap_or_else(|_| pass.src.line(rel));
            let Some(relation) = line.and_then(|line| read_relation(&line)) else { continue };
            for &entity in &relation.related {
                index.by_entity.entry(entity).or_default().extend(relation.set_ids.iter().map(|&set| (rel, set)));
            }
            index.at.insert(rel, index.relations.len());
            index.relations.push((rel, relation));
        }
        index
    }

    pub(crate) fn get(&self, rel: u32) -> Option<&DefinedRelation> {
        self.at.get(&rel).map(|&at| &self.relations[at].1)
    }

    pub(crate) fn iter(&self) -> impl Iterator<Item = &(u32, DefinedRelation)> {
        self.relations.iter()
    }
}

/// `readRelation`: what a relation's line names, `None` when it names no set.
fn read_relation(line: &str) -> Option<DefinedRelation> {
    let related = readers::related_entities(line);
    if !related.is_empty() {
        if let Some(set) = readers::related_property_set(line) {
            return Some(DefinedRelation { related, set_ids: vec![set] });
        }
    }
    // Several sets, a one-member set, or a comment between the arguments.
    let (_, slots) = read_slots(line)?;
    let set_ids = unique(&slot_references(slots.get(DEFINITION)?));
    (!set_ids.is_empty()).then(|| DefinedRelation { related: slot_references(&slots[RELATED_OBJECTS]), set_ids })
}

/// `splitRelation`: the split of `relation` after `detached`, or `None` when no
/// surviving element is left on any of its sets. `by_set`: one relation per set
/// (IFC2X3). `mint` names each added relation.
pub(crate) fn split_relation(
    relation: &DefinedRelation,
    detached: &DetachedBySet,
    survives: &dyn Fn(u32) -> bool,
    mint: &mut dyn FnMut(&DefinedRelation) -> String,
    by_set: bool,
) -> Option<RelationSplit> {
    let all = unique(&relation.set_ids);
    let related = unique(&relation.related);
    let left = |set: u32, id: u32| detached.get(&set).is_some_and(|gone| gone.contains(&id));
    // A set that is not written is no reason to split; a relation naming
    // nothing else keeps its line for the output filter to judge.
    let written: Vec<u32> = all.iter().copied().filter(|&id| survives(id)).collect();
    let live = if written.is_empty() { all } else { written };
    let mut named = |parts: &mut dyn Iterator<Item = DefinedRelation>| parts.map(|part| (mint(&part), part)).collect();
    if by_set {
        let mut groups = live
            .iter()
            .map(|&set| DefinedRelation { related: related.iter().copied().filter(|&id| survives(id) && !left(set, id)).collect(), set_ids: vec![set] })
            .filter(|group| !group.related.is_empty());
        let own = groups.next()?;
        return Some(RelationSplit {
            leaving: detached.get(&own.set_ids[0]).cloned().unwrap_or_default(),
            set_ids: Some(own.set_ids),
            parts: named(&mut groups),
        });
    }
    // The surviving elements by the sets they lost; those that lost none come first.
    let mut groups = vec![DefinedRelation { related: Vec::new(), set_ids: live.clone() }];
    let mut at: HashMap<Vec<u32>, usize> = HashMap::from([(live.clone(), 0)]);
    let mut leaving = HashSet::new();
    for id in related {
        let set_ids: Vec<u32> = live.iter().copied().filter(|&set| !left(set, id)).collect();
        if set_ids.len() < live.len() {
            leaving.insert(id);
        }
        if set_ids.is_empty() || !survives(id) {
            continue;
        }
        match at.get(&set_ids) {
            Some(&group) => groups[group].related.push(id),
            None => {
                at.insert(set_ids.clone(), groups.len());
                groups.push(DefinedRelation { related: vec![id], set_ids });
            }
        }
    }
    let untouched = !groups[0].related.is_empty();
    let mut groups = groups.into_iter().filter(|group| !group.related.is_empty());
    let own = groups.next()?;
    for id in &own.related {
        leaving.remove(id);
    }
    Some(RelationSplit { leaving, set_ids: (!untouched).then_some(own.set_ids), parts: named(&mut groups) })
}

/// `splitRelationIds`: GlobalIds for the relations a split adds. Each is named
/// from the original's GlobalId and what the relation holds, so exporting the
/// same model twice writes the same one, and the TypeScript exporter writes it
/// too; a name a relation of the file has, which can be the result of an
/// earlier split, is passed over.
#[derive(Default)]
pub(crate) struct SplitIds {
    used: Option<HashSet<String>>,
}

impl SplitIds {
    pub(crate) fn mint(&mut self, pass: &Pass<'_, '_>, index: &RelationIndex, rel: u32, part: &DefinedRelation) -> String {
        let used = self.used.get_or_insert_with(|| index.iter().filter_map(|(id, _)| relation_global_id(pass, *id)).collect());
        let original = relation_global_id(pass, rel).unwrap_or_else(|| format!("#{rel}"));
        split_global_id(used, &original, &part.related, &part.set_ids)
    }
}

/// The GlobalId of a relation split off `original`, beside those `used`.
pub(crate) fn split_global_id(used: &mut HashSet<String>, original: &str, related: &[u32], set_ids: &[u32]) -> String {
    let join = |ids: &[u32]| ids.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
    let seed = format!("rel-split|{original}|{}|{}", join(related), join(set_ids));
    let mut global_id = deterministic_global_id(&seed);
    let mut n = 1;
    while used.contains(&global_id) {
        global_id = deterministic_global_id(&format!("{seed}|{n}"));
        n += 1;
    }
    used.insert(global_id.clone());
    global_id
}

fn relation_global_id(pass: &Pass<'_, '_>, id: u32) -> Option<String> {
    if let Some(created) = pass.overlay.created(id) {
        return created.attributes.first()?.as_str().map(str::to_string);
    }
    source_global_id(pass, id).filter(|guid| ifc_lite_core::guid::is_global_id_shaped(guid))
}

/// `splitRelationsForIfc2x3`: give each set of a relation written to IFC2X3 a
/// relation of its own. A record that no edit and no conversion touches stays
/// as the file has it; a list that names one set only is put right by [`narrow`].
pub(crate) fn split_for_ifc2x3(pass: &mut Pass<'_, '_>, index: &RelationIndex, ids: &mut SplitIds) {
    if !pass.target_ifc2x3 {
        return;
    }
    for (rel, relation) in index.iter() {
        if relation.set_ids.len() < 2 || pass.splits.contains_key(rel) || pass.skip.contains(rel) {
            continue;
        }
        if !pass.converting && !pass.is_overlay_created(*rel) && !pass.overlay.has_record_edits(*rel) {
            continue;
        }
        let split = split_relation(relation, &DetachedBySet::new(), &|id| !pass.is_omitted(id), &mut |part| ids.mint(pass, index, *rel, part), true);
        if let Some(split) = split {
            pass.splits.insert(*rel, split);
        }
    }
}

/// `withTypedDefinitions`: the line of a relation this export rewrites, several
/// sets in the typed form, each once, and a lone one as a reference.
fn with_typed_definitions(line: String) -> String {
    let is_relation = crate::step_record_frame::record_head(&line).is_some_and(|head| head.type_name(&line).eq_ignore_ascii_case(RELATION));
    if !is_relation {
        return line;
    }
    let typed = read_slots(&line).and_then(|(_, slots)| {
        let definition = slots.get(DEFINITION)?;
        typed_property_definitions(definition).filter(|typed| typed != definition)
    });
    typed.and_then(|typed| replace_argument(&line, DEFINITION, &typed)).unwrap_or(line)
}

/// `narrowSplitRelation`: record `id`'s own line after its split; `rewritten`
/// when the session wrote or edited it. `None` when nothing would remain, which
/// [`split_relation`] rules out for the effective relation; the caller withholds
/// the line in that case. Any other record comes back as it is.
pub(crate) fn narrow(pass: &Pass<'_, '_>, id: u32, line: String, rewritten: bool) -> Option<String> {
    let Some(split) = pass.splits.get(&id) else {
        // IFC2X3 has no list at all, not even of one set, so a conversion to it rewrites every relation.
        return Some(if rewritten || (pass.converting && pass.target_ifc2x3) { with_typed_definitions(line) } else { line });
    };
    let narrowed = if split.leaving.is_empty() { line } else { without_references(&line, &|id| split.leaving.contains(&id))? };
    let Some(set_ids) = &split.set_ids else { return Some(with_typed_definitions(narrowed)) };
    let (_, slots) = read_slots(&narrowed)?;
    replace_argument(&narrowed, DEFINITION, &with_property_definitions(slots.get(DEFINITION)?, set_ids))
}

/// `splitRelationLines`: the lines of the relations the split of `rel` adds, in
/// the source schema and counted as new. `line` is the relation's own one
/// BEFORE its split: each is a copy of it with its own GlobalId, elements and sets.
pub(crate) fn part_lines(pass: &mut Pass<'_, '_>, rel: u32, line: &str) -> Result<Vec<(u32, String)>, Unwritable> {
    let parts = match pass.splits.get(&rel) {
        Some(split) if !split.parts.is_empty() => split.parts.clone(),
        _ => return Ok(Vec::new()),
    };
    let Some((_, slots)) = read_slots(line).filter(|(_, slots)| slots.len() > DEFINITION) else { return Ok(Vec::new()) };
    let mut lines = Vec::with_capacity(parts.len());
    for (global_id, DefinedRelation { related, set_ids }) in parts {
        let mut args = slots.clone();
        args[0] = format!("'{global_id}'");
        args[RELATED_OBJECTS] = reference_list(&related);
        args[DEFINITION] = with_property_definitions(&args[DEFINITION], &set_ids);
        let id = pass.allocate()?;
        let part = format!("#{id}={RELATION}({});", args.join(","));
        lines.extend(without_references(&part, &|id| pass.is_omitted(id)).map(|part| (id, part)));
    }
    pass.new_entity_count += lines.len();
    Ok(lines)
}

/// The source records in the order they are written (`propertyRelationsInFileOrder`):
/// by number, with each `IfcRelDefinesByProperties` in the place of the one the
/// file has at that turn. A reader takes an element's sets in the order of
/// their relations, and a relation an earlier save split off stands beside its
/// original under a high number; by number it would move behind later ones, and
/// an edit by name would reach another of two sets with one name. `None` when
/// the file has them in order already.
pub(crate) fn write_order(pass: &Pass<'_, '_>) -> Option<Vec<u32>> {
    let mut in_file: Vec<(usize, u32)> =
        pass.of_type(RELATION).into_iter().filter(|&id| !pass.is_overlay_created(id)).filter_map(|id| Some((pass.src.span(id)?.0, id))).collect();
    in_file.sort_unstable();
    if in_file.windows(2).all(|pair| pair[0].1 < pair[1].1) {
        return None;
    }
    let relations: HashSet<u32> = in_file.iter().map(|&(_, id)| id).collect();
    let mut turns = in_file.into_iter().map(|(_, id)| id);
    let turn = |&id: &u32| if relations.contains(&id) { turns.next().unwrap_or(id) } else { id };
    Some(pass.src.order.iter().map(turn).collect())
}

#[cfg(test)]
#[path = "relation_splits_tests.rs"]
mod tests;
