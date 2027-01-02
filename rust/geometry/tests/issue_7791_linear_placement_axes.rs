// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #7791 item 2: `IfcAxis2PlacementLinear.Axis` / `RefDirection` (attributes 1
//! and 2) were never read, so every authored rotation was dropped. IFC4X3
//! expresses both in the curve frame at the `Location` (X along the tangent,
//! Y left of travel, Z vertical).

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::GeometryRouter;

fn frame(axis: &str, ref_direction: &str) -> Result<[f64; 16], String> {
    // A straight basis curve along +X: tangent +X, left +Y, vertical +Z.
    let src = format!(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCCARTESIANPOINT((100.,0.,0.));\n\
         #3=IFCPOLYLINE((#1,#2));\n\
         #4=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(10.),$,$,$,#3);\n\
         #5=IFCDIRECTION((0.,1.,0.));\n#6=IFCDIRECTION((0.,0.,1.));\n#7=IFCDIRECTION((0.,0.,0.));\n\
         #8=IFCAXIS2PLACEMENTLINEAR(#4,{axis},{ref_direction});\n\
         #9=IFCLINEARPLACEMENT($,#8,$);\n"
    );
    let mut decoder = EntityDecoder::new(&src);
    let router = GeometryRouter::new();
    let placement = decoder.decode_by_id(9).unwrap();
    router
        .resolve_linear_placement_local_strict(&placement, &mut decoder)
        .map_err(|e| e.to_string())
}

fn col(m: &[f64; 16], c: usize) -> [f64; 3] {
    [m[c * 4], m[c * 4 + 1], m[c * 4 + 2]]
}

fn assert_vec(got: [f64; 3], want: [f64; 3], what: &str) {
    assert!(
        got.iter().zip(want).all(|(g, w)| (g - w).abs() < 1e-9),
        "{what}: got {got:?}, want {want:?}"
    );
}

#[test]
fn default_frame_is_the_curve_frame() {
    let m = frame("$", "$").unwrap();
    assert_vec(col(&m, 0), [1., 0., 0.], "x");
    assert_vec(col(&m, 1), [0., 1., 0.], "y");
    assert_vec(col(&m, 2), [0., 0., 1.], "z");
    assert_vec(col(&m, 3), [10., 0., 0.], "origin");
}

#[test]
fn axis_is_the_local_z_in_the_curve_frame() {
    // Axis = curve-frame +Y (left of travel, world +Y): local Z becomes world
    // +Y, X stays on the tangent, Y = Z x X = -world Z.
    let m = frame("#5", "$").unwrap();
    assert_vec(col(&m, 0), [1., 0., 0.], "x");
    assert_vec(col(&m, 1), [0., 0., -1.], "y");
    assert_vec(col(&m, 2), [0., 1., 0.], "z");
    assert_vec(col(&m, 3), [10., 0., 0.], "origin is unchanged by Axis");
}

#[test]
fn ref_direction_is_the_local_x_in_the_curve_frame() {
    // RefDirection = curve-frame +Y: local X becomes world +Y, Z stays up,
    // Y = Z x X = -world X.
    let m = frame("$", "#5").unwrap();
    assert_vec(col(&m, 0), [0., 1., 0.], "x");
    assert_vec(col(&m, 1), [-1., 0., 0.], "y");
    assert_vec(col(&m, 2), [0., 0., 1.], "z");
}

#[test]
fn zero_length_direction_is_unresolvable_not_silently_dropped() {
    assert!(frame("#7", "$").is_err());
    assert!(frame("$", "#7").is_err());
}

