// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14136. The union and the cuts it leaves behind share one element.

use super::*;
use crate::csg::{GroupCut, GroupReject};
use crate::kernel::{budget, mesh_bridge::SNAP_GRID};

fn with_budget(op: u64, element: u64, run: impl FnOnce()) {
    let _lock = budget::GLOBAL_CAP_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let profile = budget::TestProfile::new();
    profile.set_cap(Some(op));
    profile.set_element_cap(Some(element));
    assert_eq!(
        budget::effective_op_cap(),
        op,
        "IFC_LITE_CSG_BUDGET overrides the requested operation cap"
    );
    assert_eq!(
        budget::effective_element_cap(),
        element,
        "IFC_LITE_CSG_ELEMENT_BUDGET overrides the requested element cap"
    );
    let _element = budget::enter_element();
    budget::begin();
    run();
}

// A 4 x 4 grid in the slab's local XY plane. Columns overlap by half
// their width and rows touch. The rightmost column can stop at mid-depth.
fn grid(recess: bool) -> Vec<CutterKind> {
    grid_with_last_column(if recess { 0.125 } else { -0.25 })
}

fn grid_with_last_column(last_bottom: f64) -> Vec<CutterKind> {
    let mut openings = Vec::new();
    for row in 0..4 {
        for col in 0..4 {
            let x = f64::from(col) / 4.0;
            let y = f64::from(row) / 4.0;
            let bottom = if col == 3 { last_bottom } else { -0.25 };
            let lo = [x, y, bottom];
            let hi = [x + 0.5, y + 0.25, 0.5];
            openings.push(CutterKind::NonRectangular(
                box_mesh(lo, hi),
                Point3::from(lo),
                Point3::from(hi),
                Some(Vector3::z()),
            ));
        }
    }
    openings
}

fn slab() -> Mesh {
    box_mesh([-0.5, -0.5, 0.0], [1.75, 1.5, 0.25])
}

fn prepass(host: &mut Mesh, openings: &[CutterKind]) -> (bool, Vec<bool>) {
    let refs: Vec<_> = openings.iter().collect();
    let mut consumed = vec![false; refs.len()];
    let mut changed = false;
    let clipper = ClippingProcessor::new();
    set_enabled_override(Some(true));
    GeometryRouter::new().coaxial_union_prepass(host, &refs, &mut consumed, &mut changed, &clipper);
    set_enabled_override(None);
    assert_eq!(clipper.failure_count(), 0, "no speculative failure leaked");
    (changed, consumed)
}

#[test]
fn spent_element_starts_no_union() {
    with_budget(1000, 3, || {
        for _ in 0..3 {
            budget::note_escalation();
        }
        let mut host = slab();
        assert_eq!(prepass(&mut host, &grid(true)), (false, vec![false; 16]));
        // Even a union which bails immediately calls begin() and zeroes count.
        assert_eq!(
            budget::count(),
            3,
            "a new boolean started on a spent element"
        );
        assert_eq!(host.indices, slab().indices);
        assert_eq!(host.positions, slab().positions);
    });
}

#[test]
fn spent_incidence_allowance_also_stops_speculation() {
    with_budget(1000, 1000, || {
        budget::note_escalation();
        let over = budget::incidence_work::ELEMENT_LIMIT as usize + 1;
        assert!(budget::incidence_work::spend(over).is_err());
        assert_eq!(prepass(&mut slab(), &grid(false)), (false, vec![false; 16]));
        assert_eq!(
            budget::count(),
            1,
            "the element incidence trip survives begin()"
        );
    });
}

#[test]
fn refused_fusion_keeps_the_work_charged_across_single_cuts() {
    with_budget(budget::DEFAULT_CAP, 1, || {
        let openings = grid(true);
        let mut host = slab();
        assert_eq!(prepass(&mut host, &openings), (false, vec![false; 16]));
        let spent = budget::element_count();
        assert!(spent >= 1, "the mixed-depth union must exhaust the element");
        assert!(budget::count() > 0, "no fresh 3D fuse after the prism trip");
        assert_eq!(
            spent,
            budget::count(),
            "the only fusion stays fully charged"
        );
        assert_eq!(host.positions, slab().positions);
        assert_eq!(host.indices, slab().indices);
        assert!(watertight(&host));

        // Probe the same single-cut entry the router calls. Each attempt must
        // reject before arrangement, never supplying a torn next operand.
        let clipper = ClippingProcessor::new();
        for opening in &openings {
            let CutterKind::NonRectangular(mesh, ..) = opening else {
                panic!("grid cutter")
            };
            assert!(matches!(
                clipper.subtract_mesh(&host, mesh),
                GroupCut::Rejected(GroupReject::BudgetTripped)
            ));
        }
        assert_eq!(budget::element_count(), spent);
        assert_eq!(clipper.failure_count(), openings.len());
    });
}

