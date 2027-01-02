// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::{GeometryRouter, GpuParametricWriter};
use crate::gpu_parametric_wire::{
    IFGP_KIND_ARBITRARY_EXTRUSION, IFGP_KIND_PARAMETRIC_EXTRUSION, IFGP_KIND_REVOLVED,
    IFGP_KIND_SURFACE_SWEEP, IFGP_KIND_SWEPT_DISK,
};
use ifc_lite_core::EntityDecoder;

fn parse_header_and_records(bytes: &[u8]) -> Vec<(u32, u32, [f32; 4], [f64; 12], Vec<u8>)> {
    assert!(bytes.len() >= 12);
    let ver = u32::from_le_bytes(bytes[4..8].try_into().unwrap());
    let count = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
    assert_eq!(&bytes[0..4], b"IFGP");
    assert_eq!(ver, 1u32);
    let mut off = 12usize;
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        let kind = u32::from_le_bytes(bytes[off..off + 4].try_into().unwrap());
        let entity_id = u32::from_le_bytes(bytes[off + 4..off + 8].try_into().unwrap());
        let mut color = [0.0f32; 4];
        for (i, c) in color.iter_mut().enumerate() {
            let p = off + 8 + i * 4;
            *c = f32::from_le_bytes(bytes[p..p + 4].try_into().unwrap());
        }
        let mut tr = [0.0f64; 12];
        for (i, t) in tr.iter_mut().enumerate() {
            let p = off + 24 + i * 8;
            *t = f64::from_le_bytes(bytes[p..p + 8].try_into().unwrap());
        }
        let payload_len = u32::from_le_bytes(bytes[off + 120..off + 124].try_into().unwrap()) as usize;
        assert_eq!(payload_len % 4, 0);
        off += 124;
        let payload = bytes[off..off + payload_len].to_vec();
        off += payload_len;
        out.push((kind, entity_id, color, tr, payload));
    }
    assert_eq!(off, bytes.len());
    out
}

#[test]
fn extracts_parametric_and_arbitrary_extrusions_with_rtc_and_rejects_zshape_and_blocked() {
    let ifc = "\
ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION((1.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);
#5=IFCCARTESIANPOINT((10000.,20000.,3000.));
#6=IFCAXIS2PLACEMENT3D(#5,#2,#3);
#7=IFCLOCALPLACEMENT($,#6);
#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,400.,200.);
#11=IFCEXTRUDEDAREASOLID(#10,#4,#2,3000.);
#12=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#11));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#14=IFCCOLUMN('0001',$,'Col1',$,$,#7,#13,$);
#20=IFCPOLYLINE((#21,#22,#23,#24,#21));
#21=IFCCARTESIANPOINT((0.,0.));
#22=IFCCARTESIANPOINT((4000.,0.));
#23=IFCCARTESIANPOINT((4000.,3000.));
#24=IFCCARTESIANPOINT((0.,3000.));
#25=IFCPOLYLINE((#26,#27,#28,#29,#26));
#26=IFCCARTESIANPOINT((1000.,1000.));
#27=IFCCARTESIANPOINT((2000.,1000.));
#28=IFCCARTESIANPOINT((2000.,2000.));
#29=IFCCARTESIANPOINT((1000.,2000.));
#30=IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#20,(#25));
#31=IFCEXTRUDEDAREASOLID(#30,#4,#2,250.);
#32=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#31));
#33=IFCPRODUCTDEFINITIONSHAPE($,$,(#32));
#34=IFCSLAB('0002',$,'Slab1',$,$,#7,#33,$);
#40=IFCZSHAPEPROFILEDEF(.AREA.,$,$,200.,100.,10.,10.,$,$);
#41=IFCEXTRUDEDAREASOLID(#40,#4,#2,1000.);
#42=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#41));
#43=IFCPRODUCTDEFINITIONSHAPE($,$,(#42));
#44=IFCBEAM('0003',$,'ZBeam',$,$,#7,#43,$);
ENDSEC;
END-ISO-10303-21;
";
    let mut decoder = EntityDecoder::new(ifc);
    let router = GeometryRouter::with_scale_and_rtc(0.001, (10.0, 20.0, 3.0));
    let mut writer = GpuParametricWriter::new();

    // 1. Rectangular column: RTC (10,20,3) cancels placement (10000mm,20000mm,3000mm) -> translation (0,0,0)!
    let col = decoder.decode_by_id(14).unwrap();
    let ok_col = router.try_extract_gpu_parametric_element(
        &col, &mut decoder, &|_| [0.8, 0.2, 0.1, 1.0], &|_| false, &mut writer,
    );
    assert!(ok_col);

    // 2. Arbitrary slab with interior hole
    let slab = decoder.decode_by_id(34).unwrap();
    let ok_slab = router.try_extract_gpu_parametric_element(
        &slab, &mut decoder, &|_| [0.5, 0.5, 0.5, 1.0], &|_| false, &mut writer,
    );
    assert!(ok_slab);

    // 3. ZShape beam must stay on CPU (returns false, emits nothing)
    let zbeam = decoder.decode_by_id(44).unwrap();
    let ok_z = router.try_extract_gpu_parametric_element(
        &zbeam, &mut decoder, &|_| [1.0; 4], &|_| false, &mut writer,
    );
    assert!(!ok_z);

    // 4. Blocked item (texture/palette/finish) must stay on CPU
    let ok_blocked = router.try_extract_gpu_parametric_element(
        &col, &mut decoder, &|_| [1.0; 4], &|id| id == 11, &mut writer,
    );
    assert!(!ok_blocked);

    assert_eq!(writer.item_count(), 2);
    let records = parse_header_and_records(&writer.into_bytes());
    assert_eq!(records.len(), 2);
    assert_eq!(records[0].0, IFGP_KIND_PARAMETRIC_EXTRUSION);
    assert_eq!(records[0].1, 14);
    assert_eq!(records[0].2, [0.8, 0.2, 0.1, 1.0]);
    assert!(records[0].3[3].abs() < 1e-9 && records[0].3[7].abs() < 1e-9 && records[0].3[11].abs() < 1e-9);
    assert!((records[0].3[0] - 0.001).abs() < 1e-12);
    assert_eq!(records[0].4.len(), 40);

    assert_eq!(records[1].0, IFGP_KIND_ARBITRARY_EXTRUSION);
    assert_eq!(records[1].1, 34);
    let hole_count = u32::from_le_bytes(records[1].4[12..16].try_into().unwrap());
    assert_eq!(hole_count, 1);
}

#[test]
fn arbitrary_extrusion_writes_only_the_validated_contours_13176() {
    use crate::gpu_parametric_wire::GPU_MAX_POLY_VERTS;
    use std::fmt::Write;

    // Alternating radii keep all 192 corners through curve simplification.
    // The closing point makes 193 raw vertices. The empty inner polyline
    // must not leave a hole count or a length word in the IFGP payload.
    let mut points = String::new();
    let mut refs = String::new();
    for i in 0..192 {
        let id = 100 + i;
        let angle = std::f64::consts::TAU * f64::from(i) / 192.0;
        let radius = 10.0 + f64::from(i % 2);
        let (x, y) = (radius * angle.cos(), radius * angle.sin());
        writeln!(points, "#{id}=IFCCARTESIANPOINT(({x:.10},{y:.10}));").unwrap();
        write!(refs, "#{id},").unwrap();
    }
    let ifc = format!("ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#4=IFCAXIS2PLACEMENT3D(#1,$,$);
#5=IFCLOCALPLACEMENT($,#4);
{points}
#19=IFCPOLYLINE(({refs}#100));
#20=IFCPOLYLINE(());
#21=IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#19,(#20));
#25=IFCEXTRUDEDAREASOLID(#21,#4,#2,5.);
#26=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#25));
#27=IFCPRODUCTDEFINITIONSHAPE($,$,(#26));
#28=IFCSLAB('0011',$,'Slab',$,$,#5,#27,$);
ENDSEC;
END-ISO-10303-21;");
    let mut decoder = EntityDecoder::new(&ifc);
    let slab = decoder.decode_by_id(28).unwrap();
    let mut writer = GpuParametricWriter::new();
    assert!(GeometryRouter::new().try_extract_gpu_parametric_element(
        &slab, &mut decoder, &|_| [1.0; 4], &|_| false, &mut writer,
    ));
    let records = parse_header_and_records(&writer.into_bytes());
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].0, IFGP_KIND_ARBITRARY_EXTRUSION);
    let payload = &records[0].4;
    let outer = u32::from_le_bytes(payload[8..12].try_into().unwrap()) as usize;
    let holes = u32::from_le_bytes(payload[12..16].try_into().unwrap());
    assert_eq!(outer, 192);
    assert!(outer <= GPU_MAX_POLY_VERTS);
    assert_eq!(holes, 0);
    assert_eq!(payload.len(), 16 + outer * 16);
}

