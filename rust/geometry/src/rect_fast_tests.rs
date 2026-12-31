// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::mesh_check::signed_volume;
use crate::router::voids::geom::mesh_signed_volume;

/// Closed axis-aligned box, 12 outward triangles.
fn box_mesh(min: [f64; 3], max: [f64; 3]) -> Mesh {
    let c = [
        [min[0], min[1], min[2]],
        [max[0], min[1], min[2]],
        [max[0], max[1], min[2]],
        [min[0], max[1], min[2]],
        [min[0], min[1], max[2]],
        [max[0], min[1], max[2]],
        [max[0], max[1], max[2]],
        [min[0], max[1], max[2]],
    ];
    let faces: [([usize; 4], [f32; 3]); 6] = [
        ([0, 3, 2, 1], [0.0, 0.0, -1.0]),
        ([4, 5, 6, 7], [0.0, 0.0, 1.0]),
        ([0, 1, 5, 4], [0.0, -1.0, 0.0]),
        ([2, 3, 7, 6], [0.0, 1.0, 0.0]),
        ([0, 4, 7, 3], [-1.0, 0.0, 0.0]),
        ([1, 2, 6, 5], [1.0, 0.0, 0.0]),
    ];
    let mut m = Mesh::new();
    for (idx, n) in faces {
        let b = (m.positions.len() / 3) as u32;
        for &i in &idx {
            m.positions.extend_from_slice(&[c[i][0] as f32, c[i][1] as f32, c[i][2] as f32]);
            m.normals.extend_from_slice(&n);
        }
        m.indices.extend_from_slice(&[b, b + 1, b + 2, b, b + 2, b + 3]);
    }
    m
}

/// DIRECTED exact-f32-bit edge audit (the production crack detector,
/// mesh_bridge::exact_open_edges): a watertight oriented surface has every
/// directed edge cancelled by its reverse — catches both cracks AND
/// inconsistent winding.
fn open_edges(m: &Mesh) -> usize {
    use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
    // `unbalanced` lists each open edge once; the directed audit counted it
    // in both directions.
    2 * EdgeLedger::build(m, VertexKey::Bits, Degenerate::SkipEdge).unbalanced().count()
}

fn degenerate(m: &Mesh) -> usize {
    let v = |i: u32| {
        let b = i as usize * 3;
        [m.positions[b], m.positions[b + 1], m.positions[b + 2]]
    };
    let mut n = 0;
    for t in m.indices.chunks_exact(3) {
        let (a, b, c) = (v(t[0]), v(t[1]), v(t[2]));
        let e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let cr = [
            e1[1] * e2[2] - e1[2] * e2[1],
            e1[2] * e2[0] - e1[0] * e2[2],
            e1[0] * e2[1] - e1[1] * e2[0],
        ];
        if cr[0] * cr[0] + cr[1] * cr[1] + cr[2] * cr[2] == 0.0 {
            n += 1;
        }
    }
    n
}

// 4m × 0.2m × 3m wall (thin along Y). Opening boxes poke through Y.
fn wall(base: [f64; 3]) -> Mesh {
    box_mesh(base, [base[0] + 4.0, base[1] + 0.2, base[2] + 3.0])
}
fn opening(base: [f64; 3], u0: f64, u1: f64, z0: f64, z1: f64) -> ([f64; 3], [f64; 3]) {
    (
        [base[0] + u0, base[1] - 0.1, base[2] + z0],
        [base[0] + u1, base[1] + 0.3, base[2] + z1],
    )
}

