// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcRevolvedAreaSolid`: exact volumes, and by how much straight steps may
//! miss them. The solid's frame is chosen so that the axis is the product's z
//! and the area, drawn right of the axis, starts in the x-z plane. By the
//! standard a point `p` sets off along `d x (p - A)`: towards +y.

use crate::openings::rectangle;
use crate::support::{cases, sector_loss, Case, Detail, Expected, Facets, Section, StepModel, P2};
use std::f64::consts::{FRAC_PI_2, PI, TAU};

fn revolved(model: &mut StepModel, outline: &[P2], angle: f64) -> u32 {
    let profile = model.polygon(outline);
    // Its x is the product's x and its y the product's z.
    let frame = model.axis([0.0; 3], [0.0, -1.0, 0.0], [1.0, 0.0, 0.0]);
    let at = model.point([0.0; 3]);
    let along = model.direction([0.0, 1.0, 0.0]);
    let axis = model.add(&format!("IFCAXIS1PLACEMENT(#{at},#{along})"));
    let angle = crate::support::real(angle);
    model.add(&format!(
        "IFCREVOLVEDAREASOLID(#{profile},#{frame},#{axis},{angle})"
    ))
}

/// 0.4 m high, from radius `inner` to `outer`, turned by `angle`. Seen from
/// above it is a flat ring or a piece of one, so its measures are those of
/// that ring, extruded.
fn ring(name: &str, inner: f64, outer: f64, angle: f64) -> Case {
    let section = match (inner > 0.0, angle == TAU) {
        (true, true) => Section::circle(outer).without(Section::circle(inner)),
        (false, true) => Section::circle(outer),
        _ => Section::ring_piece(inner, outer, angle),
    };
    let expected = section.extruded(0.4);
    Case::new(name, Some(expected), move |model, placement| {
        let outline = rectangle([inner, 0.0], [outer, 0.4]);
        let body = revolved(model, &outline, angle);
        model.product("IFCMEMBER", placement, body)
    })
}

fn full_ring() -> Case {
    ring("full ring", 0.5, 0.8, TAU)
}

fn quarter_ring() -> Case {
    ring("quarter ring", 0.5, 0.8, FRAC_PI_2)
}

fn half_ring() -> Case {
    ring("half ring", 0.5, 0.8, PI)
}

fn three_quarter_ring() -> Case {
    ring("three quarter ring", 0.5, 0.8, 3.0 * FRAC_PI_2)
}

/// One side of the area lies on the axis and sweeps nothing.
fn full_cylinder() -> Case {
    ring("cylinder by revolving", 0.0, 0.8, TAU)
}

fn quarter_cylinder() -> Case {
    ring("quarter cylinder", 0.0, 0.8, FRAC_PI_2)
}

/// Radius 0.3 m, height 0.4 m, so 0.5 m along the slope: `pi r^2 h / 3` and
/// `pi r (r + 0.5)`. With 24 steps, 24 triangles around and 22 below.
fn cone() -> Case {
    let (r, h) = (0.3, 0.4);
    let (volume, area) = (PI * r * r * h / 3.0, PI * r * (r + 0.5));
    let expected = Expected {
        volume,
        area,
        bounds: ([-r, -r, 0.0], [r, r, h]),
        min_triangles: 46,
        detail: Detail {
            corners: vec![[0.0, 0.0, h]],
            facets: Facets {
                volume: (volume * sector_loss(), 0.0),
                area: (area * sector_loss(), 0.0),
                bounds: crate::support::sagitta(r),
            },
            ..Detail::default()
        },
        ..Section::circle(r).extruded(h)
    };
    Case::new("cone", Some(expected), move |model, placement| {
        let body = revolved(model, &[[0.0, 0.0], [r, 0.0], [0.0, h]], TAU);
        model.product("IFCMEMBER", placement, body)
    })
}

cases![
    full_ring,
    quarter_ring,
    half_ring,
    three_quarter_ring,
    full_cylinder,
    quarter_cylinder,
    cone,
];
