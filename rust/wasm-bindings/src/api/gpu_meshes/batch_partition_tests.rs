// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Tests for the batch partition's routing rules.
//!
//! The recurring shape these guard against is a fixture that cannot observe
//! the rule: one mesh, or meshes that are all alike, satisfies a batching gate
//! no matter what the gate says. So every count fixture below mixes group
//! sizes, and the threshold is probed at exactly `INSTANCE_MIN_OCCURRENCES`
//! and at one below — a group of "clearly many" would pass an off-by-one gate.

use super::*;
use ifc_lite_geometry::InstanceMeta;
use ifc_lite_processing::{MeshData, MeshTextureData};

/// An opaque, untextured, ordinary-occurrence mesh with no instance metadata:
/// the baseline every case below perturbs in exactly one respect.
fn plain_mesh() -> MeshData {
    MeshData::new(
        1,
        "IfcWall".to_string(),
        vec![0.0, 0.0, 0.0],
        vec![0.0, 0.0, 1.0],
        vec![0],
        [0.5, 0.5, 0.5, 1.0],
    )
}

fn meta(rep_identity: u128, instanceable: bool) -> InstanceMeta {
    InstanceMeta {
        transform: [0.0; 16],
        local_transform: None,
        canonical_transform: None,
        rep_identity,
        instanceable,
    }
}

fn mesh_with(rep_identity: u128, instanceable: bool) -> MeshData {
    plain_mesh().with_instance(Some(meta(rep_identity, instanceable)))
}

fn textured() -> MeshTextureData {
    MeshTextureData {
        texture_id: 7,
        rgba: None,
        width: 1,
        height: 1,
        url: Some("t.png".to_string()),
        repeat_s: true,
        repeat_t: true,
    }
}

// ───────────────────────────────────────────────────────────────────────────
// is_instancing_candidate — the per-mesh gate
// ───────────────────────────────────────────────────────────────────────────

/// Alpha is compared at a cutoff, so the informative fixtures are AT it and
/// just under it. "Fully opaque vs fully transparent" passes with the
/// comparison flipped to `>` or the cutoff moved anywhere in (0, 1).
#[test]
fn the_alpha_gate_admits_exactly_the_cutoff_and_rejects_just_under() {
    let mut at_cutoff = plain_mesh();
    at_cutoff.color[3] = INSTANCED_ALPHA_CUTOFF;
    assert!(
        is_instancing_candidate(&at_cutoff),
        "alpha == the cutoff is opaque: the renderer's own split is `>=`, and \
         disagreeing sends the same mesh down two different pipelines"
    );

    let mut just_under = plain_mesh();
    just_under.color[3] = INSTANCED_ALPHA_CUTOFF - 0.01;
    assert!(
        !is_instancing_candidate(&just_under),
        "just below the cutoff is transparent and must stay on the flat path"
    );

    let mut fully_opaque = plain_mesh();
    fully_opaque.color[3] = 1.0;
    assert!(is_instancing_candidate(&fully_opaque));
}

/// The cutoff's VALUE, not just the sharpness of the boundary around it.
///
/// Every other test here spells the threshold as the constant, so all of them
/// stay green with it set to anything at all — and this one is a MIRROR of
/// `OPAQUE_ALPHA_CUTOFF` in `packages/renderer/src/overlay-routing.ts`, not a
/// free choice. If the two drift, the wasm partition calls a mesh opaque that
/// the renderer blends (or the reverse) and the same geometry takes two
/// incompatible pipelines.
#[test]
fn the_alpha_cutoff_still_mirrors_the_renderers_constant() {
    assert_eq!(
        INSTANCED_ALPHA_CUTOFF, 0.99,
        "must equal OPAQUE_ALPHA_CUTOFF in packages/renderer/src/overlay-routing.ts; \
         change both together or not at all"
    );
}