/// Horizontal `DistanceAlong` along an `IfcGradientCurve` whose final circular
/// profile (radius 10 m, level start, 5π m of arc) ends vertical at horizontal
/// station 10 m lands on the arc at `(s, 0, 100 + R - sqrt(R² - s²))` and
/// stays finite right at the vertical end (`s = 10`).
#[test]
fn distance_along_a_gradient_curve_reaches_its_vertical_end() {
    let radius = 10.0_f64;
    for station in [5.0, 9.9, 10.0] {
        let src = format!(
            "#1=IFCCARTESIANPOINT((0.,0.));\n#2=IFCDIRECTION((1.,0.));\n#3=IFCVECTOR(#2,1.);\n\
             #4=IFCLINE(#1,#3);\n#5=IFCAXIS2PLACEMENT2D(#1,#2);\n\
             #6=IFCCURVESEGMENT(.CONTINUOUS.,#5,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(10.),#4);\n\
             #7=IFCCOMPOSITECURVE((#6),.F.);\n#8=IFCCARTESIANPOINT((0.,100.));\n\
             #9=IFCAXIS2PLACEMENT2D(#8,#2);\n#10=IFCCIRCLE(#5,10.);\n\
             #11=IFCCURVESEGMENT(.CONTINUOUS.,#9,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(15.707963267948966),#10);\n\
             #12=IFCGRADIENTCURVE((#11),.F.,#7,$);\n\
             #13=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({station:?}),$,$,$,#12);\n\
             #14=IFCAXIS2PLACEMENTLINEAR(#13,$,$);\n#15=IFCLINEARPLACEMENT($,#14,$);\n"
        );
        let mut decoder = EntityDecoder::new(&src);
        let placement = decoder.decode_by_id(15).unwrap();
        let m = GeometryRouter::new()
            .resolve_linear_placement_local_strict(&placement, &mut decoder)
            .unwrap();
        assert!(m.iter().all(|v| v.is_finite()), "{station}: {m:?}");
        let dz = radius * (1.0 - (1.0 - (station / radius).powi(2)).max(0.0).sqrt());
        let want = [station, 0.0, 100.0 + dz];
        let got = col(&m, 3);
        assert!(
            got.iter().zip(want).all(|(g, w)| (g - w).abs() < 1e-4),
            "{station}: got {got:?}, want {want:?}"
        );
    }
}

/// Inline IFC4X3 model: a 1 mm cube placed via `IfcLinearPlacement` at
/// `DistanceAlong = 500 m` on a constant-grade `IfcGradientCurve` over either
/// a straight `+X` base curve or a left-turning `R = 500 m` circular arc.
fn gradient_cube_ifc(arc_radius: Option<f64>, grade: f64) -> String {
    let base_parent = match arc_radius {
        Some(r) => format!("#27=IFCCIRCLE(#26,{r:?});"),
        None => "#27=IFCVECTOR(#29,1.);\n#28=IFCLINE(#25,#27);".to_string(),
    };
    let base_ref = if arc_radius.is_some() { "#27" } else { "#28" };
    let inv = 1.0 / (1.0 + grade * grade).sqrt();
    let v_len = 600.0 * (1.0 + grade * grade).sqrt();
    format!(
        "ISO-10303-21;\nHEADER;\n\
         FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');\n\
         FILE_NAME('gradient_case','2026-01-01T00:00:00',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
         #1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #2=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n\
         #3=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);\n\
         #4=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);\n\
         #5=IFCUNITASSIGNMENT((#1,#2,#3,#4));\n\
         #6=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #7=IFCAXIS2PLACEMENT3D(#6,$,$);\n\
         #8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#7,$);\n\
         #9=IFCPROJECT('1000000000000000000001',$,'P',$,$,$,$,(#8),#5);\n\
         #25=IFCCARTESIANPOINT((0.,0.));\n\
         #26=IFCAXIS2PLACEMENT2D(#25,$);\n\
         #29=IFCDIRECTION((1.,0.));\n\
         #30=IFCAXIS2PLACEMENT2D(#25,#29);\n\
         {base_parent}\n\
         #31=IFCCURVESEGMENT(.CONTINUOUS.,#30,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(600.),{base_ref});\n\
         #32=IFCCOMPOSITECURVE((#31),.F.);\n\
         #34=IFCDIRECTION(({inv:?},{vy:?}));\n\
         #35=IFCAXIS2PLACEMENT2D(#25,#34);\n\
         #38=IFCVECTOR(#29,1.);\n\
         #39=IFCLINE(#25,#38);\n\
         #40=IFCCURVESEGMENT(.CONTINUOUS.,#35,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE({v_len:?}),#39);\n\
         #41=IFCGRADIENTCURVE((#40),.F.,#32,$);\n\
         #44=IFCRECTANGLEPROFILEDEF(.AREA.,$,#26,0.001,0.001);\n\
         #45=IFCCARTESIANPOINT((0.,0.,-0.0005));\n\
         #46=IFCAXIS2PLACEMENT3D(#45,$,$);\n\
         #47=IFCDIRECTION((0.,0.,1.));\n\
         #48=IFCEXTRUDEDAREASOLID(#44,#46,#47,0.001);\n\
         #49=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(500.),$,$,$,#41);\n\
         #50=IFCAXIS2PLACEMENTLINEAR(#49,$,$);\n\
         #51=IFCLINEARPLACEMENT($,#50,$);\n\
         #52=IFCSHAPEREPRESENTATION(#8,'Body','SweptSolid',(#48));\n\
         #53=IFCPRODUCTDEFINITIONSHAPE($,$,(#52));\n\
         #54=IFCBUILDINGELEMENTPROXY('1000000000000000000008',$,'X',$,$,#51,#53,$,$);\n\
         ENDSEC;\nEND-ISO-10303-21;\n",
        vy = grade * inv,
    )
}

