// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Exact answers: every volume below is worked out by hand from the authored
//! sizes, and every result must be a closed solid.

use crate::mesh_check::signed_volume;
use crate::router::voids::{CutterKind, VoidContext};
use crate::Mesh;
use std::collections::{HashMap, HashSet};

type P = [f64; 3];

/// A closed prism: `ring` (counter-clockwise seen against `by`) swept by `by`.
pub(super) fn prism(ring: &[P], by: P) -> Mesh {
    let n = ring.len() as u32;
    let mut mesh = Mesh::new();
    for p in ring.iter().copied().chain(ring.iter().map(|p| [p[0] + by[0], p[1] + by[1], p[2] + by[2]])) {
        mesh.positions.extend(p.map(|x| x as f32));
        mesh.normals.extend([0.0; 3]);
    }
    for i in 1..n - 1 {
        mesh.indices.extend([0, i + 1, i, n, n + i, n + i + 1]);
    }
    for i in 0..n {
        let j = (i + 1) % n;
        mesh.indices.extend([i, j, n + j, i, n + j, n + i]);
    }
    assert!(signed_volume(&mesh) > 0.0, "the fixture must face outward");
    mesh
}

pub(super) fn block(lo: P, hi: P) -> Mesh {
    let z = lo[2];
    prism(&[[lo[0], lo[1], z], [hi[0], lo[1], z], [hi[0], hi[1], z], [lo[0], hi[1], z]], [0.0, 0.0, hi[2] - z])
}

pub(super) fn wall() -> Mesh {
    block([0.0; 3], [10.0, 0.3, 3.0])
}

/// Through the 0.3 m wall, over `x` and `z`.
pub(super) fn window(x: [f64; 2], z: [f64; 2]) -> CutterKind {
    hole([x[0], -1.0, z[0]], [x[1], 1.0, z[1]])
}

pub(super) fn hole(lo: P, hi: P) -> CutterKind {
    CutterKind::Rectangular(lo.into(), hi.into(), None)
}

pub(super) fn shape(mesh: Mesh) -> CutterKind {
    let (lo, hi) = mesh.bounds();
    CutterKind::NonRectangular(mesh, lo.cast(), hi.cast(), None)
}

pub(super) fn cut_some(host: &Mesh, openings: Vec<CutterKind>) -> Option<(Mesh, usize)> {
    let ctx = VoidContext { merged_openings: openings.clone(), openings, param: None, bool2d: None };
    let openings = ctx.openings.len();
    super::run::cut(host, &ctx, 0.0).map(|out| (out.mesh, openings - out.cut))
}

/// Cut everything, demand a closed solid of `volume` with two faces at every edge.
#[track_caller]
pub(super) fn check(host: &Mesh, openings: Vec<CutterKind>, volume: f64) -> Mesh {
    let mesh = check_touching(host, openings, volume);
    assert!(crate::exact_topology::strict_closed_mesh(&mesh), "an edge with more than two faces");
    mesh
}

/// [`check`] without the demand that no edge has more than two faces: for
/// solids that touch themselves or each other. Those tests name every edge
/// that may have four with [`shared_edges`] or check each body by itself.
#[track_caller]
pub(super) fn check_touching(host: &Mesh, openings: Vec<CutterKind>, volume: f64) -> Mesh {
    let (mesh, left) = cut_some(host, openings).expect("the face cut must take this");
    assert_eq!(left, 0, "openings left over");
    assert!(super::run::closed(&mesh), "not closed");
    let got = signed_volume(&mesh);
    assert!((got - volume).abs() < 2.0e-5, "volume {got}, expected {volume}");
    mesh
}

/// The edges with four faces, two each way. Every other edge must have exactly
/// one face each way, and no two triangles may have the same three corners.
fn shared_edges(mesh: &Mesh) -> Vec<[P; 2]> {
    let at = |i: u32| -> P { [0, 1, 2].map(|k| f64::from(mesh.positions[i as usize * 3 + k]) + 0.0) };
    let key = |p: P| p.map(f64::to_bits);
    let mut uses: HashMap<[[u64; 3]; 2], [u32; 2]> = HashMap::new();
    let mut triangles = HashSet::new();
    for t in mesh.indices.chunks_exact(3) {
        let c = [at(t[0]), at(t[1]), at(t[2])].map(key);
        let mut corners = c;
        corners.sort_unstable();
        assert!(triangles.insert(corners), "a doubled face");
        for (a, b) in [(c[0], c[1]), (c[1], c[2]), (c[2], c[0])] {
            uses.entry([a.min(b), a.max(b)]).or_default()[usize::from(a > b)] += 1;
        }
    }
    assert!(uses.values().all(|&n| n == [1, 1] || n == [2, 2]), "an edge without its exact partner");
    uses.into_iter().filter(|(_, n)| *n == [2, 2]).map(|(e, _)| e.map(|p| p.map(f64::from_bits))).collect()
}

