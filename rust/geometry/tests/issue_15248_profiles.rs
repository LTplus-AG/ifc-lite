// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #15248: an element whose swept area is an ellipse, a trapezium, a
//! centre line with a thickness or a crane rail got no mesh.
//!
//! Volumes are signed, so an inside-out solid fails as well as a wrong one.

use ifc_lite_core::{EntityDecoder, IfcSchema};
use ifc_lite_geometry::mesh_check::{is_watertight, signed_volume};
use ifc_lite_geometry::{GeometryRouter, Mesh, Profile2D, ProfileProcessor, TessellationQuality};
use ifc_lite_testkit::step::step_file;

#[path = "issue_15248/center_line.rs"]
mod center_line;
#[path = "issue_15248/nested.rs"]
mod nested;
#[path = "issue_15248/refusals.rs"]
mod refusals;

/// Area of the 36-sided ellipse with semi axes `a` and `b`.
fn ellipse_area(a: f64, b: f64) -> f64 {
    18.0 * 10_f64.to_radians().sin() * a * b
}

/// Area two corners lose to a rounding of `radius`, drawn with six segments.
fn two_rounded_corners(radius: f64) -> f64 {
    2.0 * radius * radius * (1.0 - 3.0 * 15_f64.to_radians().sin())
}

/// The rails of [`profiles`], from the underside up as trapeziums, in mm².
fn rail_a_area() -> f64 {
    200.0 * 8.0 // foot up to its toe
        + (200.0 + 100.0) / 2.0 * 4.0 // first slope, to BaseWidth4
        + (100.0 + 45.0) / 2.0 * 13.0 // second slope, to the web
        + 45.0 * 20.0 // web
        + (45.0 + 75.0) / 2.0 * 10.0 // underside of the head
        + 75.0 * 30.0 // head
        - two_rounded_corners(6.0)
}
fn rail_f_area() -> f64 {
    100.0 * 15.0 // foot, as wide as the head
        + (100.0 + 60.0) / 2.0 * 7.0 // slope to the web
        + 60.0 * 18.0 // web
        + (60.0 + 100.0) / 2.0 * 10.0 // underside of the head
        + 100.0 * 30.0 // head
        - two_rounded_corners(5.0)
}

/// `records` (profile `#30` among them) swept 1 m up as column `#100`. `prefix`
/// is the SI prefix of the length unit.
fn column(schema: &str, prefix: &str, records: &str) -> String {
    let depth = if prefix == "$" { "1." } else { "1000." };
    let predefined_type = if schema == "IFC2X3" { "" } else { ",$" };
    let lines = [
        format!("#1=IFCSIUNIT(*,.LENGTHUNIT.,{prefix},.METRE.);"),
        "#2=IFCUNITASSIGNMENT((#1));".to_string(),
        "#3=IFCPROJECT('0000000000000000000003',$,$,$,$,$,$,$,#2);".to_string(),
        "#4=IFCCARTESIANPOINT((0.,0.,0.));".to_string(),
        "#5=IFCAXIS2PLACEMENT3D(#4,$,$);".to_string(),
        "#6=IFCLOCALPLACEMENT($,#5);".to_string(),
        "#7=IFCDIRECTION((0.,0.,1.));".to_string(),
        records.to_string(),
        format!("#40=IFCEXTRUDEDAREASOLID(#30,#5,#7,{depth});"),
        "#41=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#40));".to_string(),
        "#42=IFCPRODUCTDEFINITIONSHAPE($,$,(#41));".to_string(),
        format!("#100=IFCCOLUMN('0000000000000000000100',$,$,$,$,#6,#42,${predefined_type});"),
    ];
    step_file(schema, &lines)
}

fn element_mesh(content: &str, id: u32) -> Mesh {
    let mut decoder = EntityDecoder::new(content);
    let router = GeometryRouter::with_units(content, &mut decoder);
    let element = decoder.decode_by_id(id).expect("decode element");
    router
        .process_element(&element, &mut decoder)
        .unwrap_or_else(|e| panic!("#{id} must get a mesh: {e}"))
}

/// The mesh of a column in millimetres with `records` as its profile.
fn mm_mesh(records: &str) -> Mesh {
    element_mesh(&column("IFC4", ".MILLI.", records), 100)
}

/// The outline of profile `#30`, or the reason it was refused.
fn outline(records: &str) -> Result<Profile2D, String> {
    let content = column("IFC4", ".MILLI.", records);
    let mut decoder = EntityDecoder::new(&content);
    let profile = decoder.decode_by_id(30).expect("decode profile");
    ProfileProcessor::new(IfcSchema::new())
        .process(&profile, &mut decoder, TessellationQuality::Medium)
        .map_err(|e| e.to_string())
}

