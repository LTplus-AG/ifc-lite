// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14582 on the unbounded tiles, whose prototype is the map's own geometry: a
//! mirrored copy draws from a prototype of its own, with reversed triangles.

use crate::api::IfcAPI;
use ifc_lite_processing::{process, ProcessingRequest};
use oriented::{by_matrix, oriented_triangles, Triangle};
use std::collections::BTreeMap;

// `mirrored_batch_tests` loads this file too, and says why there is no shared parent.
#[allow(clippy::duplicate_mod)]
#[path = "../../../processing/tests/common/oriented.rs"]
mod oriented;

const FIXTURE: &str =
    include_str!("../../../geometry/tests/fixtures/mirrored_instances_synthetic.ifc");
const IDENTITY: [f64; 16] = [
    1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
];

type Products = BTreeMap<u32, Vec<Triangle>>;

/// Every product meshed on its own, without instancing.
fn flat_reference(model: &str) -> Products {
    let flat = process(model.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
    let triangles = |m: &ifc_lite_processing::MeshData| {
        let soup = (&m.positions[..], &m.normals[..], &m.indices[..]);
        oriented_triangles(soup, by_matrix(IDENTITY, m.origin), "flat")
    };
    let products: Products = flat.meshes.iter().map(|m| (m.express_id, triangles(m))).collect();
    assert_eq!(products.len(), flat.meshes.len(), "one mesh per product");
    products
}

fn float(bytes: &[u8], at: usize) -> f32 {
    f32::from_le_bytes(bytes[at..at + 4].try_into().unwrap())
}

/// `encode_oct_normal` read back.
fn oct_normal(bytes: &[u8], at: usize) -> [f32; 3] {
    let part = |o: usize| {
        f32::from(i16::from_le_bytes(
            bytes[at + o..at + o + 2].try_into().unwrap(),
        )) / 32767.0
    };
    let (x, y) = (part(0), part(2));
    let z = 1.0 - x.abs() - y.abs();
    if z >= 0.0 {
        return [x, y, z];
    }
    [(1.0 - y.abs()).copysign(x), (1.0 - x.abs()).copysign(y), z]
}

#[test]
fn tiles_expand_mirrored_copies_to_their_flat_meshes_14582() {
    let drawn = check_tile(FIXTURE);
    oriented::assert_map_40(&drawn);
}

#[test]
fn tile_prototypes_repair_inward_faces_before_mirroring() {
    // #14582. Maps #40 and #41 share this source on both sides of a mirror.
    for mixed in [true, false] {
        let drawn = check_tile(&oriented::inward_tetrahedron(FIXTURE, mixed));
        for id in [106, 116, 126] {
            oriented::assert_tetrahedron_volume(&drawn[&id], 1.);
        }
    }
}

fn check_tile(model: &str) -> Products {
    let expected = flat_reference(model);
    let products: Vec<u32> = expected.keys().copied().collect();
    let api = IfcAPI::new();
    api.sparse_begin(Vec::new(), 128 * 1024);
    let ids: Vec<u32> = (1..600).collect();
    api.sparse_install_filtered_raw(model.as_bytes(), &ids, 0)
        .unwrap();
    let tile = api
        .mesh_unbounded_tile_sparse_raw(
            &products,
            1.0,
            [0.0; 3],
            false,
            [0.0; 3],
            &[],
            &[],
            &[],
            &[],
            &[],
            None,
            &[40, 41, 42],
            &[],
        )
        .expect("tile");
    // Every copy is an instance; #40 and #41 draw the same surface, so its two
    // prototypes serve both.
    assert_eq!(tile.instance_count as usize, products.len());
    assert_eq!((tile.new_protos.len(), tile.inst_groups.len()), (4, 6));

    let mut drawn = Products::new();
    for group in &tile.inst_groups {
        let proto = tile
            .new_protos
            .iter()
            .find(|p| {
                (p.content_hash_lo, p.content_hash_hi)
                    == (group.content_hash_lo, group.content_hash_hi)
            })
            .expect("the group's prototype");
        let vertices: Vec<&[u8]> = proto.vertices.chunks_exact(16).collect();
        let positions: Vec<f32> = vertices
            .iter()
            .flat_map(|v| [0, 4, 8].map(|o| float(v, o)))
            .collect();
        let normals: Vec<f32> = vertices.iter().flat_map(|v| oct_normal(v, 12)).collect();
        for record in group.instances.chunks_exact(56) {
            let id = u32::from_le_bytes(record[52..56].try_into().unwrap());
            let rows: [f64; 16] = std::array::from_fn(|k| match k {
                0..12 => f64::from(float(record, k * 4)),
                15 => 1.0,
                _ => 0.0,
            });
            let place = by_matrix(rows, [0.0; 3]);
            let z_up = |p, w| {
                let y = place(p, w);
                [y[0], -y[2], y[1]]
            };
            let triangles = oriented_triangles(
                (&positions, &normals, &proto.indices),
                z_up,
                &format!("instance #{id}"),
            );
            assert!(drawn.insert(id, triangles).is_none(), "#{id} is drawn once");
        }
    }
    assert_eq!(drawn, expected, "tile prototypes must match flat faces and normals");
    drawn
}

/// A placement this flat mirrors in `f64` but not in the `f32` rows its instance
/// stores, and the renderer draws by the rows. A clear mirror does in both.
#[test]
fn the_stored_rows_decide_the_side_of_a_tile_copy_14582() {
    let mut source = ifc_lite_geometry::Mesh::new();
    source.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    source.normals = [0.0, 0.0, 1.0].repeat(3);
    source.indices = vec![0, 1, 2];
    let sources = [(77u32, std::sync::Arc::new(source))].into_iter().collect();
    let cache = std::sync::Arc::new(std::sync::Mutex::new(sources));
    let drawn = |a: f64, b: f64| {
        let mut world_transform = IDENTITY;
        (world_transform[1], world_transform[4], world_transform[5]) = (a, a, b);
        let occ = ifc_lite_processing::RawInstanceOccurrence {
            express_id: 500,
            ifc_type: "IfcFurnishingElement".to_string(),
            global_id: None,
            name: None,
            presentation_layer: None,
            color: [1.0; 4],
            rep_identity: 77,
            world_transform,
            geometry_item_id: None,
        };
        let mut bounds = super::Bounds3::empty();
        let (protos, _, count) =
            super::pack_tile_instances(&cache, &[occ], &[], [0.0; 3], [0.0; 3], &mut bounds);
        assert_eq!((protos.len(), count), (1, 1));
        protos[0].indices.clone()
    };
    assert_eq!(drawn(1.0, 1.0 - 2f64.powi(-26)), [0, 1, 2]);
    assert_eq!(drawn(0.0, -1.0), [0, 2, 1]);
}