/// The triangles `range` of `mesh` alone.
fn part(mesh: &Mesh, range: std::ops::Range<usize>) -> Mesh {
    let mut body = mesh.clone();
    body.indices = mesh.indices[range.start * 3..range.end * 3].to_vec();
    body
}

/// (bodies, corners - edges + triangles) with equal positions as one corner.
fn topology(mesh: &Mesh) -> (usize, i64) {
    let mut ids = HashMap::new();
    let at: Vec<usize> = mesh.positions.chunks_exact(3).map(|p| {
        let next = ids.len();
        *ids.entry([p[0], p[1], p[2]].map(|x| (x + 0.0).to_bits())).or_insert(next)
    }).collect();
    let mut body: Vec<usize> = (0..ids.len()).collect();
    fn root(body: &[usize], mut v: usize) -> usize {
        while body[v] != v { v = body[v]; }
        v
    }
    let mut edges = HashSet::new();
    for t in mesh.indices.chunks_exact(3) {
        let t = [0, 1, 2].map(|k| at[t[k] as usize]);
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            edges.insert((a.min(b), a.max(b)));
            let (a, b) = (root(&body, a), root(&body, b));
            body[a.max(b)] = a.min(b);
        }
    }
    let used: HashSet<usize> = mesh.indices.iter().map(|&i| at[i as usize]).collect();
    let bodies = used.iter().filter(|&&v| body[v] == v).count();
    (bodies, used.len() as i64 - edges.len() as i64 + mesh.indices.len() as i64 / 3)
}

#[test]
fn overlapping_windows() {
    check(&wall(), vec![window([2.0, 4.0], [1.0, 2.0]), window([3.0, 5.0], [1.5, 2.5])], 7.95);
}

#[test]
fn windows_sharing_an_edge_leave_nothing_between_them() {
    let out = check(&wall(), vec![window([2.0, 3.0], [1.0, 2.0]), window([3.0, 4.0], [1.0, 2.0])], 8.4);
    assert_eq!(topology(&out), (1, 0), "one hole, not two");
    assert_eq!(out.triangle_count(), 32, "8 triangles on each of 2 sides, 8 outside, 8 in the opening: none along x = 3");
}

#[test]
fn just_over_a_millimetre_stays() {
    let web = 1.1e-3;
    let out = check(&wall(), vec![window([2.0, 3.0], [1.0, 2.0]), window([3.0 + web, 4.0], [1.0, 2.0])], 8.4 + 0.3 * web);
    assert_eq!(topology(&out), (1, -2), "two holes");
    let out = check(&wall(), vec![hole([2.0, -1.0, 1.0], [3.0, 0.3 - web, 2.0])], 8.7 + web);
    assert_eq!(topology(&out), (1, 2), "a niche, not a hole");
}

/// Under half a step of the kernel grid it is rounding, and the solid is closed.
#[test]
fn a_web_of_8_micrometres_leaves_no_gap() {
    for web in [8.0e-6, 1.0e-6, -1.0e-6, -8.0e-6] {
        check(&wall(), vec![window([2.0, 3.0], [1.0, 2.0]), window([3.0 + web, 4.0], [1.0, 2.0])], 8.4);
        check(&wall(), vec![hole([2.0, -1.0, 1.0], [3.0, 0.3 - web, 2.0])], 8.7);
    }
}

/// From there to a millimetre, whether it is material or rounding is not for this cut
/// to say: between two windows, behind a niche, and where a niche goes that far
/// past the back.
#[test]
fn under_a_millimetre_is_refused() {
    for web in [9.0e-4, 5.0e-4, 1.0e-4, 1.6e-5] {
        for web in [web, -web] {
            let post = vec![window([2.0, 3.0], [1.0, 2.0]), window([3.0 + web, 4.0], [1.0, 2.0])];
            assert!(cut_some(&wall(), post).is_none(), "{web} between two windows");
            let niche = vec![hole([2.0, -1.0, 1.0], [3.0, 0.3 - web, 2.0])];
            assert!(cut_some(&wall(), niche).is_none(), "{web} behind a niche");
        }
    }
}

/// Two openings meeting along one edge give that edge four faces, and only it.
#[test]
fn windows_meeting_at_an_edge_only() {
    let out = check_touching(&wall(), vec![window([2.0, 3.0], [1.0, 2.0]), window([3.0, 3.5], [2.0, 2.5])], 8.625);
    let shared = shared_edges(&out);
    assert_eq!(shared.len(), 1, "{shared:?}");
    assert!(shared[0].iter().all(|p| p[0] == 3.0 && p[2] == 2.0), "{shared:?}");
}

#[test]
fn a_door_leaves_no_threshold() {
    let out = check(&wall(), vec![window([2.0, 3.0], [0.0, 2.1])], 8.37);
    assert_eq!(topology(&out), (1, 2), "a notch, not a hole");
}

