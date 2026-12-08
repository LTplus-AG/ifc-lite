// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcAnnotationFillArea` style extraction (#12726): the symbolic fill says
//! explicitly whether it is unstyled, a solid colour (black included) or a
//! hatch, instead of leaving the consumer to guess from a defaulted colour.

use ifc_lite_processing::{extract_symbolic_data, SymbolicFillStyle};

const HEAD: &str = "ISO-10303-21;HEADER;FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');FILE_NAME('f.ifc','2026-12-04T00:00:00',(''),(''),'x','x','');FILE_SCHEMA(('IFC4'));ENDSEC;DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);
#4=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);";
const TAIL: &str = "
#10=IFCCARTESIANPOINT((0.,0.));#11=IFCCARTESIANPOINT((4000.,0.));#12=IFCCARTESIANPOINT((4000.,4000.));#13=IFCCARTESIANPOINT((0.,4000.));
#20=IFCPOLYLINE((#10,#11,#12,#13,#10));#22=IFCANNOTATIONFILLAREA(#20,());
#30=IFCSHAPEREPRESENTATION(#3,'Annotation','Annotation2D',(#22));#31=IFCPRODUCTDEFINITIONSHAPE($,$,(#30));#32=IFCLOCALPLACEMENT($,#2);
#40=IFCANNOTATION('0000000000000000000001',$,'Fill',$,$,#32,#31);
ENDSEC;END-ISO-10303-21;";

const RADIAN_PROJECT: &str = "#5=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);#6=IFCUNITASSIGNMENT((#4,#5));#7=IFCPROJECT('0000000000000000000000',$,'p',$,$,$,$,(#3),#6);";
const DEGREE_PROJECT: &str = "#5=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);#8=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.017453292519943295),#5);#9=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);#50=IFCCONVERSIONBASEDUNIT(#9,.PLANEANGLEUNIT.,'DEGREE',#8);#6=IFCUNITASSIGNMENT((#4,#50));#7=IFCPROJECT('0000000000000000000000',$,'p',$,$,$,$,(#3),#6);";

/// The single fill's style for `units` + the style entities in `styles`
/// (a styled item `#25` on the fill is appended when `styled_by` is given).
fn style_of(units: &str, styles: &str, styled_by: Option<&str>) -> SymbolicFillStyle {
    style_of_placed(units, styles, styled_by, "")
}

/// [`style_of`] with the annotation placed by `placement`: entities that
/// replace the identity `#32` placement (`""` keeps it).
fn style_of_placed(
    units: &str,
    styles: &str,
    styled_by: Option<&str>,
    placement: &str,
) -> SymbolicFillStyle {
    let styled = styled_by
        .map(|s| format!("#25=IFCSTYLEDITEM(#22,({s}),$);"))
        .unwrap_or_default();
    let mut step = format!("{HEAD}{units}{styles}{styled}{TAIL}");
    if !placement.is_empty() {
        step = step.replace("#32=IFCLOCALPLACEMENT($,#2);", placement);
    }
    let data = extract_symbolic_data(&step.as_bytes()).expect("extraction completes");
    assert_eq!(data.fills.len(), 1, "one fill expected");
    let fill = &data.fills[0];
    // The derived flat fields must agree with `style`.
    match fill.style {
        SymbolicFillStyle::None => {
            assert!(!fill.has_hatching && fill.fill_color == [0.0, 0.0, 0.0, 1.0])
        }
        SymbolicFillStyle::Solid { rgba } => assert!(!fill.has_hatching && fill.fill_color == rgba),
        SymbolicFillStyle::Hatch {
            angle,
            spacing,
            line_rgba,
            ..
        } => {
            assert!(fill.has_hatching && fill.fill_color == line_rgba);
            assert!(fill.hatch_angle == angle && fill.hatch_spacing == spacing);
        }
    }
    fill.style
}

fn approx(a: f32, b: f32) -> bool {
    (a - b).abs() < 1e-5
}

#[test]
fn no_style_is_none_not_black() {
    assert_eq!(style_of(RADIAN_PROJECT, "", None), SymbolicFillStyle::None);
    // A fill style with no usable entry is no style either.
    let s = "#23=IFCFILLAREASTYLE('x',(#24),.F.);#24=IFCEXTERNALLYDEFINEDHATCHSTYLE($,'a',$);";
    assert_eq!(
        style_of(RADIAN_PROJECT, s, Some("#23")),
        SymbolicFillStyle::None
    );
}

