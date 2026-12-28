// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14579: a grid axis was drawn as the straight line between the ends of its
//! curve, and only from an `IfcPolyline` or an `IfcIndexedPolyCurve`. An arc
//! became its chord, a bent axis lost its bends, and an axis on a trimmed or
//! composite curve was missing.
//!
//! The grid of the fixture is turned 90 degrees and placed at (1 m, 2 m), in a
//! millimetre file: grid-local (x, y) is the plan pair (1 - y, -2 - x) in metres.

use ifc_lite_processing::{extract_symbolic_data, SymbolicData};

const GRID: &str = include_str!("fixtures/issue_14108_indexed_grid.ifc");
const AXIS_A: u32 = 52;

fn grid(axis_curve: &str) -> SymbolicData {
    let content = GRID.replace("#51=IFCINDEXEDPOLYCURVE(#50,$,.F.);", axis_curve);
    assert_ne!(content, GRID, "the fixture still holds axis A");
    extract_symbolic_data(&content).expect("symbolic extraction must complete")
}

/// Axis A's polyline in grid-local metres.
fn course(data: &SymbolicData) -> Option<Vec<[f64; 2]>> {
    let mut lines = data.polylines.iter().filter(|p| p.express_id == AXIS_A);
    let line = lines.next()?;
    assert!(lines.next().is_none(), "one polyline per axis");
    Some(
        line.points
            .chunks_exact(2)
            .map(|p| [-2. - f64::from(p[1]), 1. - f64::from(p[0])])
            .collect(),
    )
}

/// Where the bubbles of axis A stand, in grid-local metres.
fn bubbles(data: &SymbolicData) -> Vec<[f64; 2]> {
    data.texts
        .iter()
        .filter(|t| t.express_id == AXIS_A && t.content == "A")
        .map(|t| [-2. - f64::from(t.y), 1. - f64::from(t.x)])
        .collect()
}

fn near(a: [f64; 2], b: [f64; 2]) -> bool {
    (a[0] - b[0]).hypot(a[1] - b[1]) < 1e-3
}

/// The course runs from `from` over `over` to `to` on a circle, close enough
/// that no chord stands more than a centimetre off it.
fn assert_arc(
    name: &str,
    course: &[[f64; 2]],
    centre: [f64; 2],
    radius: f64,
    [from, over, to]: [[f64; 2]; 3],
) {
    let off = |p: [f64; 2]| ((p[0] - centre[0]).hypot(p[1] - centre[1]) - radius).abs();
    assert!(
        near(course[0], from),
        "{name}: starts at {:?}, not {from:?}",
        course[0]
    );
    assert!(
        near(*course.last().unwrap(), to),
        "{name}: ends at {:?}, not {to:?}",
        course.last()
    );
    for p in course {
        assert!(off(*p) < 1e-3, "{name}: {p:?} is off the circle");
    }
    for pair in course.windows(2) {
        let middle = [
            (pair[0][0] + pair[1][0]) / 2.,
            (pair[0][1] + pair[1][1]) / 2.,
        ];
        assert!(
            off(middle) < 1e-2,
            "{name}: a chord leaves the arc by {} m",
            off(middle)
        );
    }
    let closest = course
        .iter()
        .map(|p| (p[0] - over[0]).hypot(p[1] - over[1]))
        .fold(f64::INFINITY, f64::min);
    assert!(
        closest < 0.5,
        "{name}: the arc must pass {over:?}, it stays {closest} m away"
    );
}

const HALF_CIRCLE: [[f64; 2]; 3] = [[0., 0.], [5., 5.], [10., 0.]];

/// `#51` as a trimmed circle of radius 5 m about grid-local (5, 0).
fn trimmed_circle(trims: &str) -> String {
    format!(
        "#51=IFCTRIMMEDCURVE(#200,{trims});\n#200=IFCCIRCLE(#201,5000.);\n\
         #201=IFCAXIS2PLACEMENT2D(#202,$);\n#202=IFCCARTESIANPOINT((5000.,0.));\n\
         #203=IFCCARTESIANPOINT((0.,0.));\n#204=IFCCARTESIANPOINT((10000.,0.));"
    )
}

