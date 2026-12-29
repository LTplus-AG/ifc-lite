// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cycle-safe canonical-parent resolution, split out of `spatial.rs` (same
//! reason `spatial_elevation.rs`, `spatial_invariant.rs` and `spatial_tree.rs`
//! already are: stay under the module-size ratchet). Mirrors
//! `packages/parser/src/spatial-hierarchy-canonical-parent.ts`, which split
//! the same concern out of `spatial-hierarchy-builder.ts` for the same
//! reason.

use super::super::aggregate_parent::AggregateParents;
use super::super::types::Relationship;
use rustc_hash::FxHashMap;
use std::borrow::Cow;

/// The relationships with every space held by an `IFCRELNESTS` counted as an
/// aggregated one, in the same order: `packages/parser` files nesting as
/// aggregation (`REL_TYPE_MAP`), and both must put the space on the same storey
/// (#14643). Nesting of anything else, such as ports, stays out of the tree.
pub(super) fn count_nested_spaces_as_aggregated(
    relationships: &[Relationship],
    is_space: impl Fn(u32) -> bool,
) -> Cow<'_, [Relationship]> {
    let nests_space = |rel: &Relationship| {
        rel.rel_type.eq_ignore_ascii_case("IFCRELNESTS") && is_space(rel.related_id)
    };
    if !relationships.iter().any(nests_space) {
        return Cow::Borrowed(relationships);
    }
    let mut counted = relationships.to_vec();
    for rel in counted.iter_mut().filter(|rel| nests_space(rel)) {
        rel.rel_type = "IFCRELAGGREGATES".to_string();
    }
    Cow::Owned(counted)
}

/// The `(whole, part)` pairs of every aggregation and nesting, in file order;
/// `packages/parser` reads the two as one kind.
pub(super) fn part_links(relationships: &[Relationship]) -> impl Iterator<Item = (u32, u32)> + '_ {
    relationships
        .iter()
        .filter(|rel| {
            rel.rel_type.eq_ignore_ascii_case("IFCRELAGGREGATES") || rel.rel_type.eq_ignore_ascii_case("IFCRELNESTS")
        })
        .map(|rel| (rel.relating_id, rel.related_id))
}

/// Resolve each spatial child's ONE canonical `IFCRELAGGREGATES` parent,
/// globally, from the raw relationship list. Plain first-declared-wins,
/// EXCEPT that a candidate closing a cycle back through the child is skipped
/// first (#4246) - a mutual or longer aggregation back-edge (a
/// STEP-authoring-tool mistake: a parent/child pair declared in both
/// directions) cannot win a tie against a candidate that doesn't orphan the
/// child's own subtree from itself. Falls through to plain first-declared if
/// every candidate closes a cycle, so a child is never left without a
/// parent. Mirrors
/// `packages/parser/src/spatial-hierarchy-canonical-parent.ts`'s
/// `computeCanonicalParent`.
///
/// Only resolves `IFCRELAGGREGATES` edges; the
/// `IFCRELCONTAINEDINSPATIALSTRUCTURE` promotion (a spatial-structure target
/// with no Aggregates edge at all, #1075) is layered on top by the caller in
/// `spatial.rs`, same as before this split.
pub(in crate::data_model) fn resolve_aggregate_canonical_parents(
    relationships: &[Relationship],
) -> FxHashMap<u32, u32> {
    let aggregates = relationships.iter().filter(|rel| rel.rel_type.eq_ignore_ascii_case("IFCRELAGGREGATES"));
    let parents = AggregateParents::from_links(aggregates.map(|rel| (rel.relating_id, rel.related_id)));
    let mut canonical_parent: FxHashMap<u32, u32> = FxHashMap::default();
    for child_id in parents.children() {
        let Some(parent) = parents.parent(child_id) else { continue };
        let named = parents.named(child_id);
        if named[0] != parent {
            let rejected: Vec<u32> = named.iter().copied().take_while(|&other| other != parent).collect();
            tracing::warn!(
                child_id,
                kept_parent = parent,
                rejected_cyclic_parents = ?rejected,
                "Ignored aggregation back-edge cycle(s) in spatial hierarchy"
            );
        }
        canonical_parent.insert(child_id, parent);
    }
    canonical_parent
}
