// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Snapping unit tests: the rebuild keeps one-edge end caps.

use super::super::grid::GridGeometry;
use super::*;

/// A thin wall `[0, 10] × [0, 0.2]` traced as a 4-vertex rectangle whose two
/// long faces are fitted and whose one-edge ends are not. The points stop at
/// x = 0.3 and x = 9.7, so both end caps move inward. Each cap replaces one
/// edge with one edge, so the group count equals the vertex count; the
/// rebuild must still report the change instead of discarding both caps.
#[test]
fn rebuild_keeps_one_edge_end_caps() {
    let cell = 0.05;
    let geo = GridGeometry {
        x0: -1.0,
        y0: -1.0,
        cell,
        width: 240,
        height: 30,
        pad: 2,
        min: [-0.9, -0.9],
        max: [10.9, 0.4],
    };
    let mut xy: Vec<f32> = Vec::new();
    for i in 0..=376 {
        for j in 0..=8 {
            xy.push((0.3 + 0.025 * i as f64) as f32);
            xy.push((0.025 * j as f64) as f32);
        }
    }
    let index = PointIndex::build(&xy, &geo);
    let opts = ScanOutlineOptions::default();
    let ctx = SnapContext { index: &index, xy: &xy, cell, close_radius_cells: 3, opts: &opts };
    let verts = [[0.0, 0.0], [10.0, 0.0], [10.0, 0.2], [0.0, 0.2]];
    let lines = [
        Line { point: [5.0, 0.0], dir: [1.0, 0.0] },
        edge_line(verts[1], verts[2]),
        Line { point: [5.0, 0.2], dir: [-1.0, 0.0] },
        edge_line(verts[3], verts[0]),
    ];
    let fitted = [true, false, true, false];

    let (rebuilt, sources) = rebuild(&verts, &lines, &fitted, &ctx).expect("end caps change the ring");

    assert_eq!(rebuilt.len(), 4);
    assert!(sources.iter().all(Option::is_none), "every vertex is a rebuilt cap corner: {sources:?}");
    let near = |p: [f64; 2], q: [f64; 2]| dist(p, q) < 1e-3;
    let expected = [[0.3, 0.0], [9.7, 0.0], [9.7, 0.2], [0.3, 0.2]];
    for (p, q) in rebuilt.iter().zip(expected) {
        assert!(near(*p, q), "{rebuilt:?} != {expected:?}");
    }
}
