// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

const IDENTITY: [f64; 16] = [1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.];

fn template(origin: [f64; 3]) -> Mesh {
    let mut m = Mesh::new();
    m.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    m.normals = vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    m.indices = vec![0, 1, 2];
    m.origin = origin;
    m
}

fn occurrence(key: u64, entity_id: u32, x: f64, item_id: Option<u32>) -> KeyedOccurrence {
    let mut world = IDENTITY;
    world[3] = x;
    KeyedOccurrence { key, entity_id, color: [0.5, 0.5, 0.5, 1.0], world, item_id, finish: None, style: 0 }
}

/// The key trailer as written: `"IFNL"`, the template count, (hi, lo) per
/// template. The own-order mark follows it and ends the shard.
fn trailer(bytes: &[u8]) -> Vec<u64> {
    let words: Vec<u32> = bytes.chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    let n = words[2] as usize;
    assert_eq!(words[words.len() - 2..], [ifc_lite_geometry::OWN_ORDER_MAGIC, ifc_lite_geometry::OWN_ORDER_VERSION]);
    let words = &words[..words.len() - 2];
    let at = words.len() - 2 * n - 2;
    assert_eq!(words[at], KEY_TRAILER_MAGIC);
    assert_eq!(words[at + 1] as usize, n);
    words[at + 2..].chunks_exact(2).map(|p| ((p[0] as u64) << 32) | p[1] as u64).collect()
}

/// A keyed shard is an ordinary IFNS shard to a reader that predates the
/// trailer: the existing decoder reads every template and instance and stops
/// at the end of the pools. The trailer names each template's key.
#[test]
fn keyed_shards_decode_as_ifns_and_carry_the_key_trailer() {
    let keys = [(7u64 << 32) | 9, (0x8000_0001u64 << 32) | 4];
    let templates: FxHashMap<u64, Mesh> = [(keys[0], template([1.0, 2.0, 3.0])), (keys[1], template([0.0; 3]))].into_iter().collect();
    let occs = [occurrence(keys[0], 11, 5.0, None), occurrence(keys[0], 13, 1.0, None), occurrence(keys[1], 12, -2.0, Some(40))];
    let bytes = encode_keyed_shard(&keys, &templates, &occs, [0.0; 3]);

    let decoded = ifc_lite_geometry::decode_instanced(&bytes).expect("an old reader decodes a keyed shard");
    assert_eq!(decoded.templates.len(), 2);
    assert_eq!(decoded.templates[0].origin, [1.0, 2.0, 3.0]);
    assert_eq!(decoded.templates[1].indices, vec![0, 1, 2]);
    let ids: Vec<(u32, u32)> = decoded.instances.iter().map(|i| (i.template_index, i.entity_id)).collect();
    assert_eq!(ids, vec![(0, 11), (0, 13), (1, 12)]);
    assert_eq!(decoded.instances[0].transform[3], 5.0, "row-major world translation");
    assert_eq!(decoded.instances[2].item_id, Some(40), "an item id widens the stride for every record");
    assert_eq!(trailer(&bytes), keys.to_vec());
}

/// Instance transforms are post-RTC, as every IFNS reader expects.
#[test]
fn keyed_instances_are_written_in_the_post_rtc_frame() {
    let templates: FxHashMap<u64, Mesh> = [(1 << 32, template([0.0; 3]))].into_iter().collect();
    let occ = [occurrence(1 << 32, 3, 1000.0, None)];
    let bytes = encode_keyed_shard(&[1 << 32], &templates, &occ, [990.0, 0.0, 0.0]);
    let decoded = ifc_lite_geometry::decode_instanced(&bytes).expect("decodes");
    assert_eq!(decoded.instances[0].transform[3], 10.0);
}

/// A batch's first occurrence of a key defines it; later occurrences only
/// reference it. A mesh without a placement cannot be taken to a local frame
/// and is handed back to go flat.
#[test]
fn a_keyed_batch_defines_each_key_once_and_returns_unplaceable_meshes() {
    let mesh = |id: u32, x: f64| {
        let mut m = MeshData::new(id, "IfcFurniture".into(), vec![x as f32, 0.0, 0.0, x as f32 + 1.0, 0.0, 0.0, x as f32, 1.0, 0.0], vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0], vec![0, 1, 2], [1.0; 4]);
        let mut world = IDENTITY;
        world[3] = x;
        m.instance = Some(ifc_lite_geometry::InstanceMeta { transform: world, local_transform: None, canonical_transform: None, rep_identity: 77, instanceable: true });
        m
    };
    let mut batch = KeyedBatch::default();
    assert!(batch.push(5, mesh(1, 10.0), None, 0, [0.0; 3]).is_none());
    assert!(batch.push(5, mesh(2, 20.0), None, 0, [0.0; 3]).is_none());
    let mut bare = mesh(3, 0.0);
    bare.instance = None;
    assert!(batch.push(6, bare, None, 0, [0.0; 3]).is_some(), "no placement: flat");
    assert_eq!(batch.templates.len(), 1);
    assert_eq!(batch.occurrences.len(), 2);
    let local = &batch.templates[&5];
    assert!(local.positions.iter().zip([-0.5f32, -0.5, 0.0]).all(|(a, b)| (a - b).abs() < 1e-6), "{:?}", local.positions);
    assert_eq!(local.origin, [0.5, 0.5, 0.0], "the template origin is its local box centre");

    let bytes = encode_keyed_batch(batch, [0.0; 3]);
    let decoded = ifc_lite_geometry::decode_instanced(&bytes).expect("decodes");
    assert_eq!(decoded.templates.len(), 1);
    assert_eq!(decoded.instances.len(), 2);
    assert_eq!(trailer(&bytes), vec![5]);
}