/// Alpha is `color[3]`, not any other lane. A grey fixture cannot see a gate
/// that reads `color[0]`, so this one makes the RGB lanes disagree with alpha
/// in both directions.
#[test]
fn the_alpha_gate_reads_the_alpha_lane_not_a_colour_lane() {
    let mut opaque_but_dark = plain_mesh();
    opaque_but_dark.color = [0.0, 0.1, 0.2, 1.0];
    assert!(
        is_instancing_candidate(&opaque_but_dark),
        "a black opaque mesh is still opaque"
    );

    let mut bright_but_transparent = plain_mesh();
    bright_but_transparent.color = [1.0, 1.0, 1.0, 0.3];
    assert!(
        !is_instancing_candidate(&bright_but_transparent),
        "a white translucent mesh is still transparent"
    );
}

#[test]
fn textured_meshes_are_never_candidates() {
    let mut mesh = plain_mesh();
    mesh.texture = Some(textured());
    assert!(
        !is_instancing_candidate(&mesh),
        "the instanced pipeline has no UV slot, so a textured mesh routed \
         there would render untextured"
    );
}

/// `geometry_class` 1 and 2 are type-product geometry, which the viewer's
/// Model/Types switch filters on the flat path only. Testing class 1 alone
/// would pass with the gate written `!= 1`.
#[test]
fn only_ordinary_occurrence_geometry_is_a_candidate() {
    for class in [1u8, 2u8] {
        let mut mesh = plain_mesh();
        mesh.geometry_class = class;
        assert!(
            !is_instancing_candidate(&mesh),
            "geometry_class {class} is type-product geometry: the instanced \
             path has no view-mode filter, so it would draw unconditionally"
        );
    }
    let mut occurrence = plain_mesh();
    occurrence.geometry_class = 0;
    assert!(is_instancing_candidate(&occurrence));
}

/// #5409: an opaque, repeated `IfcOpeningElement` rode the shard, which carries
/// no class, so the Openings toggle never reached it. Every class-toggled class
/// must stay flat; a physical class with the same shape must still instance,
/// or the gate would be refusing everything rather than reading the class.
#[test]
fn class_toggled_classes_stay_flat_and_physical_classes_still_instance() {
    for class in CLASS_TOGGLED_TYPES {
        let mut mesh = plain_mesh();
        mesh.ifc_type = (*class).to_string();
        assert!(
            !is_instancing_candidate(&mesh),
            "{class} is gated by a whole-class viewer toggle; on the shard it \
             would ignore that toggle"
        );
    }
    for class in ["IfcWall", "IfcDoor", "IfcMember", "IfcOpeningElementType"] {
        let mut mesh = plain_mesh();
        mesh.ifc_type = class.to_string();
        assert!(is_instancing_candidate(&mesh), "{class} is not class-toggled");
    }
}

/// The candidate gate is about the mesh's own properties. Instance metadata
/// decides repetition, not eligibility — so a candidate with no metadata is
/// still a candidate (it just tallies nothing and lands on the flat path).
#[test]
fn candidacy_does_not_depend_on_instance_metadata() {
    assert!(is_instancing_candidate(&plain_mesh()));
    assert!(is_instancing_candidate(&mesh_with(9, false)));
}

// ───────────────────────────────────────────────────────────────────────────
// tallyable_rep — what may inflate a group count
// ───────────────────────────────────────────────────────────────────────────

/// The three metadata states must give three different answers. A fixture with
/// only "has metadata" vs "has none" cannot see `instanceable` being ignored.
#[test]
fn only_instanceable_metadata_contributes_to_the_tally() {
    assert_eq!(tallyable_rep(&mesh_with(42, true)), Some(42));
    assert_eq!(
        tallyable_rep(&mesh_with(42, false)),
        None,
        "a void-cut or multi-item mesh can never instance, so it must not \
         inflate the count that sends its lookalikes to a shared template"
    );
    assert_eq!(tallyable_rep(&plain_mesh()), None, "no metadata, no tally");
}

// ───────────────────────────────────────────────────────────────────────────
// meets_instance_threshold — the per-batch repetition gate
// ───────────────────────────────────────────────────────────────────────────

/// Build the tally the partition builds: candidates only, instanceable only.
fn tally(meshes: &[MeshData]) -> rustc_hash::FxHashMap<u128, u32> {
    let mut counts: rustc_hash::FxHashMap<u128, u32> = rustc_hash::FxHashMap::default();
    for m in meshes {
        if is_instancing_candidate(m) {
            if let Some(rep) = tallyable_rep(m) {
                *counts.entry(rep).or_insert(0) += 1;
            }
        }
    }
    counts
}

