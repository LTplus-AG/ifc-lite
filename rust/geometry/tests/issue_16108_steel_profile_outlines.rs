// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #16108: the slopes of I, asymmetric I, U and T sections, the flange
//! edge radii of I sections and the bend radius of C sections were ignored, and
//! Z sections were mirrored, too wide and without radii.
//!
//! Expected corners are worked out by hand from the schema's figures. Arcs are
//! checked against a centre on the corner's bisector, which the code under test
//! doesn't use.

use ifc_lite_core::{EntityDecoder, IfcSchema};
use ifc_lite_geometry::mesh_check::{is_watertight, signed_volume};
use ifc_lite_geometry::{GeometryRouter, Point2, Profile2D, ProfileProcessor, TessellationQuality};
use ifc_lite_testkit::step::step_file;
use TessellationQuality::{High, Highest, Low, Lowest, Medium};

#[path = "issue_16108/limits.rs"]
mod limits;
#[path = "issue_16108/z_section.rs"]
mod z_section;

/// A corner of the section without its roundings, and the radius drawn there.
type Corner = ([f64; 2], f64);

/// A file in millimetres with `profile` as `#30` and its 1 m column as `#100`.
/// Angles are in `angle`: radians, or degrees as most exporters write them.
fn file(schema: &str, angle: &str, profile: &str) -> String {
    let predefined_type = if schema == "IFC2X3" { "" } else { ",$" };
    let angle = match angle {
        "degree" => "#12=IFCCONVERSIONBASEDUNIT(#13,.PLANEANGLEUNIT.,'DEGREE',#14);",
        _ => "#12=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);",
    };
    let lines = [
        "#1=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);".to_string(),
        angle.to_string(),
        "#10=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);".to_string(),
        "#13=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);".to_string(),
        "#14=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0174532925199433),#10);".to_string(),
        "#2=IFCUNITASSIGNMENT((#1,#12));".to_string(),
        "#3=IFCPROJECT('0000000000000000000003',$,$,$,$,$,$,$,#2);".to_string(),
        "#4=IFCCARTESIANPOINT((0.,0.,0.));".to_string(),
        "#5=IFCAXIS2PLACEMENT3D(#4,$,$);".to_string(),
        "#6=IFCLOCALPLACEMENT($,#5);".to_string(),
        "#7=IFCDIRECTION((0.,0.,1.));".to_string(),
        format!("#30={profile};"),
        "#40=IFCEXTRUDEDAREASOLID(#30,#5,#7,1000.);".to_string(),
        "#41=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#40));".to_string(),
        "#42=IFCPRODUCTDEFINITIONSHAPE($,$,(#41));".to_string(),
        format!("#100=IFCCOLUMN('0000000000000000000100',$,$,$,$,#6,#42,${predefined_type});"),
    ];
    step_file(schema, &lines)
}

/// The outline of `#30`, and the records the reader refused on the way.
fn outline(content: &str, quality: TessellationQuality) -> (Profile2D, Vec<u32>) {
    let mut decoder = EntityDecoder::new(content);
    let profile = decoder.decode_by_id(30).expect("the profile decodes");
    let drawn = ProfileProcessor::new(IfcSchema::new())
        .process(&profile, &mut decoder, quality)
        .expect("the profile has an outline");
    (drawn, decoder.take_refused_record_ids())
}

fn area(points: &[[f64; 2]]) -> f64 {
    let next = points.iter().cycle().skip(1);
    points.iter().zip(next).map(|(p, q)| p[0] * q[1] - q[0] * p[1]).sum::<f64>() / 2.0
}

fn xy(points: &[Point2<f64>]) -> Vec<[f64; 2]> {
    points.iter().map(|p| [p.x, p.y]).collect()
}

fn near(got: [f64; 2], expected: [f64; 2], what: &str) {
    let off = (got[0] - expected[0]).hypot(got[1] - expected[1]);
    assert!(off < 1e-9, "{what}: {got:?}, expected {expected:?}");
}

