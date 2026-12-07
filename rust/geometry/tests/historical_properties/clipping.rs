// SPDX-License-Identifier: MPL-2.0

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::kernel::mesh_volume::mesh_volume;
use ifc_lite_geometry::mesh_check::{closed_or_hairline, Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{void_index_from_content, GeometryRouter};
use proptest::prelude::*;
use std::fmt::Write;

proptest! {
    #![proptest_config(super::config())]

    // Non-convex symmetric U-prism half-space clipping keeps the section closed
    // and preserves exact clipped volume across cut heights and slopes.
    #[test]
    fn halfspace_clip_welds_section_closed(
        height in 4u16..9,
        cut_z_dm in 14u16..30,
        slope_hundredths in -20i16..=20,
    ) {
        let h = f64::from(height);
        let cut_z = f64::from(cut_z_dm) * 0.1;
        let slope = f64::from(slope_hundredths) * 0.01;
        let content = super::step_file(
            "IFC4",
            &format!(
                "#1=IFCCARTESIANPOINT((0.,0.,0.));\n\
                 #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
                 #3=IFCDIRECTION((0.,0.,1.));\n\
                 #10=IFCCARTESIANPOINT((-1.5,0.));#11=IFCCARTESIANPOINT((1.5,0.));\n\
                 #12=IFCCARTESIANPOINT((1.5,3.));#13=IFCCARTESIANPOINT((0.5,3.));\n\
                 #14=IFCCARTESIANPOINT((0.5,1.));#15=IFCCARTESIANPOINT((-0.5,1.));\n\
                 #16=IFCCARTESIANPOINT((-0.5,3.));#17=IFCCARTESIANPOINT((-1.5,3.));\n\
                 #18=IFCPOLYLINE((#10,#11,#12,#13,#14,#15,#16,#17,#10));\n\
                 #19=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#18);\n\
                 #20=IFCEXTRUDEDAREASOLID(#19,#2,#3,{h:?});\n\
                 #21=IFCCARTESIANPOINT((0.,0.,{cut_z:?}));\n\
                 #22=IFCDIRECTION(({slope:?},0.,1.));\n\
                 #23=IFCAXIS2PLACEMENT3D(#21,#22,$);\n\
                 #24=IFCPLANE(#23);\n\
                 #25=IFCHALFSPACESOLID(#24,.F.);\n\
                 #26=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#20,#25);\n\
                 #27=IFCSHAPEREPRESENTATION($,'Body','Clipping',(#26));\n\
                 #28=IFCPRODUCTDEFINITIONSHAPE($,$,(#27));\n\
                 #29=IFCWALL('0000000000000000000009',$,'Clipped',$,$,$,#28,$,$);"
            ),
        );
        let mut decoder = EntityDecoder::new(&content);
        let entity = decoder.decode_by_id(29).unwrap();
        let router = GeometryRouter::with_scale_and_local_frame(1.0, false);
        let mesh = router
            .process_element(&entity, &mut decoder)
            .map_err(|e| TestCaseError::fail(e.to_string()))?;
        prop_assert!(closed_or_hairline(&mesh), "clipped U-prism has an unclosed boundary");
        // Symmetric U-profile area = 7.0 m²; odd slope term integrates to 0.
        let expected = 7.0 * cut_z;
        let vol = mesh_volume(&mesh);
        prop_assert!(vol.is_finite() && (vol - expected).abs() <= 1.0e-3, "got {vol}, expected {expected}");
    }

    // #10344: clipping a finely faceted prism 0.5..1.8 mm above its base lands pairs
    // of section vertices inside one cap weld cell; the cut wall and cap must
    // weld together so every edge pairs strictly on the 10 µm grid.
    #[test]
    fn faceted_halfspace_clip_welds_close_section_vertices(
        facets in 120usize..240,
        radius in 12u16..16,
        height in 4u16..8,
        cut_tenths_mm in 5u16..18,
    ) {
        let r = f64::from(radius);
        let h = f64::from(height);
        let cut_z = f64::from(cut_tenths_mm) * 1.0e-4;
        let mut records = String::from(
            "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCDIRECTION((0.,0.,1.));\n",
        );
        let mut refs = Vec::with_capacity(facets + 1);
        for i in 0..facets {
            let a = std::f64::consts::TAU * i as f64 / facets as f64;
            let id = 100 + i;
            writeln!(records, "#{id}=IFCCARTESIANPOINT(({:?},{:?}));", r * a.cos(), r * a.sin()).unwrap();
            refs.push(format!("#{id}"));
        }
        refs.push("#100".to_string());
        write!(
            records,
            "#18=IFCPOLYLINE(({}));\n\
             #19=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#18);\n\
             #20=IFCEXTRUDEDAREASOLID(#19,#2,#3,{h:?});\n\
             #21=IFCCARTESIANPOINT((0.,0.,{cut_z:?}));\n\
             #22=IFCDIRECTION((0.,0.,1.));\n\
             #23=IFCAXIS2PLACEMENT3D(#21,#22,$);\n\
             #24=IFCPLANE(#23);\n\
             #25=IFCHALFSPACESOLID(#24,.T.);\n\
             #26=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#20,#25);\n\
             #27=IFCSHAPEREPRESENTATION($,'Body','Clipping',(#26));\n\
             #28=IFCPRODUCTDEFINITIONSHAPE($,$,(#27));\n\
             #29=IFCWALL('0000000000000000000019',$,'Faceted',$,$,$,#28,$,$);",
            refs.join(","),
        )
        .unwrap();
        let content = super::step_file("IFC4", &records);
        let mut decoder = EntityDecoder::new(&content);
        let raw_solid = decoder.decode_by_id(20).unwrap();
        let entity = decoder.decode_by_id(29).unwrap();
        let router = GeometryRouter::with_scale_and_local_frame(1.0, false);
        let unclipped = router
            .process_representation_item(&raw_solid, &mut decoder)
            .map_err(|e| TestCaseError::fail(e.to_string()))?;
        let mesh = router
            .process_element(&entity, &mut decoder)
            .map_err(|e| TestCaseError::fail(e.to_string()))?;
        let ledger = EdgeLedger::build(&mesh, VertexKey::GridMul(1.0e5), Degenerate::SkipTriangle);
        prop_assert!(!ledger.is_empty() && ledger.strictly_paired(), "faceted clip section did not weld closed");
        let expected = mesh_volume(&unclipped) * ((h - cut_z) / h);
        let vol = mesh_volume(&mesh);
        prop_assert!(
            vol.is_finite() && (vol - expected).abs() <= expected * 1.0e-4,
            "got {vol}, expected {expected}"
        );
    }

    // #8402: openings whose id does not decode or whose body fails/meshes empty
    // leave the host intact and record dropped opening items in unsupported_items.
    #[test]
    fn unmeshable_opening_records_diagnostic_without_losing_host(
        w in 2u16..8,
        d_cm in 15u16..40,
        h in 2u16..6,
        missing_target in any::<bool>(),
    ) {
        let (w, d, h) = (f64::from(w), f64::from(d_cm) * 0.01, f64::from(h));
        let (opening_ref, expected_key) = if missing_target {
            (999u32, "IfcFeatureElementSubtraction")
        } else {
            (200u32, "IfcOpeningElement")
        };
        let content = super::step_file(
            "IFC4",
            &format!(
                "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCDIRECTION((0.,0.,1.));\n\
                 #4=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{w:?},{d:?});\n\
                 #5=IFCEXTRUDEDAREASOLID(#4,#2,#3,{h:?});\n\
                 #6=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#5));\n\
                 #7=IFCPRODUCTDEFINITIONSHAPE($,$,(#6));\n\
                 #100=IFCWALL('0000000000000000000010',$,'Host',$,$,$,#7,$,$);\n\
                 #200=IFCOPENINGELEMENT('0000000000000000000011',$,'NoBody',$,$,$,$,$,.OPENING.);\n\
                 #300=IFCRELVOIDSELEMENT('0000000000000000000012',$,$,$,#100,#{opening_ref});"
            ),
        );
        let index = build_entity_index(&content);
        let mut decoder = EntityDecoder::with_index(&content, index);
        let voids = void_index_from_content(&content, &mut decoder);
        let entity = decoder.decode_by_id(100).unwrap();
        let router = GeometryRouter::with_scale(1.0);
        let mesh = router
            .process_element_with_voids(&entity, &mut decoder, &voids)
            .map_err(|e| TestCaseError::fail(e.to_string()))?;
        prop_assert!(!mesh.is_empty());
        let expected = w * d * h;
        prop_assert!((mesh_volume(&mesh) - expected).abs() <= 1.0e-3);
        let dropped = router.take_unsupported_items();
        prop_assert_eq!(dropped.len(), 1, "unexpected extra dropped items: {:?}", dropped);
        prop_assert_eq!(dropped.get(expected_key).copied(), Some(1), "unexpected dropped items: {:?}", dropped);
    }
}
