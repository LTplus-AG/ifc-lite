// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which openings have nothing left to remove. Every "not" case takes real
//! material, or cannot be decided.

use super::super::sealed::contact_tests::{block, cells, placed, slab, turned, Placement, P, PLACEMENTS};
use super::super::super::flush::flush_band_at;
use super::super::tests::ctx_of;
use super::*;

const Z: P = [0.0, 0.0, 1.0];

fn mesh_opening(mesh: Mesh, depth: P) -> CutterKind {
    let (lo, hi) = mesh.bounds();
    let o = Vector3::from(mesh.origin);
    CutterKind::NonRectangular(mesh, lo.cast::<f64>() + o, hi.cast::<f64>() + o, Some(depth.into()))
}

/// The host and its openings, given with their depth, at `at`.
fn at_place(host: &Mesh, openings: &[(Mesh, P)], at: &Placement) -> (Mesh, VoidContext) {
    let openings: Vec<CutterKind> = openings
        .iter()
        .map(|(mesh, depth)| {
            mesh_opening(placed(mesh, at.degrees, at.host_origin, at.opening_offset), turned(*depth, at.degrees))
        })
        .collect();
    (placed(host, at.degrees, at.host_origin, [0.0; 3]), ctx_of(openings))
}

/// How many of the openings, given with their depth, are left to cut.
fn left(host: &Mesh, openings: &[(Mesh, P)], at: &Placement) -> usize {
    let count = openings.len();
    let (host, ctx) = at_place(host, openings, at);
    let left = idle(&host, &ctx).map_or(count, |idle| idle.iter().filter(|&&idle| !idle).count());
    assert_eq!(all_idle(&host, &ctx), left == 0, "{}", at.name);
    left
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

/// Two rectangles joined by a neck of 10 um, the left one over a hole and the
/// right one in material, within a single face of the host: no edge of the host
/// comes more than the margin inside.
#[test]
fn an_opening_with_a_neck_as_thin_as_the_margin_is_not_decided_14136() {
    let z: &[f64] = &[-0.4, 0.0];
    let ys: &[f64] = &[-0.5, -0.2, 0.299_99, 0.3, 0.5];
    let opening = cells([&[-1.0, 0.0, 0.1, 0.3], ys, z], |[x, y, _]| match x {
        0 => true,
        1 => y == 2,
        _ => (1..=2).contains(&y),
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

/// The triangles of `a` and `b` in turn, or all of `a` first.
fn both(a: &Mesh, b: &Mesh, in_turn: bool) -> Mesh {
    let mut out = a.clone();
    out.merge(b);
    if in_turn {
        let (first, second) = out.indices.split_at(a.indices.len());
        out.indices = first.chunks_exact(3).zip(second.chunks_exact(3)).flat_map(|(s, t)| [s, t].concat()).collect();
    }
    out
}

/// One opening of two solids, the first in the hole and the second in material,
/// within a single face of the host. In turn, their triangles close only at
/// the end, like those of one shell.
#[test]
fn an_opening_of_two_solids_is_idle_only_if_both_are_14136() {
    let host = slab_with_hole();
    let in_hole = block([-0.4, -0.2, -0.5], [0.0, 0.2, 0.1]);
    let in_material = block([1.1, 0.1, -0.5], [1.2, 0.2, 0.1]);
    for in_turn in [true, false] {
        let what = if in_turn { "in turn" } else { "one after the other" };
        expect(what, &host, both(&in_hole, &in_material, in_turn), Z, false);
        expect(what, &host, both(&in_material, &in_hole, in_turn), Z, false);
    }
    let also_in_hole = block([0.1, -0.2, -0.5], [0.4, 0.2, 0.1]);
    expect("both in the hole", &host, both(&in_hole, &also_in_hole, false), Z, true);
}

/// The outline is taken from the sides used once, so it says what the face
/// covers only for a face in one layer.
#[test]
fn a_face_that_is_not_what_its_outline_encloses_is_not_decided_14136() {
    let footprint = |face: &[[V2; 3]]| {
        let mut mesh = Mesh::new();
        for [x, y] in face.iter().flatten() {
            mesh.indices.push(mesh.positions.len() as u32 / 3);
            mesh.positions.extend([*x as f32, *y as f32, 0.0]);
        }
        Footprint::new(&mesh, [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], SNAP_GRID)
    };
    let is_decided = |face: &[[V2; 3]]| footprint(face).is_some();
    let quad = |[x0, y0]: V2, [x1, y1]: V2| [[[x0, y0], [x1, y0], [x1, y1]], [[x0, y0], [x1, y1], [x0, y1]]];
    let [a, b, c, d]: [V2; 4] = [[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0]];
    assert!(is_decided(&[[a, b, c], [a, c, d]]), "a square");
    assert!(!is_decided(&[[a, b, c], [a, c, [1.5, 0.5]]]), "folded back over its diagonal");
    assert!(!is_decided(&[[a, b, c], [a, b, [1.0, 0.5]]]), "two layers on one side of an edge");
    assert!(!is_decided(&[[a, b, c], [a, b, [1.0, 0.5]], [b, a, a]]), "the same, the edge closed by a collapsed triangle");
    assert!(!is_decided(&[[a, b, c], [a, c, d], quad([4.0, 0.0], [5.0, 1.0])[0]]), "in two pieces");
    assert!(!is_decided(&[[a, [1.0, 0.0], b], [a, b, [1.0, 0.0]]]), "flat, without an outline");
    // To the right, up, to the left, and down across its own beginning.
    let corners: [(V2, V2); 7] = [
        ([0.0, 0.0], [3.0, 1.0]), ([3.0, 0.0], [4.0, 1.0]), ([3.0, 1.0], [4.0, 3.0]), ([3.0, 3.0], [4.0, 4.0]),
        ([2.0, 3.0], [3.0, 4.0]), ([1.0, 3.0], [2.0, 4.0]), ([1.0, -1.0], [2.0, 3.0]),
    ];
    let strip: Vec<_> = corners.iter().flat_map(|&(lo, hi)| quad(lo, hi)).collect();
    assert!(!is_decided(&strip), "a strip across itself");
    assert!(is_decided(&strip[..12]), "the strip without its last part");
    let missed = |t: [V2; 3]| footprint(&strip).is_some_and(|f| !f.is_entered_by(&t));
    assert!(!missed([[-3.0, 0.0], [5.0, 0.0], [1.5, -4.0]]), "covers the end past the crossing, and enters nowhere else");
    assert!(!missed([[1.1, 0.7], [1.3, 0.7], [1.2, 0.9]]), "where two layers lie, which even-odd takes for outside");
    // Two positive-area layers sharing one interior diagonal (used twice each way).
    let [o0, o1, o2, o3]: [V2; 4] = [[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [0.0, 4.0]];
    let [s0, s1, s2, s3]: [V2; 4] = [[1.0, 1.0], [3.0, 1.0], [3.0, 3.0], [1.0, 3.0]];
    let nested: [[V2; 3]; 8] = [
        [o0, o1, s0], [o1, s2, s0], [o1, o2, s2], [o2, o3, s2], [o3, s0, s2], [o3, o0, s0],
        [s0, s1, s2], [s0, s2, s3],
    ];
    assert!(is_decided(&nested[..6]), "outer layer alone");
    assert!(!is_decided(&nested), "nested second layer on a shared diagonal");
    assert!(
        footprint(&nested).is_none_or(|f| f.is_entered_by(&[[1.2, 2.0], [1.8, 2.0], [1.5, 2.8]])),
        "inside the doubled square, which even-odd takes for outside",
    );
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

/// The core of a layered wall, 5 m long and 0.3 m thick, with its window.
fn core_with_window() -> Mesh {
    cells([&[-2.0, -0.5, 0.5, 3.0], &[0.0, 0.3], &[0.0, 0.9, 2.1, 3.0]], |[x, _, z]| x != 1 || z != 1)
}

const Y: P = [0.0, 1.0, 0.0];

#[track_caller]
fn expect_all(what: &str, openings: &[(P, P)], expected: bool) {
    let openings: Vec<(Mesh, P)> = openings.iter().map(|&(lo, hi)| (block(lo, hi), Y)).collect();
    for at in &PLACEMENTS {
        let (host, ctx) = at_place(&core_with_window(), &openings, at);
        assert_eq!(all_idle(&host, &ctx), expected, "{what}, {}", at.name);
        // The order the file lists them in says nothing.
        let (host, ctx) = at_place(&core_with_window(), &openings.iter().rev().cloned().collect::<Vec<_>>(), at);
        assert_eq!(all_idle(&host, &ctx), expected, "{what}, reversed, {}", at.name);
    }
}

/// As the hole, over the whole thickness.
const WINDOW: (P, P) = ([-0.5, 0.0, 0.9], [0.5, 0.3, 2.1]);

/// Each layer of a wall comes with all openings of the wall. One that does not
/// touch this layer has nothing to remove from it (#15940).
#[test]
fn a_layer_with_its_hole_is_idle_beside_openings_that_miss_it_15940() {
    let past_the_end = ([3.5, 0.0, 0.9], [4.0, 0.3, 2.1]);
    // Seen along its depth, the solid part of the layer stands behind this one.
    let groove_in_the_plaster = ([-2.0, -0.137, 2.5], [3.0, -0.126, 2.52]);
    expect_all("both miss", &[WINDOW, groove_in_the_plaster, past_the_end], true);
    expect_all("without a hole of its own", &[groove_in_the_plaster, past_the_end], false);
    expect_all("no opening", &[], false);
}

/// Along the depth the gap has to be real: an opening flush with the layer, or
/// as good as flush, can be extended into it.
#[test]
fn an_opening_in_front_of_material_is_left_out_only_across_a_gap_15940() {
    for (what, end, idle) in [
        ("1 mm short of the layer", -1.0e-3, true),
        ("less than the flush band short of it", -3.0e-5, false),
        ("flush with it", 0.0, false),
        ("1 mm into it", 1.0e-3, false),
    ] {
        expect_all(what, &[WINDOW, ([1.0, -0.1, 0.9], [1.5, end, 2.1])], idle);
    }
    // The limit itself, 61 um this close to the stored origin.
    for (share, idle) in [(0.9, false), (1.1, true)] {
        let end = -share * flush_band_at(0.0);
        expect_all("around the limit", &[WINDOW, ([1.0, -0.1, 0.9], [1.5, end, 2.1])], idle);
    }
}

/// Far from the stored origin the same gap can be rounding.
#[test]
fn a_gap_counts_only_above_the_rounding_of_the_stored_coordinates_15940() {
    let at = &PLACEMENTS[0];
    let idle_at = |x: f64, gap: f64| {
        let by = |mesh: Mesh| super::super::sealed::contact_tests::moved(&mesh, [x, 0.0, 0.0]);
        let groove = block([1.0, -0.1, 0.9], [1.5, -gap, 2.1]);
        let openings = [(by(block(WINDOW.0, WINDOW.1)), Y), (by(groove), Y)];
        let (host, ctx) = at_place(&by(core_with_window()), &openings, at);
        all_idle(&host, &ctx)
    };
    assert!(idle_at(0.0, 7.0e-5));
    assert!(!idle_at(200.0, 7.0e-5));
    assert!(idle_at(200.0, 1.0e-3));
}

/// The same groove with the same gap, stored near the layer and stored from an
/// origin 2 km away, where the gap is a single f32 step.
#[test]
fn a_gap_counts_only_above_the_rounding_of_the_openings_own_coordinates_15940() {
    const FAR: f64 = 2_000.0;
    let step = f64::from(f32::EPSILON) * 1_024.0;
    let mut host = core_with_window();
    host.origin = [0.0, FAR, 0.0];
    let idle_at = |origin: f64, gap: f64| {
        let opening = |(lo, hi): (P, P), origin: f64| {
            let by = [0.0, FAR - origin, 0.0];
            let mut mesh = super::super::sealed::contact_tests::moved(&block(lo, hi), by);
            mesh.origin = [0.0, origin, 0.0];
            mesh_opening(mesh, Y)
        };
        let groove = ([1.0, -0.125, 0.9], [1.5, -gap, 2.1]);
        all_idle(&host, &ctx_of(vec![opening(WINDOW, FAR), opening(groove, origin)]))
    };
    assert!(idle_at(FAR, step), "stored near the layer, the gap is real");
    assert!(!idle_at(0.0, step), "stored 2 km away, it can be rounding");
    assert!(idle_at(0.0, 8.0 * step), "a gap well above the rounding");
}

/// Every part of an opening has to miss the layer, on whichever side it lies.
#[test]
fn an_opening_misses_a_layer_only_with_all_its_parts_15940() {
    let front = block([1.0, -0.2, 0.9], [1.5, -0.1, 2.1]);
    let behind = block([1.0, 0.4, 0.9], [1.5, 0.5, 2.1]);
    let through = block([2.0, -0.1, 0.9], [2.5, 0.4, 2.1]);
    let both = |a: &Mesh, b: &Mesh| {
        let mut mesh = a.clone();
        mesh.merge(b);
        mesh
    };
    let mut broken = front.clone();
    broken.positions[1] = f32::NAN;
    let window = || mesh_opening(block(WINDOW.0, WINDOW.1), Y);
    let host = core_with_window();
    for (what, mesh, idle) in [
        ("behind it", behind.clone(), true),
        ("in front and behind", both(&front, &behind), true),
        ("in front and through", both(&front, &through), false),
        ("a corner without a place", broken, false),
    ] {
        for depth in [Y, [0.0, -1.0, 0.0]] {
            let ctx = ctx_of(vec![window(), mesh_opening(mesh.clone(), depth)]);
            assert_eq!(all_idle(&host, &ctx), idle, "{what}, depth {depth:?}");
        }
    }
    let boxed = |y: [f64; 2], depth: Option<P>| {
        CutterKind::Rectangular([1.0, y[0], 0.9].into(), [1.5, y[1], 2.1].into(), depth.map(Into::into))
    };
    for (what, opening, idle) in [
        ("a box in front", boxed([-0.2, -0.1], Some(Y)), true),
        ("a box through", boxed([-0.2, 0.4], Some(Y)), false),
        ("a box without a depth", boxed([-0.2, -0.1], None), false),
    ] {
        assert_eq!(all_idle(&host, &ctx_of(vec![window(), opening])), idle, "{what}");
    }
}

#[test]
fn an_opening_that_grazes_a_layer_is_idle_only_without_an_overlap_15940() {
    expect_all("flush with the face, over the hole", &[WINDOW, ([-0.5, -0.1, 0.9], [0.5, 0.0, 2.1])], true);
    expect_all("flush with the face, over the rim", &[WINDOW, ([0.3, -0.1, 1.0], [0.51, 0.0, 2.0])], false);
    expect_all("beside the end face", &[WINDOW, ([3.0, 0.0, 0.9], [3.5, 0.3, 2.1])], true);
    expect_all("1 mm into the end face", &[WINDOW, ([2.999, 0.0, 0.9], [3.5, 0.3, 2.1])], false);
}

/// One hole is there and the other is not: the missing one is cut.
#[test]
fn a_layer_that_misses_one_of_its_holes_is_cut_15940() {
    use crate::program::openings::execute::Execution;
    let door = ([1.0, 0.0, 0.0], [1.5, 0.3, 2.0]);
    let groove_in_the_plaster = ([-2.0, -0.137, 2.5], [3.0, -0.126, 2.52]);
    expect_all("the door is missing", &[WINDOW, door, groove_in_the_plaster], false);
    let openings = [WINDOW, door, groove_in_the_plaster].map(|(lo, hi)| (block(lo, hi), Y));
    for at in &PLACEMENTS {
        let (host, ctx) = at_place(&core_with_window(), &openings, at);
        let before = crate::mesh_check::signed_volume(&host).abs();
        let cut = Execution::new(Default::default()).cut_original_host(host, &ctx, 1);
        let removed = before - crate::mesh_check::signed_volume(&cut).abs();
        assert!((removed - 0.5 * 0.3 * 2.0).abs() < 1.0e-3, "{removed} m3 removed, {}", at.name);
        assert!(closed_enough_to_emit(&cut), "{}", at.name);
    }
}
