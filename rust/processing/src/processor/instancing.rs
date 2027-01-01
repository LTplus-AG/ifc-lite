// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #1623 Phase 2 "don't-bake" finalize: turn the geometry phase's collected
//! [`RawInstanceOccurrence`]s into [`InstanceRecord`]s against the retained template
//! meshes, recovering any (effectively unreachable) orphan from the shared source
//! registry so geometry is never silently lost. A record is its transform applied to
//! its template and nothing else, and a mirrored copy needs the reverse triangle
//! order (#14582): the plan materializes one template per source, so the copies that
//! mirror against it get a template of their own here, baked from that one.
//!
//! Also the home of what this finalize shares with the browser batch's
//! `resolve_batch_occurrences` (`rust/wasm-bindings/src/api/gpu_meshes/instancing.rs`):
//! occurrence grouping ([`group_occurrences_by_rep`]), template selection
//! ([`index_templates_by_rep`]) and flat recovery ([`recover_occurrences_flat`])
//! (EDGE-WASM-18, #8341). The keep-or-recover decision is NOT shared, because
//! the policies differ: native runs once, model-wide, and turns every group
//! with a template into template-relative records; the browser runs per batch,
//! over that batch's templates only, and keeps a group on the IFNS shard only
//! when its template is shard-eligible and the group clears the instancing
//! threshold, splitting off class-toggled occurrences.

use crate::types::mesh::{InstanceRecord, MeshData, RawInstanceOccurrence};
use rustc_hash::FxHashMap;
use crate::element::{StyleSource, Unjoined};
use anchor::{mesh_is_valid_template, Anchor};
use std::sync::Arc;

mod anchor;
mod larger;
pub use larger::LargerCopies;
#[cfg(test)]
mod joined_corner_tests;

/// Resolve the collected don't-bake occurrences into [`InstanceRecord`]s against the
/// retained template meshes. `meshes` is mutated ONLY by APPENDING recovered orphan
/// flats, mirrored templates and far copies — every other mesh is left untouched — so
/// this is a no-op on the flat path (`raw` empty). `unjoined` has the corners of every
/// template that joining changed (#14824).
pub(super) fn finalize_joined_instances(
    raw: Vec<(RawInstanceOccurrence, StyleSource)>,
    meshes: &mut Vec<MeshData>,
    unjoined: &[Unjoined],
    mapped_item_cache: &ifc_lite_geometry::SharedMappedItemCache,
    rtc: [f64; 3],
) -> (Vec<InstanceRecord>, Vec<StyleSource>, Vec<StyleSource>) {
    if raw.is_empty() {
        return (Vec::new(), Vec::new(), Vec::new());
    }
    // rep_identity ⇒ the template mesh's index (the min-id occurrence that materialized).
    let template_by_rep = index_templates_by_rep(meshes.iter(), |i, _| i);

    let mut records = Vec::new();
    let mut orphan_flats = Vec::new();
    let mut groups = FxHashMap::<_, Vec<_>>::default();
    for (occ, style) in raw {
        groups.entry(occ.rep_identity).or_default().push((occ, style));
    }
    let mut groups: Vec<_> = groups.into_iter().collect();
    groups.sort_by_key(|(rep, _)| *rep);
    for (rep, mut occs) in groups {
        // Template present (the common, expected case): emit template-relative records.
        if let Some(&t_idx) = template_by_rep.get(&rep) {
            if let Some(larger) = LargerCopies::of(&meshes[t_idx], unjoined) {
                let (own, rest): (Vec<_>, Vec<_>) = occs.into_iter().partition(|(occ, _)| larger.include(occ));
                occs = rest;
                for (occ, style) in own {
                    match larger.bake(&occ, mapped_item_cache, rtc) {
                        Some(mesh) => orphan_flats.push((mesh, style)),
                        None => tracing::warn!(express_id = occ.express_id, "instancing: failed to bake a larger copy"),
                    }
                }
            }
            if let Some((baked, batch)) = instantiate(&meshes[t_idx], &occs, mapped_item_cache, rtc) {
                orphan_flats.extend(baked);
                records.extend(batch);
                continue;
            }
        }
        // Orphan / degenerate recovery: reconstruct each occurrence as a flat mesh
        // from the shared source registry. Effectively unreachable for the eligible
        // single-solid type-instanced set (their template occurrence always
        // materializes), but guarantees no geometry is ever dropped.
        if !recover_occurrences(
            rep, occs.iter().map(|(occ, style)| (occ, *style)), mapped_item_cache, rtc,
            |mesh, style| orphan_flats.push((mesh, style)),
        ) {
            tracing::warn!(
                source_id = rep as u32,
                occurrences = occs.len(),
                "instancing: orphan mapped source missing from registry; occurrences dropped"
            );
        }
    }
    // The occurrences arrived in parallel-collection (nondeterministic) order; sort
    // both outputs by element id so the instanced result is deterministic run to run.
    records.sort_by_key(|(record, _)| (record.express_id, record.rep_identity));
    orphan_flats.sort_by_key(|(mesh, _)| {
        (mesh.express_id, mesh.instance.as_ref().map(|i| i.rep_identity))
    });
    let (records, styles) = records.into_iter().unzip();
    let mut recovered_styles = Vec::with_capacity(orphan_flats.len());
    for (mesh, style) in orphan_flats {
        meshes.push(mesh);
        recovered_styles.push(style);
    }
    (records, styles, recovered_styles)
}

