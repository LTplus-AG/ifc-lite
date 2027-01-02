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
//! - IFC2X3 has no such set and lets one relation at most name a set, so there
//!   every relation names one set, and relations that name the same one, as a
//!   copy and its source do, become one (`relation_settlement`, #14635).

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use ifc_lite_core::slot;

pub(crate) use crate::relation_settlement::DefinedRelation;
use crate::relation_settlement::{involved, lists_all, set_label, shared_sets, NamedSets, Settlement};
use crate::step_reference_list::{reference_list, slot_references, typed_property_definitions, unique, with_property_definitions};

use super::cow::attribute_edit;
use super::lines::{read_slots, replace_argument};
use super::live_members::{current_line, current_name, current_set_name};
use super::pass::Pass;
use super::readers;
pub(crate) use super::relation_split_ids::SplitIds;
use super::refilter::without_references;
use super::values::Unwritable;

pub(crate) const RELATION: &str = "IFCRELDEFINESBYPROPERTIES";
const RELATED_OBJECTS: usize = slot::IfcRelDefinesByProperties::RELATED_OBJECTS.index();
const DEFINITION: usize = slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index();

/// A relation's own line after a split, and the relations written beside it.
#[derive(Debug, PartialEq)]
pub(crate) struct RelationSplit {
    /// The related objects the relation's own line gives up.
    leaving: HashSet<u32>,
    /// The whole list its line names instead, when it takes over elements of
    /// other relations or listed one twice (#14635).
    related: Option<Vec<u32>>,
    /// The sets its own line keeps, or `None` when it keeps them all.
    set_ids: Option<Vec<u32>>,
    /// The relations written beside it, each with its GlobalId.
    pub(super) parts: Vec<(String, DefinedRelation)>,
}

/// Set id -> the elements taken off it.
pub(crate) type DetachedBySet = HashMap<u32, HashSet<u32>>;

/// `buildRelDefinesByPropertiesIndex`: every effective relation in file order,
/// and element -> the relations (and each of their sets) that relate it.
#[derive(Default)]
pub(crate) struct RelationIndex {
    relations: Vec<(u32, DefinedRelation)>,
    at: HashMap<u32, usize>,
    // Store each set list once, even on a relation with many owners.
    by_entity: HashMap<u32, Vec<usize>>,
}

impl RelationIndex {
    pub(crate) fn build(pass: &Pass<'_, '_>) -> Self {
        let mut index = Self::default();
        for rel in pass.of_type(RELATION) {
            let Some(relation) = written_line(pass, rel).and_then(|line| read_relation(&line)) else { continue };
            for &entity in &relation.related {
                index.by_entity.entry(entity).or_default().push(index.relations.len());
            }
            index.at.insert(rel, index.relations.len());
            index.relations.push((rel, relation));
        }
        index
    }

    /// Expand the (relation, set) pairs only for an owner being edited.
    pub(crate) fn attachments(&self, entity: u32) -> impl Iterator<Item = (u32, u32)> + '_ {
        self.by_entity.get(&entity).into_iter().flatten().flat_map(move |&at| {
            let (rel, relation) = &self.relations[at];
            relation.set_ids.iter().map(move |&set| (*rel, set))
        })
    }

    pub(crate) fn get(&self, rel: u32) -> Option<&DefinedRelation> {
        self.at.get(&rel).map(|&at| &self.relations[at].1)
    }

    pub(crate) fn iter(&self) -> impl Iterator<Item = &(u32, DefinedRelation)> {
        self.relations.iter()
    }
}

/// `writtenRelationLine`: an edit that cannot be written is refused by the pass
/// that writes the line; until then the source still names its sets.
fn written_line<'a>(pass: &Pass<'_, 'a>, rel: u32) -> Option<Cow<'a, str>> {
    current_line(pass, rel).unwrap_or_else(|_| pass.src.line(rel))
}

/// `readRelation`: what a relation's line names, `None` when it names no set.
fn read_relation(line: &str) -> Option<DefinedRelation> {
    let related = readers::related_entities(line);
    if !related.is_empty() {
        if let Some(set) = readers::related_property_set(line) {
            return Some(DefinedRelation { related, set_ids: vec![set] });
        }
    }
    // Several sets, a one-member set, or a comment in or between the arguments.
    let (_, slots) = read_slots(line)?;
    let set_ids = unique(&slot_references(slots.get(DEFINITION)?));
    (!set_ids.is_empty()).then(|| DefinedRelation { related: slot_references(&slots[RELATED_OBJECTS]), set_ids })
}

/// `liveSets`: the sets of `relation` this export writes. One naming nothing
/// else keeps its line for the output filter to judge.
fn live_sets(relation: &DefinedRelation, survives: &dyn Fn(u32) -> bool) -> Vec<u32> {
    let all = unique(&relation.set_ids);
    let written: Vec<u32> = all.iter().copied().filter(|&id| survives(id)).collect();
    if written.is_empty() { all } else { written }
}

