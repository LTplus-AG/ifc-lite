// SPDX-License-Identifier: MPL-2.0
//! Regenerated property sets of one name, each kept with its own source set
//! (#15377, `step-same-name-sets.ts`). [`SourceSets`] is looked up by set name,
//! which says nothing once an element or a type has two sets of that name.
//! Here each of them is matched to its source set by GlobalId. Where the
//! GlobalIds cannot tell the sets apart (missing, malformed or repeated ones),
//! the sets of that name are written without a source, as before.

use std::collections::{HashMap, HashSet};

use super::super::base::{PSet, HAS_PROPERTIES_SLOT};
use super::super::extract::extract_entity;
use super::super::generate::source_global_id;
use super::super::jsval::JsVal;
use super::super::live_members::{current_line, set_member_ids, LiveMember};
use super::super::pass::Pass;
use super::{
    attribute_edit, edited_source_enumerations, edited_source_member_units, is_deleted_self_set,
    unmodified_source_members, PropertyMembers, ReuseByName, SourceSet,
};

/// `(set name, GlobalId)` -> the source set, for the names several source sets share.
pub(crate) type Namesakes<M> = HashMap<(String, String), SourceSet<M>>;

impl ReuseByName {
    /// What is known of the source sets before any is offered by name.
    pub(crate) fn with_namesakes(namesakes: Namesakes<PropertyMembers>) -> Self {
        Self {
            namesakes,
            ..Self::default()
        }
    }

    /// The source set `set` replaces: its own among several of one name, else the only one of the name.
    pub(crate) fn source_of(&self, set: &PSet) -> Option<&SourceSet<PropertyMembers>> {
        self.namesake_of(set).or_else(|| self.get(&set.name))
    }

    /// The own source set of `set` among several of its name.
    pub(crate) fn namesake_of(&self, set: &PSet) -> Option<&SourceSet<PropertyMembers>> {
        if self.namesakes.is_empty() {
            return None;
        }
        self.namesakes.get(&(set.name.clone(), set.global_id.clone()))
    }
}

/// The GlobalId source set `set` is read with now, when it is well formed.
fn current_global_id(pass: &Pass<'_, '_>, set: u32) -> Option<String> {
    let line = current_line(pass, set).ok()??;
    let (_, _, attrs) = extract_entity(&line)?;
    attrs
        .first()
        .and_then(JsVal::as_str)
        .filter(|guid| ifc_lite_core::guid::is_global_id_shaped(guid))
        .map(str::to_string)
}

/// The GlobalId source set `set` had in the file, when it is well formed.
fn saved_global_id(pass: &Pass<'_, '_>, set: u32) -> Option<String> {
    source_global_id(pass, set).filter(|guid| ifc_lite_core::guid::is_global_id_shaped(guid))
}

/// The members of source set `set`, or none when the session changed which
/// members it has or one of their records: the rows of such a set are written
/// from the values the session shows.
fn untouched_members(pass: &Pass<'_, '_>, set: u32) -> Vec<LiveMember> {
    if pass.overlay.created(set).is_some()
        || attribute_edit(pass, set, HAS_PROPERTIES_SLOT, "HasProperties").is_some()
    {
        return Vec::new();
    }
    let ids = set_member_ids(pass, set).unwrap_or_default();
    if ids
        .iter()
        .any(|&id| pass.is_deleted(id) || pass.overlay.has_record_edits(id))
    {
        return Vec::new();
    }
    ids.into_iter()
        .filter_map(|id| {
            let (ty, attrs) = pass.src.entity(id)?;
            let name = attrs
                .first()
                .and_then(JsVal::as_str)
                .filter(|name| !name.is_empty())?
                .to_string();
            Some(LiveMember {
                id,
                name,
                ty,
                attrs,
            })
        })
        .collect()
}

/// `sourcesByGlobalId`: the source sets among `offers` that share their name
/// with another one, with what each regenerated set reuses from its own.
///
/// `base` holds the host's sets before its property edits. An edit by name
/// reaches the first of them that has the property, so a later set keeps its
/// own property of that name as the file has it.
pub(crate) fn namesake_sources(
    pass: &Pass<'_, '_>,
    entity: u32,
    offers: &[(String, u32, Option<u32>)],
    base: &[PSet],
) -> Namesakes<PropertyMembers> {
    let mut by_name: Vec<(&str, Vec<SourceSet<PropertyMembers>>)> = Vec::new();
    for (name, set, rel) in offers {
        let at = by_name
            .iter()
            .position(|(n, _)| n == name)
            .unwrap_or_else(|| {
                by_name.push((name, Vec::new()));
                by_name.len() - 1
            });
        let sources = &mut by_name[at].1;
        let at = sources
            .iter()
            .position(|source| source.set == *set)
            .unwrap_or_else(|| {
                sources.push(SourceSet {
                    set: *set,
                    rels: Vec::new(),
                    members: PropertyMembers::default(),
                    related_only: true,
                });
                sources.len() - 1
            });
        match rel {
            Some(rel) => sources[at].rels.push(*rel),
            None => sources[at].related_only = false,
        }
    }

    let mut found = Namesakes::new();
    for (name, sources) in by_name {
        // A set made anew after a deletion of the name replaces none of them.
        if sources.len() < 2 || is_deleted_self_set(pass, entity, name, None) {
            continue;
        }
        let ids: Vec<String> = sources
            .iter()
            .filter_map(|source| current_global_id(pass, source.set))
            .collect();
        if ids.iter().collect::<HashSet<_>>().len() < sources.len() {
            continue;
        }
        let mut seen_saved = HashSet::new();
        if sources
            .iter()
            .filter_map(|source| saved_global_id(pass, source.set))
            .any(|saved| !seen_saved.insert(saved))
        {
            continue;
        }
        let same_name: Vec<&PSet> = base.iter().filter(|set| set.name == name).collect();
        for (mut source, global_id) in sources.into_iter().zip(ids) {
            if let Some(at) = same_name.iter().position(|set| set.global_id == global_id) {
                let claimed: HashSet<&str> = same_name[..at]
                    .iter()
                    .flat_map(|set| set.properties.iter().map(|prop| prop.name.as_str()))
                    .collect();
                let (earlier, own): (Vec<_>, Vec<_>) = untouched_members(pass, source.set)
                    .into_iter()
                    .partition(|member| claimed.contains(member.name.as_str()));
                source.members.atoms = unmodified_source_members(pass, entity, name, &own);
                source.members.enums = edited_source_enumerations(pass, entity, name, &own);
                source.members.units = edited_source_member_units(pass, entity, name, &own);
                for member in earlier {
                    source
                        .members
                        .atoms
                        .entry(member.name)
                        .or_default()
                        .push(member.id);
                }
            }
            found.insert((name.to_string(), global_id), source);
        }
    }
    found
}