/// Exactly at the threshold passes, one below does not. Both groups are in the
/// SAME batch with DIFFERENT sizes: a batch holding one group of one size
/// cannot tell a `>=` gate from a `>` one, nor a gate reading the wrong key.
#[test]
fn the_repetition_gate_is_inclusive_at_the_threshold() {
    const AT: u128 = 100;
    const UNDER: u128 = 200;
    let mut meshes: Vec<MeshData> = Vec::new();
    for _ in 0..INSTANCE_MIN_OCCURRENCES {
        meshes.push(mesh_with(AT, true));
    }
    for _ in 0..(INSTANCE_MIN_OCCURRENCES - 1) {
        meshes.push(mesh_with(UNDER, true));
    }
    let counts = tally(&meshes);
    assert_eq!(counts.get(&AT), Some(&INSTANCE_MIN_OCCURRENCES));
    assert_eq!(counts.get(&UNDER), Some(&(INSTANCE_MIN_OCCURRENCES - 1)));

    assert!(
        meets_instance_threshold(&mesh_with(AT, true), &counts),
        "a group of exactly INSTANCE_MIN_OCCURRENCES is instanced"
    );
    assert!(
        !meets_instance_threshold(&mesh_with(UNDER, true), &counts),
        "one short of the threshold stays flat"
    );
}

/// A group that reaches the threshold only by counting meshes that cannot
/// instance must NOT pass: seven real occurrences plus one un-instanceable
/// lookalike is seven, not eight.
#[test]
fn un_instanceable_lookalikes_do_not_push_a_group_over_the_threshold() {
    const REP: u128 = 300;
    let mut meshes: Vec<MeshData> = Vec::new();
    for _ in 0..(INSTANCE_MIN_OCCURRENCES - 1) {
        meshes.push(mesh_with(REP, true));
    }
    meshes.push(mesh_with(REP, false));
    assert_eq!(
        meshes.len() as u32,
        INSTANCE_MIN_OCCURRENCES,
        "the fixture really does hold threshold-many meshes of this rep"
    );

    let counts = tally(&meshes);
    assert_eq!(counts.get(&REP), Some(&(INSTANCE_MIN_OCCURRENCES - 1)));
    assert!(!meets_instance_threshold(&mesh_with(REP, true), &counts));
}

/// Transparent and textured meshes share their rep_identity with the opaque
/// ones, so a tally that counted every mesh instead of every CANDIDATE would
/// read the same number here — and route the group to a shard the transparent
/// members cannot join.
#[test]
fn non_candidate_meshes_do_not_inflate_the_tally() {
    const REP: u128 = 400;
    let mut meshes: Vec<MeshData> = Vec::new();
    for _ in 0..(INSTANCE_MIN_OCCURRENCES - 2) {
        meshes.push(mesh_with(REP, true));
    }
    let mut glass = mesh_with(REP, true);
    glass.color[3] = 0.4;
    meshes.push(glass);
    let mut tiled = mesh_with(REP, true);
    tiled.texture = Some(textured());
    meshes.push(tiled);

    let counts = tally(&meshes);
    assert_eq!(
        counts.get(&REP),
        Some(&(INSTANCE_MIN_OCCURRENCES - 2)),
        "the glass and the textured mesh must not be counted"
    );
    assert!(!meets_instance_threshold(&mesh_with(REP, true), &counts));
}

/// The gate reads the tally through the mesh's OWN rep key. A batch with a
/// single rep cannot observe a gate that reads any-group-passes.
#[test]
fn the_gate_reads_the_meshs_own_rep_group() {
    const BIG: u128 = 500;
    const SMALL: u128 = 600;
    let mut meshes: Vec<MeshData> = Vec::new();
    for _ in 0..(INSTANCE_MIN_OCCURRENCES * 3) {
        meshes.push(mesh_with(BIG, true));
    }
    meshes.push(mesh_with(SMALL, true));
    let counts = tally(&meshes);

    assert!(meets_instance_threshold(&mesh_with(BIG, true), &counts));
    assert!(
        !meets_instance_threshold(&mesh_with(SMALL, true), &counts),
        "a singleton stays flat even when another group in the batch is huge"
    );
    assert!(
        !meets_instance_threshold(&mesh_with(999, true), &counts),
        "a rep absent from the tally counts as zero, never as 'unknown, allow'"
    );
    assert!(
        !meets_instance_threshold(&mesh_with(BIG, false), &counts),
        "an un-instanceable mesh never instances, whatever its group's count"
    );
}

