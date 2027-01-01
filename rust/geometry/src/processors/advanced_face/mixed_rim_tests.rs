// SPDX-License-Identifier: MPL-2.0
//! #14983. Exercise the real shell and the final routed submesh. A face
//! evaluated alone cannot observe splits on its B-spline neighbours.
use super::{
    check_patch, ledger, sample_edge_curve_points, Axis2Placement, GeometryRouter,
    TessellationQuality, Vertex,
};
use crate::{processors::ShellBasedSurfaceModelProcessor, Mesh};
use ifc_lite_core::{build_entity_index, EntityDecoder};
use nalgebra::Point3;
use std::collections::HashSet;

fn vertex(mesh: &Mesh, id: u32, scale: f32) -> Vertex {
    [0, 1, 2].map(|k| i64::from((mesh.positions[id as usize * 3 + k] * scale).to_bits()))
}
fn point(v: Vertex) -> Point3<f64> {
    Point3::from(v.map(|x| f32::from_bits(x as u32) as f64))
}
fn aspect(v: [Vertex; 3]) -> f64 {
    let [a, b, c] = v.map(point);
    let longest = (b - a)
        .norm_squared()
        .max((c - a).norm_squared())
        .max((c - b).norm_squared());
    longest / (b - a).cross(&(c - a)).norm()
}
fn sample(id: u32, decoder: &mut EntityDecoder, scale: f32) -> Vec<Vertex> {
    let edge = decoder.decode_by_id(id).unwrap();
    sample_edge_curve_points(&edge, true, decoder, TessellationQuality::Medium)
        .unwrap()
        .unwrap()
        .iter()
        .map(|p| [p.x, p.y, p.z].map(|v| i64::from((v as f32 * scale).to_bits())))
        .collect()
}
fn triangles(mesh: &Mesh, scale: f32) -> impl Iterator<Item = [Vertex; 3]> + '_ {
    mesh.indices
        .chunks_exact(3)
        .map(move |t| [t[0], t[1], t[2]].map(|i| vertex(mesh, i, scale)))
}

// SurfaceModelPlan emits independent indexed components before cleanup.
// Select by both authored generators, without relying on triangle order.
fn component(mesh: &Mesh, scale: f32, anchors: &HashSet<Vertex>) -> Vec<u32> {
    let mut adj = vec![Vec::new(); mesh.positions.len() / 3];
    for (i, t) in mesh.indices.chunks_exact(3).enumerate() {
        for &v in t {
            adj[v as usize].push(i);
        }
    }
    let mut seen = HashSet::new();
    for start in 0..adj.len() {
        if !anchors.contains(&vertex(mesh, start as u32, scale)) {
            continue;
        }
        let mut found = HashSet::new();
        let mut stack = vec![start];
        let mut indices = Vec::new();
        while let Some(v) = stack.pop() {
            found.insert(vertex(mesh, v as u32, scale));
            for &i in &adj[v] {
                if seen.insert(i) {
                    let tri = &mesh.indices[3 * i..3 * i + 3];
                    indices.extend_from_slice(tri);
                    stack.extend(tri.iter().map(|&v| v as usize));
                }
            }
        }
        if anchors.is_subset(&found) {
            return indices;
        }
    }
    panic!("missing mixed cylinder or a generator sample")
}

#[test]
fn mixed_trim_seams_and_full_triangle_radial_error_14983() {
    let Some(text) = ifc_lite_testkit::fixture_text("issues/472_2222.ifc") else {
        eprintln!("Skipping #14983 shell test: run pnpm fixtures");
        return;
    };
    let mut decoder = EntityDecoder::with_index(&text, build_entity_index(&text));
    let router = GeometryRouter::with_units(&text, &mut decoder);
    let scale = router.unit_scale() as f32;
    let ramp = decoder.decode_by_id(7963).unwrap();
    let routed = router
        .process_element_with_submeshes(&ramp, &mut decoder)
        .unwrap();
    // Base maximum radial errors in mm, rounded up. Each boundary has
    // two four-step arcs, two actual trim paths and both generator chains.
    for (item, patches) in [
        (
            46,
            [
                (811, 1033, 1024, 10000., 0.400132, 69),
                (297, 1016, 1169, -8000., 0.320661, 64),
            ],
        ),
        (
            4656,
            [
                (5421, 5643, 5634, 10000., 0.400132, 69),
                (4907, 5626, 5779, -8000., 0.320661, 64),
            ],
        ),
        (
            5912,
            [
                (6831, 7210, 7628, 10000., 0.443696, 80),
                (7620, 6020, 7913, -8000., 0.355038, 74),
            ],
        ),
    ] {
        let entity = decoder.decode_by_id(item).unwrap();
        let raw = ShellBasedSurfaceModelProcessor::new()
            .lower(&entity, &mut decoder, TessellationQuality::Medium, None)
            .unwrap()
            .evaluate()
            .unwrap();
        let mesh = &routed
            .sub_meshes
            .iter()
            .find(|s| s.geometry_id == item)
            .unwrap()
            .mesh;
        assert_eq!(mesh.origin, [0.; 3]);
        let uses = ledger(&mesh.positions, &mesh.indices, 1.);
        let mut assembled = HashSet::new();
        for [a, b, c] in triangles(mesh, 1.) {
            let mut key = [a, b, c];
            key.sort_unstable();
            assembled.insert(key);
        }
        for (a, b, placement, radius, limit, n) in patches {
            let anchors = sample(a, &mut decoder, scale)
                .into_iter()
                .chain(sample(b, &mut decoder, scale))
                .collect();
            let indices = component(&raw, scale, &anchors);
            let inverse = Axis2Placement::read_id(placement, &mut decoder)
                .unwrap()
                .matrix()
                .try_inverse()
                .unwrap();
            check_patch(&raw.positions, &indices, scale, &inverse, radius, limit, n);
            let patch = ledger(&raw.positions, &indices, scale);
            assert!(patch.each_direction_once());
            for t in indices.chunks_exact(3) {
                let [a, b, c] = [t[0], t[1], t[2]].map(|v| vertex(&raw, v, scale));
                let mut key = [a, b, c];
                key.sort_unstable();
                assert!(
                    assembled.contains(&key),
                    "routed shell lost a cylinder triangle on #{item}"
                );
            }
            for (u, v, _) in patch.unbalanced() {
                assert_eq!(
                    uses.directed_uses(u, v),
                    (1, 1),
                    "shell #{item} {u:?} {v:?}"
                );
            }
        }
    }
}

