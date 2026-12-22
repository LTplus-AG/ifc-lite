// SPDX-License-Identifier: MPL-2.0

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::kernel::mesh_volume::mesh_volume;
use ifc_lite_geometry::{GeometryRouter, LayerAxis, LayerBuildup, LayerInfo, Mesh, Vector3};
use proptest::prelude::*;
use rustc_hash::FxHashMap;
use std::fmt::Write;

fn mesh_area(mesh: &Mesh) -> f64 {
    let pt = |i: u32| {
        let k = i as usize * 3;
        Vector3::new(f64::from(mesh.positions[k]), f64::from(mesh.positions[k + 1]), f64::from(mesh.positions[k + 2]))
    };
    mesh.indices.chunks_exact(3).map(|t| (pt(t[1]) - pt(t[0])).cross(&(pt(t[2]) - pt(t[0]))).norm() * 0.5).sum()
}

fn signed_xy(mesh: &Mesh, t: &[u32]) -> f64 {
    let p = |i: u32| [f64::from(mesh.positions[i as usize * 3]), f64::from(mesh.positions[i as usize * 3 + 1])];
    let [a, b, c] = [p(t[0]), p(t[1]), p(t[2])];
    ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) * 0.5
}

/// Bounds with the mesh's own origin added. Local on purpose: `replay.mjs`
/// builds `common.rs` at commits whose `Mesh` has no `origin`.
fn placed_bounds(mesh: &ifc_lite_geometry::Mesh) -> ([f64; 3], [f64; 3]) {
    let ((lo, hi), o) = (mesh.bounds(), mesh.origin);
    let place = |p: [f32; 3]| std::array::from_fn(|axis| f64::from(p[axis]) + o[axis]);
    (place([lo.x, lo.y, lo.z]), place([hi.x, hi.y, hi.z]))
}

