// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Three or more equal hosts share one cut, moved to each of them. Whether a
//! host gets that cut or makes its own depends on what is loaded and in which
//! order, and nobody may see it: its bytes must be the same either way.

use crate::openings::{across, rectangle};
use crate::support::{Site, StepModel, NEAR, P2};
use ifc_lite_processing::{geometry_pool_builder, process, Batching, MeshData, ProcessingRequest};
use ifc_lite_testkit::step_file;
use std::collections::BTreeMap;
use std::sync::Arc;

/// Turned about z by the angles of right triangles with whole sides, so that
/// moving a cut there rounds, and once on a slope of 3 in 4.
const SITES: [Site; 5] = [
    NEAR,
    Site {
        at: [12.3, 4.7, 0.9],
        x: [0.6, 0.8, 0.0],
        ..NEAR
    },
    Site {
        at: [25.1, -3.3, 2.7],
        x: [-0.28, 0.96, 0.0],
        ..NEAR
    },
    Site {
        at: [-9.7, 14.9, 5.1],
        z: [0.0, -0.6, 0.8],
        ..NEAR
    },
    Site {
        at: [7.7, -21.1, 0.3],
        x: [-0.8, -0.6, 0.0],
        ..NEAR
    },
];

/// A wall at each place, all with the opening `outline`, and their ids. With
/// `last_first` the records are in reverse order: the wall with the lowest id,
/// whose cut the others share, is then the last one met.
fn walls(outline: &[P2], last_first: bool) -> (String, Vec<u32>) {
    let mut model = StepModel::metres();
    let mut ids = Vec::new();
    for site in &SITES {
        let frame = model.axis(site.at, site.z, site.x);
        let placement = model.placement(None, frame);
        let body = across(&mut model, &rectangle([0.0; 2], [6.0, 3.0]), (0.0, 0.3));
        let wall = model.product("IFCWALL", placement, body);
        let cutter = across(&mut model, outline, (-0.1, 0.4));
        model.opening(wall, placement, cutter);
        ids.push(wall);
    }
    let mut records = model.records();
    if last_first {
        records.reverse();
    }
    (step_file("IFC4", &records), ids)
}

/// Origin, positions, normals and indices of a mesh, bit by bit.
type Bits = ([u64; 3], Vec<u32>, Vec<u32>, Vec<u32>);

fn bits(mesh: &MeshData) -> Bits {
    let bits = |values: &[f32]| values.iter().map(|v| v.to_bits()).collect();
    (
        mesh.origin.map(f64::to_bits),
        bits(&mesh.positions),
        bits(&mesh.normals),
        mesh.indices.clone(),
    )
}

/// The meshes of each product.
fn load(text: &str, request: ProcessingRequest, threads: usize) -> BTreeMap<u32, Vec<Bits>> {
    let pool = geometry_pool_builder()
        .num_threads(threads)
        .build()
        .expect("a thread pool");
    let result = pool.install(|| process(text.as_bytes(), &request, &mut ()));
    let mut products: BTreeMap<u32, Vec<Bits>> = BTreeMap::new();
    for mesh in &result.meshes {
        products
            .entry(mesh.express_id)
            .or_default()
            .push(bits(mesh));
    }
    products
}

/// The walls of `ids` that are missing in `loaded` or differ from `whole`.
fn differing(
    ids: &[u32],
    whole: &BTreeMap<u32, Vec<Bits>>,
    loaded: &BTreeMap<u32, Vec<Bits>>,
) -> Vec<u32> {
    let differs = |id: &u32| !whole.contains_key(id) || whole.get(id) != loaded.get(id);
    ids.iter().copied().filter(differs).collect()
}

const WINDOW: [P2; 4] = [[2.0, 0.9], [3.0, 0.9], [3.0, 2.1], [2.0, 2.1]];
const TRIANGLE: [P2; 3] = [[2.0, 0.9], [3.1, 1.3], [2.3, 2.1]];

/// Runs `check` for both openings and both orders; it returns what is wrong.
fn for_each_file(check: impl Fn(&str, &[u32]) -> Vec<String>) {
    let mut wrong = Vec::new();
    for (name, outline) in [("window", &WINDOW[..]), ("triangle", &TRIANGLE[..])] {
        for last_first in [false, true] {
            let (text, ids) = walls(outline, last_first);
            let found = check(&text, &ids);
            wrong.extend(
                found
                    .into_iter()
                    .map(|what| format!("{name}, records reversed: {last_first}: {what}")),
            );
        }
    }
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
}

/// Loaded in batches of 1, 2 or 3 products, in the order of the file or with
/// walls and slabs first (`fast_first_batch`).
fn in_batches(text: &str, ids: &[u32]) -> Vec<String> {
    let whole = load(text, ProcessingRequest::full_pass(), 1);
    let mut wrong = Vec::new();
    for threads in [1, 4] {
        for size in [1, 2, 3] {
            for fast_first in [false, true] {
                let batching = Batching::new(size, size).fast_first(fast_first);
                let request = ProcessingRequest::full_pass().batching(batching);
                let ids = differing(ids, &whole, &load(text, request, threads));
                if !ids.is_empty() {
                    wrong.push(format!(
                        "batches of {size}, fast first: {fast_first}, {threads} threads: walls {ids:?}"
                    ));
                }
            }
        }
    }
    wrong
}

/// Each wall loaded alone, and the last three without the first two.
fn some_of_them(text: &str, ids: &[u32]) -> Vec<String> {
    let whole = load(text, ProcessingRequest::full_pass(), 1);
    ids.chunks(1)
        .chain([&ids[2..]])
        .filter_map(|chosen| {
            let only = Arc::new(chosen.iter().copied().collect());
            let request = ProcessingRequest::full_pass().ids(Some(only));
            let ids = differing(chosen, &whole, &load(text, request, 1));
            (!ids.is_empty()).then(|| format!("only {chosen:?} loaded: walls {ids:?}"))
        })
        .collect()
}

/// A wall loaded before the one whose cut it shares makes its own cut, and
/// that differs from the shared one in its last bits.
mod wrong_on_main {
    use super::*;

    #[test]
    fn walls_loaded_in_batches() {
        for_each_file(in_batches);
    }

    #[test]
    fn only_some_walls_loaded() {
        for_each_file(some_of_them);
    }
}