/// Shells are fitted to their edges at `Medium` only. At every other density
/// these strips stay as round as an even grid of six steps makes them.
#[test]
fn a_strip_that_is_not_fitted_to_its_edges_stays_round_14983() {
    let Some(text) = ifc_lite_testkit::fixture_text("issues/472_2222.ifc") else {
        eprintln!("Skipping #14983 density test: run pnpm fixtures");
        return;
    };
    let mut decoder = EntityDecoder::with_index(&text, build_entity_index(&text));
    for quality in (0..5).map(TessellationQuality::from_index) {
        for (item, strips) in [
            (46, [(1024, 10000.0), (1169, 8000.0)]),
            (4656, [(5634, 10000.0), (5779, 8000.0)]),
            (5912, [(7628, 10000.0), (7913, 8000.0)]),
        ] {
            let entity = decoder.decode_by_id(item).unwrap();
            let raw = ShellBasedSurfaceModelProcessor::new()
                .lower(&entity, &mut decoder, quality, None)
                .unwrap()
                .evaluate()
                .unwrap();
            for (placement, radius) in strips {
                let inverse = Axis2Placement::read_id(placement, &mut decoder).unwrap().matrix().try_inverse().unwrap();
                let (mut widest, mut low, mut high) = (0.0_f64, f64::INFINITY, f64::NEG_INFINITY);
                for corners in triangles(&raw, 1.0) {
                    let local = corners.map(|v| inverse.transform_point(&point(v)));
                    // A flat face across the axis touches the cylinder with its rim.
                    let normal = (local[1] - local[0]).cross(&(local[2] - local[0])).normalize();
                    if normal.z.abs() > 0.5 || local.iter().any(|p| (p.x.hypot(p.y) - radius).abs() > 0.1) {
                        continue;
                    }
                    // Two of the strips lie across half a turn.
                    let turn = local.map(|p| p.y.atan2(p.x)).map(|a| if a < -1.0 { a + std::f64::consts::TAU } else { a });
                    let (from, to) = (turn.into_iter().fold(f64::INFINITY, f64::min), turn.into_iter().fold(f64::NEG_INFINITY, f64::max));
                    (widest, low, high) = (widest.max(to - from), low.min(from), high.max(to));
                }
                let span = high - low;
                assert!((6.1..6.5).contains(&span.to_degrees()), "#{placement} at {quality:?} spans {} degrees", span.to_degrees());
                let steps = span / widest;
                let round = crate::scale_segments(1, 6, 32, quality) as f64;
                assert!(steps > round - 0.1, "#{placement} at {quality:?}: {steps:.2} steps, not {round}");
            }
        }
    }
}

#[test]
fn assembled_generator_has_one_pair_per_step_14983() {
    let Some(text) = ifc_lite_testkit::fixture_text("issues/472_2222.ifc") else {
        eprintln!("Skipping #14983 assembly test: run pnpm fixtures");
        return;
    };
    let mut decoder = EntityDecoder::with_index(&text, build_entity_index(&text));
    let router = GeometryRouter::with_units(&text, &mut decoder);
    let chain = sample(6831, &mut decoder, router.unit_scale() as f32);
    assert_eq!(chain.len(), 13);
    let ramp = decoder.decode_by_id(7963).unwrap();
    let routed = router
        .process_element_with_submeshes(&ramp, &mut decoder)
        .unwrap();
    let mesh = &routed
        .sub_meshes
        .iter()
        .find(|s| s.geometry_id == 5912)
        .unwrap()
        .mesh;
    // Every step belongs to the cylinder once and to its planar neighbour
    // once. A longer chord between two stations would overlap them.
    let uses = ledger(&mesh.positions, &mesh.indices, 1.);
    for pair in chain.windows(2) {
        assert_eq!(uses.directed_uses(pair[0], pair[1]), (1, 1), "#6831");
    }
    let chords = uses
        .edges()
        .filter(|(a, b)| chain.contains(a) && chain.contains(b))
        .count();
    assert_eq!(chords, 12, "overlapping chords on #6831");
}

#[path = "point_rim_tests.rs"]
mod point_rims;
