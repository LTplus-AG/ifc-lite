// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14582: an open surface has no useful signed volume. Compare every corner
//! and normal across the two batch APIs, without installing a global key plan.

use super::{has_own_order, prepare, wire, BatchSource, IfcAPI, Prepared};
use crate::zero_copy::MeshCollection;
use oriented::{by_matrix, oriented_triangles, Triangle};
use std::collections::BTreeMap;

// The tile tests load this file too. No module both can see is test-only on its
// own, and a declaration in production code would vanish with a revert of it.
#[allow(clippy::duplicate_mod)]
#[path = "../../../../processing/tests/common/oriented.rs"]
mod oriented;

const MODEL: &[u8] =
    include_bytes!("../../../../geometry/tests/fixtures/mirrored_instances_synthetic.ifc");
type Products = BTreeMap<u32, Vec<Triangle>>;

fn jobs(p: &Prepared, ids: &[u32]) -> Vec<u32> {
    ids.iter()
        .flat_map(|id| *p.jobs.iter().find(|job| job[0] == *id).expect("fixture job"))
        .collect()
}

fn flat_triangles(meshes: &MeshCollection) -> Products {
    let mut products = Products::new();
    for ((id, pos, idx, _, origin, _), normals) in
        meshes.test_meshes().into_iter().zip(meshes.test_normals())
    {
        // The flat carrier rotates both points and normals to Y-up. Undo
        // that proper rotation and translate only points back to world space.
        let place = |v: [f64; 3], w: f64| {
            let [x, y, z] = std::array::from_fn(|i| v[i] + w * origin[i]);
            [x, -z, y]
        };
        let tris = oriented_triangles((pos, normals, idx), place, &format!("flat #{id}"));
        assert!(products.insert(id, tris).is_none(), "duplicate flat #{id}");
    }
    products
}

fn expand(bytes: &[u8], products: &mut Products, expected: usize) {
    if bytes.is_empty() {
        assert_eq!(expected, 0, "missing IFNS payload");
        return;
    }
    let shard = ifc_lite_geometry::decode_instanced(bytes).expect("IFNS");
    assert_eq!(shard.instances.len(), expected);
    let own_order = has_own_order(bytes);
    for inst in shard.instances {
        let t = &shard.templates[inst.template_index as usize];
        let m = inst.transform.map(f64::from);
        let mut indices = t.indices.clone();
        // These fixture placements preserve +Z. Only IFNO readers reverse a
        // mirrored XY transform. Unmarked singletons already have baked order.
        if own_order && m[0] * m[5] < m[1] * m[4] {
            for tri in indices.chunks_exact_mut(3) {
                tri.swap(1, 2);
            }
        }
        let id = inst.entity_id;
        let tris = oriented_triangles(
            (&t.positions, &t.normals, &indices),
            by_matrix(m, t.origin),
            &format!("IFNS #{id}"),
        );
        assert!(products.insert(id, tris).is_none(), "duplicate instance #{id}");
    }
}

fn check_split(ids: &[u32], split: usize, reflected: [&[u32]; 2]) {
    let p = prepare(MODEL);
    assert!(!p.pre.meta.frame.needs_shift());
    assert!(p.sources.contains(&40) && p.sources.contains(&41));
    let worker = || {
        let api = IfcAPI::new();
        api.build_prepass_once_data(MODEL);
        api
    };
    let flat = worker().batch_flat(BatchSource::Borrowed(MODEL), wire(&jobs(&p, ids), &p.pre));
    let reference = flat_triangles(&flat);
    assert_eq!(reference.len(), ids.len());
    for id in ids {
        assert_eq!(reference[id].len(), 2, "two authored triangles for #{id}");
    }

    if reference.contains_key(&116) {
        oriented::assert_map_40(&reference);
    }

    // Reuse each worker across the boundary, but never warm the reference
    // from either worker's mapped-item cache.
    let direct = worker();
    let materialized = worker();
    materialized.set_compute_geometry_hashes(Some(super::HASH_TOLERANCE));
    let planned = worker();
    planned.set_mapped_instance_plan(&p.sources);
    for (slice, reversed_ids) in [&ids[..split], &ids[split..]].into_iter().zip(reflected) {
        let count = if reversed_ids.is_empty() { 0 } else { slice.len() };
        let expected: Products = slice.iter().map(|&id| (id, reference[&id].clone())).collect();
        let batch = jobs(&p, slice);
        let w = wire(&batch, &p.pre);
        let bytes = direct.process_geometry_batch_instanced(
            MODEL, w.jobs_flat, w.unit_scale, w.rtc_x, w.rtc_y, w.rtc_z, w.needs_shift,
            w.void_keys, w.void_counts, w.void_values, w.style_ids, w.style_colors,
            w.plane_angle_to_radians, w.material_element_ids, w.material_color_counts,
            w.material_colors_rgba,
        );
        let mut direct_products = Products::new();
        expand(&bytes, &mut direct_products, slice.len());
        assert_eq!(direct_products, expected, "instanced {slice:?}");

        let w = wire(&batch, &p.pre);
        // Hashing disarms pose-only production. No same-side subgroup in
        // these batches reaches eight after the mirrored copies go flat.
        let mut baked = materialized.batch_partitioned(BatchSource::Borrowed(MODEL), w);
        assert_eq!(baked.instanced_occurrences(), 0);
        let mut baked_products = flat_triangles(&baked.take_meshes().expect("baked meshes"));
        expand(&baked.take_shard(), &mut baked_products, 0);
        assert_eq!(baked_products, expected, "materialized {slice:?}");

        let w = wire(&batch, &p.pre);
        let mut part = planned.process_geometry_batch_partitioned(
            MODEL, w.jobs_flat, w.unit_scale, w.rtc_x, w.rtc_y, w.rtc_z, w.needs_shift,
            w.void_keys, w.void_counts, w.void_values, w.style_ids, w.style_colors,
            w.plane_angle_to_radians, w.material_element_ids, w.material_color_counts,
            w.material_colors_rgba,
        );
        assert_eq!(part.instanced_occurrences(), count);
        let mut products = flat_triangles(&part.take_meshes().expect("flat carrier"));
        let bytes = part.take_shard();
        if count > 0 {
            assert!(has_own_order(&bytes), "mixed-handed shard needs IFNO");
            let shard = ifc_lite_geometry::decode_instanced(&bytes).expect("IFNS control");
            assert_eq!(shard.templates.len(), 1, "both sides share the batch template");
            let mut negative: Vec<_> = shard.instances.iter().filter_map(|inst| {
                let m = inst.transform;
                (m[0] * m[5] < m[1] * m[4]).then_some(inst.entity_id)
            }).collect();
            negative.sort_unstable();
            assert_eq!(negative, reversed_ids, "reflections relative to this batch's template");
        }
        expand(&bytes, &mut products, count);
        assert_eq!(products, expected, "partitioned {slice:?}");
    }
}