/// `outline` runs counter-clockwise through `corners`, with a six-piece arc at
/// each rounded one, and has exactly the area that leaves.
fn assert_outline(what: &str, outline: &Profile2D, corners: &[Corner]) {
    let drawn = xy(&outline.outer);
    let n = corners.len();
    let points: usize = corners.iter().map(|(_, r)| if *r > 0.0 { 7 } else { 1 }).sum();
    assert_eq!(drawn.len(), points, "{what}: {drawn:?}");
    let mut expected = area(&corners.iter().map(|(p, _)| *p).collect::<Vec<_>>());
    let mut at = 0;
    for (i, &(corner, r)) in corners.iter().enumerate() {
        let what = format!("{what}, corner {i}");
        if r == 0.0 {
            near(drawn[at], corner, &what);
            at += 1;
            continue;
        }
        // Unit vectors from the corner along its two faces.
        let along = |to: [f64; 2]| {
            let (x, y) = (to[0] - corner[0], to[1] - corner[1]);
            [x / x.hypot(y), y / x.hypot(y)]
        };
        let (a, b) = (along(corners[(i + n - 1) % n].0), along(corners[(i + 1) % n].0));
        let half = (a[0] * b[0] + a[1] * b[1]).acos() / 2.0;
        let tangent = r / half.tan();
        let step = |d: [f64; 2], by: f64| [corner[0] + d[0] * by, corner[1] + d[1] * by];
        near(drawn[at], step(a, tangent), &what);
        near(drawn[at + 6], step(b, tangent), &what);
        let centre = step([a[0] + b[0], a[1] + b[1]], r / half.sin() / (2.0 * half.cos()));
        for p in &drawn[at..at + 7] {
            let reach = (p[0] - centre[0]).hypot(p[1] - centre[1]);
            assert!((reach - r).abs() < 1e-9, "{what}: {reach} from the centre, not {r}");
        }
        at += 7;
        // Between the faces and the six chords.
        let cut = r * tangent - 3.0 * r * r * ((std::f64::consts::PI - 2.0 * half) / 6.0).sin();
        let convex = a[1] * b[0] - a[0] * b[1] > 0.0;
        expected += if convex { -cut } else { cut };
    }
    let got = area(&drawn);
    assert!((got - expected).abs() < 1e-6, "{what}: area {got}, expected {expected}");
}

/// The outline at every quality, and the volume of the column made from it.
/// Below Medium the radii are left out (#1809), the slopes are not.
fn assert_section(what: &str, content: &str, corners: &[Corner]) {
    let sharp: Vec<Corner> = corners.iter().map(|(p, _)| (*p, 0.0)).collect();
    for quality in [Lowest, Low, Medium, High, Highest] {
        let expected = if matches!(quality, Lowest | Low) { &sharp[..] } else { corners };
        let (drawn, refused) = outline(content, quality);
        assert_outline(&format!("{what} at {quality:?}"), &drawn, expected);
        assert!(refused.is_empty(), "{what}: refused {refused:?}");
    }
    let mut decoder = EntityDecoder::new(content);
    let router = GeometryRouter::with_units(content, &mut decoder);
    let column = decoder.decode_by_id(100).expect("the column decodes");
    let mesh = router.process_element(&column, &mut decoder).expect("the column has a mesh");
    let volume = area(&xy(&outline(content, Medium).0.outer)) * 1e-6;
    assert!(is_watertight(&mesh), "{what}: open mesh");
    let got = signed_volume(&mesh);
    assert!((got / volume - 1.0).abs() < 1e-4, "{what}: volume {got}, expected {volume}");
}

/// Left half added to a right half that is symmetric about the Y axis, both
/// counter-clockwise, starting at the bottom left.
fn symmetric(right: &[Corner]) -> Vec<Corner> {
    let left = right.iter().rev().map(|&([x, y], r)| ([-x, y], r));
    let mut all: Vec<Corner> = right.iter().copied().chain(left).collect();
    all.rotate_right(1);
    all
}

