// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14343: a closed faceted B-rep with a sub-micrometre extra corner keeps all
//! 14 non-degenerate triangles, both shared seam segments, and outward volume
//! across every loop rotation, rigid tilt, and reversed loop winding.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{GeometryRouter, DEFAULT_GEOM_HASH_TOLERANCE};
use ifc_lite_processing::element::{
    produce_element_meshes, ElementJobKind, ElementMeshJob, GeometryHashConfig,
    MeshProductionContext, MeshProductionOptions,
};
use ifc_lite_processing::process_geometry;
use nalgebra::Vector3;
use rustc_hash::FxHashMap;
use std::collections::HashSet;
use std::fmt::Write;

const BOX: &str = include_str!("fixtures/sliver-corner-box.ifc");
const TOP: [&str; 5] = ["#105", "#106", "#107", "#108", "#109"];
const END: [&str; 5] = ["#102", "#103", "#108", "#107", "#106"];

fn rotated(base: &str, start: usize) -> String {
    let (mut a, mut b) = (TOP, END);
    a.rotate_left(start / 5);
    b.rotate_left(start % 5);
    base.replace(&TOP.join(","), &a.join(",")).replace(&END.join(","), &b.join(","))
}

fn inside_out(ifc: &str) -> String {
    ifc.lines()
        .map(|line| match line.split_once("IFCPOLYLOOP((") {
            Some((head, tail)) => {
                let mut pts: Vec<&str> = tail.trim_end_matches("));").split(',').collect();
                pts.reverse();
                format!("{head}IFCPOLYLOOP(({}));\n", pts.join(","))
            }
            None => format!("{line}\n"),
        })
        .collect()
}

#[test]
fn paired_edges_and_real_corner_survive_loop_rotation_14343() {
    let point = |p: &Vector3<f64>| {
        if (p.x - 3.8).abs() < 1e-6 && (p.z - 0.145).abs() < 1e-7 {
            if p.y == 0. { return 106; }
            if (p.y - 7e-7).abs() < 1e-12 { return 107; }
            if (p.y - 0.045).abs() < 1e-8 { return 108; }
        }
        0
    };
    let key = |x: f64| if x == 0. { 0 } else { x.to_bits() };
    for start in 0..25 {
        let result = process_geometry(&rotated(BOX, start));
        let [mesh] = result.meshes.as_slice() else { panic!("start {start}: expected one mesh") };
        let (mut edges, mut volume, mut seam) = (HashSet::new(), 0., [0; 4]);
        for tri in mesh.indices.chunks_exact(3) {
            let [a, b, c] = [tri[0], tri[1], tri[2]].map(|i| {
                Vector3::from_column_slice(&mesh.positions[3 * i as usize..3 * i as usize + 3]).cast::<f64>()
            });
            assert!((b - a).cross(&(c - a)).norm() > 0., "start {start}");
            volume += a.dot(&b.cross(&c)) / 6.;
            for (u, v) in [(&a, &b), (&b, &c), (&c, &a)] {
                match (point(u), point(v)) {
                    (106, 107) => seam[0] += 1,
                    (107, 106) => seam[1] += 1,
                    (107, 108) => seam[2] += 1,
                    (108, 107) => seam[3] += 1,
                    (106, 108) | (108, 106) => panic!("unsplit edge at start {start}"),
                    _ => {}
                }
                assert!(edges.insert((u.map(key), v.map(key))), "start {start}");
            }
        }
        let open = edges.iter().filter(|(u, v)| !edges.contains(&(*v, *u))).count();
        assert_eq!((mesh.indices.len() / 3, open, seam), (14, 0, [1; 4]), "start {start}");
        assert!((volume - 3.8 * 0.045 * 0.145).abs() < 1e-8, "{volume}");
    }
}