/// [`finalize_joined_instances`] where no template was changed.
#[cfg(test)]
fn finalize_instances(
    raw: Vec<(RawInstanceOccurrence, StyleSource)>,
    meshes: &mut Vec<MeshData>,
    mapped_item_cache: &ifc_lite_geometry::SharedMappedItemCache,
    rtc: [f64; 3],
) -> (Vec<InstanceRecord>, Vec<StyleSource>, Vec<StyleSource>) {
    finalize_joined_instances(raw, meshes, &[], mapped_item_cache, rtc)
}

/// The furthest a record may move a point of its copy — combining matrix f32
/// narrowing and amplification of the template's f32 vertex rounding — in
/// metres. Past it, a copy starts or uses a nearby anchor or bakes flat.
const MAX_NARROWING_M: f64 = 5e-4;

/// Maximum anchor templates retained per handedness side for one map. Bounds
/// per-occurrence scan work while letting distant clusters or scale regimes
/// share one anchor instead of cloning one mesh per copy (#14582).
const MAX_ANCHORS_PER_SIDE: usize = 8;

type Occurrence = (RawInstanceOccurrence, StyleSource);
type Meshes = Vec<(MeshData, StyleSource)>;
type Records = Vec<(InstanceRecord, StyleSource)>;

/// Shared finalize context for placing occurrences against side anchors.
struct PlaceCtx<'a> {
    original: &'a MeshData,
    cache: &'a ifc_lite_geometry::SharedMappedItemCache,
    rtc: [f64; 3],
    next_slot: u128,
    meshes: Meshes,
    records: Records,
}

/// `occs` as records against `template`, opposite-side templates, and nearby
/// anchors when a record would lose precision or turn singular. `None` when no
/// stable geometry can be baked, so the group falls back to source recovery.
fn instantiate(
    template: &MeshData,
    occs: &[Occurrence],
    mapped_item_cache: &ifc_lite_geometry::SharedMappedItemCache,
    rtc: [f64; 3],
) -> Option<(Meshes, Records)> {
    let mirrors = |world: &[f64; 16]| {
        ifc_lite_geometry::is_mirroring(&ifc_lite_geometry::Matrix4::from_row_slice(world))
    };
    let original_anchor = Anchor::from_mesh(template, rtc, [0.0; 3], false)?;
    let side = mirrors(original_anchor.placement.world());
    let mut occs: Vec<&Occurrence> = occs.iter().collect();
    occs.sort_by_key(|(occ, _)| (occ.express_id, occ.geometry_item_id));
    let (same, mirrored): (Vec<_>, Vec<_>) = occs
        .into_iter()
        .partition(|(occ, _)| mirrors(&occ.world_transform) == side);

    let mut ctx = PlaceCtx {
        original: template,
        cache: mapped_item_cache,
        rtc,
        next_slot: 1,
        meshes: Vec::new(),
        records: Vec::new(),
    };
    place_side(&mut ctx, &mut vec![original_anchor], &same);
    place_side(&mut ctx, &mut Vec::new(), &mirrored);
    Some((ctx.meshes, ctx.records))
}