#[test]
fn deliberate_solid_black_stays_solid() {
    let s = "#23=IFCCOLOURRGB($,0.,0.,0.);#24=IFCFILLAREASTYLE('k',(#23),.F.);";
    assert_eq!(
        style_of(RADIAN_PROJECT, s, Some("#24")),
        SymbolicFillStyle::Solid {
            rgba: [0.0, 0.0, 0.0, 1.0]
        }
    );
}

#[test]
fn predefined_draughting_colours_by_name() {
    for (name, rgb) in [
        ("black", [0., 0., 0.]),
        ("red", [1., 0., 0.]),
        ("green", [0., 1., 0.]),
        ("blue", [0., 0., 1.]),
        ("yellow", [1., 1., 0.]),
        ("magenta", [1., 0., 1.]),
        ("cyan", [0., 1., 1.]),
        ("white", [1., 1., 1.]),
    ] {
        let s = format!(
            "#23=IFCDRAUGHTINGPREDEFINEDCOLOUR('{name}');#24=IFCFILLAREASTYLE('p',(#23),.F.);"
        );
        assert_eq!(
            style_of(RADIAN_PROJECT, &s, Some("#24")),
            SymbolicFillStyle::Solid {
                rgba: [rgb[0], rgb[1], rgb[2], 1.0]
            },
            "{name}"
        );
    }
    let bad = "#23=IFCDRAUGHTINGPREDEFINEDCOLOUR('orange');#24=IFCFILLAREASTYLE('p',(#23),.F.);";
    assert_eq!(
        style_of(RADIAN_PROJECT, bad, Some("#24")),
        SymbolicFillStyle::None
    );
}

#[test]
fn colour_found_in_a_mixed_list_and_through_an_assignment_wrapper() {
    let s = "#21=IFCEXTERNALLYDEFINEDHATCHSTYLE($,'a',$);#23=IFCCOLOURRGB($,0.2,0.4,0.6);\
             #24=IFCFILLAREASTYLE('m',(#21,#23),.F.);#26=IFCPRESENTATIONSTYLEASSIGNMENT((#24));";
    assert_eq!(
        style_of(RADIAN_PROJECT, s, Some("#26")),
        SymbolicFillStyle::Solid {
            rgba: [0.2, 0.4, 0.6, 1.0]
        }
    );
}

fn hatch_entities(start: &str, angle: &str, curve_colour: &str) -> String {
    format!(
        "#60=IFCDRAUGHTINGPREDEFINEDCOLOUR('red');#61=IFCCOLOURRGB($,0.,0.5,0.);\
         #62=IFCCURVESTYLE($,$,$,{curve_colour},.F.);\
         #63=IFCDIRECTION((1.,1.));#64=IFCVECTOR(#63,200.);#65=IFCONEDIRECTIONREPEATFACTOR(#64);\
         #66=IFCDIRECTION((0.,1.));#67=IFCVECTOR(#66,150.);#68=IFCONEDIRECTIONREPEATFACTOR(#67);\
         #69=IFCFILLAREASTYLEHATCHING(#62,{start},$,$,{angle});\
         #24=IFCFILLAREASTYLE('h',(#69),.F.);"
    )
}

#[test]
fn hatch_positive_length_radian_project() {
    // IFC +30deg (0.5235988 rad) in a RADIAN project; the plan frame flips Y.
    let s = hatch_entities(
        "IFCPOSITIVELENGTHMEASURE(100.)",
        "0.5235987755982988",
        "#60",
    );
    let SymbolicFillStyle::Hatch {
        angle,
        spacing,
        line_rgba,
        ..
    } = style_of(RADIAN_PROJECT, &s, Some("#24"))
    else {
        panic!("hatch expected")
    };
    assert!(approx(angle, -0.5235988), "{angle}");
    assert!(approx(spacing, 0.1), "{spacing}"); // 100 mm
    assert_eq!(line_rgba, [1.0, 0.0, 0.0, 1.0]); // via a predefined colour
}

#[test]
fn hatch_angle_follows_the_project_plane_angle_unit() {
    let s = hatch_entities("IFCPOSITIVELENGTHMEASURE(100.)", "45.", "#61");
    let SymbolicFillStyle::Hatch {
        angle, line_rgba, ..
    } = style_of(DEGREE_PROJECT, &s, Some("#24"))
    else {
        panic!("hatch expected")
    };
    assert!(approx(angle, -std::f32::consts::FRAC_PI_4), "{angle}");
    assert_eq!(line_rgba, [0.0, 0.5, 0.0, 1.0]);
    // The same number in a radian project is 45 rad, not 45 degrees.
    let SymbolicFillStyle::Hatch { angle: rad, .. } = style_of(RADIAN_PROJECT, &s, Some("#24"))
    else {
        panic!()
    };
    assert!(!approx(rad, angle));
}

