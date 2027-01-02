// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15022: a station counts authored arc length, but a sampled arc is walked
//! along shorter chords. Every authored station keeps its own position, on the
//! arc and on the segments after it.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{AlignmentAxis, GeometryRouter, Mesh};
use std::f64::consts::{FRAC_1_SQRT_2, FRAC_PI_2, FRAC_PI_4, FRAC_PI_8};

/// Shared records: `#7` is the origin heading +X, `#9` a line, `#10` a circle
/// of radius 1.
const PARENTS: &str = "#5=IFCCARTESIANPOINT((0.,0.));
#6=IFCDIRECTION((1.,0.));
#7=IFCAXIS2PLACEMENT2D(#5,#6);
#8=IFCVECTOR(#6,1.);
#9=IFCLINE(#5,#8);
#10=IFCCIRCLE(#7,1.);";

/// `curve` records with directrix `basis`, used from station `a` to `b` by
/// - `#102` / `#105`: `IfcLinearPlacement` at `a` / `b`
/// - `#107`: a 0.2 x 0.1 section lofted between linear placements
/// - `#110` / `#113`: the same loft between `IfcDistanceExpression`s with
///   `AlongHorizontal` true / false
/// - `#120`: `IfcAlignment`
fn model(curve: &str, basis: u32, a: f64, b: f64) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#2=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#3=IFCUNITASSIGNMENT((#1,#2));
#4=IFCPROJECT('1000000000000000000001',$,'P',$,$,$,$,$,#3);
{PARENTS}
{curve}
#100=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({a:?}),$,$,$,#{basis});
#101=IFCAXIS2PLACEMENTLINEAR(#100,$,$);
#102=IFCLINEARPLACEMENT($,#101,$);
#103=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({b:?}),$,$,$,#{basis});
#104=IFCAXIS2PLACEMENTLINEAR(#103,$,$);
#105=IFCLINEARPLACEMENT($,#104,$);
#106=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.2,0.1);
#107=IFCSECTIONEDSOLIDHORIZONTAL(#{basis},(#106,#106),(#101,#104));
#108=IFCDISTANCEEXPRESSION({a:?},0.,0.,0.,.T.);
#109=IFCDISTANCEEXPRESSION({b:?},0.,0.,0.,.T.);
#110=IFCSECTIONEDSOLIDHORIZONTAL(#{basis},(#106,#106),(#108,#109));
#111=IFCDISTANCEEXPRESSION({a:?},0.,0.,0.,.F.);
#112=IFCDISTANCEEXPRESSION({b:?},0.,0.,0.,.F.);
#113=IFCSECTIONEDSOLIDHORIZONTAL(#{basis},(#106,#106),(#111,#112));
#118=IFCSHAPEREPRESENTATION($,'Axis',$,(#{basis}));
#119=IFCPRODUCTDEFINITIONSHAPE($,$,(#118));
#120=IFCALIGNMENT('1000000000000000000002',$,'A',$,$,$,#119,$);
ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

/// A flat quarter circle of radius 1, sampled to two chords: `#21` the
/// composite, `#23` a level gradient curve on it.
fn quarter() -> String {
    format!(
        "#20=IFCCURVESEGMENT(.CONTINUOUS.,#7,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE({FRAC_PI_2:?}),#10);
#21=IFCCOMPOSITECURVE((#20),.F.);
#22=IFCCURVESEGMENT(.CONTINUOUS.,#7,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE({FRAC_PI_2:?}),#9);
#23=IFCGRADIENTCURVE((#22),.F.,#21,$);"
    )
}

fn origin(source: &str, placement: u32) -> [f64; 3] {
    let mut decoder = EntityDecoder::with_index(source, build_entity_index(source));
    let entity = decoder.decode_by_id(placement).unwrap();
    let m = GeometryRouter::new()
        .resolve_linear_placement_local_strict(&entity, &mut decoder)
        .unwrap();
    [m[12], m[13], m[14]]
}

