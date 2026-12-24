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
use crate::element::StyleSource;

/// Resolve the collected don't-bake occurrences into [`InstanceRecord`]s against the
/// retained template meshes. `meshes` is mutated ONLY by APPENDING recovered orphan
/// flats, mirrored templates and far copies — every other mesh is left untouched — so
/// this is a no-op on the flat path (`raw` empty).
pub(super) fn finalize_instances(
    raw: Vec<(RawInstanceOccurrence, StyleSource)>,
    meshes: &mut Vec<MeshData>,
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
    for (rep, occs) in groups {
        // Template present (the common, expected case): emit template-relative records.
        if let Some(&t_idx) = template_by_rep.get(&rep) {
            if let Some((baked, batch)) = instantiate(&meshes[t_idx], &occs, rtc) {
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
    orphan_flats.sort_by_key(|(mesh, _)| mesh.express_id);
    let (records, styles) = records.into_iter().unzip();
    let mut recovered_styles = Vec::with_capacity(orphan_flats.len());
    for (mesh, style) in orphan_flats {
        meshes.push(mesh);
        recovered_styles.push(style);
    }
    (records, styles, recovered_styles)
}

/// Set in the `rep_identity` of a template baked for the copies that mirror against
/// the materialized one, and of their records. The map's express id fills the 32
/// bits below. Only this finalize sets it.
const MIRRORED: u128 = 1 << 32;

/// The furthest a record may move a point of its copy by storing its transform as
/// f32, in metres. A copy past it, 8 km or more from its template, is baked.
const MAX_NARROWING_M: f64 = 5e-4;

type Occurrence = (RawInstanceOccurrence, StyleSource);
type Meshes = Vec<(MeshData, StyleSource)>;
type Records = Vec<(InstanceRecord, StyleSource)>;

/// `occs` as records against `template`, and against a second one for those that
/// mirror against it. The meshes are that second template and every copy a record
/// would misplace. `None` when a placement cannot be taken back (degenerate), so
/// the group recovers flat instead.
fn instantiate(template: &MeshData, occs: &[Occurrence], rtc: [f64; 3]) -> Option<(Meshes, Records)> {
    let mirrors = |world: &[f64; 16]| {
        ifc_lite_geometry::is_mirroring(&ifc_lite_geometry::Matrix4::from_row_slice(world))
    };
    let side = mirrors(&ifc_lite_geometry::compose_instance_world_row_major(
        template.instance.as_ref()?,
    ));
    // The arrival order is not deterministic, and the lowest-id mirrored copy
    // becomes the second template.
    let mut occs: Vec<&Occurrence> = occs.iter().collect();
    occs.sort_by_key(|(occ, _)| (occ.express_id, occ.geometry_item_id));
    let (same, mirrored): (Vec<_>, Vec<_>) = occs
        .into_iter()
        .partition(|(occ, _)| mirrors(&occ.world_transform) == side);

    let (mut meshes, mut records) = (Vec::new(), Vec::new());
    place(template, &same, rtc, &mut meshes, &mut records)?;
    if let Some(((first, style), rest)) = mirrored.split_first() {
        let second = baked_copy(template, first, rtc)?.with_instance(Some(ifc_lite_geometry::InstanceMeta {
            transform: first.world_transform,
            local_transform: None,
            canonical_transform: None,
            rep_identity: first.rep_identity | MIRRORED,
            instanceable: true,
        }));
        place(&second, rest, rtc, &mut meshes, &mut records)?;
        meshes.push((second, *style));
    }
    Some((meshes, records))
}

/// Every occurrence as an [`InstanceRecord`] against `template`, or as a mesh of its
/// own past [`MAX_NARROWING_M`]. `None` when the template's placement is singular.
fn place(
    template: &MeshData,
    occs: &[&Occurrence],
    rtc: [f64; 3],
    meshes: &mut Meshes,
    records: &mut Records,
) -> Option<()> {
    let meta = template.instance.as_ref()?;
    let m_ref = ifc_lite_geometry::compose_instance_world_row_major(meta);
    let mut reach = [0.0f64; 3];
    for p in template.positions.chunks_exact(3) {
        for k in 0..3 {
            reach[k] = reach[k].max((template.origin[k] + f64::from(p[k])).abs());
        }
    }
    for (occ, style) in occs {
        let (transform, moved) = ifc_lite_geometry::instance_rel_row_major_f32_within(
            &occ.world_transform,
            &m_ref,
            rtc,
            reach,
        )?;
        if moved > MAX_NARROWING_M {
            meshes.push((baked_copy(template, occ, rtc)?, *style));
            continue;
        }
        records.push((InstanceRecord {
            express_id: occ.express_id,
            ifc_type: occ.ifc_type.clone(),
            global_id: occ.global_id.clone(),
            name: occ.name.clone(),
            presentation_layer: occ.presentation_layer.clone(),
            color: occ.color,
            template_express_id: template.express_id,
            rep_identity: meta.rep_identity,
            transform,
            geometry_item_id: occ.geometry_item_id,
        }, *style));
    }
    Some(())
}

/// `occ` as a mesh of its own, moved there from `template`.
fn baked_copy(template: &MeshData, occ: &RawInstanceOccurrence, rtc: [f64; 3]) -> Option<MeshData> {
    let template = ifc_lite_geometry::InstanceMeshRef {
        positions: &template.positions,
        normals: &template.normals,
        indices: &template.indices,
        origin: template.origin,
        instance_meta: template.instance.as_ref(),
        entity_id: template.express_id,
        color: template.color,
        item_id: template.geometry_item_id,
    };
    let (baked, origin) =
        ifc_lite_geometry::bake_template_at_world(&template, &occ.world_transform, rtc)?;
    Some(occurrence_mesh(occ, baked).with_origin(origin))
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
        if m.positions.is_empty() {
            continue;
        }
        if let Some(im) = m.instance.as_ref().filter(|im| im.instanceable) {
            templates.entry(im.rep_identity).or_insert_with(|| info(i, m));
        }
    }
    templates
}

/// Rebuild each don't-bake occurrence of `rep` as a standalone flat [`MeshData`],
/// baked from the shared mapped-source registry at the occurrence's world
/// transform (post-RTC) — geometrically identical to the occurrence the flat path
/// would have produced. No instancing benefit, but correct and never a silent loss.
///
/// ONE home for the occurrence → `MeshData` mapping. The native finalize below and
/// the browser batch's `resolve_batch_occurrences`
/// (`rust/wasm-bindings/src/api/gpu_meshes/instancing.rs`) are the same recovery on
/// two targets, and were near-verbatim clones: the same lookup, the same bake, the
/// same empty check, the same `MeshData` literal. #2985's dropped item id had to be
/// found, fixed and tested twice because of that. The next per-occurrence field is
/// added here once.
///
/// Returns `false` when `rep`'s source is absent from the registry, so nothing was
/// recovered. That is the ONLY thing the two callers differ on, and it stays at the
/// call sites: the native side logs it, the browser side has no tracing sink and
/// cannot reach the case anyway.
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
    // Mapped rep_identity is the RepresentationMap source id (always < 2^32); a
    // direct-solid tag never reaches this don't-bake path.
    let source_id = rep as u32;
    let source = mapped_item_cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&source_id)
        .cloned();
    let Some(source) = source else {
        return false;
    };
    for (occ, context) in occs {
        let baked = ifc_lite_geometry::bake_source_at_world(&source, &occ.world_transform, rtc);
        if baked.0.is_empty() || baked.2.is_empty() {
            continue;
        }
        emit(occurrence_mesh(occ, baked), context);
    }
    true
}

