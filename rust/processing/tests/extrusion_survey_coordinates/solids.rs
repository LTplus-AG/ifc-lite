// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

#[test]
fn a_wall_with_a_survey_position_keeps_its_size() {
    let mut cases = Cases::default();
    let (thick, thin) = (rect(0.0, 0.0, 5.0, 0.3), rect(0.0, 0.0, 5.0, 0.2));
    let slanted = turned(&thick, 0.5);
    let mut wall = |name: &str, ring: &[[f64; 2]], at: [f64; 3], unit: f64, volume: f64| {
        cases.wall(name, &model(20, &extrusion(20, ring, at, 3.0, unit), unit), ring, at, volume);
    };
    wall("Swiss grid, m", &thick, SWISS, 1.0, 4.5);
    wall("Swiss grid, mm", &thick, SWISS, 1000.0, 4.5);
    wall("Swiss grid, turned", &slanted, SWISS, 1.0, 4.5);
    wall("UTM, 0.3 m", &thick, UTM, 1.0, 4.5);
    wall("UTM, 0.3 m, mm", &thick, UTM, 1000.0, 4.5);
    wall("UTM, 0.2 m", &thin, UTM, 1.0, 3.0);
    for at in NEARER {
        wall(&format!("{} km", at[0] / 1000.0), &slanted, at, 1.0, 4.5);
    }
    cases.finish();
}

#[test]
fn a_wall_with_a_survey_profile_keeps_its_size() {
    let mut cases = Cases::default();
    let (thick, thin) = (rect(0.0, 0.0, 5.0, 0.3), rect(0.0, 0.0, 5.0, 0.2));
    let slanted = turned(&thick, 0.5);
    let mut wall = |name: &str, ring: &[[f64; 2]], at: [f64; 3], unit: f64, volume: f64| {
        let at = flat(at);
        cases.wall(name, &model(20, &extrusion(20, &moved(ring, at), [0.0; 3], 3.0, unit), unit), ring, at, volume);
        // The model itself is small here: no RTC offset is involved.
        let back = at.map(|v| -v);
        let text = model(20, &extrusion(20, &moved(ring, at), back, 3.0, unit), unit);
        cases.wall(&format!("{name}, Position back at the origin"), &text, ring, [0.0; 3], volume);
    };
    wall("Swiss grid, m", &thick, SWISS, 1.0, 4.5);
    wall("Swiss grid, mm", &thick, SWISS, 1000.0, 4.5);
    wall("Swiss grid, turned", &slanted, SWISS, 1.0, 4.5);
    wall("UTM, 0.3 m", &thick, UTM, 1.0, 4.5);
    wall("UTM, 0.2 m", &thin, UTM, 1.0, 3.0);
    for at in NEARER {
        wall(&format!("{} km", at[0] / 1000.0), &slanted, at, 1.0, 4.5);
    }
    cases.finish();
}

#[test]
fn a_tapered_extrusion_with_survey_coordinates_keeps_its_size() {
    let mut cases = Cases::default();
    // From 5 x 0.3 to 5 x 0.1 over 3 m: 3 * (1.5 + 1.0 + 0.5) / 3.
    let (start, end) = (rect(0.0, 0.0, 5.0, 0.3), rect(0.0, 0.0, 5.0, 0.1));
    for (grid, at) in [("Swiss grid", SWISS), ("UTM", UTM)] {
        for in_position in [true, false] {
            let (position, by) = if in_position { (at, [0.0; 3]) } else { ([0.0, 0.0, at[2]], at) };
            let records = format!("#20=IFCEXTRUDEDAREASOLIDTAPERED(#23,#21,#7,3.,#{EXTRA});\n")
                + &placement(21, position, 1.0)
                + &profile(23, &moved(&start, by), 1.0)
                + &profile(EXTRA, &moved(&end, by), 1.0);
            let name = format!("{grid}, by {}", if in_position { "Position" } else { "profile" });
            cases.wall(&name, &model(20, &records, 1.0), &start, at, 3.0);
        }
    }
    cases.finish();
}

#[test]
fn curved_solids_with_survey_coordinates_keep_their_size() {
    let mut cases = Cases::default();
    // A 0.3 x 0.3 bar, 2 m from the axis, a quarter turn about y.
    let ring = rect(2.0, 0.0, 0.3, 0.3);
    let revolved = |position: [f64; 3], drawn: [f64; 3]| {
        format!("#20=IFCREVOLVEDAREASOLID(#23,#21,#{EXTRA},1.5707963267948966);\n")
            + &format!("#{EXTRA}=IFCAXIS1PLACEMENT(#501,#502);\n#501=IFCCARTESIANPOINT(({}));\n#502=IFCDIRECTION((0.,1.,0.));\n", list(&drawn))
            + &placement(21, position, 1.0)
            + &profile(23, &moved(&ring, drawn), 1.0)
    };
    let disk = |at: [f64; 3]| {
        let points: [[f64; 3]; 3] = [[0.0, 0.0, 0.0], [3.0, 0.0, 0.0], [3.0, 2.0, 1.0]];
        points.iter().enumerate().fold(
            "#20=IFCSWEPTDISKSOLID(#21,0.05,$,$,$);\n#21=IFCPOLYLINE((#22,#23,#24));\n".to_string(),
            |text, (k, p)| {
                let p: [f64; 3] = std::array::from_fn(|c| p[c] + at[c]);
                text + &format!("#{}=IFCCARTESIANPOINT(({}));\n", 22 + k, list(&p))
            },
        )
    };
    let quarter = std::f64::consts::FRAC_PI_2;
    for (grid, at) in [("Swiss grid", SWISS), ("UTM", UTM)] {
        cases.same_as_near(&format!("{grid}, revolved, by Position"), |at| revolved(at, [0.0; 3]), at, 0.09 * 2.15 * quarter);
        cases.same_as_near(&format!("{grid}, revolved, by profile"), |at| revolved([0.0; 3], at), flat(at), 0.09 * 2.15 * quarter);
        let length = 3.0 + 5.0_f64.sqrt();
        cases.same_as_near(&format!("{grid}, swept disk"), disk, at, 0.0025 * std::f64::consts::PI * length);
        let sphere = |at: [f64; 3]| format!("#20=IFCSPHERE(#21,1.);\n{}", placement(21, at, 1.0));
        cases.same_as_near(&format!("{grid}, sphere"), sphere, at, 4.0 / 3.0 * std::f64::consts::PI);
    }
    cases.finish();
}

