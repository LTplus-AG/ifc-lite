// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The tests compare with the library's own overlay.
#![allow(clippy::disallowed_methods)]

use super::*;
use i_overlay::float::single::SingleFloatOverlay;

type Paths = Vec<Vec<Point>>;

fn square(x: f64, y: f64, side: f64) -> Vec<Point> {
    vec![[x, y], [x + side, y], [x + side, y + side], [x, y + side]]
}

const RULES: [OverlayRule; 4] = [
    OverlayRule::Union,
    OverlayRule::Difference,
    OverlayRule::Intersect,
    OverlayRule::Xor,
];
const FILLS: [FillRule; 2] = [FillRule::NonZero, FillRule::EvenOdd];

#[test]
fn valid_coordinates_get_a_grid() {
    let subject: Paths = vec![square(0.0, 0.0, 4.0)];
    let clip: Paths = vec![square(1.0, 1.0, 1.0)];
    let none: Paths = Vec::new();
    assert!(grid(&subject, &clip).is_some());
    assert!(grid(&subject, &none).is_some());
    assert!(grid(&none, &none).is_some());
    assert!(overlay(&subject, &clip, OverlayRule::Difference, FillRule::NonZero).is_some());
}

#[test]
fn an_invalid_coordinate_is_refused() {
    for invalid in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, f64::MAX, f64::MIN] {
        for (in_clip, point, axis) in [(false, 0, 0), (false, 3, 1), (true, 0, 1), (true, 2, 0)] {
            let mut subject: Paths = vec![square(0.0, 0.0, 4.0)];
            let mut clip: Paths = vec![square(1.0, 1.0, 1.0), square(2.5, 2.5, 1.0)];
            let paths = if in_clip { &mut clip } else { &mut subject };
            paths.last_mut().unwrap()[point][axis] = invalid;
            let case = format!("{invalid} in the {}", if in_clip { "clip" } else { "subject" });
            assert!(grid(&subject, &clip).is_none(), "{case}");
            for rule in RULES {
                assert!(overlay(&subject, &clip, rule, FillRule::NonZero).is_none(), "{case}");
            }
        }
    }
}

/// On valid input the shapes are those of the library's own single-call
/// overlay.
#[test]
fn valid_input_gives_the_library_overlay() {
    let cases: [(Paths, Paths); 5] = [
        (vec![square(0.0, 0.0, 4.0)], vec![square(1.0, 1.0, 1.0)]),
        (vec![square(0.0, 0.0, 4.0)], vec![square(3.0, 3.0, 2.0), square(-1.0, 1.5, 2.0)]),
        (vec![square(0.1, 0.2, 0.3), square(0.25, 0.3, 0.7)], Vec::new()),
        (
            vec![square(-12.5, 7.25, 3.1), square(-11.0, 8.0, 0.4).into_iter().rev().collect()],
            vec![square(-11.3, 6.9, 1.7)],
        ),
        (
            vec![vec![[0.0, 0.0], [1.0e-3, 0.0], [7.3e-4, 9.1e-4]]],
            vec![vec![[2.0e-4, 1.0e-4], [1.2e3, 3.3e2], [4.0e-4, 6.0e-4]]],
        ),
    ];
    for (subject, clip) in &cases {
        for rule in RULES {
            for fill in FILLS {
                let expected = subject.overlay(clip, rule, fill);
                assert_eq!(overlay(subject, clip, rule, fill), Some(expected.clone()));
                let shared = grid(subject, clip).unwrap();
                assert_eq!(overlay_on(shared, subject, clip, rule, fill), expected);
            }
        }
    }
}

/// The wide grid gives the library's own overlay on 64-bit integers and
/// refuses the same input.
#[cfg(feature = "csg_manifold_gate")]
#[test]
fn the_wide_overlay_gives_the_library_overlay() {
    let subject: Paths = vec![square(0.0, 0.0, 4.0)];
    let mut clip: Paths = vec![square(3.0, 3.0, 2.0), square(-1.0, 1.5, 2.0)];
    for rule in RULES {
        for fill in FILLS {
            let expected = subject.overlay_as::<i64>(&clip, rule, fill);
            assert_eq!(overlay_wide(&subject, &clip, rule, fill), Some(expected));
        }
    }
    clip[1][2][0] = f64::NAN;
    assert!(overlay_wide(&subject, &clip, OverlayRule::Union, FillRule::NonZero).is_none());
}