/// IPN 200: the thickness 11.3 holds at a quarter of the width, 22.5 from the
/// edge. At 14 % that is 8.15 at the edge and 13.925 at the web.
#[test]
fn issue_16108_i_flange_slope_and_edge_radius() {
    let corners = symmetric(&[
        ([45.0, -100.0], 0.0),
        ([45.0, -91.85], 4.5),
        ([3.75, -86.075], 7.5),
        ([3.75, 86.075], 7.5),
        ([45.0, 91.85], 4.5),
        ([45.0, 100.0], 0.0),
    ]);
    let slope = 0.14_f64.atan();
    let record = |slope: f64| {
        format!("IFCISHAPEPROFILEDEF(.AREA.,$,$,90.,200.,7.5,11.3,7.5,4.5,{slope:?})")
    };
    assert_section("IPN 200", &file("IFC4", "radian", &record(slope)), &corners);
    let degrees = file("IFC4X3_ADD2", "degree", &record(slope.to_degrees()));
    assert_section("IPN 200 in degrees", &degrees, &corners);

    // The tables of rolled sections give 33.4 cm².
    let steel = area(&xy(&outline(&degrees, Medium).0.outer));
    assert!((steel - 3340.0).abs() < 10.0, "IPN 200 has {steel} mm²");
}

#[test]
fn issue_16108_i_edge_radius_on_parallel_flanges() {
    let corners = symmetric(&[
        ([90.0, -85.5], 0.0),
        ([90.0, -76.0], 6.0),
        ([3.0, -76.0], 15.0),
        ([3.0, 76.0], 15.0),
        ([90.0, 76.0], 6.0),
        ([90.0, 85.5], 0.0),
    ]);
    let record = "IFCISHAPEPROFILEDEF(.AREA.,$,$,180.,171.,6.,9.5,15.,6.,$)";
    assert_section("I", &file("IFC4", "radian", record), &corners);
}

/// Each flange has its own thickness, radii and slope, and is measured at a
/// quarter of its own width.
#[test]
fn issue_16108_asymmetric_i_flanges_slope_on_their_own() {
    let corners = symmetric(&[
        ([100.0, -150.0], 0.0),
        ([100.0, -140.0], 4.0), // 15 - 50 x 0.1
        ([5.0, -130.5], 12.0),  // 15 + 45 x 0.1
        ([5.0, 128.5], 10.0),   // 18 + 17.5 x 0.2
        ([45.0, 136.5], 3.0),   // 18 - 22.5 x 0.2
        ([45.0, 150.0], 0.0),
    ]);
    let record = format!(
        "IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,200.,300.,10.,15.,12.,90.,18.,10.,4.,{:?},3.,{:?})",
        0.1_f64.atan(),
        0.2_f64.atan()
    );
    assert_section("asymmetric I", &file("IFC4", "radian", &record), &corners);
}

/// An omitted top fillet takes the bottom one in IFC2X3, and is unknown, so
/// sharp, from IFC4 on.
#[test]
fn issue_16108_ifc2x3_top_fillet_inherits_the_bottom_one() {
    for (schema, top) in [("IFC2X3", 12.0), ("IFC4", 0.0)] {
        let corners = symmetric(&[
            ([100.0, -150.0], 0.0),
            ([100.0, -135.0], 0.0),
            ([5.0, -135.0], 12.0),
            ([5.0, 132.0], top),
            ([45.0, 132.0], 0.0),
            ([45.0, 150.0], 0.0),
        ]);
        // The twelfth value is CentreOfGravityInY in IFC2X3, no edge radius.
        let rest = if schema == "IFC2X3" { "6." } else { "$,$,$,$" };
        let record = format!(
            "IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,200.,300.,10.,15.,12.,90.,18.,$,{rest})"
        );
        assert_section(schema, &file(schema, "radian", &record), &corners);
    }
}

