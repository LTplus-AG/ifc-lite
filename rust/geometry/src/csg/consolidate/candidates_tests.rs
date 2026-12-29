// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit tests for `candidates.rs` physical-cleanup scoring and retry adoption.

use super::*;
use crate::csg::consolidate::tests::needle_step_prism;
use crate::csg::ClippingProcessor;
use crate::mesh::Mesh;
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use std::cell::{Cell, RefCell};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

thread_local! {
    static SCORE_CALLS: Cell<usize> = const { Cell::new(0) };
    static AFTER_RETRY_HOOK: RefCell<Option<Box<dyn FnMut()>>> = RefCell::new(None);
}

pub(super) fn notify_physical_score() {
    SCORE_CALLS.with(|c| c.set(c.get() + 1));
}

pub(super) fn notify_after_retry() {
    AFTER_RETRY_HOOK.with(|slot| {
        if let Some(cb) = slot.borrow_mut().as_mut() {
            cb();
        }
    });
}

fn with_candidate_hooks<T>(after_retry: impl FnMut() + 'static, run: impl FnOnce() -> T) -> (T, usize) {
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            AFTER_RETRY_HOOK.with(|s| *s.borrow_mut() = None);
        }
    }
    SCORE_CALLS.with(|c| c.set(0));
    AFTER_RETRY_HOOK.with(|s| *s.borrow_mut() = Some(Box::new(after_retry)));
    let _reset = Reset;
    let out = run();
    let calls = SCORE_CALLS.with(|c| c.get());
    (out, calls)
}

fn push_tri(m: &mut Mesh, a: [f32; 3], b: [f32; 3], c: [f32; 3]) {
    let base = (m.positions.len() / 3) as u32;
    for p in [a, b, c] {
        m.positions.extend_from_slice(&p);
    }
    m.indices.extend_from_slice(&[base, base + 1, base + 2]);
}

fn push_quad(m: &mut Mesh, a: [f32; 3], b: [f32; 3], c: [f32; 3], d: [f32; 3]) {
    push_tri(m, a, b, c);
    push_tri(m, a, c, d);
}

fn push_box(m: &mut Mesh, x0: f32, x1: f32, y0: f32, y1: f32, z0: f32, z1: f32) {
    let p000 = [x0, y0, z0];
    let p100 = [x1, y0, z0];
    let p110 = [x1, y1, z0];
    let p010 = [x0, y1, z0];
    let p001 = [x0, y0, z1];
    let p101 = [x1, y0, z1];
    let p111 = [x1, y1, z1];
    let p011 = [x0, y1, z1];
    push_quad(m, p000, p010, p110, p100); // -Z
    push_quad(m, p001, p101, p111, p011); // +Z
    push_quad(m, p000, p100, p101, p001); // -Y
    push_quad(m, p010, p011, p111, p110); // +Y
    push_quad(m, p000, p001, p011, p010); // -X
    push_quad(m, p100, p110, p111, p101); // +X
}

/// Closed 45° triangular prism at `x in [x0, x1]`, `y in [0, 10]`, `z in [0, 10]`.
/// Adding this to `needle_step_prism(100.0, 5100.0, 1)` sets `nonorthogonal == true`
/// so `prefer_raw_if_cleaner` returns `raw` and enters the `raw_closed` branch.
/// When `z0_split_mm > 0.0` (e.g. `0.012 mm` = `12 µm < SNAP_GRID`), the `-Z`
/// face is split by ONE thin `12 µm` sliver triangle (`raw_spikes` increases by
/// only 1, keeping `raw_bad < cons_bad`) that `clean_degenerate_watertight`
/// drops in physical metres, while coplanar retry merges `-Z` cleanly.
fn push_wedge(m: &mut Mesh, x0: f32, x1: f32, z0_split_mm: f32) {
    let z_top = if z0_split_mm > 0.0 { 0.5 } else { 10.0 };
    let a0 = [x0, 0.0, 0.0];
    let b0 = [x0, 10.0, 0.0];
    let c0 = [x0, 0.0, z_top];
    let a1 = [x1, 0.0, 0.0];
    let b1 = [x1, 10.0, 0.0];
    let c1 = [x1, 0.0, z_top];
    // +X cap (a1, b1, c1)
    push_tri(m, a1, b1, c1);
    // -Y wall (a0, a1, c1, c0)
    push_quad(m, a0, a1, c1, c0);
    // 45° sloped face (b0, c0, c1, b1)
    push_quad(m, b0, c0, c1, b1);
    if z0_split_mm > 0.0 {
        // Split -Z face (a0, b0, b1, a1) at s0 = (x0, z0_split_mm, 0): 1 sliver tri + 2 clean tris.
        let s0 = [x0, z0_split_mm, 0.0];
        push_tri(m, a0, s0, a1);
        push_tri(m, s0, b0, a1);
        push_tri(m, b0, b1, a1);
        // -X cap split to match s0 on (a0, b0)
        push_tri(m, a0, c0, s0);
        push_tri(m, s0, c0, b0);
    } else {
        push_quad(m, a0, b0, b1, a1); // -Z
        push_tri(m, a0, c0, b0); // -X cap
    }
}

