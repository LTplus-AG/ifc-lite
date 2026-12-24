// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The profiles that are no steel sections, each as a beam of 3 m.

use crate::openings::rectangle;
use crate::support::{cases, Case, Section, StepModel, P2};

const LENGTH: f64 = 3.0;

/// The one-record profile `record`, whose exact shape is `section`.
pub fn beam(name: &str, record: &'static str, section: Section) -> Case {
    beam_of(name, section, move |model| model.add(record))
}

/// The profile that `profile` writes, whose exact shape is `section`.
fn beam_of(
    name: &str,
    section: Section,
    profile: impl Fn(&mut StepModel) -> u32 + 'static,
) -> Case {
    let expected = section.extruded(LENGTH);
    Case::new(name, Some(expected), move |model, placement| {
        let profile = profile(model);
        let body = model.extruded(profile, [0.0, 0.0, 1.0], LENGTH);
        model.product("IFCBEAM", placement, body)
    })
}

/// A rectangle around the origin, its corners rounded with `r`.
fn centred(x: f64, y: f64, r: f64) -> Section {
    let corners = rectangle([-x / 2.0, -y / 2.0], [x / 2.0, y / 2.0]);
    let corners: Vec<_> = corners.iter().map(|p| [p[0], p[1], r]).collect();
    Section::rounded(&corners)
}

fn a_rectangle() -> Case {
    beam(
        "rectangle",
        "IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.3,0.5)",
        centred(0.3, 0.5, 0.0),
    )
}

fn a_rounded_rectangle() -> Case {
    beam(
        "rounded rectangle",
        "IFCROUNDEDRECTANGLEPROFILEDEF(.AREA.,$,$,0.3,0.5,0.05)",
        centred(0.3, 0.5, 0.05),
    )
}

/// 280 x 480 mm are left out of 300 x 500 mm.
fn a_hollow_rectangle() -> Case {
    beam(
        "hollow rectangle",
        "IFCRECTANGLEHOLLOWPROFILEDEF(.AREA.,$,$,0.3,0.5,0.01,$,$)",
        centred(0.3, 0.5, 0.0).without(centred(0.28, 0.48, 0.0)),
    )
}

/// The inner radius comes first in the record.
fn a_hollow_rectangle_with_radii() -> Case {
    beam(
        "hollow rectangle with radii",
        "IFCRECTANGLEHOLLOWPROFILEDEF(.AREA.,$,$,0.3,0.5,0.01,0.015,0.025)",
        centred(0.3, 0.5, 0.025).without(centred(0.28, 0.48, 0.015)),
    )
}

fn a_circle() -> Case {
    beam(
        "circle",
        "IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.2)",
        Section::circle(0.2),
    )
}

fn a_hollow_circle() -> Case {
    beam(
        "hollow circle",
        "IFCCIRCLEHOLLOWPROFILEDEF(.AREA.,$,$,0.2,0.02)",
        Section::circle(0.2).without(Section::circle(0.18)),
    )
}

fn an_ellipse() -> Case {
    beam(
        "ellipse",
        "IFCELLIPSEPROFILEDEF(.AREA.,$,$,0.25,0.2)",
        Section::ellipse(0.25, 0.2),
    )
}

/// 0.4 m below, 0.2 m above, 0.3 m high; the upper side starts 0.05 m to the
/// right of the lower one.
fn a_trapezium() -> Case {
    beam(
        "trapezium",
        "IFCTRAPEZIUMPROFILEDEF(.AREA.,$,$,0.4,0.2,0.3,0.05)",
        Section::polygon(&[[-0.2, -0.15], [0.2, -0.15], [0.05, 0.15], [-0.15, 0.15]]),
    )
}

/// 1 m along a slope of 4 in 3, 0.1 m thick: 0.05 m to either side of the
/// line, across it, is (-0.04, 0.03).
fn a_straight_centre_line() -> Case {
    let outline = [[0.04, -0.03], [0.64, 0.77], [0.56, 0.83], [-0.04, 0.03]];
    beam_of("centre line", Section::polygon(&outline), |model| {
        let from = model.add("IFCCARTESIANPOINT((0.0,0.0))");
        let to = model.add("IFCCARTESIANPOINT((0.6,0.8))");
        let line = model.add(&format!("IFCPOLYLINE((#{from},#{to}))"));
        model.add(&format!("IFCCENTERLINEPROFILEDEF(.AREA.,$,#{line},0.1)"))
    })
}

