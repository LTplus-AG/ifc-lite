// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A solid with an authored corner below the 10 µm weld grid is still one
//! closed solid: it is turned outward and reports its volume (#14343). The
//! corner's triangle is a line at that grid and must not count as an edge.

use ifc_lite_core::{build_entity_index, EntityDecoder, EntityScanner};
use ifc_lite_geometry::{GeometryRouter, DEFAULT_GEOM_HASH_TOLERANCE};
use ifc_lite_processing::element::{
    produce_element_meshes, ElementJobKind, ElementMeshJob, GeometryHashConfig,
    MeshProductionContext, MeshProductionOptions, ProducedElementMeshes,
};
use rustc_hash::FxHashMap;
use std::collections::HashSet;

const BOX: &str = include_str!("fixtures/sliver-corner-box.ifc");

fn produce(ifc: &str) -> ProducedElementMeshes {
    let mut decoder = EntityDecoder::with_index(ifc, build_entity_index(ifc));
    let router = GeometryRouter::with_units(ifc, &mut decoder);
    produce_with(ifc, decoder, router)
}

fn produce_with(ifc: &str, mut decoder: EntityDecoder, router: GeometryRouter) -> ProducedElementMeshes {
    let ctx = MeshProductionContext {
        void_index: &FxHashMap::default(),
        geometry_style_index: &FxHashMap::default(),
        indexed_colour_full: &FxHashMap::default(),
        element_material_colors: &FxHashMap::default(),
        texture_index: &FxHashMap::default(),
        site_local_rotation: None,
    };
    let hash = GeometryHashConfig { tolerance: DEFAULT_GEOM_HASH_TOLERANCE, world_rtc: [0.; 3] };
    let options = MeshProductionOptions { geometry_hash: Some(hash), ..Default::default() };
    let mut scanner = EntityScanner::new(ifc);
    let (id, start, end) = std::iter::from_fn(|| scanner.next_entity())
        .find_map(|(id, name, start, end)| (name == "IFCBUILDINGELEMENTPROXY").then_some((id, start, end)))
        .unwrap();
    let entity = decoder.decode_at_with_id(id, start, end).unwrap();
    let job = ElementMeshJob {
        id,
        ifc_type: entity.ifc_type.clone(),
        entity: &entity,
        kind: ElementJobKind::Product,
        element_color: None,
        metadata: None,
    };
    produce_element_meshes(&job, &ctx, &options, &mut decoder, &router)
}

/// Every loop of the box reversed: the same solid, authored inside out.
fn inside_out(ifc: &str) -> String {
    ifc.lines().map(|line| match line.split_once("IFCPOLYLOOP((") {
        Some((head, tail)) => {
            let mut points: Vec<&str> = tail.trim_end_matches("));").split(',').collect();
            points.reverse();
            format!("{head}IFCPOLYLOOP(({}));\n", points.join(","))
        }
        None => format!("{line}\n"),
    }).collect()
}

#[test]
fn a_corner_below_the_weld_grid_keeps_the_solid_closed_and_outward_14343() {
    let (top, end) = (["#105", "#106", "#107", "#108", "#109"], ["#102", "#103", "#108", "#107", "#106"]);
    for corner in ["0.0007", "0.0020", "0.0040"] {
        for start in 0..25 {
            let (mut a, mut b) = (top, end);
            a.rotate_left(start / 5);
            b.rotate_left(start % 5);
            let ifc = BOX.replace("3800.0000,0.0007,", &format!("3800.0000,{corner},"))
                .replace(&top.join(","), &a.join(",")).replace(&end.join(","), &b.join(","));
            for (ifc, authored) in [(inside_out(&ifc), "inward"), (ifc, "outward")] {
                let case = format!("corner {corner} mm, start {start}, authored {authored}");
                let element = produce(&ifc);
                let closure = element.geometry_closure.unwrap();
                assert!(closure.is_trustworthy_solid(), "{case}: {:#06b}", closure.bits());
                let volume = element.geometry_volume.expect(&case);
                assert!((volume - 3.8 * 0.045 * 0.145).abs() < 1e-7, "{case}: {volume}");

                let mesh = &element.meshes[0];
                let mut edges = HashSet::new();
                let mut signed = 0.;
                for t in mesh.indices.chunks_exact(3) {
                    let p = [0, 1, 2].map(|c| [0, 1, 2].map(|k| mesh.positions[3 * t[c] as usize + k] + 0.));
                    for (u, v) in [(0, 1), (1, 2), (2, 0)] {
                        assert!(edges.insert((p[u].map(f32::to_bits), p[v].map(f32::to_bits))), "{case}: edge used twice");
                    }
                    let [a, b, c] = p.map(|p| nalgebra::Vector3::from(p).cast::<f64>());
                    signed += a.dot(&b.cross(&c)) / 6.;
                }
                assert!(signed > 0., "{case}: faces inward");
            }
        }
    }
}