#[test]
fn operation_trip_alone_preserves_the_closed_exact_grid_cut() {
    with_budget(budget::DEFAULT_CAP, budget::DEFAULT_ELEMENT_CAP, || {
        // Exhaust only the current operation's incidence allowance.
        assert!(
            budget::incidence_work::spend(budget::incidence_work::OP_LIMIT as usize + 1).is_err()
        );
        assert!(budget::tripped());
        let mut host = slab();
        let before = vol(&host);
        assert_eq!(prepass(&mut host, &grid(false)), (true, vec![true; 16]));
        assert!(watertight(&host));
        // The union covers [0, 1.25] x [0, 1], through the quarter-unit slab.
        assert!((before - vol(&host) - 1.25 * 0.25).abs() < SNAP_GRID);
    });
}

// Drive the real exact tail, including its guarded box fallback and post-pass.
// The same host entering with its allowance already spent is the control.
// A box cut can leave an open rim. No additional tear or fragmentation may
// be introduced by an attempted fusion which exhausted that allowance.
#[test]
fn failed_fusion_adds_no_open_edges_to_the_exhausted_grid() {
    use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};

    with_budget(budget::DEFAULT_CAP, 1, || {
        let openings = grid(true);
        let ctx = crate::router::voids::VoidContext {
            merged_openings: openings.clone(),
            openings,
            param: None,
            bool2d: None,
        };
        let cut = || {
            set_enabled_override(Some(true));
            let result = GeometryRouter::new().cut_in_frame(
                slab(),
                &ctx,
                44,
                ((-0.5, -0.5, 0.0), (1.75, 1.5, 0.25)),
                false,
            );
            set_enabled_override(None);
            assert!(budget::tripped());
            assert!(!result.is_empty());
            assert!(result
                .positions
                .iter()
                .all(|coordinate| coordinate.is_finite()));
            let ledger =
                EdgeLedger::build(&result, VertexKey::BitsZeroFolded, Degenerate::SkipEdge);
            let open: i64 = ledger.unbalanced().map(|(_, _, uses)| uses).sum();
            (result.triangle_count(), open)
        };
        let control = {
            let _scope = budget::enter_element();
            budget::note_escalation();
            cut()
        };
        #[cfg(feature = "opening-perf-trace")]
        crate::opening_perf_trace::take();
        assert_eq!(cut(), control);
        #[cfg(feature = "opening-perf-trace")]
        {
            let work = crate::opening_perf_trace::take();
            assert_eq!(work.union_initial_budget_trips, 1);
            assert_eq!(work.coaxial_union_attempts, 0);
            assert_eq!(work.group_subtract_calls, 0);
            assert_eq!(work.single_changed_results, 0);
            assert!(work.single_subtract_calls > 0);
            assert!(work.aabb_fallback_attempts > 0);
        }
    });
}

// The same stack, with its step below the slab. All openings now pass
// through it, as on the split parts of #14136. Preserve the bounded refund
// even though different extensions still require a multi-slab fuse.
#[test]
fn through_grid_keeps_the_refund_for_an_exterior_step() {
    with_budget(budget::DEFAULT_CAP, 1, || {
        let openings = grid_with_last_column(-0.125);
        assert_eq!(prepass(&mut slab(), &openings), (false, vec![false; 16]));
        assert!(budget::count() > 0, "the fusion must have done exact work");
        assert_eq!(
            budget::element_count() + 1,
            budget::count(),
            "one allowance returns to the exact cuts"
        );
    });
}

// #15812. The step is above the remote low corner (-5/32), yet below
// the entire grid, whose floor ranges from -3/32 to 1/16. Both opening
// depths pass through the wedge, so its refused fuse must still refund.
#[test]
fn through_grid_keeps_the_refund_on_a_wedge() {
    with_budget(budget::DEFAULT_CAP, 1, || {
        let mut host = slab();
        for p in host.positions.chunks_exact_mut(3) {
            if p[2] == 0.0 {
                p[2] = p[0] / 8.0 - 3.0 / 32.0;
            }
        }
        crate::csg::calculate_normals(&mut host);
        assert!(watertight(&host));
        let openings = grid_with_last_column(-0.125);
        assert_eq!(prepass(&mut host, &openings), (false, vec![false; 16]));
        assert!(budget::count() > 0, "the fusion must have done exact work");
        assert_eq!(
            budget::element_count() + 1,
            budget::count(),
            "the low corner outside the grid cannot turn a through-cut into a recess"
        );
    });
}
