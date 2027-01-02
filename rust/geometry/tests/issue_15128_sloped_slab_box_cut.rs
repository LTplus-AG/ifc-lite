// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15128: a box cut inside a slab that is not level must not leave open edges.
//!
//! Imports only public base APIs so this test compiles and reproduces the
//! exact-bit open edges on `main` before the fix.

use ifc_lite_core::{build_entity_index, EntityDecoder, EntityScanner};
use ifc_lite_geometry::{GeometryRouter, Mesh};
use rustc_hash::FxHashMap;
use std::collections::BTreeMap;

/// Verbatim synthetic IFC4 reproducer from #15128 (slab tilted 1°, one interior box).
const ISSUE_15128_ONE_DEGREE_IFC: &str = "\
ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION((1.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,$,$);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,0.01,#4,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#7=IFCUNITASSIGNMENT((#6));
#8=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#5),#7);
#9=IFCAXIS2PLACEMENT3D(#1,#2,#3);
#10=IFCLOCALPLACEMENT($,#9);
#11=IFCCARTESIANPOINT((-550.,-550.));
#12=IFCCARTESIANPOINT((550.,-550.));
#13=IFCCARTESIANPOINT((550.,550.));
#14=IFCCARTESIANPOINT((-550.,550.));
#17=IFCPOLYLINE((#11,#12,#13,#14,#11));
#18=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#17);
#19=IFCCARTESIANPOINT((-3.4904812874567024,0.,-199.96953903127826));
#20=IFCDIRECTION((0.01745240643728351,0.,0.9998476951563913));
#21=IFCDIRECTION((0.9998476951563913,0.,-0.01745240643728351));
#22=IFCSLAB('0000000000000000000002',$,'Slab',$,$,#10,#26,$,.FLOOR.);
#23=IFCAXIS2PLACEMENT3D(#19,#20,#21);
#24=IFCEXTRUDEDAREASOLID(#18,#23,#2,200.);
#25=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#24));
#26=IFCPRODUCTDEFINITIONSHAPE($,$,(#25));
#30=IFCCARTESIANPOINT((0.,0.,-150.));
#31=IFCAXIS2PLACEMENT3D(#30,$,$);
#32=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,500.,500.);
#33=IFCEXTRUDEDAREASOLID(#32,#31,#2,100.);
#35=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#33));
#36=IFCPRODUCTDEFINITIONSHAPE($,$,(#35));
#100=IFCCARTESIANPOINT((0.,0.,0.));
#101=IFCAXIS2PLACEMENT3D(#100,$,$);
#102=IFCLOCALPLACEMENT(#10,#101);
#103=IFCOPENINGELEMENT('0000000000000000000100',$,$,$,$,#102,#36,$,$);
#104=IFCRELVOIDSELEMENT('0000000000000000000101',$,$,$,#22,#103);
ENDSEC;
END-ISO-10303-21;
";

/// Rectangular box opening `(cx, cy, z_bottom, width_x, width_y, depth_z)` in mm.
#[derive(Clone, Copy)]
struct BoxSpec {
    cx: f64,
    cy: f64,
    z_bottom: f64,
    wx: f64,
    wy: f64,
    dz: f64,
}