/// The box of `size` with the fifth corner `y` above the end of its side, and
/// the top and end loops starting `start / 5` and `start % 5` corners later.
fn sized(size: [&str; 3], y: &str, start: usize) -> String {
    let (top, end) = (["#105", "#106", "#107", "#108", "#109"], ["#102", "#103", "#108", "#107", "#106"]);
    let (mut a, mut b) = (top, end);
    a.rotate_left(start / 5);
    b.rotate_left(start % 5);
    BOX.replace("3800.0000,0.0007,", &format!("3800.0000,{y},")).replace("3800.0000", size[0])
        .replace("145.0000", size[2]).replace(",45.0000", &format!(",{}", size[1]))
        .replace(&top.join(","), &a.join(",")).replace(&end.join(","), &b.join(","))
}

/// Placement stores the box in 32-bit world coordinates, where the two ends of
/// its shortest side can become one point.
#[test]
fn a_placed_box_keeps_its_volume_14343() {
    const TURNED: &str = "#90=IFCDIRECTION((0.3,-0.2,0.93));\n#91=IFCDIRECTION((0.8,0.6,0.1));\n";
    let mut lost = Vec::new();
    for at in ["17810.,23860.,4275.", "200123.4,198765.4,10000."] {
        for axes in ["#2,#3", "#90,#91"] {
            for y in ["0.0007", "0.0020", "0.0040"] {
                for start in 0..25 {
                    let ifc = sized(["3800.0000", "45.0000", "145.0000"], y, start)
                        .replace("#12=IFCLOCALPLACEMENT(#9,#4);", &format!(
                            "#92=IFCCARTESIANPOINT(({at}));\n{TURNED}#93=IFCAXIS2PLACEMENT3D(#92,{axes});\n#12=IFCLOCALPLACEMENT(#9,#93);"));
                    for local_frame in [false, true] {
                        let decoder = EntityDecoder::with_index(&ifc, build_entity_index(&ifc));
                        let router = GeometryRouter::with_scale_and_local_frame(0.001, local_frame);
                        let volume = produce_with(&ifc, decoder, router).geometry_volume;
                        if !volume.is_some_and(|v| (v - 3.8 * 0.045 * 0.145).abs() < 1e-5) {
                            lost.push(format!("{at} axes {axes} corner {y} start {start} local frame {local_frame}: {volume:?}"));
                        }
                    }
                }
            }
        }
    }
    assert!(lost.is_empty(), "{} lost, first {:#?}", lost.len(), &lost[..lost.len().min(12)]);
}

/// Whatever its size, and wherever its loops start: the zero-area triangle
/// beside the corner goes, so a kept corner alone would leave a gap.
#[test]
fn every_start_of_a_box_keeps_its_volume_14343() {
    let mut lost = Vec::new();
    for size in [["3800.0000", "45.0000", "145.0000"], ["10.0000", "45.0000", "145.0000"], ["20.0000", "1000.0000", "145.0000"], ["10.0000", "10.0000", "10.0000"]] {
        for y in ["0.0020", "0.0045"] {
            for start in 0..25 {
                let element = produce(&sized(size, y, start));
                if element.geometry_volume.is_none() {
                    lost.push(format!("{size:?} corner {y} start {start}: {:#06b}", element.geometry_closure.unwrap().bits()));
                }
            }
        }
    }
    assert!(lost.is_empty(), "{} lost, first {:#?}", lost.len(), &lost[..lost.len().min(40)]);
}