/// Mirrored and plain copies of one shape, as the engine finishes them, read
/// back from the shard by the rule of its own-order mark: every copy has the
/// triangles the engine gave it, with normals and without.
#[test]
fn a_keyed_shard_gives_every_copy_its_own_triangles_back() {
    // diag(sx, 0.2, 1) over a slanted triangle.
    let place = |sx: f64| [sx, 0.0, 0.0, 0.0, 0.0, 0.2, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
    for normals in [vec![0.0f32, 0.6, 0.8].repeat(3), vec![0.0; 9]] {
        let mut source = Mesh::new();
        source.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.8, -0.6];
        source.normals = normals;
        source.indices = vec![0, 1, 2];
        let finished: Vec<MeshData> = [-3.0, 3.0, 1.0, -1.0].into_iter().zip(1..).map(|(sx, id)| {
            let (positions, normals, indices) = ifc_lite_geometry::bake_source_at_world(&source, &place(sx), [0.0; 3]);
            let mut m = MeshData::new(id, "IfcRoof".into(), positions, normals, indices, [1.0; 4]);
            m.instance = Some(ifc_lite_geometry::InstanceMeta { transform: place(sx), local_transform: None, canonical_transform: None, rep_identity: 77, instanceable: true });
            m
        }).collect();
        assert_ne!(finished[0].indices, finished[1].indices, "the engine reverses the mirrored copy");
        let mut batch = KeyedBatch::default();
        for m in &finished {
            assert!(batch.push(kp::template_key(5, 77, 0, m), m.clone(), None, 0, [0.0; 3]).is_none());
        }
        assert_eq!(batch.templates.len(), 1, "mirrored and plain copies are one shape");
        let decoded = ifc_lite_geometry::decode_instanced(&encode_keyed_batch(batch, [0.0; 3])).expect("decodes");
        assert_eq!(decoded.instances.len(), finished.len());
        for inst in &decoded.instances {
            let mut indices = decoded.templates[inst.template_index as usize].indices.clone();
            assert_eq!(indices, source.indices, "every template is in the order of the shape");
            let transform = ifc_lite_geometry::Matrix4::from_row_slice(&inst.transform.map(f64::from));
            ifc_lite_geometry::rewind_if_mirrored(&mut indices, &transform);
            assert_eq!(indices, finished[inst.entity_id as usize - 1].indices, "#{}", inst.entity_id);
        }
    }
}

/// What the key and the positions do not settle goes flat: a copy on the same
/// key (a hash) with its triangles the other way round, and a placement that
/// mirrors in `f64` but is flat once stored as `f32`, whether it would define
/// the template or join it.
#[test]
fn a_copy_whose_triangles_the_shard_would_not_give_back_goes_flat() {
    let identity = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
    let mut mirror = identity;
    mirror[0] = -1.0;
    let mut sheared = identity;
    (sheared[1], sheared[4], sheared[5]) = (1.0, 1.0, 1.0 - 2f64.powi(-26));
    let mut source = Mesh::new();
    source.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
    source.normals = vec![0.0; 9];
    source.indices = vec![0, 1, 2];
    let finished = |world: [f64; 16]| {
        let (positions, normals, indices) = ifc_lite_geometry::bake_source_at_world(&source, &world, [0.0; 3]);
        let mut m = MeshData::new(1, "IfcRoof".into(), positions, normals, indices, [1.0; 4]);
        m.instance = Some(ifc_lite_geometry::InstanceMeta { transform: world, local_transform: None, canonical_transform: None, rep_identity: 7, instanceable: true });
        m
    };
    assert_eq!(finished(sheared).indices, vec![0, 2, 1], "the engine reverses the sheared copy");
    let mut batch = KeyedBatch::default();
    let mut push = |m: MeshData| batch.push(9, m, None, 0, [0.0; 3]).is_none();
    assert!(!push(finished(sheared)), "defining the template");
    assert!(push(finished(identity)));
    assert!(!push(finished(sheared)), "joining it");
    assert!(push(finished(mirror)));
    for world in [identity, mirror] {
        let mut other = finished(world);
        other.indices.swap(1, 2);
        assert!(!push(other), "same key, same positions, the other order");
    }
    assert_eq!((batch.templates.len(), batch.occurrences.len()), (1, 2));
}
