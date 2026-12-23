// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14048: the 2D symbol reader ignored `IfcIndexedPolyCurve.Segments` and drew
//! the point list in list order. An arc became two straight lines through its
//! middle point, a point no segment names was drawn, and a ring that returns to
//! index 1 stayed open.
//!
//! Files are in millimetres. The extractor emits metres and flips Y, so an
//! authored (x, y) is expected at (x / 1000, -y / 1000).

use ifc_lite_processing::{extract_symbolic_data, SymbolicData};
use std::f32::consts::FRAC_1_SQRT_2;

/// One annotation at the origin that draws `items`; `body` defines them.
fn extract(items: &str, body: &str) -> SymbolicData {
    let content = format!(
        r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('indexed arcs'),'2;1');
FILE_NAME('t.ifc','2026-12-22T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6d',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6,#7));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#7=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#40=IFCLOCALPLACEMENT($,#5);
{body}
#61=IFCSHAPEREPRESENTATION(#2,'Annotation','Annotation2D',({items}));
#62=IFCPRODUCTDEFINITIONSHAPE($,$,(#61));
#63=IFCANNOTATION('2xScRe4drECQ4DMSqUjd6d',$,'Note',$,$,#40,#62);
ENDSEC;
END-ISO-10303-21;
"#
    );
    extract_symbolic_data(&content).expect("symbolic extraction must complete")
}

/// `#50` = the point list, `#51` = the curve, `#52` = a fill bounded by it.
fn curve(list: &str, segments: &str) -> String {
    format!(
        "#50=IFCCARTESIANPOINTLIST{list};\n\
         #51=IFCINDEXEDPOLYCURVE(#50,{segments},.F.);\n\
         #52=IFCANNOTATIONFILLAREA(#51,$);"
    )
}

/// A 900 mm door leaf hinged at the origin: open along +X, closed along +Y, and
/// the swing between them through the point at 45 degrees.
const DOOR: &str = "2D(((0.,0.),(900.,0.),(636.396103067893,636.396103067893),(0.,900.)))";
const LEAF_AND_SWING: &str = "(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4)),IFCLINEINDEX((4,1)))";

fn pairs(points: &[f32]) -> Vec<[f32; 2]> {
    points.chunks_exact(2).map(|p| [p[0], p[1]]).collect()
}

fn assert_points(got: &[f32], want: &[[f32; 2]], what: &str) {
    let got = pairs(got);
    let close = got.len() == want.len()
        && got
            .iter()
            .flatten()
            .zip(want.iter().flatten())
            .all(|(g, w)| (g - w).abs() < 1e-5);
    assert!(close, "{what}: got {got:?}, want {want:?}");
}

fn only_line(data: &SymbolicData) -> &[f32] {
    assert_eq!(data.polylines.len(), 1, "one curve: {:?}", data.polylines);
    &data.polylines[0].points
}

/// Shoelace area of a ring, closed back to its first point.
fn area(ring: &[[f32; 2]]) -> f32 {
    let next = ring.iter().cycle().skip(1);
    let twice: f32 = ring
        .iter()
        .zip(next)
        .map(|(a, b)| a[0] * b[1] - b[0] * a[1])
        .sum();
    twice.abs() / 2.0
}

/// The swing is 0.9 m * PI/2 = 1.41 m long, so it gets 14 chords of 90/14
/// degrees. With the hinge at both ends that is 1 + 15 + 1 points.
#[test]
fn a_quarter_circle_door_swing_is_an_arc_14048() {
    let data = extract("#51", &curve(DOOR, LEAF_AND_SWING));
    let points = pairs(only_line(&data));
    assert_eq!(points.len(), 17, "door swing sampled as an arc: {points:?}");
    assert_points(
        &data.polylines[0].points[..4],
        &[[0.0, 0.0], [0.9, 0.0]],
        "leaf",
    );
    // Chord 7 of 14 ends at 45 degrees: 0.9 * sqrt(1/2) = 0.636396.
    let half = 0.9 * FRAC_1_SQRT_2;
    assert_points(&points[8], &[[half, -half]], "middle of the swing");
    assert_points(&points[15], &[[0.0, -0.9]], "end of the swing");
    assert_points(&points[16], &[[0.0, 0.0]], "back at the hinge");
    for (i, &[x, y]) in points[1..16].iter().enumerate() {
        let angle = (-y).atan2(x).to_degrees();
        assert!(
            (x.hypot(y) - 0.9).abs() < 1e-5,
            "radius of sample {i}: ({x}, {y})"
        );
        assert!(
            (angle - 90.0 / 14.0 * i as f32).abs() < 1e-3,
            "angle of sample {i}: {angle}"
        );
    }
    assert!(data.polylines[0].closed, "the outline returns to the hinge");
}

