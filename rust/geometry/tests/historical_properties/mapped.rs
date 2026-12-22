// SPDX-License-Identifier: MPL-2.0

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{placement::resolve_chain, Point3};
use proptest::prelude::*;

/// Bounds with the mesh's own origin added. Local on purpose: `replay.mjs`
/// builds `common.rs` at commits whose `Mesh` has no `origin`.
fn placed_bounds(mesh: &ifc_lite_geometry::Mesh) -> ([f64; 3], [f64; 3]) {
    let ((lo, hi), o) = (mesh.bounds(), mesh.origin);
    let place = |p: [f32; 3]| std::array::from_fn(|axis| f64::from(p[axis]) + o[axis]);
    (place([lo.x, lo.y, lo.z]), place([hi.x, hi.y, hi.z]))
}

proptest! {
    #![proptest_config(super::config())]

    // #8238: reversing a grid curve and flipping SameSense preserve the
    // effective axis and hence the offset intersection along its left normal.
    #[test]
    fn grid_intersection_follows_effective_axis_sense(
        (x, y) in (-50i32..50, -50i32..50),
        p_offset in 1i32..20,
        q_offset in 1i32..20,
        z in -50i32..50,
        p_reversed in any::<bool>(),
        q_reversed in any::<bool>(),
    ) {
        let p_tip = x + if p_reversed { -10 } else { 10 };
        let q_tip = y + if q_reversed { -10 } else { 10 };
        let p_sense = if p_reversed { ".F." } else { ".T." };
        let q_sense = if q_reversed { ".F." } else { ".T." };
        let file = format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
             #1=IFCCARTESIANPOINT(({x}.,{y}.));\n\
             #2=IFCCARTESIANPOINT(({p_tip}.,{y}.));\n\
             #3=IFCPOLYLINE((#1,#2));\n\
             #4=IFCGRIDAXIS('P',#3,{p_sense});\n\
             #5=IFCCARTESIANPOINT(({x}.,{q_tip}.));\n\
             #6=IFCPOLYLINE((#1,#5));\n\
             #7=IFCGRIDAXIS('Q',#6,{q_sense});\n\
             #8=IFCVIRTUALGRIDINTERSECTION((#4,#7),({p_offset}.,{q_offset}.,{z}.));\n\
             #9=IFCGRIDPLACEMENT($,#8,$);\nENDSEC;\nEND-ISO-10303-21;"
        );
        let mut decoder = EntityDecoder::new(&file);
        let placement = decoder.decode_by_id(9).unwrap();
        let transform = resolve_chain(&placement, &mut decoder).map_err(|e| TestCaseError::fail(e.to_string()))?;
        let expected = Point3::new(f64::from(x - q_offset), f64::from(y + p_offset), f64::from(z));
        prop_assert!((transform.transform_point(&Point3::origin()) - expected).norm() < 1e-9);
    }

    // #8401: omitted Axis2 in a 3D map is the projected positive Y axis.
    // A reversal of exactly one of X and Z therefore reflects the source.
    #[test]
    fn mapped_3d_operator_with_omitted_axis2_keeps_positive_y(
        (tx, ty, tz) in (-50i32..50, -50i32..50, -50i32..50),
        (w, h, d) in (1i32..8, 1i32..8, 1i32..8),
        scale in 1i32..4,
        reverse_x in any::<bool>(),
    ) {
        use ifc_lite_geometry::GeometryRouter;
        let (sx, sz) = if reverse_x { (-1, 1) } else { (1, -1) };
        let file = format!(
            "DATA;\n\
             #1=IFCCARTESIANPOINT(({tx}.,{ty}.,{tz}.));\n\
             #2=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #3=IFCAXIS2PLACEMENT3D(#2,$,$);\n\
             #4=IFCBLOCK(#3,{w}.,{h}.,{d}.);\n\
             #5=IFCSHAPEREPRESENTATION($,'Body','CSG',(#4));\n\
             #6=IFCREPRESENTATIONMAP(#3,#5);\n\
             #7=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#12,$,#1,{scale}.,#13);\n\
             #8=IFCMAPPEDITEM(#6,#7);\n\
             #9=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#8));\n\
             #10=IFCPRODUCTDEFINITIONSHAPE($,$,(#9));\n\
             #11=IFCBUILDINGELEMENTPROXY('0000000000000000000000',$,$,$,$,$,#10,$,$);\n\
             #12=IFCDIRECTION(({sx}.,0.,0.));\n\
             #13=IFCDIRECTION((0.,0.,{sz}.));\nENDSEC;"
        );
        let mut decoder = EntityDecoder::new(&file);
        let product = decoder.decode_by_id(11).unwrap();
        let router = GeometryRouter::with_scale_and_local_frame(1.0, false);
        let mesh = router.process_element(&product, &mut decoder).map_err(|e| TestCaseError::fail(e.to_string()))?;
        prop_assert!(!mesh.is_empty());
        let (lo, hi) = mesh.bounds();
        let dx = sx * w * scale;
        let dz = sz * d * scale;
        prop_assert_eq!([lo.x, lo.y, lo.z], [tx + dx.min(0), ty, tz + dz.min(0)].map(|v| v as f32));
        prop_assert_eq!([hi.x, hi.y, hi.z], [tx + dx.max(0), ty + h * scale, tz + dz.max(0)].map(|v| v as f32));
    }

    // #9186: each authored occurrence of a map contributes geometry.
    // The same source may be visited repeatedly at distinct target transforms.
    #[test]
    fn shared_representation_keeps_every_mapped_occurrence(
        width in 1i32..8,
        gap in 1i32..8,
        count in 2i32..9,
        reverse in any::<bool>(),
    ) {
        use ifc_lite_geometry::GeometryRouter;
        use std::fmt::Write;

        let mut records = format!(
            "#1=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
             #3=IFCBLOCK(#2,{width}.,2.,3.);\n\
             #4=IFCSHAPEREPRESENTATION($,'Body','CSG',(#3));\n\
             #5=IFCREPRESENTATIONMAP(#2,#4);\n"
        );
        let stride = width + gap;
        let mut items = Vec::new();
        for occurrence in 0..count {
            let point = 10 + 3 * occurrence;
            let operator = point + 1;
            let item = point + 2;
            let x = occurrence * stride;
            writeln!(records,
                "#{point}=IFCCARTESIANPOINT(({x}.,0.,0.));\n\
                 #{operator}=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#{point},1.,$);\n\
                 #{item}=IFCMAPPEDITEM(#5,#{operator});"
            ).unwrap();
            items.push(format!("#{item}"));
        }
        if reverse {
            items.reverse();
        }
        let items = items.join(",");
        write!(records,
            "#100=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',({items}));\n\
             #101=IFCPRODUCTDEFINITIONSHAPE($,$,(#100));\n\
             #102=IFCBUILDINGELEMENTPROXY('0000000000000000000000',$,$,$,$,$,#101,$,$);"
        ).unwrap();
        let file = super::step_file("IFC4", &records);
        let mut decoder = EntityDecoder::new(&file);
        let product = decoder.decode_by_id(102).unwrap();
        let router = GeometryRouter::with_scale_and_local_frame(1.0, false);
        let mesh = router.process_element(&product, &mut decoder).map_err(|e| TestCaseError::fail(e.to_string()))?;
        let mut seen = vec![false; count as usize];
        for triangle in mesh.indices.chunks_exact(3) {
            let x = [triangle[0], triangle[1], triangle[2]].map(|vertex| mesh.positions[3 * vertex as usize]);
            let occurrence = (x[0] / stride as f32).floor() as usize;
            prop_assert!(occurrence < seen.len());
            let start = occurrence as f32 * stride as f32;
            prop_assert!(x.iter().all(|x| (start..=start + width as f32).contains(x)));
            seen[occurrence] = true;
        }
        prop_assert!(seen.into_iter().all(|found| found));
    }

    // #12398: a georeferenced mapped face rebases in its own source frame in f64
    // so fractional dimensions survive a translating or 90°-rotating MappingTarget.
    #[test]
    fn mapped_georeferenced_face_keeps_precision_under_moving_target(
        base_km in 5000u32..9000,
        span_cm in 1015u16..1085,
        rotating in any::<bool>(),
    ) {
        use ifc_lite_geometry::GeometryRouter;
        let base = f64::from(base_km) * 1000.0;
        let span = f64::from(span_cm) * 0.01;
        // `low` and `high`: the face's corners once mapped, less the rebase.
        let (corner, axes, tx, rtc, low, high) = if rotating {
            (base, "#42,#43", 0.0, (0.0, base, 0.0), [-10.0, 0.0], [0.0, span])
        } else {
            (base * 2.0, "$,$", -base, (base, 0.0, 0.0), [0.0, 0.0], [span, 10.0])
        };
        let far = corner + span;
        let file = super::step_file(
            "IFC4",
            &format!(
                "#1=IFCCARTESIANPOINT(({corner:.1},0.,0.));#2=IFCCARTESIANPOINT(({far:.2},0.,0.));\n\
                 #3=IFCCARTESIANPOINT(({far:.2},10.,0.));#4=IFCCARTESIANPOINT(({corner:.1},10.,0.));\n\
                 #5=IFCPOLYLOOP((#1,#2,#3,#4));#6=IFCFACEOUTERBOUND(#5,.T.);\n\
                 #18=IFCCARTESIANPOINT((0.,0.,0.));#7=IFCAXIS2PLACEMENT3D(#1,$,$);#8=IFCPLANE(#7);\n\
                 #9=IFCFACESURFACE((#6),#8,.T.);#10=IFCTOPOLOGYREPRESENTATION($,'Reference','Face',(#9));\n\
                 #19=IFCAXIS2PLACEMENT3D(#18,$,$);#11=IFCREPRESENTATIONMAP(#19,#10);\n\
                 #12=IFCCARTESIANPOINT(({tx:.1},0.,0.));\n\
                 #42=IFCDIRECTION((0.,1.,0.));#43=IFCDIRECTION((-1.,0.,0.));\n\
                 #13=IFCCARTESIANTRANSFORMATIONOPERATOR3D({axes},#12,$,$);\n\
                 #14=IFCMAPPEDITEM(#11,#13);\n\
                 #15=IFCSHAPEREPRESENTATION($,'Reference','MappedRepresentation',(#14));\n\
                 #16=IFCPRODUCTDEFINITIONSHAPE($,$,(#15));\n\
                 #17=IFCSTRUCTURALSURFACEMEMBER('0000000000000000000029',$,'Plate',$,$,$,#16,.SHELL.,$);"
            ),
        );
        let mut decoder = EntityDecoder::new(&file);
        let member = decoder.decode_by_id(17).unwrap();
        let router = GeometryRouter::with_scale_and_rtc(1.0, rtc);
        let mesh = router.process_element(&member, &mut decoder).map_err(|e| TestCaseError::fail(e.to_string()))?;
        prop_assert!(!mesh.is_empty());
        let (lo, hi) = placed_bounds(&mesh);
        for axis in 0..2 {
            prop_assert!((lo[axis] - low[axis]).abs() <= 1.0e-3, "axis {axis} starts at {} not {}", lo[axis], low[axis]);
            prop_assert!((hi[axis] - high[axis]).abs() <= 1.0e-3, "axis {axis} ends at {} not {}", hi[axis], high[axis]);
        }
    }

}