/// UPN 200: the figure measures the thickness 11.5 at half the width, 37.5 from
/// the edge. At 8 % that is 8.5 at the edge and 13.82 at the web.
#[test]
fn issue_16108_u_flange_slope() {
    let corners = [
        ([-37.5, -100.0], 0.0),
        ([37.5, -100.0], 0.0),
        ([37.5, -91.5], 6.0),
        ([-29.0, -86.18], 11.5),
        ([-29.0, 86.18], 11.5),
        ([37.5, 91.5], 6.0),
        ([37.5, 100.0], 0.0),
        ([-37.5, 100.0], 0.0),
    ];
    let slope = 0.08_f64.atan();
    // IFC2X3 has one attribute more, the centre of gravity.
    for (schema, angle, slope, rest) in [
        ("IFC2X3", "degree", slope.to_degrees(), ",20.1"),
        ("IFC4", "radian", slope, ""),
    ] {
        let record = format!(
            "IFCUSHAPEPROFILEDEF(.AREA.,$,$,200.,75.,8.5,11.5,11.5,6.,{slope:?}{rest})"
        );
        let content = file(schema, angle, &record);
        assert_section(&format!("UPN 200 in {schema}"), &content, &corners);
        // The tables of rolled sections give 32.2 cm².
        let steel = area(&xy(&outline(&content, Medium).0.outer));
        assert!((steel - 3220.0).abs() < 10.0, "UPN 200 has {steel} mm²");
    }
}

/// The figure measures the flange thickness 10 a quarter of the width from the
/// edge and the web thickness 8 at half the depth. Both faces get thicker
/// towards the corner where they meet.
#[test]
fn issue_16108_t_flange_and_web_slope() {
    // Flange slope 0.1, web slope 0.05: the faces y = 40 - 0.1 (20 - x) and
    // x = 4 + 0.05 y meet at y = 38.4 / 0.995, above the middle of the depth.
    let y = 38.4 / 0.995;
    let corners = [
        ([1.5, -50.0], 1.0), // 4 - 50 x 0.05
        ([4.0 + 0.05 * y, y], 9.0),
        ([40.0, 42.0], 4.0), // 50 - (10 - 20 x 0.1)
        ([40.0, 50.0], 0.0),
        ([-40.0, 50.0], 0.0),
        ([-40.0, 42.0], 4.0),
        ([-4.0 - 0.05 * y, y], 9.0),
        ([-1.5, -50.0], 1.0),
    ];
    let record = format!(
        "IFCTSHAPEPROFILEDEF(.AREA.,$,$,100.,80.,8.,10.,9.,4.,1.,{:?},{:?})",
        0.05_f64.atan(),
        0.1_f64.atan()
    );
    assert_section("T", &file("IFC4", "radian", &record), &corners);
}

/// "Constant wall thickness of profile": a bend turns with the given radius
/// inside and that plus the wall outside.
#[test]
fn issue_16108_c_bends_keep_the_wall_thickness() {
    let corners = [
        ([-37.5, -100.0], 7.5),
        ([37.5, -100.0], 7.5),
        ([37.5, -80.0], 0.0),
        ([35.0, -80.0], 0.0),
        ([35.0, -97.5], 5.0),
        ([-35.0, -97.5], 5.0),
        ([-35.0, 97.5], 5.0),
        ([35.0, 97.5], 5.0),
        ([35.0, 80.0], 0.0),
        ([37.5, 80.0], 0.0),
        ([37.5, 100.0], 7.5),
        ([-37.5, 100.0], 7.5),
    ];
    let record = "IFCCSHAPEPROFILEDEF(.AREA.,$,$,200.,75.,2.5,20.,5.)";
    for schema in ["IFC2X3", "IFC4", "IFC4X3_ADD2"] {
        let record = if schema == "IFC2X3" { record.replace("5.)", "5.,$)") } else { record.to_string() };
        assert_section(&format!("C in {schema}"), &file(schema, "radian", &record), &corners);
    }
}