/// The same quarter circle written as an `IfcTrimmedCurve`: same points.
#[test]
fn an_indexed_arc_matches_the_trimmed_circle_14048() {
    let indexed = extract("#51", &curve(DOOR, "(IFCARCINDEX((2,3,4)))"));
    let trimmed = extract(
        "#56",
        "#53=IFCCARTESIANPOINT((0.,0.));\n\
         #54=IFCAXIS2PLACEMENT2D(#53,$);\n\
         #55=IFCCIRCLE(#54,900.);\n\
         #56=IFCTRIMMEDCURVE(#55,(IFCPARAMETERVALUE(0.)),\
         (IFCPARAMETERVALUE(1.5707963267949)),.T.,.PARAMETER.);",
    );
    let want = pairs(only_line(&trimmed));
    assert_eq!(want.len(), 15, "control: 14 chords");
    assert_points(
        only_line(&indexed),
        &want,
        "indexed arc against trimmed circle",
    );
}

/// The outer ring follows its arc edge, and so does a round hole
/// made of two half circles.
#[test]
fn a_fill_with_an_arc_edge_and_a_round_hole_14048() {
    // A 100 mm circle around (300, 300) from two half circles.
    let body = format!(
        "{}\n\
         #70=IFCCARTESIANPOINTLIST2D(((400.,300.),(300.,400.),(200.,300.),(300.,200.)));\n\
         #71=IFCINDEXEDPOLYCURVE(#70,(IFCARCINDEX((1,2,3)),IFCARCINDEX((3,4,1))),.F.);\n\
         #72=IFCANNOTATIONFILLAREA(#51,(#71));",
        curve(DOOR, LEAF_AND_SWING)
    );
    let data = extract("#72", &body);
    assert_eq!(data.fills.len(), 1);
    let points = pairs(&data.fills[0].points);
    // Hinge, 15 samples, hinge; then 8 chords per half circle and the end.
    assert_eq!(
        data.fills[0].holes_offsets,
        [17],
        "fill edge sampled as an arc: {points:?}"
    );
    assert_eq!(points.len(), 17 + 17);
    // 14 triangles of 0.9 * 0.9 / 2 * sin(90/14 deg) = 14 * 0.0453456. The
    // straight ring through the middle point has 0.5727565.
    let outer = area(&points[..17]);
    assert!(
        (outer - 0.634839).abs() < 1e-5,
        "area of the swing: {outer}"
    );
    for &[x, y] in &points[17..] {
        let r = (x - 0.3).hypot(y + 0.3);
        assert!(
            (r - 0.1).abs() < 1e-5,
            "hole vertex ({x}, {y}) at radius {r}"
        );
    }
    assert_eq!(points[17], points[33], "the hole closes");
}

/// Row 1 is on no segment and lies 7 m up; the others run backwards at 1.2 m.
#[test]
fn an_unused_point_and_the_list_order_do_not_matter_14048() {
    let list = "3D(((5000.,5000.,7000.),(0.,0.,1200.),(1000.,0.,1200.),(1000.,500.,1200.)))";
    let data = extract("#51,#52", &curve(list, "(IFCLINEINDEX((4,3,2)))"));
    let want = [[1.0, -0.5], [1.0, 0.0], [0.0, 0.0]];
    assert_points(only_line(&data), &want, "curve without the unused point");
    assert_eq!(data.fills.len(), 1);
    assert_points(
        &data.fills[0].points,
        &want,
        "fill without the unused point",
    );
    let elevations = [data.polylines[0].world_y, data.fills[0].world_y];
    assert!(
        elevations.iter().all(|z| (z - 1.2).abs() < 1e-5),
        "elevation of the first used point: {elevations:?}"
    );
}

/// A mirrored or unevenly scaled symbol keeps the arc: the samples lie on the
/// mapped circle, an ellipse when the scales differ.
#[test]
fn a_mapped_arc_follows_a_mirrored_or_uneven_placement_14048() {
    let half = 0.9 * FRAC_1_SQRT_2;
    // Axis2 = -Y maps (x, y) to (x, -y); the display flip turns it back.
    for (name, operator, scale_y) in [
        ("mirrored", "2D(#80,#81,#53,1.)", 1.0),
        ("uneven", "2DNONUNIFORM(#80,$,#53,1.,0.5)", -0.5),
        (
            "mirrored and uneven",
            "2DNONUNIFORM(#80,#81,#53,1.,0.5)",
            0.5,
        ),
    ] {
        let body = format!(
            "{}\n\
             #53=IFCCARTESIANPOINT((0.,0.));\n\
             #80=IFCDIRECTION((1.,0.));\n\
             #81=IFCDIRECTION((0.,-1.));\n\
             #82=IFCSHAPEREPRESENTATION(#2,'Body','GeometricCurveSet',(#51));\n\
             #83=IFCREPRESENTATIONMAP(#5,#82);\n\
             #84=IFCCARTESIANTRANSFORMATIONOPERATOR{operator};\n\
             #85=IFCMAPPEDITEM(#83,#84);",
            curve(DOOR, "(IFCARCINDEX((2,3,4)))")
        );
        let data = extract("#85", &body);
        let points = pairs(only_line(&data));
        assert_eq!(points.len(), 15, "{name} arc is sampled: {points:?}");
        assert_points(&points[0], &[[0.9, 0.0]], name);
        assert_points(&points[7], &[[half, half * scale_y]], name);
        assert_points(&points[14], &[[0.0, 0.9 * scale_y]], name);
        for &[x, y] in &points {
            let r = x.hypot(y / scale_y);
            assert!(
                (r - 0.9).abs() < 1e-5,
                "{name}: ({x}, {y}) is off the mapped circle"
            );
        }
    }
}