fn check_watertight(base: [f64; 3], openings: &[([f64; 3], [f64; 3])], label: &str) {
    let host = wall(base);
    let mut st = RectFastStats::default();
    let cut = subtract_rect_openings(&host, openings, &mut st)
        .unwrap_or_else(|| panic!("{label}: expected fast path to fire, deferred: {st:?}"));
    assert_eq!(open_edges(&cut), 0, "{label}: not watertight");
    assert_eq!(degenerate(&cut), 0, "{label}: degenerate triangles");
    // Removed volume ≈ Σ opening∩host volume.
    let removed = mesh_signed_volume(&host) - mesh_signed_volume(&cut);
    let mut expect = 0.0;
    let (hmn, hmx) = (base, [base[0] + 4.0, base[1] + 0.2, base[2] + 3.0]);
    for (omn, omx) in openings {
        let mut vv = 1.0;
        for k in 0..3 {
            vv *= (omx[k].min(hmx[k]) - omn[k].max(hmn[k])).max(0.0);
        }
        expect += vv;
    }
    // Volume tolerance scales with f32 ULP at the host's magnitude (a wall
    // 220 km from origin carries ~12 mm of inherent f32 error per coordinate
    // — true of ANY f32 mesh there, exact kernel included; the cut is still
    // watertight). Relative 2% OR absolute scale-aware, whichever is looser.
    let mag = base[0].abs().max(base[2].abs()).max(1.0);
    let vtol = (expect * 0.02).max(mag * 2f64.powi(-23) * 6.0);
    assert!(
        (removed - expect).abs() < vtol,
        "{label}: removed {removed} != expected {expect} (tol {vtol})"
    );
}

/// Flag semantics (pure core, no env mutation, safe under parallel tests):
/// `IFC_LITE_RECT_FAST=0` is the GLOBAL kill switch and also disables the
/// parametric path (even against an explicit `IFC_LITE_RECT_PARAM=1`);
/// `IFC_LITE_RECT_PARAM=0` disables only the parametric path; both unset
/// means the parametric path defaults ON.
#[test]
fn param_env_default_honours_global_kill_switch() {
    // Global kill switch thrown (IFC_LITE_RECT_FAST=0 => enabled() false).
    assert!(!param_env_default(false, None));
    assert!(!param_env_default(false, Some("1")));
    assert!(!param_env_default(false, Some("0")));
    // Parametric-only opt-out.
    assert!(!param_env_default(true, Some("0")));
    // Defaults ON; explicit "1" is also ON.
    assert!(param_env_default(true, None));
    assert!(param_env_default(true, Some("1")));
}

#[test]
fn single_opening_watertight_origin() {
    check_watertight([0.0, 0.0, 0.0], &[opening([0.0, 0.0, 0.0], 1.5, 2.5, 0.5, 2.0)], "single-origin");
}

#[test]
fn single_opening_watertight_building_scale() {
    check_watertight(
        [221_534.0, 98_210.0, 47_001.0],
        &[opening([221_534.0, 98_210.0, 47_001.0], 1.5, 2.5, 0.5, 2.0)],
        "single-building",
    );
}

#[test]
fn multi_opening_watertight() {
    let base = [10.0, 5.0, 2.0];
    let ops = [
        opening(base, 0.4, 1.2, 0.5, 2.4),
        opening(base, 1.6, 2.4, 0.5, 2.4),
        opening(base, 2.8, 3.6, 0.5, 1.0),
    ];
    check_watertight(base, &ops, "multi-3");
}

#[test]
fn defers_non_box_host() {
    // a tetrahedron-ish non-box host
    let mut host = Mesh::new();
    host.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
    host.normals = vec![0.0; 12];
    host.indices = vec![0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3];
    let mut st = RectFastStats::default();
    assert!(subtract_rect_openings(&host, &[opening([0.0, 0.0, 0.0], 1.5, 2.5, 0.5, 2.0)], &mut st).is_none());
    assert_eq!(st.defer_host_not_box, 1);
}

#[test]
fn defers_pathological_opening_count() {
    // A crafted host with hundreds of tiny openings makes build_cellular
    // O(N^3); the fast path must defer to the exact kernel, not hang.
    let host = box_mesh([0.0, 0.0, 0.0], [10.0, 3.0, 0.3]);
    let openings: Vec<([f64; 3], [f64; 3])> = (0..200)
        .map(|i| {
            let x = i as f64 * 0.04;
            ([x, 0.5, -0.1], [x + 0.02, 1.0, 0.4])
        })
        .collect();
    let mut st = RectFastStats::default();
    assert!(subtract_rect_openings(&host, &openings, &mut st).is_none());
    assert_eq!(st.defer_too_many_openings, 1);
}

#[test]
fn door_flush_to_floor_watertight() {
    // DOOR: full thickness, z from BELOW the floor up to 2.0 → touches the
    // wall's bottom edge (no sill reveal); the bottom face gets a hole. The
    // case the face-based v1 deferred (off_face); cellular cuts it watertight.
    let base = [0.0, 0.0, 0.0];
    let door = (
        [base[0] + 1.5, base[1] - 0.1, base[2] - 0.5],
        [base[0] + 2.5, base[1] + 0.3, base[2] + 2.0],
    );
    check_watertight(base, &[door], "door-flush-floor");
}