#[test]
fn mirror_on_either_side_of_batch_boundary_14582() {
    // Map #40: #116 is first in the second batch, then last in the first.
    // Both splits are below the partition gate. The latter recovers the
    // mirror from the source, the former uses it as the local template.
    for split in [1, 2] {
        check_split(&[106, 116, 126], split, [&[], &[]]);
    }
}

#[test]
fn mirrored_open_surface_reaches_the_partitioned_shard_14582() {
    // Map #41 repeats the same surface. Start with a plain singleton, then
    // a mirrored template and seven more copies, exactly at the real gate.
    check_split(&[146, 136, 156, 166, 176, 186, 196, 206, 216], 1, [&[], &[166, 186, 206]]);
}

#[test]
fn consecutive_batches_switch_template_handedness_14582() {
    // #41: in the first shard the template is mirrored (#136), so plain
    // copies need the swap. In the next shard the template is plain (#226),
    // so mirrored copies need it. The same worker serves both.
    check_split(
        &[136, 146, 156, 166, 176, 186, 196, 206,
          226, 236, 246, 256, 266, 276, 286, 296],
        8,
        [&[146, 166, 186, 206], &[236, 256, 276, 296]],
    );
}

#[test]
fn recovered_mapped_solids_match_flat_winding_normals_and_volume() {
    // #8341 shared recovery, first with mixed winding and then wholly inward.
    for mixed in [true, false] {
        let model = oriented::inward_tetrahedron(std::str::from_utf8(MODEL).unwrap(), mixed);
        let content = model.as_bytes();
        let p = prepare(content);
        assert!(p.sources.contains(&40) && !p.pre.meta.frame.needs_shift());
        // #106 supplies the template. Below the gate, both the reflected
        // #116 and the ordinary #126 must be recovered from the raw source.
        let batch = jobs(&p, &[106, 116, 126]);
        let worker = || {
            let api = IfcAPI::new();
            api.build_prepass_once_data(content);
            api
        };
        let flat = worker().batch_flat(BatchSource::Borrowed(content), wire(&batch, &p.pre));
        let api = worker();
        api.set_mapped_instance_plan(&p.sources);
        let mut part = api.batch_partitioned(BatchSource::Borrowed(content), wire(&batch, &p.pre));
        assert_eq!(part.instanced_occurrences(), 0);
        let recovered = part.take_meshes().expect("flat carrier");
        for meshes in [&flat, &recovered] {
            let rows = meshes.test_meshes();
            assert_eq!(rows.len(), 3);
            for (id, pos, idx, ..) in rows {
                assert_eq!(idx.len(), 12);
                let verts: Vec<_> = pos.chunks_exact(3)
                    .map(|v| std::array::from_fn(|k| f64::from(v[k]))).collect();
                let volume = super::signed_volume(&verts, idx);
                assert!((volume - 1.0).abs() < 1e-6, "#{id} signed volume {volume}");
            }
        }
        let drawn = flat_triangles(&recovered);
        assert_eq!(drawn, flat_triangles(&flat));
        for triangles in drawn.values() {
            oriented::assert_tetrahedron_volume(triangles, 1.);
        }
    }
}
