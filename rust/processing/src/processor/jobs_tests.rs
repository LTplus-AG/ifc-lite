// SPDX-License-Identifier: MPL-2.0

use super::*;

#[test]
fn reentrant_job_uses_a_cold_context_memo_without_replacing_the_worker_memo() {
    const SOURCE: &[u8] = b"DATA;#1=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-5,$,$);";
    let index = std::sync::Arc::new(ifc_lite_core::build_entity_index(SOURCE));
    let fresh_decoder = || EntityDecoder::with_arc_index(SOURCE, index.clone());
    let pool = rayon::ThreadPoolBuilder::new().num_threads(1).build().unwrap();
    pool.install(|| {
        let points = new_worker_point_caches();
        let decoders = new_worker_decoder_caches();

        // A nested job can re-enter the same Rayon worker while the outer
        // job still owns both slots. The nested result must match (#12309).
        with_worker_caches(&points, &decoders, |point_slot, decoder_slot| {
            let mut outer = WorkerCacheGuard::new(fresh_decoder(), point_slot, decoder_slot);
            assert!(!outer.representation_context_is_3d(1));
            with_worker_caches(&points, &decoders, |point_slot, decoder_slot| {
                let mut inner = WorkerCacheGuard::new(fresh_decoder(), point_slot, decoder_slot);
                assert!(!inner.representation_context_is_3d(1));
                assert!(inner.get_cached(1).is_some());
            });
        });

        with_worker_caches(&points, &decoders, |point_slot, decoder_slot| {
            let mut next = WorkerCacheGuard::new(fresh_decoder(), point_slot, decoder_slot);
            assert!(!next.representation_context_is_3d(1));
            assert!(next.get_cached(1).is_none());
        });
    });
}

/// A mesh with its own origin has small positions wherever it is, so the range
/// is that of origin + position.
#[test]
fn a_mesh_too_far_out_for_an_f32_goes_with_its_style_wherever_the_distance_is_stored() {
    use crate::element::StyleSource;
    let mesh = |id: u32, at: f32, origin: f64| {
        let positions = vec![at, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        let mut mesh = crate::MeshData::new(id, "IfcWall".into(), positions, vec![0.0; 9], vec![0, 1, 2], [1.0; 4]);
        mesh.origin = [0.0, 0.0, origin];
        mesh
    };
    let mut meshes = vec![mesh(1, 0.0, 0.0), mesh(2, 0.0, 1.0e39), mesh(3, f32::INFINITY, 0.0), mesh(4, 0.0, 2.6e6)];
    let mut styles: Vec<StyleSource> = (1..=4).map(StyleSource::Style).collect();

    assert!(drop_non_finite(&mut meshes, &mut styles));
    assert_eq!(meshes.iter().map(|m| m.express_id).collect::<Vec<_>>(), [1, 4]);
    assert!(matches!(styles[..], [StyleSource::Style(1), StyleSource::Style(4)]));
    assert!(!drop_non_finite(&mut meshes, &mut styles));
}