#[test]
fn edge_notch_watertight() {
    // opening that exceeds the wall's X extent → a notch flush with the right
    // edge (no right jamb). Was an off_face defer; cellular handles it.
    let base = [0.0, 0.0, 0.0];
    let notch = (
        [base[0] + 3.8, base[1] - 0.1, base[2] + 0.5],
        [base[0] + 4.5, base[1] + 0.3, base[2] + 2.0],
    );
    check_watertight(base, &[notch], "edge-notch");
}

#[test]
fn recess_cut_watertight() {
    // RECESS: does NOT span the full thickness (a niche/pocket). Was a
    // not_through defer; cellular cuts the pocket watertight.
    let base = [0.0, 0.0, 0.0];
    let recess = (
        [base[0] + 1.5, base[1] + 0.05, base[2] + 0.5],
        [base[0] + 2.5, base[1] + 0.15, base[2] + 2.0],
    );
    check_watertight(base, &[recess], "recess");
}

#[test]
fn opening_fully_outside_defers() {
    // genuine no-op: opening entirely outside the host → no overlap → defer.
    let base = [0.0, 0.0, 0.0];
    let outside = (
        [base[0] + 10.0, base[1] - 0.1, base[2] + 0.5],
        [base[0] + 11.0, base[1] + 0.3, base[2] + 2.0],
    );
    let mut st = RectFastStats::default();
    assert!(subtract_rect_openings(&wall(base), &[outside], &mut st).is_none());
}

#[test]
fn near_total_box_defers_until_the_strip_clears_the_kernel_band_14988() {
    let host = wall([0.0; 3]);
    for (gap, analytic) in [(31e-6, false), (100e-6, false), (126e-6, false), (9.0 * SNAP_GRID, true)] {
        let cutter = ([-1.0; 3], [4.0 - gap, 1.0, 4.0]);
        let mut stats = RectFastStats::default();
        let cut = subtract_rect_openings(&host, &[cutter], &mut stats);
        // The first three snap to 2, 7 and 8 cells. The ninth can stay analytic.
        assert_eq!(cut.is_some(), analytic, "gap {gap}");
    }
}

#[test]
fn defers_near_edge_at_building_scale() {
    // 8 µm reveal at ~220 km: below f32 ULP → must defer (the robustness gate)
    let base = [221_534.0, 98_210.0, 47_001.0];
    let tight = opening(base, 8e-6, 4.0 - 8e-6, 8e-6, 3.0 - 8e-6);
    let mut st = RectFastStats::default();
    assert!(
        subtract_rect_openings(&wall(base), &[tight], &mut st).is_none(),
        "near-edge at building scale must defer, not crack"
    );
}

#[test]
fn issue_7292_one_grid_flush_head_gap_defers() {
    // ISSUE_129 #58297: these captured local cap heights differ by exactly
    // one grid step. The fast path must not turn import scatter into a lid.
    let top = 2.1500091552734375;
    let opening_top = 2.149993896484375;
    assert_eq!(top - opening_top, SNAP_GRID);
    let host = box_mesh([-4.0, -0.125, -2.0], [4.0, 0.125, top]);
    let cut = ([-3.5, -1.0, 0.0], [-2.5, 1.0, opening_top]);
    let mut stats = RectFastStats::default();
    assert!(
        subtract_rect_openings(&host, &[cut], &mut stats).is_none(),
        "a one-grid flush-head gap must defer instead of emitting a ghost cap"
    );
    assert_eq!(stats.defer_near_edge, 1);
    assert_eq!(stats.fired, 0);
}

#[test]
fn issue_7292_next_larger_head_grid_interval_and_exact_flush_stay_eligible() {
    let top = 2.1500091552734375;
    let host = box_mesh([-4.0, -0.125, -2.0], [4.0, 0.125, top]);
    // Snapped coordinates advance in whole grid steps: two steps are the
    // next distinct interval above the refused one-step boundary. Exact
    // equality still deduplicates, rather than refusing a genuine notch.
    for gap in [0.0, 2.0 * SNAP_GRID] {
        let cut = ([-3.5, -1.0, 0.0], [-2.5, 1.0, top - gap]);
        let mut stats = RectFastStats::default();
        let result = subtract_rect_openings(&host, &[cut], &mut stats)
            .expect("exact flush and the next larger grid interval stay eligible");
        assert_eq!(stats.defer_near_edge, 0);
        assert_eq!(stats.fired, 1);
        assert_eq!(open_edges(&result), 0);
        assert_eq!(degenerate(&result), 0);
    }
}

