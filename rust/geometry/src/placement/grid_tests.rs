// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcGridPlacement` resolution (#883) through [`resolve_chain`].

use super::*;
use crate::{Point3, Vector3};
use ifc_lite_core::{EntityDecoder, build_entity_index};
use nalgebra::Matrix4;

mod grid_placement_tests {
    use super::*;

    // Grid axes: P = horizontal line y=0, Q = vertical line x=0 (intersect at
    // origin). S = horizontal line y=5. Two ref-direction flavours plus an
    // offset case exercise the full IfcGridPlacementDirectionSelect coverage.
    const CONTENT: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.));
#2=IFCCARTESIANPOINT((10.,0.));
#3=IFCPOLYLINE((#1,#2));
#4=IFCGRIDAXIS('P',#3,.T.);
#5=IFCCARTESIANPOINT((0.,10.));
#6=IFCPOLYLINE((#1,#5));
#7=IFCGRIDAXIS('Q',#6,.T.);
#8=IFCVIRTUALGRIDINTERSECTION((#4,#7),(0.,0.,0.));
#9=IFCCARTESIANPOINT((0.,5.));
#10=IFCCARTESIANPOINT((10.,5.));
#11=IFCPOLYLINE((#9,#10));
#12=IFCGRIDAXIS('S',#11,.T.);
#13=IFCVIRTUALGRIDINTERSECTION((#7,#12),(0.,0.,0.));
#20=IFCGRIDPLACEMENT($,#8,#13);
#21=IFCDIRECTION((0.,1.,0.));
#22=IFCGRIDPLACEMENT($,#8,#21);
#23=IFCGRIDPLACEMENT($,#8,$);
#30=IFCVIRTUALGRIDINTERSECTION((#4,#7),(2.,3.,4.));
#31=IFCGRIDPLACEMENT($,#30,$);
#40=IFCDIRECTION((0.,0.,1.));
#41=IFCDIRECTION((1.,0.,0.));
#42=IFCCARTESIANPOINT((100.,200.,300.));
#43=IFCAXIS2PLACEMENT3D(#42,#40,#41);
#44=IFCLOCALPLACEMENT($,#43);
#45=IFCGRIDPLACEMENT(#44,#8,$);
ENDSEC;
END-ISO-10303-21;
"#;

    fn transform_of(id: u32) -> Matrix4<f64> {
        let content = CONTENT.to_string();
        let ei = build_entity_index(&content);
        let mut decoder = EntityDecoder::with_index(&content, ei);
        let placement = decoder
            .decode_by_id(id)
            .unwrap_or_else(|e| panic!("decode #{id}: {e:?}"));
        resolve_chain(&placement, &mut decoder)
            .unwrap_or_else(|e| panic!("transform #{id}: {e:?}"))
    }

    fn x_axis(m: &Matrix4<f64>) -> Vector3<f64> {
        Vector3::new(m[(0, 0)], m[(1, 0)], m[(2, 0)])
    }
    fn origin(m: &Matrix4<f64>) -> Point3<f64> {
        Point3::new(m[(0, 3)], m[(1, 3)], m[(2, 3)])
    }

    #[test]
    fn ref_direction_as_ifc_direction_sets_local_x() {
        let m = transform_of(22);
        assert!((x_axis(&m) - Vector3::new(0.0, 1.0, 0.0)).norm() < 1e-9);
        assert!((origin(&m) - Point3::new(0.0, 0.0, 0.0)).norm() < 1e-9);
    }

    #[test]
    fn ref_direction_as_virtual_intersection_points_x_toward_it() {
        // Location is (0,0); ref intersection #13 is (0,5) → +X must be +Y.
        let m = transform_of(20);
        assert!((x_axis(&m) - Vector3::new(0.0, 1.0, 0.0)).norm() < 1e-9);
        assert!((origin(&m) - Point3::new(0.0, 0.0, 0.0)).norm() < 1e-9);
    }

    #[test]
    fn null_ref_direction_stays_axis_aligned() {
        let m = transform_of(23);
        assert!((x_axis(&m) - Vector3::new(1.0, 0.0, 0.0)).norm() < 1e-9);
        assert!((origin(&m) - Point3::new(0.0, 0.0, 0.0)).norm() < 1e-9);
    }

    #[test]
    fn offset_distances_shift_the_intersection() {
        // off_u=2 (perp to P → +Y), off_v=3 (perp to Q → -X), elevation=4.
        let m = transform_of(31);
        assert!((origin(&m) - Point3::new(-3.0, 2.0, 4.0)).norm() < 1e-9, "origin={:?}", origin(&m));
    }

    #[test]
    fn placement_rel_to_composes_with_the_grid_placement() {
        // PlacementRelTo #44 sits at (100,200,300); the intersection is local
        // (0,0). The composed transform must land at the grid's world offset —
        // this is the parent ∘ local path that positions a real grid relative
        // to its storey/site (and the reporter's grid at (-17000,16000,0)).
        let m = transform_of(45);
        assert!(
            (origin(&m) - Point3::new(100.0, 200.0, 300.0)).norm() < 1e-9,
            "origin={:?}",
            origin(&m)
        );
        assert!((x_axis(&m) - Vector3::new(1.0, 0.0, 0.0)).norm() < 1e-9);
    }
}

