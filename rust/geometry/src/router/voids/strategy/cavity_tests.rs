// SPDX-License-Identifier: MPL-2.0

use super::{enclosed_cut, skin_clearance};
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::{GeometryRouter, Vector3};

/// #14853: at x=0 the skin is 0.4 grid steps below the cutter's
/// near edge. A shift of about -0.65 steps clears the plane, but the
/// differently spaced f32 coordinates can distort the vertical edge.
#[test]
fn closed_cut_rejects_deformed_grazing_edges_14853() {
    let g = SNAP_GRID;
    for (top, bottom, left, drop) in [(130.0, 127.0, -0.4, g), (65.0, 63.0, -0.8, g / 2.0)] {
        let mut skin = GeometryRouter::make_box_mesh(
            [left, bottom - 1.0, -1.0].into(),
            [left + 1.0, top, 1.0].into(),
        );
        for p in skin.positions.chunks_exact_mut(3) {
            if p[0] > 0.0 && f64::from(p[1]) == top {
                p[1] = (top - drop) as f32;
            }
        }
        let mut tool =
            GeometryRouter::make_box_mesh([0.0, bottom, -0.2].into(), [0.1, top, 0.2].into());
        for p in tool.positions.chunks_exact_mut(3) {
            if p[0] > 0.0 {
                p[1] -= 0.001;
            }
        }
        let shift = skin_clearance(&skin, &tool).unwrap().unwrap();
        assert!(shift.norm() < g);
        let mut rounded = tool.clone();
        for p in rounded.positions.chunks_exact_mut(3) {
            for k in 0..3 {
                p[k] = (f64::from(p[k]) + shift[k]) as f32;
            }
        }
        assert_eq!(skin_clearance(&skin, &rounded), Some(None));
        let at = |y: f64| {
            let before = Vector3::new(0.0, y, f64::from(0.2_f32));
            (before + shift).map(|x| f64::from(x as f32)) - before
        };
        assert!((at(top) - at(bottom)).norm() > g / 8.0);
        if top == 130.0 {
            assert!(at(top).norm() > g);
        } else {
            assert!(at(top).norm().max(at(bottom).norm()) < g);
        }
        assert!(enclosed_cut(
            &skin,
            &tool,
            super::min_opening_volume(crate::TessellationQuality::Medium)
        )
        .is_none());
    }
}
