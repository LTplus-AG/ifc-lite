// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #14671 (`#92642` in `S_Office_Integrated Design Archi.ifc`):
//! narrow metre-unit retry for a sub-metre `IfcBooleanResult` DIFFERENCE cut
//! whose file-unit output tears open under source cleanup.

use ifc_lite_core::{EntityDecoder, EntityScanner};
use ifc_lite_geometry::{
    ClippingProcessor, GeometryRouter, GroupCut, Mesh, local_frame_set_enabled_override,
    propagate_voids_to_parts,
};
use rustc_hash::FxHashMap;
use std::collections::HashMap;

#[path = "corpus/rtc_frame.rs"]
mod census_rtc;

struct LocalFrameGuard;

impl LocalFrameGuard {
    fn set(enabled: bool) -> Self {
        local_frame_set_enabled_override(Some(enabled));
        Self
    }
}

impl Drop for LocalFrameGuard {
    fn drop(&mut self) {
        local_frame_set_enabled_override(None);
    }
}

fn edge_counts_at(mesh: &Mesh, grid: Option<f64>) -> (usize, usize) {
    let key = |i: u32| -> [i64; 3] {
        let b = i as usize * 3;
        let p = [mesh.positions[b], mesh.positions[b + 1], mesh.positions[b + 2]];
        match grid {
            None => [
                p[0].to_bits() as i64,
                p[1].to_bits() as i64,
                p[2].to_bits() as i64,
            ],
            Some(g) => [
                ((p[0] as f64 + mesh.origin[0]) / g).round() as i64,
                ((p[1] as f64 + mesh.origin[1]) / g).round() as i64,
                ((p[2] as f64 + mesh.origin[2]) / g).round() as i64,
            ],
        }
    };
    let mut counts: HashMap<([i64; 3], [i64; 3]), usize> = HashMap::new();
    for tri in mesh.indices.chunks_exact(3) {
        for &(a, b) in &[(tri[0], tri[1]), (tri[1], tri[2]), (tri[2], tri[0])] {
            let (ka, kb) = (key(a), key(b));
            if ka == kb {
                continue;
            }
            let edge = if ka < kb { (ka, kb) } else { (kb, ka) };
            *counts.entry(edge).or_insert(0) += 1;
        }
    }
    let open = counts.values().filter(|&&c| c == 1).count();
    let nm = counts.values().filter(|&&c| c > 2).count();
    (open, nm)
}

fn signed_volume(mesh: &Mesh) -> f64 {
    mesh.indices
        .chunks_exact(3)
        .map(|t| {
            let p = |i: u32| {
                let b = i as usize * 3;
                [
                    mesh.positions[b] as f64,
                    mesh.positions[b + 1] as f64,
                    mesh.positions[b + 2] as f64,
                ]
            };
            let (a, b, c) = (p(t[0]), p(t[1]), p(t[2]));
            (a[0] * (b[1] * c[2] - b[2] * c[1])
                + a[1] * (b[2] * c[0] - b[0] * c[2])
                + a[2] * (b[0] * c[1] - b[1] * c[0]))
                / 6.0
        })
        .sum()
}

fn build_void_index(content: &str) -> FxHashMap<u32, Vec<u32>> {
    let mut void_index: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    let mut scanner = EntityScanner::new(content);
    let mut decoder = EntityDecoder::new(content);
    while let Some((id, type_name, start, end)) = scanner.next_entity() {
        if type_name == "IFCRELVOIDSELEMENT" {
            if let Ok(entity) = decoder.decode_at_with_id(id, start, end) {
                if let (Some(h), Some(o)) = (entity.get_ref(4), entity.get_ref(5)) {
                    void_index.entry(h).or_default().push(o);
                }
            }
        }
    }
    let _ = propagate_voids_to_parts(&mut void_index, content, &mut decoder);
    void_index
}

