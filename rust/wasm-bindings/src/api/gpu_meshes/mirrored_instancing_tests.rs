// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14582: a mirrored copy of a repeated type must expand to the oriented
//! triangles of its flat mesh, with the per-batch plan and with the global one.
//! A shard instance is its transform applied to its template and nothing else,
//! so neither path may leave (or repeat) the reversal for the reader. The native
//! half is `rust/processing/tests/mirrored_instances_winding.rs`; tiles are in
//! `../unbounded_mirrored_tests.rs`.

use super::batch_wire::BatchSource;
use super::global_instancing_parity_tests::{prepare, wire, Prepared};
use crate::api::IfcAPI;
use oriented::{by_matrix, oriented_triangles, Triangle};
use std::collections::BTreeMap;

#[path = "../../../../processing/tests/common/oriented.rs"]
pub(crate) mod oriented;

pub(crate) const FIXTURE: &str =
    include_str!("../../../../geometry/tests/fixtures/mirrored_instances_synthetic.ifc");

pub(crate) type Products = BTreeMap<u32, Vec<Triangle>>;

fn add_flat(products: &mut Products, collection: &crate::zero_copy::MeshCollection) {
    for ((id, positions, indices, _, origin, _), normals) in collection
        .test_meshes()
        .into_iter()
        .zip(collection.test_normals())
    {
        // Emitted Y-up, relative to its origin.
        let z_up = |p: [f64; 3], w: f64| {
            let y: [f64; 3] = std::array::from_fn(|k| p[k] + w * origin[k]);
            [y[0], -y[2], y[1]]
        };
        let triangles =
            oriented_triangles((positions, normals, indices), z_up, &format!("flat #{id}"));
        assert!(
            products.insert(id, triangles).is_none(),
            "#{id} is drawn once"
        );
    }
}

fn flat(p: &Prepared) -> Products {
    let api = IfcAPI::new();
    api.build_prepass_once_data(FIXTURE.as_bytes());
    let jobs = p.jobs.concat();
    let mut products = Products::new();
    add_flat(
        &mut products,
        &api.batch_flat(
            BatchSource::Borrowed(FIXTURE.as_bytes()),
            wire(&jobs, &p.pre),
        ),
    );
    products
}

/// The model's flat products, for the paths that never bake a mesh.
pub(crate) fn flat_reference() -> Products {
    flat(&prepare(FIXTURE.as_bytes()))
}

#[derive(Clone, Copy, PartialEq)]
enum Plan {
    /// Every copy is baked, then grouped by its finished geometry.
    None,
    /// One copy a side is baked per batch.
    PerBatch,
    Global,
}

/// Every product of one partitioned batch, its shard expanded, with the counts
/// of templates and of instances that shard holds.
fn partitioned(p: &Prepared, plan: Plan) -> (Products, usize, usize) {
    let content = FIXTURE.as_bytes();
    let api = IfcAPI::new();
    api.build_prepass_once_data(content);
    if plan != Plan::None {
        api.set_mapped_instance_plan(&p.sources);
    }
    if plan == Plan::Global {
        api.set_global_instance_plan(&p.sources, &p.counts);
        let ids: Vec<u32> = p.jobs.iter().map(|j| j[0]).collect();
        api.add_global_key_plan(&ids, &p.job_plan);
    }
    let jobs = p.jobs.concat();
    let mut batch = api.batch_partitioned(BatchSource::Borrowed(content), wire(&jobs, &p.pre));
    let mut products = Products::new();
    add_flat(&mut products, &batch.take_meshes().expect("meshes"));
    let shard = ifc_lite_geometry::decode_instanced(&batch.take_shard()).expect("IFNS");
    for instance in &shard.instances {
        let t = &shard.templates[instance.template_index as usize];
        let what = format!("instance #{}", instance.entity_id);
        let place = by_matrix(instance.transform.map(f64::from), t.origin);
        let triangles = oriented_triangles((&t.positions, &t.normals, &t.indices), place, &what);
        assert!(
            products.insert(instance.entity_id, triangles).is_none(),
            "{what} is drawn once"
        );
    }
    (products, shard.templates.len(), shard.instances.len())
}

#[test]
fn a_batch_plan_expands_mirrored_copies_to_their_flat_meshes_14582() {
    let p = prepare(FIXTURE.as_bytes());
    let (products, templates, instances) = partitioned(&p, Plan::PerBatch);
    assert_eq!(products, flat(&p));
    // Two maps with nine copies a side; the map with three copies stays flat.
    assert_eq!((templates, instances), (4, 36));
}

#[test]
fn a_batch_without_a_plan_expands_mirrored_copies_to_their_flat_meshes_14582() {
    let p = prepare(FIXTURE.as_bytes());
    assert_eq!(partitioned(&p, Plan::None).0, flat(&p));
}

#[test]
fn the_global_plan_expands_mirrored_copies_to_their_flat_meshes_14582() {
    let p = prepare(FIXTURE.as_bytes());
    let (products, _, instances) = partitioned(&p, Plan::Global);
    assert_eq!(products, flat(&p));
    assert!(instances >= 36, "both sides are instanced: {instances}");
}
