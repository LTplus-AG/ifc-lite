// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{boolean_base, first_vertex};
use ifc_lite_core::EntityDecoder;

const RECORDS: &str = "#1=IFCAXIS2PLACEMENT3D(#2,#3,#4);
#2=IFCCARTESIANPOINT((100.,200.,300.));
#3=IFCDIRECTION((0.,0.,1.));
#4=IFCDIRECTION((0.,1.,0.));
#5=IFCCARTESIANPOINT((7.,8.));
#6=IFCCARTESIANPOINT((9.,8.));
#7=IFCPOLYLINE((#5,#6,#5));
#8=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#7);
#9=IFCAXIS2PLACEMENT2D(#5,$);
#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,#9,1.,1.);
#11=IFCCOMPOSITEPROFILEDEF(.AREA.,$,(#10,#8),$);
#12=IFCCOMPOSITEPROFILEDEF(.AREA.,$,(#12),$);
#13=IFCCARTESIANPOINT((1.,2.,3.));
#14=IFCPOLYLINE((#13,#2));
#15=IFCTRIMMEDCURVE(#14,(#13),(#2),.T.,.CARTESIAN.);
#20=IFCEXTRUDEDAREASOLID(#8,#1,#3,1.);
#21=IFCEXTRUDEDAREASOLID(#11,$,#3,1.);
#22=IFCEXTRUDEDAREASOLID(#12,#1,#3,1.);
#23=IFCSWEPTDISKSOLID(#15,0.1,$,$,$);
#24=IFCBLOCK(#1,1.,1.,1.);
#25=IFCEXTRUDEDAREASOLID(#8,#99,#3,1.);
#30=IFCBOOLEANRESULT(.UNION.,#31,#20);
#31=IFCCSGSOLID(#24);
#32=IFCBOOLEANRESULT(.UNION.,#33,#20);
#33=IFCBOOLEANRESULT(.UNION.,#32,#20);
";

fn vertex(id: u32) -> Option<(f64, f64, f64)> {
    let mut decoder = EntityDecoder::new(RECORDS);
    let item = decoder.decode_by_id(id).unwrap();
    first_vertex(&item, &mut decoder)
}

#[test]
fn a_position_carries_the_first_profile_point() {
    // The frame's x axis is the world's y: (7, 8) lands at (100 - 8, 200 + 7).
    assert_eq!(vertex(20), Some((92.0, 207.0, 300.0)));
    // `$` is the identity; a composite answers with its first member.
    assert_eq!(vertex(21), Some((7.0, 8.0, 0.0)));
}

#[test]
fn a_profile_without_an_answer_leaves_the_position() {
    assert_eq!(vertex(22), Some((100.0, 200.0, 300.0)), "a composite of itself ends the walk");
    assert_eq!(vertex(25), None, "a Position that does not resolve is no frame");
}

#[test]
fn disks_and_primitives_answer_from_their_own_records() {
    assert_eq!(vertex(23), Some((1.0, 2.0, 3.0)));
    assert_eq!(vertex(24), Some((100.0, 200.0, 300.0)));
}

#[test]
fn a_boolean_chain_ends_at_its_first_solid_or_at_a_cycle() {
    let mut decoder = EntityDecoder::new(RECORDS);
    let mut base = |id: u32| {
        let item = decoder.decode_by_id(id).unwrap();
        boolean_base(&item, &mut decoder).map(|solid| solid.id)
    };
    assert_eq!(base(30), Some(24));
    assert_eq!(base(20), Some(20));
    assert_eq!(base(32), None);
}

#[test]
fn a_point_list_answers_with_a_first_row_of_two_or_three_numbers() {
    let start = |row: &str| {
        let records = format!(
            "#1=IFCCARTESIANPOINTLIST3D(({row},(9.,9.,9.)));
#2=IFCINDEXEDPOLYCURVE(#1,$,.F.);
#3=IFCSWEPTDISKSOLID(#2,0.1,$,$,$);
"
        );
        let mut decoder = EntityDecoder::new(&records);
        let disk = decoder.decode_by_id(3).unwrap();
        first_vertex(&disk, &mut decoder)
    };
    assert_eq!(start("(1.,2.,3.)"), Some((1.0, 2.0, 3.0)));
    assert_eq!(start("(1.,2.)"), Some((1.0, 2.0, 0.0)));
    for row in ["(1.,2.,'3')", "(1.,2.,$)", "(1.,$,3.)", "(1.)", "(1.,2.,3.,4.)"] {
        assert_eq!(start(row), None, "{row}");
    }
}