proptest! {
    #![proptest_config(super::config())]

    // #7794, #10529: planar advanced faces with holes preserve net area, leave
    // the opening empty, and keep loop winding at national-grid RTC coordinates.
    #[test]
    fn planar_advanced_face_winding_and_holes_survive_samesense_and_rtc(
        outer_w in 4u16..10,
        outer_h in 4u16..10,
        hole_w in 1u16..3,
        hole_h in 1u16..3,
        rtc_km in 1000u32..5000,
        same_sense in any::<bool>(),
    ) {
        let (ow, oh) = (f64::from(outer_w), f64::from(outer_h));
        let (hw, hh) = (f64::from(hole_w), f64::from(hole_h));
        let (rx, ry) = (f64::from(rtc_km) * 1000.0, f64::from(rtc_km) * 500.0);
        let sense = if same_sense { ".T." } else { ".F." };
        let pts = [
            (0., 0.), (ow, 0.), (ow, oh), (0., oh),
            (1., 1.), (1., 1. + hh), (1. + hw, 1. + hh), (1. + hw, 1.),
        ];
        let mut records = format!(
            "#1=IFCADVANCEDBREP(#2);#2=IFCCLOSEDSHELL((#3));\n\
             #3=IFCADVANCEDFACE((#4,#5),#6,{sense});\n\
             #4=IFCFACEOUTERBOUND(#7,.T.);#5=IFCFACEBOUND(#8,.T.);\n\
             #7=IFCPOLYLOOP((#11,#12,#13,#14));#8=IFCPOLYLOOP((#15,#16,#17,#18));\n\
             #6=IFCPLANE(#9);#9=IFCAXIS2PLACEMENT3D(#11,$,$);\n\
             #20=IFCSHAPEREPRESENTATION($,'Body','AdvancedBrep',(#1));\n\
             #21=IFCPRODUCTDEFINITIONSHAPE($,$,(#20));\n\
             #22=IFCBUILDINGELEMENTPROXY('0000000000000000000020',$,$,$,$,$,#21,$,$);\n"
        );
        for (i, (dx, dy)) in pts.iter().enumerate() {
            writeln!(records, "#{}=IFCCARTESIANPOINT(({:?},{:?},10.));", 11 + i, rx + dx, ry + dy).unwrap();
        }
        let content = super::step_file("IFC4", &records);
        let mut decoder = EntityDecoder::new(&content);
        let product = decoder.decode_by_id(22).unwrap();
        let router = GeometryRouter::with_scale_and_rtc(1.0, (rx, ry, 10.0));
        let mesh = router.process_element(&product, &mut decoder).map_err(|e| TestCaseError::fail(e.to_string()))?;
        let expected_area = ow * oh - hw * hh;
        prop_assert!((mesh_area(&mesh) - expected_area).abs() <= 1.0e-3);
        let (ox, oy) = (mesh.origin[0], mesh.origin[1]);
        for t in mesh.indices.chunks_exact(3) {
            prop_assert!(signed_xy(&mesh, t) > 0.0, "planar loop winding flipped");
            let cx: f64 = t.iter().map(|&i| f64::from(mesh.positions[i as usize * 3]) + ox).sum::<f64>() / 3.0;
            let cy: f64 = t.iter().map(|&i| f64::from(mesh.positions[i as usize * 3 + 1]) + oy).sum::<f64>() / 3.0;
            prop_assert!(!(cx > 1.0 + 1e-3 && cx < 1.0 + hw - 1e-3 && cy > 1.0 + 1e-3 && cy < 1.0 + hh - 1e-3));
        }
    }

    // #10396: cover disjoint BRep squares and a proxy face split along its diagonal.
    #[test]
    fn multi_outer_bound_face_keeps_every_disjoint_region(
        count in 2usize..=4,
        side in 1u16..5,
        gap in 1u16..4,
        face_surface in any::<bool>(),
    ) {
        let count = if face_surface { 1 } else { count };
        let (s, g) = (f64::from(side), f64::from(gap));
        let stride = s + g;
        let mut records = String::new();
        let mut bounds = Vec::new();
        for idx in 0..count {
            let base = 20 + idx * 10;
            let x0 = idx as f64 * stride;
            let end = base + if face_surface { 3 } else { 4 };
            let corners = (base..end).map(|id| format!("#{id}")).collect::<Vec<_>>().join(",");
            writeln!(
                records,
                "#{p0}=IFCCARTESIANPOINT(({x0:?},0.,0.));\n\
                 #{p1}=IFCCARTESIANPOINT(({x1:?},0.,0.));\n\
                 #{p2}=IFCCARTESIANPOINT(({x1:?},{s:?},0.));\n\
                 #{p3}=IFCCARTESIANPOINT(({x0:?},{s:?},0.));\n\
                 #{l}=IFCPOLYLOOP(({corners}));\n\
                 #{b}=IFCFACEOUTERBOUND(#{l},.T.);",
                p0 = base, p1 = base + 1, p2 = base + 2, p3 = base + 3,
                l = base + 4, b = base + 5, x1 = x0 + s,
            ).unwrap();
            bounds.push(format!("#{}", base + 5));
        }
        let bounds = bounds.join(",");
        let body = if face_surface {
            // The two triangles share a diagonal. Both contribute to the area.
            format!("#26=IFCPOLYLOOP((#20,#22,#23));#27=IFCFACEOUTERBOUND(#26,.T.);\
                     #4=IFCFACESURFACE(({bounds},#27),#3,.T.);#7=IFCSHAPEREPRESENTATION($,'Body',$,(#4));")
        } else {
            format!("#4=IFCADVANCEDFACE(({bounds}),#3,.T.);#5=IFCCLOSEDSHELL((#4));#6=IFCADVANCEDBREP(#5);\n\
             #7=IFCSHAPEREPRESENTATION($,'Body','AdvancedBrep',(#6));")
        };
        write!(
            records,
            "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCPLANE(#2);\n{body}\n\
             #8=IFCPRODUCTDEFINITIONSHAPE($,$,(#7));\n\
             #9=IFCBUILDINGELEMENTPROXY('0000000000000000000021',$,$,$,$,$,#8,$,$);",
        ).unwrap();
        let content = super::step_file("IFC4", &records);
        let mut decoder = EntityDecoder::new(&content);
        let product = decoder.decode_by_id(9).unwrap();
        let router = GeometryRouter::with_scale_and_local_frame(1.0, false);
        let mesh = router.process_element(&product, &mut decoder).map_err(|e| TestCaseError::fail(e.to_string()))?;
        let (area, expected) = (mesh_area(&mesh), count as f64 * s * s);
        prop_assert!((area - expected).abs() <= 1.0e-3, "area {} expected {}", area, expected);
        let mut seen = vec![false; count];
        for t in mesh.indices.chunks_exact(3) {
            prop_assert!(signed_xy(&mesh, t) > 0.0, "outer bound region wound backwards");
            let cx = t.iter().map(|&i| f64::from(mesh.positions[i as usize * 3])).sum::<f64>() / 3.0;
            prop_assert!(cx >= -1.0e-3, "triangle centroid has negative x: {cx}");
            let region = (cx.max(0.0) / stride).floor() as usize;
            prop_assert!(region < count, "triangle centroid beyond last region: cx={cx}");
            let local_x = cx - region as f64 * stride;
            prop_assert!((-1.0e-3..=s + 1.0e-3).contains(&local_x), "centroid in gap: cx={cx}, local_x={local_x}");
            seen[region] = true;
        }
        prop_assert!(seen.into_iter().all(|v| v));
    }

    // #10529, #7745: flat B-spline and rational B-spline faces respect trim
    // bounds and wind consistently with surface orientation and SameSense.
    #[test]
    fn bspline_face_winding_and_flat_trim_preserve_area(
        w in 4u16..10,
        h in 4u16..10,
        same_sense in any::<bool>(),
        rational in any::<bool>(),
        trimmed in any::<bool>(),
    ) {
        let (wf, hf) = (f64::from(w), f64::from(h));
        let sense = if same_sense { ".T." } else { ".F." };
        let surface = if rational {
            "#6=IFCRATIONALBSPLINESURFACEWITHKNOTS(1,1,((#11,#14),(#12,#13)),.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.,((1.,1.),(1.,1.)));"
        } else {
            "#6=IFCBSPLINESURFACEWITHKNOTS(1,1,((#11,#14),(#12,#13)),.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.);"
        };
        let (bounds, expected_area) = if trimmed { ("(#4)", (wf - 2.0) * (hf - 2.0)) } else { ("()", wf * hf) };
        let content = super::step_file("IFC4", &format!(
            "#11=IFCCARTESIANPOINT((0.,0.,0.));#12=IFCCARTESIANPOINT(({wf:?},0.,0.));\n\
             #13=IFCCARTESIANPOINT(({wf:?},{hf:?},0.));#14=IFCCARTESIANPOINT((0.,{hf:?},0.));\n\
             #15=IFCCARTESIANPOINT((1.,1.,0.));#16=IFCCARTESIANPOINT(({x1:?},1.,0.));\n\
             #17=IFCCARTESIANPOINT(({x1:?},{y1:?},0.));#18=IFCCARTESIANPOINT((1.,{y1:?},0.));\n\
             #7=IFCPOLYLOOP((#15,#16,#17,#18));#4=IFCFACEOUTERBOUND(#7,.T.);\n\
             {surface}\n\
             #3=IFCADVANCEDFACE({bounds},#6,{sense});#2=IFCCLOSEDSHELL((#3));#1=IFCADVANCEDBREP(#2);\n\
             #20=IFCSHAPEREPRESENTATION($,'Body','AdvancedBrep',(#1));#21=IFCPRODUCTDEFINITIONSHAPE($,$,(#20));\n\
             #22=IFCBUILDINGELEMENTPROXY('0000000000000000000022',$,$,$,$,$,#21,$,$);",
            x1 = wf - 1.0, y1 = hf - 1.0,
        ));
        let mut decoder = EntityDecoder::new(&content);
        let product = decoder.decode_by_id(22).unwrap();
        let router = GeometryRouter::with_scale_and_local_frame(1.0, false);
        let mesh = router.process_element(&product, &mut decoder).map_err(|e| TestCaseError::fail(e.to_string()))?;
        prop_assert!((mesh_area(&mesh) - expected_area).abs() <= 1.0e-2, "got {}, expected {expected_area}", mesh_area(&mesh));
        let signs: Vec<f64> = mesh.indices.chunks_exact(3).map(|t| signed_xy(&mesh, t)).collect();
        prop_assert!(!signs.is_empty());
        let expected_positive = trimmed || same_sense;
        prop_assert!(
            signs.iter().all(|&a| if expected_positive { a > 0.0 } else { a < 0.0 }),
            "B-spline winding disagreed with trimmed={trimmed}, SameSense={same_sense}: {signs:?}"
        );
    }

    // #7747, #7735: extruded, composite, and tapered solids with profile voids
    // preserve their analytic net volume and surface area.
    #[test]
    fn swept_and_tapered_profiles_preserve_holes_and_volume(
        w in 4u16..10,
        h in 4u16..10,
        depth in 2u16..8,
        mode in 0u8..3,
    ) {
        let (wf, hf, df) = (f64::from(w), f64::from(h), f64::from(depth));
        let solid = match mode {
            0 => format!("#20=IFCEXTRUDEDAREASOLID(#10,#2,#3,{df:?});"),
            1 => format!("#20=IFCEXTRUDEDAREASOLIDTAPERED(#10,#2,#3,{df:?},#15);"),
            _ => format!(
                "#53=IFCCARTESIANPOINT(({cx:?},0.5));#54=IFCAXIS2PLACEMENT2D(#53,$);\n\
                 #55=IFCRECTANGLEPROFILEDEF(.AREA.,$,#54,1.,1.);\n\
                 #56=IFCCOMPOSITEPROFILEDEF(.AREA.,$,(#10,#55),$);\n\
                 #20=IFCEXTRUDEDAREASOLID(#56,#2,#3,{df:?});",
                cx = wf + 2.0,
            ),
        };
        let content = super::step_file("IFC4", &format!(
            "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCDIRECTION((0.,0.,1.));\n\
             #4=IFCCARTESIANPOINT((0.,0.));#5=IFCCARTESIANPOINT(({wf:?},0.));\n\
             #6=IFCCARTESIANPOINT(({wf:?},{hf:?}));#7=IFCCARTESIANPOINT((0.,{hf:?}));\n\
             #8=IFCPOLYLINE((#4,#5,#6,#7,#4));\n\
             #30=IFCCARTESIANPOINT(({hx0:?},{hy0:?}));#31=IFCCARTESIANPOINT(({hx1:?},{hy0:?}));\n\
             #32=IFCCARTESIANPOINT(({hx1:?},{hy1:?}));#33=IFCCARTESIANPOINT(({hx0:?},{hy1:?}));\n\
             #34=IFCPOLYLINE((#30,#31,#32,#33,#30));#10=IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#8,(#34));\n\
             #40=IFCCARTESIANPOINT((0.,0.));#41=IFCCARTESIANPOINT(({hw:?},0.));\n\
             #42=IFCCARTESIANPOINT(({hw:?},{hh:?}));#43=IFCCARTESIANPOINT((0.,{hh:?}));\n\
             #44=IFCPOLYLINE((#40,#41,#42,#43,#40));\n\
             #45=IFCCARTESIANPOINT(({tx0:?},{ty0:?}));#46=IFCCARTESIANPOINT(({tx1:?},{ty0:?}));\n\
             #47=IFCCARTESIANPOINT(({tx1:?},{ty1:?}));#48=IFCCARTESIANPOINT(({tx0:?},{ty1:?}));\n\
             #49=IFCPOLYLINE((#45,#46,#47,#48,#45));#15=IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#44,(#49));\n\
             {solid}\n\
             #21=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#20));#22=IFCPRODUCTDEFINITIONSHAPE($,$,(#21));\n\
             #23=IFCBUILDINGELEMENTPROXY('0000000000000000000023',$,$,$,$,$,#22,$,$);",
            hx0 = wf * 0.25, hx1 = wf * 0.75, hy0 = hf * 0.25, hy1 = hf * 0.75, hw = wf * 0.5, hh = hf * 0.5,
            tx0 = wf * 0.125, tx1 = wf * 0.375, ty0 = hf * 0.125, ty1 = hf * 0.375,
        ));
        let mut decoder = EntityDecoder::new(&content);
        let product = decoder.decode_by_id(23).unwrap();
        let router = GeometryRouter::with_scale_and_local_frame(1.0, false);
        let mesh = router.process_element(&product, &mut decoder).map_err(|e| TestCaseError::fail(e.to_string()))?;
        let base_area = 0.75 * wf * hf;
        let expected_vol = match mode {
            0 => base_area * df,
            1 => base_area * (7.0 / 12.0) * df,
            _ => (base_area + 1.0) * df,
        };
        let expected_area = match mode {
            0 => 2.0 * base_area + 3.0 * (wf + hf) * df,
            1 => {
                1.25 * base_area
                    + 0.75 * wf * (df + df.hypot(0.5 * hf))
                    + 0.75 * hf * (df + df.hypot(0.5 * wf))
                    + 0.375 * wf * (df.hypot(0.125 * hf) + df.hypot(0.375 * hf))
                    + 0.375 * hf * (df.hypot(0.125 * wf) + df.hypot(0.375 * wf))
            }
            _ => 2.0 * base_area + 3.0 * (wf + hf) * df + 2.0 + 4.0 * df,
        };
        prop_assert!(!mesh.is_empty());
        let actual_area = mesh_area(&mesh);
        prop_assert!((actual_area - expected_area).abs() <= 1.0e-3, "area: got {actual_area}, expected {expected_area}");
        prop_assert!((mesh_volume(&mesh) - expected_vol).abs() <= 1.0e-3, "vol: got {}, expected {expected_vol}", mesh_volume(&mesh));
    }

    // #8178: material layer slicing succeeds and partitions the outer shell area
    // when the half-thickness offset moves into a translated extrusion Position.
    #[test]
    fn translated_extrusion_layers_partition_outer_shell_area(
        length in 3u16..8,
        height in 2u16..5,
        scale in proptest::sample::select(vec![1.0_f64, 0.001_f64]),
        rotated in any::<bool>(),
        shifted in any::<bool>(),
    ) {
        let (l, w, h, half) = (f64::from(length) / scale, 0.3 / scale, f64::from(height) / scale, 0.15 / scale);
        let reference = if rotated { "(0.,1.,0.)" } else { "(1.,0.,0.)" };
        let (profile, solid) = if shifted { ("#13", "#15") } else { ("$", "#2") };
        let content = super::step_file(
            "IFC4",
            &format!(
                "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCLOCALPLACEMENT($,#11);\n\
                 #4=IFCRECTANGLEPROFILEDEF(.AREA.,$,{profile},{l:?},{w:?});#5=IFCDIRECTION((0.,0.,1.));\n\
                 #6=IFCEXTRUDEDAREASOLID(#4,{solid},#5,{h:?});#7=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#6));\n\
                 #8=IFCPRODUCTDEFINITIONSHAPE($,$,(#7));#9=IFCWALL('0000000000000000000024',$,$,$,$,#3,#8,$,$);\n\
                 #10=IFCCARTESIANPOINT((0.,0.,0.));#11=IFCAXIS2PLACEMENT3D(#10,$,#12);#12=IFCDIRECTION({reference});\n\
                 #13=IFCAXIS2PLACEMENT2D(#14,$);#14=IFCCARTESIANPOINT((0.,{half:?}));\n\
                 #15=IFCAXIS2PLACEMENT3D(#16,$,$);#16=IFCCARTESIANPOINT((0.,-{half:?},0.));"
            ),
        );
        let buildup = LayerBuildup::Sliceable {
            layers: vec![
                LayerInfo { material_id: 200, thickness: 0.05 / scale },
                LayerInfo { material_id: 201, thickness: 0.20 / scale },
                LayerInfo { material_id: 200, thickness: 0.05 / scale },
            ],
            axis: LayerAxis::Axis2,
            direction_sense: 1.0,
            offset_from_reference_line: -0.15 / scale,
        };
        let mut decoder = EntityDecoder::new(&content);
        let element = decoder.decode_by_id(9).unwrap();
        let router = GeometryRouter::with_scale_and_rtc(scale, (0.0, 0.0, 0.0));
        let output = router
            .process_element_with_material_layers(&element, &mut decoder, &buildup, &FxHashMap::default())
            .map_err(|e| TestCaseError::fail(e.to_string()))?
            .ok_or_else(|| TestCaseError::fail("layer slicing declined translated extrusion"))?;
        prop_assert!(output.ids_are_materials);
        let ids: Vec<u32> = output.sub_meshes.iter().map(|s| s.geometry_id).collect();
        prop_assert_eq!(ids, vec![200, 201, 200]);
        let bands = [(-0.15, -0.10), (-0.10, 0.10), (0.10, 0.15)];
        for (sub, (lo, hi)) in output.sub_meshes.iter().zip(bands) {
            for p in sub.mesh.positions.chunks_exact(3) {
                let (x, y) = (f64::from(p[0]) + sub.mesh.origin[0], f64::from(p[1]) + sub.mesh.origin[1]);
                let local_y = if rotated { -x } else { y };
                prop_assert!(local_y >= lo - 1e-4 && local_y <= hi + 1e-4, "vertex outside band [{lo},{hi}]: {local_y}");
            }
        }
        let total_area: f64 = output.sub_meshes.iter().map(|s| mesh_area(&s.mesh)).sum();
        let (lm, hm) = (f64::from(length), f64::from(height));
        let expected = 2.0 * (lm * hm + lm * 0.3 + hm * 0.3);
        prop_assert!((total_area - expected).abs() <= 1.0e-3, "got {total_area}, expected {expected}");
    }

    // #12201: structural curve member tubes retain their 10 cm cross-section
    // width at national-grid coordinates when an RTC offset is active.
    #[test]
    fn structural_curve_member_tube_keeps_width_at_national_grid_coords(
        rtc_x_km in 1000u32..6000,
        rtc_y_km in 1000u32..6000,
        length in 2u16..12,
        along_y in any::<bool>(),
    ) {
        let rx = f64::from(rtc_x_km) * 1000.0;
        let ry = f64::from(rtc_y_km) * 1000.0;
        let len = f64::from(length);
        let (ex, ey) = if along_y { (rx, ry + len) } else { (rx + len, ry) };
        let content = super::step_file(
            "IFC4",
            &format!(
                "#1=IFCCARTESIANPOINT(({rx:?},{ry:?},0.));#2=IFCVERTEXPOINT(#1);\n\
                 #3=IFCCARTESIANPOINT(({ex:?},{ey:?},0.));#4=IFCVERTEXPOINT(#3);\n\
                 #5=IFCEDGE(#2,#4);\n\
                 #6=IFCTOPOLOGYREPRESENTATION($,'Reference','Edge',(#5));\n\
                 #7=IFCPRODUCTDEFINITIONSHAPE($,$,(#6));\n\
                 #8=IFCSTRUCTURALCURVEMEMBER('0000000000000000000025',$,'M',$,$,$,#7,.RIGID_JOINED_MEMBER.,$);"
            ),
        );
        let mut decoder = EntityDecoder::new(&content);
        let member = decoder.decode_by_id(8).unwrap();
        let router = GeometryRouter::with_scale_and_rtc(1.0, (rx, ry, 0.0));
        let mesh = router.process_element(&member, &mut decoder).map_err(|e| TestCaseError::fail(e.to_string()))?;
        prop_assert!(!mesh.is_empty());
        let (lo, hi) = mesh.bounds();
        let extents = [f64::from(hi.x - lo.x), f64::from(hi.y - lo.y), f64::from(hi.z - lo.z)];
        prop_assert!(extents.iter().all(|&e| e >= 0.09), "tube collapsed at national-grid coords: {extents:?}");
        let (major, transverse) = if along_y {
            (extents[1], [extents[0], extents[2]])
        } else {
            (extents[0], [extents[1], extents[2]])
        };
        prop_assert!((major - len).abs() <= 0.15, "major extent {major} vs {len}");
        prop_assert!(
            transverse.iter().all(|&e| (e - 0.10).abs() <= 0.01),
            "transverse extents drifted from 0.10 m: {transverse:?}"
        );
    }

    // #11598, #11971: swept disk solids along an IfcGradientCurve directrix
    // track the vertical elevation profile instead of flattening to Z=0.
    #[test]
    fn gradient_curve_directrix_sweeps_follow_elevation(
        horiz_len in 20u16..80,
        grade_thousandths in 10i16..=80,
        uphill in any::<bool>(),
        start_z in 10i16..100,
        radius_cm in 10u16..40,
    ) {
        let len = f64::from(horiz_len);
        let grade = f64::from(grade_thousandths) * 0.001 * if uphill { 1.0 } else { -1.0 };
        let z0 = f64::from(start_z);
        let r = f64::from(radius_cm) * 0.01;
        let seg_len = len * (1.0 + grade * grade).sqrt();
        let content = super::step_file(
            "IFC4X3_ADD2",
            &format!(
                "#1=IFCCARTESIANPOINT((0.,0.));#2=IFCDIRECTION((1.,0.));#3=IFCVECTOR(#2,1.);\n\
                 #4=IFCLINE(#1,#3);#5=IFCAXIS2PLACEMENT2D(#1,#2);\n\
                 #6=IFCCURVESEGMENT(.CONTINUOUS.,#5,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE({len:?}),#4);\n\
                 #7=IFCCOMPOSITECURVE((#6),.F.);\n\
                 #8=IFCCARTESIANPOINT((0.,{z0:?}));#9=IFCDIRECTION((1.,{grade:?}));\n\
                 #11=IFCAXIS2PLACEMENT2D(#8,#9);\n\
                 #12=IFCCURVESEGMENT(.CONTINUOUS.,#11,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE({seg_len:?}),#4);\n\
                 #13=IFCGRADIENTCURVE((#12),.F.,#7,$);\n\
                 #14=IFCSWEPTDISKSOLID(#13,{r:?},$,$,$);\n\
                 #15=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#14));\n\
                 #16=IFCPRODUCTDEFINITIONSHAPE($,$,(#15));\n\
                 #17=IFCBUILDINGELEMENTPROXY('0000000000000000000026',$,$,$,$,$,#16,$,$);"
            ),
        );
        let mut decoder = EntityDecoder::new(&content);
        let product = decoder.decode_by_id(17).unwrap();
        let router = GeometryRouter::with_scale_and_local_frame(1.0, false);
        let mesh = router.process_element(&product, &mut decoder).map_err(|e| TestCaseError::fail(e.to_string()))?;
        prop_assert!(!mesh.is_empty());
        let (lo, hi) = mesh.bounds();
        let z1 = z0 + grade * len;
        prop_assert!((f64::from(lo.z) - (z0.min(z1) - r)).abs() <= 0.05, "lo.z={} vs {}", lo.z, z0.min(z1) - r);
        prop_assert!((f64::from(hi.z) - (z0.max(z1) + r)).abs() <= 0.05, "hi.z={} vs {}", hi.z, z0.max(z1) + r);
    }

    // #7745 (PROC-S2, PROC-S24): a revolved clamped B-spline curve honours
    // IfcSweptSurface.Position and evaluates to its final control point at t_max
    // instead of spiking to the origin.
    #[test]
    fn surface_of_revolution_honours_position_and_bspline_end(
        r_min in 1u16..5,
        bulge in 1u16..4,
        height in 1u16..6,
        (dx, dy, dz) in (-12i16..13, -12i16..13, -12i16..13),
    ) {
        let (r0, r1, h) = (f64::from(r_min), f64::from(r_min + bulge), f64::from(height));
        let (dx, dy, dz) = (f64::from(dx), f64::from(dy), f64::from(dz));
        let content = super::step_file(
            "IFC4X3_ADD2",
            &format!(
                "#1=IFCADVANCEDBREP(#2);#2=IFCCLOSEDSHELL((#3));\n\
                 #3=IFCADVANCEDFACE((#4),#10,.T.);#4=IFCFACEOUTERBOUND(#5,.T.);#5=IFCEDGELOOP(());\n\
                 #10=IFCSURFACEOFREVOLUTION(#13,#25,#11);\n\
                 #11=IFCAXIS1PLACEMENT(#12,#14);#12=IFCCARTESIANPOINT((0.,0.,0.));#14=IFCDIRECTION((0.,0.,1.));\n\
                 #24=IFCCARTESIANPOINT(({dx:?},{dy:?},{dz:?}));#25=IFCAXIS2PLACEMENT3D(#24,$,$);\n\
                 #13=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#15);\n\
                 #15=IFCBSPLINECURVEWITHKNOTS(3,(#16,#17,#18,#19),.UNSPECIFIED.,.F.,.F.,(4,4),(0.,1.),.UNSPECIFIED.);\n\
                 #16=IFCCARTESIANPOINT(({r0:?},0.,0.));#17=IFCCARTESIANPOINT(({r1:?},0.,{z1:?}));\n\
                 #18=IFCCARTESIANPOINT(({r1:?},0.,{z2:?}));#19=IFCCARTESIANPOINT(({r0:?},0.,{h:?}));\n\
                 #20=IFCSHAPEREPRESENTATION($,'Body','AdvancedBrep',(#1));#21=IFCPRODUCTDEFINITIONSHAPE($,$,(#20));\n\
                 #22=IFCBUILDINGELEMENTPROXY('0000000000000000000027',$,$,$,$,$,#21,$,$);",
                z1 = h * 0.3,
                z2 = h * 0.7,
            ),
        );
        let mut decoder = EntityDecoder::new(&content);
        let product = decoder.decode_by_id(22).unwrap();
        let router = GeometryRouter::with_scale_and_local_frame(1.0, false);
        let mesh = router.process_element(&product, &mut decoder).map_err(|e| TestCaseError::fail(e.to_string()))?;
        prop_assert!(!mesh.is_empty());
        for p in mesh.positions.chunks_exact(3) {
            let radial = (f64::from(p[0]) - dx).hypot(f64::from(p[1]) - dy);
            prop_assert!(radial >= r0 - 0.02, "revolved B-spline vertex spiked toward axis: radial={radial} < {r0}");
        }
        let (lo, hi) = mesh.bounds();
        let cx = (f64::from(lo.x) + f64::from(hi.x)) * 0.5;
        let cy = (f64::from(lo.y) + f64::from(hi.y)) * 0.5;
        prop_assert!((cx - dx).abs() <= 0.05 && (cy - dy).abs() <= 0.05, "Position offset lost: center=({cx},{cy}) vs ({dx},{dy})");
        prop_assert!((f64::from(lo.z) - dz).abs() <= 0.05 && (f64::from(hi.z) - (dz + h)).abs() <= 0.05, "z bounds [{}, {}] vs [{dz}, {}]", lo.z, hi.z, dz + h);
    }

    // #7735 (ROUTER-27): raw national-grid geometry inside an IfcRepresentationMap
    // rebases in f64 before f32 narrowing so millimetre features do not collapse.
    #[test]
    fn mapped_source_rebases_national_grid_geometry_before_narrowing(
        rtc_x_km in 2000u32..5000,
        rtc_y_km in 1000u32..4000,
        dx_mm in 10u16..40,
        dy_mm in 10u16..40,
        dz_mm in 10u16..40,
        shape in 0u8..3,
    ) {
        let (rx, ry) = (f64::from(rtc_x_km) * 1000.0, f64::from(rtc_y_km) * 1000.0);
        let (dx, dy, dz) = (f64::from(dx_mm) * 0.001, f64::from(dy_mm) * 0.001, f64::from(dz_mm) * 0.001);
        let corners = [
            [0.4, 0.3, 0.2], [0.4 + dx, 0.3, 0.2], [0.4 + dx, 0.3 + dy, 0.2], [0.4, 0.3 + dy, 0.2],
            [0.4, 0.3, 0.2 + dz], [0.4 + dx, 0.3, 0.2 + dz], [0.4 + dx, 0.3 + dy, 0.2 + dz], [0.4, 0.3 + dy, 0.2 + dz],
        ];
        let faces = [[4, 3, 2, 1], [5, 6, 7, 8], [1, 2, 6, 5], [2, 3, 7, 6], [3, 4, 8, 7], [4, 1, 5, 8]];
        let mut records = "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCLOCALPLACEMENT($,#2);\n".to_string();
        for (i, p) in corners.iter().enumerate() {
            writeln!(records, "#{}=IFCCARTESIANPOINT(({:.6},{:.6},{:.6}));", 10 + i, rx + p[0], ry + p[1], p[2]).unwrap();
        }
        for (i, f) in faces.iter().enumerate() {
            let refs = f.iter().map(|v| format!("#{}", 9 + v)).collect::<Vec<_>>().join(",");
            let idx = f.map(|v| v.to_string()).join(",");
            writeln!(records, "#{a}=IFCPOLYLOOP(({refs}));#{b}=IFCFACEOUTERBOUND(#{a},.T.);#{c}=IFCFACE((#{b}));#{d}=IFCINDEXEDPOLYGONALFACE(({idx}));",
                a = 200 + i, b = 300 + i, c = 400 + i, d = 100 + i).unwrap();
        }
        let coords = corners.iter().map(|p| format!("({:.6},{:.6},{:.6})", rx + p[0], ry + p[1], p[2])).collect::<Vec<_>>().join(",");
        let tris = faces.iter().flat_map(|f| [(f[0], f[1], f[2]), (f[0], f[2], f[3])])
            .map(|(a, b, c)| format!("({a},{b},{c})")).collect::<Vec<_>>().join(",");
        let (item, rep_type) = match shape {
            0 => (format!("IFCTRIANGULATEDFACESET(#700,$,.T.,({tris}),$)"), "Tessellation"),
            1 => ("IFCPOLYGONALFACESET(#700,.T.,(#100,#101,#102,#103,#104,#105),$)".into(), "Tessellation"),
            _ => ("IFCFACETEDBREP(#800)".into(), "Brep"),
        };
        write!(
            records,
            "#700=IFCCARTESIANPOINTLIST3D(({coords}),$);#800=IFCCLOSEDSHELL((#400,#401,#402,#403,#404,#405));#900={item};\n\
             #1000=IFCSHAPEREPRESENTATION($,'Body','{rep_type}',(#900));#1003=IFCREPRESENTATIONMAP(#2,#1000);\n\
             #1004=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);#1005=IFCMAPPEDITEM(#1003,#1004);\n\
             #1006=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#1005));\n\
             #1001=IFCPRODUCTDEFINITIONSHAPE($,$,(#1006));\n\
             #1002=IFCBUILDINGELEMENTPROXY('0000000000000000000028',$,'Box',$,$,#3,#1001,$,$);",
        ).unwrap();
        let content = super::step_file("IFC4", &records);
        let mut decoder = EntityDecoder::new(&content);
        let product = decoder.decode_by_id(1002).unwrap();
        let router = GeometryRouter::with_scale_and_rtc(1.0, (rx, ry, 0.0));
        let mesh = router.process_element(&product, &mut decoder).map_err(|e| TestCaseError::fail(e.to_string()))?;
        prop_assert!(!mesh.is_empty());
        let (lo, hi) = placed_bounds(&mesh);
        for (axis, size) in [dx, dy, dz].into_iter().enumerate() {
            let start = corners[0][axis];
            prop_assert!((lo[axis] - start).abs() <= 1.0e-4, "axis {axis} starts at {} not {start}", lo[axis]);
            prop_assert!((hi[axis] - lo[axis] - size).abs() <= 1.0e-4, "axis {axis} spans {} not {size}", hi[axis] - lo[axis]);
        }
        prop_assert!((mesh_volume(&mesh) - dx * dy * dz).abs() <= 1.0e-7, "vol {} vs {}", mesh_volume(&mesh), dx * dy * dz);
    }
}
