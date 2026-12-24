// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcSweptDiskSolid` along lines with sharp bends.
//!
//! The standard says: the plane of the disk is at right angles to the line,
//! so both ends are flat and square to it. And "if the transitions between
//! consecutive segments of the Directrix are not tangent continuous, the
//! resulting solid is created by a miter at half angle between the two
//! segments". What the mitre takes off inside the bend it adds outside, so
//! volume and surface are those of a straight pipe as long as the line. The
//! tip of the mitre lies `r / cos(turn / 2)` from the corner of the line; a
//! round or a cut-off corner would not reach that far.

use crate::support::{arc_loss, cases, refs, sagitta, sector_loss};
use crate::support::{Case, Closure, Detail, Expected, Facets, P3};
use std::f64::consts::PI;

/// A pipe of radius `outer`, hollow up to `inner`, along a line of `legs`
/// legs, `length` long. `reach` is the farthest any point is from the line, in
/// radii.
fn mitred(
    legs: usize,
    length: f64,
    (outer, inner): (f64, f64),
    bounds: (P3, P3),
    reach: f64,
) -> Expected {
    let (full, hole) = (PI * outer * outer, PI * inner * inner);
    let around = 2.0 * PI * (outer + inner) * length;
    let walls = if inner > 0.0 { 2 } else { 1 };
    let loss = sector_loss();
    Expected {
        volume: (full - hole) * length,
        area: around + 2.0 * (full - hole),
        bounds,
        // 24 steps around: two triangles each per wall and leg, and at either
        // end 22 for a disk or 48 for a ring.
        min_triangles: 48 * walls * legs + if inner > 0.0 { 96 } else { 44 },
        euler: if inner > 0.0 { 0 } else { 2 },
        closure: Closure::Manifold,
        detail: Detail {
            corners: Vec::new(),
            facets: Facets {
                volume: (full * loss * length, hole * loss * length),
                area: (around * arc_loss() + 2.0 * full * loss, 2.0 * hole * loss),
                bounds: sagitta(outer) * reach,
            },
            ..Detail::default()
        },
    }
}

fn pipe(
    name: &str,
    line: &'static [P3],
    length: f64,
    (outer, inner): (f64, f64),
    bounds: (P3, P3),
    reach: f64,
) -> Case {
    let expected = mitred(line.len() - 1, length, (outer, inner), bounds, reach);
    Case::new(name, Some(expected), move |model, placement| {
        let points: Vec<_> = line.iter().map(|&p| model.point(p)).collect();
        let line = model.add(&format!("IFCPOLYLINE(({}))", refs(&points)));
        let hollow = if inner > 0.0 {
            format!("{inner:?}")
        } else {
            "$".to_string()
        };
        let body = model.add(&format!(
            "IFCSWEPTDISKSOLID(#{line},{outer:?},{hollow},$,$)"
        ));
        model.product("IFCMEMBER", placement, body)
    })
}

/// Two legs of `sqrt 2` m that meet at a right angle, the bend pointing to +y.
const RIGHT_ANGLE: [P3; 3] = [[0.0; 3], [1.0, 1.0, 0.0], [2.0, 0.0, 0.0]];

/// The tip of the mitre is `sqrt 2` radii above the bend. The ends reach
/// `1 / sqrt 2` radii past the ends of the line.
fn right_angle(radius: f64) -> (P3, P3) {
    let (end, tip) = (radius / 2.0_f64.sqrt(), radius * 2.0_f64.sqrt());
    ([-end, -end, -radius], [2.0 + end, 1.0 + tip, radius])
}

fn right_angled_bend() -> Case {
    pipe(
        "right-angled bend",
        &RIGHT_ANGLE,
        8.0_f64.sqrt(),
        (0.05, 0.0),
        right_angle(0.05),
        2.0_f64.sqrt(),
    )
}

fn right_angled_bend_of_a_hollow_pipe() -> Case {
    pipe(
        "right-angled bend, hollow",
        &RIGHT_ANGLE,
        8.0_f64.sqrt(),
        (0.05, 0.04),
        right_angle(0.05),
        2.0_f64.sqrt(),
    )
}

