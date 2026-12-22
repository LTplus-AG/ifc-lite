// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `difference` and `union` through [`IfcLiteKernel`]: placed, turned and round operands, faces
//! that nearly meet, operands without volume, and every way a call can end.

#[cfg(target_arch = "wasm32")]
use wasm_bindgen_test::wasm_bindgen_test as test;

mod solids;
mod vessel;

use ifc_lite_geometry::kernel::budget;
use ifc_lite_ifcx_kernel::IfcLiteKernel;
use ifcx_param::kernel::{Kernel, KernelFailure, Mesh};
use solids::{assert_closed, block, cylinder, ngon_area, turned, volume};

fn difference(first: &Mesh, others: &[Mesh]) -> Mesh {
    let out = IfcLiteKernel.difference(first, others).expect("cuts");
    assert_closed(&out);
    out
}

fn union(operands: &[Mesh]) -> Mesh {
    let out = IfcLiteKernel.union(operands).expect("unites");
    assert_closed(&out);
    out
}

fn assert_volume(mesh: &Mesh, want: f64, within: f64) {
    let got = volume(mesh);
    assert!(
        (got - want).abs() <= within,
        "volume {got}, expected {want}"
    );
}

/// Each corner of the plate and of the hole comes back digit for digit once bake has rounded it.
/// None of the hole's is on the kernel's grid.
#[test]
fn a_hole_keeps_its_micrometres() {
    let plate = block([0.0; 3], [0.6, 0.45, 0.16]);
    let hole = block([0.123457, 0.2, -0.001], [0.323459, 0.25, 0.161]);
    let out = difference(&plate, &[hole]);
    let baked: Vec<_> = out
        .points
        .iter()
        .map(|p| p.map(|v| (v * 1e6 + 0.5).floor() / 1e6))
        .collect();
    for z in [0.0, 0.16] {
        for corner in [[0.0, 0.0], [0.6, 0.45], [0.123457, 0.2], [0.323459, 0.25]] {
            let corner = [corner[0], corner[1], z];
            assert!(baked.contains(&corner), "{corner:?} is not in {baked:?}");
        }
    }
    let hole = (0.323459 - 0.123457) * 0.05 * 0.16;
    assert_volume(&out, 0.6 * 0.45 * 0.16 - hole, 1e-6);
}

/// Cutters that overlap each other are taken away once.
#[test]
fn overlapping_cutters_cut_once() {
    let plate = block([0.0; 3], [1.0, 1.0, 0.1]);
    let cutters = [
        block([0.2, 0.2, -1.0], [0.4, 0.4, 1.0]),
        block([0.3, 0.3, -1.0], [0.5, 0.5, 1.0]),
        block([0.7, 0.7, -1.0], [0.8, 0.8, 1.0]),
    ];
    let taken = 0.04 + 0.04 - 0.01 + 0.01;
    assert_volume(&difference(&plate, &cutters), (1.0 - taken) * 0.1, 1e-6);
}

/// A bar turned about two axes through a block turned about a third: the part they share comes
/// out the same from `union` and from `difference`.
#[test]
fn turned_operands() {
    let a = turned(&block([-0.5; 3], [0.5; 3]), [0.1, 0.0, 0.37]);
    let b = turned(
        &block([-0.1, -0.1, -2.0], [0.1, 0.1, 2.0]),
        [0.61, 0.43, 0.0],
    );
    let (whole, bar) = (volume(&a), volume(&b));
    let left = volume(&difference(&a, std::slice::from_ref(&b)));
    let both = volume(&union(&[a, b]));
    let shared = whole - left;
    assert!(shared > 0.04, "the bar goes through: {shared}");
    assert!((whole + bar - shared - both).abs() < 1e-5, "{both}");
}

/// Round operands have the 32 points of ifcx-param's circles.
#[test]
fn round_operands() {
    let disc = cylinder([0.0; 3], 0.1, 0.02);
    let bore = cylinder([0.0, 0.0, -0.001], 0.044, 0.022);
    let ring = difference(&disc, &[bore]);
    assert_volume(&ring, (ngon_area(0.1) - ngon_area(0.044)) * 0.02, 1e-7);

    // One pipe through another at a right angle.
    let up = cylinder([0.0, 0.0, -0.5], 0.05, 1.0);
    let across = turned(&up, [std::f64::consts::FRAC_PI_2, 0.0, 0.0]);
    let single = volume(&up);
    let cross = volume(&union(&[up, across]));
    // The Steinmetz solid of two circles is 16/3 r^3; two 32-gons share a little less.
    let shared = 2.0 * single - cross;
    let steinmetz = 16.0 / 3.0 * 0.05_f64.powi(3);
    assert!(shared < steinmetz && shared > 0.97 * steinmetz, "{shared}");
}