/// The occurrence count handed to the viewer must equal the instances actually
/// in the shard.
///
/// Three things leave `refs` on the way to the shard, and the count has to
/// follow all three. Members the collator refuses are taken back for the flat
/// collection (`rejected`), and that was subtracted. But a pose-only #1623
/// placeholder whose group has no invertible template placement reaches NEITHER
/// side: there is no `rel` to place it with and no geometry of its own to draw.
/// That one was not subtracted, so a batch containing such a group reported more
/// occurrences than it drew, and this partition is the only caller that feeds
/// pose-only refs at all.
#[test]
fn the_reported_occurrence_count_equals_what_reaches_the_shard() {
    use ifc_lite_geometry::{InstanceMeshRef, InstanceMeta};

    // A shareable group at exactly the gate: same geometry, same placement, so
    // every pairing reconstructs exactly and the group is instanced. The shared
    // `meta` helper's transform is all zeros, which is SINGULAR and would be
    // refused for that reason instead -- the placement has to be a real one.
    let identity = InstanceMeta {
        transform: {
            let mut m = [0.0f64; 16];
            for k in 0..4 {
                m[k * 4 + k] = 1.0;
            }
            m
        },
        ..meta(1, true)
    };
    let good: Vec<MeshData> = (0..INSTANCE_MIN_OCCURRENCES)
        .map(|_| plain_mesh().with_instance(Some(identity.clone())))
        .collect();
    // A group whose template placement is SINGULAR (a rank-deficient linear
    // part), so nothing in it can be placed, plus one pose-only placeholder.
    let singular = InstanceMeta {
        transform: {
            let mut m = [0.0f64; 16];
            m[15] = 1.0;
            m
        },
        ..meta(2, true)
    };
    let broken = plain_mesh().with_instance(Some(singular));
    let placeholder_meta = meta(2, true);

    let mut refs: Vec<InstanceMeshRef> = good
        .iter()
        .chain(std::iter::once(&broken))
        .map(|m: &MeshData| InstanceMeshRef {
            positions: &m.positions,
            normals: &m.normals,
            indices: &m.indices,
            origin: m.origin,
            instance_meta: m.instance.as_ref(),
            entity_id: m.express_id,
            color: m.color,
            item_id: m.geometry_item_id,
        })
        .collect();
    let materialized = refs.len();
    refs.push(InstanceMeshRef {
        positions: &[],
        normals: &[],
        indices: &[],
        origin: [0.0; 3],
        instance_meta: Some(&placeholder_meta),
        entity_id: 99,
        color: [0.0; 4],
        item_id: None,
    });

    let (shard, rejected, dropped) =
        encode_shard_routing_refusals_back(&refs, &[], &[], materialized, [0.0; 3]);
    assert_eq!(rejected, vec![materialized - 1], "the unplaceable member draws flat");
    assert_eq!(dropped, 1, "its placeholder reaches neither side");

    let shipped = ifc_lite_geometry::decode_instanced(&shard).expect("decodes").instances.len();
    assert_eq!(
        shipped, INSTANCE_MIN_OCCURRENCES as usize,
        "only the shareable group rides the shard"
    );
    assert_eq!(
        refs.len() - dropped - rejected.len(),
        shipped,
        "the reported occurrence count must equal the shard's instances"
    );
    // The arithmetic that omitted `dropped` overreports on exactly this fixture,
    // which is what makes the subtraction load-bearing rather than defensive.
    assert_ne!(refs.len() - rejected.len(), shipped);
}