/// Place occurrences on one handedness side against `anchors`. Any copy whose
/// f32 relative transform would be singular, non-finite, or lose more than
/// [`MAX_NARROWING_M`] is baked from stable geometry (`original` or canonical
/// source, never a derived anchor) and promoted up to [`MAX_ANCHORS_PER_SIDE`].
/// A single copy that cannot bake into finite f32s is isolated and skipped so
/// healthy siblings in the group keep their records and origins (#14582).
fn place_side(ctx: &mut PlaceCtx<'_>, anchors: &mut Vec<Anchor>, occs: &[&Occurrence]) {
    for (occ, style) in occs {
        let mut sharing = anchors.iter().filter(|a| !a.joined || !a.scale.is_smaller_than(&occ.world_transform));
        if let Some((anchor, transform)) = sharing.find_map(|anchor| {
            Some((anchor, anchor.placement.place(&occ.world_transform, MAX_NARROWING_M)?))
        }) {
            ctx.records.push((InstanceRecord {
                express_id: occ.express_id,
                ifc_type: occ.ifc_type.clone(),
                global_id: occ.global_id.clone(),
                name: occ.name.clone(),
                presentation_layer: occ.presentation_layer.clone(),
                color: occ.color,
                template_express_id: anchor.express_id,
                rep_identity: anchor.rep_identity,
                transform,
                geometry_item_id: occ.geometry_item_id,
            }, *style));
            continue;
        }
        let Some((mut baked, inherited_error, promotable, joined)) =
            bake_stable_copy(ctx.original, occ, ctx.cache, ctx.rtc)
        else {
            tracing::warn!(
                express_id = occ.express_id,
                source_id = occ.rep_identity as u32,
                "instancing: failed to bake non-finite or singular occurrence"
            );
            continue;
        };
        if promotable && anchors.len() < MAX_ANCHORS_PER_SIDE {
            debug_assert!(occ.rep_identity <= u128::from(u32::MAX), "the slot takes the high bits");
            let rep_identity = occ.rep_identity | (ctx.next_slot << 32);
            ctx.next_slot += 1;
            baked = baked.with_instance(Some(ifc_lite_geometry::InstanceMeta {
                transform: occ.world_transform,
                local_transform: None,
                canonical_transform: None,
                rep_identity,
                instanceable: true,
            }));
            if let Some(anchor) = Anchor::from_mesh(&baked, ctx.rtc, inherited_error, joined) {
                anchors.push(anchor);
            }
        }
        ctx.meshes.push((baked, *style));
    }
}

/// Bake `occ` from `original` when doing so keeps f32 rounding within
/// [`MAX_NARROWING_M`], otherwise from the canonical mapped source in
/// `mapped_item_cache` — never from a derived/squashed anchor (#14582).
/// When the cache withheld the source, falls back to finite `original` baking
/// (marked non-promotable) so a valid occurrence is never silently dropped.
/// Only a copy of the source has gaps of its own to close; the last value says if it had.
fn bake_stable_copy(
    original: &MeshData,
    occ: &RawInstanceOccurrence,
    mapped_item_cache: &ifc_lite_geometry::SharedMappedItemCache,
    rtc: [f64; 3],
) -> Option<(MeshData, [f64; 3], bool, bool)> {
    let original_ref = as_ref(original);
    if let Some((baked, origin, inherited_error)) =
        ifc_lite_geometry::bake_template_at_world(&original_ref, &occ.world_transform, rtc, MAX_NARROWING_M)
    {
        return Some((occurrence_mesh(occ, baked).with_origin(origin), inherited_error, true, false));
    }
    match cut_shape(mapped_item_cache, occ.rep_identity) {
        Some(source) => {
            let (baked, origin, origin_err) =
                ifc_lite_geometry::bake_source_with_origin(&source, &occ.world_transform, rtc)?;
            let promotable = origin_err.iter().all(|v| v.is_finite());
            let (mesh, joined) = crate::element::close_copy(occurrence_mesh(occ, baked).with_origin(origin));
            Some((mesh, origin_err, promotable, joined))
        }
        None => {
            let (baked, origin, inherited_error) =
                ifc_lite_geometry::bake_template_at_world(&original_ref, &occ.world_transform, rtc, f64::INFINITY)?;
            Some((occurrence_mesh(occ, baked).with_origin(origin), inherited_error, false, false))
        }
    }
}

fn as_ref(mesh: &MeshData) -> ifc_lite_geometry::InstanceMeshRef<'_> {
    ifc_lite_geometry::InstanceMeshRef {
        positions: &mesh.positions,
        normals: &mesh.normals,
        indices: &mesh.indices,
        origin: mesh.origin,
        instance_meta: mesh.instance.as_ref(),
        entity_id: mesh.express_id,
        color: mesh.color,
        item_id: mesh.geometry_item_id,
    }
}

/// The shape that the copies of `rep` share, as it was cut.
fn cut_shape(cache: &ifc_lite_geometry::SharedMappedItemCache, rep: u128) -> Option<Arc<ifc_lite_geometry::Mesh>> {
    cache.lock().unwrap_or_else(|e| e.into_inner()).get(&(rep as u32)).cloned()
}

