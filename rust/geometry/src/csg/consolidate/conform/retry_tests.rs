// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::csg::consolidate::conform::{
    conform_plans, conform_plans_inner, emit::emit_plans_inner, record_seam_vert, PlanRegion,
};
use crate::csg::consolidate::tests::{needle_step_prism, REPAIR_GATE_VISITS};
use crate::csg::ClippingProcessor;
use nalgebra::{Point3, Vector3};
use std::cell::Cell;
use std::rc::Rc;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

fn with_post_snap_probe<T>(probe: impl FnMut(usize) + 'static, f: impl FnOnce() -> T) -> T {
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            POST_SNAP_PROBE.with_borrow_mut(|slot| *slot = None);
        }
    }
    POST_SNAP_PROBE.with_borrow_mut(|slot| *slot = Some(Box::new(probe)));
    let _reset = Reset;
    REPAIR_GATE_VISITS.set(0);
    f()
}

/// #14833: cancellation raised strictly after snapping during the post-snap
/// triangle scan must stop both at the next 256-triangle stride checkpoint
/// and when raised after the final stride before cleanup/adoption.
/// Neither stop may start the #14762 boundary scan on the retained merge.
#[test]
fn issue_14833_post_snap_cancellation_stops_second_scan_and_adoption() {
    let raw = needle_step_prism(100.0, 5100.0, 200);
    assert!(crate::exact_topology::strict_closed_mesh(&raw));

    // 1. Control: probe counts every post-snap triangle without raising the
    //    token; retry completes and adopts a strictly closed mesh spanning
    //    > 2 full 256-triangle scan strides.
    let control_visits = Rc::new(Cell::new(0usize));
    let control_tok = Arc::new(AtomicBool::new(false));
    let cv = Rc::clone(&control_visits);
    let control = crate::resource::with_cancellation(Some(Arc::clone(&control_tok)), || {
        with_post_snap_probe(
            move |_| cv.set(cv.get() + 1),
            || ClippingProcessor::with_unit_scale(0.001).consolidate_operand(raw.clone()),
        )
    });
    assert!(
        crate::exact_topology::strict_closed_mesh(&control),
        "control retry with clear token must adopt a strictly closed mesh"
    );
    assert_eq!(REPAIR_GATE_VISITS.get(), 1, "live operand must reach the repair gate");
    let total_visits = control_visits.get();
    assert!(
        total_visits > 600,
        "control must cross at least two 256-tri scan strides, got {total_visits}"
    );

    // 2. Mid-scan cancellation: raise token at zero-based triangle 257
    //    (just past the 256 stride boundary, strictly after snapping).
    //    Scan must stop at the next 256-stride checkpoint (idx == 512,
    //    visits == 513 < total_visits) and refuse adoption.
    let mid_visits = Rc::new(Cell::new(0usize));
    let mid_tok = Arc::new(AtomicBool::new(false));
    let mv = Rc::clone(&mid_visits);
    let mt = Arc::clone(&mid_tok);
    let mid_cancelled = crate::resource::with_cancellation(Some(Arc::clone(&mid_tok)), || {
        with_post_snap_probe(
            move |idx| {
                mv.set(mv.get() + 1);
                if idx == 257 {
                    mt.store(true, Ordering::Release);
                }
            },
            || ClippingProcessor::with_unit_scale(0.001).consolidate_operand(raw.clone()),
        )
    });
    assert!(mid_tok.load(Ordering::Acquire), "post-snap probe must fire at idx 257");
    assert_eq!(REPAIR_GATE_VISITS.get(), 0, "mid-scan stop must skip the repair gate");
    assert!(
        !crate::exact_topology::strict_closed_mesh(&mid_cancelled),
        "post-snap cancellation during second scan must refuse adoption"
    );
    assert!(
        mid_visits.get() <= 513 && mid_visits.get() < total_visits,
        "second scan must stop at next 256-tri checkpoint (513), visited {} of {total_visits}",
        mid_visits.get()
    );

    // 3. After-last-stride cancellation: raise token on the final triangle
    //    (strictly past the last 256-tri checkpoint in the scan) so only
    //    the post-scan/pre-cleanup/pre-adoption stop check can catch it.
    let last_idx = total_visits - 1;
    let late_tok = Arc::new(AtomicBool::new(false));
    let lt = Arc::clone(&late_tok);
    let late_cancelled = crate::resource::with_cancellation(Some(Arc::clone(&late_tok)), || {
        with_post_snap_probe(
            move |idx| {
                if idx == last_idx {
                    lt.store(true, Ordering::Release);
                }
            },
            || ClippingProcessor::with_unit_scale(0.001).consolidate_operand(raw),
        )
    });
    assert!(late_tok.load(Ordering::Acquire), "post-snap probe must fire at last idx {last_idx}");
    assert_eq!(REPAIR_GATE_VISITS.get(), 0, "late stop must skip the repair gate");
    assert!(
        !crate::exact_topology::strict_closed_mesh(&late_cancelled),
        "cancellation raised after final scan stride must still refuse adoption before cleanup/return"
    );
}