fn build_tilted_slab_ifc(tilt_deg: f64, boxes: &[BoxSpec]) -> String {
    let rad = tilt_deg.to_radians();
    let s = rad.sin();
    let c = rad.cos();
    let orig_x = -200.0 * s;
    let orig_z = -200.0 * c;

    let mut out = format!(
        "ISO-10303-21;\n\
HEADER;\n\
FILE_DESCRIPTION((''),'2;1');\n\
FILE_NAME('','',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\n\
ENDSEC;\n\
DATA;\n\
#1=IFCCARTESIANPOINT((0.,0.,0.));\n\
#2=IFCDIRECTION((0.,0.,1.));\n\
#3=IFCDIRECTION((1.,0.,0.));\n\
#4=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,0.01,#4,$);\n\
#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
#7=IFCUNITASSIGNMENT((#6));\n\
#8=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#5),#7);\n\
#9=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n\
#10=IFCLOCALPLACEMENT($,#9);\n\
#11=IFCCARTESIANPOINT((-550.,-550.));\n\
#12=IFCCARTESIANPOINT((550.,-550.));\n\
#13=IFCCARTESIANPOINT((550.,550.));\n\
#14=IFCCARTESIANPOINT((-550.,550.));\n\
#17=IFCPOLYLINE((#11,#12,#13,#14,#11));\n\
#18=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#17);\n\
#19=IFCCARTESIANPOINT(({orig_x:.16},0.,{orig_z:.16}));\n\
#20=IFCDIRECTION(({s:.16},0.,{c:.16}));\n\
#21=IFCDIRECTION(({c:.16},0.,{neg_s:.16}));\n\
#22=IFCSLAB('0000000000000000000002',$,'Slab',$,$,#10,#26,$,.FLOOR.);\n\
#23=IFCAXIS2PLACEMENT3D(#19,#20,#21);\n\
#24=IFCEXTRUDEDAREASOLID(#18,#23,#2,200.);\n\
#25=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#24));\n\
#26=IFCPRODUCTDEFINITIONSHAPE($,$,(#25));\n",
        neg_s = -s,
    );

    let mut solid_refs = Vec::with_capacity(boxes.len());
    for (idx, b) in boxes.iter().enumerate() {
        let base = 30 + idx * 10;
        let pt = base;
        let pl = base + 1;
        let prof = base + 2;
        let solid = base + 3;
        out.push_str(&format!(
            "#{pt}=IFCCARTESIANPOINT(({:.6},{:.6},{:.6}));\n\
#{pl}=IFCAXIS2PLACEMENT3D(#{pt},$,$);\n\
#{prof}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{:.6},{:.6});\n\
#{solid}=IFCEXTRUDEDAREASOLID(#{prof},#{pl},#2,{:.6});\n",
            b.cx, b.cy, b.z_bottom, b.wx, b.wy, b.dz
        ));
        solid_refs.push(format!("#{solid}"));
    }

    let solids_list = solid_refs.join(",");
    out.push_str(&format!(
        "#95=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',({solids_list}));\n\
#96=IFCPRODUCTDEFINITIONSHAPE($,$,(#95));\n\
#100=IFCCARTESIANPOINT((0.,0.,0.));\n\
#101=IFCAXIS2PLACEMENT3D(#100,$,$);\n\
#102=IFCLOCALPLACEMENT(#10,#101);\n\
#103=IFCOPENINGELEMENT('0000000000000000000100',$,$,$,$,#102,#96,$,$);\n\
#104=IFCRELVOIDSELEMENT('0000000000000000000101',$,$,$,#22,#103);\n\
ENDSEC;\n\
END-ISO-10303-21;\n"
    ));
    out
}

fn build_void_index(content: &str) -> FxHashMap<u32, Vec<u32>> {
    let mut voids: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    let mut scanner = EntityScanner::new(content);
    let mut decoder = EntityDecoder::new(content);
    while let Some((id, name, start, end)) = scanner.next_entity() {
        if name != "IFCRELVOIDSELEMENT" {
            continue;
        }
        let Ok(entity) = decoder.decode_at_with_id(id, start, end) else {
            continue;
        };
        let (Some(host), Some(opening)) = (entity.get_ref(4), entity.get_ref(5)) else {
            continue;
        };
        voids.entry(host).or_default().push(opening);
    }
    voids
}

#[derive(Debug, Default, PartialEq, Eq)]
struct ExactTopologyStats {
    collapsed_tris: usize,
    unbalanced_edges: usize,
    over_used_edges: usize,
    same_direction_edges: usize,
}

