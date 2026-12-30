// SPDX-License-Identifier: MPL-2.0
//! #14983. Exercise the real shell and the final routed submesh. A face
//! evaluated alone cannot observe splits on its B-spline neighbours.
use super::{
    check_patch, sample_edge_curve_points, Axis2Placement, GeometryRouter, TessellationQuality,
    Vertex,
};
use crate::{processors::ShellBasedSurfaceModelProcessor, Mesh};
use ifc_lite_core::{build_entity_index, EntityDecoder};
use nalgebra::Point3;
use std::collections::{HashMap, HashSet};

fn vertex(mesh: &Mesh, id: u32, scale: f32) -> Vertex {
    [0, 1, 2].map(|k| (mesh.positions[id as usize * 3 + k] * scale).to_bits())
}
fn point(v: Vertex) -> Point3<f64> {
    Point3::from(v.map(|x| f32::from_bits(x) as f64))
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
        .map(|p| [p.x, p.y, p.z].map(|v| (v as f32 * scale).to_bits()))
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
        let mut uses = HashMap::<_, usize>::new();
        let mut assembled = HashSet::new();
        for [a, b, c] in triangles(mesh, 1.) {
            for e in [(a, b), (b, c), (c, a)] {
                *uses.entry(e).or_default() += 1;
            }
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
            let mut directed = HashSet::new();
            for t in indices.chunks_exact(3) {
                let [a, b, c] = [t[0], t[1], t[2]].map(|v| vertex(&raw, v, scale));
                directed.extend([(a, b), (b, c), (c, a)]);
                let mut key = [a, b, c];
                key.sort_unstable();
                assert!(
                    assembled.contains(&key),
                    "routed shell lost a cylinder triangle on #{item}"
                );
            }
            for &(u, v) in &directed {
                if !directed.contains(&(v, u)) {
                    assert_eq!(
                        uses.get(&(u, v)),
                        Some(&1),
                        "shell #{item} forward {u:?} {v:?}"
                    );
                    assert_eq!(
                        uses.get(&(v, u)),
                        Some(&1),
                        "shell #{item} reverse {u:?} {v:?}"
                    );
                }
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
    let mut uses = HashMap::<_, usize>::new();
    for [a, b, c] in triangles(mesh, 1.) {
        for e in [(a, b), (b, c), (c, a)] {
            if chain.contains(&e.0) && chain.contains(&e.1) {
                *uses.entry(e).or_default() += 1;
            }
        }
    }
    for pair in chain.windows(2) {
        assert_eq!(uses.get(&(pair[0], pair[1])), Some(&1), "#6831 forward");
        assert_eq!(uses.get(&(pair[1], pair[0])), Some(&1), "#6831 reverse");
    }
    assert_eq!(uses.len(), 24, "overlapping chords on #6831");
}

#[path = "point_rim_tests.rs"]
mod point_rims;
