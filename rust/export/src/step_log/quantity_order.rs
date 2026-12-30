// SPDX-License-Identifier: MPL-2.0
//! Preserve the order of like-named quantity sets on a shared relation (#14625, #15056).

use super::{HashSet, Overlay, QSet, QuantityCopy, SourceSet, Unwritable};

/// Which of the sets the log gave `name` an edit under it is about, where no set of
/// the file claims it: the first one with the quantity, or else the first one.
pub(super) fn renamed_claimant(overlay: &Overlay, entity: u32, sources: &[SourceSet], name: &str, quantity: &str) -> Option<u32> {
    let mut named = sources
        .iter()
        .filter(|s| s.renamed && !s.deleted && !overlay.is_qset_deleted(entity, &s.name, Some(s.id)) && s.name == name);
    let first = named.clone().next()?;
    Some(
        named
            .find(|s| s.members.iter().any(|m| m == quantity))
            .unwrap_or(first)
            .id,
    )
}

/// The set an edit under `name` is about: the base has file names,
/// and gives a member to the first set of that name that has it.
pub(super) fn claimant(
    overlay: &Overlay,
    entity: u32,
    base: &[QSet],
    sources: &[SourceSet],
    name: &str,
    quantity: &str,
) -> Option<u32> {
    let mut named = base.iter().filter(|s| s.name == name && !overlay.is_qset_deleted(entity, &s.name, s.source));
    let Some(first) = named.clone().next() else {
        return renamed_claimant(overlay, entity, sources, name, quantity);
    };
    named
        .find(|s| s.quantities.iter().any(|q| q.name == quantity))
        .unwrap_or(first)
        .source
}

/// `pairSources`: the source of each set, by its record, and by name where
/// that leaves one set and one source of the name.
pub(super) fn pair(sets: &[QSet], sources: &[SourceSet]) -> Vec<Option<usize>> {
    let mut pairs: Vec<Option<usize>> = sets
        .iter()
        .map(|set| {
            sources
                .iter()
                .position(|s| set.source == Some(s.id) && s.name == set.name)
        })
        .collect();
    for (at, set) in sets.iter().enumerate() {
        if pairs[at].is_some()
            || sets
                .iter()
                .zip(&pairs)
                .filter(|(other, paired)| paired.is_none() && other.name == set.name)
                .count()
                > 1
        {
            continue;
        }
        let mut free = (0..sources.len())
            .filter(|&s| sources[s].name == set.name && !pairs.contains(&Some(s)));
        if let (Some(only), None) = (free.next(), free.next()) {
            pairs[at] = Some(only);
        }
    }
    pairs
}

/// An unchanged last set must move with an edited middle set if leaving it
/// on the original relation would put it before that edit.
pub(super) fn sandwiched(sources: &[SourceSet], at: usize, replaced: &HashSet<usize>) -> bool {
    let source = &sources[at];
    source.rels.iter().any(|rel| sources[..at].iter().enumerate().any(|(j, edited)| {
        edited.name == source.name && replaced.contains(&j) && !edited.deleted && edited.rels.first() == Some(rel)
            && sources[..j].iter().enumerate().any(|(k, earlier)| {
                earlier.name == source.name && !replaced.contains(&k) && earlier.rels.contains(rel)
            })
    }))
}

pub(super) fn place_copies(
    sources: &[SourceSet],
    replaced: &mut HashSet<usize>,
    copies: &mut Vec<QuantityCopy>,
    mut copy_sources: Vec<Option<usize>>,
    text_of: impl Fn(u32) -> Result<Option<String>, Unwritable>,
) -> Result<(), Unwritable> {
    // An empty source set contributes no member rows. Preserve its original
    // empty aggregate when it too must move behind an edited sibling.
    for (at, source) in sources.iter().enumerate() {
        if !source.empty || replaced.contains(&at) || !sandwiched(sources, at, replaced) {
            continue;
        }
        let pos = copy_sources.iter().position(|next| next.is_some_and(|i| i > at)).unwrap_or(copies.len());
        copies.insert(
            pos,
            QuantityCopy {
                name: source.name.clone(),
                text: text_of(source.id)?,
                members: Vec::new(),
                source_units_set: None,
                source_file_name: None,
                replaces: Some((source.id, source.rels.clone())),
                anchor_rel: None,
                preserve_empty_source: true,
            },
        );
        copy_sources.insert(pos, Some(at));
        replaced.insert(at);
    }
    for (copy, at) in copies.iter_mut().zip(copy_sources) {
        let Some(at) = at.filter(|&at| !sources[at].deleted) else { continue };
        let Some(&anchor) = sources[at].rels.first() else { continue };
        let mut later = sources.iter().enumerate().skip(at + 1)
            .filter(|(j, other)| other.name == sources[at].name && !replaced.contains(j))
            .map(|(_, other)| other);
        let Some(first) = later.next() else { continue };
        copy.anchor_rel = Some((anchor, first.rels.contains(&anchor) || later.any(|other| other.rels.contains(&anchor))));
    }
    Ok(())
}