#[test]
fn hatch_repeat_factor_is_the_perpendicular_distance() {
    // Offset 150 mm along +Y for lines along +X: perpendicular, 0.15 m.
    let s = hatch_entities("#68", "0.", "#61");
    let SymbolicFillStyle::Hatch { spacing, angle, .. } = style_of(RADIAN_PROJECT, &s, Some("#24"))
    else {
        panic!()
    };
    assert!(approx(spacing, 0.15), "{spacing}");
    assert!(approx(angle, 0.0));
    // Offset 200 mm along (1,1)/sqrt2 for lines along +X: 200/sqrt2 mm.
    let s = hatch_entities("#65", "0.", "#61");
    let SymbolicFillStyle::Hatch { spacing, .. } = style_of(RADIAN_PROJECT, &s, Some("#24")) else {
        panic!()
    };
    assert!(approx(spacing, 0.2 / std::f32::consts::SQRT_2), "{spacing}");
}

/// IFC4 / IFC4.3 `IfcFillAreaStyle` (the definition shipped with the schema
/// documentation): "If an instance of IfcColour is assigned in addition to the
/// set of FillStyles, it provides the background colour for the hatching."
/// So the colour never paints the lines.
#[test]
fn a_colour_beside_hatching_is_its_background_not_its_line() {
    // Curve style WITHOUT a colour: the lines are black, the colour is behind them.
    let s = format!(
        "{}#23=IFCCOLOURRGB($,0.,0.,1.);#24=IFCFILLAREASTYLE('h',(#23,#69),.F.);",
        hatch_entities("IFCPOSITIVELENGTHMEASURE(100.)", "0.", "$")
            .replace("#24=IFCFILLAREASTYLE('h',(#69),.F.);", "")
    );
    let SymbolicFillStyle::Hatch {
        line_rgba,
        background_rgba,
        ..
    } = style_of(RADIAN_PROJECT, &s, Some("#24"))
    else {
        panic!()
    };
    assert_eq!(line_rgba, [0.0, 0.0, 0.0, 1.0]);
    assert_eq!(background_rgba, Some([0.0, 0.0, 1.0, 1.0]));

    // Curve style WITH a colour: each keeps its own, in either list order.
    for list in ["(#23,#69)", "(#69,#23)"] {
        let s = format!(
            "{}#23=IFCCOLOURRGB($,0.,0.,1.);#24=IFCFILLAREASTYLE('h',{list},.F.);",
            hatch_entities("IFCPOSITIVELENGTHMEASURE(100.)", "0.", "#60")
                .replace("#24=IFCFILLAREASTYLE('h',(#69),.F.);", "")
        );
        let SymbolicFillStyle::Hatch {
            line_rgba,
            background_rgba,
            ..
        } = style_of(RADIAN_PROJECT, &s, Some("#24"))
        else {
            panic!()
        };
        assert_eq!(line_rgba, [1.0, 0.0, 0.0, 1.0], "{list}");
        assert_eq!(background_rgba, Some([0.0, 0.0, 1.0, 1.0]), "{list}");
    }

    // No colour beside it: nothing behind the lines.
    let s = hatch_entities("IFCPOSITIVELENGTHMEASURE(100.)", "0.", "#60");
    let SymbolicFillStyle::Hatch {
        background_rgba, ..
    } = style_of(RADIAN_PROJECT, &s, Some("#24"))
    else {
        panic!()
    };
    assert_eq!(background_rgba, None);
}

/// A placement turning the annotation by `deg` about Z (the local X axis
/// points along `(cos, sin, 0)`).
fn rotated_placement(deg: f64) -> String {
    let (s, c) = deg.to_radians().sin_cos();
    format!(
        "#90=IFCDIRECTION(({c:.12},{s:.12},0.));#91=IFCAXIS2PLACEMENT3D(#1,$,#90);#32=IFCLOCALPLACEMENT($,#91);"
    )
}

