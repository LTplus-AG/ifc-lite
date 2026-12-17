// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

#[path = "../examples/perf_probe/fingerprint.rs"]
mod fingerprint;
#[cfg(target_os = "linux")]
#[path = "../examples/native_memory_probe/phases.rs"]
mod phases;
#[path = "../examples/native_memory_probe/products.rs"]
mod products;

use ifc_lite_processing::{MeshData, ProcessingSink};
use products::Products;

fn triangle(id: u32, x: f32) -> MeshData {
    MeshData::new(
        id,
        "IfcWall".into(),
        vec![x, 0., 0., x + 1., 0., 0., x, 1., 0.],
        vec![0., 0., 1., 0., 0., 1., 0., 0., 1.],
        vec![0, 1, 2],
        [1.; 4],
    )
}

// #13918. One product spans two batches. A fresh hash per batch would lose
// the first triangle, and hashing a batch as a unit would tie identity to its size.
#[test]
fn streaming_preserves_product_sequences_and_measures_only_the_largest_batch() {
    let mut meshes = [triangle(1, 0.), triangle(2, 3.), triangle(1, 6.)];
    let mut full = Products::default();
    full.on_batch(&meshes, 2, 2);
    let mut stream = Products::default();
    stream.on_batch(&meshes[..2], 1, 2);
    stream.on_batch(&meshes[2..], 2, 2);
    assert_eq!(stream.digest(), full.digest());
    assert_eq!(stream.len(), 2);
    let bytes = (9 + 9 + 3) * 4;
    assert_eq!(stream.array_bytes, 3 * bytes);
    assert_eq!(full.largest_batch_bytes, 3 * bytes);
    assert_eq!(stream.largest_batch_bytes, 2 * bytes);
    assert_eq!((stream.batches, stream.meshes, stream.triangles), (2, 3, 3));
    assert!(stream.capacity_bytes >= stream.array_bytes);

    meshes[0].origin[0] += 1.0;
    let mut moved = Products::default();
    moved.on_batch(&meshes, 2, 2);
    assert_ne!(stream.digest(), moved.digest());
}

// #13918. Exercise the real placement, opening and multi-material paths.
#[test]
fn a_streaming_sink_observes_the_same_payload_as_the_full_pass() {
    use ifc_lite_processing::{determinism::FIXTURE_IFC, process, Batching, ProcessingRequest};
    let mut full = Products::default();
    let retained = process(
        FIXTURE_IFC.as_bytes(),
        &ProcessingRequest::full_pass(),
        &mut full,
    );
    let request = ProcessingRequest::default()
        .batching(Batching::new(1, 1))
        .retain_meshes(false);
    let mut stream = Products::default();
    let streamed = process(FIXTURE_IFC.as_bytes(), &request, &mut stream);
    assert!(streamed.meshes.is_empty());
    assert!(stream.batches > 1);
    assert!(stream.largest_batch_bytes < full.largest_batch_bytes);
    assert_eq!(stream.meshes, retained.meshes.len());
    assert_eq!(stream.array_bytes, full.array_bytes);
    assert_eq!(stream.digest(), full.digest());
}

// #13918. The sink groups by STEP ID, preserving order within each product.
#[test]
fn only_the_order_of_meshes_within_a_product_changes_the_digest() {
    let mut meshes = [triangle(1, 0.), triangle(2, 3.), triangle(1, 6.)];
    let digest = |input: &[MeshData]| {
        let mut products = Products::default();
        products.on_batch(input, 2, 2);
        products.digest()
    };
    let original = digest(&meshes);
    meshes.swap(0, 1);
    assert_eq!(original, digest(&meshes));
    meshes.swap(1, 2);
    assert_ne!(original, digest(&meshes));
}

// #13918. A missing, renamed or reordered span must fail the live probe.
#[cfg(target_os = "linux")]
#[test]
fn the_linux_probe_observes_each_processing_phase_in_order() {
    let model = include_bytes!("fixtures/issue_2019_wall_two_overlapping_openings.ifc");
    let result = phases::measure(|| ifc_lite_processing::process_geometry(model))
        .expect("scan, lookup, preprocessing and geometry spans");
    assert!(result.stats.total_triangles > 0);
}