#[test]
fn tilted_original_box_preserves_both_seam_segments_14343() {
    let turn = nalgebra::Rotation3::from_euler_angles(0.3_f64, 0.5, 0.7);
    let mut tilted = String::new();
    for line in BOX.lines() {
        if let Some((id, xyz)) = line.split_once("=IFCCARTESIANPOINT((") {
            let c: Vec<f64> = xyz.strip_suffix("));").unwrap().split(',').map(|s| s.parse().unwrap()).collect();
            let p = turn * Vector3::from_column_slice(&c);
            writeln!(tilted, "{id}=IFCCARTESIANPOINT(({:.9},{:.9},{:.9}));", p.x, p.y, p.z).unwrap();
        } else {
            writeln!(tilted, "{line}").unwrap();
        }
    }
    let expected = [0., 7e-7, 0.045].map(|y| turn * Vector3::new(3.8, y, 0.145));
    for start in 0..25 {
        let result = process_geometry(&rotated(&tilted, start));
        let [mesh] = result.meshes.as_slice() else { panic!("start {start}: expected one mesh") };
        assert_eq!((mesh.express_id, mesh.indices.len()), (15, 42), "start {start}");
        let ledger = EdgeLedger::build_raw(&mesh.positions, &mesh.indices, VertexKey::BitsZeroFolded, Degenerate::Reject);
        assert!(ledger.strictly_paired(), "start {start}: edge pairing");
        let (mut seam, mut volume) = ([0; 2], 0.);
        for tri in mesh.indices.chunks_exact(3) {
            let [a, b, c] = [tri[0], tri[1], tri[2]].map(|v| {
                Vector3::from_column_slice(&mesh.positions[3 * v as usize..3 * v as usize + 3]).cast::<f64>()
                    + Vector3::from(mesh.origin)
            });
            assert!((b - a).cross(&(c - a)).norm() > 0., "start {start}");
            volume += a.dot(&b.cross(&c)) / 6.;
            for (u, v) in [(a, b), (b, c), (c, a)] {
                for (k, pair) in expected.windows(2).enumerate() {
                    if (u - pair[0]).norm() < 3e-7 && (v - pair[1]).norm() < 3e-7 {
                        seam[k] += 1;
                    }
                }
            }
        }
        assert_eq!(seam, [1, 1], "start {start}: missing authored split");
        assert!((volume - 0.024795).abs() < 1e-7, "start {start}: {volume}");
    }
}

#[test]
fn sub_grid_corners_keep_closed_outward_volume_14343() {
    let ctx = MeshProductionContext {
        void_index: &FxHashMap::default(), geometry_style_index: &FxHashMap::default(),
        indexed_colour_full: &FxHashMap::default(), element_material_colors: &FxHashMap::default(),
        texture_index: &FxHashMap::default(), site_local_rotation: None,
    };
    let hash = GeometryHashConfig { tolerance: DEFAULT_GEOM_HASH_TOLERANCE, world_rtc: [0.; 3] };
    let options = MeshProductionOptions { geometry_hash: Some(hash), ..Default::default() };
    for corner in ["0.0007", "0.0020", "0.0040"] {
        let sized = BOX.replace("3800.0000,0.0007,", &format!("3800.0000,{corner},"));
        for start in 0..25 {
            let base = rotated(&sized, start);
            for (ifc, authored) in [(inside_out(&base), "inward"), (base, "outward")] {
                let mut decoder = EntityDecoder::with_index(&ifc, build_entity_index(&ifc));
                let router = GeometryRouter::with_units(&ifc, &mut decoder);
                let entity = decoder.decode_by_id(15).unwrap();
                let job = ElementMeshJob {
                    id: 15, ifc_type: entity.ifc_type.clone(), entity: &entity,
                    kind: ElementJobKind::Product, element_color: None, metadata: None,
                };
                let elem = produce_element_meshes(&job, &ctx, &options, &mut decoder, &router);
                let case = format!("corner {corner} start {start} {authored}");
                assert!(elem.geometry_closure.unwrap().is_trustworthy_solid(), "{case}");
                let vol = elem.geometry_volume.expect(&case);
                assert!((vol - 0.024795).abs() < 1e-7, "{case}: {vol}");
            }
        }
    }
}
