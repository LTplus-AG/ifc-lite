// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #7887: a private product plan cannot migrate between execution owners.
use super::*;
use crate::profile_walk_model as model;

#[test]
fn issue_7887_decoder_replacement_refuses_but_same_instance_maintenance_keeps_roots() {
    let content = model::wall(
        "#160",
        "#160=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#140,#240));",
    );
    for replacement in [false, true] {
        // No eager decoder index: admission may initialize it, and must seal
        // the resulting identity rather than rejecting that lazy initialization.
        let mut decoder = EntityDecoder::new(&content);
        let router = GeometryRouter::new();
        let wall = decoder.decode_by_id(100).unwrap();
        let plan = admit_product(&wall, &mut decoder, 2, &router);
        let roots = &plan.representations[0].1;
        assert_eq!(roots.len(), 2);
        plan.validate(&router, &decoder).unwrap();
        let first = router
            .process_representation_item(&roots[0], &mut decoder)
            .unwrap();
        assert_eq!(first.triangle_count(), 12);
        if replacement {
            decoder = EntityDecoder::new(&content);
        } else {
            decoder.set_entity_index(std::sync::Arc::new(ifc_lite_core::build_entity_index(
                content.as_bytes(),
            )));
        }
        if replacement {
            let error = plan.validate(&router, &decoder).unwrap_err();
            assert!(error.to_string().contains("WrongOwner"), "{error}");
        } else {
            // #8091: reseeding the same source index is reached maintenance,
            // not a replacement. Both admitted roots still produce geometry.
            plan.validate(&router, &decoder).unwrap();
            let second = router
                .process_representation_item(&roots[1], &mut decoder)
                .unwrap();
            assert_eq!(second.triangle_count(), 12);
        }
        assert!(
            router.take_unsupported_items().is_empty(),
            "an owner failure is not damaged content"
        );
    }
}

#[test]
fn issue_7887_router_maintenance_keeps_roots_but_replacement_refuses() {
    let content = model::chain(1);
    let mut decoder = EntityDecoder::new(&content);
    let mut router = GeometryRouter::new();
    let wall = decoder.decode_by_id(100).unwrap();
    let plan = admit_product(&wall, &mut decoder, 2, &router);
    plan.validate(&router, &decoder).unwrap();
    router.set_tessellation_quality(crate::TessellationQuality::High);
    plan.validate(&router, &decoder).unwrap();
    let mesh = router
        .process_representation_item(&plan.representations[0].1[0], &mut decoder)
        .unwrap();
    assert_eq!(mesh.triangle_count(), 12);
    router = GeometryRouter::new();
    let error = plan.validate(&router, &decoder).unwrap_err();
    assert!(error.to_string().contains("WrongOwner"), "{error}");
}

#[test]
fn issue_7887_terminal_precedes_logical_and_shape_refusal_on_both_mesh_paths() {
    use crate::resource::{ExecutionAccount, ExecutionPolicy, ProgramStop, ResourceLimits};
    // Both strict shape failure and zero logical allowance lose to cancellation.
    for content in [
        model::chain(1),
        model::wall(
            "#160",
            "#160=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid');",
        ),
    ] {
        let mut decoder = EntityDecoder::new(&content);
        let router = GeometryRouter::new();
        let wall = decoder.decode_by_id(100).unwrap();
        let account = ExecutionAccount::new(ExecutionPolicy::Bounded(ResourceLimits::default()));
        account.scope(|| {
            account.cancel();
            let merged = router.process_element_parts_with_budget(
                &wall,
                &mut decoder,
                super::super::processing::SourceHygiene::Watertight,
                0,
            );
            assert!(matches!(
                merged,
                Err(crate::Error::ProgramStopped(ProgramStop::Cancelled))
            ));
            let styled = router.process_element_submeshes_with_budget(
                &wall,
                &mut decoder,
                true,
                None,
                super::super::processing::SourceHygiene::Watertight,
                0,
            );
            assert!(matches!(
                styled,
                Err(crate::Error::ProgramStopped(ProgramStop::Cancelled))
            ));
            assert!(router.take_unsupported_items().is_empty());
        });
    }
}

/// #13741: each `check_stopped` site in `product_budget` stops a cancelled
/// request on its own. `ProductItems::check` is pinned through admission's
/// entry check; the other three see a token raised after a clean admission,
/// so no earlier site can stop the product first.
mod issue_13741 {
    use super::*;
    use crate::resource::{with_cancellation, ProgramStop};
    use crate::Error;
    use std::sync::{atomic::AtomicBool, Arc};

    fn raised() -> Option<Arc<AtomicBool>> {
        Some(Arc::new(AtomicBool::new(true)))
    }

    fn cancelled<T: std::fmt::Debug>(result: crate::Result<T>) {
        assert!(matches!(result, Err(Error::ProgramStopped(ProgramStop::Cancelled))), "{result:?}");
    }

    /// Admit a wall with two roots under `cancel`, then run `test` on its plan.
    fn admit_wall(cancel: Option<Arc<AtomicBool>>, test: impl FnOnce(ProductItems, &GeometryRouter, &EntityDecoder)) {
        let content = model::wall("#160", "#160=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#140,#240));");
        let mut decoder = EntityDecoder::new(&content);
        let router = GeometryRouter::new();
        let wall = decoder.decode_by_id(100).unwrap();
        let plan = with_cancellation(cancel, || admit_product(&wall, &mut decoder, 2, &router));
        test(plan, &router, &decoder);
    }

    /// Admitted with no cancellation: both roots, ready to mesh.
    fn admitted(test: impl FnOnce(ProductItems, &GeometryRouter, &EntityDecoder)) {
        admit_wall(None, |plan, router, decoder| {
            assert_eq!(plan.representations[0].1.len(), 2);
            test(plan, router, decoder);
        });
    }

    #[test]
    fn admission_entry_check_stops_on_a_cancelled_request() {
        admit_wall(raised(), |plan, _, _| {
            assert_eq!(plan.terminal.as_deref(), Some(&ProgramStop::Cancelled));
            assert!(plan.representations.is_empty(), "the walk ran after the cancel");
        });
    }

    #[test]
    fn strict_admission_stops_on_a_cancelled_request() {
        admitted(|mut plan, _, _| cancelled(with_cancellation(raised(), || plan.strict())));
    }

    #[test]
    fn plan_validation_stops_on_a_cancelled_request() {
        admitted(|plan, router, decoder| cancelled(with_cancellation(raised(), || plan.validate(router, decoder))));
    }

    #[test]
    fn admitted_product_validation_stops_on_a_cancelled_request() {
        admitted(|plan, router, decoder| {
            let admitted = plan.into_admitted();
            admitted.validate(router, decoder).unwrap();
            cancelled(with_cancellation(raised(), || admitted.validate(router, decoder)));
        });
    }
}