/// `IfcLinearPlacement` on a sloping `IfcGradientCurve` measures `DistanceAlong`
/// along the horizontal `BaseCurve` (straight and `R = 500 m` arc at 0 %, 1 %
/// and 5 % slope). Measuring along the 3D slope shifted the cube by 25.0 mm at
/// 1 % and 624.6 mm at 5 %.
#[test]
fn linear_placement_on_sloping_gradient_curve_uses_horizontal_distance() {
    let cases = [
        ("straight 0%", None, 0.0, [500.0, 0.0, 0.0]),
        ("straight 1%", None, 0.01, [500.0, 0.0, 5.0]),
        ("straight 5%", None, 0.05, [500.0, 0.0, 25.0]),
        ("arc 0%", Some(500.0), 0.0, [500.0 * 1.0_f64.sin(), 500.0 * (1.0 - 1.0_f64.cos()), 0.0]),
        ("arc 1%", Some(500.0), 0.01, [500.0 * 1.0_f64.sin(), 500.0 * (1.0 - 1.0_f64.cos()), 5.0]),
        ("arc 5%", Some(500.0), 0.05, [500.0 * 1.0_f64.sin(), 500.0 * (1.0 - 1.0_f64.cos()), 25.0]),
    ];
    for (label, radius, grade, want) in cases {
        let src = gradient_cube_ifc(radius, grade);
        let index = ifc_lite_core::build_entity_index(&src);
        let mut decoder = EntityDecoder::with_index(&src, index);
        let router = GeometryRouter::with_units(&src, &mut decoder);

        let placement = decoder.decode_by_id(51).unwrap();
        let m = router.resolve_linear_placement_local_strict(&placement, &mut decoder).unwrap();
        let origin = col(&m, 3);
        let err_origin = ((origin[0] - want[0]).powi(2)
            + (origin[1] - want[1]).powi(2)
            + (origin[2] - want[2]).powi(2))
        .sqrt();
        assert!(err_origin < 2e-4, "{label} placement origin {origin:?} vs {want:?} (err = {:.3} mm)", err_origin * 1e3);

        let elem = decoder.decode_by_id(54).unwrap();
        let mesh = router.process_element(&elem, &mut decoder).unwrap();
        let (lo, hi) = mesh.bounds();
        let center = [
            mesh.origin[0] + ((lo.x + hi.x) * 0.5) as f64,
            mesh.origin[1] + ((lo.y + hi.y) * 0.5) as f64,
            mesh.origin[2] + ((lo.z + hi.z) * 0.5) as f64,
        ];
        let err_mesh = ((center[0] - want[0]).powi(2)
            + (center[1] - want[1]).powi(2)
            + (center[2] - want[2]).powi(2))
        .sqrt();
        assert!(err_mesh < 2e-4, "{label} mesh center {center:?} vs {want:?} (err = {:.3} mm)", err_mesh * 1e3);
    }
}
