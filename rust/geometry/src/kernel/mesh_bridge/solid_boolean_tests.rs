// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::kernel::arrangement::box_mesh;
use crate::kernel::signed_volume::signed_volume_of;

fn assert_volume(tris: &[Tri], want: f64) {
    let got = signed_volume_of(tris);
    assert!((got - want).abs() < 1e-9, "volume {got}, expected {want}");
}

#[test]
fn unites_overlapping_boxes() {
    let a = box_mesh([0.0; 3], [2.0; 3]);
    let b = box_mesh([1.0; 3], [3.0; 3]);
    assert_volume(&union_solids(&[a, b]).expect("conforms"), 15.0);
}

#[test]
fn subtracts_a_through_hole() {
    let plate = box_mesh([0.0; 3], [4.0, 4.0, 1.0]);
    let hole = box_mesh([1.0, 1.0, -1.0], [2.0, 2.0, 2.0]);
    assert_volume(&subtract_solids(&plate, &[hole]).expect("conforms"), 15.0);
}

/// Nothing left is a result, not a failure.
#[test]
fn an_engulfed_host_leaves_nothing() {
    let host = box_mesh([0.0; 3], [1.0; 3]);
    let cutter = box_mesh([-1.0; 3], [2.0; 3]);
    assert_eq!(subtract_solids(&host, &[cutter]), Ok(Vec::new()));
}

/// f32 steps by 2^-14 here, so a `Mesh` operand would move this cut.
#[test]
fn keeps_a_coordinate_f32_cannot_hold() {
    let thin = 1.0 / 65536.0;
    let host = box_mesh([1000.0, 0.0, 0.0], [1000.0625 + 64.0 * thin, 1.0, 1.0]);
    let x = 1000.0625 + 33.0 * thin;
    let cutter = box_mesh([x, -1.0, -1.0], [1001.0, 2.0, 2.0]);
    let out = subtract_solids(&host, &[cutter]).expect("conforms");
    let max = out.iter().flatten().map(|p| p[0]).fold(f64::MIN, f64::max);
    assert_eq!(max, x);
    assert_ne!(f64::from(x as f32), x);
}

#[test]
fn an_inward_operand_is_turned() {
    let mut b = box_mesh([1.0; 3], [3.0; 3]);
    for t in &mut b {
        t.swap(1, 2);
    }
    let a = box_mesh([0.0; 3], [2.0; 3]);
    assert_volume(&union_solids(&[a, b]).expect("conforms"), 15.0);
}

#[test]
fn a_coordinate_out_of_range_is_refused() {
    let a = box_mesh([0.0; 3], [1.0; 3]);
    for far in [1e300, f64::INFINITY, f64::NAN] {
        let b = box_mesh([0.0; 3], [far, 1.0, 1.0]);
        assert_eq!(
            subtract_solids(&a, std::slice::from_ref(&b)),
            Err(SolidBooleanFailure::Nonconforming)
        );
        assert_eq!(
            union_solids(&[a.clone(), b]),
            Err(SolidBooleanFailure::Nonconforming)
        );
    }
}

/// A stopped call says so. It is neither an empty result nor a refusal.
#[test]
fn a_spent_budget_is_told_apart() {
    let a = box_mesh([0.0; 3], [2.0; 3]);
    let b = box_mesh([1.0; 3], [3.0; 3]);
    let _element = budget::enter_element();
    for _ in 0..budget::element_cap().expect("the default element cap is bounded") {
        budget::note_escalation();
    }
    let stopped = Err(SolidBooleanFailure::BudgetTripped);
    assert_eq!(subtract_solids(&a, std::slice::from_ref(&b)), stopped);
    assert_eq!(union_solids(&[a, b]), stopped);
}

/// Cutters that overlap each other become one before the cut, and one that meets none stays by
/// itself.
#[test]
fn cutters_may_overlap() {
    let plate = box_mesh([0.0; 3], [8.0, 4.0, 1.0]);
    let cutters = [
        box_mesh([1.0, 1.0, -1.0], [2.0, 2.0, 2.0]),
        box_mesh([6.0, 1.0, -1.0], [7.0, 2.0, 2.0]),
        box_mesh([1.5, 1.5, -1.0], [2.5, 2.5, 2.0]),
    ];
    let out = subtract_solids(&plate, &cutters).expect("conforms");
    assert_volume(&out, 32.0 - 1.0 - 1.75);
}

