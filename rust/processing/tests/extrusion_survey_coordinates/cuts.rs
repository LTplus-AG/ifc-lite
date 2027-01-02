// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

#[test]
fn a_window_in_a_survey_wall_is_cut_where_it_is_drawn() {
    let mut cases = Cases::default();
    let ring = rect(0.0, 0.0, 5.0, 0.3);
    for (grid, at) in [("Swiss grid", SWISS), ("UTM", UTM)] {
        for wall_in_position in [true, false] {
            for window_in_position in [true, false] {
                let wall = if wall_in_position {
                    extrusion(20, &ring, at, 3.0, 1.0)
                } else {
                    extrusion(20, &moved(&ring, at), [0.0, 0.0, at[2]], 3.0, 1.0)
                };
                let text = model(20, &(wall + &window(EXTRA, window_in_position, at)), 1.0);
                let how = |position| if position { "Position" } else { "profile" };
                let name = format!("{grid}, wall by {}, window by {}", how(wall_in_position), how(window_in_position));
                cases.wall(&name, &text, &ring, at, 4.2);
                cases.window_corners(&name, &text, 0.3, |p| std::array::from_fn(|k| at[k] + p[k]));
            }
        }
    }
    cases.finish();
}

#[test]
fn a_boolean_of_survey_solids_keeps_its_size() {
    let mut cases = Cases::default();
    let ring = rect(0.0, 0.0, 5.0, 0.3);
    for (grid, at) in [("Swiss grid", SWISS), ("UTM", UTM)] {
        for in_position in [true, false] {
            let how = if in_position { "Position" } else { "profile" };
            let (position, by) = if in_position { (at, [0.0; 3]) } else { ([0.0, 0.0, at[2]], at) };
            let wall = extrusion(20, &moved(&ring, by), position, 3.0, 1.0);

            let clipped = format!(
                "#{EXTRA}=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#20,#501);\n\
                 #501=IFCHALFSPACESOLID(#502,.F.);\n#502=IFCPLANE(#503);\n"
            ) + &placement(503, [at[0], at[1], at[2] + 2.0], 1.0) + &wall;
            let max = [at[0] + 5.0, at[1] + 0.3, at[2] + 2.0];
            cases.check(&format!("{grid}, clipped at 2 m, by {how}"), &model(EXTRA, &clipped, 1.0), 3.0, at, max);

            let block = extrusion(600, &moved(&rect(2.0, -1.0, 1.0, 2.0), by), [position[0], position[1], at[2] + 1.0], 1.0, 1.0);
            let holed = format!("#{EXTRA}=IFCBOOLEANRESULT(.DIFFERENCE.,#20,#600);\n") + &wall + &block;
            cases.wall(&format!("{grid}, minus a block, by {how}"), &model(EXTRA, &holed, 1.0), &ring, at, 4.2);
        }
    }
    cases.finish();
}

/// An opening through the whole depth is cut out of the profile, before the
/// extrusion, unless it and its host are both rectangles. The slab's own corners lie on the f32 grid, the shaft's do not.
#[test]
fn a_shaft_through_a_survey_slab_is_cut_where_it_is_drawn() {
    let mut cases = Cases::default();
    let (ring, shaft) = (rect(0.0, 0.0, 5.0, 4.0), vec![[2.1, 1.3], [3.1, 1.3], [2.1, 2.3]]);
    for (grid, at) in [("Swiss grid", SWISS), ("UTM", UTM), ("20 km", NEARER[0]), ("100 km", NEARER[1])] {
        for in_position in [true, false] {
            let (position, by) = if in_position { (at, [0.0; 3]) } else { ([0.0, 0.0, at[2]], at) };
            let through = [position[0], position[1], at[2] - 1.0];
            let records = extrusion(20, &moved(&ring, by), position, 3.0, 1.0)
                + &opening(EXTRA, &extrusion(EXTRA + 10, &moved(&shaft, by), through, 5.0, 1.0));
            let name = format!("{grid}, by {}", if in_position { "Position" } else { "profile" });
            let text = model(20, &records, 1.0);
            cases.wall(&name, &text, &ring, at, 58.5);
            let corners: Ring = moved(&shaft, at);
            for per_element in [false, true] {
                let vertices = run(&text, per_element).map(|m| m.vertices).unwrap_or_default();
                let missing = corners.iter().filter(|c| !vertices.iter().any(|v| (0..2).all(|k| (v[k] - c[k]).abs() < TOLERANCE))).count();
                if missing > 0 {
                    cases.0.push(format!("{name}, per-element {per_element}: {missing} corners of the shaft are not where it is drawn"));
                }
            }
        }
    }
    cases.finish();
}

/// The records of `#id`: `first` cut off above 2 m, between `from` and `to`
/// along the wall.
fn notched(id: u32, first: u32, [from, to]: [f64; 2], at: [f64; 3], in_position: bool) -> String {
    let ring = rect(from, -1.0, to - from, 2.0);
    let (origin, by) = if in_position { (at, [0.0; 3]) } else { ([0.0; 3], at) };
    format!(
        "#{id}=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#{first},#{});\n\
         #{}=IFCPOLYGONALBOUNDEDHALFSPACE(#{},.F.,#{},#{});\n#{}=IFCPLANE(#{});\n",
        id + 1, id + 1, id + 2, id + 5, id + 11, id + 2, id + 3,
    ) + &placement(id + 3, [at[0], at[1], at[2] + 2.0], 1.0)
        + &placement(id + 5, origin, 1.0)
        + &profile(id + 10, &moved(&ring, by), 1.0)
}

