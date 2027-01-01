// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #16073. The filter keeps the same constraints from one image per vertex.

use super::*;
use crate::kernel::interner::IMAGED;
use crate::kernel::retriangulate::{canonicalize, Constraint, RetriInput};
use crate::kernel::{fixed, ImplicitPoint, Lpi};

/// Replaced body, which worked out the image of a vertex at every mention.
fn from_scratch(canon: &mut Canonical, tri: &[[f64; 3]; 3], it: &Interner, axis: DropAxis) {
    let image = |v: Vid| fixed::point_to_f64(it.get(v));
    canon.segments.retain(|&(lo, hi)| match (image(lo), image(hi)) {
        (Some(a), Some(b)) => project2d(a, axis) != project2d(b, axis),
        _ => true,
    });
    let n = [0.0, 0.0, 1.0]; // every face here is horizontal
    let on_plane = |v: Vid| {
        image(v).is_none_or(|p| {
            ((p[0] - tri[0][0]) * n[0] + (p[1] - tri[0][1]) * n[1] + (p[2] - tri[0][2]) * n[2])
                .abs()
                <= 1.0e-3
        })
    };
    canon.segments.retain(|&(lo, hi)| on_plane(lo) && on_plane(hi));
    canon.points.retain(|&v| on_plane(v));
}

/// The crossing of an upright line at `(x, y)` with the plane `z`.
fn crossing(x: f64, y: f64, z: f64) -> ImplicitPoint {
    ImplicitPoint::Lpi(Lpi {
        p: [x, y, -1.0],
        q: [x, y, 1.0],
        r: [0.0, 0.0, z],
        s: [1.0, 0.0, z],
        t: [0.0, 1.0, z],
    })
}

fn input(z: f64) -> RetriInput {
    let (on, off, third) = (z, z + 0.25, 1.0 / 3.0);
    let tri = [[0.0, 0.0, z], [8.0, 0.0, z], [0.0, 8.0, z]];
    let centre = crossing(1.0, 1.0, on);
    let mut ends: Vec<ImplicitPoint> =
        (2..6).map(|i| crossing(i as f64, 1.5, on)).collect();
    ends.push(crossing(1.0, 1.0, off)); // straight above the centre
    ends.push(crossing(2.0, 1.0, off)); // off the face
    ends.push(crossing(third, 1.0, on)); // on neither input grid, so without an image
    ends.push(ImplicitPoint::Explicit([-0.0, 1.0, on]));
    RetriInput {
        tri,
        constraints: ends
            .iter()
            .map(|b| Constraint { a: centre.clone(), b: b.clone() })
            .collect(),
        points: vec![centre, crossing(1.5, 2.0, on), crossing(1.5, 2.5, off)],
    }
}

#[test]
fn issue_16073_stored_images_keep_the_same_constraints() {
    for z in [0.0, -0.0, 0.5] {
        let input = input(z);
        let mut it = Interner::new();
        let (mut want, mut got) = (canonicalize(&input, &mut it), canonicalize(&input, &mut it));
        from_scratch(&mut want, &input.tri, &it, DropAxis::Z);
        assert_eq!((got.segments.len(), got.points.len()), (8, 3));

        let imaged = IMAGED.get();
        drop_out_of_plane(&mut got, &input.tri, &it, DropAxis::Z);
        assert_eq!((&got.segments, &got.points), (&want.segments, &want.points));
        assert_eq!((got.segments.len(), got.points.len()), (6, 2), "one of each kind dropped");
        // The centre, eight far ends and two loose points, however often named.
        assert_eq!(IMAGED.get() - imaged, 11);

        // A second face of the same arrangement asks for no image again.
        let mut again = canonicalize(&input, &mut it);
        drop_out_of_plane(&mut again, &input.tri, &it, DropAxis::Z);
        assert_eq!(again.segments, want.segments);
        assert_eq!(IMAGED.get() - imaged, 11);
    }
}

#[test]
fn issue_16073_a_stored_image_has_the_bits_of_a_fresh_one() {
    let input = input(-0.0);
    let mut it = Interner::new();
    canonicalize(&input, &mut it);
    let bits = |p: Option<[f64; 3]>| p.map(|p| p.map(f64::to_bits));
    // A line from above crosses with a negative denominator, so its zeros are
    // negative. The stored lambda, always over a positive one, would lose that.
    let from_above = it.intern(ImplicitPoint::Lpi(Lpi {
        p: [0.0, 3.0, 1.0],
        q: [0.0, 3.0, -1.0],
        r: [0.0, 0.0, 0.0],
        s: [1.0, 0.0, 0.0],
        t: [0.0, 1.0, 0.0],
    }));
    assert_eq!(bits(it.f64_image(from_above)), bits(Some([-0.0, 3.0, -0.0])));
    for v in 0..it.len() as Vid {
        let fresh = bits(fixed::point_to_f64(it.get(v)));
        assert_eq!(bits(it.f64_image(v)), fresh);
        assert_eq!(bits(it.f64_image(v)), fresh, "read back");
    }
}
