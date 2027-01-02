// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The new profile types as parents and parts of other profiles.

use super::{assert_corners, assert_solid, ellipse_area, mm_mesh, outline};

/// Leans to the right: its left side is vertical.
const TRAPEZIUM: &str = "#20=IFCTRAPEZIUMPROFILEDEF(.AREA.,$,$,400.,200.,300.,0.);\n";

#[test]
fn a_mirrored_trapezium_leans_the_other_way() {
    let records = format!("{TRAPEZIUM}#30=IFCMIRROREDPROFILEDEF(.AREA.,$,#20,$,$);");
    let corners = [[-200.0, -150.0], [200.0, -150.0], [200.0, 150.0], [0.0, 150.0]];
    assert_corners(&outline(&records).unwrap(), &corners, "mirrored");
    assert_solid(&mm_mesh(&records), 90_000.0, "mirrored");
}

#[test]
fn a_derived_centre_line_is_scaled_and_moved() {
    let records = "#20=IFCCARTESIANPOINT((0.,0.));\n#21=IFCCARTESIANPOINT((1000.,0.));\n\
                   #22=IFCPOLYLINE((#20,#21));\n\
                   #23=IFCCENTERLINEPROFILEDEF(.AREA.,$,#22,10.);\n\
                   #24=IFCCARTESIANPOINT((100.,300.));\n\
                   #25=IFCCARTESIANTRANSFORMATIONOPERATOR2D($,$,#24,2.);\n\
                   #30=IFCDERIVEDPROFILEDEF(.AREA.,$,#23,#25,$);";
    let corners = [[100.0, 290.0], [2100.0, 290.0], [2100.0, 310.0], [100.0, 310.0]];
    assert_corners(&outline(records).unwrap(), &corners, "derived");
    assert_solid(&mm_mesh(records), 40_000.0, "derived");
}

#[test]
fn a_composite_keeps_every_part() {
    let records = format!(
        "{TRAPEZIUM}#21=IFCCARTESIANPOINT((1000.,0.));\n#22=IFCAXIS2PLACEMENT2D(#21,$);\n\
         #23=IFCELLIPSEPROFILEDEF(.AREA.,$,#22,200.,100.);\n\
         #24=IFCCARTESIANPOINT((0.,500.));\n#25=IFCCARTESIANPOINT((1000.,500.));\n\
         #26=IFCPOLYLINE((#24,#25));\n\
         #27=IFCCENTERLINEPROFILEDEF(.AREA.,$,#26,10.);\n\
         #30=IFCCOMPOSITEPROFILEDEF(.AREA.,$,(#20,#23,#27),$);"
    );
    let area = 90_000.0 + ellipse_area(200.0, 100.0) + 10_000.0;
    assert_solid(&mm_mesh(&records), area, "composite");
}