#[test]
fn extracts_swept_disk_revolved_and_surface_sweep() {
    let ifc = "\
ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('s.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION((1.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);
#5=IFCLOCALPLACEMENT($,#4);
#10=IFCCARTESIANPOINT((0.,0.,0.));
#11=IFCCARTESIANPOINT((0.,0.,5.));
#12=IFCPOLYLINE((#10,#11));
#13=IFCSWEPTDISKSOLID(#12,0.1,0.08,$,$);
#14=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#13));
#15=IFCPRODUCTDEFINITIONSHAPE($,$,(#14));
#16=IFCFLOWSEGMENT('0010',$,'Pipe',$,$,#5,#15,$);
#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,1.,2.);
#21=IFCAXIS2PLACEMENT2D(#22,$);
#22=IFCCARTESIANPOINT((3.,0.));
#23=IFCDIRECTION((0.,1.,0.));
#24=IFCAXIS1PLACEMENT(#1,#23);
#25=IFCREVOLVEDAREASOLID(#20,#4,#24,1.57079632679);
#26=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#25));
#27=IFCPRODUCTDEFINITIONSHAPE($,$,(#26));
#28=IFCBUILDINGELEMENTPROXY('0011',$,'Rev',$,$,#5,#27,$);
#30=IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.2);
#31=IFCSURFACECURVESWEPTAREASOLID(#30,#4,#12,$,$,$);
#32=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#31));
#33=IFCPRODUCTDEFINITIONSHAPE($,$,(#32));
#34=IFCBUILDINGELEMENTPROXY('0012',$,'Sweep',$,$,#5,#33,$);
ENDSEC;
END-ISO-10303-21;
";
    let mut decoder = EntityDecoder::new(ifc);
    let router = GeometryRouter::with_scale_and_rtc(1.0, (0.0, 0.0, 0.0));
    let mut writer = GpuParametricWriter::new();

    for id in [16u32, 28, 34] {
        let ent = decoder.decode_by_id(id).unwrap();
        assert!(router.try_extract_gpu_parametric_element(
            &ent, &mut decoder, &|_| [0.3, 0.6, 0.9, 1.0], &|_| false, &mut writer,
        ));
    }
    let records = parse_header_and_records(&writer.into_bytes());
    assert_eq!(records.len(), 3);
    assert_eq!(records[0].0, IFGP_KIND_SWEPT_DISK);
    assert_eq!(records[0].1, 16);
    let disk_flags = u32::from_le_bytes(records[0].4[12..16].try_into().unwrap());
    assert_ne!(disk_flags & 2, 0, "swept disk emits precomputed u/v axes");
    assert_eq!(records[1].0, IFGP_KIND_REVOLVED);
    assert_eq!(records[1].1, 28);
    assert_eq!(records[2].0, IFGP_KIND_SURFACE_SWEEP);
    assert_eq!(records[2].1, 34);
    let surf_flags = u32::from_le_bytes(records[2].4[0..4].try_into().unwrap());
    assert_ne!(surf_flags & 2, 0, "surface sweep emits precomputed u/v axes");

    // Un-rebased far-world swept disk AND parametric extrusion (5000 km from origin) must fall back to CPU.
    let far_router = GeometryRouter::with_scale_and_rtc(1.0, (-5_000_000.0, 0.0, 0.0));
    let mut far_writer = GpuParametricWriter::new();
    let pipe = decoder.decode_by_id(16).unwrap();
    assert!(!far_router.try_extract_gpu_parametric_element(
        &pipe, &mut decoder, &|_| [1.0; 4], &|_| false, &mut far_writer,
    ));
    let rect_ifc = "\
ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('far.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION((1.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);
#5=IFCLOCALPLACEMENT($,#4);
#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.2,2.0);
#11=IFCEXTRUDEDAREASOLID(#10,#4,#2,3.0);
#12=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#11));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#14=IFCCOLUMN('9999',$,'FarCol',$,$,#5,#13,$);
ENDSEC;
END-ISO-10303-21;
";
    let mut far_dec = EntityDecoder::new(rect_ifc);
    let far_col = far_dec.decode_by_id(14).unwrap();
    assert!(!far_router.try_extract_gpu_parametric_element(
        &far_col, &mut far_dec, &|_| [1.0; 4], &|_| false, &mut far_writer,
    ));
    assert_eq!(far_writer.item_count(), 0);
}