#[test]
fn issue_14833_physical_score_matches_public_weld_on_half_grid_and_degenerate_tri() {
    // 5e-6_f32 rounds to 1 under public f32 multiply (`1.0 / 1e-5_f32`) but to
    // 0 under f64 division (`GridDiv(1e-5)`). Two opposing 0.1 m triangles 5 µm
    // apart survive `clean_degenerate_watertight` and stay disjoint (6 defects)
    // under public weld, whereas f64 `GridDiv` merges them to 0.
    // A third triangle has two corners at ±4.9 µm on all three axes (16.97 µm
    // apart > SNAP_GRID 15.26 µm, so it survives cleanup) that weld to (0,0,0),
    // collapsing it to (A,A,B) so public weld drops it cleanly.
    let mut m = Mesh::new();
    push_tri(&mut m, [0.0, 0.0, 0.0], [0.0, 0.1, 0.0], [0.0, 0.0, 0.1]);
    push_tri(&mut m, [5.0e-6_f32, 0.0, 0.0], [5.0e-6_f32, 0.0, 0.1], [5.0e-6_f32, 0.1, 0.0]);
    push_tri(
        &mut m,
        [-4.9e-6_f32, -4.9e-6, -4.9e-6],
        [4.9e-6_f32, 4.9e-6, 4.9e-6],
        [0.05, -0.05, 0.0],
    );

    let mut phys = m.clone();
    phys.clean_degenerate_watertight();
    assert_eq!(phys.triangle_count(), 3, "premise: all three triangles survive cleanup");
    let welded = phys.welded_by_position(1.0e-5);
    assert_eq!(welded.triangle_count(), 2, "premise: public weld drops the (A,A,B) triangle");
    let expected = EdgeLedger::build(&welded, VertexKey::BitsZeroFolded, Degenerate::SkipEdge)
        .undirected_defects();
    assert_eq!(expected, 6, "public weld keeps the two disjoint 5 µm-separated triangles");

    let got = physical_cleanup_defects(&m, 1.0, false);
    assert!(!got.strict_closed && got.exact > 0, "open test mesh has non-zero exact defects");
    assert_eq!(
        got.welded, expected,
        "physical cleanup score must match Mesh::welded_by_position(1e-5) (expected {expected}, got {})",
        got.welded
    );
}

#[test]
fn issue_14833_physical_retry_rejects_worsening_exact_defects() {
    let closed_raw = PhysicalCleanupScore { strict_closed: true, exact: 0, welded: 8 };
    let open_retry = PhysicalCleanupScore { strict_closed: false, exact: 3, welded: 3 };
    assert!(
        !should_adopt_physical_retry(closed_raw, open_retry),
        "exact-closed raw mesh must never be replaced by a physically open retry"
    );
    let raw = PhysicalCleanupScore { strict_closed: false, exact: 4, welded: 10 };
    let worse_exact = PhysicalCleanupScore { strict_closed: false, exact: 6, welded: 3 };
    assert!(
        !should_adopt_physical_retry(raw, worse_exact),
        "retry that lowers welded defects while worsening exact defects must be rejected"
    );
    let better = PhysicalCleanupScore { strict_closed: false, exact: 3, welded: 3 };
    assert!(
        should_adopt_physical_retry(raw, better),
        "retry that strictly reduces welded defects without worsening exact defects is adopted"
    );
}