fn mesh_element_with_voids(content: &str, id: u32, local_frame: bool) -> Mesh {
    let _guard = LocalFrameGuard::set(local_frame);
    let frame = census_rtc::ModelFrame::new(content);
    let mut dec = frame.decoder();
    let router = frame.router(&mut dec);
    let voids = build_void_index(content);
    let entity = dec.decode_by_id(id).expect("decode target element");
    router
        .process_element_with_voids(&entity, &mut dec, &voids)
        .expect("mesh target element with voids")
}

/// Build an inline IFC with a board minus an H-shaped cutter whose front face
/// tilts by `tilt_m` (in metres) across `3.75 m`, matching S_Office `#92642`
/// step 3 (`#92632`). `unit_prefix` is `".MILLI."` (with `scale = 1000.0`) or
/// `"$"` (with `scale = 1.0`).
fn tilted_board_cut_ifc(unit_prefix: &str, scale: f64, tilt_m: f64) -> String {
    let s = |m: f64| m * scale;
    let x1 = s(1.825);
    let x2 = s(1.915);
    let x3 = s(3.750);
    let y0 = s(0.110);
    let y1 = s(0.125);
    let yt1 = s(0.110 + tilt_m * (1.825 / 3.750));
    let yt2 = s(0.110 + tilt_m * (1.915 / 3.750));
    let yt3 = s(0.110 + tilt_m);
    let z1 = s(0.065);
    let z2 = s(2.715);
    let z3 = s(2.730);
    let z4 = s(3.900);
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');\nFILE_NAME('tilted_board.ifc','2026-12-24T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n\
         #1=IFCSIUNIT(*,.LENGTHUNIT.,{unit_prefix},.METRE.);\n\
         #2=IFCUNITASSIGNMENT((#1));\n\
         #3=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #4=IFCDIRECTION((0.,0.,1.));\n\
         #5=IFCDIRECTION((1.,0.,0.));\n\
         #6=IFCAXIS2PLACEMENT3D(#3,#4,#5);\n\
         #7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#6,$);\n\
         #8=IFCPROJECT('0000000000000000000003',$,'P',$,$,$,$,(#7),#2);\n\
         #9=IFCLOCALPLACEMENT($,#6);\n\
         #10=IFCCARTESIANPOINT((0.,{y0}));\n\
         #11=IFCCARTESIANPOINT(({x3},{y0}));\n\
         #12=IFCCARTESIANPOINT(({x3},{y1}));\n\
         #13=IFCCARTESIANPOINT((0.,{y1}));\n\
         #14=IFCPOLYLINE((#10,#11,#12,#13,#10));\n\
         #15=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#14);\n\
         #16=IFCEXTRUDEDAREASOLID(#15,#6,#4,{z4});\n\
         #20=IFCCARTESIANPOINT(({x3},{yt3},{z3}));\n\
         #21=IFCCARTESIANPOINT(({x3},{yt3},{z2}));\n\
         #22=IFCCARTESIANPOINT(({x3},{y1},{z2}));\n\
         #23=IFCCARTESIANPOINT(({x3},{y1},{z4}));\n\
         #24=IFCCARTESIANPOINT(({x3},{yt3},{z4}));\n\
         #25=IFCCARTESIANPOINT(({x2},{yt2},{z3}));\n\
         #26=IFCCARTESIANPOINT(({x2},{yt2},{z2}));\n\
         #27=IFCCARTESIANPOINT(({x2},{y1},{z2}));\n\
         #28=IFCCARTESIANPOINT(({x1},{y1},{z2}));\n\
         #29=IFCCARTESIANPOINT((0.,{y1},{z2}));\n\
         #30=IFCCARTESIANPOINT((0.,{y1},{z4}));\n\
         #31=IFCCARTESIANPOINT(({x2},{y1},{z1}));\n\
         #32=IFCCARTESIANPOINT(({x3},{y1},{z1}));\n\
         #33=IFCCARTESIANPOINT(({x3},{y1},0.));\n\
         #34=IFCCARTESIANPOINT((0.,{y1},0.));\n\
         #35=IFCCARTESIANPOINT((0.,{y1},{z1}));\n\
         #36=IFCCARTESIANPOINT(({x1},{y1},{z1}));\n\
         #37=IFCCARTESIANPOINT((0.,{y0},{z4}));\n\
         #38=IFCCARTESIANPOINT((0.,{y0},{z3}));\n\
         #39=IFCCARTESIANPOINT(({x1},{yt1},{z3}));\n\
         #40=IFCCARTESIANPOINT(({x2},{y0},{z3}));\n\
         #41=IFCCARTESIANPOINT(({x2},{y0},{z1}));\n\
         #42=IFCCARTESIANPOINT(({x1},{yt1},{z2}));\n\
         #43=IFCCARTESIANPOINT((0.,{y0},{z2}));\n\
         #44=IFCCARTESIANPOINT(({x3},{y0},{z1}));\n\
         #45=IFCCARTESIANPOINT(({x3},{y0},0.));\n\
         #46=IFCCARTESIANPOINT((0.,{y0},0.));\n\
         #47=IFCCARTESIANPOINT((0.,{y0},{z1}));\n\
         #48=IFCCARTESIANPOINT(({x1},{y0},{z1}));\n\
         #49=IFCCARTESIANPOINT(({x1},{y0},{z3}));\n\
         #50=IFCPOLYLOOP((#20,#21,#22,#23,#24));#51=IFCFACEOUTERBOUND(#50,.T.);#52=IFCFACE((#51));\n\
         #53=IFCPOLYLOOP((#21,#20,#25,#26));#54=IFCFACEOUTERBOUND(#53,.T.);#55=IFCFACE((#54));\n\
         #56=IFCPOLYLOOP((#27,#22,#21,#26));#57=IFCFACEOUTERBOUND(#56,.T.);#58=IFCFACE((#57));\n\
         #59=IFCPOLYLOOP((#28,#29,#30,#23,#22,#27,#31,#32,#33,#34,#35,#36));#60=IFCFACEOUTERBOUND(#59,.T.);#61=IFCFACE((#60));\n\
         #62=IFCPOLYLOOP((#37,#24,#23,#30));#63=IFCFACEOUTERBOUND(#62,.T.);#64=IFCFACE((#63));\n\
         #65=IFCPOLYLOOP((#20,#24,#37,#38,#39,#25));#66=IFCFACEOUTERBOUND(#65,.T.);#67=IFCFACE((#66));\n\
         #68=IFCPOLYLOOP((#31,#27,#26,#25,#40,#41));#69=IFCFACEOUTERBOUND(#68,.T.);#70=IFCFACE((#69));\n\
         #71=IFCPOLYLOOP((#29,#28,#42,#43));#72=IFCFACEOUTERBOUND(#71,.T.);#73=IFCFACE((#72));\n\
         #74=IFCPOLYLOOP((#38,#37,#30,#29,#43));#75=IFCFACEOUTERBOUND(#74,.T.);#76=IFCFACE((#75));\n\
         #77=IFCPOLYLOOP((#44,#32,#31,#41));#78=IFCFACEOUTERBOUND(#77,.T.);#79=IFCFACE((#78));\n\
         #80=IFCPOLYLOOP((#32,#44,#45,#33));#81=IFCFACEOUTERBOUND(#80,.T.);#82=IFCFACE((#81));\n\
         #83=IFCPOLYLOOP((#45,#46,#34,#33));#84=IFCFACEOUTERBOUND(#83,.T.);#85=IFCFACE((#84));\n\
         #86=IFCPOLYLOOP((#47,#35,#34,#46));#87=IFCFACEOUTERBOUND(#86,.T.);#88=IFCFACE((#87));\n\
         #89=IFCPOLYLOOP((#36,#35,#47,#48));#90=IFCFACEOUTERBOUND(#89,.T.);#91=IFCFACE((#90));\n\
         #92=IFCPOLYLOOP((#28,#36,#48,#49,#39,#42));#93=IFCFACEOUTERBOUND(#92,.T.);#94=IFCFACE((#93));\n\
         #95=IFCPOLYLOOP((#38,#43,#42,#39));#96=IFCFACEOUTERBOUND(#95,.T.);#97=IFCFACE((#96));\n\
         #98=IFCPOLYLOOP((#49,#40,#25,#39));#99=IFCFACEOUTERBOUND(#98,.T.);#100=IFCFACE((#99));\n\
         #101=IFCPOLYLOOP((#48,#47,#46,#45,#44,#41,#40,#49));#102=IFCFACEOUTERBOUND(#101,.T.);#103=IFCFACE((#102));\n\
         #104=IFCCLOSEDSHELL((#52,#55,#58,#61,#64,#67,#70,#73,#76,#79,#82,#85,#88,#91,#94,#97,#100,#103));\n\
         #105=IFCFACETEDBREP(#104);\n\
         #106=IFCBOOLEANRESULT(.DIFFERENCE.,#16,#105);\n\
         #107=IFCSHAPEREPRESENTATION(#7,'Body','CSG',(#106));\n\
         #108=IFCPRODUCTDEFINITIONSHAPE($,$,(#107));\n\
         #200=IFCBUILDINGELEMENTPART('0000000000000000000200',$,'Board',$,$,#9,#108,$);\n\
         ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

/// Red on main: S_Office `#92642` (and its inline millimetre repro) must be
/// strictly closed with no open or non-manifold edges in both world and
/// own-origin coordinates.
#[test]
fn issue_14671_s_office_92642_and_inline_repro_stay_closed() {
    let inline_mm = tilted_board_cut_ifc(".MILLI.", 1000.0, 0.000054245);
    let inline_m = tilted_board_cut_ifc("$", 1.0, 0.000054245);
    for (label, ifc) in [("mm", &inline_mm), ("m", &inline_m)] {
        for local_frame in [false, true] {
            let mesh = mesh_element_with_voids(ifc, 200, local_frame);
            assert!(mesh.triangle_count() >= 24, "{label} lf={local_frame}: tris={}", mesh.triangle_count());
            assert_eq!(
                edge_counts_at(&mesh, None),
                (0, 0),
                "{label} inline #92642 must be strictly closed (lf={local_frame})"
            );
            assert_eq!(
                edge_counts_at(&mesh, Some(1e-4)),
                (0, 0),
                "{label} inline #92642 must have 0 open/nm at 0.1 mm (lf={local_frame})"
            );
        }
    }
    let vol_mm = signed_volume(&mesh_element_with_voids(&inline_mm, 200, false)).abs();
    let vol_m = signed_volume(&mesh_element_with_voids(&inline_m, 200, false)).abs();
    assert!(
        (vol_mm - vol_m).abs() < 1e-4,
        "same body in mm ({vol_mm:.6}) and m ({vol_m:.6}) must match closely"
    );

    if let Some(content) =
        ifc_lite_testkit::fixture_text("ara3d/S_Office_Integrated Design Archi.ifc")
    {
        for local_frame in [false, true] {
            let mesh = mesh_element_with_voids(&content, 92642, local_frame);
            assert!(mesh.triangle_count() >= 24, "lf={local_frame}: tris={}", mesh.triangle_count());
            assert_eq!(
                edge_counts_at(&mesh, None),
                (0, 0),
                "S_Office #92642 must be strictly closed (lf={local_frame})"
            );
            assert_eq!(
                edge_counts_at(&mesh, Some(1e-4)),
                (0, 0),
                "S_Office #92642 must have 0 open/nm at 0.1 mm (lf={local_frame})"
            );
            assert_eq!(
                edge_counts_at(&mesh, Some(1e-3)),
                (0, 0),
                "S_Office #92642 must have 0 open/nm at 1 mm (lf={local_frame})"
            );
        }
        // Verify #94664 and #979333 stay strictly closed (0, 0) across all feature sets.
        for id in [94664_u32, 979333_u32] {
            let mesh = mesh_element_with_voids(&content, id, false);
            assert!(mesh.triangle_count() > 0, "S_Office #{id} must retain its solid");
            assert_eq!(
                edge_counts_at(&mesh, Some(1e-4)),
                (0, 0),
                "S_Office #{id} must stay closed (0, 0)"
            );
        }
    }
}

/// A millimetre file with a genuine 80 um (`0.08 mm`) remaining layer / step
/// cuts cleanly on main without triggering the metre retry, keeping the layer.
#[test]
fn issue_14671_mm_file_keeps_real_80um_layer_and_step() {
    // 1000 x 1000 x 100 mm slab minus a 500 x 1000 x 99.92 mm cutter leaves a
    // clean stepped L-solid with an 80 um (0.08 mm) shelf on half the slab.
    let ifc = "\
ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('mm_80um_step.ifc','2026-12-24T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#2=IFCUNITASSIGNMENT((#1));
#3=IFCCARTESIANPOINT((0.,0.,0.));
#4=IFCDIRECTION((0.,0.,1.));
#5=IFCDIRECTION((1.,0.,0.));
#6=IFCAXIS2PLACEMENT3D(#3,#4,#5);
#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#6,$);
#8=IFCPROJECT('0000000000000000000004',$,'P',$,$,$,$,(#7),#2);
#9=IFCLOCALPLACEMENT($,#6);
#10=IFCCARTESIANPOINT((0.,0.));
#11=IFCCARTESIANPOINT((1000.,0.));
#12=IFCCARTESIANPOINT((1000.,1000.));
#13=IFCCARTESIANPOINT((0.,1000.));
#14=IFCPOLYLINE((#10,#11,#12,#13,#10));
#15=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#14);
#16=IFCEXTRUDEDAREASOLID(#15,#6,#4,100.);
#20=IFCCARTESIANPOINT((500.,0.));
#21=IFCCARTESIANPOINT((1000.,0.));
#22=IFCCARTESIANPOINT((1000.,1000.));
#23=IFCCARTESIANPOINT((500.,1000.));
#24=IFCPOLYLINE((#20,#21,#22,#23,#20));
#25=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#24);
#26=IFCCARTESIANPOINT((0.,0.,0.08));
#27=IFCAXIS2PLACEMENT3D(#26,#4,#5);
#28=IFCEXTRUDEDAREASOLID(#25,#27,#4,100.);
#29=IFCBOOLEANRESULT(.DIFFERENCE.,#16,#28);
#30=IFCSHAPEREPRESENTATION(#7,'Body','CSG',(#29));
#31=IFCPRODUCTDEFINITIONSHAPE($,$,(#30));
#200=IFCBUILDINGELEMENTPART('0000000000000000000201',$,'Step',$,$,#9,#31,$);
ENDSEC;
END-ISO-10303-21;
";
    let mesh = mesh_element_with_voids(ifc, 200, false);
    assert_eq!(edge_counts_at(&mesh, None), (0, 0), "80 um step must stay strictly closed");
    // Expected volume: 0.5 * 1.0 * 0.100 (left half) + 0.5 * 1.0 * 0.00008 (80 um shelf) = 0.05004 m3.
    let vol = signed_volume(&mesh).abs();
    assert!(
        (vol - 0.05004).abs() < 1e-6,
        "80 um shelf must be preserved (expected ~0.050040 m3, got {vol:.7} m3; 0.050000 means it collapsed)"
    );
    // Verify vertices at z = 0.00008 m actually exist in the output mesh.
    let has_80um_shelf = mesh
        .positions
        .chunks_exact(3)
        .any(|p| p[0] > 0.75 && (p[2] as f64 - 0.00008).abs() < 1e-5);
    assert!(has_80um_shelf, "80 um shelf surface at z = 0.08 mm must be present");
}

/// An ordinary closed millimetre boolean cut never triggers the metre retry
/// and retains exact bit-identical coordinates.
#[test]
fn issue_14671_closed_main_mm_boolean_stays_exact() {
    let ifc = "\
ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('mm_clean_box.ifc','2026-12-24T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#2=IFCUNITASSIGNMENT((#1));
#3=IFCCARTESIANPOINT((0.,0.,0.));
#4=IFCDIRECTION((0.,0.,1.));
#5=IFCDIRECTION((1.,0.,0.));
#6=IFCAXIS2PLACEMENT3D(#3,#4,#5);
#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#6,$);
#8=IFCPROJECT('0000000000000000000005',$,'P',$,$,$,$,(#7),#2);
#9=IFCLOCALPLACEMENT($,#6);
#10=IFCCARTESIANPOINT((0.,0.));
#11=IFCCARTESIANPOINT((1000.,0.));
#12=IFCCARTESIANPOINT((1000.,1000.));
#13=IFCCARTESIANPOINT((0.,1000.));
#14=IFCPOLYLINE((#10,#11,#12,#13,#10));
#15=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#14);
#16=IFCEXTRUDEDAREASOLID(#15,#6,#4,1000.);
#20=IFCCARTESIANPOINT((250.,250.));
#21=IFCCARTESIANPOINT((750.,250.));
#22=IFCCARTESIANPOINT((750.,750.));
#23=IFCCARTESIANPOINT((250.,750.));
#24=IFCPOLYLINE((#20,#21,#22,#23,#20));
#25=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#24);
#26=IFCCARTESIANPOINT((0.,0.,500.));
#27=IFCAXIS2PLACEMENT3D(#26,#4,#5);
#28=IFCEXTRUDEDAREASOLID(#25,#27,#4,600.);
#29=IFCBOOLEANRESULT(.DIFFERENCE.,#16,#28);
#30=IFCSHAPEREPRESENTATION(#7,'Body','CSG',(#29));
#31=IFCPRODUCTDEFINITIONSHAPE($,$,(#30));
#200=IFCBUILDINGELEMENTPART('0000000000000000000202',$,'CleanBox',$,$,#9,#31,$);
ENDSEC;
END-ISO-10303-21;
";
    let mesh = mesh_element_with_voids(ifc, 200, false);
    assert_eq!(edge_counts_at(&mesh, None), (0, 0));
    let vol = signed_volume(&mesh).abs();
    assert!((vol - 0.875).abs() < 1e-6, "expected 0.875 m3, got {vol}");

    // Compare bit-for-bit against main's file-unit cut (GeometryRouter::new()
    // and ClippingProcessor::new() both use unit_scale = 1.0, so operands stay
    // in exact unrounded mm and the sub-metre retry is bypassed completely).
    let mut dec = EntityDecoder::new(ifc);
    let raw_router = GeometryRouter::new();
    let host_mm = raw_router.process_representation_item(&dec.decode_by_id(16).unwrap(), &mut dec).unwrap();
    let cutter_mm = raw_router.process_representation_item(&dec.decode_by_id(28).unwrap(), &mut dec).unwrap();
    let mut baseline = match ClippingProcessor::new().subtract_operand(&host_mm, &cutter_mm) {
        GroupCut::Cut(m) => m,
        other => panic!("expected clean cut, got {:?}", other),
    };
    for p in baseline.positions.iter_mut() { *p *= 0.001_f32; }
    baseline.clean_degenerate_watertight();
    let mesh_bits: Vec<u32> = mesh.positions.iter().map(|v| v.to_bits()).collect();
    let base_bits: Vec<u32> = baseline.positions.iter().map(|v| v.to_bits()).collect();
    assert_eq!(mesh.indices, baseline.indices, "closed main mm boolean indices must stay bit-identical");
    assert_eq!(mesh_bits, base_bits, "closed main mm boolean positions must stay bit-identical");
}
