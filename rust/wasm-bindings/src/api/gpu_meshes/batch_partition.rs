// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The routing rules `batch.rs` applies to a produced batch: which meshes may
//! ride the instanced shard and how per-batch repetition is tallied. (The
//! prepass style-colour wire decode lives beside its encoder,
//! `ifc_lite_processing::prepass::style_colors_from_flat`.)
//!
//! Split out of `batch.rs` because these are the parts of it that are decidable
//! without a file, a decoder or a JS clock — everything else there needs the
//! whole producer. Keeping them here also means the shard-template eligibility
//! check and the partition's candidate gate are ONE function rather than two
//! copies of the same three conditions in the same file: they must agree (a
//! mesh the partition sends to the shard but the template pass judged
//! ineligible has nothing to instance against), and two copies is how they stop
//! agreeing.

use super::style_finishes::mesh_js_with_finish;
use crate::zero_copy::MeshCollection;
use ifc_lite_processing::MeshData;
use rustc_hash::FxHashMap;

/// Opaque-alpha cutoff for the instanced-only partition. Mirrors the renderer's
/// `OPAQUE_ALPHA_CUTOFF` (overlay-routing.ts) so the wasm partition and the
/// renderer's flat opaque/transparent split agree: alpha >= this is opaque.
pub(super) const INSTANCED_ALPHA_CUTOFF: f32 = 0.99;

/// Minimum per-batch occurrence count for a rep_identity group to be GPU-instanced.
/// Below this, geometry rides the flat (consolidated, frustum-culled) path instead —
/// one drawIndexed per template only pays off when amortized over many instances, and
/// the saved upload/memory is negligible at low counts. Tuned for the draw-vs-memory
/// tradeoff: 8 kills the singleton/low-count tail that defeated flat consolidation
/// (the orbit-FPS regression) while leaving genuinely-repeated families (mullions,
/// fasteners, identical steel parts — co-located by affinity routing, so dozens-to-
/// hundreds per batch) instanced. Counting is PER-BATCH; a globally-repeated geometry
/// thinly split across batches may fall below the gate and render flat — a benign
/// missed optimization, never a correctness/FPS regression (flat IS the fast path for
/// low counts). Lower to 4 if a large model's memory regresses; raise to 16 if orbit
/// still drags.
pub(crate) const INSTANCE_MIN_OCCURRENCES: u32 = 8;

/// The VALUE above is tunable -- its own doc invites 4 or 16. The FLOOR is not:
/// `INSTANCE_MIN_OCCURRENCES` is also handed to `collate_and_encode` as
/// `min_group`, and at 1 every singleton becomes its own one-instance template,
/// which is precisely the orbit-FPS regression the gate exists to undo.
///
/// A `const` assertion rather than a `#[test]`: the operand is a compile-time
/// constant, so a runtime `assert!` is decided by the compiler and can never
/// fail when the suite runs -- clippy rejects it as `assertions_on_constants`,
/// correctly. Placed HERE rather than in the cfg(test) sibling so it gates
/// every build including the shipped wasm, not only the ones that compile tests.
///
/// What this still guarantees, now that the collator's `fall_back` can emit a
/// template for a group BELOW `min_group`: that template always carries the
/// group's own occurrence plus at least one #1623 don't-bake placeholder, so it
/// is never a singleton. The count gate can be undershot by a pose-only group
/// that would otherwise lose geometry entirely; it cannot be undershot down to
/// one instance, which is the case this assertion is about.
const _: () = assert!(
    INSTANCE_MIN_OCCURRENCES >= 2,
    "a gate below 2 instances singletons: O(unique-geometry) draws per frame in place of the flat path's few consolidated ones"
);

/// Which of the collator's `flat_indices` are MATERIALIZED members that must go
/// back to the flat `MeshCollection` instead of riding the shard.
///
/// `encode_refs` emits every `flat_indices` entry as a ONE-INSTANCE template. So
/// once the #3666 reconstruction check started refusing groups, a refused group
/// of N arrived in the shard as N singleton templates: O(unique-geometry) draws
/// per frame in place of the flat path's few consolidated ones, which is exactly
/// the orbit-FPS regression [`INSTANCE_MIN_OCCURRENCES`] exists to prevent -
/// reintroduced through a different door, and by a safety check rather than by a
/// tuning mistake. This path HAS a flat collection, so refused members belong in
/// it.
///
/// `refs` is the materialized meshes first, then the pose-only #1623 don't-bake
/// placeholders, so an index below `materialized` addresses a mesh that can be
/// drawn flat. A placeholder never appears in `flat_indices` (it has no geometry
/// to draw), but the bound is asserted rather than assumed.
/// Returned SORTED: `flat_indices` is built per group in first-seen group order,
/// not in mesh order, so the caller cannot binary-search it as it comes.
pub(super) fn rejected_to_flat(flat_indices: &[usize], materialized: usize) -> Vec<usize> {
    let mut out: Vec<usize> =
        flat_indices.iter().copied().filter(|&i| i < materialized).collect();
    out.sort_unstable();
    out
}