/// Two legs of 1 m that climb and fall 3 in 4: a turn of 74 degrees, half of
/// which has the cosine 0.8, so the tip is 1.25 radii above the bend.
fn blunt_bend() -> Case {
    const LINE: [P3; 3] = [[0.0; 3], [0.8, 0.6, 0.0], [1.6, 0.0, 0.0]];
    let r = 0.05;
    pipe(
        "bend of 74 degrees",
        &LINE,
        2.0,
        (r, 0.0),
        ([-0.6 * r, -0.8 * r, -r], [1.6 + 0.6 * r, 0.6 + 1.25 * r, r]),
        1.25,
    )
}

/// Along x, then y, then z, 1 m each: the bends do not lie in one plane.
fn bends_in_space() -> Case {
    const LINE: [P3; 4] = [[0.0; 3], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [1.0, 1.0, 1.0]];
    let r = 0.05;
    pipe(
        "bends in space",
        &LINE,
        3.0,
        (r, 0.0),
        ([0.0, -r, -r], [1.0 + r, 1.0 + r, 1.0]),
        2.0_f64.sqrt(),
    )
}

/// `IfcSweptDiskSolidPolygonal` along the right angle, `fillet` its last value.
fn polygonal(name: &str, expected: Expected, fillet: &'static str) -> Case {
    Case::new(name, Some(expected), move |model, placement| {
        let points = RIGHT_ANGLE.map(|p| model.point(p));
        let line = model.add(&format!("IFCPOLYLINE(({}))", refs(&points)));
        let body = model.add(&format!(
            "IFCSWEPTDISKSOLIDPOLYGONAL(#{line},0.05,$,$,$,{fillet})"
        ));
        model.product("IFCMEMBER", placement, body)
    })
}

/// "If omitted, no fillet is applied": the pipe with the mitre.
fn polygonal_without_a_fillet() -> Case {
    let tip = 2.0_f64.sqrt();
    let expected = mitred(2, 8.0_f64.sqrt(), (0.05, 0.0), right_angle(0.05), tip);
    polygonal("polygonal, no fillet", expected, "$")
}

/// The centre line is rounded with `f` = 0.3 m. That takes `f tan 45` off both
/// legs and puts a quarter circle in their place, its top `f (sqrt 2 - 1)`
/// below the corner. The centre of the disk is on the line, so volume and
/// surface are those of a straight pipe as long as the line (Pappus).
fn polygonal_with_a_fillet() -> Case {
    let (r, f) = (0.05, 0.3);
    let arc = f * PI / 2.0;
    let length = 8.0_f64.sqrt() - 2.0 * f + arc;
    let (full, around) = (PI * r * r, 2.0 * PI * r);
    let (low, mut high) = right_angle(r);
    high[1] = 1.0 - f * (2.0_f64.sqrt() - 1.0) + r;
    let loss = sector_loss();
    let expected = Expected {
        volume: full * length,
        area: around * length + 2.0 * full,
        bounds: (low, high),
        // Two legs and 6 steps of 15 degrees, and the two ends.
        min_triangles: 48 * (2 + 6) + 44,
        euler: 2,
        closure: Closure::Manifold,
        detail: Detail {
            corners: Vec::new(),
            facets: Facets {
                // Along the bend the steps leave out as much of the volume as
                // around the pipe, of the surface no more than that.
                volume: (full * loss * (length + arc), 0.0),
                area: (
                    around * (arc_loss() * length + loss * arc) + 2.0 * full * loss,
                    0.0,
                ),
                bounds: sagitta(f + r),
            },
            ..Detail::default()
        },
    };
    polygonal("polygonal with a fillet", expected, "0.3")
}

cases![
    right_angled_bend,
    right_angled_bend_of_a_hollow_pipe,
    blunt_bend,
    bends_in_space;
    // This solid is refused, so nothing is drawn.
    wrong_on_main:
    polygonal_without_a_fillet,
    polygonal_with_a_fillet,
];
