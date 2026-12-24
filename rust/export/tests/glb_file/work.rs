// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What a file costs: a model whose products share their shapes may need a
//! node for each product, but each shape only once.

use crate::compare::{export, labelled, Way};
use crate::models::{box_corners, Drawing, PLAIN};
use crate::scene::read;
use ifc_lite_export::GltfOptions;
use ifc_lite_processing::{geometry_pool_builder, process, ProcessingRequest};
use ifc_lite_testkit::allocations::{allocated, Allocated};

/// Different shapes, all small blocks.
const SHAPES: usize = 250;

/// `products` tiny blocks that share [`SHAPES`] shapes, 0.5 m apart.
fn tiny(products: usize) -> String {
    let mut drawing = Drawing::metres();
    let size = |shape: usize| [0.1, 0.05, 0.02 + 0.001 * shape as f64];
    let maps: Vec<u32> = (0..SHAPES)
        .map(|shape| {
            let body = drawing.block(size(shape));
            let shape = drawing.body(&[body]);
            drawing.step.map(shape)
        })
        .collect();
    for i in 0..products {
        let at = [0.5 * (i % 100) as f64, 0.5 * (i / 100) as f64, 0.0];
        let operator = PLAIN.write(&mut drawing.step);
        let shape = drawing.step.mapped(maps[i % SHAPES], operator);
        drawing.product(shape, at, 12, box_corners(at, size(i % SHAPES)));
    }
    let model = drawing.finish();
    assert_eq!(model.products, products);
    model.text
}

/// The file, and what the writer asked of the allocator: everything on one
/// thread, less what making the meshes asks for alone.
fn written(way: Way, text: &str, options: &GltfOptions) -> (Vec<u8>, Allocated) {
    let pool = geometry_pool_builder()
        .num_threads(1)
        .build()
        .expect("a thread pool");
    pool.install(|| {
        let start = allocated();
        let result = process(text.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
        drop(result);
        let meshes = allocated().since(start);
        let start = allocated();
        let glb = export(way, text, options).expect("a GLB");
        let all = allocated().since(start);
        let writer = Allocated {
            calls: all.calls.saturating_sub(meshes.calls),
            bytes: all.bytes.saturating_sub(meshes.bytes),
        };
        (glb, writer)
    })
}

/// Bytes of the most a product may add to a file without labels: a node with a
/// matrix of 12 numbers of up to 15 characters and commas, its last row, the
/// names around it, and its number in the list of its parent.
const NODE: usize = 256;
/// A block has 24 corners of 24 bytes and 36 indices of up to 4: 720 bytes.
const BLOCK: usize = 720;

fn a_shape_is_written_once(way: Way) {
    // What a process does only once is left out.
    written(way, &tiny(SHAPES), &GltfOptions::default());
    let [half, full] = [2_500, 5_000].map(|products| {
        let text = tiny(products);
        for (labels, options) in [(false, GltfOptions::default()), (true, labelled())] {
            let (glb, work) = written(way, &text, &options);
            println!(
                "{way:?}, {products} products, labels {labels}: {} bytes each, {:.1} allocations \
                 and {} bytes allocated by the writer each",
                glb.len() / products,
                work.calls as f64 / products as f64,
                work.bytes / products as u64
            );
        }
        let (glb, work) = written(way, &text, &GltfOptions::default());
        let scene = read(&glb).expect("a valid GLB");
        let triangles: usize = scene.parts.iter().map(|p| p.triangles.len()).sum();
        assert_eq!(triangles, 12 * products, "{way:?}: triangles");
        (glb.len(), scene.binary, work)
    });
    assert_eq!(
        half.1, full.1,
        "{way:?}: binary data for 2,500 and 5,000 products of the same shapes"
    );
    assert!(
        full.1 <= SHAPES * BLOCK,
        "{way:?}: {} bytes of binary data for {SHAPES} blocks",
        full.1
    );
    let each = (full.0 - half.0) / 2_500;
    assert!(each <= NODE, "{way:?}: {each} bytes more for each product");
    grows_evenly(way, half.2, full.2);
}

/// Twice the products may cost at most 2.5 times as much: `n log n` gives 2.2,
/// the square 4.
fn grows_evenly(way: Way, half: Allocated, full: Allocated) {
    for (what, half, full) in [
        ("allocations", half.calls, full.calls),
        ("bytes allocated", half.bytes, full.bytes),
    ] {
        assert!(
            full as f64 <= 2.5 * half as f64,
            "{way:?}: {half} {what} for 2,500 products, {full} for 5,000"
        );
    }
}

#[test]
fn shared_shapes_in_memory() {
    a_shape_is_written_once(Way::InMemory);
}

#[test]
fn shared_shapes_in_two_passes() {
    a_shape_is_written_once(Way::InTwoPasses);
}

/// The viewer hands over every copy as a mesh of its own. Whether they share
/// data is up to the writer; the work must grow with the model all the same.
#[test]
fn copies_from_meshes() {
    let options = GltfOptions::default();
    written(Way::FromMeshes, &tiny(SHAPES), &options);
    let [half, full] = [2_500, 5_000].map(|products| {
        let (glb, work) = written(Way::FromMeshes, &tiny(products), &options);
        println!(
            "FromMeshes, {products} products: {} bytes each, {work:?}",
            glb.len() / products
        );
        work
    });
    grows_evenly(Way::FromMeshes, half, full);
}