/// `groupsBySet`: one group per set of `relation`, the surviving elements still
/// on it. A set with none has no group.
fn groups_by_set(relation: &DefinedRelation, detached: &DetachedBySet, survives: &dyn Fn(u32) -> bool) -> Vec<DefinedRelation> {
    let related: Vec<u32> = unique(&relation.related).into_iter().filter(|&id| survives(id)).collect();
    live_sets(relation, survives)
        .into_iter()
        .map(|set| {
            let gone = detached.get(&set);
            DefinedRelation { related: related.iter().copied().filter(|id| !gone.is_some_and(|gone| gone.contains(id))).collect(), set_ids: vec![set] }
        })
        .filter(|group| !group.related.is_empty())
        .collect()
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
    let left = |set: u32, id: u32| detached.get(&set).is_some_and(|gone| gone.contains(&id));
    let mut named = |parts: &mut dyn Iterator<Item = DefinedRelation>| parts.map(|part| (mint(&part), part)).collect();
    if by_set {
        let mut groups = groups_by_set(relation, detached, survives).into_iter();
        let own = groups.next()?;
        return Some(RelationSplit {
            leaving: detached.get(&own.set_ids[0]).cloned().unwrap_or_default(),
            related: None,
            set_ids: Some(own.set_ids),
            parts: named(&mut groups),
        });
    }
    // A set that is not written is no reason to split.
    let live = live_sets(relation, survives);
    // The surviving elements by the sets they lost; those that lost none come first.
    let mut groups = vec![DefinedRelation { related: Vec::new(), set_ids: live.clone() }];
    let mut at: HashMap<Vec<u32>, usize> = HashMap::from([(live.clone(), 0)]);
    let mut leaving = HashSet::new();
    for id in unique(&relation.related) {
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
    Some(RelationSplit { leaving, related: None, set_ids: (!untouched).then_some(own.set_ids), parts: named(&mut groups) })
}

/// `splitRelationsForIfc2x3`: settle the relations written to IFC2X3 so that
/// each names one set and each set is named by one of them, for every element
/// that carries it ([`Settlement`], #14635). Runs after the edits are settled:
/// an element taken off a set is already out of the relation it left.
///
/// A same-schema edit also involves any existing carriers of the affected
/// sets. Relations disconnected from the edit keep their source spelling.
pub(crate) fn split_for_ifc2x3(pass: &mut Pass<'_, '_>, index: &RelationIndex) {
    if !pass.target_ifc2x3 {
        return;
    }
    let (settled, named, settlement, warnings) = settle_relations(pass, index);
    if named.is_empty() {
        return;
    }
    pass.warnings.extend(warnings);
    for (rel, _) in &settled {
        pass.splits.remove(rel);
    }
    let mut ids = SplitIds::default();
    for (rel, relation) in settled {
        let Some(own) = settlement.own(*rel) else {
            pass.skip.insert(*rel);
            pass.warnings.extend(dropped_edit_warning(pass, *rel));
            continue;
        };
        let carriers: HashSet<u32> = own.related.iter().copied().collect();
        let split = RelationSplit {
            leaving: relation.related.iter().copied().filter(|id| !carriers.contains(id)).collect(),
            related: (!lists_all(&relation.related, own)).then(|| own.related.clone()),
            set_ids: Some(own.set_ids.clone()),
            parts: settlement.added(*rel).map(|part| (ids.mint(pass, *rel, part), part.clone())).collect(),
        };
        pass.splits.insert(*rel, split);
    }
}

type IndexedRelation = (u32, DefinedRelation);

/// Include the existing carriers of every set a rewrite can affect (#14625).
/// A source list can connect further carriers. Visit each relation and
/// consume each set's carrier list once, even for cyclic input.
fn candidates<'i>(pass: &Pass<'_, '_>, live: Vec<&'i IndexedRelation>) -> Vec<&'i IndexedRelation> {
    if pass.converting {
        return live;
    }
    let mut pending = Vec::new();
    for (at, (rel, _)) in live.iter().enumerate() {
        if pass.is_overlay_created(*rel) || pass.splits.contains_key(rel) || pass.overlay.has_record_edits(*rel) {
            pending.push(at);
        }
    }
    if pending.is_empty() {
        return Vec::new();
    }
    let mut carriers: HashMap<u32, Vec<usize>> = HashMap::new();
    for (at, (_, relation)) in live.iter().enumerate() {
        for &set in &relation.set_ids {
            carriers.entry(set).or_default().push(at);
        }
    }
    let mut seen = vec![false; live.len()];
    while let Some(at) = pending.pop() {
        if seen[at] {
            continue;
        }
        seen[at] = true;
        for set in &live[at].1.set_ids {
            if let Some(others) = carriers.remove(set) {
                pending.extend(others);
            }
        }
    }
    live.into_iter().zip(seen).filter_map(|(relation, affected)| affected.then_some(relation)).collect()
}

