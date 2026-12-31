// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression for #14427 on both merged (`process_element_with_voids`) and
//! styled (`process_element_with_submeshes_and_voids`) router void paths,
//! including a standalone small part whose entire mesh is untouched by an
//! opening.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{GeometryRouter, Mesh};
use rustc_hash::FxHashMap;
use std::f64::consts::TAU;
use std::fmt::Write;

const N: usize = 256;

/// Build an IFC4 mm-unit model with host #15 and opening #27 (cutting x in
/// [2000, 3000] mm). When `include_box` is true, #15 holds a 4000x200x3000 mm
/// box at x in [500, 4500] plus a 1 mm radius 256-gon disc at the origin;
/// otherwise #15 holds only the disc.
fn model(include_box: bool) -> String {
    let mut text = String::from(
        "ISO-10303-21;\n\
HEADER;\n\
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n\
FILE_NAME('issue_14427_router.ifc','2026-12-29T00:00:00',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\n\
ENDSEC;\n\
DATA;\n\
#1=IFCCARTESIANPOINT((0.,0.,0.));\n\
#2=IFCDIRECTION((0.,0.,1.));\n\
#3=IFCDIRECTION((1.,0.,0.));\n\
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n\
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);\n\
#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
#7=IFCUNITASSIGNMENT((#6));\n\
#8=IFCPROJECT('0SmallRouterProj000001',$,'Project',$,$,$,$,(#5),#7);\n\
#12=IFCLOCALPLACEMENT($,#4);\n\
#13=IFCSHAPEREPRESENTATION(#5,'Body','SurfaceModel',(#18));\n\
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));\n\
#15=IFCBUILDINGELEMENTPROXY('0SmallRouterHost000001',$,'Host',$,$,#12,#14,$,$);\n\
#20=IFCCARTESIANPOINT((2500.,-50.,0.));\n\
#21=IFCDIRECTION((0.,1.,0.));\n\
#22=IFCAXIS2PLACEMENT3D(#20,#21,#3);\n\
#23=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1000.,1000.);\n\
#24=IFCEXTRUDEDAREASOLID(#23,#22,#2,300.);\n\
#25=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#24));\n\
#26=IFCPRODUCTDEFINITIONSHAPE($,$,(#25));\n\
#27=IFCOPENINGELEMENT('0SmallRouterOpen000001',$,'Opening',$,$,#12,#26,$,.OPENING.);\n\
#28=IFCRELVOIDSELEMENT('0SmallRouterVoid000001',$,$,$,#15,#27);\n",
    );
    let mut points: Vec<[f64; 3]> = Vec::new();
    let mut faces: Vec<Vec<usize>> = Vec::new();
    if include_box {
        for z in [-1500.0, 1500.0] {
            for [x, y] in [[500.0, 0.0], [4500.0, 0.0], [4500.0, 200.0], [500.0, 200.0]] {
                points.push([x, y, z]);
            }
        }
        faces.extend([
            vec![0, 3, 2, 1],
            vec![4, 5, 6, 7],
            vec![0, 1, 5, 4],
            vec![1, 2, 6, 5],
            vec![2, 3, 7, 6],
            vec![3, 0, 4, 7],
        ]);
    }
    let base = points.len();
    points.push([0.0, 0.0, 0.0]);
    for k in 0..N {
        let a = TAU * k as f64 / N as f64;
        points.push([a.cos(), 0.0, a.sin()]);
    }
    for k in 0..N {
        faces.push(vec![base, base + 1 + k, base + 1 + (k + 1) % N]);
    }
    for (i, [x, y, z]) in points.iter().enumerate() {
        writeln!(
            text,
            "#{}=IFCCARTESIANPOINT(({x:.9},{y:.9},{z:.9}));",
            1000 + i
        )
        .unwrap();
    }
    let mut refs = Vec::with_capacity(faces.len());
    for (i, face) in faces.iter().enumerate() {
        let id = 5000 + 3 * i;
        let ring: Vec<String> = face.iter().map(|p| format!("#{}", 1000 + p)).collect();
        writeln!(text, "#{id}=IFCPOLYLOOP(({}));", ring.join(",")).unwrap();
        writeln!(text, "#{}=IFCFACEOUTERBOUND(#{id},.T.);", id + 1).unwrap();
        writeln!(text, "#{}=IFCFACE((#{}));", id + 2, id + 1).unwrap();
        refs.push(format!("#{}", id + 2));
    }
    writeln!(text, "#17=IFCOPENSHELL(({}));", refs.join(",")).unwrap();
    writeln!(text, "#18=IFCSHELLBASEDSURFACEMODEL((#17));").unwrap();
    text.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    text
}