#[test]
fn deterministic_output() {
    let base = [10.0, 5.0, 2.0];
    let ops = [opening(base, 1.5, 2.5, 0.5, 2.0)];
    let mut s1 = RectFastStats::default();
    let mut s2 = RectFastStats::default();
    let a = subtract_rect_openings(&wall(base), &ops, &mut s1).unwrap();
    let b = subtract_rect_openings(&wall(base), &ops, &mut s2).unwrap();
    assert_eq!(a.positions, b.positions);
    assert_eq!(a.indices, b.indices);
}

#[test]
fn redundant_whole_wall_opening_defers() {
    // #1167: a double-encoded void (#964) whose box CONTAINS the whole wall
    // — full width × full height, through the thickness. The exact kernel
    // treats this as a no-op (coplanar cutter → host unchanged), so the fast
    // path MUST defer; cutting it would erase the entire wall and leave the
    // window floating in a giant void.
    let base = [10.0, 5.0, 2.0];
    let whole = opening(base, 0.0, 4.0, 0.0, 3.0); // spans the full 4 m × 3 m face
    let mut st = RectFastStats::default();
    assert!(
        subtract_rect_openings(&wall(base), &[whole], &mut st).is_none(),
        "opening that contains the whole host must defer, not erase the wall"
    );
    assert_eq!(st.defer_off_face, 1);

    // A whole-wall opening MIXED with a genuine window still defers the host
    // (the redundant void poisons the batch → hand the whole element to the
    // exact path, which cuts the real window and no-ops the redundant one).
    let mut st_mix = RectFastStats::default();
    assert!(
        subtract_rect_openings(
            &wall(base),
            &[whole, opening(base, 0.5, 1.5, 0.4, 2.6)],
            &mut st_mix
        )
        .is_none(),
        "a redundant whole-wall opening must defer the whole host"
    );

    // Sanity: a genuine interior window (margin on every in-face axis) still
    // fires the fast path — the guard is not over-broad.
    let mut st_ok = RectFastStats::default();
    assert!(
        subtract_rect_openings(&wall(base), &[opening(base, 0.5, 3.5, 0.4, 2.6)], &mut st_ok)
            .is_some(),
        "an interior window must still fire the fast path"
    );
}

#[test]
fn an_opening_that_only_touches_the_host_is_still_a_no_op() {
    let base = [0.0; 3];
    let (window, mut beside) = (opening(base, 1.5, 2.5, 0.5, 2.0), opening(base, 0.2, 1.0, 0.5, 2.0));
    beside.0[1] = f64::from(0.2f32); // starts on the back face
    let mut st = RectFastStats::default();
    let cut = subtract_rect_openings(&wall(base), &[window, beside], &mut st).expect("fires");
    assert_eq!((st.fired, st.openings_cut), (1, 1));
    assert_eq!(open_edges(&cut), 0);
}

/// Off the wall's back face by one f32 step, or by 10 nm across a grid boundary.
/// Sent to the kernel, the first leaves a groove 30 um deep at 300 m.
#[test]
fn an_opening_on_the_host_face_up_to_rounding_is_still_a_no_op() {
    for at in [0.0f64, 300.0, 900.0] {
        let base = [at; 3];
        let straddling = 13_107.5 * SNAP_GRID;
        let host = box_mesh(base, [at + 4.0, at + if at == 0.0 { straddling } else { 0.2 }, at + 3.0]);
        let back = host.bounds().1.y;
        let mut beside = opening(base, 0.2, 1.0, 0.5, 2.0);
        beside.0[1] = if at == 0.0 { straddling - 1e-8 } else { f64::from(back.next_down()) };
        let window = opening(base, 1.5, 2.5, 0.5, 2.0);
        let mut st = RectFastStats::default();
        let cut = subtract_rect_openings(&host, &[window, beside], &mut st).expect("fires");
        assert_eq!((st.fired, st.openings_cut), (1, 1), "at {at}");
        assert_eq!(open_edges(&cut), 0, "at {at}");
        let alone = subtract_rect_openings(&host, &[window], &mut st).expect("fires");
        assert_eq!(cut.positions, alone.positions, "at {at}");
    }
}

