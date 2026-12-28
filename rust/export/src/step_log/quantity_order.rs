// SPDX-License-Identifier: MPL-2.0
//! Preserve the order of like-named quantity sets on a shared relation (#14625, #15056).

use super::{HashSet, QuantityCopy, SourceSet, Unwritable};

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
        copies.insert(pos, QuantityCopy {
            name: source.name.clone(),
            text: text_of(source.id)?,
            members: Vec::new(),
            replaces: Some((source.id, source.rels.clone())),
            anchor_rel: None,
            preserve_empty_source: true,
        });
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
