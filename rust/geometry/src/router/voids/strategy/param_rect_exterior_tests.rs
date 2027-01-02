// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit tests for the pre-merge deferral checks (#14843).

use super::super::padded_boxes;
use super::*;

fn assert_all_4_perms_defer(items: [Cutter; 4], half: [f64; 3]) {
    for i in 0..4 {
        for j in 0..4 {
            for k in 0..4 {
                if i != j && i != k && j != k {
                    let order = [items[i], items[j], items[k], items[6 - i - j - k]];
                    assert!(padded_boxes(order.to_vec(), half).is_none());
                }
            }
        }
    }
}

/// #14843: exterior through-chain deferral, nested overlaps, and interior
/// micro-slivers are invariant across ±face reflection and input permutations,
/// while true interior joints and non-through recesses keep their behavior.
#[test]
fn exterior_through_deferral_is_face_and_order_symmetric() {
    let half = [0.75, 0.1, 0.75];
    let b = |lo, hi| ([-0.5, lo, -0.5], [0.5, hi, 0.5], 1);
    let through = b(-0.1, 0.1);
    // 2-box exterior + through: ±0.5 µm overlap/gap, exact contact, and inset-through defer.
    for delta in [-0.5e-6, 0.0, 0.5e-6] {
        for (x, y) in [
            (b(-0.2, -0.1 + delta), through),
            (through, b(0.1 - delta, 0.2)),
        ] {
            for pair in [[x, y], [y, x]] {
                assert!(padded_boxes(pair.to_vec(), half).is_none());
            }
        }
    }
    for (x, y) in [
        (b(-0.2, -0.0999993), b(-0.0999998, 0.1)),
        (b(-0.1, 0.0999998), b(0.0999993, 0.2)),
    ] {
        for pair in [[x, y], [y, x]] {
            assert!(padded_boxes(pair.to_vec(), half).is_none());
        }
    }
    // 3-box merged through-chain + exterior neighbor across all 6 permutations per reflection.
    for items in [
        [b(-0.2, -0.1000005), b(-0.1, 0.0), b(0.0, 0.1)],
        [b(-0.1, 0.0), b(0.0, 0.1), b(0.1000005, 0.2)],
        [b(-0.2, -0.1), b(-0.1, 0.0), b(0.0, 0.1)],
        [b(-0.1, 0.0), b(0.0, 0.1), b(0.1, 0.2)],
        [b(-0.2, -0.0999995), b(-0.1, 0.0), b(0.0, 0.1)],
        [b(-0.1, 0.0), b(0.0, 0.1), b(0.0999995, 0.2)],
        [b(-0.2, -0.0999993), b(-0.0999998, 0.0), b(0.0, 0.1)],
        [b(-0.1, 0.0), b(0.0, 0.0999998), b(0.0999993, 0.2)],
    ] {
        for i in 0..3 {
            for j in 0..3 {
                if i != j {
                    let order = [items[i], items[j], items[3 - i - j]];
                    assert!(padded_boxes(order.to_vec(), half).is_none());
                }
            }
        }
    }
    // True interior controls (mid-wall, near-face, and oversized interior) still merge.
    for (x, y) in [
        (b(-0.1, 0.0), b(0.0, 0.1)),
        (b(-0.1, -0.1 + 0.5e-6), b(-0.1 + 0.5e-6, 0.1)),
        (b(-0.1, 0.1 - 0.5e-6), b(0.1 - 0.5e-6, 0.1)),
        (b(-0.101, -0.05), b(-0.05, 0.1)),
    ] {
        for pair in [[x, y], [y, x]] {
            assert_eq!(padded_boxes(pair.to_vec(), half).unwrap().len(), 1);
        }
    }
    // Non-through interior recesses merge and preserve floor depth; exterior neighbor stays unmerged.
    for (x, y, floor, neg) in [
        (b(-0.1, -0.1 + 0.5e-6), b(-0.1 + 0.5e-6, -0.04), -0.04, true),
        (b(0.04, 0.1 - 0.5e-6), b(0.1 - 0.5e-6, 0.1), 0.04, false),
    ] {
        for pair in [[x, y], [y, x]] {
            let boxes = padded_boxes(pair.to_vec(), half).unwrap();
            assert_eq!(boxes.len(), 1);
            assert_eq!(if neg { boxes[0].1[1] } else { boxes[0].0[1] }, floor);
        }
    }
    for delta in [0.0, 0.5e-6] {
        for (x, y) in [
            (b(-0.2, -0.1 + delta), b(-0.1, -0.04)),
            (b(0.04, 0.1), b(0.1 - delta, 0.2)),
        ] {
            for pair in [[x, y], [y, x]] {
                assert_eq!(padded_boxes(pair.to_vec(), half).unwrap().len(), 2);
            }
        }
    }
}