/// The outline contains each of `corners`, and nothing outside their bounds.
fn assert_corners(profile: &Profile2D, corners: &[[f64; 2]], what: &str) {
    let near = |a: f64, b: f64| (a - b).abs() < 1e-3;
    for &[x, y] in corners {
        assert!(
            profile.outer.iter().any(|p| near(p.x, x) && near(p.y, y)),
            "{what}: no corner at ({x}, {y}) in {:?}",
            profile.outer
        );
    }
    for k in 0..2 {
        let lo = corners.iter().map(|c| c[k]).fold(f64::INFINITY, f64::min);
        let hi = corners.iter().map(|c| c[k]).fold(f64::NEG_INFINITY, f64::max);
        assert!(
            profile.outer.iter().all(|p| p[k] > lo - 1e-3 && p[k] < hi + 1e-3),
            "{what}: outline leaves {lo}..{hi} on axis {k}: {:?}",
            profile.outer
        );
    }
}

/// A closed outward solid of `area` (mm²) times one metre.
fn assert_solid(mesh: &Mesh, area: f64, what: &str) {
    assert!(is_watertight(mesh), "{what}: not a closed solid");
    assert_volume(mesh, area, what);
}

/// A signed volume of `area` (mm²) times one metre.
fn assert_volume(mesh: &Mesh, area: f64, what: &str) {
    let (actual, expected) = (signed_volume(mesh), area * 1e-6);
    assert!(
        (actual - expected).abs() < 2e-4 * expected,
        "{what}: volume {actual} m³, expected {expected} m³"
    );
}

/// Each profile type as record `#30`, with lengths multiplied by `unit`, and
/// its area in mm² at `unit` 1.
fn profiles(unit: f64) -> Vec<(&'static str, String, f64)> {
    let lengths = |values: &[f64]| {
        let texts: Vec<String> = values.iter().map(|v| format!("{:.6}", v * unit)).collect();
        texts.join(",")
    };
    vec![
        (
            "ellipse",
            format!("#30=IFCELLIPSEPROFILEDEF(.AREA.,$,$,{});", lengths(&[200.0, 100.0])),
            ellipse_area(200.0, 100.0),
        ),
        (
            "trapezium",
            format!(
                "#30=IFCTRAPEZIUMPROFILEDEF(.AREA.,$,$,{});",
                lengths(&[400.0, 200.0, 300.0, 100.0])
            ),
            90_000.0,
        ),
        (
            "centre line",
            format!(
                "#20=IFCCARTESIANPOINT((0.,0.));\n#21=IFCCARTESIANPOINT(({},0.));\n\
                 #22=IFCPOLYLINE((#20,#21));\n\
                 #30=IFCCENTERLINEPROFILEDEF(.AREA.,$,#22,{});",
                lengths(&[1000.0]),
                lengths(&[10.0])
            ),
            10_000.0,
        ),
        (
            "crane rail A",
            format!(
                "#30=IFCCRANERAILASHAPEPROFILEDEF(.AREA.,$,$,{},$);",
                lengths(&[85.0, 200.0, 6.0, 75.0, 40.0, 30.0, 45.0, 100.0, 8.0, 25.0, 12.0])
            ),
            rail_a_area(),
        ),
        (
            "crane rail F",
            format!(
                "#30=IFCCRANERAILFSHAPEPROFILEDEF(.AREA.,$,$,{},$);",
                lengths(&[80.0, 100.0, 5.0, 40.0, 30.0, 60.0, 15.0, 22.0])
            ),
            rail_f_area(),
        ),
    ]
}

#[test]
fn every_profile_type_becomes_a_solid_in_millimetres_and_metres() {
    for (prefix, unit) in [(".MILLI.", 1.0), ("$", 1e-3)] {
        for (name, record, area) in profiles(unit) {
            let mesh = element_mesh(&column("IFC2X3", prefix, &record), 100);
            assert_solid(&mesh, area, &format!("{name}, prefix {prefix}"));
        }
    }
}

#[test]
fn the_fixture_of_each_schema_gets_all_its_solids() {
    // Column #100 has the first profile, #200 the second and so on. The crane
    // rails left the schema with IFC4.
    for (content, count) in [
        (include_str!("fixtures/issue_15248_profiles_ifc2x3.ifc"), 5),
        (include_str!("fixtures/issue_15248_profiles_ifc4.ifc"), 3),
        (include_str!("fixtures/issue_15248_profiles_ifc4x3.ifc"), 3),
    ] {
        for (id, (name, _, area)) in (100..).step_by(100).zip(profiles(1.0)).take(count) {
            assert_solid(&element_mesh(content, id), area, name);
        }
    }
}

