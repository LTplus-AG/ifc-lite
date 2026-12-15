// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Native integration witness for `MeshDataJs` getters and `MeshCollection`
//! lifecycle across the public `ifc_lite_wasm` boundary (no JS runtime required).

use ifc_lite_geometry::Mesh;
use ifc_lite_wasm::{MeshCollection, MeshDataJs};

fn sample_mesh(bounds: Option<[f32; 6]>, transform: Option<[f64; 16]>) -> Mesh {
    let mut mesh = Mesh::new();
    mesh.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    mesh.normals = vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    mesh.indices = vec![0, 1, 2];
    mesh.local_bounds = bounds;
    mesh.local_to_world = transform;
    mesh
}

#[test]
fn mesh_getters_expose_metadata_texture_and_placement_contracts() {
    let mut mesh_js = MeshDataJs::new(
        10,
        "IfcWall".to_string(),
        sample_mesh(
            Some([1.0, 2.0, 3.0, 4.0, 5.0, 6.0]),
            Some([
                1.0, 0.0, 0.0, 10.0,
                0.0, 1.0, 0.0, 20.0,
                0.0, 0.0, 1.0, 30.0,
                0.0, 0.0, 0.0, 1.0,
            ]),
        ),
        [0.2, 0.4, 0.6, 1.0],
    );
    assert_eq!(mesh_js.express_id(), 10);
    assert_eq!(mesh_js.ifc_type(), "IfcWall");
    assert_eq!(mesh_js.color(), vec![0.2, 0.4, 0.6, 1.0]);
    assert_eq!(mesh_js.vertex_count(), 3);
    assert_eq!(mesh_js.triangle_count(), 1);
    assert!(!mesh_js.has_texture(), "untextured mesh reports hasTexture == false");
    assert_eq!(mesh_js.shading_color(), None);
    assert_eq!(mesh_js.metallic(), None);
    assert_eq!(mesh_js.roughness(), None);
    assert_eq!(mesh_js.texture_url(), None);
    assert!(mesh_js.local_bounds().is_some());
    assert!(mesh_js.local_to_world().is_some());

    mesh_js.set_shading_color(Some([0.1, 0.2, 0.3, 1.0]));
    mesh_js.set_material(Some(0.75), Some(0.25));
    assert_eq!(mesh_js.shading_color(), Some(vec![0.1, 0.2, 0.3, 1.0]));
    assert_eq!(mesh_js.metallic(), Some(0.75));
    assert_eq!(mesh_js.roughness(), Some(0.25));

    let mut url_mesh = MeshDataJs::new(
        11,
        "IfcSlab".to_string(),
        sample_mesh(None, None),
        [1.0; 4],
    );
    url_mesh.set_texture_ref(vec![0.0; 6], "textures/brick.png".to_string(), false, true, 99);
    assert!(!url_mesh.has_texture(), "URL-ref mesh carries no RGBA blob");
    assert_eq!(url_mesh.texture_url().as_deref(), Some("textures/brick.png"));
    assert!(!url_mesh.texture_repeat_s());
    assert!(url_mesh.texture_repeat_t());
    assert_eq!(url_mesh.texture_id(), 99);

    mesh_js.set_texture(
        vec![0.0; 6],
        vec![255, 0, 0, 255, 0, 255, 0, 255],
        2,
        1,
        true,
        false,
        42,
    );
    assert!(mesh_js.has_texture(), "RGBA-textured mesh reports hasTexture == true");
    assert_eq!(mesh_js.texture_width(), 2);
    assert_eq!(mesh_js.texture_height(), 1);
    assert!(mesh_js.texture_repeat_s());
    assert!(!mesh_js.texture_repeat_t());
    assert_eq!(mesh_js.texture_id(), 42);
}

#[test]
fn mesh_collection_supports_non_destructive_get_and_destructive_take() {
    let mut collection = MeshCollection::with_capacity(2);
    assert!(collection.is_empty());
    assert_eq!(collection.len(), 0);
    assert_eq!(collection.length(), 0);
    assert!(!collection.has_rtc_offset());
    assert_eq!(collection.building_rotation(), None);
    assert_eq!(collection.geometry_hash_count(), 0);

    collection.add(MeshDataJs::new(10, "IfcWall".to_string(), sample_mesh(None, None), [1.0; 4]));
    collection.add(MeshDataJs::new(20, "IfcBeam".to_string(), sample_mesh(None, None), [0.5; 4]));
    collection.set_rtc_offset(100.0, -25.0, 12.5);
    collection.set_building_rotation(Some(0.5));

    assert!(!collection.is_empty());
    assert_eq!(collection.len(), 2);
    assert_eq!(collection.length(), 2);
    assert_eq!(collection.total_vertices(), 6);
    assert_eq!(collection.total_triangles(), 2);
    assert!(collection.has_rtc_offset());
    assert_eq!(collection.rtc_offset_x(), 100.0);
    assert_eq!(collection.rtc_offset_y(), -25.0);
    assert_eq!(collection.rtc_offset_z(), 12.5);
    assert_eq!(collection.building_rotation(), Some(0.5));

    let cloned = collection.clone();
    assert_eq!(cloned.length(), 2);
    assert_eq!(cloned.rtc_offset_x(), 100.0);

    // Non-destructive `get` can read the same index repeatedly.
    let first_get = collection.get(0).expect("index 0 present");
    let second_get = collection.get(0).expect("index 0 still present");
    assert_eq!(first_get.express_id(), 10);
    assert_eq!(first_get.vertex_count(), 3);
    assert_eq!(second_get.express_id(), 10);
    assert_eq!(second_get.vertex_count(), 3);

    // Destructive `take_mesh` moves the mesh out and leaves a default stub behind.
    let taken = collection.take_mesh(0).expect("first take_mesh yields mesh");
    assert_eq!(taken.express_id(), 10);
    assert_eq!(taken.vertex_count(), 3);
    assert_eq!(collection.total_vertices(), 3);

    let after_take = collection.take_mesh(0).expect("slot 0 yields default stub");
    assert_eq!(after_take.express_id(), 0);
    assert_eq!(after_take.vertex_count(), 0);
    assert_eq!(after_take.triangle_count(), 0);
}
