// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A pocket keeps its authored depth however its slab is turned and whatever
//! lies beside it (#14980). Every row checks the volume counted on the authored
//! coordinates, the height of every floor, and that the slab is closed.
//!
//! The slab of the issue has a hole in its outline and three pockets. Turned by
//! 28 to 62 degrees, the pocket between the hole and another pocket was cut
//! 60 mm too deep: 2.2725 m3 instead of 2.2875 m3.

#[path = "common/host_volume.rs"]
mod host_volume;
#[path = "common/pocket_slab.rs"]
mod pocket_slab;
use pocket_slab::*;

const NORTH: [f64; 2] = [0.0, 700.0];
const SOUTH: [f64; 2] = [0.0, -700.0];
const NORTH_EAST: [f64; 2] = [700.0, 700.0];
const MIDDLE: [f64; 2] = [0.0, 0.0];

/// 500 mm square, open at the top, 50 mm higher than the slab.
fn opening(at: [f64; 2], floor: f64) -> Opening {
    Opening { plan: square(at, 500.0), floor, top: 50.0 }
}

fn pocket(at: [f64; 2]) -> Opening {
    opening(at, -150.0)
}

fn slab(holes: &[[f64; 2]], openings: Vec<Opening>, turn: f64) -> Slab {
    let holes = holes.iter().map(|at| square(*at, 500.0)).collect();
    Slab { plan: square(MIDDLE, 2500.0), holes, openings, step: 0.0, pitch: 0.0, turn }
}

/// The file of the issue, turned by `turn` degrees instead of 33.
fn issue(turn: f64) -> Slab {
    slab(&[MIDDLE], [SOUTH, NORTH, NORTH_EAST].map(pocket).to_vec(), turn)
}

/// What is wrong with the slab, if anything.
fn fault(what: &str, slab: &Slab) -> Option<String> {
    let out = outcome(&slab.ifc());
    let (expected, floors) = (slab.expected(), slab.wrong_floors(&out.result));
    let right = (out.volume - expected).abs() < 1.0e-4 && out.failures == 0 && out.open_edges == 0 && floors.is_empty();
    (!right).then(|| {
        format!(
            "{what}, pitched by {}, turned by {}: volume {:.4} for {expected:.4}, {} failed cuts, {} open edges, wrong floors {floors:?}",
            slab.pitch, slab.turn, out.volume, out.failures, out.open_edges,
        )
    })
}

