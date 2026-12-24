// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! An opening in contact with anything is no sealed cavity (#14136): it goes to
//! the cut stages. Every case runs at every one of [`PLACEMENTS`] and has a
//! control 20 mm clear of the contact, which is a cavity.

use super::super::super::geom::{parity::PARITY_RAY_DIR, point_inside_mesh_agreed};
use super::super::tests::{ctx_of, rot_z_frame};
use super::*;
use crate::mesh_check::closed_enough_to_emit;

pub(in super::super) type P = [f64; 3];

pub(in super::super) struct Placement {
    pub(in super::super) name: &'static str,
    /// Turn in plan.
    pub(in super::super) degrees: f64,
    pub(in super::super) host_origin: P,
    /// Where the openings' own origin lies from the host's.
    pub(in super::super) opening_offset: P,
}

const SURVEY: P = [2_600_000.25, 1_200_000.75, 431.3];
pub(in super::super) const PLACEMENTS: [Placement; 4] = [
    Placement { name: "at the origin", degrees: 0.0, host_origin: [0.0; 3], opening_offset: [0.0; 3] },
    Placement { name: "turned", degrees: 48.0, host_origin: [0.0; 3], opening_offset: [0.0; 3] },
    Placement { name: "at survey coordinates", degrees: 0.0, host_origin: SURVEY, opening_offset: [10.1, -7.3, 1.7] },
    Placement { name: "turned at survey coordinates", degrees: 48.0, host_origin: SURVEY, opening_offset: [10.1, -7.3, 1.7] },
];

/// The closed surface of the filled cells of a grid, with a face wherever a
/// filled cell meets an empty one. Neighbouring faces share their corners.
pub(in super::super) fn cells(lines: [&[f64]; 3], filled: impl Fn([usize; 3]) -> bool) -> Mesh {
    let mut mesh = Mesh::new();
    let count = lines.map(|l| l.len() - 1);
    let is_filled = |c: [usize; 3]| (0..3).all(|k| c[k] < count[k]) && filled(c);
    for cell in (0..count[0]).flat_map(|x| (0..count[1]).flat_map(move |y| (0..count[2]).map(move |z| [x, y, z]))) {
        if !is_filled(cell) {
            continue;
        }
        for (axis, side) in (0..3).flat_map(|axis| [(axis, 0), (axis, 1)]) {
            let mut next = cell;
            // Below zero wraps far past the last cell, which is empty as well.
            next[axis] = if side == 1 { cell[axis] + 1 } else { cell[axis].wrapping_sub(1) };
            if is_filled(next) {
                continue;
            }
            let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
            let ring = if side == 1 { [(0, 0), (1, 0), (1, 1), (0, 1)] } else { [(0, 0), (0, 1), (1, 1), (1, 0)] };
            let mut normal = [0.0; 3];
            normal[axis] = if side == 1 { 1.0 } else { -1.0 };
            let base = (mesh.positions.len() / 3) as u32;
            for (du, dv) in ring {
                let mut p = [0.0; 3];
                p[axis] = lines[axis][cell[axis] + side];
                p[u] = lines[u][cell[u] + du];
                p[v] = lines[v][cell[v] + dv];
                mesh.add_vertex(p.into(), normal.into());
            }
            mesh.add_triangle(base, base + 1, base + 2);
            mesh.add_triangle(base, base + 2, base + 3);
        }
    }
    mesh
}

pub(in super::super) fn block(lo: P, hi: P) -> Mesh {
    cells([&[lo[0], hi[0]], &[lo[1], hi[1]], &[lo[2], hi[2]]], |_| true)
}

/// 4 x 4 m, 400 mm thick, top face at zero.
pub(in super::super) fn slab() -> Mesh {
    block([-2.0, -2.0, -0.4], [2.0, 2.0, 0.0])
}

/// The slab without its corner beyond (1, 1), through its whole thickness.
fn l_slab() -> Mesh {
    cells([&[-2.0, 1.0, 2.0], &[-2.0, 1.0, 2.0], &[-0.4, 0.0]], |[x, y, _]| x != 1 || y != 1)
}

pub(in super::super) fn moved(mesh: &Mesh, by: P) -> Mesh {
    let mut out = mesh.clone();
    out.positions.iter_mut().enumerate().for_each(|(i, c)| *c = (f64::from(*c) + by[i % 3]) as f32);
    out
}

