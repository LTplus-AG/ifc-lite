// SPDX-License-Identifier: MPL-2.0
//! The GlobalIds of the relations a split adds (`splitRelationIds` of
//! `step-relation-splits.ts`).

use std::collections::HashSet;

use ifc_lite_core::slot;

use crate::deterministic_global_id;
use crate::merged::{leading_rooted_global_id, read_leading_guid};
use crate::relation_settlement::DefinedRelation;
use crate::rooted_type::is_rooted_type;

use super::pass::Pass;
use super::values::literal_text;

/// `splitRelationIds`: GlobalIds for the relations a split adds. Each is named
/// from the original's GlobalId and what the relation holds, so exporting the
/// same model twice writes the same one, and the TypeScript exporter writes it
/// too. One that a rooted record of the model has is passed over, whatever its
/// class (#14648); so is one the session gave a record, beside the one it had,
/// and one of a split already made. Reading them waits for the first relation a
/// split adds.
#[derive(Default)]
pub(crate) struct SplitIds {
    used: Option<HashSet<String>>,
}

impl SplitIds {
    pub(crate) fn mint(&mut self, pass: &Pass<'_, '_>, rel: u32, part: &DefinedRelation) -> String {
        let used = self.used.get_or_insert_with(|| taken_global_ids(pass));
        let original = global_id_of(pass, rel).unwrap_or_else(|| format!("#{rel}"));
        split_global_id(used, &original, &part.related, &part.set_ids)
    }
}

/// The GlobalId of every rooted record of the model. A record this export
/// withholds counts too: the set or relation that replaces it can keep its GlobalId.
fn taken_global_ids(pass: &Pass<'_, '_>) -> HashSet<String> {
    let mut used: HashSet<String> = pass.splits.values().flat_map(|split| split.parts.iter().map(|(id, _)| id.clone())).collect();
    for &id in pass.src.order.iter().filter(|&&id| !pass.is_deleted(id) && !pass.is_overlay_created(id)) {
        let Some((start, end)) = pass.src.span(id) else { continue };
        if !pass.overlay.has_record_edits(id) {
            used.extend(leading_rooted_global_id(&pass.src.content[start..end]));
        } else if pass.type_of(id).is_some_and(|ty| is_rooted_type(&ty)) {
            used.extend(global_id_of(pass, id));
            used.extend(edited_global_ids(pass, id));
        }
    }
    for id in pass.overlay.new_entities.iter().map(|e| e.express_id) {
        if pass.type_of(id).is_some_and(|ty| is_rooted_type(&ty)) {
            used.extend(global_id_of(pass, id));
            used.extend(edited_global_ids(pass, id));
        }
    }
    used
}

/// `textOf`: the text an authored value is written as, a plain string or one marked as literal text.
fn text_of(value: &serde_json::Value) -> Option<&str> {
    value.as_str().or_else(|| literal_text(value))
}

/// The GlobalIds the session's edits gave record `id`, by position and by name.
fn edited_global_ids(pass: &Pass<'_, '_>, id: u32) -> impl Iterator<Item = String> {
    let slot = slot::IfcRoot::GLOBAL_ID.index();
    let positional = pass.overlay.positionals(id).iter().find(|(s, _)| *s == slot).and_then(|(_, v)| text_of(v));
    let named = pass.overlay.attributes.get(&id).and_then(|edits| edits.iter().find(|(name, _)| name == "GlobalId")).map(|(_, v)| v.as_str());
    [positional, named].into_iter().flatten().map(str::to_string).collect::<Vec<_>>().into_iter()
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

/// `globalIdOf`: the GlobalId record `id` had before the session edited it.
fn global_id_of(pass: &Pass<'_, '_>, id: u32) -> Option<String> {
    if let Some(created) = pass.overlay.created(id) {
        return text_of(created.attributes.first()?).map(str::to_string);
    }
    read_leading_guid(&pass.src.line(id)?)
}
