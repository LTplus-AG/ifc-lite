// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which openings have nothing left to remove. Every "not" case takes real
//! material, or cannot be decided.

use super::super::sealed::contact_tests::{block, cells, placed, slab, turned, Placement, P, PLACEMENTS};
use super::super::tests::ctx_of;
use super::*;

const Z: P = [0.0, 0.0, 1.0];

/// How many of the openings, given with their depth, are left to cut.
fn left(host: &Mesh, openings: &[(Mesh, P)], at: &Placement) -> usize {
    let openings: Vec<CutterKind> = openings
        .iter()
        .map(|(mesh, depth)| {
            let mesh = placed(mesh, at.degrees, at.host_origin, at.opening_offset);
            let (lo, hi) = mesh.bounds();
            let o = Vector3::from(mesh.origin);
            CutterKind::NonRectangular(mesh, lo.cast::<f64>() + o, hi.cast::<f64>() + o, Some(turned(*depth, at.degrees).into()))
        })
        .collect();
    let count = openings.len();
    let host = placed(host, at.degrees, at.host_origin, [0.0; 3]);
    idle(&host, &ctx_of(openings)).map_or(count, |idle| idle.iter().filter(|&&idle| !idle).count())
}

#[track_caller]
fn expect(what: &str, host: &Mesh, opening: Mesh, depth: P, expected: bool) {
    for at in &PLACEMENTS {
        let is_idle = left(host, &[(opening.clone(), depth)], at) == 0;
        assert_eq!(is_idle, expected, "{what}, {}", at.name);
    }
}

/// The slab with a hole of 1 x 1 m through its middle.
fn slab_with_hole() -> Mesh {
    let lines: &[f64] = &[-2.0, -0.5, 0.5, 2.0];
    cells([lines, lines, &[-0.4, 0.0]], |[x, y, _]| x != 1 || y != 1)
}

#[test]
fn an_opening_that_fills_a_hole_or_less_of_it_is_idle_14136() {
    let host = slab_with_hole();
    expect("as the hole", &host, block([-0.5, -0.5, -0.4], [0.5, 0.5, 0.0]), Z, true);
    expect("along one side", &host, block([-0.5, -0.5, -0.4], [0.0, 0.3, 0.0]), Z, true);
    expect("free in it", &host, block([-0.2, -0.2, -0.5], [0.2, 0.2, 0.1]), Z, true);
    expect("without the hole", &slab(), block([-0.5, -0.5, -0.4], [0.5, 0.5, 0.0]), Z, false);
}

#[test]
fn only_the_idle_openings_are_left_out_14136() {
    let duplicate = (block([-0.5, -0.5, -0.4], [0.5, 0.5, 0.0]), Z);
    let shaft = (block([1.0, 1.0, -0.4], [1.5, 1.5, 0.0]), Z);
    let host = slab_with_hole();
    for at in &PLACEMENTS {
        assert_eq!(left(&host, &[duplicate.clone(), shaft.clone(), duplicate.clone()], at), 1, "{}", at.name);
    }
}

/// The limit is one step of the kernel's grid, 15 um, this close to the frame's
/// origin. Up to two steps the opening's corner is moved onto the hole's before
/// any cut, so the thinnest strip that can be cut is a little wider.
#[test]
fn a_strip_just_above_the_margin_is_cut_14136() {
    let host = slab_with_hole();
    for (strip, idle) in [(5.0e-6, true), (4.0e-5, false), (1.0e-3, false)] {
        let opening = block([-0.5, -0.5, -0.4], [0.5 + strip, 0.5, 0.0]);
        expect(&format!("{strip} m beside the hole"), &host, opening, Z, idle);
    }
}

#[test]
fn an_opening_partly_in_a_hole_and_partly_in_material_is_cut_14136() {
    let host = slab_with_hole();
    expect("half in", &host, block([-0.2, -0.2, -0.4], [0.8, 0.2, 0.0]), Z, false);
    // Its middle and all of its corners are in air, its long sides are not.
    let lines: &[f64] = &[-2.0, -1.5, -1.0, -0.5, 0.5, 1.0, 1.5, 2.0];
    let three_holes = cells([lines, &[-2.0, -0.5, 0.5, 2.0], &[-0.4, 0.0]], |[x, y, _]| y != 1 || !matches!(x, 1 | 3 | 5));
    expect("across three holes", &three_holes, block([-1.2, -0.2, -0.4], [1.2, 0.2, 0.0]), Z, false);
}

/// Through its thickness the hole has to be open everywhere: an opening that
/// ends at a face or inside the host can be extended through.
#[test]
fn a_recess_or_an_opening_in_front_of_the_host_is_not_idle_14136() {
    let lines: &[f64] = &[-2.0, -0.5, 0.5, 2.0];
    let recessed = cells([lines, lines, &[-0.4, -0.2, 0.0]], |c| c != [1, 1, 1]);
    expect("the recess", &recessed, block([-0.5, -0.5, -0.2], [0.5, 0.5, 0.0]), Z, false);
    expect("on top of the slab", &slab(), block([-0.5, -0.5, 0.0], [0.5, 0.5, 0.2]), Z, false);
}

