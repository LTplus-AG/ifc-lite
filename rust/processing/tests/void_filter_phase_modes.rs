// SPDX-License-Identifier: MPL-2.0
//! #14048 (B222): the resolve phase's void filter (`resolve::filter_phase`)
//! for the cases `skip_voids.rs` does not cover. With no window or door,
//! `IgnoreAll` has nothing to suppress and keeps every cut. A host selected by
//! id is still cut by openings that are not selected. A request cancelled
//! before the pass meshes nothing in any mode.
use ifc_lite_processing::OpeningFilterMode::{self, Default, IgnoreAll, IgnoreOpaque};
use ifc_lite_processing::{process, ProcessingRequest, ProcessingResult};
use ifc_lite_testkit::mesh::signed_volume;
use std::collections::HashSet;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

/// Wall `#30` voided by openings `#50`, `#70` and `#100`, no fillings.
const IFC: &str = include_str!("fixtures/issue_2019_wall_two_overlapping_openings.ifc");
const GROSS: f64 = 2.4;

fn volume(result: &ProcessingResult, id: u32) -> f64 {
    let meshes: Vec<_> = result.meshes.iter().filter(|m| m.express_id == id).collect();
    assert!(!meshes.is_empty(), "missing #{id}");
    meshes.iter().map(|m| signed_volume(&m.positions, &m.indices)).sum::<f64>().abs()
}

fn run(request: ProcessingRequest) -> ProcessingResult {
    process(IFC.as_bytes(), &request, &mut ())
}

fn request(mode: OpeningFilterMode, skip: bool) -> ProcessingRequest {
    ProcessingRequest::full_pass().opening_filter(mode).skip_voids(skip)
}

#[test]
fn without_fillings_every_mode_cuts_unless_voids_are_skipped_14048() {
    let net = volume(&run(request(Default, false)), 30);
    assert!(net < GROSS - 0.1, "the openings cut the wall: {net}");
    for mode in [Default, IgnoreAll, IgnoreOpaque] {
        assert!((volume(&run(request(mode, false)), 30) - net).abs() < 1e-9, "{mode:?}");
        assert!((volume(&run(request(mode, true)), 30) - GROSS).abs() < 1e-5, "{mode:?} skipped");
    }
}

#[test]
fn a_selected_host_is_cut_by_unselected_openings_14048() {
    let net = volume(&run(request(Default, false)), 30);
    let only_wall = || Some(Arc::new(HashSet::from([30])));
    let selected = run(request(Default, false).ids(only_wall()));
    assert!(selected.meshes.iter().all(|m| m.express_id == 30));
    assert!((volume(&selected, 30) - net).abs() < 1e-9);
    let gross = run(request(Default, true).ids(only_wall()));
    assert!((volume(&gross, 30) - GROSS).abs() < 1e-5);
}

#[test]
fn a_request_cancelled_before_the_pass_meshes_nothing_14048() {
    for mode in [Default, IgnoreAll, IgnoreOpaque] {
        for skip in [false, true] {
            let cancelled = request(mode, skip).cancel(Arc::new(AtomicBool::new(true)));
            assert!(run(cancelled).meshes.is_empty(), "{mode:?} skip={skip}");
        }
    }
}