#[test]
fn a_trapezium_is_centred_on_its_bounding_box() {
    // The top starts 50 left of the bottom and ends 150 right of it.
    let record = "#30=IFCTRAPEZIUMPROFILEDEF(.AREA.,$,$,200.,400.,100.,-50.);";
    let corners = [[-150.0, -50.0], [50.0, -50.0], [200.0, 50.0], [-200.0, 50.0]];
    assert_corners(&outline(record).unwrap(), &corners, "wide top");
    assert_solid(&mm_mesh(record), 30_000.0, "wide top");
}

#[test]
fn position_places_the_profile() {
    let ellipse = "#20=IFCCARTESIANPOINT((1000.,500.));\n#21=IFCDIRECTION((0.,1.));\n\
                   #22=IFCAXIS2PLACEMENT2D(#20,#21);\n\
                   #30=IFCELLIPSEPROFILEDEF(.AREA.,$,#22,200.,100.);";
    let quarter_turned = [[900.0, 500.0], [1100.0, 500.0], [1000.0, 300.0], [1000.0, 700.0]];
    assert_corners(&outline(ellipse).unwrap(), &quarter_turned, "placed ellipse");
}

#[test]
fn a_crane_rail_has_its_outline_where_the_schema_puts_it() {
    let rail = "#30=IFCCRANERAILASHAPEPROFILEDEF(.AREA.,$,$,\
                85.,200.,$,75.,40.,30.,45.,100.,8.,25.,12.,$);";
    let half = [
        [100.0, -42.5],
        [100.0, -34.5],
        [50.0, -30.5],
        [22.5, -17.5],
        [22.5, 2.5],
        [37.5, 12.5],
        [37.5, 42.5],
    ];
    let whole: Vec<_> = half.iter().flat_map(|&[x, y]| [[x, y], [-x, y]]).collect();
    let profile = outline(rail).unwrap();
    assert_corners(&profile, &whole, "crane rail A");
    assert_eq!(profile.outer.len(), whole.len(), "no Radius, so no rounded corner");
}

#[test]
fn a_metre_crane_rail_keeps_max_radius_top_fillets() {
    // With OverallHeight = 1 and HeadDepth3 = Radius = 0.1 in metres,
    // `1.0 - (1.0 - 0.1)` is 1 ULP below 0.1 in f64; both rails must keep
    // their top fillets identically to millimetre scaling.
    let cases = [
        (
            "crane rail F",
            12,
            "#30=IFCCRANERAILFSHAPEPROFILEDEF(.AREA.,$,$,1.,0.4,0.1,0.2,0.1,0.2,0.15,0.22,$);",
            "#30=IFCCRANERAILFSHAPEPROFILEDEF(.AREA.,$,$,1000.,400.,100.,200.,100.,200.,150.,220.,$);",
            267_000.0 - two_rounded_corners(100.0),
        ),
        (
            "crane rail A",
            14,
            "#30=IFCCRANERAILASHAPEPROFILEDEF(.AREA.,$,$,1.,0.6,0.1,0.4,0.2,0.1,0.2,0.4,0.1,0.22,0.15,$);",
            "#30=IFCCRANERAILASHAPEPROFILEDEF(.AREA.,$,$,1000.,600.,100.,400.,200.,100.,200.,400.,100.,220.,150.,$);",
            292_000.0 - two_rounded_corners(100.0),
        ),
    ];
    for (name, sharp_corners, m_record, mm_record, area_mm2) in cases {
        let m_profile = outline(m_record).unwrap();
        let mm_profile = outline(mm_record).unwrap();
        assert!(
            m_profile.outer.len() > sharp_corners,
            "{name}: metre outline dropped its top fillets ({} vertices)",
            m_profile.outer.len()
        );
        assert_eq!(
            m_profile.outer.len(),
            mm_profile.outer.len(),
            "{name}: metre and millimetre outlines must have the same vertex count"
        );
        for (i, (m, mm)) in m_profile.outer.iter().zip(&mm_profile.outer).enumerate() {
            assert!(
                (m.x - mm.x * 1e-3).abs() < 1e-12 && (m.y - mm.y * 1e-3).abs() < 1e-12,
                "{name}: vertex {i} metre {m:?} differs from scaled mm {mm:?}"
            );
        }
        let m_mesh = element_mesh(&column("IFC2X3", "$", m_record), 100);
        let mm_mesh = element_mesh(&column("IFC2X3", ".MILLI.", mm_record), 100);
        assert_solid(&m_mesh, area_mm2, name);
        assert_solid(&mm_mesh, area_mm2, name);
    }
}