#[test]
fn recesses_back_to_back() {
    let recess = |lo, hi| hole([2.0, lo, 1.0], [3.0, hi, 2.0]);
    let apart = check(&wall(), vec![recess(0.0, 0.1), recess(0.2, 0.3)], 8.8);
    assert_eq!(topology(&apart), (1, 2));
    let meeting = check(&wall(), vec![recess(0.0, 0.15), recess(0.15, 0.3)], 8.7);
    assert_eq!(topology(&meeting), (1, 0), "no membrane between the two");
}

#[test]
fn a_recess_across_a_window() {
    check(&wall(), vec![hole([2.0, 0.0, 1.0], [4.0, 0.1, 2.0]), window([3.0, 5.0], [1.0, 2.0])], 8.3);
}

#[test]
fn an_opening_can_split_the_wall_or_leave_only_its_ends() {
    let split = check(&wall(), vec![window([4.0, 5.0], [-1.0, 4.0])], 8.1);
    assert_eq!(topology(&split), (2, 4));
    let posts = check(&wall(), vec![window([0.2, 9.8], [-1.0, 4.0])], 0.36);
    assert_eq!(topology(&posts), (2, 4));
}

#[test]
fn a_passage_at_45_degrees() {
    let h = 0.5f64.sqrt();
    // One metre wide, along (h, h), through (5, 0.15).
    let corner = |along: f64, across: f64| [5.0 + h * (along - across), 0.15 + h * (along + across), 1.0];
    let ring = [corner(-2.0, -0.5), corner(2.0, -0.5), corner(2.0, 0.5), corner(-2.0, 0.5)];
    check(&wall(), vec![shape(prism(&ring, [0.0, 0.0, 1.0]))], 9.0 - 0.3 / h);
}

/// The wall is turned by 2e-6 rad: its face is 0 to 20 um outside the plane the
/// opening ends on, but 4 to 6 um over the opening itself. That is flush. Turned
/// ten times as far, it is 40 to 60 um there, neither flush nor apart.
#[test]
fn flushness_is_read_at_the_opening_not_at_the_walls_far_end() {
    for (turn, taken) in [(0.0, true), (2.0e-6, true), (2.0e-5, false)] {
        let out = |x: f64| -turn * x;
        let ring = [[0.0, out(0.0), 0.0], [10.0, out(10.0), 0.0], [10.0, 0.3 + out(10.0), 0.0], [0.0, 0.3 + out(0.0), 0.0]];
        let turned = prism(&ring, [0.0, 0.0, 3.0]);
        let cut = cut_some(&turned, vec![hole([2.0, 0.0, 1.0], [3.0, 1.0, 2.0])]);
        assert_eq!(cut.is_some(), taken, "turned by {turn}");
        assert!(cut.is_none_or(|(mesh, _)| topology(&mesh) == (1, 0)), "one hole");
    }
}

#[test]
fn a_thin_strip_survives_ten_kilometres_out() {
    let x = 10_000.0;
    let far = block([x, 0.0, 0.0], [x + 10.0, 0.3, 3.0]);
    let at = |z| window([x + 2.0, x + 3.0], z);
    let out = check(&far, vec![at([1.0, 2.0]), at([2.003, 2.5])], 9.0 - 0.3 - 0.3 * 0.497);
    assert_eq!(topology(&out), (1, -2), "the 3 mm strip stays");
}

#[test]
fn a_sloped_wall_top() {
    let ring = [[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 0.0, 5.0], [0.0, 0.0, 3.0]];
    check(&prism(&ring.map(|p| [p[0], 0.3, p[2]]), [0.0, -0.3, 0.0]), vec![window([4.0, 6.0], [3.0, 6.0])], 11.4);
}

#[test]
fn a_vertical_shaft_through_a_sloped_slab() {
    let rise = 30.0f64.to_radians().tan();
    let ring = [[0.0, 0.0, 0.0], [10.0, 0.0, 10.0 * rise], [10.0, 10.0, 10.0 * rise], [0.0, 10.0, 0.0]];
    let up = 0.2 / 30.0f64.to_radians().cos();
    let slab = prism(&ring, [0.0, 0.0, up]);
    // One of its 100 square metres in plan; the slab itself is f32-rounded.
    let left = signed_volume(&slab) * 0.99;
    assert!((left - 22.863_07).abs() < 1.0e-4);
    check(&slab, vec![hole([4.0, 4.0, -5.0], [5.0, 5.0, 15.0])], left);
}

