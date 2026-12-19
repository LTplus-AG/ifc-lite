// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Ring-set validity unit tests: the crossing grid stays bounded.

use super::*;

fn square(x: f64, y: f64, s: f64) -> Vec<[f64; 2]> {
    vec![[x, y], [x + s, y], [x + s, y + s], [x, y + s]]
}

/// Two 1 mm squares 1 km apart: the area term alone sized buckets at about
/// 5.6 m, so the single row held about 179 000 buckets for 8 edges. The
/// linear term bounds the grid at `2 * max_buckets + 1` (65 here).
#[test]
fn crossing_grid_is_bounded_for_a_long_thin_spread() {
    let rings = [square(0.0, 0.0, 1e-3), square(1e6, 0.0, 1e-3)];
    let (lo, hi) = ([0.0, 0.0], [1e6 + 1e-3, 1e-3]);
    let total_len: f64 = 8.0 * 1e-3;
    let edges: usize = rings.iter().map(Vec::len).sum();
    let (size, cols, rows) = bucket_grid(lo, hi, total_len, edges);
    assert!(size > 0.0 && size.is_finite());
    assert!(cols * rows <= 2 * 4 * edges + 1, "{cols} x {rows} buckets for {edges} edges");
}

/// Coarse buckets still find every crossing: a bowtie far from its
/// neighbour is reported, the clean square is not.
#[test]
fn crossing_edges_still_finds_a_far_bowtie() {
    let bowtie = vec![[1e6, 0.0], [1e6 + 1e-3, 1e-3], [1e6 + 1e-3, 0.0], [1e6, 1e-3]];
    let rings = [square(0.0, 0.0, 1e-3), bowtie];
    let bad = crossing_edges(&rings);
    assert!(!bad.is_empty());
    assert!(bad.iter().all(|e| e.ring == 1), "{bad:?}");
}
