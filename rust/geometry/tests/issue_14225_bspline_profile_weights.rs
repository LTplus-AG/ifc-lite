// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14225, #14262: an area profile's rational B-spline arc is the same arc
//! when its weights all share a huge factor or its knot range is tiny. Both
//! made the arc's samples non-finite or put them on the origin.
//!
//! The profile is the square x, y in [1, 3] whose corner towards the origin
//! is rounded by a quarter circle of radius 1 about (2, 2), extruded 1:
//! volume 3 + pi/4.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::kernel::mesh_volume::mesh_volume;
use ifc_lite_geometry::GeometryRouter;
use std::f64::consts::FRAC_PI_4;

fn volume(weights: &str, knot_end: &str) -> f64 {
    let data = format!(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCDIRECTION((0.,0.,1.));\n#3=IFCDIRECTION((1.,0.,0.));\n\
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n\
#30=IFCCARTESIANPOINTLIST2D(((3.,1.),(3.,3.),(1.,3.),(1.,2.)));\n#31=IFCINDEXEDPOLYCURVE(#30,$,.F.);\n\
#32=IFCCARTESIANPOINT((1.,2.));\n#33=IFCCARTESIANPOINT((1.,1.));\n#34=IFCCARTESIANPOINT((2.,1.));\n\
#35=IFCRATIONALBSPLINECURVEWITHKNOTS(2,(#32,#33,#34),.CIRCULAR_ARC.,.F.,.F.,(3,3),(0.,{knot_end}),\
.PIECEWISE_BEZIER_KNOTS.,{weights});\n\
#36=IFCCARTESIANPOINTLIST2D(((2.,1.),(3.,1.)));\n#37=IFCINDEXEDPOLYCURVE(#36,$,.F.);\n\
#38=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#31);\n#39=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#35);\n\
#40=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#37);\n#41=IFCCOMPOSITECURVE((#38,#39,#40),.F.);\n\
#42=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#41);\n#45=IFCEXTRUDEDAREASOLID(#42,#4,#2,1.);\n"
    );
    let mut decoder = EntityDecoder::new(&data);
    let solid = decoder.decode_by_id(45).expect("the solid decodes");
    let mesh = GeometryRouter::new()
        .process_representation_item(&solid, &mut decoder)
        .unwrap_or_else(|error| panic!("weights {weights}, knots to {knot_end}: {error}"));
    mesh_volume(&mesh)
}

#[test]
fn issue_14225_14262_the_profile_arc_ignores_weight_and_knot_scale() {
    for (weights, knot_end) in [
        ("(1.,0.707106781186548,1.)", "1."),
        ("(1.E308,0.707106781186548E308,1.E308)", "1."),
        ("(1.,0.707106781186548,1.)", "1.E-11"),
    ] {
        let volume = volume(weights, knot_end);
        assert!((volume - (3.0 + FRAC_PI_4)).abs() < 0.01, "weights {weights}, knots to {knot_end}: volume {volume}");
    }
}