/// The hatch angle is measured from the annotation's LOCAL X axis, so a
/// rotated `IfcLocalPlacement` turns the lines in the plan frame: the IFC
/// direction is `placement + local angle` and the plan frame flips Y. A bare
/// `-angle` (the identity-placement answer) would ignore the placement.
#[test]
fn hatch_angle_follows_the_placement_rotation() {
    for (placement_deg, local_deg) in [
        (0.0, 20.0),
        (90.0, 20.0),
        (30.0, 20.0),
        (30.0, 0.0),
        (-45.0, 60.0),
    ] {
        let s = hatch_entities(
            "IFCPOSITIVELENGTHMEASURE(100.)",
            &format!("{:.12}", f64::to_radians(local_deg)),
            "#60",
        );
        let SymbolicFillStyle::Hatch { angle, spacing, .. } = style_of_placed(
            RADIAN_PROJECT,
            &s,
            Some("#24"),
            &rotated_placement(placement_deg),
        ) else {
            panic!("hatch expected")
        };
        let expected = -f64::to_radians(placement_deg + local_deg);
        assert!(
            approx(angle, expected as f32),
            "placement {placement_deg} + local {local_deg}: plan angle {angle}, expected {expected}"
        );
        assert!(
            approx(spacing, 0.1),
            "spacing is not turned by the placement: {spacing}"
        );
    }
}

/// An offset vector is in the annotation's local axes, like the angle, so a
/// rotated placement must not change the perpendicular distance.
#[test]
fn hatch_repeat_factor_spacing_is_unchanged_by_the_placement() {
    let s = hatch_entities("#68", "0.", "#61");
    for deg in [0.0, 30.0, 90.0] {
        let SymbolicFillStyle::Hatch { spacing, .. } =
            style_of_placed(RADIAN_PROJECT, &s, Some("#24"), &rotated_placement(deg))
        else {
            panic!()
        };
        assert!(approx(spacing, 0.15), "{deg}: {spacing}");
    }
}

/// IFC4 `IfcHatchLineDistanceSelect` takes an `IfcVector` directly; the
/// repeat-factor wrapper is the older spelling.
#[test]
fn hatch_distance_accepts_an_ifc_vector_directly() {
    let s = hatch_entities("#67", "0.", "#61"); // #67 = vector (0,1) x 150 mm
    let SymbolicFillStyle::Hatch { spacing, .. } = style_of(RADIAN_PROJECT, &s, Some("#24")) else {
        panic!("hatch expected")
    };
    assert!(approx(spacing, 0.15), "{spacing}");

    // Equivalent direction ratios with extreme exponents must not underflow/overflow when normalized.
    for dir in ["(0.,1.E-200)", "(0.,1.E200)"] {
        let extreme = s.replace("#66=IFCDIRECTION((0.,1.));", &format!("#66=IFCDIRECTION({dir});"));
        let SymbolicFillStyle::Hatch { spacing, .. } =
            style_of(RADIAN_PROJECT, &extreme, Some("#24"))
        else {
            panic!("hatch expected for {dir}");
        };
        assert!(approx(spacing, 0.15), "{dir}: {spacing}");
    }
}

/// A one-component direction is malformed, not `(x, 0)`: with lines along +Y
/// it would read as a perpendicular offset and draw a hatch from bad data.
#[test]
fn hatch_distance_refuses_a_malformed_direction() {
    let s = hatch_entities("#68", "1.5707963267948966", "#61")
        .replace("#66=IFCDIRECTION((0.,1.));", "#66=IFCDIRECTION((1.));");
    assert_eq!(
        style_of(RADIAN_PROJECT, &s, Some("#24")),
        SymbolicFillStyle::None
    );
}

/// A repeat factor whose `RepeatFactor` is not an `IfcVector` is malformed:
/// the hatch is undrawable and the colour beside it still paints the region.
#[test]
fn repeat_factor_wrapping_a_non_vector_falls_back_to_the_colour() {
    let s = format!(
        "{}#23=IFCCOLOURRGB($,1.,0.,0.);#24=IFCFILLAREASTYLE('h',(#69,#23),.F.);",
        hatch_entities("#68", "0.", "$")
            .replace("#68=IFCONEDIRECTIONREPEATFACTOR(#67);", "#68=IFCONEDIRECTIONREPEATFACTOR(#66);")
            .replace("#24=IFCFILLAREASTYLE('h',(#69),.F.);", "")
    );
    assert_eq!(
        style_of(RADIAN_PROJECT, &s, Some("#24")),
        SymbolicFillStyle::Solid {
            rgba: [1.0, 0.0, 0.0, 1.0]
        }
    );
}