#[test]
fn issue_14833_candidate_score_computes_real_welded_on_exact_closed_boxes() {
    // Two strictly closed boxes 4 µm apart in physical metres: exact-closed
    // (`strict_closed == true, exact == 0`), yet `>= 4` public-welded defects.
    // Scoring as a candidate (`short_circuit_strict_closed = false`) must
    // compute the real welded defect count rather than returning 0, so it never
    // replaces a raw mesh that has fewer welded defects (e.g. 3).
    let mut boxes = Mesh::new();
    push_box(&mut boxes, -30.0, -20.0, 0.0, 10.0, 0.0, 10.0);
    push_box(&mut boxes, -19.996, -10.0, 0.0, 10.0, 0.0, 10.0);

    let raw_mode = physical_cleanup_defects(&boxes, 0.001, true);
    assert!(raw_mode.strict_closed, "raw mode preserves strict_closed short-circuit");

    let cand_score = physical_cleanup_defects(&boxes, 0.001, false);
    assert!(cand_score.strict_closed && cand_score.exact == 0);
    assert!(
        cand_score.welded >= 4,
        "candidate scoring must compute real 10 µm welded defects (>= 4), got {}",
        cand_score.welded
    );
    let open_raw = PhysicalCleanupScore { strict_closed: false, exact: 3, welded: 3 };
    assert!(
        !should_adopt_physical_retry(open_raw, cand_score),
        "strictly closed candidate with >=4 welded defects must not replace raw with 3 welded defects"
    );
}

#[test]
fn issue_14833_reversed_face_raw_keeps_exact_zero_and_rejects_nonmanifold_candidate() {
    // Same two 4 µm-apart boxes in mm, with one quad reversed on box 1 so
    // directed `strict_closed_mesh` fails while every undirected edge still has
    // 2 uses (uninflated `exact == 0`, `welded >= 4`).
    let mut reversed_boxes = Mesh::new();
    push_box(&mut reversed_boxes, -30.0, -20.0, 0.0, 10.0, 0.0, 10.0);
    // Reverse the last two triangles (+X face of box 1) so directed pairing fails
    // while undirected multiplicity stays 2 on every edge.
    let len = reversed_boxes.indices.len();
    reversed_boxes.indices.swap(len - 5, len - 4);
    reversed_boxes.indices.swap(len - 2, len - 1);
    push_box(&mut reversed_boxes, -19.996, -10.0, 0.0, 10.0, 0.0, 10.0);

    let raw_score = physical_cleanup_defects(&reversed_boxes, 0.001, true);
    assert!(!raw_score.strict_closed, "reversed face fails directed strict_closed_mesh");
    assert_eq!(
        raw_score.exact, 0,
        "uninflated undirected exact defect count must stay 0 (not inflated to 1)"
    );
    assert!(raw_score.welded >= 4, "4 µm-apart faces produce >= 4 welded defects");

    // Two unit boxes sharing one nonmanifold edge (1,1,0)--(1,1,1): 1 exact
    // defect and 1 welded defect (`1 < raw_score.welded`, but `1 > raw_score.exact`).
    let mut shared_edge = Mesh::new();
    push_box(&mut shared_edge, 0.0, 1.0, 0.0, 1.0, 0.0, 1.0);
    push_box(&mut shared_edge, 1.0, 2.0, 1.0, 2.0, 0.0, 1.0);
    let cand_score = physical_cleanup_defects(&shared_edge, 1.0, false);
    assert!(!cand_score.strict_closed);
    assert_eq!(cand_score.exact, 1, "shared nonmanifold edge has 1 exact undirected defect");
    assert_eq!(cand_score.welded, 1, "shared nonmanifold edge has 1 welded undirected defect");
    assert!(
        !should_adopt_physical_retry(raw_score, cand_score),
        "nonmanifold candidate (exact=1) must be rejected against reversed-face raw (exact=0)"
    );
}

