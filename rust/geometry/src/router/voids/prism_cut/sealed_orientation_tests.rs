// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A cavity has to stay one in the winding pass every element ends with
//! (`mesh_orient`). That pass tells a cavity from a solid by its winding
//! against the shell around it, and stops looking past a work limit. A cavity
//! it takes for a solid adds its volume instead of removing it (#14136).

use super::super::tests::ctx_of;
use super::contact_tests::{block, cells, moved, slab};
use super::*;
use crate::mesh_check::signed_volume;
use crate::mesh_orient::orient_mesh_outward;

/// 4 x 4 x 0.4 m.
const SLAB: f64 = 6.4;
/// 0.5 x 0.5 x 0.1 m.
const FORMER: f64 = 0.025;

fn former(x: f64, y: f64) -> Mesh {
    block([x - 0.25, y - 0.25, -0.25], [x + 0.25, y + 0.25, -0.15])
}

/// The same surface with every face pointing the other way.
fn reversed(mut mesh: Mesh) -> Mesh {
    mesh.indices.chunks_exact_mut(3).for_each(|t| t.swap(1, 2));
    mesh.normals.iter_mut().for_each(|n| *n = -*n);
    mesh
}

/// The slab with a shaft of 1 x 1 m through its middle.
fn slab_with_shaft() -> Mesh {
    let lines: &[f64] = &[-2.0, -0.5, 0.5, 2.0];
    cells([lines, lines, &[-0.4, 0.0]], |[x, y, _]| x != 1 || y != 1)
}

fn split_off(host: &Mesh, formers: &[Mesh]) -> Option<Split> {
    let openings = formers.iter().map(|f| mesh_opening(f.clone(), Some(Vector3::z()))).collect();
    split(host, &ctx_of(openings), Default::default())
}

/// Join the cavities to `cut` and run the winding pass: the volume that leaves,
/// and how many formers are still to be cut.
fn finished(split: Split, cut: Mesh, host_was_cut: bool) -> (f64, usize) {
    let (mut mesh, reached) = split.cavities.rejoin(cut, host_was_cut);
    orient_mesh_outward(&mut mesh);
    (signed_volume(&mesh), reached.map_or(0, |ctx| ctx.merged_openings.len()))
}

fn assert_volume(what: &str, volume: f64, expected: f64) {
    assert!((volume - expected).abs() < 1.0e-3, "{what}: volume {volume}, expected {expected}");
}

#[test]
fn a_cavity_is_removed_whichever_way_the_host_is_wound_14136() {
    for (what, host) in [("outward", slab()), ("inward", reversed(slab()))] {
        let split = split_off(&host, &[former(0.0, 0.0)]).expect("a cavity");
        assert_volume(what, finished(split, host, false).0, SLAB - FORMER);
    }
}

/// The volume of the whole host says nothing about the body a former lies in.
#[test]
fn each_cavity_follows_the_body_it_lies_in_14136() {
    let mut host = slab();
    host.merge(&reversed(moved(&block([-1.0, -1.0, -0.4], [1.0, 1.0, 0.0]), [5.0, 0.0, 0.0])));
    let split = split_off(&host, &[former(0.0, 0.0), former(5.0, 0.0)]).expect("two cavities");
    assert_eq!(split.cavities.0.len(), 2);
    assert_volume("two bodies", finished(split, host, false).0, SLAB + 1.6 - 2.0 * FORMER);
}

/// The kernel turns its operands outward, so the cut host can face the other
/// way than the host the cavity was found in.
#[test]
fn a_cavity_follows_the_cut_host_it_is_joined_to_14136() {
    for (from, host) in [("outward", slab()), ("inward", reversed(slab()))] {
        for (to, cut) in [("outward", slab_with_shaft()), ("inward", reversed(slab_with_shaft()))] {
            let split = split_off(&host, &[former(1.25, 1.25)]).expect("a cavity");
            let (volume, left) = finished(split, cut, true);
            assert_eq!(left, 0);
            assert_volume(&format!("{from} to {to}"), volume, SLAB - 0.4 - FORMER);
        }
    }
}

/// 20 x 20 x 0.4 m, its faces divided into `n` x `n`.
fn divided_slab(n: usize) -> Mesh {
    let lines: Vec<f64> = (0..=n).map(|i| -10.0 + 20.0 * i as f64 / n as f64).collect();
    cells([&lines, &lines, &[-0.4, 0.0]], |_| true)
}

fn grid_of_400() -> Vec<Mesh> {
    let at = |i: usize| 0.95 * (i as f64 - 9.5);
    (0..400).map(|i| former(at(i % 20), at(i / 20))).collect()
}

/// The winding pass looks at every triangle of the host for each cavity. With
/// 400 of them its limit ends at some 21,000 host triangles.
#[test]
fn no_more_cavities_are_taken_out_than_the_winding_pass_can_tell_14136() {
    let formers = grid_of_400();
    let below = divided_slab(60);
    let split = split_off(&below, &formers).expect("affordable");
    assert_volume("14,880 triangles", finished(split, below, false).0, 160.0 - 400.0 * FORMER);
    let above = divided_slab(75);
    assert_eq!(above.triangle_count(), 23_100);
    let split = split_off(&above, &formers);
    if let Some(split) = split {
        let (volume, left) = finished(split, above, false);
        assert_volume("23,100 triangles", volume, 160.0 - (400 - left) as f64 * FORMER);
        panic!("the winding pass can afford this now; raise the size");
    }
}

/// The other openings can divide the host further before the cavities return.
#[test]
fn cavities_the_cut_host_makes_unaffordable_are_cut_instead_14136() {
    let split = split_off(&divided_slab(1), &grid_of_400()).expect("affordable");
    let (volume, left) = finished(split, divided_slab(75), true);
    assert_volume("grown host", volume, 160.0 - (400 - left) as f64 * FORMER);
    assert_eq!(left, 400);
}