pub(in super::super) fn turned([x, y, z]: P, degrees: f64) -> P {
    let [u, v, _] = rot_z_frame(degrees.to_radians());
    [x * u[0] + y * v[0], x * u[1] + y * v[1], z]
}

/// `mesh` turned by `degrees` and stored relative to `offset` from `origin`.
pub(in super::super) fn placed(mesh: &Mesh, degrees: f64, origin: P, offset: P) -> Mesh {
    let mut out = mesh.clone();
    for (values, offset) in [(&mut out.positions, offset), (&mut out.normals, [0.0; 3])] {
        for c in values.chunks_exact_mut(3) {
            let p = turned([0, 1, 2].map(|k| f64::from(c[k])), degrees);
            (0..3).for_each(|k| c[k] = (p[k] - offset[k]) as f32);
        }
    }
    out.origin = add(origin, offset);
    out
}

/// An opening and its depth direction.
type Opening = (Mesh, P);

fn vertical(mesh: Mesh) -> Opening {
    (mesh, [0.0, 0.0, 1.0])
}

/// How many cavities [`split`] takes out of `host`.
fn cavities(host: &Mesh, openings: &[Opening], at: &Placement) -> usize {
    let openings = openings.iter().map(|(mesh, depth)| {
        let mesh = placed(mesh, at.degrees, at.host_origin, at.opening_offset);
        mesh_opening(mesh, Some(turned(*depth, at.degrees).into()))
    });
    let host = placed(host, at.degrees, at.host_origin, [0.0; 3]);
    split(&host, &ctx_of(openings.collect()), Default::default()).map_or(0, |s| s.cavities.0.len())
}

fn expect(what: &str, host: &Mesh, openings: &[Opening], expected: usize) {
    for at in &PLACEMENTS {
        assert_eq!(cavities(host, openings, at), expected, "{what}, {}", at.name);
    }
}

/// `former` is no cavity of `host`; moved by `clear` it is one.
fn expect_contact(what: &str, host: &Mesh, former: &Mesh, clear: P) {
    expect(what, host, &[vertical(former.clone())], 0);
    expect(&format!("{what}, control"), host, &[vertical(moved(former, clear))], 1);
}

#[test]
fn a_former_touching_the_host_at_a_face_an_edge_or_a_corner_is_no_cavity_14136() {
    expect_contact("top face", &slab(), &block([0.0, 0.0, -0.2], [0.5, 0.5, 0.0]), [0.0, 0.0, -0.02]);
    let l = l_slab();
    expect_contact("side face", &l, &block([0.5, 1.2, -0.3], [1.0, 1.7, -0.1]), [-0.02, 0.0, 0.0]);
    expect_contact("edge", &l, &block([0.5, 0.5, -0.3], [1.0, 1.0, -0.1]), [-0.02, -0.02, 0.0]);
    // The corner beyond (1, 1) is missing from the upper half only.
    let stepped = cells([&[-2.0, 1.0, 2.0], &[-2.0, 1.0, 2.0], &[-0.4, -0.2, 0.0]], |c| c != [1, 1, 1]);
    expect_contact("corner", &stepped, &block([0.5, 0.5, -0.35], [1.0, 1.0, -0.2]), [-0.02, -0.02, -0.02]);
}

/// Whether the two solids are two openings or one mesh makes no difference.
fn expect_pair(what: &str, a: &Mesh, b: &Mesh, expected: usize) {
    expect(what, &slab(), &[vertical(a.clone()), vertical(b.clone())], expected);
    let mut both = a.clone();
    both.merge(b);
    expect(&format!("{what}, one opening"), &slab(), &[vertical(both)], expected);
}

#[test]
fn formers_that_touch_each_other_are_no_cavities_14136() {
    let a = block([0.0, 0.0, -0.3], [0.5, 0.5, -0.2]);
    for (what, by) in [
        ("face", [0.5, 0.0, 0.0]),
        ("stacked", [0.0, 0.0, 0.1]),
        ("edge", [0.5, 0.5, 0.0]),
        ("corner", [0.5, 0.5, 0.1]),
    ] {
        expect_pair(what, &a, &moved(&a, by), 0);
    }
    expect_pair("20 mm apart", &a, &moved(&a, [0.52, 0.0, 0.0]), 2);
}