/// #14833: `snap_mesh_to_seam`'s own-cell fast path must never pick a farther
/// own-cell seam point over a closer seam point across a half-cell boundary,
/// and must match full neighbouring-cell snapping on both cases.
#[test]
fn issue_14833_snap_mesh_to_seam_respects_closer_neighbor_cell_across_boundary() {
    let mut seam = SeamMap::new();
    // Cell (0, 0, 0) covers [-50 µm, +50 µm]; place its seam point at x = +5 µm.
    // Cell (1, 0, 0) covers [+50 µm, +150 µm]; place its seam point at x = +55 µm.
    let own_pt = Point3::new(0.000005, 0.0, 0.0);
    let adj_pt = Point3::new(0.000055, 0.0, 0.0);
    record_seam_vert(&mut seam, 0, own_pt);
    record_seam_vert(&mut seam, 1, adj_pt);

    let mut mesh = Mesh::new();
    // Vertex 0 sits inside cell (0,0,0) at +45 µm: 40 µm from own_pt, only 10 µm from adj_pt.
    mesh.add_vertex(Point3::new(0.000045, 0.0, 0.0), Vector3::z());
    // Vertex 1 sits inside cell (0,0,0) at +10 µm: 5 µm from own_pt, strictly closer than boundary (40 µm).
    mesh.add_vertex(Point3::new(0.000010, 0.0, 0.0), Vector3::z());
    // Vertex 2 sits at +200 µm (beyond CONFORM_TOL of both): must stay untouched.
    mesh.add_vertex(Point3::new(0.000200, 0.0, 0.0), Vector3::z());

    assert!(snap_mesh_to_seam(&mut mesh, &seam));
    assert_eq!(mesh.positions[0], adj_pt.x as f32, "must pick closer neighbor-cell seam vertex");
    assert_eq!(mesh.positions[3], own_pt.x as f32, "must pick unique own-cell seam vertex");
    assert_eq!(mesh.positions[6], 0.000200_f32, "out-of-range vertex must stay untouched");
}

/// #14833: conformed CDT is cached on `PlanRegion::cached_conformed` across
/// repeated conformed/retry emits, invalidated when `ulp_mode` mutates the
/// region's conformed rings, and cleared by `reset_for_retry`.
#[test]
fn issue_14833_cached_conformed_reuses_until_mutated_or_reset() {
    let outer = vec![
        Point2::new(10000.0, 0.0),
        Point2::new(10010.0, 0.0),
        Point2::new(10010.0, 10.0),
        Point2::new(10000.0, 10.0),
    ];
    let mut plans = vec![PlanBucket {
        bid: 0,
        normal: Vector3::z(),
        origin: Point3::origin(),
        u_axis: Vector3::x(),
        v_axis: Vector3::y(),
        raw: Vec::new(),
        raw_conformed: None,
        retry: None,
        regions: vec![PlanRegion {
            outer: outer.clone(),
            holes: Vec::new(),
            outer_conformed: outer,
            holes_conformed: Vec::new(),
            outer_welded: Vec::new(),
            holes_welded: Vec::new(),
            changed: false,
            cached: None,
            cached_conformed: None,
            // The rest as for a region that knows no source corners (#14824).
            ..PlanRegion::from_shapes(&[vec![vec![[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]]]], 0.5, 1.0).remove(0)
        }],
    }];
    let mut seam = SeamMap::new();
    // Standard-tolerance peer on the bottom edge -> marks region changed.
    record_seam_vert(&mut seam, 1, Point3::new(10005.0, 0.0, 0.0));
    // 1-ULP-tolerance peer (~0.5 mm off x=10010, > 0.1 mm CONFORM_TOL but < f32::EPSILON * 10010 ~ 1.19 mm).
    record_seam_vert(&mut seam, 2, Point3::new(10010.0005, 5.0, 0.0));

    assert!(conform_plans(&mut plans, &seam));
    assert!(plans[0].regions[0].changed);
    assert!(plans[0].regions[0].cached_conformed.is_none());

    // First conformed emit populates cached_conformed; second emit (e.g. retry) reuses same Rc buffer.
    let (_, complete1, _) = emit_plans_inner(&mut plans, true, false, false);
    assert!(complete1);
    let ptr1 = plans[0].regions[0].cached_conformed.as_ref().expect("cached_conformed populated").0.as_ptr();
    let (_, complete2, _) = emit_plans_inner(&mut plans, true, true, false);
    assert!(complete2);
    let ptr2 = plans[0].regions[0].cached_conformed.as_ref().expect("cached_conformed reused").0.as_ptr();
    assert_eq!(ptr1, ptr2, "unchanged conformed rings must reuse cached_conformed CDT");

    // 1-ULP conform pass mutates the region -> invalidates cached_conformed.
    assert!(conform_plans_inner(&mut plans, &seam, true));
    assert!(
        plans[0].regions[0].cached_conformed.is_none(),
        "ulp_mode mutation must invalidate cached_conformed"
    );
    let (_, complete3, _) = emit_plans_inner(&mut plans, true, true, true);
    assert!(complete3);
    assert!(plans[0].regions[0].cached_conformed.is_some());

    // reset_for_retry clears cached_conformed.
    plans[0].reset_for_retry();
    assert!(plans[0].regions[0].cached_conformed.is_none());
}