fn mesh(source: &str, solid: u32) -> Mesh {
    let mut decoder = EntityDecoder::with_index(source, build_entity_index(source));
    let entity = decoder.decode_by_id(solid).unwrap();
    GeometryRouter::new().process_representation_item(&entity, &mut decoder).unwrap()
}

fn signed_volume(mesh: &Mesh) -> f64 {
    let point = |index: u32| {
        let i = index as usize * 3;
        nalgebra::Vector3::new(
            mesh.positions[i] as f64,
            mesh.positions[i + 1] as f64,
            mesh.positions[i + 2] as f64,
        )
    };
    let triangles = mesh.indices.chunks_exact(3);
    triangles.map(|t| point(t[0]).dot(&point(t[1]).cross(&point(t[2]))) / 6.).sum()
}

fn close(actual: [f64; 3], expected: [f64; 2], what: &str) {
    let off = (actual[0] - expected[0]).hypot(actual[1] - expected[1]).hypot(actual[2]);
    assert!(off < 1e-9, "{what}: {actual:?} vs {expected:?}");
}

/// Station 1.54 on the second chord, which carries the last quarter pi.
fn at_1_54() -> [f64; 2] {
    let t = (1.54 - FRAC_PI_4) / FRAC_PI_4;
    let (x, y) = (FRAC_1_SQRT_2, 1. - FRAC_1_SQRT_2);
    [x + t * (1. - x), y + t * (1. - y)]
}

/// Where a placement at `station` stands: on the arc of the gradient curve
/// `#23`, on the chords of the composite `#21` and of every drawn axis.
fn placed(basis: u32, station: f64, on_chords: [f64; 2]) -> [f64; 2] {
    if basis == 23 { [station.sin(), 1. - station.cos()] } else { on_chords }
}

/// Distance between stations 1.54 and pi/2 along that chord.
fn end_span() -> f64 {
    (FRAC_PI_2 - 1.54) / FRAC_PI_4 * 2. * FRAC_PI_8.sin()
}

/// Placed objects take the direction of the arc too, so a part beside the deck
/// keeps its distance to it. On chords its X axis was up to pi/8 off here.
#[test]
fn a_placement_on_a_gradient_curve_heads_along_the_arc() {
    for station in [0.3, FRAC_PI_4, 1.54] {
        let source = model(&quarter(), 23, station, FRAC_PI_2);
        let mut decoder = EntityDecoder::with_index(&source, build_entity_index(&source));
        let entity = decoder.decode_by_id(102).unwrap();
        let m = GeometryRouter::new()
            .resolve_linear_placement_local_strict(&entity, &mut decoder)
            .unwrap();
        close([m[0], m[1], m[2]], [station.cos(), station.sin()], "X axis");
        close([m[4], m[5], m[6]], [-station.sin(), station.cos()], "Y axis");
        close([m[12], m[13], m[14]], placed(23, station, [0.; 2]), "origin");
    }
}

// The two chords are 1.530734 long, so clamping put both stations on the end.
#[test]
fn stations_past_the_chord_length_stay_distinct() {
    let source = |basis| model(&quarter(), basis, 1.54, FRAC_PI_2);
    for basis in [21, 23] {
        let source = source(basis);
        let axis = AlignmentAxis::from_content(&source, 120).unwrap();
        assert!((axis.length_m() - FRAC_PI_2).abs() < 1e-12);
        for (station, placement, expected) in [(1.54, 102, at_1_54()), (FRAC_PI_2, 105, [1., 1.])] {
            let what = format!("#{basis} station {station}");
            close(origin(&source, placement), placed(basis, station, expected), &what);
            close(axis.evaluate(station).unwrap().point, expected, &what);
        }
    }
    let [x, y] = at_1_54();
    assert!(((1. - x).hypot(1. - y) - end_span()).abs() < 1e-12);
    assert!(end_span() > 0.03);
}