#[test]
fn formers_that_overlap_are_no_cavities_14136() {
    let a = block([0.0, 0.0, -0.3], [0.5, 0.5, -0.2]);
    for (what, by) in [("side by side", [0.25, 0.0, 0.0]), ("at a corner", [0.4, 0.4, 0.05]), ("twice the same", [0.0; 3])] {
        expect_pair(what, &a, &moved(&a, by), 0);
    }
    // A third former clear of the two stays a cavity.
    let formers = [[0.0; 3], [0.25, 0.0, 0.0], [-1.0, 0.0, 0.0]].map(|by| vertical(moved(&a, by)));
    expect("two of three overlap", &slab(), &formers, 1);
}

/// Two formers glued into one mesh whose triangles alternate do not come apart
/// into shells. Taken as one solid, the wall between them would stay.
#[test]
fn glued_formers_that_do_not_come_apart_are_no_cavity_14136() {
    let a = block([0.0, 0.0, -0.3], [0.5, 0.5, -0.2]);
    let mut glued = a.clone();
    glued.merge(&moved(&a, [0.5, 0.0, 0.0]));
    let (first, second) = glued.indices.split_at(glued.indices.len() / 2);
    glued.indices = first.chunks_exact(3).zip(second.chunks_exact(3)).flat_map(|(s, t)| [s, t].concat()).collect();
    assert!(EdgeLedger::closed_shell_ranges(&glued).is_none(), "premise: no separate shells");
    expect("glued", &slab(), &[vertical(glued)], 0);
}

/// One opening of two solids, their triangles in turn: the stream closes only at
/// the end, like that of one shell.
#[test]
fn an_opening_of_two_solids_in_turn_is_no_cavity_14136() {
    let lines: &[f64] = &[-2.0, -0.5, 0.5, 2.0];
    let host = cells([lines, lines, &[-0.4, 0.0]], |[x, y, _]| x != 1 || y != 1);
    let inside = block([1.0, 1.0, -0.3], [1.4, 1.4, -0.1]);
    for (what, other) in [
        ("in the hole", block([-0.2, -0.2, -0.3], [0.2, 0.2, -0.1])),
        ("in the slab as well", block([1.0, -0.2, -0.3], [1.4, 0.2, -0.1])),
        ("lower", block([1.0, -0.2, -0.35], [1.4, 0.2, -0.15])),
        ("smaller", block([1.0, -0.2, -0.3], [1.1, 0.0, -0.1])),
        ("on top, one ring in each layer like a stepped prism", block([1.1, 1.1, -0.1], [1.3, 1.3, -0.05])),
        ("within the first, like a hole in its plan", block([1.1, 1.1, -0.3], [1.3, 1.3, -0.1])),
    ] {
        for (a, b) in [(&inside, &other), (&other, &inside)] {
            let mut mesh = a.clone();
            mesh.merge(b);
            let (first, second) = mesh.indices.split_at(a.indices.len());
            mesh.indices = first.chunks_exact(3).zip(second.chunks_exact(3)).flat_map(|(s, t)| [s, t].concat()).collect();
            assert_eq!(EdgeLedger::closed_shell_ranges(&mesh).map(|r| r.len()), Some(1), "premise: {what} reads as one run");
            expect(what, &host, &[vertical(mesh)], 0);
        }
    }
}

#[test]
fn a_former_inside_another_is_no_cavity_14136() {
    let outer = block([-0.5, -0.5, -0.35], [0.5, 0.5, -0.05]);
    let inner = block([-0.2, -0.2, -0.25], [0.2, 0.2, -0.15]);
    expect_pair("nested", &outer, &inner, 0);
}

#[test]
fn a_former_in_an_existing_opening_is_no_cavity_14136() {
    let former = vertical(block([-0.2, -0.2, -0.25], [0.2, 0.2, -0.15]));
    let clear = vertical(block([1.0, 1.0, -0.25], [1.4, 1.4, -0.15]));
    let shaft = vertical(block([-0.5, -0.5, -0.6], [0.5, 0.5, 0.2]));
    let duct = (block([-3.0, -0.1, -0.22], [3.0, 0.1, -0.18]), [1.0, 0.0, 0.0]);
    expect("in a shaft", &slab(), &[former.clone(), shaft.clone()], 0);
    expect("crossed by a duct", &slab(), &[former.clone(), duct], 0);
    expect("beside a shaft", &slab(), &[clear.clone(), shaft], 1);

    // The shaft is part of the host's own body.
    let lines: &[f64] = &[-2.0, -0.5, 0.5, 2.0];
    let host = cells([lines, lines, &[-0.4, 0.0]], |[x, y, _]| x != 1 || y != 1);
    expect("in a hole", &host, &[former], 0);
    expect("filling a hole", &host, &[vertical(block([-0.5, -0.5, -0.3], [0.5, 0.5, -0.1]))], 0);
    expect("partly in a hole", &host, &[vertical(block([0.3, -0.2, -0.3], [0.8, 0.2, -0.1]))], 0);
    expect("beside a hole", &host, &[clear], 1);
}