/// Hand a materialized member that does not clearly keep the triangle order of
/// its template back to `flat_indices`.
///
/// The collator pairs a finished copy with its template by equal index lists.
/// The engine reverses a mirrored copy when it finishes it, so an equal list
/// under a mirroring transform is not a copy of that shape, only a mesh that
/// met it on a colliding `rep_identity`, and a reader of the own-order mark
/// would turn it over. A member with its own canonical transform is not
/// compared at all. Drawing either from its own mesh is always right.
///
/// The template and its pose-only copies stay paired: they have no other
/// geometry. A group left without pose-only copies has to clear
/// [`INSTANCE_MIN_OCCURRENCES`] again.
fn route_reversed_members_flat(collated: &mut ifc_lite_geometry::Collated, materialized: usize) {
    let flat = &mut collated.flat_indices;
    collated.templates.retain_mut(|t| {
        let before = t.occurrences.len();
        t.occurrences.retain(|o| {
            let keep = o.mesh_index >= materialized
                || o.mesh_index == t.template_index
                || ifc_lite_geometry::is_mirroring_f32(&o.transform) == Some(false);
            if !keep {
                flat.push(o.mesh_index);
            }
            keep
        });
        let instanced = t.occurrences.len() == before
            || t.occurrences.len() >= INSTANCE_MIN_OCCURRENCES as usize
            || t.occurrences.iter().any(|o| o.mesh_index >= materialized);
        if !instanced {
            flat.extend(t.occurrences.iter().map(|o| o.mesh_index));
        }
        instanced
    });
}

/// Encode the instanced shard, handing the refused members BACK to the caller
/// for its flat collection instead of letting them ride as singleton templates.
///
/// [`INSTANCE_MIN_OCCURRENCES`] is passed as `min_group`, so the collator never
/// re-flattens a group that already cleared the count gate; its own safety nets
/// still can (a singular placement, a shape mismatch, or since #3666 a failed
/// reconstruction). Returns the shard bytes, the sorted materialized indices the
/// caller must draw flat, and `Collated::dropped_placeholders`.
///
/// That last one is not a diagnostic here, it is arithmetic the caller owes the
/// viewer. A dropped placeholder is a pose-only occurrence that reaches NEITHER
/// the shard nor the flat collection: its group had no invertible template
/// placement, so there is no `rel` to place it with and no geometry of its own
/// to draw. This is the only call site that feeds pose-only refs at all, so it
/// is the only one that can subtract them from the occurrence count it
/// reports.
///
/// `rtc` must be the model's post-RTC reduction (the same offset the other
/// `collate_*` call site passes), or a rotated occurrence's relative transform
/// flies out to twice the georeference offset.
pub(super) fn encode_shard_routing_refusals_back(
    refs: &[ifc_lite_geometry::InstanceMeshRef],
    finishes: &[[f32; 2]],
    styles: &[u32],
    materialized: usize,
    rtc: [f64; 3],
) -> (Vec<u8>, Vec<usize>, usize) {
    let mut collated =
        ifc_lite_geometry::collate_refs(refs, INSTANCE_MIN_OCCURRENCES as usize, rtc);
    route_reversed_members_flat(&mut collated, materialized);
    let rejected = rejected_to_flat(&collated.flat_indices, materialized);
    let dropped = collated.dropped_placeholders;
    collated.flat_indices.clear();
    let mut shard = ifc_lite_geometry::encode_refs_with_styles(refs, &collated, finishes, styles);
    // Own order holds here: no member with geometry of its own is left under a
    // mirroring transform. One that mirrors belongs to a pose-only member, whose
    // own copy would have been reversed when baked, and `resolve_batch_occurrences`
    // lets those through only when the stored transform says so clearly.
    ifc_lite_geometry::append_own_order_mark(&mut shard);
    (shard, rejected, dropped)
}

