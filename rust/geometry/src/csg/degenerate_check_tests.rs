// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::ClippingProcessor;
use crate::mesh::Mesh;

/// Twelve triangles over the eight corners of `[min, max]`. The heuristic
/// reads only triangle counts and bounds, so the faces need not be oriented.
fn boxed(min: [f32; 3], max: [f32; 3]) -> Mesh {
    let mut mesh = Mesh::new();
    for corner in 0..8 {
        for axis in 0..3 {
            mesh.positions.push(if corner >> axis & 1 == 0 { min[axis] } else { max[axis] });
        }
    }
    mesh.indices = [
        0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1,
        2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3,
    ]
    .to_vec();
    mesh
}

fn degenerate(host: &Mesh, result: &Mesh) -> bool {
    ClippingProcessor::difference_result_looks_degenerate(host, result)
}

/// `Mesh::bounds` skips NaN, so an all-NaN result read as the inverted box
/// `(f32::MAX, f32::MIN)` and sat "inside" every host.
#[test]
fn a_result_with_a_non_finite_position_is_degenerate() {
    let host = boxed([0.0; 3], [1.0; 3]);
    assert!(!degenerate(&host, &host), "control: the host itself is fine");
    let mut all_nan = host.clone();
    all_nan.positions.fill(f32::NAN);
    assert!(degenerate(&host, &all_nan));
    for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        let mut one_bad = host.clone();
        one_bad.positions[4] = bad;
        assert!(degenerate(&host, &one_bad), "{bad}");
        assert!(degenerate(&one_bad, &host), "host {bad}");
    }
}

/// A 20 mm plate 5 km from the origin, in millimetres. Its Y slack is 0.2 mm
/// but `f32` steps there are 0.5 mm: the old `f32` sum `max + slack` rounded
/// back to `max`, so a result one rounding step past the face was refused.
#[test]
fn one_f32_step_at_a_far_offset_is_not_a_wrong_piece() {
    let host = boxed([0.0, 5_000_000.0, 0.0], [1000.0, 5_000_020.0, 1000.0]);
    let one_step = f32::from_bits(5_000_020.0_f32.to_bits() + 1);
    assert_eq!(one_step, 5_000_020.5);
    let rounded = boxed([0.0, 5_000_000.0, 0.0], [1000.0, one_step, 1000.0]);
    assert!(!degenerate(&host, &rounded));
    // A real overshoot at the same offset is still caught.
    let overshoot = boxed([0.0, 5_000_000.0, 0.0], [1000.0, 5_000_022.0, 1000.0]);
    assert!(degenerate(&host, &overshoot));
}
