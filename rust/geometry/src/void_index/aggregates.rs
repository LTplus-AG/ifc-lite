// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Propagate openings through aggregate relationships and identify the
//! nearest represented ancestor of each layer part.

use ifc_lite_core::{slot, EntityDecoder, IfcType};
use rustc_hash::{FxHashMap, FxHashSet};

/// Propagate openings from hosts that aggregate parts to every aggregated
/// descendant — any depth, any type (IfcWallElementedCase panels,
/// IfcRoof → IfcSlab skylights, nested assemblies, …).
///
/// The IFC4 spec allows an opening on a host whose geometry is distributed
/// across aggregated parts; without propagation the cut runs against an empty
/// host mesh and produces a "silent no-op" while the parts cover what should
/// be the window/door hole.
///
/// Single shared kernel for all three pipelines (server `process_geometry`,
/// wasm `buildPrePassOnce`, wasm `buildPrePassStreaming`) so they cannot
/// drift on which descendants receive the cut.
///
/// Propagation is an iterative worklist walk with a per-host visited set
/// (AGENTS.md "Bounding walks over file-supplied references": no recursion
/// to overflow, and a cycle or fan-in in `IfcRelAggregates` is visited once
/// per host). Existing void entries for a part are extended (deduplicated)
/// so an authored direct void is never overwritten.
pub fn propagate_voids_via_aggregates(
    void_index: &mut FxHashMap<u32, Vec<u32>>,
    aggregate_children: &FxHashMap<u32, Vec<u32>>,
) {
    if void_index.is_empty() || aggregate_children.is_empty() {
        return;
    }

    // Snapshot host ids first — we mutate void_index inside the loop.
    let hosts: Vec<u32> = void_index.keys().copied().collect();
    let mut seen: FxHashSet<u32> = FxHashSet::default();

    for host in hosts {
        let openings = match void_index.get(&host) {
            Some(list) if !list.is_empty() => list.clone(),
            _ => continue,
        };

        // Mirror the openings onto every descendant, deduplicated.
        walk_aggregate_descendants(host, aggregate_children, &mut seen, |part| {
            let entry = void_index.entry(part).or_default();
            for opening in &openings {
                if !entry.contains(opening) {
                    entry.push(*opening);
                }
            }
            true
        });
    }
}

/// Visit every aggregated descendant of `root` (not `root` itself) once, with
/// an explicit stack and the `seen` set (cleared here) as the cycle and
/// fan-in guard (AGENTS.md "Bounding walks over file-supplied references").
/// `visit` returns whether to descend into that node's own children.
fn walk_aggregate_descendants(
    root: u32,
    aggregate_children: &FxHashMap<u32, Vec<u32>>,
    seen: &mut FxHashSet<u32>,
    mut visit: impl FnMut(u32) -> bool,
) {
    let Some(kids) = aggregate_children.get(&root) else {
        return;
    };
    seen.clear();
    seen.insert(root);
    let mut stack = kids.clone();
    while let Some(id) = stack.pop() {
        if seen.insert(id) && visit(id) {
            if let Some(kids) = aggregate_children.get(&id) {
                stack.extend(kids.iter().filter(|k| !seen.contains(k)));
            }
        }
    }
}

/// Scan `content` for `IfcRelAggregates` and build the full (unfiltered)
/// parent → children map used by [`propagate_voids_via_aggregates`], with the
/// production prepass's bare-tolerant fold (`void_rels::fold_aggregate_rels`).
pub fn build_aggregate_children_index<T>(
    content: &T,
    decoder: &mut EntityDecoder,
) -> FxHashMap<u32, Vec<u32>>
where
    T: AsRef<[u8]> + ?Sized,
{
    let (_, aggregate_spans) = crate::void_rels::scan_rel_spans(content.as_ref(), false, true);
    crate::void_rels::fold_aggregate_rels(&aggregate_spans, decoder)
}