fn revolution_descriptor(
    axis: [f64; 3],
    center: [f64; 2],
    rtc: (f64, f64, f64),
    hollow: bool,
) -> Option<([f64; 12], Vec<u8>)> {
    let (profile, angle) = if hollow {
        ("IFCRECTANGLEHOLLOWPROFILEDEF(.AREA.,$,#21,2.,2.,0.25,$,$)", std::f64::consts::TAU)
    } else {
        ("IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,2.,2.)", std::f64::consts::FRAC_PI_2)
    };
    let [x, y, z] = axis;
    let [cx, cy] = center;
    let ifc = format!("ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,$,$);
#5=IFCLOCALPLACEMENT($,#4);
#19=IFCCARTESIANPOINT(({x:?},{y:?},{z:?}));
#20={profile};
#21=IFCAXIS2PLACEMENT2D(#22,$);
#22=IFCCARTESIANPOINT(({cx:?},{cy:?}));
#23=IFCDIRECTION((0.,1.,0.));
#24=IFCAXIS1PLACEMENT(#19,#23);
#25=IFCREVOLVEDAREASOLID(#20,#4,#24,{angle});
#26=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#25));
#27=IFCPRODUCTDEFINITIONSHAPE($,$,(#26));
#28=IFCBUILDINGELEMENTPROXY('0011',$,'Rev',$,$,#5,#27,$);
ENDSEC;
END-ISO-10303-21;");
    let mut decoder = EntityDecoder::new(&ifc);
    let element = decoder.decode_by_id(28).unwrap();
    let router = GeometryRouter::with_scale_and_rtc(1.0, rtc);
    let mut writer = GpuParametricWriter::new();
    if !router.try_extract_gpu_parametric_element(
        &element, &mut decoder, &|_| [1.0; 4], &|_| false, &mut writer,
    ) {
        assert_eq!(writer.item_count(), 0);
        return None;
    }
    let mut records = parse_header_and_records(&writer.into_bytes());
    assert_eq!(records.len(), 1);
    let (kind, _, _, transform, payload) = records.pop().unwrap();
    assert_eq!(kind, IFGP_KIND_REVOLVED);
    Some((transform, payload))
}

#[test]
fn quarter_turn_preserves_radius_near_and_far_from_origin_13176() {
    for offset in [0.0, 10_000_000.0] {
        let (transform, payload) = revolution_descriptor(
            [offset + 0.25, 0.0, 0.0], [offset + 2.0, 0.0], (offset, 0.0, 0.0), false,
        ).expect("a shared XY shift must stay GPU eligible");
        let read = |i: usize| f32::from_le_bytes(payload[i..i + 4].try_into().unwrap());
        assert_eq!([read(0), read(4), read(8)], [0.0; 3]);
        assert_eq!([read(12), read(16), read(20)], [0.0, 1.0, 0.0]);
        assert_eq!(read(24), std::f32::consts::FRAC_PI_2);
        // The closest edge at X = offset + 1 rotates to local Z = -0.75.
        let inner_x = (44..payload.len()).step_by(8).map(read).fold(f32::INFINITY, f32::min);
        assert_eq!(inner_x - read(0), 0.75);
        assert_eq!(transform[3], 0.25);
        assert_eq!(transform[3] + f64::from(inner_x), 1.0);
    }
}

#[test]
fn full_revolution_rebases_holes_with_outer_and_axis_13176() {
    let descriptor = |d: f64| revolution_descriptor(
        [d + 0.25, d + 0.125, 0.0], [d + 2.0, d], (d, d, 0.0), true,
    ).expect("shared XY shift must preserve the hollow profile");
    let near = descriptor(0.0);
    assert_eq!(u32::from_le_bytes(near.1[40..44].try_into().unwrap()), 1);
    assert_eq!(descriptor(10_000_000.0), near);
}

#[test]
fn revolutions_reject_local_precision_loss_despite_rtc_13176() {
    let d = 10_000_000.0;
    assert!(revolution_descriptor(
        [0.0, 0.0, d + 0.25], [2.0, 0.0], (0.0, 0.0, d), false,
    ).is_none());
    assert!(revolution_descriptor(
        [0.0; 3], [d + 2.25, 0.0], (d, 0.0, 0.0), false,
    ).is_none());
}

#[test]
fn rejects_f32_boundary_clamped_profiles_matching_ts_packer_13176() {
    // Regression for #13176: both profiles hit exact f32 rounding boundaries where f64 passes
    // but f32-rounded wire values exceed the TS parametricExtrusionBudget fillet limits:
    // 1) RHS 0.1 x 0.1 x 0.005 with inner fillet radius = 0.045
    // 2) L-shape 0.15 x 0.1 x 0.01 with oversized root fillet radius clamped to min(w-t, d-t) = 0.09
    let ifc = "\
ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('b.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION((1.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);
#5=IFCLOCALPLACEMENT($,#4);
#10=IFCRECTANGLEHOLLOWPROFILEDEF(.AREA.,$,$,0.1,0.1,0.005,0.045,0.);
#11=IFCEXTRUDEDAREASOLID(#10,#4,#2,3.);
#12=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#11));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#14=IFCCOLUMN('0100',$,'RhsBoundary',$,$,#5,#13,$);
#20=IFCLSHAPEPROFILEDEF(.AREA.,$,$,0.15,0.1,0.01,0.5,0.,$,$);
#21=IFCEXTRUDEDAREASOLID(#20,#4,#2,3.);
#22=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#21));
#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));
#24=IFCBEAM('0101',$,'LShapeBoundary',$,$,#5,#23,$);
#30=IFCRECTANGLEHOLLOWPROFILEDEF(.AREA.,$,$,-0.1,0.1,0.005,0.01,0.01);
#40=IFCROUNDEDRECTANGLEPROFILEDEF(.AREA.,$,$,-0.1,0.1,0.01);
ENDSEC;
END-ISO-10303-21;
";
    let mut decoder = EntityDecoder::new(ifc);
    let router = GeometryRouter::with_scale_and_rtc(1.0, (0.0, 0.0, 0.0));
    let mut writer = GpuParametricWriter::new();
    for bad_id in [30u32, 40u32] {
        let prof = decoder.decode_by_id(bad_id).unwrap();
        assert!(
            super::profiles::extract_parametric_spec(&prof, &mut decoder, crate::TessellationQuality::Medium).is_none(),
            "negative-dimension profile #{bad_id} must return None without panicking"
        );
    }
    for (prod_id, prof_id) in [(14u32, 10u32), (24u32, 20u32)] {
        let prof = decoder.decode_by_id(prof_id).unwrap();
        assert!(
            super::profiles::extract_parametric_spec(&prof, &mut decoder, crate::TessellationQuality::Medium).is_none(),
            "profile #{prof_id} must be rejected by parametric extractor so TS parametricExtrusionBudget never rejects it"
        );
        let ent = decoder.decode_by_id(prod_id).unwrap();
        if router.try_extract_gpu_parametric_element(
            &ent, &mut decoder, &|_| [0.5; 4], &|_| false, &mut writer,
        ) {
            let records = parse_header_and_records(&writer.into_bytes());
            assert_eq!(
                records.last().unwrap().0,
                IFGP_KIND_ARBITRARY_EXTRUSION,
                "boundary profile #{prod_id} may only emit as arbitrary extrusion, never parametric"
            );
            writer = GpuParametricWriter::new();
        }
    }
}

fn sweep_plans(angle: f64) -> (
    crate::processors::swept::RevolvedPlan,
    crate::processors::swept::SurfaceCurveSweepPlan,
) {
    let step = format!("ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCCARTESIANPOINT((0.,0.,5.));
#3=IFCPOLYLINE((#1,#2));
#4=IFCAXIS2PLACEMENT3D(#1,$,$);
#5=IFCDIRECTION((0.,1.,0.));
#6=IFCAXIS1PLACEMENT(#1,#5);
#7=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,2.);
#8=IFCREVOLVEDAREASOLID(#7,#4,#6,{angle});
#9=IFCSURFACECURVESWEPTAREASOLID(#7,#4,#3,$,$,$);
ENDSEC;
END-ISO-10303-21;");
    let mut decoder = EntityDecoder::new(&step);
    let router = GeometryRouter::new();
    let quality = router.tessellation_quality();
    let rev = decoder.decode_by_id(8).unwrap();
    let revolution = super::RevolvedAreaSolidProcessor::new(router.schema().clone())
        .lower(&rev, &mut decoder, quality).unwrap();
    let surf = decoder.decode_by_id(9).unwrap();
    let surface = super::SurfaceCurveSweptAreaSolidProcessor::new(router.schema().clone())
        .lower(&surf, &mut decoder, quality).unwrap().unwrap();

    (revolution, surface)
}

#[test]
fn thin_sweep_writer_falls_back_without_partial_records_15452() {
    use crate::processors::swept::RevolvedPlan;
    use nalgebra::{Matrix4, Point2};

    for angle in [1.2, std::f64::consts::TAU] {
        for (width, peak, dent, rev_ok, surface_ok) in [
            (0.004, 4e-5, 0., false, false),
            (0.004, -4e-5, 0., false, false),
            (0.004, 4e-5, 4e-5, false, false),
            (0.004, 3.6e-7, 0., false, true),
            (0.004, 0., 0., true, true),
            (1., 4e-5, 0., true, true),
            (1., 0., 0., true, true),
        ] {
            let (mut revolution, mut surface) = sweep_plans(angle);
            let RevolvedPlan::Regions { regions, .. } = &mut revolution else { panic!("missing profile") };
            let ring = vec![
                Point2::new(width, -100.), Point2::new(2. * width, -100.),
                Point2::new(2. * width + peak, 0.), Point2::new(2. * width, 100.),
                Point2::new(width, 100.), Point2::new(width + dent, 0.),
            ];
            regions[0].outer = ring.clone();
            surface.regions[0].outer = ring;
            let world = Matrix4::identity();
            let mut writer = GpuParametricWriter::new();
            let start = writer.checkpoint();
            assert_eq!(super::emit_revolved(8, revolution, &world, [1.; 4], &mut writer), rev_ok);
            if !rev_ok {
                assert_eq!(writer.checkpoint(), start);
            }
            let before_surface = writer.checkpoint();
            assert_eq!(super::emit_surface_sweep(9, surface, &world, [1.; 4], &mut writer), surface_ok);
            if !surface_ok {
                assert_eq!(writer.checkpoint(), before_surface);
            }
            let bytes = writer.into_bytes();
            if !rev_ok && !surface_ok {
                assert!(bytes.is_empty());
                continue;
            }
            let records = parse_header_and_records(&bytes);
            assert_eq!(records.len(), usize::from(rev_ok) + usize::from(surface_ok));
            if rev_ok {
                let (kind, id, _, _, payload) = &records[0];
                assert_eq!((*kind, *id), (IFGP_KIND_REVOLVED, 8));
                let full = u32::from_le_bytes(payload[32..36].try_into().unwrap());
                assert_eq!(full, u32::from(angle == std::f64::consts::TAU));
                assert_eq!(u32::from_le_bytes(payload[36..40].try_into().unwrap()), 4);
            }
            if surface_ok {
                let (kind, id, _, _, payload) = records.last().unwrap();
                assert_eq!((*kind, *id), (IFGP_KIND_SURFACE_SWEEP, 9));
                assert_eq!(u32::from_le_bytes(payload[4..8].try_into().unwrap()), 4);
            }
        }
    }
}

#[test]
fn adjacent_sweep_points_must_survive_renderer_cleanup_15452() {
    use crate::processors::swept::RevolvedPlan;
    use nalgebra::{Matrix4, Point2};

    // The first simultaneous pass removes the shoulder but leaves the peak.
    // In pack-sweeps.ts the new neighbours make the peak removable too.
    for (w, h, shoulder, y, peak, scale) in [
        (0.004, 100., 0.0080393, -1., 0.00804, 1.),
        (4., 100000., 8.0395, -500., 8.04, 0.001),
    ] {
        let ring = vec![
            Point2::new(w, -h), Point2::new(2. * w, -h),
            Point2::new(shoulder, y), Point2::new(peak, 0.),
            Point2::new(2. * w, h), Point2::new(w, h),
        ];
        let world = Matrix4::new_scaling(scale);
        for angle in [1.2, std::f64::consts::TAU] {
            let (mut revolution, mut surface) = sweep_plans(angle);
            let RevolvedPlan::Regions { regions, .. } = &mut revolution else { panic!("missing profile") };
            regions[0].outer = ring.clone();
            surface.regions[0].outer = ring.clone();

            // Check the byte length and record count after each refusal.
            let mut writer = GpuParametricWriter::new();
            let (_, control) = sweep_plans(angle);
            assert!(super::emit_surface_sweep(7, control, &world, [1.; 4], &mut writer));
            let before = writer.checkpoint();
            assert!(!super::emit_revolved(8, revolution, &world, [1.; 4], &mut writer));
            assert_eq!(writer.checkpoint(), before);
            assert!(!super::emit_surface_sweep(9, surface, &world, [1.; 4], &mut writer));
            assert_eq!(writer.checkpoint(), before);
            let records = parse_header_and_records(&writer.into_bytes());
            assert_eq!(records.len(), 1);
            assert_eq!((records[0].0, records[0].1), (IFGP_KIND_SURFACE_SWEEP, 7));
        }
    }
}

#[test]
fn sweep_wire_counts_only_the_sanitized_f32_ring_13176() {
    use crate::gpu_parametric_wire::GPU_SWEEP_MAX_PTS;
    use crate::processors::swept::RevolvedPlan;
    use nalgebra::{Matrix4, Point2};

    let (mut revolution, mut surface) = sweep_plans(std::f64::consts::FRAC_PI_2);
    // Inject after lowering so STEP curve simplification cannot remove the adjacent pair.
    let mut ring: Vec<_> = (0..GPU_SWEEP_MAX_PTS).map(|i| {
        let angle = std::f64::consts::TAU * i as f64 / GPU_SWEEP_MAX_PTS as f64;
        Point2::new(3.0 + angle.cos(), angle.sin())
    }).collect();
    ring.insert(1, Point2::new(4.0000002, 0.0));
    assert_ne!(ring[0], ring[1]);
    assert_eq!(ring[0].cast::<f32>(), ring[1].cast::<f32>());
    let RevolvedPlan::Regions { regions, .. } = &mut revolution else { panic!("missing profile") };
    regions[0].outer = ring.clone();
    surface.regions[0].outer = ring;

    let mut writer = GpuParametricWriter::new();
    let world = Matrix4::identity();
    assert!(super::emit_revolved(8, revolution, &world, [1.0; 4], &mut writer));
    assert!(super::emit_surface_sweep(9, surface, &world, [1.0; 4], &mut writer));
    let records = parse_header_and_records(&writer.into_bytes());
    assert_eq!(records.len(), 2);
    for (record, kind, count_at, start) in [
        (&records[0], IFGP_KIND_REVOLVED, 36, 44),
        (&records[1], IFGP_KIND_SURFACE_SWEEP, 4, 16),
    ] {
        assert_eq!(record.0, kind);
        let payload = &record.4;
        let count = u32::from_le_bytes(payload[count_at..count_at + 4].try_into().unwrap()) as usize;
        assert_eq!(count, GPU_SWEEP_MAX_PTS);
        let end = start + 8 * count;
        assert_eq!(payload.len() - end, if kind == IFGP_KIND_REVOLVED { 0 } else { 2 * 3 * 12 });
        assert_ne!(payload[start..start + 8], payload[start + 8..start + 16]);
    }
}

#[test]
fn hollow_disk_wall_must_survive_local_and_placed_rounding_13176() {
    for (x, radius, inner, scale, rtc_x, expected) in [
        (16_384.0, 1.0, 0.999, 1.0, 16_384.0, false),
        (65_536.0, 10.0, 9.997, 1.0, 65_536.0, false),
        (0.0, 1.0, 0.999, 1.0, -16_384.0, false),
        (0.0, 1.0, 0.999, 0.001, -16.0, false),
        (0.0, 1.0, 0.999, 0.001, 0.0, true),
        (0.0, 1.0, 0.999, 1.0, 0.0, true),
        (65_536.0, 10.0, 9.0, 1.0, 0.0, true),
    ] {
        let ifc = format!("ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,$,$);
#5=IFCLOCALPLACEMENT($,#4);
#10=IFCCARTESIANPOINT(({x:?},0.,0.));
#11=IFCCARTESIANPOINT(({x:?},0.,5.));
#12=IFCPOLYLINE((#10,#11));
#13=IFCSWEPTDISKSOLID(#12,{radius:?},{inner:?},$,$);
#14=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#13));
#15=IFCPRODUCTDEFINITIONSHAPE($,$,(#14));
#16=IFCFLOWSEGMENT('0200',$,'HollowPipe',$,$,#5,#15,$);
ENDSEC;
END-ISO-10303-21;");
        let mut decoder = EntityDecoder::new(&ifc);
        let pipe = decoder.decode_by_id(16).unwrap();
        let router = GeometryRouter::with_scale_and_rtc(scale, (rtc_x, 0.0, 0.0));
        let mut writer = GpuParametricWriter::new();
        let emitted = router.try_extract_gpu_parametric_element(
            &pipe, &mut decoder, &|_| [1.0; 4], &|_| false, &mut writer,
        );
        assert_eq!(emitted, expected, "x={x}, scale={scale}, RTC={rtc_x}, inner={inner}");
        assert_eq!(writer.item_count(), usize::from(expected));
    }
}

#[test]
fn rejects_collapsed_f32_stations_ambiguous_closed_wrap_and_pre_scale_f32_overflow_13176() {
    // Regression for #13176:
    // 1) Swept disk from (10_000_000, 0, 0) to (10_000_000.1, 0, 0) with RTC (10_000_000, 0, 0)
    //    has two distinct f64 stations that collapse to the same f32 point before RTC is applied.
    let collapsed_disk_ifc = "\
ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('c.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION((1.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);
#5=IFCLOCALPLACEMENT($,#4);
#10=IFCCARTESIANPOINT((10000000.,0.,0.));
#11=IFCCARTESIANPOINT((10000000.1,0.,0.));
#12=IFCPOLYLINE((#10,#11));
#13=IFCSWEPTDISKSOLID(#12,0.05,$,$,$);
#14=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#13));
#15=IFCPRODUCTDEFINITIONSHAPE($,$,(#14));
#16=IFCFLOWSEGMENT('0200',$,'FarLocalPipe',$,$,#5,#15,$);
ENDSEC;
END-ISO-10303-21;
";
    let mut dec = EntityDecoder::new(collapsed_disk_ifc);
    let rtc_router = GeometryRouter::with_scale_and_rtc(1.0, (10_000_000.0, 0.0, 0.0));
    let mut writer = GpuParametricWriter::new();
    let pipe = dec.decode_by_id(16).unwrap();
    assert!(
        !rtc_router.try_extract_gpu_parametric_element(&pipe, &mut dec, &|_| [1.0; 4], &|_| false, &mut writer),
        "f32-collapsed directrix stations must fall back to CPU even when RTC cancels the coordinate offset"
    );
    assert_eq!(writer.item_count(), 0);

    // 2) mm-unit swept disk whose pre-scale local padded AABB (2e38 + 1e38 * 2 = 4e38) overflows f32
    //    even though the scaled world AABB (0.001 * 4e38 = 4e35) fits in f32.
    let overflow_disk_ifc = "\
ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('o.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION((1.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);
#5=IFCLOCALPLACEMENT($,#4);
#10=IFCCARTESIANPOINT((2.E38,0.,0.));
#11=IFCCARTESIANPOINT((2.E38,1.E38,0.));
#12=IFCPOLYLINE((#10,#11));
#13=IFCSWEPTDISKSOLID(#12,1.E38,$,$,$);
#14=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#13));
#15=IFCPRODUCTDEFINITIONSHAPE($,$,(#14));
#16=IFCFLOWSEGMENT('0201',$,'HugeMmPipe',$,$,#5,#15,$);
ENDSEC;
END-ISO-10303-21;
";
    let mut dec_mm = EntityDecoder::new(overflow_disk_ifc);
    let mm_router = GeometryRouter::with_scale_and_rtc(0.001, (0.0, 0.0, 0.0));
    let mut writer_mm = GpuParametricWriter::new();
    let huge_pipe = dec_mm.decode_by_id(16).unwrap();
    assert!(
        !mm_router.try_extract_gpu_parametric_element(&huge_pipe, &mut dec_mm, &|_| [1.0; 4], &|_| false, &mut writer_mm),
        "sweep bounds that overflow f32 before unit/affine scaling must fall back to CPU"
    );
    assert_eq!(writer_mm.item_count(), 0);

    // 3) Ambiguous 4-station closed sweep whose distinct last corner sits within CURVE_JUNCTION_EPS of station 0
    //    must be rejected so TS resolveStationCount3d never drops the corner.
    let ambiguous_closed = [
        0.0f32, 0.0, 0.0,
        1.0, 0.0, 0.0,
        1.0, 1.0, 0.0,
        5.0e-7, 0.0, 0.0,
    ];
    assert!(!super::sweeps::has_distinct_f32_stations(&ambiguous_closed, true));
    let clean_closed = [
        0.0f32, 0.0, 0.0,
        1.0, 0.0, 0.0,
        1.0, 1.0, 0.0,
        0.0, 1.0, 0.0,
    ];
    assert!(super::sweeps::has_distinct_f32_stations(&clean_closed, true));
}

#[test]
fn asymmetric_i_dimensions_follow_the_file_schema_13176() {
    // IFC2X3 inherits OverallWidth and FlangeThickness. IFC4 names the
    // bottom flange explicitly and permits an omitted top thickness (WR3).
    for (schema, top, thickness) in [("IFC2X3", "9.", 9.), ("IFC4", "$", 12.)] {
        let ifc = format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n\
             #1=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,200.,300.,8.,12.,$,150.,{top},$);\n\
             ENDSEC;\nEND-ISO-10303-21;"
        );
        let mut decoder = EntityDecoder::new(&ifc);
        let profile = decoder.decode_by_id(1).unwrap();
        let spec = super::profiles::extract_parametric_spec(
            &profile,
            &mut decoder,
            crate::TessellationQuality::Medium,
        ).unwrap();
        assert_eq!(&spec.params[..6], &[200., 300., 8., 12., 150., thickness], "{schema}");
    }
}

/// #12952: exercise the IFC product's actual descriptor admission and CPU mesh.
fn extrusion_admission(
    profile: &str, xy: [f64; 2], item_z: f64, dz: f64, depth: f64, rtc_z: f64,
) -> (bool, crate::Mesh) {
    let (accepted, _, mesh) = extrusion_admission_with(
        GpuParametricWriter::ALL_CLASSES, profile, xy, item_z, None, dz, depth, rtc_z,
    );
    (accepted, mesh)
}

/// As [`extrusion_admission`], with a class mask and an optional second body
/// item at `second_z`; also returns the emitted record kinds.
#[allow(clippy::too_many_arguments)]
fn extrusion_admission_with(
    class_mask: u32, profile: &str, [x, y]: [f64; 2], item_z: f64, second_z: Option<f64>,
    dz: f64, depth: f64, rtc_z: f64,
) -> (bool, Vec<u32>, crate::Mesh) {
    let (second, items) = match second_z {
        Some(z) => (format!("#15=IFCCARTESIANPOINT((0.,0.,{z:?}));
#16=IFCAXIS2PLACEMENT3D(#15,$,$);
#17=IFCEXTRUDEDAREASOLID(#10,#16,#6,{depth:?});"), "#11,#17"),
        None => (String::new(), "#11"),
    };
    let dx = if dz.abs() == 1.0 { 0.0 } else { 0.6 };
    let ifc = format!("ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT(({x:?},{y:?},0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCLOCALPLACEMENT($,#2);
#4=IFCCARTESIANPOINT((0.,0.,{item_z:?}));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCDIRECTION(({dx:?},0.,{dz:?}));
#10={profile};
#11=IFCEXTRUDEDAREASOLID(#10,#5,#6,{depth:?});
{second}
#12=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',({items}));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#14=IFCCOLUMN('0001',$,'Column',$,$,#3,#13,$);
#20=IFCCARTESIANPOINT((0.,0.));
#21=IFCCARTESIANPOINT((400.,0.));
#22=IFCCARTESIANPOINT((400.,200.));
#23=IFCCARTESIANPOINT((0.,200.));
#24=IFCPOLYLINE((#20,#21,#22,#23,#20));
#30=IFCCARTESIANPOINT((-1000.,-1000.));
#31=IFCCARTESIANPOINT((1000.,-1000.));
#32=IFCCARTESIANPOINT((1000.,1000.));
#33=IFCCARTESIANPOINT((0.01,1000.));
#34=IFCCARTESIANPOINT((100.,0.));
#35=IFCCARTESIANPOINT((-100.,0.));
#36=IFCCARTESIANPOINT((-0.01,1000.));
#37=IFCCARTESIANPOINT((-1000.,1000.));
#38=IFCPOLYLINE((#30,#31,#32,#33,#34,#35,#36,#37,#30));
#40=IFCCARTESIANPOINT((200.,0.));
#41=IFCCARTESIANPOINT((200.,0.01));
#42=IFCCARTESIANPOINT((0.,0.01));
#43=IFCPOLYLINE((#20,#40,#41,#42,#20));
#44=IFCCARTESIANPOINT((200.,1.));
#45=IFCCARTESIANPOINT((0.,1.));
#46=IFCPOLYLINE((#20,#40,#44,#45,#20));
#47=IFCAXIS2PLACEMENT2D(#20,#48);
#48=IFCDIRECTION((1.,0.002));
#49=IFCAXIS2PLACEMENT2D(#20,#50);
#50=IFCDIRECTION((0.6,0.8));
ENDSEC;
END-ISO-10303-21;");
    let router = GeometryRouter::with_scale_and_rtc(0.001, (0.0, 0.0, rtc_z));
    let mut decoder = EntityDecoder::new(&ifc);
    let product = decoder.decode_by_id(14).unwrap();
    let mut writer = GpuParametricWriter::with_class_mask(class_mask);
    let accepted = router.try_extract_gpu_parametric_element(
        &product, &mut decoder, &|_| [1.; 4], &|_| false, &mut writer,
    );
    let item_count = 1 + usize::from(second_z.is_some());
    assert_eq!(writer.item_count(), if accepted { item_count } else { 0 }, "a refused product leaves no records");
    let kinds = if accepted {
        parse_header_and_records(&writer.into_bytes()).iter().map(|r| r.0).collect()
    } else {
        Vec::new()
    };
    (accepted, kinds, router.process_element(&product, &mut decoder).unwrap())
}

#[test]
fn gpu_extrusions_refuse_thin_translated_plates_when_cpu_unit_rounding_changes_volume_12952() {
    for profile in [
        "IFCRECTANGLEPROFILEDEF(.AREA.,$,$,400.,200.)",
        "IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#24)",
    ] {
        let (near, mesh) = extrusion_admission(profile, [0.; 2], 0., 1., 7., 0.);
        let reference = crate::mesh_check::signed_volume(&mesh);
        assert!(near);
        assert!((reference - 0.00056).abs() < 1e-9);
        let (far, mesh) = extrusion_admission(profile, [0.; 2], 200_000., 1., 7., 200.);
        assert!(!far, "RTC cannot undo file-unit and metre rounding on the CPU");
        let relative_error = (crate::mesh_check::signed_volume(&mesh) / reference - 1.).abs();
        assert!(relative_error > 0.001, "test must reproduce a volume error, got {relative_error}");
        let (thick, _) = extrusion_admission(profile, [0.; 2], 200_000., 1., 5_000., 200.);
        assert!(thick, "resolved RTC still admits a well-conditioned translated extrusion");
    }
}

#[test]
fn gpu_extrusions_admit_every_outward_wound_extrusion_sense_12952() {
    // An oblique downward direction used to get a det < 0 shear: the CPU
    // mesh came out inside out and the GPU (which flips winding under a
    // reflection) had to refuse it. Its local transform is now the same solid
    // swept back with det > 0, so CPU and GPU agree and both are outward.
    // The reflection guard itself is pinned in `gpu_parametric_extrusion`.
    for profile in [
        "IFCRECTANGLEPROFILEDEF(.AREA.,$,$,400.,200.)",
        "IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#24)",
    ] {
        for dz in [-0.8, 0.8, -1.0] {
            let (emitted, mesh) = extrusion_admission(profile, [0.; 2], 0., dz, 200., 0.);
            assert!(emitted, "ExtrudedDirection z={dz}");
            assert!(
                crate::mesh_check::signed_volume(&mesh) > 0.,
                "ExtrudedDirection z={dz}"
            );
        }
    }
}

#[test]
fn safely_rounded_translated_rectangle_stays_on_gpu_12952() {
    for profile in [
        "IFCRECTANGLEPROFILEDEF(.AREA.,$,$,400.,200.)",
        "IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#24)",
    ] {
        let (near, mesh) = extrusion_admission(profile, [0.; 2], 0., 1., 7., 0.);
        let (translated, shifted) = extrusion_admission(profile, [0.; 2], 16_000., 1., 7., 16.);
        assert!(near && translated, "{profile}");
        let relative = crate::mesh_check::signed_volume(&shifted) / crate::mesh_check::signed_volume(&mesh);
        assert!((relative - 1.).abs() < 0.00001);
    }
}

#[test]
fn arbitrary_ring_that_rounds_shut_after_world_placement_falls_back_12952() {
    let profile = "IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#38)";
    assert!(extrusion_admission(profile, [0.; 2], 0., 1., 1000., 0.).0);
    assert!(!extrusion_admission(profile, [512_000., 0.], 0., 1., 1000., 0.).0);
}

#[test]
fn analytic_profiles_with_collapsed_bores_fall_back_12952() {
    let pipe = "IFCCIRCLEHOLLOWPROFILEDEF(.AREA.,$,$,10000.,9999.8)";
    assert!(!extrusion_admission(pipe, [8_192_000.; 2], 0., 1., 1000., 0.).0);
}

/// A strip longer than 10000 times its width is an ordinary box on both
/// paths. The CPU mesh used to have no caps, so the GPU record was refused.
#[test]
fn a_long_thin_strip_has_caps_on_both_paths() {
    for strip in [
        "IFCRECTANGLEPROFILEDEF(.AREA.,$,$,20000.,1.)",
        "IFCRECTANGLEPROFILEDEF(.AREA.,$,$,10000.0001,1.)",
    ] {
        let (admitted, mesh) = extrusion_admission(strip, [0.; 2], 0., 1., 1000., 0.);
        assert!(admitted, "{strip}");
        assert_eq!(mesh.indices.len(), 36, "{strip}: a closed box");
    }
}

/// Source hygiene keeps thin closed faces (#14343) so both paths draw a closed
/// 12-triangle box for sub-15.26 micrometre solids whose f32 corners stay
/// distinct; a solid whose f32 corners collapse and lose faces to CPU cleanup
/// still stays on the CPU.
#[test]
fn a_solid_that_loses_faces_to_cpu_cleanup_stays_on_the_cpu_15210() {
    let rect = |x: f64, y: f64| format!("IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{x:?},{y:?})");
    let ring = |id: u32| format!("IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{id})");
    for (profile, item_z, dz, depth, closed) in [
        (rect(200., 0.01), 0., 1., 100., true),       // 20000:1, kept closed by #14343
        (rect(50., 0.01), 0., 1., 100., true),        // 5000:1, kept closed by #14343
        (rect(400., 200.), 0., 1., 0.01, true),       // thin along the sweep, kept closed by #14343
        (rect(400., 200.), 0., 0.05, 0.1, true),      // 0.1 long, rises < 0.01, kept closed by #14343
        (ring(43), 0., 1., 100., true),               // the 0.01 strip as a drawn contour
        (rect(200., 0.02), 0., 1., 100., true),       // just above the cleanup limit
        (rect(200., 1.), 0., 1., 100., true),
        (ring(46), 0., 1., 100., true),               // the 1 mm strip as a drawn contour
        (rect(400., 200.), 1000., 1., 0.00001, false), // f32-collapsed sweep: CPU drops bare faces
    ] {
        let (admitted, mesh) = extrusion_admission(&profile, [0.; 2], item_z, dz, depth, 0.);
        assert_eq!(crate::exact_topology::strict_closed_mesh(&mesh), closed, "{profile} z {item_z} dz {dz} depth {depth}: CPU");
        assert_eq!(admitted, closed, "{profile} z {item_z} dz {dz} depth {depth}: GPU");
        assert_eq!(mesh.indices.len() == 36, closed, "{profile} z {item_z} dz {dz} depth {depth}: CPU triangles");
    }
}

/// Profiles over 10000:1 were never GPU records while the CPU left out their
/// caps. Each may be one now only if its CPU mesh is closed. With #14343
/// keeping thin fillet faces closed, these filleted strips stay closed on CPU
/// and reach the GPU; the elongated sweep verifies no open CPU mesh is ever
/// admitted.
#[test]
fn elongated_profiles_reach_the_gpu_only_with_a_closed_cpu_mesh_15210() {
    for filleted in [
        "IFCROUNDEDRECTANGLEPROFILEDEF(.AREA.,$,$,1200.,0.1,0.01)",
        "IFCROUNDEDRECTANGLEPROFILEDEF(.AREA.,$,#47,4800.,0.4,0.14)",
        // Just over the probe's own limit of 1000:1, and just under it in f32.
        "IFCROUNDEDRECTANGLEPROFILEDEF(.AREA.,$,$,100.000001,0.1,0.01)",
    ] {
        let (admitted, mesh) = extrusion_admission(filleted, [0.; 2], 0., 1., 100., 0.);
        assert!(crate::exact_topology::strict_closed_mesh(&mesh), "{filleted}: CPU cleanup keeps it closed");
        assert!(admitted, "{filleted}");
    }

    let (mut on_gpu, mut opened) = (0, 0);
    let sizes = [0.02, 0.05, 0.1, 0.4, 0.5, 1., 2., 5.];
    for (t, position) in sizes.iter().flat_map(|&t| ["$", "#47", "#49"].map(|p| (t, p))) {
        let long = 12_000. * t;
        for profile in [
            format!("IFCRECTANGLEPROFILEDEF(.AREA.,$,{position},{long:?},{t:?})"),
            format!("IFCRECTANGLEPROFILEDEF(.AREA.,$,{position},{t:?},{long:?})"),
            format!("IFCROUNDEDRECTANGLEPROFILEDEF(.AREA.,$,{position},{long:?},{t:?},{:?})", t * 0.1),
            format!("IFCROUNDEDRECTANGLEPROFILEDEF(.AREA.,$,{position},{t:?},{long:?},{:?})", t * 0.4),
            format!("IFCROUNDEDRECTANGLEPROFILEDEF(.AREA.,$,{position},{long:?},{t:?},{:?})", t * 0.35),
            format!("IFCRECTANGLEHOLLOWPROFILEDEF(.AREA.,$,{position},{long:?},{t:?},{:?},$,$)", t * 0.2),
            format!("IFCISHAPEPROFILEDEF(.AREA.,$,{position},{t:?},{long:?},{:?},{:?},$)", t * 0.2, t * 0.2),
            format!("IFCLSHAPEPROFILEDEF(.AREA.,$,{position},{long:?},{t:?},{:?},$,$,$)", t * 0.2),
            format!("IFCUSHAPEPROFILEDEF(.AREA.,$,{position},{long:?},{t:?},{:?},{:?},$,$,$)", t * 0.2, t * 0.2),
            format!("IFCTSHAPEPROFILEDEF(.AREA.,$,{position},{long:?},{t:?},{:?},{:?},$,$,$,$,$)", t * 0.2, t * 0.2),
            format!("IFCCSHAPEPROFILEDEF(.AREA.,$,{position},{long:?},{t:?},{:?},{:?},$)", t * 0.2, t * 0.3),
        ] {
            let (admitted, mesh) = extrusion_admission(&profile, [0.; 2], 0., 1., 100., 0.);
            let closed = crate::exact_topology::strict_closed_mesh(&mesh);
            assert!(closed || !admitted, "{profile}: closed on the GPU, open on the CPU");
            on_gpu += usize::from(admitted);
            opened += usize::from(!closed);
        }
    }
    assert!(on_gpu > 0, "at least one elongated profile must reach the GPU (opened={opened})");
}

#[test]
fn near_equal_volume_does_not_hide_cpu_item_rounding_shift_12952() {
    for profile in [
        "IFCRECTANGLEPROFILEDEF(.AREA.,$,$,400.,200.)",
        "IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#24)",
    ] {
        assert!(extrusion_admission(profile, [0.; 2], 0., 1., 500., 0.).0);
        let (accepted, cpu) = extrusion_admission(profile, [0.; 2], 1_000_000., 1., 500., 1000.);
        assert!(!accepted, "{profile}");
        assert!(!extrusion_admission(profile, [0.; 2], 1_000_000., 1., 500., 0.).0, "{profile}");
        let near_zero = cpu.positions.chunks_exact(3)
            .map(|p| f64::from(p[2]) + cpu.origin[2])
            .fold(f64::INFINITY, f64::min);
        assert!(near_zero > 1e-6, "fixture must reproduce the CPU's uniform shift");
    }
}

/// A product from `ISSUE_098` with one or two extruded wall solids. `points`
/// lists the outer ring in metres; the second solid, when present, is a
/// separate box. `per_metre` writes the file in another length unit.
fn wall_admission(points: &[[f64; 2]], second_solid: bool, per_metre: f64) -> (bool, crate::Mesh) {
    use std::fmt::Write;
    let (mut defs, mut refs) = (String::new(), String::new());
    for (i, [x, y]) in points.iter().enumerate() {
        let (x, y) = (x * per_metre, y * per_metre);
        writeln!(defs, "#{}=IFCCARTESIANPOINT(({x:?},{y:?}));", 100 + i).unwrap();
        write!(refs, "#{},", 100 + i).unwrap();
    }
    let items = if second_solid { "#11,#16" } else { "#11" };
    let [depth, cap, width, height] = [3.3, 0.5, 1., 0.5].map(|v: f64| v * per_metre);
    let ifc = format!("ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCLOCALPLACEMENT($,#2);
#4=IFCDIRECTION((0.,0.,1.));
{defs}#9=IFCPOLYLINE(({refs}#100));
#10=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#9);
#11=IFCEXTRUDEDAREASOLID(#10,#2,#4,{depth:?});
#14=IFCCARTESIANPOINT((0.,0.,{depth:?}));
#15=IFCAXIS2PLACEMENT3D(#14,$,$);
#16=IFCEXTRUDEDAREASOLID(#17,#15,#4,{cap:?});
#17=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{width:?},{height:?});
#12=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',({items}));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#18=IFCWALL('0001',$,'Wall',$,$,#3,#13,$,$);
ENDSEC;
END-ISO-10303-21;");
    let router = GeometryRouter::with_scale(1. / per_metre);
    let mut decoder = EntityDecoder::new(&ifc);
    let wall = decoder.decode_by_id(18).unwrap();
    let mut writer = GpuParametricWriter::new();
    let accepted = router.try_extract_gpu_parametric_element(
        &wall, &mut decoder, &|_| [1.; 4], &|_| false, &mut writer,
    );
    assert_eq!(writer.item_count(), usize::from(accepted), "a refusal writes no record");
    (accepted, router.process_element(&wall, &mut decoder).unwrap())
}

// `ISSUE_098` #927056: the top edge repeats nearly collinear vertices that GPU
// sanitizing removes. The CPU sides keep them, so its cap must too.
const WALL_098: [[f64; 2]; 10] = [
    [3.13138904793335, -0.275000000000013], [3.16689211309, -0.219727010271848],
    [3.46413362287061, 0.243033792053013], [3.48466622603057, 0.274999999999994],
    [2.70024359697616, 0.274999999999993], [2.70000000000005, 0.274999999999992],
    [2.40000000000005, 0.274999999999992], [0.30000000000002, 0.274999999999993],
    [0., 0.274999999999993], [0., -0.275000000000013],
];

// #14671: a complete fan now preserves the original 244 µm subdivision.
// The CPU and GPU should agree even though only the GPU removes the vertex.
#[test]
fn repaired_wall_098_has_a_closed_cpu_cap_and_is_admitted() {
    for per_metre in [1., 1000.] {
        let (accepted, cpu) = wall_admission(&WALL_098, false, per_metre);
        assert!(crate::exact_topology::strict_closed_mesh(&cpu), "{per_metre} units per metre");
        assert!(accepted, "{per_metre} units per metre");
    }
}

#[test]
fn an_incomplete_cpu_cap_on_a_sanitized_ring_stays_on_cpu() {
    // Add a reflex hook on the bottom so no single-corner fan covers the ring:
    // straight-rim fan recovery declines it, earcut clips the collinear 244 µm
    // top-edge triangle into a zero-area f32 face, and GPU sanitizing drops it.
    let mut hooked = WALL_098.to_vec();
    hooked.extend_from_slice(&[
        [0., -1.2],
        [1.2, -1.2],
        [1.2, -0.8],
        [0.4, -0.8],
        [0.4, -0.45],
        [2.6, -0.45],
        [2.6, -1.2],
        [3.13138904793335, -1.2],
    ]);
    for per_metre in [1., 1000.] {
        let (accepted, cpu) = wall_admission(&hooked, false, per_metre);
        assert!(!crate::exact_topology::strict_closed_mesh(&cpu), "the test must reproduce the open CPU cap");
        assert!(!accepted, "{per_metre} units per metre");
        // Without the vertex the CPU cap skips, both paths close and the GPU keeps it.
        let mut kept = hooked.clone();
        kept.remove(4);
        let (accepted, cpu) = wall_admission(&kept, false, per_metre);
        assert!(crate::exact_topology::strict_closed_mesh(&cpu));
        assert!(accepted, "{per_metre} units per metre");
    }
}

/// Sanitizing drops a vertex that turns by less than a millionth. Over 200 m
/// that hides a peak of 40 micrometres, 1 % of a 4 mm strip. Both meshes are
/// closed, so only the size of the change tells them apart. The CPU keeps it.
#[test]
fn a_contour_that_sanitizing_changes_visibly_stays_on_cpu_15210() {
    let strip = |half: f64, bottom: f64, top: f64| {
        [[-100., -half], [0., -half - bottom], [100., -half], [100., half], [0., half + top], [-100., half]]
    };
    for per_metre in [1., 1000.] {
        for (half, bottom, top, on_gpu) in [
            (0.002, 0., 0.00004, false),
            (0.002, 0., -0.00004, false),
            (0.002, -0.00004, 0.00004, false), // a dent and a bump: the area stays the same
            (10., 0., 0.00004, true),          // the same peak on a 20 m wide slab
        ] {
            let ring = strip(half, bottom, top);
            // The straight side's middle vertex would open the CPU cap.
            let ring: Vec<_> = ring.into_iter().filter(|p| p[0] != 0. || p[1].abs() != half).collect();
            let (accepted, cpu) = wall_admission(&ring, false, per_metre);
            let what = format!("half {half}, bottom {bottom}, top {top}, {per_metre} units per metre");
            assert!(crate::exact_topology::strict_closed_mesh(&cpu), "{what}: the closure probe must not decide this");
            assert_eq!(accepted, on_gpu, "{what}");
            // What the GPU would draw: the rectangle without the peaks.
            let volume = crate::router::voids::geom::mesh_signed_volume(&cpu).abs();
            let record = 200. * 2. * half * 3.3;
            assert!(!accepted || (volume / record - 1.).abs() < 0.001, "{what}: CPU {volume}, GPU {record}");
        }
    }
}

#[test]
fn a_product_with_several_solids_stays_on_cpu() {
    let square = [[0., 0.], [1., 0.], [1., 1.], [0., 1.]];
    assert!(wall_admission(&square, false, 1.).0);
    assert!(!wall_admission(&square, true, 1.).0);
}

/// #13589: a rectangle that fails the analytic precision bound falls through to
/// an arbitrary-extrusion record, and the class mask gates the record it would
/// write. A product with both items leaves no GPU records under the one-record admission rule.
#[test]
fn class_mask_gates_rectangle_that_falls_through_to_arbitrary_tier_13589() {
    use GpuParametricWriter as W;
    let rect = "IFCRECTANGLEPROFILEDEF(.AREA.,$,$,400.,200.)";
    let analytic = 1 << IFGP_KIND_PARAMETRIC_EXTRUSION;
    let arbitrary = 1 << IFGP_KIND_ARBITRARY_EXTRUSION;
    let near = |mask| extrusion_admission_with(mask, rect, [0.; 2], 0., None, 1., 7., 0.);
    let far = |mask| extrusion_admission_with(mask, rect, [16_000., 0.], 16_000., None, 1., 7., 16.);
    // Analytic item first, then an item that needs the arbitrary fall-through.
    let mixed = |mask| extrusion_admission_with(mask, rect, [16_000., 0.], 0., Some(16_000.), 1., 7., 16.);
    assert_eq!(near(W::ALL_CLASSES).1, [IFGP_KIND_PARAMETRIC_EXTRUSION]);
    assert_eq!(far(W::ALL_CLASSES).1, [IFGP_KIND_ARBITRARY_EXTRUSION]);
    assert!(!mixed(W::ALL_CLASSES).0, "#13658 keeps multi-solid products on the CPU");
    assert_eq!(near(analytic).1, [IFGP_KIND_PARAMETRIC_EXTRUSION]);
    assert!(!far(analytic).0, "analytic-only must not emit the arbitrary fall-through");
    assert!(!mixed(analytic).0, "a class mask cannot partially admit the product");
    // Classification follows the profile type: an analytic profile needs the
    // analytic class even when only its arbitrary fall-through would be written.
    assert!(!near(arbitrary).0 && !far(arbitrary).0);
}


#[test]
fn asymmetric_root_fillets_require_cpu_13783() {
    for (schema, radii) in [
        ("IFC4", "20.,150.,12.,$"), ("IFC4", "$,150.,12.,8."),
        ("IFC2X3", "20.,150.,12.,$"), ("IFC2X3", "$,150.,12.,8."),
    ] {
        let data = format!("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n\
            #1=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,200.,300.,8.,12.,{radii});\n\
            ENDSEC;\nEND-ISO-10303-21;");
        let mut decoder = EntityDecoder::new(&data);
        let profile = decoder.decode_by_id(1).unwrap();
        assert!(super::profiles::extract_parametric_spec(
            &profile, &mut decoder, crate::TessellationQuality::Medium,
        ).is_none());
    }
}

/// #16108: the GPU outlines have no sloped faces, no flange edge radii on an
/// I and no bend radius on a C. Such sections stay on the CPU, the same
/// sections without them do not. Below Medium a radius isn't drawn at all.
#[test]
fn slopes_and_bends_the_gpu_cannot_draw_stay_on_the_cpu_16108() {
    use crate::TessellationQuality::{Low, Medium};
    for (record, medium, low) in [
        ("IFCISHAPEPROFILEDEF(.AREA.,$,$,90.,200.,7.5,11.3,7.5,0.,0.)", true, true),
        ("IFCISHAPEPROFILEDEF(.AREA.,$,$,90.,200.,7.5,11.3,7.5,4.5,$)", false, true),
        ("IFCISHAPEPROFILEDEF(.AREA.,$,$,90.,200.,7.5,11.3,7.5,$,0.14)", false, false),
        ("IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,90.,200.,8.,12.,$,80.,12.,$,$,$,$,$)", true, true),
        ("IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,90.,200.,8.,12.,$,80.,12.,$,4.,$,$,$)", false, false),
        ("IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,90.,200.,8.,12.,$,80.,12.,$,$,0.1,$,$)", false, false),
        ("IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,90.,200.,8.,12.,$,80.,12.,$,$,$,4.,$)", false, false),
        ("IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,90.,200.,8.,12.,$,80.,12.,$,$,$,$,0.1)", false, false),
        ("IFCUSHAPEPROFILEDEF(.AREA.,$,$,200.,75.,8.5,11.5,11.5,6.,$)", true, true),
        ("IFCUSHAPEPROFILEDEF(.AREA.,$,$,200.,75.,8.5,11.5,11.5,6.,0.08)", false, false),
        ("IFCTSHAPEPROFILEDEF(.AREA.,$,$,80.,80.,9.,9.,9.,4.5,2.,$,0.)", true, true),
        ("IFCTSHAPEPROFILEDEF(.AREA.,$,$,80.,80.,9.,9.,9.,4.5,2.,0.02,$)", false, false),
        ("IFCTSHAPEPROFILEDEF(.AREA.,$,$,80.,80.,9.,9.,9.,4.5,2.,$,0.02)", false, false),
        ("IFCCSHAPEPROFILEDEF(.AREA.,$,$,200.,75.,2.5,20.,$)", true, true),
        ("IFCCSHAPEPROFILEDEF(.AREA.,$,$,200.,75.,2.5,20.,5.)", false, true),
    ] {
        let data = format!("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
            #1={record};\nENDSEC;\nEND-ISO-10303-21;");
        for (quality, admitted) in [(Medium, medium), (Low, low)] {
            let mut decoder = EntityDecoder::new(&data);
            let profile = decoder.decode_by_id(1).unwrap();
            let spec = super::profiles::extract_parametric_spec(&profile, &mut decoder, quality);
            assert_eq!(spec.is_some(), admitted, "{record} at {quality:?}");
        }
    }
}