/// A cutter that ends a hair short of a face, on it, or past it leaves what its size says, less a
/// skin of 8 micrometres at most over the 0.25 m2 of the hole. It never tears the plate or takes
/// it away.
#[test]
fn faces_that_nearly_meet() {
    // The skin, and half a kernel step on each side of the plate.
    let within = 0.25 * 8e-6 + 2.0 * 0.5e-6;
    let plate = block([0.0; 3], [1.0, 1.0, 0.1]);
    for off in [-1e-3, -1e-5, -1e-6, -1e-9, 0.0, 1e-9, 1e-6, 1e-5, 1e-3] {
        let hole = block([0.25, 0.25, 0.05], [0.75, 0.75, 0.1 + off]);
        let out = difference(&plate, &[hole]);
        assert_volume(&out, 0.1 - 0.25 * (0.05 + off.min(0.0)), within);
    }
    // The same with both turned, where no coordinate is round.
    let turn = |m: &Mesh| turned(m, [0.3, 0.2, 0.1]);
    for off in [-1e-3, -1e-9, 0.0, 1e-9, 1e-3] {
        let hole = block([0.25, 0.25, 0.05], [0.75, 0.75, 0.1 + off]);
        let out = difference(&turn(&plate), &[turn(&hole)]);
        assert_volume(&out, 0.1 - 0.25 * (0.05 + off.min(0.0)), within);
    }
}

