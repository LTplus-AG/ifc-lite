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
    let styled = styled_by
        .map(|s| format!("#25=IFCSTYLEDITEM(#22,({s}),$);"))
        .unwrap_or_default();
    let step = format!("{HEAD}{units}{styles}{styled}{TAIL}");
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

#[test]
fn hatch_wins_over_a_colour_which_is_its_line_fallback() {
    // Curve style with no colour: the FillStyles colour paints the lines.
    let s = format!(
        "{}#23=IFCCOLOURRGB($,0.,0.,1.);#24=IFCFILLAREASTYLE('h',(#23,#69),.F.);",
        hatch_entities("IFCPOSITIVELENGTHMEASURE(100.)", "0.", "$")
            .replace("#24=IFCFILLAREASTYLE('h',(#69),.F.);", "")
    );
    let SymbolicFillStyle::Hatch { line_rgba, .. } = style_of(RADIAN_PROJECT, &s, Some("#24"))
    else {
        panic!()
    };
    assert_eq!(line_rgba, [0.0, 0.0, 1.0, 1.0]);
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