mod same_sense_tests {
    use super::*;

    // `IfcGridAxis.SameSense` in `IfcGridPlacement` offsets (#8159 follow-up).
    //
    // IFC4 `IfcGridAxis.SameSense`: "If TRUE, the grid axis has the same sense as
    // the parameterization of the AxisCurve; if FALSE, the axis runs against it",
    // i.e. from the curve's end to its start. IFC4 `IfcVirtualGridIntersection.
    // OffsetDistances`: "the distances from the intersection of the grid axes
    // along the normal of each axis" - measured relative to the axis direction,
    // so a `.F.` axis offsets to the opposite side of its curve's left normal.
    //
    // Fixture: P is the curve (0,0)->(10,0), Q is the curve (0,0)->(0,10).
    // Offsets (2,3,4): a offset of +d from an axis lies on the axis' left (+90deg
    // of its direction). Hand-computed, with P/Q = .T./.T.:
    //   P dir +X, left +Y -> y = +2;  Q dir +Y, left -X -> x = -3  => (-3, 2, 4)
    // P .F.: P dir -X, left -Y -> y = -2                           => (-3,-2, 4)
    // Q .F.: Q dir -Y, left +X -> x = +3                           => ( 3, 2, 4)
    // both .F.                                                     => ( 3,-2, 4)

    fn origin_for(p_sense: &str, q_sense: &str) -> Point3<f64> {
        let content = format!(
            "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
    FILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
    #1=IFCCARTESIANPOINT((0.,0.));\n#2=IFCCARTESIANPOINT((10.,0.));\n#3=IFCPOLYLINE((#1,#2));\n\
    #4=IFCGRIDAXIS('P',#3,{p_sense});\n#5=IFCCARTESIANPOINT((0.,10.));\n#6=IFCPOLYLINE((#1,#5));\n\
    #7=IFCGRIDAXIS('Q',#6,{q_sense});\n#30=IFCVIRTUALGRIDINTERSECTION((#4,#7),(2.,3.,4.));\n\
    #31=IFCGRIDPLACEMENT($,#30,$);\nENDSEC;\nEND-ISO-10303-21;\n"
        );
        let ei = build_entity_index(&content);
        let mut decoder = EntityDecoder::with_index(&content, ei);
        let placement = decoder.decode_by_id(31).expect("decode #31");
        let m = resolve_chain(&placement, &mut decoder).expect("resolve #31");
        Point3::new(m[(0, 3)], m[(1, 3)], m[(2, 3)])
    }

    fn assert_origin(p: &str, q: &str, want: [f64; 3]) {
        let o = origin_for(p, q);
        assert!((o - Point3::new(want[0], want[1], want[2])).norm() < 1e-9, "P={p} Q={q} origin={o:?}");
    }

    #[test]
    fn same_sense_true_is_unchanged() {
        assert_origin(".T.", ".T.", [-3.0, 2.0, 4.0]);
    }

    #[test]
    fn same_sense_false_on_p_offsets_to_the_other_side() {
        assert_origin(".F.", ".T.", [-3.0, -2.0, 4.0]);
    }

    #[test]
    fn same_sense_false_on_q_offsets_to_the_other_side() {
        assert_origin(".T.", ".F.", [3.0, 2.0, 4.0]);
    }