/// The same for the element as one merged mesh, which has its own placement.
#[test]
fn a_placed_merged_box_stays_exactly_closed_14343() {
    let ifc = BOX.replace("#12=IFCLOCALPLACEMENT(#9,#4);",
        "#92=IFCCARTESIANPOINT((17810.,23860.,4275.));\n#93=IFCAXIS2PLACEMENT3D(#92,#2,#3);\n#12=IFCLOCALPLACEMENT(#9,#93);");
    let mut decoder = EntityDecoder::with_index(&ifc, build_entity_index(&ifc));
    let router = GeometryRouter::with_scale_and_local_frame(0.001, false);
    let element = decoder.decode_by_id(15).unwrap();
    let mesh = router.process_element(&element, &mut decoder).unwrap();
    assert_eq!(mesh.indices.len() / 3, 12, "the two triangles at the corner are gone");
    let mut edges = HashSet::new();
    for t in mesh.indices.chunks_exact(3) {
        let p = [0, 1, 2].map(|c| [0, 1, 2].map(|k| (mesh.positions[3 * t[c] as usize + k] + 0.).to_bits()));
        for (u, v) in [(0, 1), (1, 2), (2, 0)] {
            assert!(p[u] != p[v], "a triangle with two corners at one point");
            assert!(edges.insert((p[u], p[v])), "edge used twice");
        }
    }
    assert!(!edges.is_empty() && edges.iter().all(|(a, b)| edges.contains(&(*b, *a))));
}

/// The box with its fifth corner moved to `corner`, at `at`, for all 25 loop
/// starts: which starts have no volume.
fn starts_without_volume(corner: &str, at: &str, local_frame: bool) -> Vec<usize> {
    (0..25).filter(|&start| {
        let ifc = sized(["3800.0000", "45.0000", "145.0000"], "0.0007", start)
            .replace("3800.0000,0.0007,145.0000", corner)
            .replace("#12=IFCLOCALPLACEMENT(#9,#4);", &format!(
                "#92=IFCCARTESIANPOINT(({at}));\n#93=IFCAXIS2PLACEMENT3D(#92,#2,#3);\n#12=IFCLOCALPLACEMENT(#9,#93);"));
        assert!(ifc.contains(corner));
        let decoder = EntityDecoder::with_index(&ifc, build_entity_index(&ifc));
        let router = GeometryRouter::with_scale_and_local_frame(0.001, local_frame);
        let volume = produce_with(&ifc, decoder, router).geometry_volume;
        !volume.is_some_and(|v| (v - 3.8 * 0.045 * 0.145).abs() < 1e-5)
    }).collect()
}

/// One face ends half a micrometre off, so the box is closed at the weld grid
/// but not exactly. A step after the volume then drops extreme needles, and
/// must find none.
#[test]
fn a_box_closed_at_the_weld_grid_only_keeps_its_volume_14343() {
    let mut lost = Vec::new();
    for start in 0..25 {
        let ifc = sized(["3800.0000", "45.0000", "145.0000"], "0.0007", start)
            .replace("(#101,#105,#109,#104)", "(#101,#105,#99,#104)")
            .replace("#110=", "#99=IFCCARTESIANPOINT((0.0000,45.0000,145.0005));\n#110=");
        for local_frame in [false, true] {
            let decoder = EntityDecoder::with_index(&ifc, build_entity_index(&ifc));
            let router = GeometryRouter::with_scale_and_local_frame(0.001, local_frame);
            let element = produce_with(&ifc, decoder, router);
            if !element.geometry_volume.is_some_and(|v| (v - 3.8 * 0.045 * 0.145).abs() < 1e-6) {
                lost.push(format!("start {start}, local frame {local_frame}: {:?}, {:#06b}, dropped {}", element.geometry_volume, element.geometry_closure.unwrap().bits(), element.degenerate_triangles_dropped));
            }
        }
    }
    assert!(lost.is_empty(), "{lost:#?}");
}