#[test]
fn a_former_split_by_the_outline_of_the_host_is_no_cavity_14136() {
    let l = l_slab();
    let side = block([0.8, 1.2, -0.3], [1.3, 1.7, -0.1]);
    expect_contact("across the notch", &l, &side, [-0.4, 0.0, 0.0]);
    // Its centre lies in the material.
    let corner = block([0.6, 0.6, -0.3], [1.1, 1.1, -0.1]);
    expect_contact("across the notch's corner", &l, &corner, [-0.2, -0.2, 0.0]);
    let outer = block([1.8, -1.0, -0.3], [2.3, -0.5, -0.1]);
    expect_contact("across the outer edge", &l, &outer, [-0.4, 0.0, 0.0]);
}

/// The openings' vertices are welded at 1 um.
#[test]
fn a_former_within_the_weld_grid_of_a_face_is_no_cavity_14136() {
    for past in [5.0e-7, -5.0e-7] {
        let top = block([0.0, 0.0, -0.2], [0.5, 0.5, past]);
        expect(&format!("top face, {past}"), &slab(), &[vertical(top)], 0);
        let side = block([0.5, 1.2, -0.3], [1.0 + past, 1.7, -0.1]);
        expect(&format!("side face, {past}"), &l_slab(), &[vertical(side)], 0);
    }
}

/// A host kept in raw coordinates 20 km out, where f32 steps are 2 mm: 1 mm of
/// authored cover is stored as 2 mm, which proves no clearance.
#[test]
fn stored_rounding_far_from_the_origin_is_no_clearance_14136() {
    let host = cells([&[19_998.0, 20_001.0, 20_002.0], &[-2.0, 1.0, 2.0], &[-0.4, 0.0]], |[x, y, _]| x != 1 || y != 1);
    let former = |to: f64| block([to - 0.5, 1.2, -0.3], [to, 1.7, -0.1]);
    let near = former(20_000.999);
    let gap = 20_001.0 - f64::from(near.bounds().1.x);
    assert!(gap > CONTACT_MARGIN, "premise: stored {gap} apart");
    assert_eq!(cavities(&host, &[vertical(near)], &PLACEMENTS[0]), 0);
    assert_eq!(cavities(&host, &[vertical(former(20_000.9))], &PLACEMENTS[0]), 1, "control");
}

/// A former and a slab whose top face has a slit 80 um wide exactly where the
/// first inside ray leaves it. The slab passes the closure audit, on a 0.1 mm
/// grid, but the two inside rays disagree about the former.
fn undecided() -> (Mesh, Mesh) {
    let former = block([-0.25, -0.25, -0.3], [0.25, 0.25, -0.2]);
    let centre = |former: &Mesh| {
        let mut solids = Vec::new();
        let opening = mesh_opening(former.clone(), Some(Vector3::z()));
        solids_of(0, &opening, vec![former.clone()], &slab(), Default::default(), &mut solids);
        solids[0].centre
    };
    let c = centre(&former);
    let exit = c.y - c.z * PARITY_RAY_DIR[1] / PARITY_RAY_DIR[2];
    // The middle of a grid cell, so that both sides of the slit share its key.
    let slit = (exit * 1.0e4).round() * 1.0e-4;
    let former = moved(&former, [0.0, slit - exit, 0.0]);
    let ys = [-2.0, slit - 4.0e-5, slit + 4.0e-5, 2.0];
    let mut host = cells([&[-2.0, 2.0], &ys, &[-0.4, 0.0]], |_| true);
    let at = |i: u32, k: usize| f64::from(host.positions[i as usize * 3 + k]);
    let in_slit = |t: &&[u32]| t.iter().all(|&i| at(i, 2) == 0.0 && (at(i, 1) - slit).abs() < 1.0e-4);
    let kept: Vec<u32> = host.indices.chunks_exact(3).filter(|t| !in_slit(t)).flatten().copied().collect();
    assert_eq!(kept.len() + 6, host.indices.len(), "premise: one face of the top is missing");
    host.indices = kept;
    assert!(closed_enough_to_emit(&host), "premise: the audit passes");
    assert_eq!(point_inside_mesh_agreed(&host, centre(&former)), None, "premise: undecided");
    (host, former)
}