#[test]
fn a_mapped_wall_with_a_survey_position_keeps_its_size() {
    let mut cases = Cases::default();
    let ring = rect(0.0, 0.0, 5.0, 0.3);
    for (grid, at) in [("Swiss grid", SWISS), ("UTM", UTM)] {
        for angle in [0.0, 0.5] {
            let (s, c) = f64::sin_cos(angle);
            let records = format!(
                "#{EXTRA}=IFCMAPPEDITEM(#501,#504);\n#501=IFCREPRESENTATIONMAP(#5,#502);\n\
                 #502=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#20));\n\
                 #504=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#505,#506,#6,1.,#7);\n\
                 #505=IFCDIRECTION(({}));\n#506=IFCDIRECTION(({}));\n",
                list(&[c, s, 0.0]), list(&[-s, c, 0.0]),
            ) + &extrusion(20, &ring, at, 3.0, 1.0);
            // The operator turns the wall about the origin, 2,860 km away.
            let world = turned(&moved(&ring, at), angle);
            let text = model(EXTRA, &records, 1.0);
            cases.wall(&format!("{grid}, turned by {angle}"), &text, &world, [0.0, 0.0, at[2]], 4.5);
        }
    }
    cases.finish();
}

/// In a unit longer than a metre a survey coordinate is a small number:
/// 2,600 km, 3,355 miles. The f32 grid there is as coarse as it is in metres.
#[test]
fn a_survey_wall_in_a_large_unit_keeps_its_size() {
    let mut cases = Cases::default();
    let ring = rect(0.0, 0.0, 5.0, 0.3);
    for (name, unit) in [("km", KILOMETRE), ("miles", MILE)] {
        cases.wall(&format!("{name}, near the origin"), &model(20, &extrusion(20, &ring, [0.0; 3], 3.0, unit), unit), &ring, [0.0; 3], 4.5);
        for (grid, at) in [("Swiss grid", SWISS), ("UTM", UTM)] {
            let text = model(20, &extrusion(20, &ring, at, 3.0, unit), unit);
            cases.wall(&format!("{grid}, {name}, by Position"), &text, &ring, at, 4.5);
            let at = flat(at);
            let text = model(20, &extrusion(20, &moved(&ring, at), [0.0; 3], 3.0, unit), unit);
            cases.wall(&format!("{grid}, {name}, by profile"), &text, &ring, at, 4.5);
            let text = model(20, &extrusion(20, &moved(&ring, at), at.map(|v| -v), 3.0, unit), unit);
            cases.wall(&format!("{grid}, {name}, by profile, Position back at the origin"), &text, &ring, [0.0; 3], 4.5);
        }
    }
    cases.finish();
}

/// The control: near the origin nothing of the above applies.
#[test]
fn walls_near_the_origin_are_measured_exactly() {
    let mut cases = Cases::default();
    let ring = rect(0.0, 0.0, 5.0, 0.3);
    cases.wall("m", &model(20, &extrusion(20, &ring, [0.0; 3], 3.0, 1.0), 1.0), &ring, [0.0; 3], 4.5);
    cases.wall("mm", &model(20, &extrusion(20, &ring, [0.0; 3], 3.0, 1000.0), 1000.0), &ring, [0.0; 3], 4.5);
    let cut = extrusion(20, &ring, [0.0; 3], 3.0, 1.0) + &window(EXTRA, true, [0.0; 3]);
    cases.wall("with a window", &model(20, &cut, 1.0), &ring, [0.0; 3], 4.2);
    let site = [120.0, -80.0, 400.0];
    cases.wall("with a window, on a moved site", &on_site(&model(20, &cut, 1.0), site, 0.0), &ring, site, 4.2);
    cases.finish();
}

/// A 2 km deck drawn from the origin has its profile centre beyond 1 km. That
/// is an ordinary model: neither its frame nor a vertex may move.
#[test]
fn a_long_deck_keeps_the_frame_of_its_model() {
    let deck = "#20=IFCEXTRUDEDAREASOLID(#23,$,#7,1.);\n#23=IFCRECTANGLEPROFILEDEF(.AREA.,$,#24,2025.,28.);\n\
                #24=IFCAXIS2PLACEMENT2D(#25,$);\n#25=IFCCARTESIANPOINT((1012.5,0.));\n";
    let text = model(20, deck, 1.0);
    assert_eq!(run(&text, false).expect("the deck").rtc, [0.0; 3]);
    let mut cases = Cases::default();
    cases.check("deck", &text, 2025.0 * 28.0, [0.0, -14.0, 0.0], [2025.0, 14.0, 1.0]);
    cases.finish();
}