#[test]
fn take_back_rejected_counts_pushes_not_the_length_of_its_input() {
    // The caller subtracts the return from the occurrence count it reports, so
    // it has to be what happened, not what was asked for. Index 5 is past the
    // end of `instanced`: the loop never reaches it, so it is not a push, and
    // returning `rejected.len()` would say three meshes left the shard when
    // only two did — undercounting the shard's instances while the mesh stayed
    // in it.
    let instanced = vec![(plain_mesh(), None, 0), (plain_mesh(), None, 0)];
    let rejected = [0usize, 1, 5];
    let mut collection = MeshCollection::new();
    let taken = take_back_rejected(instanced, &rejected, &mut collection);
    assert_eq!(taken, 2, "only the two in-range entries were pushed");
    assert_eq!(collection.length(), 2, "and the collection holds exactly those");
    assert_ne!(
        taken,
        rejected.len(),
        "the return must not be a restatement of the input's length"
    );
}

/// #5984: the partition hands each shard occurrence's finish to the encoder,
/// so an instanced occurrence keeps its authored finish instead of the
/// renderer's default (FZK-Haus's 42 instanced 'Kiefer' members, roughness
/// 0.9). Every member here shares one finish, so instance order is moot.
#[test]
fn instanced_occurrences_carry_their_finish_in_the_shard() {
    use ifc_lite_geometry::InstanceMeshRef;
    let identity = InstanceMeta {
        transform: {
            let mut m = [0.0f64; 16];
            for k in 0..4 {
                m[k * 4 + k] = 1.0;
            }
            m
        },
        ..meta(1, true)
    };
    let group: Vec<MeshData> = (0..INSTANCE_MIN_OCCURRENCES)
        .map(|_| plain_mesh().with_instance(Some(identity.clone())))
        .collect();
    let refs: Vec<InstanceMeshRef> = group
        .iter()
        .map(|m| InstanceMeshRef {
            positions: &m.positions,
            normals: &m.normals,
            indices: &m.indices,
            origin: m.origin,
            instance_meta: m.instance.as_ref(),
            entity_id: m.express_id,
            color: m.color,
            item_id: m.geometry_item_id,
        })
        .collect();
    let kiefer = vec![[f32::NAN, 0.9]; refs.len()];
    let (shard, rejected, _) = encode_shard_routing_refusals_back(&refs, &kiefer, &[], refs.len(), [0.0; 3]);
    assert!(rejected.is_empty(), "the group instances");
    let finishes = ifc_lite_geometry::decode_instance_finishes(&shard).expect("decodes");
    assert_eq!(finishes.len(), refs.len());
    assert!(finishes.iter().all(|f| f[0].is_nan() && (f[1] - 0.9).abs() < 1e-6), "{finishes:?}");

    let (plain, _, _) = encode_shard_routing_refusals_back(&refs, &[], &[], refs.len(), [0.0; 3]);
    let unfinished = ifc_lite_geometry::decode_instance_finishes(&plain).expect("decodes");
    assert!(unfinished.iter().flatten().all(|v| v.is_nan()), "no finish, no field");
}