/// #14843: drifted 4-box through-chains, nested-sliver A-D (both variants,
/// standalone and with X), and straddling micro-slivers defer symmetrically.
#[test]
fn drifted_chains_and_nested_slivers_defer_symmetrically() {
    let half = [0.75, 0.1, 0.75];
    let bx = |x, lo, hi| ([x, lo, -0.5], [0.5, hi, 0.5], 1);
    for items in [
        [
            bx(0.0, -0.2, -0.1000005),
            bx(0.0, -0.1, 0.0),
            bx(0.8e-6, 0.0, 0.0999995),
            bx(1.6e-6, 0.0999995, 0.1),
        ],
        [
            bx(1.6e-6, -0.1, -0.0999995),
            bx(0.8e-6, -0.0999995, 0.0),
            bx(0.0, 0.0, 0.1),
            bx(0.0, 0.1000005, 0.2),
        ],
        [
            bx(1.6e-6, -0.1, -0.05),
            bx(0.8e-6, -0.05, 0.0),
            bx(0.0, -0.5e-6, -0.3e-6),
            bx(-0.1, 0.0, 0.1),
        ],
        [
            bx(-0.1, -0.1, 0.0),
            bx(0.0, 0.3e-6, 0.5e-6),
            bx(0.8e-6, 0.0, 0.05),
            bx(1.6e-6, 0.05, 0.1),
        ],
        [
            bx(0.0, -0.1, -0.05),
            bx(0.8e-6, -0.05, 0.0),
            bx(1.6e-6, 0.1e-6, 0.5e-6),
            bx(2.4e-6, 0.0, 0.1),
        ],
        [
            bx(2.4e-6, -0.1, 0.0),
            bx(1.6e-6, -0.5e-6, -0.1e-6),
            bx(0.8e-6, 0.0, 0.05),
            bx(0.0, 0.05, 0.1),
        ],
        [
            bx(0.0, -0.1, -0.05),
            bx(0.8e-6, -0.05, 0.0),
            bx(1.6e-6, -0.5e-6, 1.0e-6),
            bx(-0.1, 0.0, 0.1),
        ],
        [
            bx(-0.1, -0.1, 0.0),
            bx(1.6e-6, -1.0e-6, 0.5e-6),
            bx(0.8e-6, 0.0, 0.05),
            bx(0.0, 0.05, 0.1),
        ],
    ] {
        assert_all_4_perms_defer(items, half);
    }
    for items in [
        [
            bx(1.6e-6, -0.2, -0.1000005),
            bx(1.6e-6, -0.1, -0.05),
            bx(0.8e-6, -0.05, 0.0),
            bx(0.0, -0.5e-6, -0.3e-6),
            bx(-0.1, 0.0, 0.1),
        ],
        [
            bx(-0.1, -0.1, 0.0),
            bx(0.0, 0.3e-6, 0.5e-6),
            bx(0.8e-6, 0.0, 0.05),
            bx(1.6e-6, 0.05, 0.1),
            bx(1.6e-6, 0.1000005, 0.2),
        ],
        [
            bx(0.0, -0.2, -0.1000005),
            bx(0.0, -0.1, -0.05),
            bx(0.8e-6, -0.05, 0.0),
            bx(1.6e-6, 0.1e-6, 0.5e-6),
            bx(2.4e-6, 0.0, 0.1),
        ],
        [
            bx(2.4e-6, -0.1, 0.0),
            bx(1.6e-6, -0.5e-6, -0.1e-6),
            bx(0.8e-6, 0.0, 0.05),
            bx(0.0, 0.05, 0.1),
            bx(0.0, 0.1000005, 0.2),
        ],
    ] {
        assert!(padded_boxes(items.to_vec(), half).is_none());
        let mut rev = items;
        rev.reverse();
        assert!(padded_boxes(rev.to_vec(), half).is_none());
    }
}
