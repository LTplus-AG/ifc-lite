// SPDX-License-Identifier: MPL-2.0
//! Revit fixture 179 (#15940). Both #6327 (profile with void) and #38709
//! (polygonal face set) already leave the opening clear. Only #6311 needs a cut.

use ifc_lite_geometry::local_frame_set_enabled_override;
use ifc_lite_processing::{process, ProcessingRequest};
use ifc_lite_testkit::mesh::{open_edges, signed_volume, Key};
use std::sync::Arc;

struct ResetFrame;
impl Drop for ResetFrame {
    fn drop(&mut self) {
        local_frame_set_enabled_override(None);
    }
}

#[test]
fn revit_prevoided_wall_layers() {
    let bytes = ifc_lite_testkit::fixture_bytes_or_skip!("various/rvt01.ifc");
    let _reset = ResetFrame;
    // Isolate #6327 with #6347 and #38709 with #46342 in the same file.
    // Remove the other two relations on #6305, retaining the original placements.
    let isolated = std::str::from_utf8(&bytes)
        .unwrap()
        .split_inclusive('\n')
        .filter(|line| !line.starts_with("#6384=") && !line.starts_with("#45546="))
        .collect::<String>()
        .replace("(#6311,#6319,#6327)", "(#6327)")
        .replace("(#38686,#38692,#38709)", "(#38709)");
    // IfcOpenShell 0.9.0.post1 volumes in m³, in representation item order.
    // #6305 loses 0.7 × 1.4 × 0.012 m³ of render. #38680 loses nothing.
    for (host, gross, net) in [
        (6305, [0.249284, 0.2388, 4.975], [0.237524, 0.2388, 4.975]),
        (
            38680,
            [0.0407568, 0.3349, 0.035448],
            [0.0407568, 0.3349, 0.035448],
        ),
    ] {
        let request = ProcessingRequest::full_pass().ids(Some(Arc::new([host].into())));
        for local in [false, true] {
            local_frame_set_enabled_override(Some(local));
            let single = process(isolated.as_bytes(), &request, &mut ());
            assert_eq!(single.meshes.len(), 1);
            let mesh = &single.meshes[0];
            let volume = signed_volume(&mesh.positions, &mesh.indices);
            assert!(
                (volume - gross[2]).abs() < 0.0001,
                "isolated #{host} local={local} {volume}"
            );
            assert_eq!(open_edges(&mesh.positions, &mesh.indices, Key::Bits), 0);
            let diag = single.stats.geometry_diagnostics.expect("isolated opening");
            assert_eq!(diag.classification.total, 1);
            assert_eq!(diag.total_csg_failures, 0, "{diag:?}");
            eprintln!("#{host} local={local} isolated volume={volume} edges=0 failures=0");
            for (skip, expected) in [(true, gross), (false, net)] {
                let result = process(&bytes, &request.clone().skip_voids(skip), &mut ());
                let what = format!("#{host} local={local} skip={skip}");
                assert_eq!(result.meshes.len(), 3, "{what}");
                if host == 6305 {
                    let render = &result.meshes[0];
                    assert_window(&render.positions, &render.indices, skip);
                }
                for (i, (mesh, target)) in result.meshes.iter().zip(expected).enumerate() {
                    assert_eq!(mesh.express_id, host);
                    let edges = open_edges(&mesh.positions, &mesh.indices, Key::Bits);
                    let volume = signed_volume(&mesh.positions, &mesh.indices);
                    eprintln!("{what} layer={i} volume={volume} edges={edges}");
                    assert_eq!(edges, 0, "{what} layer={i}");
                    assert!(
                        (volume - target).abs() < 0.0001,
                        "{what} layer={i}: {volume} vs {target}"
                    );
                }
                assert_eq!(
                    result.stats.total_csg_failures, 0,
                    "{what}: {:?}",
                    result.stats.geometry_diagnostics
                );
                if !skip {
                    let diag = result
                        .stats
                        .geometry_diagnostics
                        .expect("classified openings");
                    assert_eq!(diag.hosts_with_openings, 1, "{what}");
                    assert_eq!(diag.classification.total, if host == 6305 { 5 } else { 1 });
                    assert_eq!(
                        diag.total_unsupported_items + diag.total_budget_refusals,
                        0,
                        "{what}"
                    );
                    assert_eq!(
                        diag.silent_no_ops,
                        if host == 38680 { 1 } else { 0 },
                        "{what}"
                    );
                    eprintln!(
                        "{what} failures={} silent_no_ops={}",
                        diag.total_csg_failures, diag.silent_no_ops
                    );
                }
            }
        }
    }

    // #33639: opposite layer errors cancel in the product volume.
    let request = ProcessingRequest::full_pass().ids(Some(Arc::new([33639].into())));
    for local in [false, true] {
        local_frame_set_enabled_override(Some(local));
        let result = process(&bytes, &request, &mut ());
        assert_eq!(result.stats.total_csg_failures, 0);
        assert_eq!(result.meshes.len(), 2);
        // Profile area 183.10743035279 m² × 100 and 150 mm respectively.
        for (mesh, (item, target)) in result
            .meshes
            .iter()
            .zip([(33651, 18.3107430353), (33663, 27.4661145529)])
        {
            assert_eq!(mesh.express_id, 33639);
            assert_eq!(open_edges(&mesh.positions, &mesh.indices, Key::Bits), 0);
            let v = signed_volume(&mesh.positions, &mesh.indices);
            assert!(
                (v - target).abs() < 0.0001,
                "#{item} local={local} {v} vs {target}"
            );
        }
    }
}