const L_OUTLINE: [P2; 6] = [
    [0.1, 0.1],
    [0.7, 0.1],
    [0.7, 0.3],
    [0.3, 0.3],
    [0.3, 0.5],
    [0.1, 0.5],
];

/// A square and a round hole in a plate of 1.0 x 0.6 m.
fn a_profile_with_two_voids() -> Case {
    let plate = rectangle([-0.5, -0.3], [0.5, 0.3]);
    let square = rectangle([-0.4, -0.1], [-0.2, 0.1]);
    let round = Section::circle(0.15);
    let section = Section::polygon(&plate)
        .without(Section::polygon(&square))
        .without(round);
    beam_of("profile with two voids", section, move |model| {
        let [outer, inner] = [&plate, &square].map(|outline| model.closed_line(outline));
        let at = model.add("IFCCARTESIANPOINT((0.0,0.0))");
        let position = model.add(&format!("IFCAXIS2PLACEMENT2D(#{at},$)"));
        let circle = model.add(&format!("IFCCIRCLE(#{position},0.15)"));
        model.add(&format!(
            "IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#{outer},(#{inner},#{circle}))"
        ))
    })
}

/// 1.0 x 0.4 m with a half circle at either end, drawn with arcs.
fn a_slot_drawn_with_arcs() -> Case {
    beam_of("slot drawn with arcs", centred(1.0, 0.4, 0.2), |model| {
        let points = model.add(
            "IFCCARTESIANPOINTLIST2D(((-0.3,-0.2),(0.3,-0.2),(0.5,0.0),(0.3,0.2),(-0.3,0.2),(-0.5,0.0)))",
        );
        let curve = model.add(&format!(
            "IFCINDEXEDPOLYCURVE(#{points},(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4)),\
             IFCLINEINDEX((4,5)),IFCARCINDEX((5,6,1))),$)"
        ));
        model.add(&format!("IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{curve})"))
    })
}

/// An L and, 0.3 m from it, a square.
fn a_composite_of_two() -> Case {
    let square = rectangle([1.0, 0.1], [1.2, 0.3]);
    let section = Section::polygon(&L_OUTLINE).and(Section::polygon(&square));
    beam_of("composite of two", section, move |model| {
        let (a, b) = (model.polygon(&L_OUTLINE), model.polygon(&square));
        model.add(&format!("IFCCOMPOSITEPROFILEDEF(.AREA.,$,(#{a},#{b}),$)"))
    })
}

/// The L, mirrored about the y axis. Read backwards it is counter-clockwise.
fn a_mirrored_profile() -> Case {
    let mut outline = L_OUTLINE.map(|[x, y]| [-x, y]);
    outline.reverse();
    beam_of("mirrored profile", Section::polygon(&outline), |model| {
        let parent = model.polygon(&L_OUTLINE);
        model.add(&format!("IFCMIRROREDPROFILEDEF(.AREA.,$,#{parent},*,$)"))
    })
}

/// The L, turned by 90 degrees, twice as long, half as wide and moved.
fn a_derived_profile() -> Case {
    let outline = L_OUTLINE.map(|[x, y]| [0.4 - 0.5 * y, -0.2 + 2.0 * x]);
    beam_of("derived profile", Section::polygon(&outline), |model| {
        let parent = model.polygon(&L_OUTLINE);
        let x = model.add("IFCDIRECTION((0.0,1.0))");
        let y = model.add("IFCDIRECTION((-1.0,0.0))");
        let at = model.add("IFCCARTESIANPOINT((0.4,-0.2))");
        let operator = model.add(&format!(
            "IFCCARTESIANTRANSFORMATIONOPERATOR2DNONUNIFORM(#{x},#{y},#{at},2.0,0.5)"
        ));
        model.add(&format!(
            "IFCDERIVEDPROFILEDEF(.AREA.,$,#{parent},#{operator},$)"
        ))
    })
}

cases![
    a_rectangle,
    a_rounded_rectangle,
    a_hollow_rectangle,
    a_hollow_rectangle_with_radii,
    a_circle,
    a_hollow_circle,
    a_profile_with_two_voids,
    a_slot_drawn_with_arcs,
    a_composite_of_two,
    a_mirrored_profile,
    a_derived_profile;
    // These profile types are refused, so nothing is drawn.
    wrong_on_main:
    an_ellipse,
    a_trapezium,
    a_straight_centre_line,
];
