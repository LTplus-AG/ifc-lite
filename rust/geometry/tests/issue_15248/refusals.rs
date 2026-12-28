// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Dimensions that describe no profile are refused, and the error names them.

use super::outline;

fn assert_refused(records: &str, reason: &str) {
    match outline(records) {
        Ok(profile) => panic!("{records} gave {:?}", profile.outer),
        Err(error) => assert!(error.contains(reason), "{records}: \"{error}\" lacks \"{reason}\""),
    }
}

#[test]
fn an_ellipse_without_extent_is_refused() {
    for (axes, reason) in [
        ("0.,100.", "SemiAxis1 must be a positive length"),
        ("200.,-100.", "SemiAxis2 must be a positive length"),
        ("200.,$", "missing SemiAxis2"),
    ] {
        assert_refused(&format!("#30=IFCELLIPSEPROFILEDEF(.AREA.,$,$,{axes});"), reason);
    }
}

#[test]
fn a_trapezium_without_extent_is_refused() {
    for (dimensions, reason) in [
        ("0.,200.,300.,0.", "BottomXDim must be a positive length"),
        ("400.,-200.,300.,0.", "TopXDim must be a positive length"),
        ("400.,200.,0.,0.", "YDim must be a positive length"),
        ("400.,200.,300.,$", "missing TopXOffset"),
    ] {
        assert_refused(&format!("#30=IFCTRAPEZIUMPROFILEDEF(.AREA.,$,$,{dimensions});"), reason);
    }
}

#[test]
fn a_centre_line_without_length_or_thickness_is_refused() {
    for (end, thickness, reason) in [
        ("1000.", "0.", "Thickness must be a positive length"),
        ("1000.", "-10.", "Thickness must be a positive length"),
        ("1000.", "$", "missing Thickness"),
        ("0.", "10.", "needs two distinct points"),
    ] {
        assert_refused(
            &format!(
                "#20=IFCCARTESIANPOINT((0.,0.));\n#21=IFCCARTESIANPOINT(({end},0.));\n\
                 #22=IFCPOLYLINE((#20,#21));\n\
                 #30=IFCCENTERLINEPROFILEDEF(.AREA.,$,#22,{thickness});"
            ),
            reason,
        );
    }
}

#[test]
fn crane_rail_dimensions_that_contradict_each_other_are_refused() {
    for (dimensions, reason) in [
        ("0.,200.,$,75.,40.,30.,45.,100.,8.,25.,12.", "OverallHeight must be a positive length"),
        ("85.,200.,$,75.,40.,30.,80.,100.,8.,25.,12.", "WebThickness 80 exceeds HeadWidth 75"),
        ("85.,200.,$,75.,40.,30.,45.,210.,8.,25.,12.", "BaseWidth4 210 exceeds BaseWidth2 200"),
        ("85.,200.,$,75.,40.,30.,45.,100.,8.,25.,30.", "BaseDepth3 30 exceeds BaseDepth2 25"),
        ("60.,200.,$,75.,40.,30.,45.,100.,8.,25.,12.", "leave no web"),
    ] {
        assert_refused(
            &format!("#30=IFCCRANERAILASHAPEPROFILEDEF(.AREA.,$,$,{dimensions},$);"),
            reason,
        );
    }
    for (dimensions, reason) in [
        ("80.,100.,$,40.,50.,60.,15.,22.", "HeadDepth3 50 exceeds HeadDepth2 40"),
        ("80.,100.,$,40.,30.,60.,25.,22.", "BaseDepth1 25 exceeds BaseDepth2 22"),
        ("80.,100.,$,40.,30.,-60.,15.,22.", "WebThickness must be a positive length"),
    ] {
        assert_refused(
            &format!("#30=IFCCRANERAILFSHAPEPROFILEDEF(.AREA.,$,$,{dimensions},$);"),
            reason,
        );
    }
}

/// `Radius` may be left out, which gives sharp corners. One that is given must
/// be a positive length.
#[test]
fn a_crane_rail_radius_that_is_given_must_be_positive() {
    let rail_a = |radius: &str| {
        format!(
            "#30=IFCCRANERAILASHAPEPROFILEDEF(.AREA.,$,$,\
             85.,200.,{radius},75.,40.,30.,45.,100.,8.,25.,12.,$);"
        )
    };
    let rail_f = |radius: &str| {
        format!(
            "#30=IFCCRANERAILFSHAPEPROFILEDEF(.AREA.,$,$,\
             80.,100.,{radius},40.,30.,60.,15.,22.,$);"
        )
    };
    for (radius, reason) in [
        ("0.", "Radius must be a positive length"),
        ("-5.", "Radius must be a positive length"),
        ("'5'", "Radius is not a number"),
        ("50.", "Radius 50 exceeds the head's limit of 30"),
    ] {
        assert_refused(&rail_a(radius), reason);
        assert_refused(&rail_f(radius), reason);
    }
    for (rail, corners) in [(rail_a("$"), 14), (rail_f("$"), 12)] {
        assert_eq!(outline(&rail).unwrap().outer.len(), corners, "sharp corners: {rail}");
    }
    for rail in [rail_a("30."), rail_f("30.")] {
        assert!(outline(&rail).is_ok(), "the largest radius: {rail}");
    }
}

/// A circle or ellipse under a centre line must have its radii, also when it is
/// trimmed or part of a composite curve. Each used to give a band of its own.
#[test]
fn a_centre_line_on_a_conic_without_a_radius_is_refused() {
    let trimmed = "#23=IFCTRIMMEDCURVE(#22,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(1.)),.T.,.PARAMETER.);";
    let composite = format!(
        "{trimmed}\n#24=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#23);\n\
         #25=IFCCOMPOSITECURVE((#24),.F.);"
    );
    let curves = [("whole", "", 22), ("trimmed", trimmed, 23), ("composite", composite.as_str(), 25)];
    let band = |conic: &str, records: &str, curve: u32| {
        format!(
            "#20=IFCCARTESIANPOINT((0.,0.));\n#21=IFCAXIS2PLACEMENT2D(#20,$);\n\
             #22={conic};\n{records}\n#30=IFCCENTERLINEPROFILEDEF(.AREA.,$,#{curve},10.);"
        )
    };
    for (name, records, curve) in curves {
        for (conic, reason) in [
            ("IFCCIRCLE(#21,-500.)", "Radius must be a positive length"),
            ("IFCCIRCLE(#21,0.)", "Radius must be a positive length"),
            ("IFCCIRCLE(#21,$)", "missing Radius"),
            ("IFCELLIPSE(#21,-500.,300.)", "SemiAxis1 must be a positive length"),
            ("IFCELLIPSE(#21,$,300.)", "missing SemiAxis1"),
            ("IFCELLIPSE(#21,500.,0.)", "SemiAxis2 must be a positive length"),
            ("IFCELLIPSE(#21,500.,$)", "missing SemiAxis2"),
        ] {
            assert_refused(&band(conic, records, curve), reason);
        }
        for conic in ["IFCCIRCLE(#21,500.)", "IFCELLIPSE(#21,500.,300.)"] {
            assert!(outline(&band(conic, records, curve)).is_ok(), "{name} {conic}");
        }
    }
}
