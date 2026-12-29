// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{finish_guarded_partial, open_edge_count, world_host_bounds, PassResult, VoidContext};
use crate::kernel::budget::{self, TestProfile, GLOBAL_CAP_LOCK};
use crate::program::openings::execute::Execution;
use crate::{GeometryRouter, TessellationQuality};

fn empty_void_context() -> VoidContext {
    VoidContext {
        openings: Vec::new(),
        merged_openings: Vec::new(),
        param: None,
        bool2d: None,
    }
}

#[test]
fn guarded_partial_preserves_zero_cost_base_when_second_try_is_exhausted_14164() {
    let _lock = GLOBAL_CAP_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let profile = TestProfile::new();
    profile.set_cap(Some(10));
    profile.set_element_cap(Some(1));
    let _element = budget::enter_element();
    // Exhaust the element's second-try allowance before finish_guarded_partial runs.
    assert!(budget::second_try(0, || {
        budget::note_escalation();
        Some(())
    })
    .is_some());
    assert!(budget::second_try(0, || Some(())).is_none());

    let host = GeometryRouter::make_box_mesh([0.0, 0.0, 0.0].into(), [2.0, 2.0, 2.0].into());
    let mut ext_mesh = host.clone();
    // Remove one triangle so the extended result has open edges and fails validation.
    ext_mesh.indices.truncate(ext_mesh.indices.len() - 3);
    assert!(open_edge_count(&ext_mesh) > open_edge_count(&host));

    let base_mesh = GeometryRouter::make_box_mesh([0.0, 0.0, 0.0].into(), [1.0, 1.0, 1.0].into());
    assert_eq!(open_edge_count(&base_mesh), 0);

    let ext = PassResult::for_test(Some((ext_mesh, Some(empty_void_context()))));
    let base = PassResult::for_test(Some((base_mesh.clone(), None)));

    let execution = Execution::new(TessellationQuality::Medium);
    let ctx = empty_void_context();
    let result = finish_guarded_partial(
        &execution,
        &host,
        &ctx,
        1,
        host.triangle_count(),
        world_host_bounds(&host),
        ext,
        base,
    );

    assert_eq!(open_edge_count(&result), 0);
    assert_eq!(result.positions, base_mesh.positions);
    assert_eq!(result.indices, base_mesh.indices);
}
