// SPDX-License-Identifier: MPL-2.0
//! #14983. Read the actual opposite face's perimeter, including stations
//! inserted by its spline grid. A stand-alone cylinder has no such neighbour.
use super::{
    aspect, check_patch, component, sample, triangles, vertex, Axis2Placement, GeometryRouter,
    Mesh, ShellBasedSurfaceModelProcessor, TessellationQuality, Vertex,
};
use ifc_lite_core::{build_entity_index, EntityDecoder};
use std::collections::{HashMap, HashSet};

type Step = (Vertex, Vertex);

fn rim(mesh: &Mesh, indices: &[u32], scale: f32) -> HashMap<Vertex, Vertex> {
    let mut directed = HashSet::new();
    for tri in indices.chunks_exact(3) {
        let [a, b, c] = [tri[0], tri[1], tri[2]].map(|i| vertex(mesh, i, scale));
        for edge in [(a, b), (b, c), (c, a)] {
            assert!(directed.insert(edge));
        }
    }
    let mut next = HashMap::new();
    for &(a, b) in &directed {
        if !directed.contains(&(b, a)) {
            assert!(next.insert(a, b).is_none());
        }
    }
    next
}

fn paired(uses: &HashMap<Step, usize>, (a, b): Step) {
    assert_eq!(uses.get(&(a, b)), Some(&1), "forward {a:?} {b:?}");
    assert_eq!(uses.get(&(b, a)), Some(&1), "reverse {a:?} {b:?}");
}

#[test]
fn point_rims_follow_both_complete_spline_trims_14983() {
    let Some(text) = ifc_lite_testkit::fixture_text("issues/472_2222.ifc") else {
        eprintln!("Skipping #14983 point rims: run pnpm fixtures");
        return;
    };
    let mut decoder = EntityDecoder::with_index(&text, build_entity_index(&text));
    let router = GeometryRouter::with_units(&text, &mut decoder);
    let scale = router.unit_scale() as f32;
    let entity = decoder.decode_by_id(1306).unwrap();
    let raw = ShellBasedSurfaceModelProcessor::new()
        .lower(&entity, &mut decoder, TessellationQuality::Medium, None)
        .unwrap()
        .evaluate()
        .unwrap();
    let ramp = decoder.decode_by_id(7963).unwrap();
    let routed = router.process_element(&ramp, &mut decoder).unwrap();
    assert_eq!(routed.origin, [0.; 3]);
    let mut uses = HashMap::new();
    for [a, b, c] in triangles(&routed, 1.) {
        for edge in [(a, b), (b, c), (c, a)] {
            *uses.entry(edge).or_insert(0usize) += 1;
        }
    }

    // Each pair identifies one unique mate by all four source vertices.
    // Walk from the cylinder edge's end to its start on that mate.
    let mut expected = [HashSet::new(), HashSet::new()];
    for (mate, pair) in [
        (4314, [(4299, true, 32), (4307, false, 24)]),
        (2144, [(2133, false, 22), (2119, true, 22)]),
        (2184, [(2177, false, 8), (2165, true, 8)]),
    ] {
        let ends = pair.map(|(edge, forward, count)| {
            let chain = sample(edge, &mut decoder, scale);
            let (a, b) = (chain[0], *chain.last().unwrap());
            if forward {
                (b, a, count)
            } else {
                (a, b, count)
            }
        });
        let anchors = ends.iter().flat_map(|&(a, b, _)| [a, b]).collect();
        let indices = component(&raw, scale, &anchors);
        let mut next = rim(&raw, &indices, scale);
        let perimeter = next.clone();
        for (side, (mut a, end, count)) in ends.into_iter().enumerate() {
            let mut steps = 0;
            while a != end {
                let b = next.remove(&a).expect("missing or cyclic opposite edge");
                assert!(expected[side].insert((b, a)));
                paired(&uses, (b, a));
                a = b;
                steps += 1;
            }
            assert_eq!(steps, count, "opposite face #{mate}");
        }
        // #2184 is a planar B-spline. Its entire perimeter, including
        // the two lateral edges, must agree with the stand-alone face.
        if mate == 2184 {
            let face = decoder.decode_by_id(mate).unwrap();
            let (positions, standalone) = super::super::process_advanced_face(
                &face,
                &mut decoder,
                TessellationQuality::Medium,
                None,
            )
            .unwrap();
            let mut source = Mesh::new();
            source.positions = positions;
            assert_eq!(perimeter, rim(&source, &standalone, scale));
            for t in indices.chunks_exact(3) {
                let tri = [t[0], t[1], t[2]].map(|i| vertex(&raw, i, scale));
                assert!(aspect(tri) <= 50., "#2184 support sliver {tri:?}");
            }
        }
    }

    for (side, (generators, placement, radius, limit)) in [
        (
            [(4056, false), (4349, true)],
            4341,
            -12000.,
            0.032251338172500255,
        ),
        (
            [(1760, true), (4191, false)],
            4506,
            10000.,
            0.026871897867749794,
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let mut anchors = HashSet::new();
        for (edge, forward) in generators {
            let mut chain = sample(edge, &mut decoder, scale);
            if !forward {
                chain.reverse();
            }
            for pair in chain.windows(2) {
                let step = (pair[0], pair[1]);
                assert!(expected[side].insert(step));
                paired(&uses, step);
            }
            anchors.extend(chain);
        }
        let indices = component(&raw, scale, &anchors);
        let actual: HashSet<_> = rim(&raw, &indices, scale).into_iter().collect();
        // Exact set equality also rejects the two spurious extrema corners
        // and any shortcut between nonconsecutive stations.
        assert_eq!(actual, expected[side]);
        let inverse = Axis2Placement::read_id(placement, &mut decoder)
            .unwrap()
            .matrix()
            .try_inverse()
            .unwrap();
        check_patch(
            &raw.positions,
            &indices,
            scale,
            &inverse,
            radius,
            limit + 1e-8,
            actual.len(),
        );
    }
}