// #6341 centres the opening at station 4.85, elevation 2.0. Project
// triangles along the render thickness: any covering triangle blocks the ray.
fn assert_window(positions: &[f32], indices: &[u32], gross: bool) {
    // #6299 runs along +Y in site space. #149 rotates it in world space.
    let project = |dx: f64, dy: f64| {
        let mut points: Vec<_> = positions
            .chunks_exact(3)
            .map(|p| [dx * f64::from(p[0]) + dy * f64::from(p[1]), f64::from(p[2])])
            .collect();
        for i in 0..2 {
            let lo = points.iter().map(|p| p[i]).fold(f64::INFINITY, f64::min);
            for p in &mut points {
                p[i] -= lo;
            }
        }
        let span = points.iter().map(|p| p[0]).fold(0., f64::max);
        (span, points)
    };
    let (span, points) = [
        project(0., 1.),
        project(0.742920945366951, -0.669379166791943),
    ]
    .into_iter()
    .max_by(|a, b| a.0.total_cmp(&b.0))
    .unwrap();
    assert!((span - 5.8).abs() < 0.001, "wall length {span}");
    let blocked = |s: f64, z: f64| {
        indices.chunks_exact(3).any(|t| {
            let [a, b, c] = [t[0], t[1], t[2]].map(|i| points[i as usize]);
            let cross =
                |a: [f64; 2], b: [f64; 2]| (b[0] - a[0]) * (z - a[1]) - (b[1] - a[1]) * (s - a[0]);
            let sides = [cross(a, b), cross(b, c), cross(c, a)];
            sides.iter().sum::<f64>().abs() > 1e-10
                && (sides.iter().all(|&v| v >= -1e-10) || sides.iter().all(|&v| v <= 1e-10))
        })
    };
    for s in [4.51, 4.85, 5.19] {
        for z in [1.31, 2., 2.69] {
            assert_eq!(blocked(s, z), gross, "station {s} elevation {z}");
        }
    }
    for (s, z) in [(4.49, 2.), (5.21, 2.), (4.85, 1.29), (4.85, 2.71)] {
        assert!(blocked(s, z), "missing perimeter at {s}, {z}");
    }
}
