// SPDX-License-Identifier: MPL-2.0
//! Untouched members of a different source set explicitly attached after a deletion.

use std::collections::{HashMap, HashSet};

use super::base::{BaseSets, PSet};
use super::live_members::LiveMembers;
use super::overlay::{Overlay, PostDeletePropertyEdits};

type SourceAtoms = HashMap<String, Vec<u32>>;

pub(crate) fn retain_retargeted_members(
    base: &BaseSets<'_, '_>,
    overlay: &Overlay,
    sets: &mut [PSet],
    retargeted: &[(String, u32, Option<u32>)],
    live: &LiveMembers,
    edits: Option<&HashMap<String, PostDeletePropertyEdits>>,
) -> HashMap<String, SourceAtoms> {
    let ids: HashMap<_, _> = retargeted.iter().map(|(name, set, _)| (name.as_str(), *set)).collect();
    let mut atoms = HashMap::new();
    for set in sets {
        let (Some(&id), Some(members)) = (ids.get(set.name.as_str()), live.get(&set.name)) else { continue };
        // The live reader only returns members for a single source definition.
        let changed: HashSet<_> = set.properties.iter().map(|property| property.name.as_str()).collect();
        let removed = edits.and_then(|edits| edits.get(&set.name)).map(|edits| &edits.removed);
        let mut by_name = SourceAtoms::new();
        let rows = base.member_rows(overlay, id, members);
        let kept: Vec<_> = rows.into_iter().zip(members)
            .filter_map(|(row, member)| {
                if changed.contains(member.name.as_str()) || removed.is_some_and(|names| names.contains(&member.name)) {
                    return None;
                }
                by_name.entry(member.name.clone()).or_default().push(member.id);
                Some(row)
            }).collect();
        set.properties.splice(..0, kept);
        if !by_name.is_empty() {
            atoms.insert(set.name.clone(), by_name);
        }
    }
    atoms
}
