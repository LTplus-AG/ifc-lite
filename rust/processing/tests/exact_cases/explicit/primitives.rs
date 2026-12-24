// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcCsgSolid` with one primitive. By the IFC4 documentation a block has a
//! corner at its origin; cylinder and cone have the middle of their base there
//! and rise along z; a sphere has its centre there. For the pyramid see below.

use crate::openings::rectangle;
use crate::support::{
    cases, sagitta, sector_loss, Case, Closure, Detail, Expected, Facets, Section,
};
use std::f64::consts::PI;

/// The primitive `kind` with `sizes`, placed at the product's own origin.
fn primitive(name: &str, kind: &'static str, sizes: &'static str, expected: Expected) -> Case {
    Case::new(name, Some(expected), move |model, placement| {
        let frame = model.axis([0.0; 3], [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]);
        let solid = model.add(&format!("{kind}(#{frame},{sizes})"));
        let body = model.add(&format!("IFCCSGSOLID(#{solid})"));
        model.product("IFCMEMBER", placement, body)
    })
}

fn block() -> Case {
    let expected = Section::polygon(&rectangle([0.0; 2], [0.6, 0.4])).extruded(0.5);
    primitive("block", "IFCBLOCK", "0.6,0.4,0.5", expected)
}

fn cylinder() -> Case {
    let expected = Section::circle(0.3).extruded(0.5);
    primitive("cylinder", "IFCRIGHTCIRCULARCYLINDER", "0.5,0.3", expected)
}

/// Height 0.4 m, radius 0.3 m, so 0.5 m along the slope: `pi r^2 h / 3` and
/// `pi r (r + 0.5)`. With 24 steps, 24 triangles around and 22 below.
fn cone() -> Case {
    let (r, h) = (0.3, 0.4);
    let (volume, area) = (PI * r * r * h / 3.0, PI * r * (r + 0.5));
    let loss = sector_loss();
    let expected = Expected {
        volume,
        area,
        bounds: ([-r, -r, 0.0], [r, r, h]),
        min_triangles: 46,
        euler: 2,
        closure: Closure::Manifold,
        detail: Detail {
            corners: vec![[0.0, 0.0, h]],
            facets: Facets {
                volume: (volume * loss, 0.0),
                area: (area * loss, 0.0),
                bounds: sagitta(r),
            },
            ..Detail::default()
        },
    };
    primitive("cone", "IFCRIGHTCIRCULARCONE", "0.4,0.3", expected)
}

/// Base 0.6 x 1.8 m, 0.4 m high. The apex is 0.3 and 0.9 m from the sides, so
/// the faces are 0.5 m high over the long sides and `sqrt(0.97)` m over the
/// short ones: 0.144 m3 and `1.08 + 1.8 x 0.5 + 0.6 sqrt(0.97)` m2.
///
/// The origin is a corner of the base, and the base lies towards +x and +y.
/// The standard contradicts itself here; do not move the pyramid to the middle
/// because of it. IFC2X3 says "one corner is at the origin" and puts the apex
/// at `[XLength / 2, YLength / 2, Height]`, and the texture table of IFC4 still
/// has its front face begin at 0, 0, 0 and its back face at XLength, YLength.
/// Only the text of IFC4 says "the origin is the center of the bottom
/// rectangle"; its paragraph is that of the cone, "BottomRadius" and all.
fn pyramid() -> Case {
    let base = [
        [0.0, 0.0, 0.0],
        [0.6, 0.0, 0.0],
        [0.6, 1.8, 0.0],
        [0.0, 1.8, 0.0],
    ];
    let expected = Expected {
        volume: 0.144,
        area: 1.08 + 0.9 + 0.6 * 0.97_f64.sqrt(),
        bounds: ([0.0; 3], [0.6, 1.8, 0.4]),
        min_triangles: 6,
        euler: 2,
        closure: Closure::Manifold,
        detail: Detail::default(),
    };
    let expected = expected.with_corners([&base[..], &[[0.3, 0.9, 0.4]]].concat());
    primitive("pyramid", "IFCRECTANGULARPYRAMID", "0.6,1.8,0.4", expected)
}

/// Radius 0.5 m. Enough are 24 steps around and 12 from pole to pole, with
/// all corners on the sphere: a stack of ten cut cones and two cones of 24
/// sides. That is 24 x 2 triangles at the poles and 24 x 2 for each of the
/// ten others.
fn sphere() -> Case {
    let r = 0.5;
    let (volume, area) = (4.0 / 3.0 * PI * r * r * r, 4.0 * PI * r * r);
    let (mut inscribed, mut lateral) = (0.0, 0.0);
    // Of a regular 24-gon: its area over r^2, its contour and the distance of
    // its sides from the middle, both over r.
    let step = PI / 12.0;
    let (polygon, contour, inner) = (
        12.0 * step.sin(),
        48.0 * (step / 2.0).sin(),
        (step / 2.0).cos(),
    );
    for i in 0..12 {
        let (low, high) = (step * i as f64, step * (i + 1) as f64);
        let (a, b) = (r * low.sin(), r * high.sin());
        let height = r * (low.cos() - high.cos());
        inscribed += polygon * height * (a * a + a * b + b * b) / 3.0;
        lateral += contour * (a + b) / 2.0 * height.hypot((b - a) * inner);
    }
    let expected = Expected {
        volume,
        area,
        bounds: ([-r; 3], [r; 3]),
        min_triangles: 48 + 48 * 10,
        euler: 2,
        closure: Closure::Manifold,
        detail: Detail {
            corners: Vec::new(),
            facets: Facets {
                volume: (volume - inscribed, 0.0),
                area: (area - lateral, 0.0),
                bounds: sagitta(r),
            },
            ..Detail::default()
        },
    };
    primitive("sphere", "IFCSPHERE", "0.5", expected)
}

cases![
    block,
    sphere;
    // These primitives are not drawn.
    wrong_on_main:
    cylinder,
    cone,
    pyramid,
];