/// Group don't-bake occurrences by shared-template key (`rep_identity`, the
/// `IfcRepresentationMap` id). Groups come back in ascending rep order so the
/// output is deterministic; each group keeps its occurrences in arrival order.
pub fn group_occurrences_by_rep(
    raw: Vec<RawInstanceOccurrence>,
) -> Vec<(u128, Vec<RawInstanceOccurrence>)> {
    let mut by_rep: FxHashMap<u128, Vec<RawInstanceOccurrence>> = FxHashMap::default();
    for occ in raw {
        by_rep.entry(occ.rep_identity).or_default().push(occ);
    }
    let mut groups: Vec<(u128, Vec<RawInstanceOccurrence>)> = by_rep.into_iter().collect();
    groups.sort_by_key(|(rep, _)| *rep);
    groups
}

/// Index the template meshes a set of occurrences can be placed against, by
/// `rep_identity`. A template is a non-empty mesh whose instance metadata is
/// `instanceable`; the FIRST such mesh per rep wins. `info` maps the winner's
/// position in `meshes` and the mesh itself to what the caller records: the
/// native finalize keeps the index, the browser batch its shard eligibility.
/// The caller decides the scope `meshes` covers (the whole model natively, one
/// batch in the browser).
pub fn index_templates_by_rep<'a, T>(
    meshes: impl IntoIterator<Item = &'a MeshData>,
    mut info: impl FnMut(usize, &'a MeshData) -> T,
) -> FxHashMap<u128, T> {
    let mut templates: FxHashMap<u128, T> = FxHashMap::default();
    for (i, m) in meshes.into_iter().enumerate() {
        let Some(im) = m.instance.as_ref().filter(|im| im.instanceable) else { continue };
        // The check reads every vertex, so only a mesh that would win gets it.
        if !templates.contains_key(&im.rep_identity) && mesh_is_valid_template(m) {
            templates.insert(im.rep_identity, info(i, m));
        }
    }
    templates
}

/// Rebuild each don't-bake occurrence of `rep` as a standalone flat [`MeshData`],
/// baked from the shared mapped-source registry at the occurrence's world
/// transform (post-RTC). Shared between native finalize and the browser batch
/// (`rust/wasm-bindings/src/api/gpu_meshes/instancing.rs`, #2985). Returns `false`
/// when `rep`'s source is absent from the registry.
pub fn recover_occurrences_flat(
    rep: u128,
    occs: &[RawInstanceOccurrence],
    mapped_item_cache: &ifc_lite_geometry::SharedMappedItemCache,
    rtc: [f64; 3],
    out: &mut Vec<MeshData>,
) -> bool {
    recover_occurrences(
        rep, occs.iter().map(|occ| (occ, ())), mapped_item_cache, rtc,
        |mesh, ()| out.push(mesh),
    )
}

fn recover_occurrences<'a, T>(
    rep: u128,
    occs: impl IntoIterator<Item = (&'a RawInstanceOccurrence, T)>,
    mapped_item_cache: &ifc_lite_geometry::SharedMappedItemCache,
    rtc: [f64; 3],
    mut emit: impl FnMut(MeshData, T),
) -> bool {
    let Some(source) = cut_shape(mapped_item_cache, rep) else {
        return false;
    };
    for (occ, context) in occs {
        let baked = ifc_lite_geometry::bake_source_at_world(&source, &occ.world_transform, rtc);
        if baked.0.is_empty()
            || baked.2.is_empty()
            || !baked.0.iter().all(|v| v.is_finite())
            || !baked.1.iter().all(|v| v.is_finite())
        {
            continue;
        }
        emit(crate::element::close_copy(occurrence_mesh(occ, baked)).0, context);
    }
    true
}

/// A don't-bake occurrence as a mesh of its own, carrying its item id (#2985, #3199).
fn occurrence_mesh(
    occ: &RawInstanceOccurrence,
    (positions, normals, indices): (Vec<f32>, Vec<f32>, Vec<u32>),
) -> MeshData {
    MeshData::new(occ.express_id, occ.ifc_type.clone(), positions, normals, indices, occ.color)
        .with_element_metadata(occ.global_id.clone(), occ.name.clone(), occ.presentation_layer.clone())
        .with_style_metadata(None, occ.geometry_item_id, false)
}

#[cfg(test)]
#[path = "instancing_shared_tests.rs"]
mod shared_helper_tests;