fn exact_topology_stats(mesh: &Mesh) -> ExactTopologyStats {
    let key = |i: u32| -> [u32; 3] {
        let base = i as usize * 3;
        [0, 1, 2].map(|k| {
            let v = mesh.positions[base + k];
            (if v == 0.0 { 0.0_f32 } else { v }).to_bits()
        })
    };
    let mut stats = ExactTopologyStats::default();
    let mut uses: BTreeMap<([u32; 3], [u32; 3]), (u32, u32)> = BTreeMap::new();
    for tri in mesh.indices.chunks_exact(3) {
        let (a, b, c) = (key(tri[0]), key(tri[1]), key(tri[2]));
        if a == b || b == c || c == a {
            stats.collapsed_tris += 1;
            continue;
        }
        for (from, to) in [(a, b), (b, c), (c, a)] {
            let (edge, forward) = if from < to {
                ((from, to), true)
            } else {
                ((to, from), false)
            };
            let entry = uses.entry(edge).or_insert((0, 0));
            if forward {
                entry.0 += 1;
            } else {
                entry.1 += 1;
            }
        }
    }
    for &(fwd, rev) in uses.values() {
        if fwd != rev {
            stats.unbalanced_edges += 1;
        }
        match fwd + rev {
            2 if fwd == 1 && rev == 1 => {}
            2 => stats.same_direction_edges += 1,
            n if n > 2 => stats.over_used_edges += 1,
            _ => {}
        }
    }
    stats
}

fn signed_volume(mesh: &Mesh) -> f64 {
    let pt = |i: u32| -> [f64; 3] {
        let b = i as usize * 3;
        [
            f64::from(mesh.positions[b]),
            f64::from(mesh.positions[b + 1]),
            f64::from(mesh.positions[b + 2]),
        ]
    };
    let mut six_vol = 0.0_f64;
    for tri in mesh.indices.chunks_exact(3) {
        let (a, b, c) = (pt(tri[0]), pt(tri[1]), pt(tri[2]));
        let cross = [
            b[1] * c[2] - b[2] * c[1],
            b[2] * c[0] - b[0] * c[2],
            b[0] * c[1] - b[1] * c[0],
        ];
        six_vol += a[0] * cross[0] + a[1] * cross[1] + a[2] * cross[2];
    }
    six_vol / 6.0
}

fn cut_slab(content: &str, local_frame: bool) -> (Mesh, usize) {
    let index = build_entity_index(content);
    let mut decoder = EntityDecoder::with_index(content, index);
    let voids = build_void_index(content);
    let scale = GeometryRouter::with_units(content, &mut decoder).unit_scale();
    let router = GeometryRouter::with_scale_and_local_frame(scale, local_frame);
    let slab = decoder.decode_by_id(22).expect("decode slab #22");
    let mesh = router
        .process_element_with_voids(&slab, &mut decoder, &voids)
        .expect("mesh slab #22 with voids");
    let failures = router.take_csg_failures().values().map(Vec::len).sum();
    (mesh, failures)
}

#[test]
fn exact_issue_15128_reproducer_1_degree_is_closed() {
    let slab_vol = 1.1 * 1.1 * 0.2;
    for local_frame in [true, false] {
        let (mesh, failures) = cut_slab(ISSUE_15128_ONE_DEGREE_IFC, local_frame);
        let stats = exact_topology_stats(&mesh);
        let vol = signed_volume(&mesh);
        assert_eq!(
            failures, 0,
            "local_frame={local_frame}: unexpected CSG failure"
        );
        assert_eq!(
            stats,
            ExactTopologyStats::default(),
            "local_frame={local_frame}: #15128 1-degree slab left open/non-manifold edges"
        );
        // Compatible with both main (through-extended ~0.1920 m^3) and #14976 (~0.2170 m^3),
        // while proving the opening was cut and the slab was not destroyed.
        assert!(
            vol > 0.15 && vol < slab_vol - 0.020,
            "local_frame={local_frame}: unexpected cut slab volume {vol:.6} m^3"
        );
    }
}