/// Turned into the wall's frame, the coordinates are small but the noise is that of
/// the world: 10 um at 60 m. Only an opening that enters from a face can be noise.
#[test]
fn an_opening_on_the_host_face_up_to_world_rounding_is_a_no_op() {
    let base = [0.0; 3];
    let (window, mut beside) = (opening(base, 1.5, 2.5, 0.5, 2.0), opening(base, 0.2, 1.0, 0.5, 2.0));
    beside.0[1] = f64::from(0.2f32) - 1e-5;
    let slot = opening(base, 3.0, 3.0 + 1e-5, 0.5, 2.0);
    let fires = |other, rounding| {
        let mut st = RectFastStats::default();
        subtract_rect_openings_from_world(&wall(base), &wall(base), &[window, other], rounding, &mut st);
        assert_eq!(st.openings_cut, st.fired);
        st.fired == 1
    };
    assert!(fires(beside, 3e-5));
    assert!(!fires(beside, 0.0));
    assert!(!fires(slot, 3e-5));
}

/// A face wound the wrong way round, whole or one triangle of it, is still there.
#[test]
fn a_box_with_a_reversed_face_is_a_box() {
    let base = [0.0; 3];
    let window = opening(base, 1.5, 2.5, 0.5, 2.0);
    let cut = |host: &Mesh| {
        subtract_rect_openings(host, &[window], &mut RectFastStats::default()).expect("fires").positions
    };
    let whole = cut(&wall(base));
    for t in 0..12 {
        let mut one = wall(base);
        one.indices.swap(t * 3 + 1, t * 3 + 2);
        assert_eq!(cut(&one), whole, "triangle {t}");
        one.indices.swap((t ^ 1) * 3 + 1, (t ^ 1) * 3 + 2);
        assert_eq!(cut(&one), whole, "the face of triangle {t}");
    }
}

/// The front face in two parts: 31 um apart, a seam within the tolerance of the
/// closure check, and 1 mm apart, a hole. The cut is made on the whole box.
#[test]
fn a_gap_in_a_face_is_shut() {
    let base = [0.0; 3];
    let window = opening(base, 1.5, 2.5, 0.5, 2.0);
    for gap in [31e-6, 1e-3] {
        let mut st = RectFastStats::default();
        let cut = subtract_rect_openings(&wall_in_two_parts(gap), &[window], &mut st).expect("fires");
        assert_eq!(open_edges(&cut), 0, "gap {gap}");
    }
}

/// [`wall`] with a front face that leaves out `x = 2.0 .. 2.0 + gap`.
fn wall_in_two_parts(gap: f64) -> Mesh {
    let mut host = wall([0.0; 3]);
    // The front is the third face, corners 8..12 and triangles 4 and 5.
    host.indices.drain(12..18);
    for (x0, x1) in [(0.0, 2.0), (2.0 + gap, 4.0)] {
        let b = (host.positions.len() / 3) as u32;
        for (x, z) in [(x0, 0.0), (x1, 0.0), (x1, 3.0), (x0, 3.0)] {
            host.positions.extend([x as f32, 0.0, z]);
            host.normals.extend([0.0, -1.0, 0.0]);
        }
        host.indices.extend([b, b + 1, b + 2, b, b + 2, b + 3]);
    }
    host
}

/// The front face has one more corner, half way along its top edge. The top face does
/// not, so three edges have no partner, but the wall is whole.
#[test]
fn a_host_with_an_edge_split_on_one_side_only_is_a_box() {
    for at in [0.0f64, 300.0] {
        let base = [at; 3];
        let mut host = wall(base);
        let split = (host.positions.len() / 3) as u32;
        host.positions.extend([at + 2.0, at, at + 3.0].map(|c| c as f32));
        host.normals.extend([0.0, -1.0, 0.0]);
        // The front is the third face: corners 8..12, the top edge from 10 to 11.
        assert_eq!(host.indices[15..18], [8, 10, 11]);
        host.indices.splice(15..18, [8, 10, split, 8, split, 11]);
        assert_eq!(open_edges(&host), 2 * 3, "at {at}");
        let window = opening(base, 1.5, 2.5, 0.5, 2.0);
        let mut st = RectFastStats::default();
        let cut = subtract_rect_openings(&host, &[window], &mut st).expect("fires");
        assert_eq!((st.fired, st.defer_host_not_box), (1, 0), "at {at}");
        assert_eq!((open_edges(&cut), degenerate(&cut)), (0, 0), "at {at}");
        let whole = subtract_rect_openings(&wall(base), &[window], &mut st).expect("fires");
        assert_eq!(cut.positions, whole.positions, "at {at}");
    }
}