/// The relations to settle in the order they are written, what each names, and the outcome.
fn settle_relations<'i>(pass: &Pass<'_, '_>, index: &'i RelationIndex) -> (Vec<&'i IndexedRelation>, Vec<NamedSets>, Settlement, Vec<String>) {
    let survives = |id: u32| !pass.is_omitted(id);
    let written = |rel: u32| !pass.skip.contains(&rel) && survives(rel);
    let rewritten = candidates(pass, index.iter().filter(|(rel, _)| written(*rel)).collect());
    let shared = shared_sets(rewritten.iter().map(|(_, relation)| relation));
    let part = involved(rewritten.iter().map(|(_, relation)| relation));
    let mut settled: Vec<&IndexedRelation> = rewritten.into_iter().zip(part).filter_map(|(relation, part)| part.then_some(relation)).collect();
    // Both stable sorts keep created rows in RelationIndex's new_entities order, as created.rs writes them.
    let place = |rel: u32| pass.src.span(rel).map_or(usize::MAX, |(start, _)| start);
    settled.sort_by_key(|(rel, _)| place(*rel));
    let mut named = Vec::with_capacity(settled.len());
    settled.retain(|(rel, relation)| {
        // Nothing to write, or a line the output filter withholds for another reason, such as a deleted
        // OwnerHistory: it must not take the elements of a relation that is written.
        if !relation.set_ids.iter().any(|&id| survives(id)) {
            return false;
        }
        let groups = match pass.splits.get(rel) {
            Some(split) => {
                let related = relation.related.iter().copied().filter(|id| survives(*id) && !split.leaving.contains(id)).collect();
                let own = DefinedRelation { related, set_ids: split.set_ids.clone().unwrap_or_else(|| relation.set_ids.clone()) };
                std::iter::once(own).chain(split.parts.iter().map(|(_, part)| part.clone())).collect()
            }
            None => groups_by_set(relation, &DetachedBySet::new(), &survives),
        };
        let filtered = || written_line(pass, *rel).and_then(|line| without_references(&line, &|id| !survives(id)));
        if groups.is_empty() || (relation.set_ids.iter().any(|id| shared.contains(id)) && filtered().is_none()) {
            return false;
        }
        named.push(NamedSets { rel: *rel, groups });
        true
    });
    let (settlement, warnings) = Settlement::ordered(
        &named,
        || {
            let before: HashMap<u32, &NamedSets> = named.iter().map(|named| (named.rel, named)).collect();
            let mut all: Vec<&IndexedRelation> = index.iter().filter(|(rel, _)| before.contains_key(rel) || written(*rel)).collect();
            all.sort_by_key(|(rel, _)| place(*rel));
            let groups = |rel: &u32, relation: &DefinedRelation| before.get(rel).map_or_else(|| vec![relation.clone()], |named| named.groups.clone());
            all.into_iter().map(|(rel, relation)| NamedSets { rel: *rel, groups: groups(rel, relation) }).collect()
        },
        |set| {
            let property = current_set_name(pass, set).map(|name| set_label(false, &name));
            property.or_else(|| current_name(pass, set, readers::element_quantity_name).map(|name| set_label(true, &name)))
        },
    );
    (settled, named, settlement, warnings)
}

/// `droppedRelationEditWarning`: relation `rel` is not written, and loses an IfcRoot attribute the session edited.
fn dropped_edit_warning(pass: &Pass<'_, '_>, rel: u32) -> Option<String> {
    let lost: Vec<String> = [
        (slot::IfcRoot::GLOBAL_ID.index(), "GlobalId"),
        (slot::IfcRoot::OWNER_HISTORY.index(), "OwnerHistory"),
        (slot::IfcRoot::NAME.index(), "Name"),
        (slot::IfcRoot::DESCRIPTION.index(), "Description"),
    ]
    .into_iter()
    .filter_map(|(slot, name)| {
        let value = attribute_edit(pass, rel, slot, name)?.or_else(|| {
            let (_, value) = pass.overlay.positionals(rel).iter().find(|(s, _)| *s == slot)?;
            super::values::literal_text(value)
        })?;
        (!value.is_empty()).then(|| format!("{name} {}", serde_json::Value::from(value)))
    })
    .collect();
    let were = if lost.len() > 1 { "were" } else { "was" };
    (!lost.is_empty()).then(|| {
        format!("IFC2X3 lets only one relation name a set, so #{rel} was joined with another relation. Its edited {} {were} not written.", lost.join(" and "))
    })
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
    let narrowed = match &split.related {
        Some(related) => replace_argument(&line, RELATED_OBJECTS, &reference_list(related))?,
        None if split.leaving.is_empty() => line,
        None => without_references(&line, &|id| split.leaving.contains(&id))?,
    };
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

#[cfg(test)]
#[path = "relation_splits_tests.rs"]
mod tests;