fn check(rows: impl IntoIterator<Item = (&'static str, Slab)>) {
    let faults: Vec<String> = rows.into_iter().filter_map(|(what, slab)| fault(what, &slab)).collect();
    assert!(faults.is_empty(), "{}", faults.join("\n"));
}

#[test]
fn the_slab_of_the_issue_keeps_its_volume_and_floors() {
    assert!((issue(33.0).expected() - 2.2875).abs() < 1.0e-9);
    check([("issue", issue(33.0))]);
}

#[test]
fn pockets_keep_their_depth_at_every_turn() {
    let turns = [0.0, 10.0, 26.0, 27.0, 28.0, 29.0, 40.0, 44.0, 45.0, 46.0, 50.0, 61.0, 62.0, 63.0, 64.0, 80.0, 90.0];
    check(turns.map(|turn| ("issue", issue(turn))));
}

/// Every degree and a finer step where the result changed. Run by hand.
#[test]
#[ignore = "the full sweep takes minutes; the turns that matter run above"]
fn pockets_keep_their_depth_at_every_degree() {
    let fine = [26.4, 26.6, 26.8, 27.5, 28.5, 44.5, 44.9, 45.1, 45.5, 61.5, 62.5, 63.2, 63.4, 63.6];
    check((0..=90).map(f64::from).chain(fine).map(|turn| ("issue", issue(turn))));
}

#[test]
fn pockets_on_every_side_of_a_hole_keep_their_depth() {
    for turn in [0.0, 33.0, 45.0] {
        let around = (0..9).filter(|k| *k != 4).map(|k| [f64::from(k % 3 - 1) * 700.0, f64::from(k / 3 - 1) * 700.0]);
        let hole = opening(MIDDLE, -450.0);
        let three = [SOUTH, NORTH, NORTH_EAST].map(pocket);
        check([
            ("pocket and hole swapped", slab(&[NORTH], [SOUTH, MIDDLE, NORTH_EAST].map(pocket).to_vec(), turn)),
            ("north first", slab(&[MIDDLE], [NORTH, SOUTH, NORTH_EAST].map(pocket).to_vec(), turn)),
            ("east and west", slab(&[MIDDLE], [[700.0, 0.0], [-700.0, 0.0], [-700.0, 700.0]].map(pocket).to_vec(), turn)),
            ("all around", slab(&[MIDDLE], around.map(pocket).collect(), turn)),
            ("hole cut first", slab(&[], [vec![hole], three.to_vec()].concat(), turn)),
            ("hole cut last", slab(&[], [three.to_vec(), vec![hole]].concat(), turn)),
        ]);
    }
}

/// The part of a pocket that lies beside the hole keeps its floor.
#[test]
fn a_pocket_across_the_edge_of_a_hole_keeps_its_depth() {
    for turn in [0.0, 33.0, 45.0] {
        let far = [800.0, 800.0];
        check([
            ("across two edges", slab(&[MIDDLE], [far, [0.0, 400.0], [0.0, -400.0]].map(pocket).to_vec(), turn)),
            ("across a corner", slab(&[MIDDLE], [far, [100.0, 300.0]].map(pocket).to_vec(), turn)),
        ]);
    }
}

/// 25 places on a slab of 3.9 x 3.9 m, every fifth one a hole.
#[test]
fn twenty_pockets_beside_five_holes_keep_their_depth() {
    let places: Vec<[f64; 2]> = (0..25).map(|k| [f64::from(k % 5 - 2) * 700.0, f64::from(k / 5 - 2) * 700.0]).collect();
    let is_hole = |k: usize| (k % 5 + 2 * (k / 5)).is_multiple_of(5);
    let pick = |hole: bool| (0..25).filter(|k| is_hole(*k) == hole).map(|k| places[k]).collect::<Vec<_>>();
    let openings = pick(false).into_iter().map(pocket).collect();
    let slab = Slab { plan: square(MIDDLE, 3900.0), ..slab(&pick(true), openings, 33.0) };
    assert!((slab.expected() - 4.834).abs() < 1.0e-9);
    check([("5 x 5", slab)]);
}

/// An opening that ends on the host's far face leaves the host and is still
/// cut clean through, with no skin over it.
#[test]
fn an_opening_that_leaves_the_host_is_cut_through() {
    for turn in [0.0, 33.0, 45.0] {
        let flush = |at| opening(at, -400.0);
        let stepped = |openings| Slab { step: 200.0, ..slab(&[], openings, turn) };
        check([
            ("flush beside a hole", slab(&[MIDDLE], [SOUTH, NORTH, NORTH_EAST].map(flush).to_vec(), turn)),
            ("across the slab's edge", slab(&[MIDDLE], [[1250.0, 700.0], [-1250.0, -700.0], [700.0, -1250.0]].map(flush).to_vec(), turn)),
            ("thin part of a stepped slab", stepped(vec![flush([-700.0, 0.0]), flush([700.0, 0.0])])),
        ]);
    }
}

/// An opening across the step of a slab ends on the underside of the thin part
/// and inside the thick one. It opens the thin part, with no skin left over it,
/// and goes no deeper into the thick part than authored. On a pitched slab the
/// two faces that meet there are rounded.
#[test]
fn an_opening_across_a_step_opens_only_the_thin_part() {
    for turn in [0.0, 33.0, 45.0] {
        for pitch in [0.0, 10.0, 30.0] {
            let stepped = |at| Slab { step: 200.0, pitch, ..slab(&[], vec![opening(at, -400.0)], turn) };
            check([
                ("mostly over the thick part", stepped([100.0, 0.0])),
                ("mostly over the thin part", stepped([-100.0, 700.0])),
            ]);
        }
    }
}

/// A skylight whose two ends lie on the faces of a turned, pitched roof.
#[test]
fn a_skylight_in_a_turned_pitched_roof_is_cut_through() {
    for turn in [0.0, 33.0, 45.0] {
        for pitch in [10.0, 30.0] {
            let skylight = |at| Opening { plan: square(at, 500.0), floor: -400.0, top: 0.0 };
            let roof = |holes: &[[f64; 2]], openings| Slab { pitch, ..slab(holes, openings, turn) };
            check([
                ("one skylight", roof(&[], vec![skylight(NORTH)])),
                ("three beside a hole", roof(&[MIDDLE], [SOUTH, NORTH, NORTH_EAST].map(skylight).to_vec())),
            ]);
        }
    }
}
