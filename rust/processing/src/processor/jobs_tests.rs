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