/// A pose-only copy has no triangles of its own: the shard's own-order mark is
/// what tells a reader to reverse it when it mirrors against its template,
/// whichever of the two the template came from.
#[test]
fn a_mirrored_pose_only_copy_gets_the_triangles_the_engine_would_bake() {
    let place = |sx: f64| [sx, 0.0, 0.0, 0.0, 0.0, 0.2, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
    let at = |sx: f64| InstanceMeta { transform: place(sx), ..meta(7, true) };
    let mut source = ifc_lite_geometry::Mesh::new();
    source.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    source.normals = vec![0.0; 9];
    source.indices = vec![0, 1, 2];
    fn pose<'a>(positions: &'a [f32], normals: &'a [f32], indices: &'a [u32], meta: &'a InstanceMeta, entity_id: u32) -> ifc_lite_geometry::InstanceMeshRef<'a> {
        ifc_lite_geometry::InstanceMeshRef { positions, normals, indices, origin: [0.0; 3], instance_meta: Some(meta), entity_id, color: [1.0; 4], item_id: None }
    }
    let baked = |sx: f64| ifc_lite_geometry::bake_source_at_world(&source, &place(sx), [0.0; 3]);
    for template in [3.0, -3.0] {
        let (positions, normals, indices) = baked(template);
        let copies: Vec<(f64, InstanceMeta)> = (0..INSTANCE_MIN_OCCURRENCES).map(|i| if i % 2 == 0 { 1.0 } else { -1.0 }).map(|sx| (sx, at(sx))).collect();
        let own = at(template);
        let mut refs = vec![pose(&positions, &normals, &indices, &own, 0)];
        refs.extend(copies.iter().zip(1..).map(|((_, m), id)| pose(&[], &[], &[], m, id)));
        let (shard, rejected, dropped) = encode_shard_routing_refusals_back(&refs, &[], &[], 1, [0.0; 3]);
        assert!(rejected.is_empty() && dropped == 0);
        let word = |at: usize| u32::from_le_bytes(shard[at..at + 4].try_into().unwrap());
        assert_eq!([word(shard.len() - 8), word(shard.len() - 4)], [ifc_lite_geometry::OWN_ORDER_MAGIC, ifc_lite_geometry::OWN_ORDER_VERSION]);
        let decoded = ifc_lite_geometry::decode_instanced(&shard).expect("decodes");
        assert_eq!(decoded.instances.len(), refs.len());
        for inst in decoded.instances {
            let sx = if inst.entity_id == 0 { template } else { copies[inst.entity_id as usize - 1].0 };
            let mut order = decoded.templates[inst.template_index as usize].indices.clone();
            ifc_lite_geometry::rewind_if_mirrored(&mut order, &ifc_lite_geometry::Matrix4::from_row_slice(&inst.transform.map(f64::from)));
            assert_eq!(order, baked(sx).2, "template {template}, copy #{} at {sx}", inst.entity_id);
        }
    }
}

/// Astra's collision: two finished meshes on one `rep_identity`, with equal
/// index lists and mirror-image positions. The collator's own check accepts the
/// pair, but a reader of the own-order mark would turn the second one over, so
/// it goes flat. Pose-only copies stay with the template; a group that has none
/// must clear the gate without the member it lost.
#[test]
fn a_finished_mesh_that_mirrors_with_equal_triangles_goes_flat() {
    let place = |sx: f64| [sx, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
    let finished = |sx: f32, canonical: bool| {
        let mut m = plain_mesh();
        m.positions = vec![0.0, 0.0, 0.0, sx, 0.0, 0.0, 0.0, 1.0, 0.0];
        m.normals = [0.0, 0.0, 1.0].repeat(3);
        m.indices = vec![0, 1, 2];
        let mut own = InstanceMeta { transform: place(f64::from(sx)), ..meta(7, true) };
        if canonical {
            own.canonical_transform = Some(place(1.0));
        }
        m.with_instance(Some(own))
    };
    let pose_only = || {
        let mut m = finished(1.0, false);
        (m.positions, m.normals, m.indices) = (vec![], vec![], vec![]);
        m
    };
    let gate = INSTANCE_MIN_OCCURRENCES as usize;
    let route = |meshes: &[MeshData]| {
        let refs: Vec<ifc_lite_geometry::InstanceMeshRef> = meshes
            .iter()
            .map(|m| ifc_lite_geometry::InstanceMeshRef {
                positions: &m.positions,
                normals: &m.normals,
                indices: &m.indices,
                origin: m.origin,
                instance_meta: m.instance.as_ref(),
                entity_id: m.express_id,
                color: m.color,
                item_id: None,
            })
            .collect();
        let materialized = meshes.iter().filter(|m| !m.positions.is_empty()).count();
        let (shard, rejected, dropped) = encode_shard_routing_refusals_back(&refs, &[], &[], materialized, [0.0; 3]);
        assert_eq!(dropped, 0);
        (ifc_lite_geometry::decode_instanced(&shard).expect("decodes").instances.len(), rejected)
    };
    for canonical in [false, true] {
        let mut with_poses = vec![finished(1.0, false), finished(-1.0, canonical)];
        with_poses.extend((2..gate).map(|_| pose_only()));
        assert_eq!(route(&with_poses), (gate - 1, vec![1]), "canonical {canonical}");

        let mut above = vec![finished(1.0, false), finished(-1.0, canonical)];
        above.extend((1..gate).map(|_| finished(1.0, false)));
        assert_eq!(route(&above), (gate, vec![1]), "canonical {canonical}");
        above.pop();
        assert_eq!(route(&above), (0, (0..gate).collect()), "canonical {canonical}: below the gate");
    }
}
