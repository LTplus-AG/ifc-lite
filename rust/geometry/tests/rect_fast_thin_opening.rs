// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A slot in the wall that is no wider than the grid of the fast path can hold used to
//! be dropped like an opening beside it, and the window was still cut.

use ifc_lite_geometry::kernel::arrangement::box_mesh;
use ifc_lite_geometry::rect_fast::{subtract_rect_openings, RectFastStats};
use ifc_lite_geometry::Mesh;

/// A 4 x 0.2 x 3 m wall with a corner at `at` on every axis.
fn wall(at: f64) -> Mesh {
    let mut mesh = Mesh::new();
    for v in box_mesh([at; 3], [at + 4.0, at + 0.2, at + 3.0]).iter().flatten() {
        mesh.indices.push((mesh.positions.len() / 3) as u32);
        mesh.positions.extend(v.map(|c| c as f32));
        mesh.normals.extend([0.0, 0.0, 1.0]);
    }
    mesh
}

/// An opening through the wall from `x0` to `x1` along it.
fn opening(at: f64, x0: f64, x1: f64) -> ([f64; 3], [f64; 3]) {
    ([at + x0, at - 0.1, at + 0.5], [at + x1, at + 0.3, at + 2.0])
}

/// At 1 um both edges of the slot snap to one grid line.
#[test]
fn an_opening_thinner_than_the_grid_defers() {
    for at in [0.0, 300.0, 900.0] {
        let grid = f64::max((at + 4.0) / 2_097_152.0, 1.0 / 65_536.0);
        let window = opening(at, 1.5, 2.5);
        assert!(subtract_rect_openings(&wall(at), &[window], &mut RectFastStats::default()).is_some());
        for width in [1e-6, grid * 0.9] {
            let slot = opening(at, 3.0, 3.0 + width);
            let mut stats = RectFastStats::default();
            let cut = subtract_rect_openings(&wall(at), &[window, slot], &mut stats);
            assert!(cut.is_none(), "{width} at {at}");
            assert_eq!((stats.fired, stats.defer_near_edge), (0, 1), "{width} at {at}");
        }
    }
}