/// Two blocks that share a whole face become one, and two that share an edge or nothing stay
/// whole.
#[test]
fn operands_that_touch() {
    let one = block([0.0; 3], [1.0; 3]);
    for other in [[1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [3.0, 0.0, 0.0]] {
        let other = block(other, other.map(|v| v + 1.0));
        assert_volume(&union(&[one.clone(), other]), 2.0, 1e-6);
    }
}

/// Two blocks 15 micrometres apart, 10 m off the origin and then 10 m high: both keep the faces
/// they turn to each other.
#[test]
fn blocks_a_hair_apart_stay_whole() {
    for (foot, top) in [(9.0, 11.0), (0.0, 20.0)] {
        let low = block([0.0, 0.0, foot], [1.0, 1.0, 10.0]);
        let high = block([0.0, 0.0, 10.000015], [1.0, 1.0, top]);
        let out = union(&[low, high]);
        assert_eq!(out.points.len(), 16);
        assert_volume(&out, top - foot - 15e-6, 5e-6 * (top - foot));
    }
}

/// The result of one boolean is the operand of the next.
#[test]
fn a_result_is_an_operand() {
    let bar = turned(&block([-0.1, -0.1, -2.0], [0.1, 0.1, 2.0]), [0.6, 0.4, 0.0]);
    let bored = difference(&cylinder([0.0, 0.0, -0.5], 0.5, 1.0), &[bar]);
    let slot = block([-1.0, 0.2, -1.0], [1.0, 0.3, 1.0]);
    let slotted = difference(&bored, std::slice::from_ref(&slot));
    let whole = union(&[slotted.clone(), slot.clone()]);
    let outside = volume(&difference(&slot, std::slice::from_ref(&bored)));
    let want = volume(&slotted) + volume(&slot);
    assert_volume(&whole, want, 3e-5);
    assert_volume(&whole, volume(&bored) + outside, 3e-5);
}

/// Two drills that cross in a block at many angles and offsets. Where they are united and snapped
/// again before the cut, a thin triangle can fall flat; no result may come out open for it.
#[test]
fn crossing_drills_are_never_refused() {
    let host = block([-0.5; 3], [0.5; 3]);
    let drill = cylinder([0.0, 0.0, -1.0], 0.05, 2.0);
    // Evenly spread over 0 to 1, differently for each `step`.
    let spread = |k: u32, step: f64| (f64::from(k) * step).fract();
    let mut refused = Vec::new();
    let drills = if cfg!(debug_assertions) { 24 } else { 400 };
    for k in 0..drills {
        let of = |step: f64| spread(k + 1, step);
        let first = turned(&drill, [of(0.618_034), of(0.754_878), 0.0]);
        let mut second = turned(&drill, [of(0.569_84) - 1.2, of(0.819_173), of(0.671_044)]);
        for p in &mut second.points {
            p[0] += 0.12 * (of(0.549_7) - 0.5);
        }
        match IfcLiteKernel.difference(&host, &[first, second]) {
            Ok(out) => assert_closed(&out),
            Err(why) => refused.push((k, why)),
        }
    }
    assert!(
        refused.is_empty(),
        "{} of {drills}: {refused:?}",
        refused.len()
    );
}

/// Placing can bring points together: the triangles there have no area, and the solid is closed.
#[test]
fn an_operand_with_triangles_without_area() {
    let mut hole = block([0.25, 0.25, -1.0], [0.75, 0.75, 1.0]);
    let [a, b, c] = hole.triangles[0];
    let again = hole.points.len() as u32;
    hole.points.push(hole.points[a as usize]);
    // A sliver between point `a` and its copy, on the edge to `b`.
    hole.triangles[0] = [again, b, c];
    hole.triangles.extend([[a, b, again], [a, again, c]]);
    let plate = block([0.0; 3], [1.0, 1.0, 0.1]);
    assert_volume(&difference(&plate, &[hole]), 0.075, 1e-6);
}

/// A plate pressed flat encloses nothing: it cuts nothing and adds nothing.
#[test]
fn an_operand_without_volume() {
    let cube = block([0.0; 3], [1.0; 3]);
    let flat = block([0.25, 0.25, 0.5], [0.75, 0.75, 0.5]);
    assert_volume(&difference(&cube, std::slice::from_ref(&flat)), 1.0, 1e-5);
    assert_volume(&union(&[cube, flat]), 1.0, 1e-5);
}

#[test]
fn a_difference_can_leave_nothing() {
    let cube = block([0.0; 3], [1.0; 3]);
    let around = block([-1.0; 3], [2.0; 3]);
    let nothing = IfcLiteKernel.difference(&cube, &[around]);
    assert_eq!(nothing, Ok(Mesh::default()));
    let itself = IfcLiteKernel.difference(&cube, std::slice::from_ref(&cube));
    assert_eq!(itself, Ok(Mesh::default()));
}

/// 50 km out, where the kernel would read a face as flat within 12 mm if it worked from the
/// origin.
#[test]
fn operands_far_out() {
    let at = |[x, y, z]: [f64; 3]| [x + 50_000.0, y - 50_000.0, z];
    let plate = block(at([0.0; 3]), at([1.0, 1.0, 0.1]));
    let hole = block(at([0.25, 0.25, -1.0]), at([0.75, 0.75, 1.0]));
    assert_volume(&difference(&plate, &[hole]), 0.075, 1e-5);
}

#[test]
fn the_same_operands_give_the_same_mesh() {
    let a = turned(&cylinder([0.0; 3], 0.1, 0.4), [0.2, 0.3, 0.4]);
    let b = turned(&block([-0.05; 3], [0.3; 3]), [0.5, 0.1, 0.9]);
    let first = IfcLiteKernel.union(&[a.clone(), b.clone()]);
    assert!(first.is_ok());
    assert_eq!(first, IfcLiteKernel.union(&[a, b]));
}

/// A spent work budget leaves the instance pending; it is never a rejection.
#[test]
fn a_spent_budget_is_pending() {
    let a = block([0.0; 3], [1.0; 3]);
    let b = block([0.5; 3], [1.5; 3]);
    let _element = budget::enter_element();
    for _ in 0..budget::element_cap().expect("the default element cap is bounded") {
        budget::note_escalation();
    }
    let of = [a.clone(), b.clone()];
    assert_eq!(IfcLiteKernel.union(&of), Err(KernelFailure::Pending));
    let cut = IfcLiteKernel.difference(&a, std::slice::from_ref(&b));
    assert_eq!(cut, Err(KernelFailure::Pending));
}

#[test]
fn an_operand_out_of_range_is_rejected() {
    let a = block([0.0; 3], [1.0; 3]);
    let far = block([0.5; 3], [1e300, 1.0, 1.0]);
    // Its middle is so far from `a` that f64 has no micrometres left there.
    let apart = block([1e12; 3], [1e12 + 1.0; 3]);
    for result in [
        IfcLiteKernel.difference(&a, std::slice::from_ref(&far)),
        IfcLiteKernel.difference(&a, &[apart]),
        IfcLiteKernel.union(&[a.clone(), far]),
    ] {
        let Err(KernelFailure::Rejected(reason)) = result else {
            panic!("expected a rejection, got {result:?}")
        };
        assert!(reason.starts_with("ifc-lite boolean: "), "{reason}");
    }
}