#[test]
fn a_loft_over_the_end_of_an_arc_has_its_volume() {
    for basis in [21, 23] {
        let source = model(&quarter(), basis, 1.54, FRAC_PI_2);
        // On the gradient curve the sections stand on the arc itself, and the
        // section's centre is on it. The composite is still walked by chords.
        let span = if basis == 23 { FRAC_PI_2 - 1.54 } else { end_span() };
        for solid in [107, 110, 113] {
            let volume = signed_volume(&mesh(&source, solid));
            let expected = 0.2 * 0.1 * span;
            assert!(
                (volume - expected).abs() < 1e-3 * expected,
                "#{basis} #{solid}: {volume} vs {expected}"
            );
        }
    }
}

/// A 10 m line, the quarter circle and a 10 m line. `segments` orders `#20`,
/// `#32`, `#36` and the zero-length markers that `markers` defines.
fn line_arc_line(markers: &str, segments: &str) -> String {
    let total = 20. + FRAC_PI_2;
    format!(
        "#20=IFCCURVESEGMENT(.CONTINUOUS.,#7,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(10.),#9);
#30=IFCCARTESIANPOINT((10.,0.));
#31=IFCAXIS2PLACEMENT2D(#30,#6);
#32=IFCCURVESEGMENT(.CONTINUOUS.,#31,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE({FRAC_PI_2:?}),#10);
#33=IFCCARTESIANPOINT((11.,1.));
#34=IFCDIRECTION((0.,1.));
#35=IFCAXIS2PLACEMENT2D(#33,#34);
#36=IFCCURVESEGMENT(.CONTINUOUS.,#35,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(10.),#9);
{markers}
#21=IFCCOMPOSITECURVE(({segments}),.F.);
#22=IFCCURVESEGMENT(.CONTINUOUS.,#7,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE({total:?}),#9);
#23=IFCGRADIENTCURVE((#22),.F.,#21,$);"
    )
}

// Spreading the whole length over all chords would move the lines instead.
#[test]
fn lines_around_an_arc_keep_their_authored_stations() {
    let total = 20. + FRAC_PI_2;
    let marker = "#37=IFCCURVESEGMENT(.DISCONTINUOUS.,#35,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(0.),#9);";
    let curve = line_arc_line(marker, "#20,#32,#37,#36");
    let stations = [
        (5., [5., 0.]),
        (10., [10., 0.]),
        (10. + FRAC_PI_2, [11., 1.]),
        (14. + FRAC_PI_2, [11., 5.]),
        (total, [11., 11.]),
    ];
    for basis in [21, 23] {
        for (station, expected) in stations {
            let source = model(&curve, basis, station, station);
            let what = format!("#{basis} station {station}");
            close(origin(&source, 102), expected, &what);
            let axis = AlignmentAxis::from_content(&source, 120).unwrap();
            close(axis.evaluate(station).unwrap().point, expected, &what);
            for knot in [10., 10. + FRAC_PI_2, total] {
                let boundaries = axis.geometric_boundaries_m();
                assert!(boundaries.iter().any(|b| (b - knot).abs() < 1e-12), "{what}: {boundaries:?}");
            }
        }
    }
}

// An ellipse segment has no dense sampler, so the sampler keeps only the
// placement of a marker on it. The marker must not lose the segment ends.
#[test]
fn zero_length_markers_on_an_ellipse_keep_the_segment_stations() {
    let total = 20. + FRAC_PI_2;
    for (y, segments, end) in [
        (1., "#20,#32,#37,#36", 11.),
        (11., "#20,#32,#36,#37", 11.),
        // A marker off the end adds a chord to the last line.
        (11.001, "#20,#32,#36,#37", 11.001),
    ] {
        let markers = format!(
            "#38=IFCELLIPSE(#7,2.,1.);
#39=IFCCARTESIANPOINT((11.,{y:?}));
#40=IFCAXIS2PLACEMENT2D(#39,#34);
#37=IFCCURVESEGMENT(.DISCONTINUOUS.,#40,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(0.),#38);"
        );
        let curve = line_arc_line(&markers, segments);
        for basis in [21, 23] {
            // The gradient curve reads the last line itself, which ends at 11.
            let end = if basis == 23 { 11. } else { end };
            for (station, expected) in [
                (5., [5., 0.]),
                (10., [10., 0.]),
                (10. + FRAC_PI_2, [11., 1.]),
                (total, [11., end]),
            ] {
                let source = model(&curve, basis, station, station);
                let what = format!("#{basis} station {station}, marker at {y} in {segments}");
                close(origin(&source, 102), expected, &what);
            }
        }
    }
}

