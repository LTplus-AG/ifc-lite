// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #14671: drop near-coincident segment join and closing duplicates in
//! `IfcCompositeCurve` profiles (`< 1e-20` squared in profile file units,
//! matching `create_side_walls`) so extruded profiles like `ISSUE_129` `#57084`
//! stay strictly closed in both world and own-origin coordinates without
//! collapsing real short edges in millimetre or metre files.

use ifc_lite_core::{build_entity_index, EntityDecoder, EntityScanner};
use ifc_lite_geometry::{
    local_frame_set_enabled_override, propagate_voids_to_parts, Mesh, ProfileProcessor,
    TessellationQuality,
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

fn open_edges_at(mesh: &Mesh, grid: Option<f64>) -> usize {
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
    counts.values().filter(|&&c| c == 1).count()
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

/// Inline IFC wall reproducing #57084: an `IfcCompositeCurve` joining a
/// polyline ending at `(0.0, 0.1)` with a trimmed circle arc starting at
/// `(-3.9e-14, 0.1)` plus a `0.264 mm` collinear segment and a wall opening.
const COMPOSITE_JOIN_WALL_IFC: &str = "\
ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('composite_join.ifc','2026-12-24T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#2=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#3=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0174532925199433),#2);
#4=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);
#5=IFCCONVERSIONBASEDUNIT(#4,.PLANEANGLEUNIT.,'DEGREE',#3);
#6=IFCUNITASSIGNMENT((#1,#5));
#7=IFCCARTESIANPOINT((0.,0.,0.));
#8=IFCDIRECTION((0.,0.,1.));
#9=IFCDIRECTION((1.,0.,0.));
#10=IFCAXIS2PLACEMENT3D(#7,#8,#9);
#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#10,$);
#12=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#11),#6);
#13=IFCLOCALPLACEMENT($,#10);
#20=IFCCARTESIANPOINT((6.73664869530552,-0.100000000000001));
#21=IFCCARTESIANPOINT((6.73664869530552,0.0999999999999992));
#22=IFCPOLYLINE((#20,#21));
#23=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#22);
#24=IFCCARTESIANPOINT((4.27695819985844,0.0999999999999988));
#25=IFCPOLYLINE((#21,#24));
#26=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#25);
#27=IFCCARTESIANPOINT((4.02695819985844,0.0999999999999979));
#28=IFCPOLYLINE((#24,#27));
#29=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#28);
#30=IFCCARTESIANPOINT((4.02669374702977,0.0999999999999979));
#31=IFCPOLYLINE((#27,#30));
#32=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#31);
#33=IFCCARTESIANPOINT((1.92669374702976,0.0999999999999999));
#34=IFCPOLYLINE((#30,#33));
#35=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#34);
#36=IFCCARTESIANPOINT((0.,0.0999999999999989));
#37=IFCPOLYLINE((#33,#36));
#38=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#37);
#39=IFCCARTESIANPOINT((18.3366947095982,1.62500069737429));
#40=IFCDIRECTION((0.,-1.));
#41=IFCAXIS2PLACEMENT2D(#39,#40);
#42=IFCCIRCLE(#41,18.4);
#43=IFCTRIMMEDCURVE(#42,(IFCPARAMETERVALUE(274.754154771344)),(IFCPARAMETERVALUE(275.379381172273)),.T.,.PARAMETER.);
#44=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#43);
#45=IFCCARTESIANPOINT((0.0177326048812133,-0.100000000000001));
#46=IFCPOLYLINE((#45,#20));
#47=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#46);
#48=IFCCOMPOSITECURVE((#23,#26,#29,#32,#35,#38,#44,#47),.F.);
#49=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#48);
#50=IFCEXTRUDEDAREASOLID(#49,#10,#8,5.8);
#51=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#50));
#52=IFCPRODUCTDEFINITIONSHAPE($,$,(#51));
#100=IFCWALLSTANDARDCASE('0000000000000000000100',$,'W',$,$,#13,#52,$);
#60=IFCCARTESIANPOINT((2.5,0.,1.5));
#61=IFCAXIS2PLACEMENT3D(#60,#8,#9);
#62=IFCLOCALPLACEMENT(#13,#61);
#63=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.2,0.6);
#64=IFCEXTRUDEDAREASOLID(#63,#10,#8,2.0);
#65=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#64));
#66=IFCPRODUCTDEFINITIONSHAPE($,$,(#65));
#101=IFCOPENINGELEMENT('0000000000000000000101',$,'O',$,$,#62,#66,$);
#102=IFCRELVOIDSELEMENT('0000000000000000000102',$,$,$,#100,#101);
ENDSEC;
END-ISO-10303-21;
";

fn assert_composite_join_closed(local_frame: bool) {
    let mesh = mesh_element_with_voids(COMPOSITE_JOIN_WALL_IFC, 100, local_frame);
    assert!(
        mesh.triangle_count() >= 30,
        "lf={local_frame}: empty or truncated wall ({})",
        mesh.triangle_count()
    );
    assert_eq!(
        open_edges_at(&mesh, None),
        0,
        "inline #57084 composite-join wall must have 0 exact open edges (lf={local_frame})"
    );
    assert_eq!(
        open_edges_at(&mesh, Some(1e-4)),
        0,
        "inline #57084 composite-join wall must have 0 open edges at 0.1 mm (lf={local_frame})"
    );
    assert_eq!(
        open_edges_at(&mesh, Some(1e-3)),
        0,
        "inline #57084 composite-join wall must have 0 open edges at 1 mm (lf={local_frame})"
    );

    if let Some(content) = ifc_lite_testkit::fixture_text(
        "ara3d/ISSUE_129_N1540_17_EXE_MOD_448200_02_09_11SMC_IGC_V17.ifc",
    ) {
        let mesh = mesh_element_with_voids(&content, 57084, local_frame);
        let vol = signed_volume(&mesh).abs();
        assert!(
            (vol - 7.72).abs() < 0.02,
            "ISSUE_129 #57084 opening-cut volume should stay ~7.72 m3 (lf={local_frame}, got {vol:.6})"
        );
        assert_eq!(
            open_edges_at(&mesh, None),
            0,
            "ISSUE_129 #57084 must have 0 exact open edges (lf={local_frame})"
        );
        assert_eq!(
            open_edges_at(&mesh, Some(1e-4)),
            0,
            "ISSUE_129 #57084 must have 0 open edges at 0.1 mm (lf={local_frame})"
        );
        assert_eq!(
            open_edges_at(&mesh, Some(1e-3)),
            0,
            "ISSUE_129 #57084 must have 0 open edges at 1 mm (lf={local_frame})"
        );
    }
}

/// Red on main: in world coordinates (`local_frame = false`), the `+0.0/-0.0`
/// arc join left 4 exact open edges, causing cleanup to drop real cap
/// triangles and leave 6 open edges on both the inline wall and `#57084`.
#[test]
fn issue_14671_composite_profile_join_stays_closed_in_world_coords() {
    assert_composite_join_closed(false);
}

/// Own-origin coordinates (`local_frame = true`): on main, real `#57084` has 0
/// open edges at 0.1 mm but 4 exact open edges (and the inline wall has 10
/// exact open edges in both frames). After the fix, both are strictly closed
/// with 0 exact, 0.1 mm, and 1 mm open edges.
#[test]
fn issue_14671_composite_profile_join_stays_closed_in_own_frame() {
    assert_composite_join_closed(true);
}

/// The `SIDE_WALL_MIN_EDGE_LEN_SQ` (`1e-20`, i.e. `1e-10` in profile file
/// units) floor must never collapse a genuine short edge in either a metre
/// file (`10 um = 1e-5 m`) or a millimetre file (`10 um = 1e-2 mm`), while
/// keeping the repeated closing point unchanged (green on both main and fix).
#[test]
fn issue_14671_composite_profile_keeps_real_short_edges_in_mm_and_m() {
    for (unit_prefix, step, span) in [("$", 1.0e-5_f64, 1.0_f64), (".MILLI.", 1.0e-2_f64, 1000.0_f64)] {
        let ifc = format!(
            "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');\nFILE_NAME('short.ifc','2026-12-24T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n\
             #1=IFCSIUNIT(*,.LENGTHUNIT.,{unit_prefix},.METRE.);\n\
             #2=IFCUNITASSIGNMENT((#1));\n\
             #10=IFCCARTESIANPOINT((0.,0.));\n\
             #11=IFCCARTESIANPOINT(({span},0.));\n\
             #12=IFCCARTESIANPOINT(({span},{step}));\n\
             #13=IFCCARTESIANPOINT(({span},{span}));\n\
             #14=IFCCARTESIANPOINT((0.,{span}));\n\
             #20=IFCPOLYLINE((#10,#11));\n#21=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#20);\n\
             #22=IFCPOLYLINE((#11,#12));\n#23=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#22);\n\
             #24=IFCPOLYLINE((#12,#13));\n#25=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#24);\n\
             #26=IFCPOLYLINE((#13,#14));\n#27=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#26);\n\
             #28=IFCPOLYLINE((#14,#10));\n#29=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#28);\n\
             #30=IFCCOMPOSITECURVE((#21,#23,#25,#27,#29),.F.);\n\
             #31=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#30);\n\
             ENDSEC;\nEND-ISO-10303-21;\n"
        );
        let idx = build_entity_index(&ifc);
        let mut dec = EntityDecoder::with_index(&ifc, idx);
        let prof_ent = dec.decode_by_id(31).expect("decode profile");
        let prof = ProfileProcessor::new(ifc_lite_core::IfcSchema::new())
            .process(&prof_ent, &mut dec, TessellationQuality::default())
            .expect("process profile");
        assert_eq!(
            prof.outer.len(),
            6,
            "real short edge ({step}) and closing repeat in {unit_prefix} file must both be kept"
        );
        assert_eq!(prof.outer[2], nalgebra::Point2::new(span, step));
        assert_eq!(prof.outer.first(), prof.outer.last());
    }
}

/// An exact-closing composite outline returns the identical point list as on
/// main (including the repeated closing point), whereas an outline whose
/// closing point misses the start by `4e-14` snaps the closing point to exact
/// equality with the first point while preserving the point count.
#[test]
fn issue_14671_composite_profile_closing_exact_vs_near() {
    let build = |close_x: &str| {
        let ifc = format!(
            "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');\nFILE_NAME('close.ifc','2026-12-24T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n\
             #1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
             #2=IFCUNITASSIGNMENT((#1));\n\
             #10=IFCCARTESIANPOINT((0.,0.));\n\
             #11=IFCCARTESIANPOINT((2.,0.));\n\
             #12=IFCCARTESIANPOINT((2.,1.));\n\
             #13=IFCCARTESIANPOINT((0.,1.));\n\
             #14=IFCCARTESIANPOINT(({close_x},0.));\n\
             #20=IFCPOLYLINE((#10,#11,#12));\n#21=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#20);\n\
             #22=IFCPOLYLINE((#12,#13,#14));\n#23=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#22);\n\
             #30=IFCCOMPOSITECURVE((#21,#23),.F.);\n\
             #31=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#30);\n\
             ENDSEC;\nEND-ISO-10303-21;\n"
        );
        let idx = build_entity_index(&ifc);
        let mut dec = EntityDecoder::with_index(&ifc, idx);
        let prof_ent = dec.decode_by_id(31).expect("decode profile");
        ProfileProcessor::new(ifc_lite_core::IfcSchema::new())
            .process(&prof_ent, &mut dec, TessellationQuality::default())
            .expect("process profile")
            .outer
    };

    let exact = build("0.");
    let expected = vec![
        nalgebra::Point2::new(0.0, 0.0),
        nalgebra::Point2::new(2.0, 0.0),
        nalgebra::Point2::new(2.0, 1.0),
        nalgebra::Point2::new(0.0, 1.0),
        nalgebra::Point2::new(0.0, 0.0),
    ];
    assert_eq!(exact, expected, "exact-closing composite outline must keep the identical point list");

    let near = build("4.E-14");
    assert_eq!(near, expected, "4e-14 near-closing point that differs in f32 must snap to the first point and keep it");

    // An already-f32-equal closing gap (as in ISSUE_129 #12381) cannot split an
    // f32 vertex and must stay untouched so `safe_earcut` keeps its fast path.
    let ifc_f32_eq = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');\nFILE_NAME('close_f32.ifc','2026-12-24T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n\
         #1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #2=IFCUNITASSIGNMENT((#1));\n\
         #10=IFCCARTESIANPOINT((-9.574999934889831,18.4));\n\
         #11=IFCCARTESIANPOINT((9.575,18.4));\n\
         #12=IFCCARTESIANPOINT((9.575,-18.4));\n\
         #13=IFCCARTESIANPOINT((-9.575,-18.4));\n\
         #14=IFCCARTESIANPOINT((-9.57499993488982,18.4));\n\
         #20=IFCPOLYLINE((#10,#11,#12));\n#21=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#20);\n\
         #22=IFCPOLYLINE((#12,#13,#14));\n#23=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#22);\n\
         #30=IFCCOMPOSITECURVE((#21,#23),.F.);\n\
         #31=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#30);\n\
         ENDSEC;\nEND-ISO-10303-21;\n";
    let idx = build_entity_index(ifc_f32_eq);
    let mut dec = EntityDecoder::with_index(ifc_f32_eq, idx);
    let prof_ent = dec.decode_by_id(31).expect("decode profile");
    let f32_eq = ProfileProcessor::new(ifc_lite_core::IfcSchema::new())
        .process(&prof_ent, &mut dec, TessellationQuality::default())
        .expect("process profile")
        .outer;
    assert_eq!(f32_eq.len(), 5);
    assert_eq!(f32_eq[0].x as f32, f32_eq[4].x as f32);
    assert_ne!(f32_eq[0], f32_eq[4], "already-f32-equal closing gap must stay untouched");
}