#[test]
fn issue_14833_exact_closed_two_boxes_4um_apart_never_trigger_retry() {
    // Two strictly closed boxes in mm whose facing walls are 4 µm apart in
    // physical metres (`0.004` mm at scale 0.001). Under 10 µm welding their
    // facing quads collapse together (>=4 welded defects), yet exact physical
    // closure is 0. Combining with a raw-closed needle prism + 45° wedge must
    // score raw once and never invoke retry_conformed.
    let mut m = needle_step_prism(100.0, 2500.0, 1);
    push_wedge(&mut m, -50.0, -40.0, 0.0);
    push_box(&mut m, -30.0, -20.0, 0.0, 10.0, 0.0, 10.0);
    push_box(&mut m, -19.996, -10.0, 0.0, 10.0, 0.0, 10.0);
    assert!(crate::exact_topology::strict_closed_mesh(&m));

    let mut phys = m.clone();
    crate::router::processing::scale_positions(&mut phys, 0.001);
    phys.clean_degenerate_watertight();
    assert!(
        crate::exact_topology::strict_closed_mesh(&phys),
        "premise: raw input survives physical cleanup strictly closed"
    );
    let raw_w10 = EdgeLedger::build(
        &phys.welded_by_position(1.0e-5),
        VertexKey::BitsZeroFolded,
        Degenerate::SkipEdge,
    )
    .undirected_defects();
    assert!(raw_w10 >= 4, "premise: 4 µm-apart faces produce >=4 welded defects, got {raw_w10}");

    let retry_entered = Arc::new(AtomicBool::new(false));
    let re = Arc::clone(&retry_entered);
    let (out, calls) = with_candidate_hooks(
        move || re.store(true, Ordering::Release),
        || ClippingProcessor::with_unit_scale(0.001).consolidate_operand(m.clone()),
    );
    assert!(calls >= 1, "premise: mesh must reach the raw_closed physical_cleanup_defects check");
    assert!(
        !retry_entered.load(Ordering::Acquire),
        "strictly closed physical raw mesh must not enter retry_conformed despite 10 µm grid collisions"
    );
    assert_eq!(calls, 1, "only raw should be scored when raw is exact-closed in physical metres");
    let mut out_phys = out;
    crate::router::processing::scale_positions(&mut out_phys, 0.001);
    out_phys.clean_degenerate_watertight();
    assert!(
        crate::exact_topology::strict_closed_mesh(&out_phys),
        "physical exact closure must be preserved"
    );
}

#[test]
fn issue_14833_cancellation_after_retry_skips_candidate_physical_scoring() {
    // Raw-closed needle prism + 45° wedge with a 12 µm sliver on -Z:
    // clean_degenerate_watertight drops the 12 µm sliver in metres (>0 exact
    // and >0 welded defects), while retry merges -Z cleanly to 0 physical defects.
    let mut raw = needle_step_prism(100.0, 2500.0, 1);
    push_wedge(&mut raw, -50.0, -40.0, 0.012);
    assert!(crate::exact_topology::strict_closed_mesh(&raw));

    // Control: uncancelled run scores raw + candidate (2 calls).
    let control_tok = Arc::new(AtomicBool::new(false));
    let fired = Arc::new(AtomicBool::new(false));
    let f1 = Arc::clone(&fired);
    let (mut out_ok, ctrl_calls) = crate::resource::with_cancellation(Some(control_tok), || {
        with_candidate_hooks(
            move || f1.store(true, Ordering::Release),
            || ClippingProcessor::with_unit_scale(0.001).consolidate_operand(raw.clone()),
        )
    });
    assert!(fired.load(Ordering::Acquire), "premise: control must reach post-retry hook");
    assert_eq!(ctrl_calls, 2, "premise: uncancelled control scores both raw and candidate");
    crate::router::processing::scale_positions(&mut out_ok, 0.001);
    out_ok.clean_degenerate_watertight();
    assert!(
        crate::exact_topology::strict_closed_mesh(&out_ok),
        "uncancelled control must adopt the physically closed retry"
    );

    // Cancelled right after retry_conformed returns Some: must skip scoring candidate (1 call).
    let cancel_tok = Arc::new(AtomicBool::new(false));
    let ct = Arc::clone(&cancel_tok);
    let (mut out_cancelled, cancel_calls) =
        crate::resource::with_cancellation(Some(Arc::clone(&cancel_tok)), || {
            with_candidate_hooks(
                move || ct.store(true, Ordering::Release),
                || ClippingProcessor::with_unit_scale(0.001).consolidate_operand(raw),
            )
        });
    assert!(cancel_tok.load(Ordering::Acquire), "post-retry hook must raise token");
    assert_eq!(
        cancel_calls, 1,
        "cancelled retry must skip physical_cleanup_defects on candidate (got {cancel_calls} calls)"
    );
    crate::router::processing::scale_positions(&mut out_cancelled, 0.001);
    out_cancelled.clean_degenerate_watertight();
    assert!(
        !crate::exact_topology::strict_closed_mesh(&out_cancelled),
        "cancelled run must retain raw without adopting candidate"
    );
}