#[test]
fn four_trenches_free_a_core() {
    let slab = block([0.0; 3], [10.0, 10.0, 1.0]);
    let trench = |x: [f64; 2], y: [f64; 2]| hole([x[0], y[0], -1.0], [x[1], y[1], 2.0]);
    let around = vec![
        trench([2.0, 8.0], [2.0, 3.0]),
        trench([2.0, 8.0], [7.0, 8.0]),
        trench([2.0, 3.0], [2.0, 8.0]),
        trench([7.0, 8.0], [2.0, 8.0]),
    ];
    let out = check(&slab, around, 100.0 - 36.0 + 16.0);
    assert_eq!(topology(&out), (2, 2), "a frame with a hole and a loose core");
}

/// Ring sector of `n` facets, 0.3 m thick, 3 m high, inner radius 10 m.
fn arc(n: usize) -> (Mesh, f64) {
    let at = |r: f64, i: usize| {
        let a = i as f64 / n as f64;
        [r * a.cos(), r * a.sin(), 0.0]
    };
    let ring: Vec<P> = (0..=n).map(|i| at(10.3, i)).chain((0..=n).rev().map(|i| at(10.0, i))).collect();
    let area = 0.5 * n as f64 * (1.0 / n as f64).sin() * (10.3 * 10.3 - 100.0);
    let m = ring.len() as u32;
    let mut mesh = prism(&ring, [0.0, 0.0, 3.0]);
    // The ends are not convex: quads between the two arcs instead of a fan.
    mesh.indices.drain(..6 * (m as usize - 2));
    for i in 0..n as u32 {
        let (a, b, c, d) = (i, i + 1, m - 2 - i, m - 1 - i);
        mesh.indices.extend([a, c, b, a, d, c, m + a, m + b, m + c, m + a, m + c, m + d]);
    }
    (mesh, area * 3.0)
}

#[test]
fn a_window_across_many_facets_of_an_arc() {
    for n in [30, 300] {
        let (host, volume) = arc(n);
        // Between two radii through facet corners, so the piece is n/10 facets.
        let step = |r: f64, i: usize| { let a = i as f64 / n as f64; [r * a.cos(), r * a.sin(), 1.0] };
        let (i, j) = (n * 4 / 10, n * 5 / 10);
        let ring = [step(8.0, i), step(12.0, i), step(12.0, j), step(8.0, j)];
        check(&host, vec![shape(prism(&ring, [0.0, 0.0, 1.0]))], volume - volume / 3.0 / 10.0);
    }
}

#[test]
fn a_grid_of_windows_costs_no_correctness() {
    let host = block([0.0; 3], [40.0, 0.3, 40.0]);
    let openings: Vec<_> = (0..100)
        .map(|i| ((i % 10) as f64 * 4.0 + 1.0, (i / 10) as f64 * 4.0 + 1.0))
        .map(|(x, z)| window([x, x + 2.0], [z, z + 2.0]))
        .collect();
    let out = check(&host, openings, 0.3 * (1600.0 - 400.0));
    assert_eq!(topology(&out), (1, 2 - 200));
}

#[test]
fn the_order_of_openings_and_the_run_change_nothing_that_matters() {
    let list = || vec![window([2.0, 4.0], [1.0, 2.0]), window([3.0, 5.0], [1.5, 2.5]), window([7.0, 8.0], [0.0, 2.0])];
    let one = check(&wall(), list(), 7.35);
    let again = check(&wall(), list(), 7.35);
    assert_eq!((&one.positions, &one.indices), (&again.positions, &again.indices));
    let mut turned = list();
    turned.reverse();
    let other = check(&wall(), turned, 7.35);
    assert_eq!(one.triangle_count(), other.triangle_count());
}

/// Two bodies in one host, one behind the other; the recess is in the second.
#[test]
fn a_body_the_opening_does_not_reach_is_returned_bit_for_bit() {
    let mut host = block([0.0; 3], [10.0, 0.2, 3.0]);
    host.merge(&block([0.0, 0.2, 0.0], [10.0, 0.3, 3.0]));
    // The two bodies touch, so the edges of the face between them have four
    // faces, two of each body. Each body by itself must be a plain solid.
    let out = check_touching(&host, vec![hole([2.0, 0.25, 1.0], [3.0, 0.4, 2.0])], 9.0 - 0.05);
    let first = 24;
    assert_eq!(out.positions[..first], host.positions[..first]);
    assert_eq!(out.indices[..36], host.indices[..36]);
    for (range, volume) in [(0..12, 6.0), (12..out.triangle_count(), 2.95)] {
        let body = part(&out, range);
        assert!(crate::exact_topology::strict_closed_mesh(&body));
        assert_eq!(shared_edges(&body), Vec::<[P; 2]>::new());
        assert!((signed_volume(&body) - volume).abs() < 2.0e-5);
    }
}

#[test]
fn an_opening_that_swallows_the_wall_goes_to_the_exact_kernel() {
    assert!(cut_some(&wall(), vec![window([-1.0, 11.0], [-1.0, 4.0])]).is_none());
}