/// The gap is wider than the near band and narrower than the step that asks which side of a face
/// is inside another solid, 160 units out. United together, both blocks would lose the face there.
#[test]
fn blocks_past_the_near_band_keep_their_faces() {
    let gap = 16.0 / 65_536.0;
    let a = box_mesh([0.0, 0.0, 144.0], [16.0, 16.0, 160.0]);
    let b = box_mesh([0.0, 0.0, 160.0 + gap], [16.0, 16.0, 176.0]);
    let whole: Vec<Tri> = a.iter().chain(&b).copied().collect();
    assert_eq!(union_solids(&[a, b]), Ok(whole));
}

#[test]
fn groups_follow_the_boxes() {
    let at = |x: f64| box_mesh([x, 0.0, 0.0], [x + 1.0, 1.0, 1.0]);
    // The third joins the first and the last; the second stands alone.
    let solids = [at(0.0), at(9.0), at(1.0), at(1.5)];
    let found = groups(
        solids.to_vec(),
        1.0,
        NearBand::default(),
        &mut Pairs::default(),
    )
    .expect("four boxes are few");
    let [zero, nine, one, half] = solids;
    assert_eq!(found, [vec![zero, one, half], vec![nine]]);
}

/// A box whose face has a point just off one edge, and the thin triangle between the two.
fn box_with_a_thin_triangle(height: f64) -> (Vec<Tri>, Tri) {
    let mut tris = box_mesh([0.0; 3], [1.0; 3]);
    let (a, b, c) = ([0.0; 3], [1.0, 0.0, 0.0], [1.0, 0.0, 1.0]);
    let at = tris.iter().position(|t| *t == [a, b, c]).expect("a face");
    tris.swap_remove(at);
    let near = [0.5, 0.0, height];
    tris.extend([[b, c, near], [c, a, near]]);
    (tris, [a, b, near])
}

#[test]
fn a_thin_gap_is_closed() {
    let (mut tris, thin) = box_with_a_thin_triangle(3.0 / 65_536.0);
    assert_eq!(open_edges(&tris).len(), 3);
    let closed = close_thin_gaps(tris.clone(), &mut Pairs::default()).expect("few pairs");
    assert!(open_edges(&closed).is_empty());
    assert_eq!(closed.len(), 14);
    assert_volume(&closed, 1.0);
    // One that is there twice goes.
    tris.extend([thin, thin]);
    let closed = close_thin_gaps(tris, &mut Pairs::default()).expect("few pairs");
    assert!(open_edges(&closed).is_empty());
    assert_eq!(closed.len(), 14);
}

#[test]
fn a_wide_gap_stays_open() {
    let (tris, _) = box_with_a_thin_triangle(64.0 / 65_536.0);
    let same = close_thin_gaps(tris.clone(), &mut Pairs::default()).expect("few pairs");
    assert_eq!(same, tris);
}

/// Two gaps that meet in one point.
#[test]
fn gaps_that_touch_are_closed_one_by_one() {
    let (mut tris, _) = box_with_a_thin_triangle(3.0 / 65_536.0);
    let (a, up, c) = ([0.0; 3], [0.0, 0.0, 1.0], [0.0, 1.0, 1.0]);
    let at = tris.iter().position(|t| *t == [a, up, c]).expect("a face");
    tris.swap_remove(at);
    let near = [0.0, 3.0 / 65_536.0, 0.5];
    tris.extend([[up, c, near], [c, a, near]]);
    assert_eq!(open_edges(&tris).len(), 5);
    let closed = close_thin_gaps(tris, &mut Pairs::default()).expect("few pairs");
    assert!(open_edges(&closed).is_empty());
    assert_eq!(closed.len(), 16);
    assert_volume(&closed, 1.0);
}

/// One count for the whole call.
#[test]
fn too_many_pairs_stop_the_call() {
    let mut pairs = Pairs::default();
    assert_eq!(pairs.add(PAIR_LIMIT / 2, 1), Ok(()));
    assert_eq!(pairs.add(PAIR_LIMIT / 4, 2), Ok(()));
    let stopped = Err(SolidBooleanFailure::BudgetTripped);
    assert_eq!(pairs.add(1, 1), stopped);
    assert_eq!(Pairs::default().add(usize::MAX, 2), stopped);
}
