// SPDX-License-Identifier: MPL-2.0
//! #14983: narrow cylinders with sloping trims on IfcRamp #7963.
use super::{edge_loop::sample_edge_curve_points, process_advanced_face};
use crate::mesh_check::{Degenerate, EdgeLedger, Key3 as Vertex, VertexKey};
use crate::{placement::Axis2Placement, GeometryRouter, TessellationQuality};
use ifc_lite_core::{build_entity_index, EntityDecoder};
use nalgebra::{Point3, Vector2};

// Compare in the router's scaled f32 coordinates, without a tolerance.
fn ledger(p: &[f32], indices: &[u32], scale: f32) -> EdgeLedger {
    let scaled;
    let positions = if scale == 1. {
        p
    } else {
        scaled = p.iter().map(|x| x * scale).collect::<Vec<_>>();
        &scaled
    };
    let uses = EdgeLedger::build_raw(positions, indices, VertexKey::Bits, Degenerate::Reject);
    assert!(!uses.rejected(), "collapsed edge");
    uses
}

// Each source face contributes the segment once. The assembled product
// must contain both uses, in opposite directions.
fn check_chain(p: &[f32], indices: &[u32], scale: f32, chain: &[Vertex], expected: u32) {
    let uses = ledger(p, indices, scale);
    for edge in chain.windows(2) {
        assert_ne!(edge[0], edge[1]);
        let (fwd, rev) = uses.directed_uses(edge[0], edge[1]);
        assert_eq!(fwd + rev, expected, "generator segment {edge:?}");
        if expected == 2 {
            assert_eq!((fwd, rev), (1, 1), "generator segment {edge:?}");
        }
    }
}

#[test]
fn sloping_trim_preserves_generator_and_cylinder_accuracy_14983() {
    let Some(text) = ifc_lite_testkit::fixture_text("issues/472_2222.ifc") else {
        eprintln!("Skipping #14983 ramp check: run pnpm fixtures");
        return;
    };
    let mut decoder = EntityDecoder::with_index(&text, build_entity_index(&text));
    let router = GeometryRouter::with_units(&text, &mut decoder);
    let quality = router.tessellation_quality();
    assert_eq!(quality, TessellationQuality::Medium);
    let scale = router.unit_scale() as f32;
    let ramp = decoder.decode_by_id(7963).unwrap();
    let mesh = router.process_element(&ramp, &mut decoder).unwrap();
    assert_eq!(mesh.origin, [0.; 3]);

    let generator = |id, forward, size: usize, decoder: &mut EntityDecoder| {
        let edge = decoder.decode_by_id(id).unwrap();
        let samples = sample_edge_curve_points(&edge, forward, decoder, quality)
            .unwrap()
            .unwrap();
        assert_eq!(samples.len(), size, "edge #{id}");
        samples
            .iter()
            .map(|p| [p.x, p.y, p.z].map(|v| i64::from((v as f32 * scale).to_bits())))
            .collect::<Vec<Vertex>>()
    };
    let chain = generator(4056, true, 7, &mut decoder);
    let face = |id, decoder: &mut EntityDecoder| {
        let entity = decoder.decode_by_id(id).unwrap();
        process_advanced_face(&entity, decoder, quality, None).unwrap()
    };
    let (mate, mate_indices) = face(4117, &mut decoder);
    let (p, indices) = face(4357, &mut decoder);
    check_chain(&mate, &mate_indices, scale, &chain, 1);
    check_chain(&p, &indices, scale, &chain, 1);
    check_chain(
        &p,
        &indices,
        scale,
        &generator(4349, true, 5, &mut decoder),
        1,
    );
    check_chain(&mesh.positions, &mesh.indices, 1., &chain, 2);

    // Maximum radial errors at 61e204b4 in mm, plus arithmetic slack.
    let frame = |id, decoder: &mut EntityDecoder| {
        Axis2Placement::read_id(id, decoder)
            .unwrap()
            .matrix()
            .try_inverse()
            .unwrap()
    };
    check_patch(
        &p,
        &indices,
        scale,
        &frame(4341, &mut decoder),
        -12000.,
        0.032251338172500255 + 1e-8,
        24,
    );

    let (p, indices) = face(4518, &mut decoder);
    for (edge, forward) in [(1760, true), (4191, false)] {
        check_chain(
            &p,
            &indices,
            scale,
            &generator(edge, forward, 13, &mut decoder),
            1,
        );
    }
    check_patch(
        &p,
        &indices,
        scale,
        &frame(4506, &mut decoder),
        10000.,
        0.026871897867749794 + 1e-8,
        38,
    );
}

// Both faces lie in an open half-plane in their own cylinder frame. The
// closest point to the axis must therefore lie on a triangle edge.
fn check_patch(
    p: &[f32],
    indices: &[u32],
    scale: f32,
    inverse: &nalgebra::Matrix4<f64>,
    signed_radius: f64,
    limit: f64,
    boundary: usize,
) {
    let edges = EdgeLedger::build_raw(p, indices, VertexKey::Index, Degenerate::Reject);
    assert!(!edges.rejected() && edges.each_direction_once());
    let point = |id: u32, factor: f32| {
        let k = id as usize * 3;
        Point3::new(
            (p[k] * factor) as f64,
            (p[k + 1] * factor) as f64,
            (p[k + 2] * factor) as f64,
        )
    };
    let uv = |id| {
        let q = inverse.transform_point(&point(id, 1.0));
        assert!(q.x * signed_radius > 0.);
        Vector2::new(q.x, q.y)
    };
    let radius = signed_radius.abs();
    for tri in indices.chunks_exact(3) {
        let [i, j, k] = [tri[0], tri[1], tri[2]];
        // Match mesh_census at the router's f32 metre precision.
        let [a, b, c] = [i, j, k].map(|id| point(id, scale));
        let longest = (a - b)
            .norm_squared()
            .max((b - c).norm_squared())
            .max((c - a).norm_squared());
        let aspect = longest / (b - a).cross(&(c - a)).norm();
        assert!(aspect <= 50., "sliver {tri:?} aspect {aspect}");
        let [a, b, c] = [uv(i), uv(j), uv(k)];
        for (u, v) in [(a, b), (b, c), (c, a)] {
            let d = v - u;
            let t = if d.norm_squared() == 0. {
                0.
            } else {
                (-u.dot(&d) / d.norm_squared()).clamp(0., 1.)
            };
            let error = ((u + t * d).norm() - radius)
                .abs()
                .max((u.norm() - radius).abs());
            assert!(error <= limit, "triangle {tri:?} deviates by {error} mm");
        }
    }
    // Each interior edge must have a reverse use.
    assert_eq!(edges.unbalanced().count(), boundary);
}

#[path = "mixed_rim_tests.rs"]
mod mixed_rims;