#[test]
fn undrawable_hatching_falls_back_to_the_colour() {
    let s = format!(
        "{}#23=IFCCOLOURRGB($,1.,0.,0.);#24=IFCFILLAREASTYLE('h',(#69,#23),.F.);",
        hatch_entities("IFCPOSITIVELENGTHMEASURE(0.)", "0.", "$")
            .replace("#24=IFCFILLAREASTYLE('h',(#69),.F.);", "")
    );
    assert_eq!(
        style_of(RADIAN_PROJECT, &s, Some("#24")),
        SymbolicFillStyle::Solid {
            rgba: [1.0, 0.0, 0.0, 1.0]
        }
    );
}

#[test]
fn hatch_spacing_follows_mapped_item_uniform_and_non_uniform_scale() {
    let mapped = |op: &str, start: &str, angle: &str| {
        let s = hatch_entities(start, angle, "#60");
        let styled = "#25=IFCSTYLEDITEM(#22,(#24),$);";
        let map = format!(
            "#80=IFCREPRESENTATIONMAP(#2,#30);{op}#82=IFCMAPPEDITEM(#80,#81);\
             #83=IFCSHAPEREPRESENTATION(#3,'Annotation','MappedRepresentation',(#82));\
             #84=IFCPRODUCTDEFINITIONSHAPE($,$,(#83));"
        );
        let step = format!("{HEAD}{RADIAN_PROJECT}{s}{styled}{TAIL}")
            .replace(
                "#31=IFCPRODUCTDEFINITIONSHAPE($,$,(#30));",
                &map,
            )
            .replace(
                "#40=IFCANNOTATION('0000000000000000000001',$,'Fill',$,$,#32,#31);",
                "#40=IFCANNOTATION('0000000000000000000001',$,'Fill',$,$,#32,#84);",
            );
        let data = extract_symbolic_data(step.as_bytes()).expect("extraction completes");
        assert_eq!(data.fills.len(), 1);
        let SymbolicFillStyle::Hatch { spacing, .. } = data.fills[0].style else {
            panic!("hatch expected: {:?}", data.fills[0].style);
        };
        spacing
    };

    // Uniform scale 2x: 100 mm -> 0.2 m, repeat-factor 150 mm -> 0.3 m.
    let uniform = "#81=IFCCARTESIANTRANSFORMATIONOPERATOR2D($,$,#10,2.);";
    let s1 = mapped(uniform, "IFCPOSITIVELENGTHMEASURE(100.)", "0.");
    assert!(approx(s1, 0.2), "uniform positive length: {s1}");
    let s2 = mapped(uniform, "#68", "0.");
    assert!(approx(s2, 0.3), "uniform repeat factor: {s2}");

    // Non-uniform scale (sx=2, sy=3):
    // - horizontal lines (angle 0): perpendicular offset along Y scales by sy=3 (100 mm -> 0.3 m).
    let non_uniform = "#81=IFCCARTESIANTRANSFORMATIONOPERATOR2DNONUNIFORM($,$,#10,2.,3.);";
    let s3 = mapped(non_uniform, "IFCPOSITIVELENGTHMEASURE(100.)", "0.");
    assert!(approx(s3, 0.3), "non-uniform horizontal: {s3}");
    // - 45 deg lines: transformed perpendicular distance is 0.1 * (2*3) / sqrt((2^2 + 3^2)/2).
    let expected_45 = (0.1_f64 * 6.0 / (13.0_f64 / 2.0).sqrt()) as f32;
    let s4 = mapped(
        non_uniform,
        "IFCPOSITIVELENGTHMEASURE(100.)",
        &format!("{:.15}", std::f64::consts::FRAC_PI_4),
    );
    assert!(approx(s4, expected_45), "non-uniform 45deg: {s4} vs {expected_45}");
}

#[test]
fn hatch_spacing_overflowing_or_underflowing_f32_falls_back_to_colour() {
    for extreme in ["IFCPOSITIVELENGTHMEASURE(1.E-50)", "IFCPOSITIVELENGTHMEASURE(1.E45)"] {
        let s = format!(
            "{}#23=IFCCOLOURRGB($,0.,1.,0.);#24=IFCFILLAREASTYLE('h',(#69,#23),.F.);",
            hatch_entities(extreme, "0.", "$")
                .replace("#24=IFCFILLAREASTYLE('h',(#69),.F.);", "")
        );
        assert_eq!(
            style_of(RADIAN_PROJECT, &s, Some("#24")),
            SymbolicFillStyle::Solid {
                rgba: [0.0, 1.0, 0.0, 1.0]
            },
            "{extreme}"
        );
    }
}