#[test]
fn an_arc_axis_follows_its_arc() {
    let indexed = "#51=IFCINDEXEDPOLYCURVE(#250,(IFCARCINDEX((1,2,3))),.F.);\n\
                   #250=IFCCARTESIANPOINTLIST2D(((0.,0.),(5000.,5000.),(10000.,0.)));";
    let by_points = trimmed_circle("(#203),(#204),.F.,.CARTESIAN.");
    let by_angles = trimmed_circle(
        "(IFCPARAMETERVALUE(3.141592653589793)),(IFCPARAMETERVALUE(0.)),.F.,.PARAMETER.",
    );
    for (name, curve) in [
        ("indexed", indexed),
        ("trimmed by points", &by_points),
        ("trimmed by angles", &by_angles),
    ] {
        let data = grid(curve);
        let course = course(&data).unwrap_or_else(|| panic!("{name}: the axis is drawn"));
        assert_arc(name, &course, [5., 0.], 5., HALF_CIRCLE);

        // The half circle meets its ends square to the chord, so its bubbles
        // stand below them, not beside them.
        let at = bubbles(&data);
        assert_eq!(at.len(), 2, "{name}");
        for (bubble, x) in at.iter().zip([0., 10.]) {
            assert!(
                (bubble[0] - x).abs() < 0.1 && (bubble[1] + 1.2).abs() < 0.01,
                "{name}: bubble at {bubble:?}"
            );
        }
        let ends = data
            .grid_axes
            .iter()
            .find(|a| a.express_id == AXIS_A)
            .expect("the axis is listed")
            .endpoints;
        let line = data
            .polylines
            .iter()
            .find(|p| p.express_id == AXIS_A)
            .unwrap();
        assert_eq!(ends[..2], line.points[..2], "{name}");
        assert_eq!(ends[2..], line.points[line.points.len() - 2..], "{name}");
    }
}

#[test]
fn trim_angles_are_read_in_the_plane_angle_unit_of_the_file() {
    let curve = trimmed_circle("(IFCPARAMETERVALUE(180.)),(IFCPARAMETERVALUE(0.)),.F.,.PARAMETER.");
    let degrees = "#20=IFCUNITASSIGNMENT((#21,#210));\n#210=IFCCONVERSIONBASEDUNIT(#211,.PLANEANGLEUNIT.,'DEGREE',#212);\n\
                   #211=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);\n#212=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.017453292519943295),#213);\n\
                   #213=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);";
    let content = GRID
        .replace("#51=IFCINDEXEDPOLYCURVE(#50,$,.F.);", &curve)
        .replace("#20=IFCUNITASSIGNMENT((#21));", degrees);
    let data = extract_symbolic_data(&content).expect("symbolic extraction must complete");
    assert_arc(
        "degrees",
        &course(&data).expect("the axis is drawn"),
        [5., 0.],
        5.,
        HALF_CIRCLE,
    );
}

#[test]
fn an_axis_of_several_segments_keeps_its_bends() {
    let bent = [[0., 0.], [4., 0.], [4., 3.], [10., 3.]];
    let points = "#220=IFCCARTESIANPOINT((0.,0.));\n#221=IFCCARTESIANPOINT((4000.,0.));\n\
                  #222=IFCCARTESIANPOINT((4000.,3000.));\n#223=IFCCARTESIANPOINT((10000.,3000.));";
    let list = "#224=IFCCARTESIANPOINTLIST2D(((0.,0.),(4000.,0.),(4000.,3000.),(10000.,3000.)));";
    // The composite runs its second part backwards and starts on a trimmed line.
    let composite = "#51=IFCCOMPOSITECURVE((#230,#231),.F.);\n\
        #230=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#232);\n#231=IFCCOMPOSITECURVESEGMENT(.DISCONTINUOUS.,.F.,#236);\n\
        #232=IFCTRIMMEDCURVE(#233,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(4000.)),.T.,.PARAMETER.);\n\
        #233=IFCLINE(#220,#234);\n#234=IFCVECTOR(#235,1.);\n#235=IFCDIRECTION((1.,0.));\n#236=IFCPOLYLINE((#223,#222,#221));";
    for (name, curve) in [
        ("polyline", "#51=IFCPOLYLINE((#220,#221,#222,#223));"),
        ("point list", "#51=IFCINDEXEDPOLYCURVE(#224,$,.F.);"),
        (
            "line segments",
            "#51=IFCINDEXEDPOLYCURVE(#224,(IFCLINEINDEX((1,2,3)),IFCLINEINDEX((3,4))),.F.);",
        ),
        ("composite", composite),
    ] {
        let data = grid(&format!("{curve}\n{points}\n{list}"));
        let course = course(&data).unwrap_or_else(|| panic!("{name}: the axis is drawn"));
        assert_eq!(course.len(), bent.len(), "{name}: {course:?}");
        for (got, want) in course.iter().zip(bent) {
            assert!(near(*got, want), "{name}: {got:?} must be {want:?}");
        }
        let at = bubbles(&data);
        assert!(
            near(at[0], [-1.2, 0.]) && near(at[1], [11.2, 3.]),
            "{name}: bubbles at {at:?}"
        );
    }
}