    #[test]
    fn same_sense_false_on_both_axes() {
        assert_origin(".F.", ".F.", [3.0, -2.0, 4.0]);
    }
}

mod issue_14048_memo_namespace_tests {
    use super::*;

    // IFC4: `IfcGridPlacement` has no `PlacementRelTo`, so the owning grid's
    // `ObjectPlacement` world (#20, at (10,0,0)) is memoised under the id of
    // the location's first axis (#30). That entry must answer only for grid
    // placements on that axis: never for #30 named as a placement, and a record
    // that is not an axis must never take (or overwrite) an entry as one.
    const CONTENT: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#21=IFCCARTESIANPOINT((10.,0.,0.));
#23=IFCAXIS2PLACEMENT3D(#21,$,$);
#20=IFCLOCALPLACEMENT($,#23);
#1=IFCCARTESIANPOINT((0.,-1.));
#2=IFCCARTESIANPOINT((0.,1.));
#3=IFCPOLYLINE((#1,#2));
#30=IFCGRIDAXIS('1',#3,.T.);
#4=IFCCARTESIANPOINT((-1.,0.));
#5=IFCCARTESIANPOINT((1.,0.));
#6=IFCPOLYLINE((#4,#5));
#35=IFCGRIDAXIS('A',#6,.T.);
#40=IFCGRID('0M7tQ9Jbj1BAeHd7rqnDmP',$,'Grid',$,$,#20,$,(#30),(#35),$,$);
#61=IFCVIRTUALGRIDINTERSECTION((#30,#35),(0.,0.));
#60=IFCGRIDPLACEMENT(#61,$);
#72=IFCCARTESIANPOINT((1.,2.,3.));
#71=IFCAXIS2PLACEMENT3D(#72,$,$);
#70=IFCLOCALPLACEMENT(#30,#71);
#81=IFCVIRTUALGRIDINTERSECTION((#20,#35),(0.,0.));
#80=IFCGRIDPLACEMENT(#81,$);
#90=IFCDIRECTION((1.,0.,0.));
#91=IFCGRIDPLACEMENT(#90,$);
ENDSEC;
END-ISO-10303-21;
"#;

    fn resolve(decoder: &mut EntityDecoder, id: u32) -> PlacementResult<Matrix4<f64>> {
        let placement = decoder.decode_by_id(id).unwrap_or_else(|e| panic!("decode #{id}: {e:?}"));
        resolve_chain(&placement, decoder)
    }

    fn fresh() -> EntityDecoder<'static> {
        EntityDecoder::with_index(CONTENT, build_entity_index(CONTENT))
    }

    fn translation(m: &Matrix4<f64>) -> Point3<f64> {
        Point3::new(m[(0, 3)], m[(1, 3)], m[(2, 3)])
    }

    #[test]
    fn grid_placement_on_the_owning_grid_frame() {
        let m = resolve(&mut fresh(), 60).expect("#60");
        assert_eq!(translation(&m), Point3::new(10.0, 0.0, 0.0));
    }

    #[test]
    fn rel_to_a_grid_axis_is_refused_with_a_cold_or_warm_memo() {
        let cold = resolve(&mut fresh(), 70);
        assert!(matches!(cold, Err(PlacementError::Unsupported { at: 30, .. })), "cold: {cold:?}");

        let mut decoder = fresh();
        resolve(&mut decoder, 60).expect("#60 warms the axis entry");
        let warm = resolve(&mut decoder, 70);
        assert!(matches!(warm, Err(PlacementError::Unsupported { at: 30, .. })), "warm: {warm:?}");
    }

    #[test]
    fn a_grid_axis_is_not_answered_from_the_memo() {
        let mut decoder = fresh();
        resolve(&mut decoder, 60).expect("#60 warms the axis entry");
        let axis = resolve(&mut decoder, 30);
        assert!(matches!(axis, Err(PlacementError::Unsupported { at: 30, .. })), "{axis:?}");
    }

    #[test]
    fn a_placement_named_as_an_axis_keeps_its_own_world() {
        let mut decoder = fresh();
        assert!(resolve(&mut decoder, 80).is_err(), "#81 names a placement as an axis");
        let m = resolve(&mut decoder, 20).expect("#20");
        assert_eq!(translation(&m), Point3::new(10.0, 0.0, 0.0), "#20's memo entry was overwritten");
        assert_eq!(m, resolve(&mut fresh(), 20).expect("#20 cold"));
    }

    #[test]
    fn a_wrong_type_location_is_unsupported_not_missing() {
        let got = resolve(&mut fresh(), 91);
        assert!(
            matches!(got, Err(PlacementError::Unsupported { at: 90, found: IfcType::IfcDirection })),
            "{got:?}"
        );
    }
}