#[test]
fn a_window_already_in_a_wall_is_idle_14136() {
    let y: P = [0.0, 1.0, 0.0];
    let wall = cells([&[-2.0, -0.5, 0.5, 2.0], &[0.0, 0.3], &[0.0, 0.9, 2.1, 3.0]], |[x, _, z]| x != 1 || z != 1);
    expect("as the hole", &wall, block([-0.5, 0.0, 0.9], [0.5, 0.3, 2.1]), y, true);
    expect("1 mm higher", &wall, block([-0.5, 0.0, 0.9], [0.5, 0.3, 2.101]), y, false);
    expect("a door below it", &wall, block([-0.5, 0.0, 0.0], [0.5, 0.3, 2.1]), y, false);
}

/// Two rectangles joined by a neck of 20 um, the left one over a hole and the
/// right one in material, within a single face of the host: no edge of the host
/// comes more than the margin inside.
#[test]
fn an_opening_with_a_neck_as_thin_as_the_margin_is_not_decided_14136() {
    let z: &[f64] = &[-0.4, 0.0];
    let ys: &[f64] = &[-0.5, -0.2, 0.3, 0.300_02, 0.45, 0.5];
    let opening = cells([&[-1.0, 0.0, 0.1, 0.3], ys, z], |[x, y, _]| match x {
        0 => true,
        1 => y == 2,
        _ => (1..=3).contains(&y),
    });
    let host = cells([&[-2.0, -1.0, 0.0, 2.0], &[-2.0, -0.5, 0.5, 2.0], z], |[x, y, _]| x != 1 || y != 1);
    assert_eq!(left(&host, &[(opening, Z)], &PLACEMENTS[0]), 1);
    let without_right = block([-1.0, -0.5, -0.4], [0.0, 0.5, 0.0]);
    assert_eq!(left(&host, &[(without_right, Z)], &PLACEMENTS[0]), 0, "control");
}

/// Only a plain extrusion is what its first face shows.
#[test]
fn an_opening_that_leans_or_widens_out_of_the_hole_is_cut_14136() {
    let host = slab_with_hole();
    let hole = block([-0.4, -0.4, -0.4], [0.4, 0.4, 0.0]);
    expect("upright", &host, hole.clone(), Z, true);
    for (what, scale, shift) in [("leaning", 1.0, 0.5), ("widening", 2.0, 0.0)] {
        let mut opening = hole.clone();
        for p in opening.positions.chunks_exact_mut(3).filter(|p| p[2] == 0.0) {
            (p[0], p[1]) = (p[0] * scale + shift, p[1] * scale);
        }
        expect(what, &host, opening, Z, false);
    }
}

/// Two parts that share a corner: the first over the hole, the second within
/// one face of the host's material.
#[test]
fn an_opening_whose_parts_only_share_a_corner_is_not_decided_14136() {
    let lines: &[f64] = &[-0.5, 0.5, 0.9];
    let opening = cells([lines, lines, &[-0.4, 0.0]], |[x, y, _]| x == y);
    assert_eq!(left(&slab_with_hole(), &[(opening, Z)], &PLACEMENTS[0]), 1);
}

/// Where stored coordinates are 1 mm apart, a wall in the hole's wall and one
/// beside it look alike.
#[test]
fn nothing_is_decided_where_the_coordinates_are_too_coarse_14136() {
    let far = Placement { name: "", degrees: 0.0, host_origin: [0.0; 3], opening_offset: [0.0; 3] };
    let by = |mesh: Mesh| super::super::sealed::contact_tests::moved(&mesh, [14_000.0, 10_000.0, 0.0]);
    let duplicate = block([-0.5, -0.5, -0.4], [0.5, 0.5, 0.0]);
    assert_eq!(left(&slab_with_hole(), &[(duplicate.clone(), Z)], &far), 0, "control");
    assert_eq!(left(&by(slab_with_hole()), &[(by(duplicate), Z)], &far), 1);
}

/// An open surface does not say what lies behind the gap.
#[test]
fn a_host_with_a_face_missing_keeps_its_openings_14136() {
    let mut host = slab();
    let top = |t: &[u32]| t.iter().all(|&i| host.positions[i as usize * 3 + 2] == 0.0);
    let bottom = |t: &[u32]| t.iter().all(|&i| host.positions[i as usize * 3 + 2] == -0.4);
    host.indices = host.indices.chunks_exact(3).filter(|t| !top(t) && !bottom(t)).flatten().copied().collect();
    let opening = (block([-0.5, -0.5, -0.4], [0.5, 0.5, 0.0]), Z);
    assert_eq!(left(&host, &[opening], &PLACEMENTS[0]), 1);
}