/// IFC classes the viewer shows and hides as a WHOLE class, by the mesh's
/// `ifcType` (`IFC_TYPE_TO_VISIBILITY_KEY` in
/// `apps/viewer/src/store/typeVisibilityFilter.ts`: Spaces, Zones, Openings,
/// Virtual elements, Terrain & context, Annotations). Exact names, matched the
/// way that table matches them.
///
/// The instanced shard carries an entity id and a colour per occurrence, and
/// no class. Every class gate in the viewer (viewport, picking, PDF, Cesium,
/// section) filters flat meshes by `ifcType`, so an occurrence of one of these
/// classes that rode the shard ignored its toggle entirely (#5409). Keeping
/// them flat is what lets the one gate see them. They are rarely repeated
/// opaque shapes, so the draw-call cost is nil.
///
/// The wasm contract test builds its fixture from the TypeScript table and
/// fails if any of its classes reaches the shard, so a class added there and
/// not here is caught.
pub(super) const CLASS_TOGGLED_TYPES: &[&str] = &[
    "IfcSpace",
    "IfcSpatialZone",
    "IfcOpeningElement",
    "IfcOpeningStandardCase",
    "IfcVirtualElement",
    "IfcSite",
    "IfcGeographicElement",
    "IfcAnnotation",
];

/// Does the viewer gate this class with a whole-class toggle? See
/// [`CLASS_TOGGLED_TYPES`].
pub(super) fn is_class_toggled(ifc_type: &str) -> bool {
    CLASS_TOGGLED_TYPES.contains(&ifc_type)
}

/// May this mesh ride the instanced shard at all?
///
/// Transparent (alpha below the cutoff), textured (the instanced pipeline has
/// no UV slot), type-product geometry (`geometry_class` 1 = orphan type map,
/// 2 = instanced type map) and class-toggled classes ([`CLASS_TOGGLED_TYPES`])
/// must stay on the flat pipelines for correct blending, texturing,
/// Model/Types view-mode gating and class-visibility gating. This is a gate on
/// the mesh's own properties only — repetition is counted separately, by
/// [`meets_instance_threshold`].
pub(crate) fn is_instancing_candidate(mesh: &MeshData) -> bool {
    mesh.color[3] >= INSTANCED_ALPHA_CUTOFF
        && mesh.texture.is_none()
        && mesh.geometry_class == 0
        && !is_class_toggled(&mesh.ifc_type)
}

/// The rep-identity key this mesh contributes to the per-batch tally, or `None`
/// when it contributes nothing.
///
/// A mesh with no instance metadata, or one whose metadata says
/// `instanceable == false` (void-cut walls, multi-item merges), can never be
/// instanced — so it must not inflate another mesh's group count either, or a
/// group of seven real occurrences plus one un-instanceable lookalike would
/// clear a gate of eight and send seven meshes to a template the eighth cannot
/// share.
pub(super) fn tallyable_rep(mesh: &MeshData) -> Option<u128> {
    mesh.instance
        .as_ref()
        .filter(|im| im.instanceable)
        .map(|im| im.rep_identity)
}

/// Does this mesh's rep group clear the per-batch repetition gate?
///
/// Reads the tally through the SAME key that filled it ([`tallyable_rep`]), so
/// the count consulted here cannot be one a different predicate wrote. A rep
/// absent from the tally counts as zero, never as "unknown, allow".
pub(super) fn meets_instance_threshold(mesh: &MeshData, counts: &FxHashMap<u128, u32>) -> bool {
    tallyable_rep(mesh)
        .is_some_and(|rep| counts.get(&rep).copied().unwrap_or(0) >= INSTANCE_MIN_OCCURRENCES)
}

#[cfg(test)]
#[path = "batch_partition_tests.rs"]
mod tests;

/// Move the refused members into the flat collection, returning how many were
/// ACTUALLY pushed.
///
/// Not `rejected.len()`: the caller subtracts this from the occurrence count it
/// reports to the viewer, so returning an index count that the loop did not
/// reach (a `rejected` entry at or past `instanced.len()`, which
/// [`rejected_to_flat`]'s bound is supposed to make impossible) would undercount
/// the shard's instances while the mesh stayed in it. Counting the pushes makes
/// the returned number a fact about what happened rather than about the input.
///
/// `rejected` is sorted (see [`rejected_to_flat`]), so membership is a binary
/// search rather than a set allocation on a path that runs per batch.
pub(super) fn take_back_rejected(
    instanced: Vec<super::batch_output::FinishedMesh>,
    rejected: &[usize],
    collection: &mut MeshCollection,
) -> usize {
    let mut pushed = 0;
    for (i, (mesh_data, finish, style)) in instanced.into_iter().enumerate() {
        if rejected.binary_search(&i).is_ok() {
            // Drawn flat after all, so it keeps its #5582 finish like any flat mesh.
            collection.add(mesh_js_with_finish(mesh_data, finish, style));
            pushed += 1;
        }
    }
    pushed
}