#[test]
fn tilted_slab_one_and_two_overlapping_boxes_stay_closed_across_issue_15128_matrix() {
    let slab_vol = 1.1 * 1.1 * 0.2;
    let one_box = [BoxSpec {
        cx: 0.0,
        cy: 0.0,
        z_bottom: -150.0,
        wx: 500.0,
        wy: 500.0,
        dz: 100.0,
    }];
    // Both boxes stay within x,y in [-250, +250] mm so both remain wholly inside
    // the 200 mm slab at every tilt up to 10°, while overlapping in [-150, +150]^2.
    let two_overlapping = [
        BoxSpec {
            cx: -50.0,
            cy: -50.0,
            z_bottom: -150.0,
            wx: 400.0,
            wy: 400.0,
            dz: 100.0,
        },
        BoxSpec {
            cx: 50.0,
            cy: 50.0,
            z_bottom: -150.0,
            wx: 400.0,
            wy: 400.0,
            dz: 100.0,
        },
    ];

    for tilt_deg in [0.0, 0.5, 1.0, 2.0, 3.1, 10.0] {
        for (label, boxes) in [
            ("one-box", one_box.as_slice()),
            ("two-overlapping", two_overlapping.as_slice()),
        ] {
            let content = build_tilted_slab_ifc(tilt_deg, boxes);
            let (mesh, failures) = cut_slab(&content, false);
            let stats = exact_topology_stats(&mesh);
            let vol = signed_volume(&mesh);
            assert_eq!(
                failures, 0,
                "tilt={tilt_deg}° {label}: unexpected CSG failure"
            );
            assert_eq!(
                stats,
                ExactTopologyStats::default(),
                "tilt={tilt_deg}° {label}: exact-bit open or non-manifold edges"
            );
            assert!(
                vol > 0.10 && vol < slab_vol - 0.020,
                "tilt={tilt_deg}° {label}: unexpected volume {vol:.6} m^3"
            );
        }
    }
}

#[test]
fn interior_cavity_in_sloped_slab_keeps_exact_volume_and_zero_open_edges() {
    // 150 x 150 x 100 mm box: max dimension (0.15 m) < slab Z-span (> 0.20 m),
    // so `extend_opening_along_direction` already keeps it as a true closed
    // interior cavity on main (reproducing #15128's unextended-cavity column).
    let cavity = [BoxSpec {
        cx: 0.0,
        cy: 0.0,
        z_bottom: -150.0,
        wx: 150.0,
        wy: 150.0,
        dz: 100.0,
    }];
    let expected_vol = 1.1 * 1.1 * 0.2 - 0.15 * 0.15 * 0.10;

    for tilt_deg in [0.0, 0.5, 1.0, 2.0, 3.1, 10.0] {
        let content = build_tilted_slab_ifc(tilt_deg, &cavity);
        let (mesh, failures) = cut_slab(&content, false);
        let stats = exact_topology_stats(&mesh);
        let vol = signed_volume(&mesh);
        assert_eq!(failures, 0, "tilt={tilt_deg}°: unexpected CSG failure");
        assert_eq!(
            stats,
            ExactTopologyStats::default(),
            "tilt={tilt_deg}°: interior cavity in tilted slab left open edges"
        );
        assert!(
            (vol - expected_vol).abs() < 1.0e-4,
            "tilt={tilt_deg}°: expected interior-cavity volume {expected_vol:.6} m^3, got {vol:.6} m^3"
        );
    }
}

#[test]
fn through_box_in_sloped_slab_stays_closed_with_exact_volume() {
    let through_box = [BoxSpec {
        cx: 0.0,
        cy: 0.0,
        z_bottom: -350.0,
        wx: 500.0,
        wy: 500.0,
        dz: 500.0,
    }];

    for tilt_deg in [0.0_f64, 1.0, 3.1, 10.0] {
        let expected_vol = 1.1 * 1.1 * 0.2 - (0.5 * 0.5 * 0.2 / tilt_deg.to_radians().cos());
        let content = build_tilted_slab_ifc(tilt_deg, &through_box);
        let (mesh, failures) = cut_slab(&content, false);
        let stats = exact_topology_stats(&mesh);
        let vol = signed_volume(&mesh);
        assert_eq!(failures, 0, "tilt={tilt_deg}°: unexpected CSG failure");
        assert_eq!(
            stats,
            ExactTopologyStats::default(),
            "tilt={tilt_deg}°: through-box control left open edges"
        );
        assert!(
            (vol - expected_vol).abs() < 1.0e-4,
            "tilt={tilt_deg}°: expected through-cut volume {expected_vol:.6} m^3, got {vol:.6} m^3"
        );
    }
}