#[test]
fn indexed_and_reversed_nested_segments_keep_their_authored_stations() {
    let (x, y) = (10. + FRAC_1_SQRT_2, 1. - FRAC_1_SQRT_2);
    let indexed = format!(
        "#20=IFCCARTESIANPOINTLIST2D(((0.,0.),(10.,0.),({x:?},{y:?}),(11.,1.),(11.,11.)));
#21=IFCINDEXEDPOLYCURVE(#20,(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4)),IFCLINEINDEX((4,5))),.F.);"
    );
    // The inner composite runs (0, 0), (10, 0), (11, 1); the outer one reverses it.
    let reversed = format!(
        "#30=IFCCARTESIANPOINT((0.,0.,0.));
#31=IFCCARTESIANPOINT((10.,0.,0.));
#32=IFCPOLYLINE((#30,#31));
#33=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#32);
#34=IFCCARTESIANPOINT((10.,1.,0.));
#35=IFCAXIS2PLACEMENT3D(#34,$,$);
#36=IFCCIRCLE(#35,1.);
#37=IFCTRIMMEDCURVE(#36,(IFCPARAMETERVALUE({start:?})),(IFCPARAMETERVALUE({end:?})),.T.,.PARAMETER.);
#38=IFCCOMPOSITECURVESEGMENT(.DISCONTINUOUS.,.T.,#37);
#39=IFCCOMPOSITECURVE((#33,#38),.F.);
#40=IFCCOMPOSITECURVESEGMENT(.DISCONTINUOUS.,.F.,#39);
#21=IFCCOMPOSITECURVE((#40),.F.);",
        start = 3. * FRAC_PI_2,
        end = 4. * FRAC_PI_2,
    );
    for (curve, station, expected) in [
        (&indexed, 10., [10., 0.]),
        (&indexed, 10. + FRAC_PI_2, [11., 1.]),
        (&indexed, 14. + FRAC_PI_2, [11., 5.]),
        (&reversed, 0., [11., 1.]),
        (&reversed, FRAC_PI_2, [10., 0.]),
        (&reversed, FRAC_PI_2 + 5., [5., 0.]),
        (&reversed, FRAC_PI_2 + 10., [0., 0.]),
    ] {
        let source = model(curve, 21, station, station);
        close(origin(&source, 102), expected, &format!("station {station} on {curve}"));
    }
}

// A 3-4-5 slope before the arc leaves only a 3D domain. The first position is
// projected, so the solid keeps the alignment evaluator and its 3D length map.
#[test]
fn spatial_distances_past_the_chord_length_stay_distinct() {
    let top = |end: f64| {
        let curve = format!(
            "{}
#30=IFCCARTESIANPOINT((-4.,0.,-3.));
#31=IFCCARTESIANPOINT((0.,0.,0.));
#32=IFCPOLYLINE((#30,#31));
#33=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#32);
#34=IFCCOMPOSITECURVE((#33,#20),.F.);
#35=IFCDISTANCEEXPRESSION(0.,0.,0.,0.,.T.);
#36=IFCDISTANCEEXPRESSION(1.,0.,0.,0.,.F.);
#37=IFCSECTIONEDSOLIDHORIZONTAL(#34,(#106,#106,#106),(#35,#36,#112));",
            quarter()
        );
        let mesh = mesh(&model(&curve, 34, 0., 5. + end), 37);
        mesh.positions.chunks_exact(3).map(|p| p[1] as f64).fold(f64::MIN, f64::max)
    };
    // The end section heads along the second chord, 3/8 pi from +X.
    let (sin, cos) = (3. * FRAC_PI_8).sin_cos();
    let (last, before) = (top(FRAC_PI_2), top(1.54));
    assert!((last - (1. + 0.1 * cos)).abs() < 1e-5, "{last}");
    assert!((last - before - end_span() * sin).abs() < 1e-5, "{last} {before}");
}