/// A don't-bake occurrence as a mesh of its own, over its baked
/// `(positions, normals, indices)`.
fn occurrence_mesh(
    occ: &RawInstanceOccurrence,
    (positions, normals, indices): (Vec<f32>, Vec<f32>, Vec<u32>),
) -> MeshData {
    MeshData::new(occ.express_id, occ.ifc_type.clone(), positions, normals, indices, occ.color)
        .with_element_metadata(
            occ.global_id.clone(),
            occ.name.clone(),
            occ.presentation_layer.clone(),
        )
        // #2985: a recovered occurrence renders FLAT, so its item id has to
        // ride the mesh rather than the shard — without this the one path
        // that produces no instance record also reports no source item, and
        // the absence is indistinguishable from "this geometry has none".
        // `false` = the id is a representation item, never a material (#3199).
        .with_style_metadata(None, occ.geometry_item_id, false)
}

#[cfg(test)]
mod orphan_recovery_tests {
    //! #2985. The orphan branch is the ONE path here that emits no
    //! [`InstanceRecord`], so it is the one place the item id cannot ride the
    //! record and has to ride the recovered `MeshData` instead. Left unwired it
    //! would fail silently: a consumer cannot tell "this occurrence lost its id"
    //! from "this geometry has no item", which is exactly how the id was being
    //! dropped before.
    use super::*;
    use std::sync::{Arc, Mutex};