/// Two faces cut this corner off as one triangle, seen from both sides. The
/// grid-based cleanup drops both; kept, they put four triangles on one edge.
#[test]
fn a_corner_cut_off_by_two_faces_keeps_the_volume_14343() {
    for corner in ["3800.0000,0.0160,145.0130", "3800.0130,0.0160,145.0000"] {
        assert_eq!(starts_without_volume(corner, "0.,0.,0.", false), [0; 0], "{corner}");
    }
}

/// The same corner on a box with a face that ends half a micrometre off: no
/// surface is closed exactly, and the volume rests on the weld grid. The loop
/// starts are those that lose the triangle twice.
#[test]
fn a_corner_cut_off_twice_on_an_inexact_box_keeps_the_volume_14343() {
    for start in [7, 9, 17, 19] {
        let ifc = sized(["3800.0000", "45.0000", "145.0000"], "0.0007", start)
            .replace("3800.0000,0.0007,145.0000", "3800.0000,0.0160,145.0130")
            .replace("(#101,#105,#109,#104)", "(#101,#105,#99,#104)")
            .replace("#110=", "#99=IFCCARTESIANPOINT((0.0000,45.0000,145.0005));\n#110=");
        for local_frame in [false, true] {
            let decoder = EntityDecoder::with_index(&ifc, build_entity_index(&ifc));
            let router = GeometryRouter::with_scale_and_local_frame(0.001, local_frame);
            let element = produce_with(&ifc, decoder, router);
            let volume = element.geometry_volume;
            assert!(volume.is_some_and(|v| (v - 3.8 * 0.045 * 0.145).abs() < 1e-6), "start {start}, local frame {local_frame}: {volume:?}");
            assert_eq!(element.meshes[0].indices.len() / 3, 12, "start {start}, local frame {local_frame}");
        }
    }
}

/// Off both sides, the corner becomes three different points on one line where
/// 32-bit coordinates round it so.
#[test]
fn a_corner_that_placement_flattens_keeps_the_volume_14343() {
    let mut lost = Vec::new();
    for corner in ["3799.9995,0.0007,145.0000", "3799.9960,0.0040,145.0000"] {
        for at in [
            "9000.1,8500.3,0.", "9731.7,11234.9,2750.", "12001.3,-14500.7,0.", "-13377.1,9999.9,4275.",
            "15800.2,15950.6,300.", "31415.9,27182.8,0.", "61234.5,-65001.1,0.", "120003.1,99001.7,3000.",
        ] {
            for local_frame in [false, true] {
                let starts = starts_without_volume(corner, at, local_frame);
                if !starts.is_empty() {
                    lost.push(format!("{corner} at {at}, local frame {local_frame}: {starts:?}"));
                }
            }
        }
    }
    assert!(lost.is_empty(), "{lost:#?}");
}

/// One face wound the other way: every edge still has two triangles, but the
/// mesh is not closed with direction, so the backstop drops a kept needle there
/// without splitting its long side. The loop starts are those main closes.
#[test]
fn a_box_with_a_face_the_other_way_round_stays_closed_14343() {
    for corner in ["3799.9800,0.0120,145.0000", "3799.9850,0.0140,145.0000"] {
        for start in (0..5).chain(10..15) {
            let ifc = sized(["3800.0000", "45.0000", "145.0000"], "0.0007", start)
                .replace("3800.0000,0.0007,145.0000", corner).replace("(#101,#102,#106,#105)", "(#105,#106,#102,#101)");
            assert!(ifc.contains(corner) && ifc.contains("(#105,#106,#102,#101)"));
            let element = produce(&ifc);
            let mesh = &element.meshes[0];
            let mut odd = HashSet::new();
            for t in mesh.indices.chunks_exact(3) {
                let p = [0, 1, 2].map(|c| [0, 1, 2].map(|k| (mesh.positions[3 * t[c] as usize + k] + 0.).to_bits()));
                for (u, v) in [(0, 1), (1, 2), (2, 0)] {
                    let side = if p[u] < p[v] { (p[u], p[v]) } else { (p[v], p[u]) };
                    if !odd.remove(&side) {
                        odd.insert(side);
                    }
                }
            }
            assert!(!mesh.indices.is_empty() && odd.is_empty(), "{corner} start {start}: {} open sides", odd.len());
        }
    }
}