#[test]
fn a_circle_axis_closes_and_has_one_bubble() {
    let data = grid(
        "#51=IFCCIRCLE(#201,5000.);\n#201=IFCAXIS2PLACEMENT2D(#202,$);\n#202=IFCCARTESIANPOINT((5000.,0.));",
    );
    let course = course(&data).expect("the axis is drawn");
    assert_arc(
        "circle",
        &course,
        [5., 0.],
        5.,
        [[10., 0.], [0., 0.], [10., 0.]],
    );
    assert_eq!(bubbles(&data).len(), 1);
}

#[test]
fn a_straight_axis_is_still_its_two_points() {
    let data = extract_symbolic_data(GRID).expect("symbolic extraction must complete");
    assert_eq!(course(&data).unwrap().len(), 2);
}

#[test]
fn a_curve_that_cannot_be_followed_draws_no_axis() {
    let line = "#240=IFCLINE(#241,#242);\n#241=IFCCARTESIANPOINT((0.,0.));\n#242=IFCVECTOR(#243,1000.);\n#243=IFCDIRECTION((1.,0.));";
    for (name, curve) in [
        ("an endless line", format!("#51=IFCLINE(#241,#242);\n{line}")),
        ("a trim that is not there", format!("#51=IFCTRIMMEDCURVE(#240,(IFCPARAMETERVALUE(0.)),(),.T.,.PARAMETER.);\n{line}")),
        // The sampler would draw these along +X and with a radius of one unit.
        ("a direction that is not there", format!("#51=IFCTRIMMEDCURVE(#240,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(5.)),.T.,.PARAMETER.);\n{}", line.replace("#243,1000.", "#299,1000."))),
        ("a radius that is not there", trimmed_circle("(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(1.)),.T.,.PARAMETER.").replace("5000.);", "$);")),
        ("a semi-axis that is not there", trimmed_circle("(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(1.)),.T.,.PARAMETER.").replace("IFCCIRCLE(#201,5000.)", "IFCELLIPSE(#201,5000.,$)")),
        ("a segment past the point list", "#51=IFCINDEXEDPOLYCURVE(#50,(IFCLINEINDEX((1,2)),IFCLINEINDEX((2,3))),.F.);".into()),
        ("an unreadable point in the middle", "#51=IFCPOLYLINE((#59,#249,#60));\n#249=IFCDIRECTION((1.,0.));".into()),
        ("a curve that contains itself", "#51=IFCCOMPOSITECURVE((#244),.F.);\n#244=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#51);".into()),
        (
            "a curve the reader does not know",
            "#51=IFCBSPLINECURVEWITHKNOTS(1,(#59,#60),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.);".into(),
        ),
    ] {
        let data = grid(&curve);
        assert!(course(&data).is_none(), "{name}");
        assert_eq!(data.grid_axes.len(), 3, "{name}: its neighbours stay");
    }
}

/// Axis A as a composite of `(0,0) → (4,0)` and a second line between the points
/// `from` and `to`, in the direction `sense` gives it.
fn two_parts(from: &str, to: &str, sense: &str) -> String {
    format!(
        "#51=IFCCOMPOSITECURVE((#230,#231),.F.);\n#230=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#232);\n\
         #231=IFCCOMPOSITECURVESEGMENT(.DISCONTINUOUS.,{sense},#233);\n\
         #232=IFCPOLYLINE((#220,#221));\n#233=IFCPOLYLINE((#222,#223));\n\
         #220=IFCCARTESIANPOINT((0.,0.));\n#221=IFCCARTESIANPOINT((4000.,0.));\n\
         #222=IFCCARTESIANPOINT(({from}));\n#223=IFCCARTESIANPOINT(({to}));"
    )
}

