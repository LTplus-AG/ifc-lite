// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which cutters count as only touching their host.

use super::*;
use crate::kernel::mesh_bridge::{tris_to_mesh, SNAP_GRID};

const PLATE: [[f64; 3]; 2] = [[0.0, 0.0, 600.0], [4000.0, 3000.0, 620.0]];

fn block(min: [f64; 3], max: [f64; 3]) -> Mesh {
    tris_to_mesh(&crate::kernel::arrangement::box_mesh(min, max))
}

/// The same block moved by `by`.
fn moved([min, max]: [[f64; 3]; 2], by: [f64; 3]) -> Mesh {
    block([0, 1, 2].map(|k| min[k] + by[k]), [0, 1, 2].map(|k| max[k] + by[k]))
}

#[test]
fn a_cutter_on_any_face_touches() {
    // At the origin, and where f32 steps are 8 um and 4 mm wide.
    for by in [[0.0; 3], [100_000.0, -70_000.0, 3000.0], [50_000_000.0, 8_000_000.0, 0.0]] {
        let host = moved(PLATE, by);
        for (name, cutter) in [
            ("on top", [[500.0, 500.0, 620.0], [900.0, 900.0, 700.0]]),
            ("below", [[500.0, 500.0, 0.0], [900.0, 900.0, 600.0]]),
            ("beside", [[4000.0, 500.0, 500.0], [4400.0, 900.0, 700.0]]),
            ("along an edge", [[4000.0, 500.0, 620.0], [4400.0, 900.0, 700.0]]),
        ] {
            assert!(ClippingProcessor::only_touches(&host, &moved(cutter, by)), "{name}, moved by {by:?}");
        }
    }
}

/// Contact is exact: one step of the kernel's grid, a quarter of it and the smallest
/// step of an f32 below 1 are all overlaps, on all six sides.
#[test]
fn contact_is_exact_on_every_side() {
    let host = block([-1.0; 3], [1.0; 3]);
    for axis in 0..3 {
        for side in [-1.0, 1.0] {
            let at = |overlap: f64| {
                let (mut min, mut max) = ([-0.25; 3], [0.25; 3]);
                let (near, far) = (side * (1.0 - overlap), side * 1.5);
                (min[axis], max[axis]) = (near.min(far), near.max(far));
                block(min, max)
            };
            assert!(ClippingProcessor::only_touches(&host, &at(0.0)), "{axis} {side}");
            // An overlap that rounding to the grid would swallow is still no contact.
            for overlap in [SNAP_GRID, 0.25 * SNAP_GRID, 1.0 / 16_777_216.0] {
                assert!(!ClippingProcessor::only_touches(&host, &at(overlap)), "{axis} {side} {overlap}");
            }
        }
    }
}

/// #977: a recess that ends flush with a face of its host touches that face and
/// still has to be cut. This is what the inclusive bounds test was written for.
#[test]
fn a_recess_flush_with_a_face_does_more_than_touch() {
    let recess = block([3950.0, 500.0, 610.0], [4000.0, 900.0, 620.0]);
    assert!(!ClippingProcessor::only_touches(&moved(PLATE, [0.0; 3]), &recess));
}

/// A cutter that is clearly apart is a miss, which the cut itself puts on record.
#[test]
fn a_cutter_apart_from_the_host_does_not_touch_it() {
    let apart = block([500.0, 500.0, 700.0], [900.0, 900.0, 800.0]);
    assert!(!ClippingProcessor::only_touches(&moved(PLATE, [0.0; 3]), &apart));
}

/// A flat sheet has no inside on its own axis: a solid through it, or resting on it,
/// stays the kernel's to judge.
#[test]
fn a_flat_host_is_left_to_the_kernel() {
    let sheet = tris_to_mesh(&[
        [[0.0, 0.0, 5.0], [10.0, 0.0, 5.0], [10.0, 10.0, 5.0]],
        [[0.0, 0.0, 5.0], [10.0, 10.0, 5.0], [0.0, 10.0, 5.0]],
    ]);
    assert!(!ClippingProcessor::only_touches(&sheet, &block([2.0, 2.0, 0.0], [4.0, 4.0, 9.0])));
    assert!(!ClippingProcessor::only_touches(&sheet, &block([2.0, 2.0, 5.0], [4.0, 4.0, 9.0])));
}

/// Re-tessellating repairs an open host, and the kernel turns an inverted one: both
/// keep going there, whatever the cutter touches.
#[test]
fn an_open_or_inverted_host_is_left_to_the_kernel() {
    let on_top = block([500.0, 500.0, 620.0], [900.0, 900.0, 700.0]);
    let host = moved(PLATE, [0.0; 3]);
    assert!(ClippingProcessor::only_touches(&host, &on_top));

    let mut open = host.clone();
    open.indices.truncate(open.indices.len() - 3);
    open.plane_tags = None;
    let mut inverted = host;
    inverted.indices.as_chunks_mut::<3>().0.iter_mut().for_each(|t| t.swap(1, 2));
    inverted.plane_tags = None;
    for host in [open, inverted] {
        assert!(!ClippingProcessor::only_touches(&host, &on_top));
    }
}