/// A box that lacks a triangle is cut as the whole box, if it has twelve or more left
/// or is a plain one with eleven. Fewer, or one listed twice, are not a box.
#[test]
fn a_box_without_one_triangle_is_cut_as_the_whole_box() {
    let base = [0.0; 3];
    let whole = wall(base);
    let window = opening(base, 1.5, 2.5, 0.5, 2.0);
    let expected = subtract_rect_openings(&whole, &[window], &mut RectFastStats::default()).expect("fires");
    let fires = |host: &Mesh| {
        let mut st = RectFastStats::default();
        let cut = subtract_rect_openings(host, &[window], &mut st);
        assert_eq!(st.defer_host_not_box, u64::from(cut.is_none()));
        cut.inspect(|cut| assert_eq!(cut.positions, expected.positions)).is_some()
    };
    for lost in 0..12 {
        let mut eleven = whole.clone();
        eleven.indices.drain(lost * 3..lost * 3 + 3);
        assert!(fires(&eleven), "triangle {lost} missing");
        for second in 0..11 {
            let mut ten = eleven.clone();
            ten.indices.drain(second * 3..second * 3 + 3);
            assert!(!fires(&ten), "triangle {lost} missing, then {second}");
            let mut finer = eleven.clone();
            split_in_three(&mut finer, second);
            assert!(fires(&finer), "triangle {lost} missing, {second} in three parts");
        }
        for twice in (0..12).filter(|&t| t != lost) {
            // Twelve triangles on all six faces, one of them listed twice.
            let mut open = whole.clone();
            let copy: [u32; 3] = std::array::from_fn(|k| whole.indices[twice * 3 + k]);
            open.indices[lost * 3..lost * 3 + 3].copy_from_slice(&copy);
            assert!(!fires(&open), "triangle {lost} missing, {twice} twice");
        }
    }
    let mut doubled = whole.clone();
    doubled.indices.extend_from_within(..);
    assert!(!fires(&doubled), "every triangle twice");
    // Still boxes: wound inwards, or a corner off by less than the plane tolerance.
    let mut inward = whole.clone();
    inward.indices.chunks_exact_mut(3).for_each(|t| t.swap(1, 2));
    assert!(fires(&inward));
    let mut one_inward = whole.clone();
    one_inward.indices.swap(1, 2);
    one_inward.indices.drain(33..);
    assert!(fires(&one_inward), "and one missing");
    let mut off = whole.clone();
    off.positions[0] += 5e-5;
    assert!(fires(&off));
}

/// A box of eleven triangles is taken only if one triangle is missing on one face. These
/// lack one on each of three faces, which leaves three edges open at a corner and five or
/// more elsewhere, or most of a single face, which leaves five or seven open in one plane.
#[test]
fn a_box_of_eleven_triangles_with_another_hole_defers() {
    let base = [0.0; 3];
    let window = opening(base, 1.5, 2.5, 0.5, 2.0);
    let open_after = |mut host: Mesh, lost: [usize; 3]| {
        for t in lost.into_iter().rev() {
            host.indices.drain(t * 3..t * 3 + 3);
        }
        host
    };
    let refused = |host: &Mesh, what: &str| {
        assert_eq!(host.triangle_count(), 11, "{what}");
        assert!(signed_volume(host) / 2.4 > 0.7, "{what}: not refused for its volume");
        assert!(subtract_rect_openings(host, &[window], &mut RectFastStats::default()).is_none(), "{what}");
        EdgeLedger::build(host, VertexKey::GridDiv(1e-4), Degenerate::SkipTriangle).unbalanced().count()
    };
    let mut at_a_corner = 0;
    for lost in (0..12).flat_map(|c| (0..c).flat_map(move |b| (0..b).map(move |a| [a, b, c]))) {
        if lost[0] / 2 == lost[1] / 2 || lost[1] / 2 == lost[2] / 2 {
            continue; // two on one face
        }
        let mut host = open_after(wall(base), lost);
        split_in_three(&mut host, 0);
        at_a_corner += usize::from(refused(&host, &format!("without {lost:?}")) == 3);
    }
    assert_eq!(at_a_corner, 1);
    // The first face in four triangles, 0, 1, 12 and 13, of which one of the small ones stays.
    for (lost, open) in [([0, 1, 12], 7), ([0, 1, 13], 5), ([1, 12, 13], 5)] {
        let mut host = wall(base);
        split_in_three(&mut host, 0);
        assert_eq!(refused(&open_after(host, lost), &format!("one face without {lost:?}")), open);
    }
}