/// The boundary of the half-space moves with the wall and the plane. One is cut
/// by itself, several are cut as a group.
#[test]
fn a_survey_wall_with_notches_keeps_its_size() {
    let mut cases = Cases::default();
    let ring = rect(0.0, 0.0, 5.0, 0.3);
    for (grid, at) in [("Swiss grid", SWISS), ("UTM", UTM)] {
        for in_position in [true, false] {
            let name = format!("{grid}, boundary by {}", if in_position { "Position" } else { "its points" });
            let wall = extrusion(20, &ring, at, 3.0, 1.0);
            let one = wall + &notched(EXTRA, 20, [-1.0, 2.0], at, in_position);
            cases.wall(&format!("{name}, one notch"), &model(EXTRA, &one, 1.0), &ring, at, 3.9);
            let two = one + &notched(600, EXTRA, [3.0, 6.0], at, in_position);
            cases.wall(&format!("{name}, two notches"), &model(600, &two, 1.0), &ring, at, 3.3);
        }
    }
    cases.finish();
}

/// A hollow block takes out its shell and leaves what lies in its void.
#[test]
fn a_survey_wall_minus_a_hollow_block_keeps_its_size() {
    let mut cases = Cases::default();
    let ring = rect(0.0, 0.0, 5.0, 0.3);
    for (grid, at) in [("Swiss grid", SWISS), ("UTM", UTM)] {
        let up = |z: f64| [at[0], at[1], at[2] + z];
        let block = brep(600, &rect(2.0, -1.0, 1.0, 2.0), up(1.0), 1.0)
            .replace("IFCFACETEDBREP(#601)", "IFCFACETEDBREPWITHVOIDS(#601,(#701))");
        let holed = format!("#{EXTRA}=IFCBOOLEANRESULT(.DIFFERENCE.,#20,#600);\n")
            + &extrusion(20, &ring, at, 3.0, 1.0)
            + &block
            + &brep(700, &rect(2.25, -0.5, 0.5, 1.25), up(1.25), 0.5);
        cases.wall(grid, &model(EXTRA, &holed, 1.0), &ring, at, 4.5 - 0.3 + 0.3 * 0.25);
    }
    cases.finish();
}

/// #14461. Project onto XZ to ask whether a line parallel to the bore hits
/// any part of the wall. A cap even a fraction of a millimetre thick blocks it.
fn wall_blocks(wall: &Measured, x: f64, z: f64) -> bool {
    wall.vertices.chunks_exact(3).any(|t| {
        let edge = |a: &[f64; 3], b: &[f64; 3]| (a[0] - x) * (b[2] - z) - (a[2] - z) * (b[0] - x);
        let sides = [edge(&t[0], &t[1]), edge(&t[1], &t[2]), edge(&t[2], &t[0])];
        sides.iter().sum::<f64>().abs() > 1e-12
            && (sides.iter().all(|s| *s >= 0.0) || sides.iter().all(|s| *s <= 0.0))
    })
}

#[test]
fn flush_round_opening_across_the_survey_threshold_stays_open() {
    let mut failures = Vec::new();
    for unit in [1.0, 1000.0] {
        // The first wall point is below 10 km, the bore centre above it.
        // Both caps coincide exactly with their respective wall faces.
        let wall = extrusion(20, &rect(9995.0, 9990.1, 10.0, 0.3), [0.0; 3], 3.0, unit);
        let bore = format!(
            "#510=IFCEXTRUDEDAREASOLID(#511,#512,#7,{});\n\
             #511=IFCCIRCLEPROFILEDEF(.AREA.,$,#516,{});\n\
             #512=IFCAXIS2PLACEMENT3D(#513,#514,#515);\n\
             #513=IFCCARTESIANPOINT(({}));\n\
             #514=IFCDIRECTION((0.,1.,0.));\n#515=IFCDIRECTION((1.,0.,0.));\n\
             #516=IFCAXIS2PLACEMENT2D(#517,$);\n#517=IFCCARTESIANPOINT((0.,0.));\n",
            list(&[0.3 * unit]), list(&[0.5 * unit]), list(&[10001.0 * unit, 9990.1 * unit, 1.5 * unit]),
        );
        let records = wall + &opening(EXTRA, &bore);
        // Other products put the model offset beside the opening. Its faces
        // then have sub-millimetre precision in the frame used for the cut.
        let mut neighbours = placement(801, [10001.0, 9990.0, 0.0], unit)
            + "#800=IFCLOCALPLACEMENT($,#801);\n#803=IFCPRODUCTDEFINITIONSHAPE($,$,(#804));\n\
               #804=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#810));\n"
            + &extrusion(810, &rect(0.0, 0.0, 1.0, 1.0), [0.0; 3], 1.0, unit);
        for i in 1..=3 {
            neighbours += &format!("#70{i}=IFCBUILDINGELEMENTPROXY('0Proxy000000000000000{i}',$,'N',$,$,#800,#803,$,$);\n");
        }
        let text = model(20, &(records + &neighbours), unit);
        for local in [false, true] {
            let mesh = run(&text, local).expect("wall triangles");
            assert!((mesh.rtc[0] - 10001.0).abs() < 0.01, "expected a nearby RTC, got {:?}", mesh.rtc);
            assert!(wall_blocks(&mesh, 10002.0, 1.5), "solid wall beside the hole");
            for (x, z) in [(10001.0, 1.5), (10001.2, 1.7), (10000.8, 1.3)] {
                if wall_blocks(&mesh, x, z) {
                    failures.push((unit, local, x, z));
                }
            }
        }
    }
    assert!(failures.is_empty(), "blocked bores (units/m, local, x, z): {failures:?}");
}