fn disc_triangles_and_area_mm2(mesh: &Mesh) -> (usize, f64) {
    let mut count = 0;
    let mut area_m2 = 0.0;
    let pos = |idx: u32| -> [f64; 3] {
        let b = idx as usize * 3;
        [
            mesh.origin[0] + f64::from(mesh.positions[b]),
            mesh.origin[1] + f64::from(mesh.positions[b + 1]),
            mesh.origin[2] + f64::from(mesh.positions[b + 2]),
        ]
    };
    for tri in mesh.indices.chunks_exact(3) {
        let [a, b, c] = [pos(tri[0]), pos(tri[1]), pos(tri[2])];
        let mean_x = (a[0] + b[0] + c[0]) / 3.0;
        if mean_x < 0.25 {
            let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            let cr = [
                ab[1] * ac[2] - ab[2] * ac[1],
                ab[2] * ac[0] - ab[0] * ac[2],
                ab[0] * ac[1] - ab[1] * ac[0],
            ];
            area_m2 += 0.5 * (cr[0] * cr[0] + cr[1] * cr[1] + cr[2] * cr[2]).sqrt();
            count += 1;
        }
    }
    (count, area_m2 * 1.0e6)
}

#[test]
fn merged_and_styled_void_entries_keep_untouched_small_disc_14427() {
    for include_box in [true, false] {
        let content = model(include_box);
        let index = build_entity_index(&content);
        let mut decoder = EntityDecoder::with_index(&content, index);
        let router = GeometryRouter::with_units(&content, &mut decoder);
        let host = decoder.decode_by_id(15).unwrap();

        let uncut = router.process_element(&host, &mut decoder).unwrap();
        let (uncut_tris, uncut_area) = disc_triangles_and_area_mm2(&uncut);
        assert_eq!(uncut_tris, N, "uncut control, include_box={include_box}");

        let mut void_index: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
        void_index.insert(15, vec![27]);

        let merged = router
            .process_element_with_voids(&host, &mut decoder, &void_index)
            .unwrap();
        let (merged_tris, merged_area) = disc_triangles_and_area_mm2(&merged);
        assert_eq!(
            merged_tris, N,
            "merged void path lost disc faces, include_box={include_box}"
        );
        assert!(
            (merged_area - uncut_area).abs() <= uncut_area * 1e-3,
            "merged void path area {merged_area} vs {uncut_area}, include_box={include_box}"
        );
        if include_box {
            assert!(
                merged.triangle_count() > uncut.triangle_count(),
                "merged void path must still cut the host box"
            );
        }

        let styled = router
            .process_element_with_submeshes_and_voids(&host, &mut decoder, &void_index)
            .unwrap();
        assert_eq!(
            styled.sub_meshes.len(),
            1,
            "styled void path must keep sub-mesh #18, include_box={include_box}"
        );
        let (styled_tris, styled_area) = disc_triangles_and_area_mm2(&styled.sub_meshes[0].mesh);
        assert_eq!(
            styled_tris, N,
            "styled void path lost disc faces, include_box={include_box}"
        );
        assert!(
            (styled_area - uncut_area).abs() <= uncut_area * 1e-3,
            "styled void path area {styled_area} vs {uncut_area}, include_box={include_box}"
        );
        if include_box {
            assert!(
                styled.sub_meshes[0].mesh.triangle_count() > uncut.triangle_count(),
                "styled void path must still cut the host box"
            );
        }
    }
}