/// An index that names no point, or a used row that does not read, leaves no
/// curve to draw: skipping it would join its neighbours. The next item stays.
#[test]
fn an_unreadable_segment_draws_nothing_14048() {
    let good = "2D(((0.,0.),(1000.,0.),(1000.,500.),(0.,500.)))";
    let bad_row = "2D(((0.,0.),(1000.),(1000.,500.),(0.,500.)))";
    for (list, segments) in [
        (good, "(IFCLINEINDEX((1,2,9,4)))"),
        (good, "(IFCLINEINDEX((1,0,3)))"),
        (good, "(IFCLINEINDEX((1,2.5,3)))"),
        (good, "(IFCARCINDEX((1,9,3)),IFCLINEINDEX((3,1)))"),
        (good, "(IFCARCINDEX((1,3)))"),
        (bad_row, "(IFCLINEINDEX((1,2,3)))"),
        (bad_row, "(IFCARCINDEX((1,2,3)))"),
    ] {
        let body = format!(
            "{}\n\
             #57=IFCCARTESIANPOINT((0.,0.));\n\
             #58=IFCCARTESIANPOINT((2000.,0.));\n\
             #59=IFCPOLYLINE((#57,#58));",
            curve(list, segments)
        );
        let data = extract("#51,#52,#59", &body);
        assert_eq!(
            data.fills.len(),
            0,
            "fill drawn from {segments} over {list}"
        );
        assert_points(only_line(&data), &[[0.0, 0.0], [2.0, 0.0]], "the next item");
    }
}

/// Row 2 does not read and is not used: indices 3 and 4 keep their points.
#[test]
fn an_unused_unreadable_row_does_not_shift_later_points_14048() {
    for row in ["(7000.)", "$", "('x',0.)"] {
        let list = format!("2D(((0.,0.),{row},(1000.,0.),(1000.,500.)))");
        let data = extract("#51", &curve(&list, "(IFCLINEINDEX((1,3,4)))"));
        let want = [[0.0, 0.0], [1.0, 0.0], [1.0, -0.5]];
        assert_points(only_line(&data), &want, &format!("row 2 = {row}"));
    }
}

/// Control, the same before and after: without `Segments` the curve is the
/// whole list, and an empty list of segments reads the same.
#[test]
fn a_curve_without_segments_runs_through_the_whole_list_14048() {
    for segments in ["$", "()"] {
        let list = "2D(((0.,0.),(1000.,0.),(1000.,500.)))";
        let data = extract("#51", &curve(list, segments));
        let want = [[0.0, 0.0], [1.0, 0.0], [1.0, -0.5]];
        assert_points(only_line(&data), &want, segments);
        assert!(!data.polylines[0].closed);
    }
}

/// Control, the same before and after: three points on a line, or so nearly
/// that the circle is far away, are joined as authored.
#[test]
fn a_straight_or_shallow_arc_runs_through_its_authored_points_14048() {
    for y in ["0.", "1.E-9", "10."] {
        let list = format!("2D(((0.,0.),(500.,{y}),(1000.,0.)))");
        let data = extract("#51", &curve(&list, "(IFCARCINDEX((1,2,3)))"));
        let y: f32 = y.parse().expect("a number");
        let want = [[0.0, 0.0], [0.5, -y / 1000.0], [1.0, 0.0]];
        assert_points(only_line(&data), &want, "straight arc");
    }
}

/// Bonsai closes a rectangle by returning to index 1. Each of the sample's two
/// windows has three such frame profiles and two lines in its plan symbol.
#[test]
fn hello_wall_window_frames_are_closed_14048() {
    let source = include_str!("../../../apps/viewer/public/samples/hello-wall.ifc");
    let data = extract_symbolic_data(source).expect("symbolic extraction must complete");
    let shapes: Vec<(usize, bool)> = data
        .polylines
        .iter()
        .filter(|line| line.representation == "Body")
        .map(|line| (line.points.len() / 2, line.closed))
        .collect();
    let window = [(5, true), (5, true), (5, true), (2, false), (2, false)];
    assert_eq!(
        shapes,
        [window, window].concat(),
        "window frames are closed"
    );
}