#[test]
fn an_undecided_inside_check_leaves_the_former_to_the_stages_14136() {
    let (host, former) = undecided();
    let at = &PLACEMENTS[0];
    assert_eq!(cavities(&host, &[vertical(former.clone())], at), 0);
    assert_eq!(cavities(&host, &[vertical(moved(&former, [0.0, -0.5, 0.0]))], at), 1, "control");
}

/// The slab with its sides in 40 pieces under a top in one: more seams than the
/// closure check lets pass, as many holes in an outline leave them.
fn slab_with_many_seams() -> Mesh {
    let xs: Vec<f64> = (0..=40).map(|i| -2.0 + 0.1 * f64::from(i)).collect();
    let is_top = |mesh: &Mesh, t: &[u32]| t.iter().all(|&i| mesh.positions[i as usize * 3 + 2] == 0.0);
    let mut host = cells([&xs, &[-2.0, 2.0], &[-0.4, 0.0]], |_| true);
    let sides: Vec<u32> = host.indices.chunks_exact(3).filter(|t| !is_top(&host, t)).flatten().copied().collect();
    host.indices = sides;
    let mut top = slab();
    top.indices = top.indices.chunks_exact(3).filter(|t| is_top(&top, t)).flatten().copied().collect();
    host.merge(&top);
    host
}

#[test]
fn a_former_in_a_slab_with_many_seams_is_a_cavity_14136() {
    let host = slab_with_many_seams();
    assert!(!closed_enough_to_emit(&host), "premise: the closure check refuses it");
    let former = block([0.53, 0.31, -0.3], [0.93, 0.71, -0.1]);
    expect("many seams", &host, &[vertical(former.clone())], 1);
    let mut torn = host;
    torn.indices.truncate(torn.indices.len() - 3);
    expect("half of the top missing", &torn, &[vertical(former)], 0);
}

/// The slab's volume after the winding pass, with the former joined to `cut` as
/// a cavity. `None` when it is not added.
fn rejoined(former: &Mesh, cut: Mesh) -> Option<f64> {
    let ctx = ctx_of(vec![mesh_opening(former.clone(), Some(Vector3::z()))]);
    let host = slab();
    let found = split(&host, &ctx, Default::default()).expect("premise: a cavity of the uncut slab");
    let mut mesh = found.cavities.rejoin(cut, true)?;
    crate::mesh_orient::orient_mesh_outward(&mut mesh);
    Some(crate::mesh_check::signed_volume(&mesh))
}

/// After the stages have cut the host, the same checks run against the result.
#[test]
fn a_cavity_the_cut_result_reaches_is_not_added_to_it_14136() {
    let lines: &[f64] = &[-2.0, -0.5, 0.5, 2.0];
    let with_shaft = || cells([lines, lines, &[-0.4, 0.0]], |[x, y, _]| x != 1 || y != 1);
    let former = |x: f64| block([x, -0.2, -0.3], [x + 0.4, 0.2, -0.1]);
    assert_eq!(rejoined(&former(-0.2), with_shaft()), None, "in the shaft");
    assert_eq!(rejoined(&former(0.5), with_shaft()), None, "touching the shaft");
    let volume = rejoined(&former(1.0), with_shaft()).expect("clear of the shaft");
    let expected = (4.0 * 4.0 - 1.0) * 0.4 - 0.4 * 0.4 * 0.2;
    assert!((volume - expected).abs() < 1.0e-5, "volume {volume}, expected {expected}");
}

/// The winding pass knows no cavity of an open shell: it would turn the former
/// into a solid and add its volume. However small the tear, and whatever left
/// it, the former goes back to the stages.
#[test]
fn no_cavity_is_added_to_an_open_result_14136() {
    let lines: Vec<f64> = (0..=12).map(|i| -2.0 + i as f64 / 3.0).collect();
    let former = block([1.0, -0.2, -0.3], [1.4, 0.2, -0.1]);
    let closed = cells([&lines, &lines, &[-0.4, 0.0]], |_| true);
    let volume = rejoined(&former, closed.clone()).expect("closed");
    assert!((volume - (6.4 - 0.032)).abs() < 1.0e-5, "volume {volume}");
    let mut torn = closed;
    torn.indices.truncate(torn.indices.len() - 3);
    assert_eq!(rejoined(&former, torn), None, "one triangle missing");
    let (host, former) = undecided();
    assert_eq!(rejoined(&former, host), None, "undecided");
}