#[test]
fn an_axis_whose_parts_do_not_meet_is_not_drawn() {
    let indexed = |second: &str, rows: &str| {
        format!(
            "#51=IFCINDEXEDPOLYCURVE(#224,(IFCLINEINDEX((1,2)),IFCLINEINDEX({second})),.F.);\n\
             #224=IFCCARTESIANPOINTLIST2D(((0.,0.),(4000.,0.),{rows}));"
        )
    };
    // The file is in millimetres.
    for (name, curve, drawn) in [
        ("parts that meet", two_parts("4000.,0.", "4000.,3000.", ".T."), true),
        ("the second backwards", two_parts("4000.,3000.", "4000.,0.", ".F."), true),
        ("half a millimetre", two_parts("4000.5,0.", "4000.,3000.", ".T."), true),
        ("a gap", two_parts("9000.,5000.", "9000.,9000.", ".T."), false),
        ("a gap of two millimetres", two_parts("4002.,0.", "4002.,3000.", ".T."), false),
        ("the wrong end first", two_parts("4000.,0.", "4000.,3000.", ".F."), false),
        ("indices that meet", indexed("(2,3)", "(4000.,3000.)"), true),
        ("a point listed twice", indexed("(3,4)", "(4000.,0.),(4000.,3000.)"), true),
        ("indices that do not meet", indexed("(3,4)", "(9000.,5000.),(9000.,9000.)"), false),
    ] {
        let data = grid(&curve);
        let course = course(&data);
        assert_eq!(course.is_some(), drawn, "{name}: {course:?}");
        if let Some(course) = course {
            let want = [[0., 0.], [4., 0.], [4., 3.]];
            let near = |(a, b): (&[f64; 2], [f64; 2])| (a[0] - b[0]).hypot(a[1] - b[1]) < 1e-3;
            let [first, .., last] = course.as_slice() else { panic!("{name}: {course:?}") };
            assert!(near((first, want[0])) && near((last, want[2])), "{name}: {course:?}");
        }
        assert_eq!(data.grid_axes.len(), if drawn { 4 } else { 3 }, "{name}: its neighbours stay");
    }
}

#[test]
fn an_arc_and_a_line_a_rounded_angle_apart_still_meet() {
    // A quarter of a 5 m circle that ends 0.2 mm past the start of the line.
    let data = grid(
        "#51=IFCCOMPOSITECURVE((#230,#231),.F.);\n#230=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#232);\n\
         #231=IFCCOMPOSITECURVESEGMENT(.DISCONTINUOUS.,.T.,#233);\n\
         #232=IFCTRIMMEDCURVE(#234,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(1.57084)),.T.,.PARAMETER.);\n\
         #233=IFCPOLYLINE((#220,#221));\n#234=IFCCIRCLE(#235,5000.);\n#235=IFCAXIS2PLACEMENT2D(#222,$);\n\
         #220=IFCCARTESIANPOINT((0.,5000.));\n#221=IFCCARTESIANPOINT((-4000.,5000.));\n#222=IFCCARTESIANPOINT((0.,0.));",
    );
    let course = course(&data).expect("the axis is drawn");
    let (first, last) = (course[0], course[course.len() - 1]);
    assert!(near(first, [5., 0.]) && near(last, [-4., 5.]), "{course:?}");
    assert!(course.len() > 8, "the arc stays an arc: {course:?}");
}

#[test]
fn the_precision_a_file_states_does_not_move_the_gap() {
    for (at, drawn) in [("4000.5", true), ("4002.", false)] {
        let curve = two_parts(&format!("{at},0."), &format!("{at},3000."), ".T.");
        let content = GRID.replace("#51=IFCINDEXEDPOLYCURVE(#50,$,.F.);", &curve);
        for precision in ["1.E-05", "5000.", "$"] {
            let content = content.replace("3,1.E-05,", &format!("3,{precision},"));
            assert!(content.contains(&format!("3,{precision},")), "the fixture still states one");
            let data = extract_symbolic_data(&content).expect("symbolic extraction must complete");
            assert_eq!(course(&data).is_some(), drawn, "{at} mm at {precision}");
        }
    }
}

/// `count` half circles in a row, which list few points and are drawn with many.
fn waves(count: usize) -> String {
    let rows: Vec<String> = (0..=2 * count)
        .map(|i| format!("({}.,{}.)", i * 50, if i % 2 == 1 { 50 } else { 0 }))
        .collect();
    let arcs: Vec<String> = (0..count)
        .map(|i| format!("IFCARCINDEX(({},{},{}))", 2 * i + 1, 2 * i + 2, 2 * i + 3))
        .collect();
    format!(
        "#51=IFCINDEXEDPOLYCURVE(#250,({}),.F.);\n#250=IFCCARTESIANPOINTLIST2D(({}));",
        arcs.join(","),
        rows.join(",")
    )
}

#[test]
fn the_points_an_axis_is_drawn_with_are_limited_too() {
    let few = course(&grid(&waves(20))).expect("a wavy axis is drawn");
    assert!(few.len() > 20 * 8 && few.len() <= 4096, "{}", few.len());
    assert!(
        course(&grid(&waves(1000))).is_none(),
        "2,001 listed points, but far more drawn"
    );
}
