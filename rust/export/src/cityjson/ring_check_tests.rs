// SPDX-License-Identifier: MPL-2.0
use super::*;

fn square(x: f64, y: f64, side: f64) -> Vec<[f64; 2]> {
    vec![[x, y], [x + side, y], [x + side, y + side], [x, y + side]]
}

#[test]
fn valid_rings_are_accepted() {
    assert!(coordinates_valid(&[]));
    assert!(coordinates_valid(&[square(0.0, 0.0, 4.0)]));
    assert!(coordinates_valid(&[square(2_600_000.0, 1_200_000.0, 4.0), square(2_600_001.0, 1_200_001.0, 1.0)]));
}

#[test]
fn a_ring_with_an_invalid_coordinate_is_refused() {
    for invalid in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, f64::MAX, f64::MIN] {
        for (ring, point, axis) in [(0, 0, 0), (0, 3, 1), (1, 2, 0), (1, 1, 1)] {
            let mut rings = vec![square(0.0, 0.0, 4.0), square(1.0, 1.0, 1.0)];
            rings[ring][point][axis] = invalid;
            assert!(!coordinates_valid(&rings), "{invalid} in ring {ring}");
        }
    }
}