/// Propagate void (opening) relationships from aggregate parents to their children
/// and return a child-part → parent-element map covering every emitted aggregate
/// `IfcWall` → `IfcBuildingElementPart` pair.
///
/// In IFC, multilayer walls use `IfcRelAggregates` to decompose a parent `IfcWall`
/// into child `IfcBuildingElementPart` entities (one per material layer). The
/// `IfcRelVoidsElement` relationships reference the parent wall, but the individual
/// layer parts also need void subtraction to cut windows/doors through each layer.
///
/// This function scans for `IfcRelAggregates` and, in the same pass:
///
/// 1. Copies the host's void relationships to EVERY aggregated descendant,
///    any depth and any type, whether or not it has a `Representation`
///    ([`propagate_voids_via_aggregates`]; an entry for a geometry-less part
///    is never looked up). Each layer slice still gets its window/door cutouts.
/// 2. Returns a [`FxHashMap`] mapping every `IfcBuildingElementPart` that has
///    its own `Representation` to its NEAREST aggregating ancestor that also
///    has one. Callers use this to skip per-part geometry emission when the
///    "merge multilayer wall as a single solid" toggle is on (issue #540): the
///    ancestor's merged solid is drawn instead, which is only possible when
///    that ancestor has geometry of its own.
///
/// The map walk descends to the same depth as the void propagation, but only
/// through representation-less intermediates (an `IfcElementAssembly` that
/// merely groups), so `IfcWall -> IfcElementAssembly -> IfcBuildingElementPart`
/// lands the part on the wall. A child with its own `Representation` ends the
/// descent: it is the parent of its own subtree in this same loop
/// (`tests/void_index_nested_aggregates.rs`). Parents without their own
/// geometry never appear as a map value, so the caller can never "skip" the
/// only geometry available for the assembly.
#[must_use = "the returned part → parent map is needed to honour the merge-layers toggle"]
pub fn propagate_voids_to_parts<T>(
    void_index: &mut FxHashMap<u32, Vec<u32>>,
    content: &T,
    decoder: &mut EntityDecoder,
) -> FxHashMap<u32, u32>
where
    T: AsRef<[u8]> + ?Sized,
{
    let content = content.as_ref();
    let aggregate_children = build_aggregate_children_index(content, decoder);

    // Void propagation: every descendant, any depth, any type (shared kernel,
    // same behaviour as the server pipeline). The BEP/representation filters
    // below apply only to the part → parent map.
    propagate_voids_via_aggregates(void_index, &aggregate_children);

    // (type, has own Representation); `decode_by_id` caches the decode.
    let info = |id: u32, decoder: &mut EntityDecoder| -> Option<(IfcType, bool)> {
        let e = decoder.decode_by_id(id).ok()?;
        // Aggregate children can be non-products. Test the same raw slot
        // for presence without resolving a potentially malformed reference.
        let represented = e
            .attr(slot::IfcProduct::REPRESENTATION.index())
            .is_some_and(|attr| !attr.is_null());
        Some((e.ifc_type.clone(), represented))
    };

    // part → parent map: each IfcBuildingElementPart with its own
    // Representation maps to its nearest ancestor that has one. The descent
    // passes only through representation-less nodes, so a child with geometry
    // ends it (it is a parent in this loop).
    let mut part_to_parent: FxHashMap<u32, u32> = FxHashMap::default();
    let mut seen: FxHashSet<u32> = FxHashSet::default();
    for &parent_id in aggregate_children.keys() {
        if !matches!(info(parent_id, decoder), Some((_, true))) {
            continue;
        }
        walk_aggregate_descendants(parent_id, &aggregate_children, &mut seen, |id| {
            match info(id, decoder) {
                Some((IfcType::IfcBuildingElementPart, true)) => {
                    part_to_parent.insert(id, parent_id);
                    false
                }
                Some((_, has_repr)) => !has_repr,
                None => false,
            }
        });
    }

    part_to_parent
}

/// [`compute_parts_to_skip_with_index`](crate::compute_parts_to_skip_with_index)
/// with a material-layer index built from `content`. Callers that already hold
/// the index should pass it instead, which avoids this extra full-file scan.
#[must_use]
pub fn compute_parts_to_skip<T>(
    content: &T,
    decoder: &mut EntityDecoder,
) -> rustc_hash::FxHashSet<u32>
where
    T: AsRef<[u8]> + ?Sized,
{
    let content = content.as_ref();
    let material_layer_index = crate::MaterialLayerIndex::from_content(content, decoder);
    crate::compute_parts_to_skip_with_index(content, decoder, &material_layer_index)
}
