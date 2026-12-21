// SPDX-License-Identifier: MPL-2.0

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{AlignmentAxis, GeometryRouter};
use proptest::prelude::*;

proptest! {
    #![proptest_config(super::config())]

    // #8283: mesh cache identity covers normals as well as positions and indices.
    // Processing a second element with f32-identical positions but tilted f64
    // normals on a warm router must return bit-identical normals to a cold run.
    #[test]
    fn mesh_cache_preserves_distinct_normal_bits(
        w in 2u16..10,
        h in 2u16..10,
        depth in 1u16..6,
    ) {
        let (wf, hf, df) = (f64::from(w), f64::from(h), f64::from(depth));
        let hf_tilted = hf + 1.0e-12;
        // Verify the two geometries genuinely quantize to identical f32 coordinates.
        prop_assert_eq!(hf as f32, hf_tilted as f32);
        let content = super::step_file(
            "IFC4",
            &format!(
                "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCDIRECTION((0.,0.,1.));\n\
                 #10=IFCCARTESIANPOINT((0.,0.));#11=IFCCARTESIANPOINT(({wf:?},0.));\n\
                 #12=IFCCARTESIANPOINT(({wf:?},{hf:?}));#13=IFCCARTESIANPOINT((0.,{hf:?}));\n\
                 #14=IFCPOLYLINE((#10,#11,#12,#13,#10));\n\
                 #15=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#14);\n\
                 #16=IFCEXTRUDEDAREASOLID(#15,#2,#3,{df:?});\n\
                 #17=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#16));\n\
                 #18=IFCPRODUCTDEFINITIONSHAPE($,$,(#17));\n\
                 #19=IFCBUILDINGELEMENTPROXY('0000000000000000000030',$,$,$,$,$,#18,$,$);\n\
                 #22=IFCCARTESIANPOINT(({wf:?},{hf_tilted:?}));\n\
                 #24=IFCPOLYLINE((#10,#11,#22,#13,#10));\n\
                 #25=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#24);\n\
                 #26=IFCEXTRUDEDAREASOLID(#25,#2,#3,{df:?});\n\
                 #27=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#26));\n\
                 #28=IFCPRODUCTDEFINITIONSHAPE($,$,(#27));\n\
                 #29=IFCBUILDINGELEMENTPROXY('0000000000000000000031',$,$,$,$,$,#28,$,$);"
            ),
        );
        let mut decoder = EntityDecoder::new(&content);
        let e1 = decoder.decode_by_id(19).unwrap();
        let e2 = decoder.decode_by_id(29).unwrap();

        let warm = GeometryRouter::with_scale_and_local_frame(1.0, false);
        let first = warm.process_element(&e1, &mut decoder).map_err(|e| TestCaseError::fail(e.to_string()))?;
        let second_warm = warm.process_element(&e2, &mut decoder).map_err(|e| TestCaseError::fail(e.to_string()))?;

        let cold = GeometryRouter::with_scale_and_local_frame(1.0, false);
        let second_cold = cold.process_element(&e2, &mut decoder).map_err(|e| TestCaseError::fail(e.to_string()))?;

        // Anti-vacuity premises: both elements share identical f32 positions,
        // while their f64-derived normals genuinely differ by at least one bit.
        prop_assert_eq!(&first.positions, &second_cold.positions);
        let first_bits: Vec<u32> = first.normals.iter().map(|v| v.to_bits()).collect();
        let warm_bits: Vec<u32> = second_warm.normals.iter().map(|v| v.to_bits()).collect();
        let cold_bits: Vec<u32> = second_cold.normals.iter().map(|v| v.to_bits()).collect();
        prop_assert_ne!(&first_bits, &cold_bits);
        prop_assert_eq!(second_warm.positions, second_cold.positions);
        prop_assert_eq!(warm_bits, cold_bits);

        // #8295: a shared template would give both solids the same normals.
        let a = warm.process_element_with_submeshes(&e1, &mut decoder).unwrap();
        let b = warm.process_element_with_submeshes(&e2, &mut decoder).unwrap();
        let a = &a.sub_meshes[0].mesh;
        let b = &b.sub_meshes[0].mesh;
        prop_assert_eq!(&a.positions, &b.positions);
        prop_assert_eq!(&a.indices, &b.indices);
        prop_assert_ne!(&a.normals, &b.normals);
        let left = a.instance_meta.as_ref().unwrap();
        let right = b.instance_meta.as_ref().unwrap();
        prop_assert!(left.instanceable && right.instanceable);
        prop_assert_ne!(left.rep_identity, right.rep_identity);
    }

    // #7986: the CSG closure audit grid scales with the project's length unit,
    // so a 10..40 µm split-apex seam produces no open-topology failure in mm
    // while the same numeric gap (1..4 cm) is flagged in metres.
    #[test]
    fn csg_closure_audit_scales_with_processor_length_unit(
        size in 800u16..1400,
        jitter_thousandths in 10u16..45,
        in_millimetres in any::<bool>(),
    ) {
        let s = f64::from(size);
        let jitter = f64::from(jitter_thousandths) * 0.001;
        let (prefix, scale) = if in_millimetres { (".MILLI.", 0.001) } else { ("$", 1.0) };
        let content = super::step_file(
            "IFC4",
            &format!(
                "#1=IFCPROJECT('0000000000000000000032',$,'P',$,$,$,$,$,#2);\n\
                 #2=IFCUNITASSIGNMENT((#3));#3=IFCSIUNIT(*,.LENGTHUNIT.,{prefix},.METRE.);\n\
                 #10=IFCCARTESIANPOINT((0.,0.,0.));#11=IFCCARTESIANPOINT(({s:?},0.,0.));\n\
                 #12=IFCCARTESIANPOINT((0.,{s:?},0.));#13=IFCCARTESIANPOINT((0.,0.,{s:?}));\n\
                 #14=IFCCARTESIANPOINT((0.,{jitter:?},{s:?}));\n\
                 #15=IFCPOLYLOOP((#10,#12,#11));#16=IFCFACEOUTERBOUND(#15,.T.);#21=IFCFACE((#16));\n\
                 #17=IFCPOLYLOOP((#10,#11,#13));#18=IFCFACEOUTERBOUND(#17,.T.);#22=IFCFACE((#18));\n\
                 #19=IFCPOLYLOOP((#11,#12,#13));#20=IFCFACEOUTERBOUND(#19,.T.);#23=IFCFACE((#20));\n\
                 #25=IFCPOLYLOOP((#12,#10,#14));#26=IFCFACEOUTERBOUND(#25,.T.);#24=IFCFACE((#26));\n\
                 #27=IFCCLOSEDSHELL((#21,#22,#23,#24));#28=IFCFACETEDBREP(#27);\n\
                 #30=IFCCARTESIANPOINT(({bx:?},0.,0.));#31=IFCAXIS2PLACEMENT3D(#30,$,$);\n\
                 #32=IFCDIRECTION((0.,0.,1.));\n\
                 #33=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{bs:?},{bs:?});\n\
                 #34=IFCEXTRUDEDAREASOLID(#33,#31,#32,{bs:?});\n\
                 #35=IFCBOOLEANRESULT(.UNION.,#28,#34);\n\
                 #36=IFCSHAPEREPRESENTATION($,'Body','CSG',(#35));\n\
                 #37=IFCPRODUCTDEFINITIONSHAPE($,$,(#36));\n\
                 #38=IFCBUILDINGELEMENTPROXY('0000000000000000000033',$,$,$,$,$,#37,$,$);",
                bx = s * 2.5,
                bs = s * 0.5,
            ),
        );
        let mut decoder = EntityDecoder::new(&content);
        let entity = decoder.decode_by_id(38).unwrap();
        let router = GeometryRouter::with_scale_and_local_frame(scale, false);
        let _mesh = router
            .process_element(&entity, &mut decoder)
            .map_err(|e| TestCaseError::fail(e.to_string()))?;
        let failures = router.take_csg_failures();
        if in_millimetres {
            prop_assert!(
                failures.is_empty(),
                "0.01..0.045 mm seam must not fail closure audit in mm: {failures:?}"
            );
        } else {
            prop_assert!(
                !failures.is_empty(),
                "1..4.5 cm gap must record a closure failure in metres"
            );
        }
    }

    // #7882: alignment metadata strings decode STEP escapes exactly once, so a
    // literal escaped backslash followed by X2 spelling stays plain text.
    #[test]
    fn alignment_metadata_decodes_step_escapes_once(
        prefix in "[A-Za-z0-9_]{1,8}",
        literal_cp in 0x0041u32..=0x005Au32,
        real_cp in 0x00C0u32..=0x00FFu32,
        with_hex_escape in any::<bool>(),
    ) {
        let real_ch = char::from_u32(real_cp).unwrap();
        let hex_tail = if with_hex_escape { r"\X\DF" } else { "" };
        let content = super::step_file(
            "IFC4X1",
            &format!(
                "#1=IFCPROJECT('p',$,$,$,$,$,$,$,#2);\n\
                 #2=IFCUNITASSIGNMENT((#3));#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
                 #10=IFCCARTESIANPOINT((0.,0.,0.));#11=IFCCARTESIANPOINT((10.,0.,1.));\n\
                 #12=IFCPOLYLINE((#10,#11));\n\
                 #20=IFCALIGNMENT('{prefix}\\\\X2\\\\{literal_cp:04X}\\\\X0\\\\',$,\
                 '{prefix}\\\\X2\\\\{literal_cp:04X}\\\\X0\\\\ \\X2\\{real_cp:04X}\\X0\\{hex_tail}',$,$,$,$,#12);"
            ),
        );

        let axis = AlignmentAxis::from_content(&content, 20)
            .map_err(|e| TestCaseError::fail(e.to_string()))?;
        let expected_gid = format!(r"{prefix}\X2\{literal_cp:04X}\X0\");
        let mut expected_name = format!(r"{prefix}\X2\{literal_cp:04X}\X0\ {real_ch}");
        if with_hex_escape {
            expected_name.push('\u{00DF}');
        }
        prop_assert_eq!(axis.GlobalId.as_deref(), Some(expected_gid.as_str()));
        prop_assert_eq!(axis.Name.as_deref(), Some(expected_name.as_str()));
    }
}