/// A surface with holes is the box only while it keeps more than half the volume. Each
/// face carries a sixth of it, and all of them shrink here.
#[test]
fn a_box_with_less_than_half_its_surface_volume_defers() {
    let base = [0.0; 3];
    let window = opening(base, 1.5, 2.5, 0.5, 2.0);
    for (share, taken) in [(0.8f32, true), (0.6, true), (0.4, false), (0.2, false)] {
        let mut host = wall(base);
        for face in host.positions.chunks_exact_mut(12) {
            let across = (0..3).find(|&k| (1..4).any(|v| face[v * 3 + k] != face[k])).expect("a face");
            (0..4).for_each(|v| face[v * 3 + across] *= share);
        }
        let volume = signed_volume(&host) / 2.4;
        assert!((volume - f64::from(share)).abs() < 1e-3, "{volume}, not {share}");
        let cut = subtract_rect_openings(&host, &[window], &mut RectFastStats::default());
        assert_eq!(cut.is_some(), taken, "{share} of the volume");
    }
}

/// Put a corner in the middle of triangle `t`.
fn split_in_three(mesh: &mut Mesh, t: usize) {
    let [a, b, c]: [u32; 3] = std::array::from_fn(|k| mesh.indices[t * 3 + k]);
    let middle = (mesh.positions.len() / 3) as u32;
    for k in 0..3 {
        let sum: f32 = [a, b, c].iter().map(|&i| mesh.positions[i as usize * 3 + k]).sum();
        mesh.positions.push(sum / 3.0);
        mesh.normals.push(mesh.normals[a as usize * 3 + k]);
    }
    mesh.indices[t * 3 + 2] = middle;
    mesh.indices.extend([b, c, middle, c, a, middle]);
}

#[test]
fn an_opening_bound_that_is_not_a_number_defers() {
    let base = [0.0; 3];
    for bound in 0..6 {
        let mut window = opening(base, 1.5, 2.5, 0.5, 2.0);
        if bound < 3 { window.0[bound] = f64::NAN } else { window.1[bound - 3] = f64::NAN }
        let mut st = RectFastStats::default();
        assert!(subtract_rect_openings(&wall(base), &[window], &mut st).is_none(), "bound {bound}");
        assert_eq!((st.fired, st.defer_near_edge), (0, 1));
    }
    // An infinite bound is a box without end, clamped to the host.
    let mut window = opening(base, 1.5, 2.5, 0.5, 2.0);
    window.1[0] = f64::INFINITY;
    let cut = subtract_rect_openings(&wall(base), &[window], &mut RectFastStats::default()).unwrap();
    assert_eq!(open_edges(&cut), 0);
}

#[test]
fn through_openings_remove_their_union_once_13373() {
    let host = box_mesh([0., 0., 0.], [4., 1., 3.]);
    // Two 2 x 1 openings overlap by one square metre on the front face.
    let openings = [
        ([0.5, -1., 1.], [2.5, 2., 2.]),
        ([1.5, -1., 1.], [3.5, 2., 2.]),
    ];
    let mut stats = RectFastStats::default();
    let cut = subtract_rect_openings(&host, &openings, &mut stats).expect("axis-aligned cuts");
    assert_eq!(open_edges(&cut), 0);
    assert_eq!(degenerate(&cut), 0);
    assert!((mesh_signed_volume(&cut) - 9.0).abs() < 1e-6);
}