mod issue_14048_overflow_tests {
    use super::*;

    // P runs (-1e200,0)->(1e200,0): finite, but its squared length overflows.
    // R runs (-1e308,0)->(1e308,0): its chord itself overflows. Q is x = 0.
    const CONTENT: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((-1.E200,0.));
#2=IFCCARTESIANPOINT((1.E200,0.));
#3=IFCPOLYLINE((#1,#2));
#4=IFCGRIDAXIS('P',#3,.T.);
#5=IFCCARTESIANPOINT((0.,-1.));
#6=IFCCARTESIANPOINT((0.,1.));
#7=IFCPOLYLINE((#5,#6));
#8=IFCGRIDAXIS('Q',#7,.T.);
#9=IFCVIRTUALGRIDINTERSECTION((#4,#8),(5.,0.,0.));
#10=IFCGRIDPLACEMENT($,#9,$);
#11=IFCCARTESIANPOINT((-1.E308,0.));
#12=IFCCARTESIANPOINT((1.E308,0.));
#13=IFCPOLYLINE((#11,#12));
#14=IFCGRIDAXIS('R',#13,.T.);
#15=IFCVIRTUALGRIDINTERSECTION((#14,#8),(5.,0.,0.));
#16=IFCGRIDPLACEMENT($,#15,$);
#21=IFCCARTESIANPOINT((0.,0.));
#22=IFCCARTESIANPOINT((2.E200,0.));
#23=IFCPOLYLINE((#21,#22));
#24=IFCGRIDAXIS('A',#23,.T.);
#25=IFCCARTESIANPOINT((0.,-1.E-12));
#26=IFCCARTESIANPOINT((1.,0.));
#27=IFCPOLYLINE((#25,#26));
#28=IFCGRIDAXIS('B',#27,.T.);
#29=IFCVIRTUALGRIDINTERSECTION((#24,#28),(0.,0.,0.));
#30=IFCGRIDPLACEMENT($,#29,$);
ENDSEC;
END-ISO-10303-21;
"#;

    fn resolve(id: u32) -> PlacementResult<Matrix4<f64>> {
        let mut decoder = EntityDecoder::with_index(CONTENT, build_entity_index(CONTENT));
        let placement = decoder.decode_by_id(id).unwrap_or_else(|e| panic!("decode #{id}: {e:?}"));
        resolve_chain(&placement, &mut decoder)
    }

    #[test]
    fn a_long_axis_keeps_its_offset() {
        // P's left normal is +Y, so the 5-unit offset lifts the intersection to
        // y = 5. With |dir| overflowing, the normal was (0,0) and it was dropped.
        let m = resolve(10).expect("#10");
        assert_eq!(Point3::new(m[(0, 3)], m[(1, 3)], m[(2, 3)]), Point3::new(0.0, 5.0, 0.0));
    }

    #[test]
    fn a_long_axis_keeps_a_shallow_crossing_at_its_authored_scale() {
        // #14114 review: A = (0,0)->(2e200,0), B rises 1e-12 over 1 to meet it
        // at (1,0). The authored chords cross by ~2e188, far above the 1e-9
        // parallel cutoff; deciding on A's rescaled chord would give 1e-12 and
        // refuse this well-defined intersection as parallel.
        let m = resolve(30).expect("#30");
        let origin = Point3::new(m[(0, 3)], m[(1, 3)], m[(2, 3)]);
        assert!((origin - Point3::new(1.0, 0.0, 0.0)).norm() < 1e-9, "origin={origin:?}");
    }

    #[test]
    fn an_overflowing_chord_is_refused_not_a_nan_frame() {
        let got = resolve(16);
        assert!(
            matches!(got, Err(PlacementError::Missing { at: 16, .. })),
            "{got:?}"
        );
    }
}
