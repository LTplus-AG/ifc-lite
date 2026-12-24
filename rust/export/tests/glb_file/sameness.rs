// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The same model gives the same bytes, every time and on any number of
//! threads.

use crate::compare::{export, labelled, WAYS};
use crate::models::{l_corners, l_shape, moved, Drawing, Operator, PLAIN, Z};
use ifc_lite_export::GltfOptions;
use ifc_lite_processing::geometry_pool_builder;

const THREADS: [usize; 3] = [1, 4, 6];
const REPEATS: usize = 3;

/// Shared shapes, turned and mirrored, and blocks that are all different, in
/// five colors: 240 products, enough for six threads to meet in any order.
fn mixed() -> String {
    let mut drawing = Drawing::metres();
    let maps = [(); 3].map(|()| l_shape(&mut drawing.step));
    let mirrored = Operator {
        axes: [[0.6, 0.8, 0.0], [0.8, -0.6, 0.0], Z],
        ..PLAIN
    };
    for i in 0..120_u32 {
        let at = [5.0 * f64::from(i), 0.0, 0.0];
        let copy = if i % 4 == 0 { mirrored } else { PLAIN };
        let operator = copy.write(&mut drawing.step);
        let shape = drawing.step.mapped(maps[i as usize % 3], operator);
        let corners: Vec<_> = l_corners().map(|p| moved(copy.apply(p), at)).collect();
        drawing.product(shape, at, 20, corners);

        let size = [1.0, 0.5, 0.25 + 0.01 * f64::from(i)];
        let body = drawing.block_at(moved(at, [0.0, 5.0, 0.0]), size);
        let part = f64::from(i % 5) / 5.0;
        drawing.paint(
            body,
            [part, 0.5, 1.0 - part, if i % 5 == 0 { 0.5 } else { 1.0 }],
        );
    }
    drawing.finish().text
}

#[test]
fn same_bytes_every_time_and_on_any_number_of_threads() {
    let text = mixed();
    for way in WAYS {
        for options in [
            GltfOptions::default(),
            labelled(),
            labelled().with_quantize(true),
        ] {
            let mut first: Option<Vec<u8>> = None;
            for threads in THREADS {
                let pool = geometry_pool_builder()
                    .num_threads(threads)
                    .build()
                    .expect("a thread pool");
                for repeat in 1..=REPEATS {
                    let glb = pool
                        .install(|| export(way, &text, &options))
                        .expect("a GLB");
                    let first = first.get_or_insert_with(|| glb.clone());
                    // Not `assert_eq`, which would print both files.
                    let same = first.iter().zip(&glb).take_while(|(a, b)| a == b).count();
                    assert!(
                        first.len() == glb.len() && same == glb.len(),
                        "{way:?}, labels {}, quantize {}: run {repeat} on {threads} threads has \
                         {} bytes, the first on 1 {}, and they differ from byte {same} on",
                        options.include_metadata,
                        options.quantize,
                        glb.len(),
                        first.len()
                    );
                }
            }
        }
    }
}