    const REP: u128 = 4242;
    const ITEM_ID: u32 = 4638;

    fn occurrence(express_id: u32, geometry_item_id: Option<u32>) -> RawInstanceOccurrence {
        RawInstanceOccurrence {
            express_id,
            ifc_type: "IfcFlowFitting".to_string(),
            global_id: None,
            name: None,
            presentation_layer: None,
            color: [1.0, 1.0, 1.0, 1.0],
            rep_identity: REP,
            world_transform: [
                1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
            ],
            geometry_item_id,
        }
    }

    /// A registered source is REQUIRED: with an empty registry `recover_occurrences_flat`
    /// returns before building any `MeshData`, and an assertion over zero recovered
    /// meshes would pass no matter what the field held.
    fn cache_with_source() -> ifc_lite_geometry::SharedMappedItemCache {
        let mut source = ifc_lite_geometry::Mesh::new();
        source.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        source.normals = vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
        source.indices = vec![0, 1, 2];
        let map: FxHashMap<u32, Arc<ifc_lite_geometry::Mesh>> =
            [(REP as u32, Arc::new(source))].into_iter().collect();
        Arc::new(Mutex::new(map))
    }

    #[test]
    fn an_orphan_recovered_flat_reports_its_item_id() {
        // No mesh carries this rep_identity ⇒ no template ⇒ the orphan branch.
        let mut meshes: Vec<MeshData> = Vec::new();
        let (records, _, recovered_styles) = finalize_instances(
            vec![(occurrence(7, Some(ITEM_ID)), StyleSource::Style(42))],
            &mut meshes,
            &cache_with_source(),
            [0.0, 0.0, 0.0],
        );

        assert_eq!(recovered_styles, [StyleSource::Style(42)]);
        assert!(records.is_empty(), "an orphan emits no InstanceRecord");
        assert_eq!(meshes.len(), 1, "the orphan must be recovered flat, not dropped");
        assert_eq!(
            meshes[0].geometry_item_id,
            Some(ITEM_ID),
            "the recovered orphan lost the item id the occurrence carried"
        );
        // #3199 disjointness: the id is a representation item, never a material.
        assert_eq!(meshes[0].material_id, None);
    }

    #[test]
    fn an_orphan_with_no_item_stays_absent_rather_than_reporting_zero() {
        // `with_style_metadata` filters a 0 source id to None on both fields; a
        // recovered occurrence that genuinely had no item must land there too,
        // not on a fabricated `#0` a host would follow to nothing.
        let mut meshes: Vec<MeshData> = Vec::new();
        finalize_instances(
            vec![(occurrence(7, None), StyleSource::Unstyled)],
            &mut meshes,
            &cache_with_source(),
            [0.0, 0.0, 0.0],
        );
        assert_eq!(meshes.len(), 1);
        assert_eq!(meshes[0].geometry_item_id, None);
        assert_eq!(meshes[0].material_id, None);
    }
}

#[cfg(test)]
#[path = "instancing_shared_tests.rs"]
mod shared_helper_tests;
