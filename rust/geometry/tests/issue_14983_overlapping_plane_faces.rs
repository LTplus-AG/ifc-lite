// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14983: some exporters write a plane face with an opening as two filled
//! faces on top of each other. Where the edge loops prove the opening and both
//! faces name the same plane, it is cut. Any other such solid keeps all its
//! faces, its even steps and its open seams: closed, the per-element pass would
//! turn the two faces against each other and they would flicker.

use ifc_lite_geometry::mesh_check::{signed_volume, Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::Mesh;
use std::f64::consts::{PI, TAU};

#[path = "fixtures/advanced_solid.rs"]
#[allow(dead_code)] // Several test files share it, and none uses all of it.
mod solid;
use solid::{reversed, Ring, Round, Senses, Solid};

fn triangles(mesh: &Mesh) -> impl Iterator<Item = [[f64; 3]; 3]> + '_ {
    mesh.indices.chunks_exact(3).map(|t| {
        [0, 1, 2].map(|k| {
            let at = 3 * t[k] as usize;
            [0, 1, 2].map(|axis| f64::from(mesh.positions[at + axis]) + mesh.origin[axis])
        })
    })
}

/// Upward and downward area of the faces at height `z`.
fn areas(mesh: &Mesh, z: f64) -> (f64, f64) {
    let (mut up, mut down) = (0.0, 0.0);
    for [a, b, c] in triangles(mesh).filter(|t| t.iter().all(|p| (p[2] - z).abs() < 2e-6)) {
        let area = 0.5 * ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
        if area > 0.0 {
            up += area;
        } else {
            down -= area;
        }
    }
    (up, down)
}

/// Triangles of the round wall of radius `r` about the middle.
fn wall(mesh: &Mesh, r: f64) -> usize {
    let on_wall = |p: &[f64; 3]| (p[0].hypot(p[1]) - r).abs() < 1e-5;
    triangles(mesh).filter(|t| t.iter().all(on_wall) && t.iter().any(|p| p[2] != t[0][2])).count()
}

/// How the top of a plate with a recess is given.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Top {
    /// One face with a hole.
    Hole,
    /// Two filled faces on one plane.
    Doubled,
    /// Two filled faces, each on a plane of its own at the same place.
    TwoPlanes,
}

/// The top or bottom face of a plate, and the face that fills its recess.
fn cover(s: &mut Solid, up: bool, edge: &Ring, rim: &Ring, top: Top) {
    let way = |ring: &Ring, up: bool| if up { ring.edges.clone() } else { reversed(&ring.edges) };
    let plane = s.level(edge.z, up);
    if top == Top::Hole {
        s.holed(plane, &way(edge, up), &way(rim, !up));
        return;
    }
    s.filled(plane, &way(edge, up), true);
    let plane = if top == Top::Doubled { plane } else { s.level(edge.z, up) };
    s.filled(plane, &way(rim, !up), false);
}

const HALF: f64 = 0.2;
const TURN: f64 = 0.02;
const RECESS: f64 = 0.1;

/// A plate 0.1 m thick with a round recess 0.03 m deep in its top and, if `below`
/// is given, another one in its bottom.
fn plate(top: Top, below: Option<Top>, round: Round, senses: Senses) -> Mesh {
    let mut s = Solid::new();
    s.senses = senses;
    let (low, high) = (s.square(0.0, HALF, TURN), s.square(0.1, HALF, TURN));
    let (floor, rim) = (s.circle(0.07, 0.0, RECESS, 1), s.circle(0.1, 0.0, RECESS, 1));
    s.walls(&low, &high, false, Round::Cylinder);
    cover(&mut s, true, &high, &rim, top);
    s.walls(&floor, &rim, true, round);
    let plane = s.level(0.07, true);
    s.filled(plane, &floor.edges, true);
    match below {
        None => {
            let plane = s.level(0.0, false);
            s.filled(plane, &reversed(&low.edges), true);
        }
        Some(bottom) => {
            let (rim, floor) = (s.circle(0.0, 0.0, RECESS, 1), s.circle(0.03, 0.0, RECESS, 1));
            cover(&mut s, false, &low, &rim, bottom);
            s.walls(&rim, &floor, true, round);
            let plane = s.level(0.03, false);
            s.filled(plane, &reversed(&floor.edges), true);
        }
    }
    s.mesh()
}

/// The shape of the ledge in a socket's recess.
#[derive(Clone, Copy, Debug)]
enum Ledge {
    /// A ring of even width.
    Round,
    /// Its hole reaches its own outer edge at two corners, as in `#164535`, the
    /// ledge of `#164868` in ISSUE_159.
    Touching,
}

const MOUTH: f64 = 0.020;
const WELL: f64 = 0.018;

/// The parts of a wall socket, with the bounds and directions that its
/// exporter gives them: a front plate 62 mm wide on a body 64 mm wide, a round
/// recess through both and two pin holes in its floor. Where two parts meet,
/// each fills the common plane, and the recess and pins have lids. The ledge of
/// the recess lies in the plane where the parts meet, but names one of its own.
fn socket(ledge: Ledge) -> Mesh {
    let mut s = Solid::new();
    let (front, back) = (s.square(0.0, 0.031, 0.001), s.square(-0.001, 0.031, 0.001));
    let (body, far) = (s.square(-0.001, 0.032, 0.002), s.square(-0.011, 0.032, 0.002));
    let (mouth, step) = (s.circle(0.0, 0.0, MOUTH, 2), s.circle(-0.001, 0.0, MOUTH, 2));
    let mut well = |z: f64| match ledge {
        Ledge::Round => s.circle(z, 0.0, WELL, 2),
        Ledge::Touching => s.ring(z, &[(MOUTH, 0.), (0., WELL), (-MOUTH, 0.), (0., -WELL)], vec![None; 4]),
    };
    let (well, floor) = (well(-0.001), well(-0.010));
    let plane = s.level(0.0, true);
    s.holed(plane, &front.edges, &reversed(&mouth.edges));
    s.walls(&back, &front, false, Round::Cylinder);
    let plane = s.level(-0.001, true);
    s.filled(plane, &reversed(&back.edges), true);
    s.filled(plane, &body.edges, false);
    s.walls(&far, &body, false, Round::Cylinder);
    let bottom = s.level(-0.011, false);
    s.filled(bottom, &reversed(&far.edges), false);
    s.walls(&step, &mouth, true, Round::Cylinder);
    let plane = s.level(-0.001, true);
    s.holed(plane, &step.edges, &reversed(&well.edges));
    s.walls(&floor, &well, true, Round::Cylinder);
    let inside = s.level(-0.010, true);
    s.filled(inside, &floor.edges, false);
    for (x, outer) in [(-0.0095, true), (0.0095, false)] {
        let (inner, end) = (s.circle(-0.010, x, PIN, 2), s.circle(-0.011, x, PIN, 2));
        s.walls(&end, &inner, true, Round::Cylinder);
        s.filled(inside, &reversed(&inner.edges), outer);
        s.filled(bottom, &end.edges, outer);
    }
    s.mesh()
}

const PIN: f64 = 0.0025;

/// The area of a square of half width `h` whose corners are rounded with `r`.
fn square(h: f64, r: f64) -> f64 {
    4.0 * h * h - (4.0 - PI) * r * r
}

fn assert_closed(what: &str, mesh: &Mesh, volume: f64) {
    let edges = EdgeLedger::build(mesh, VertexKey::GridMul(1e6), Degenerate::Reject);
    assert!(!edges.rejected() && !edges.is_empty(), "{what}: empty or collapsed");
    let open = edges.unbalanced().count();
    assert!(edges.strictly_paired(), "{what}: {open} edges without a partner");
    let got = signed_volume(mesh) / volume;
    assert!((got - 1.0).abs() < 2e-3, "{what}: {got} of its volume");
}

/// The volume of the plate with this many recesses. The steps of a round wall
/// take in less than its circle.
fn plate_volume(recesses: f64) -> f64 {
    let step = TAU / 37.0;
    0.1 * square(HALF, TURN) - recesses * 0.03 * PI * RECESS * RECESS * step.sin() / step
}

#[test]
fn issue_14983_an_opening_given_as_a_filled_face_is_cut() {
    for round in [Round::Cylinder, Round::Revolution] {
        for senses in [Senses::Wrong, Senses::Backward, Senses::Forward] {
            for top in [Top::Hole, Top::Doubled] {
                let what = format!("{round:?} {senses:?} {top:?}");
                let mesh = plate(top, None, round, senses);
                assert_closed(&what, &mesh, plate_volume(1.0));
                let (up, down) = areas(&mesh, 0.1);
                let area = square(HALF, TURN) - PI * RECESS * RECESS;
                assert!((up / area - 1.0).abs() < 0.01 && down < 1e-6, "{what}: {up} m2 up and {down} m2 down");
                assert_eq!(wall(&mesh, RECESS), 74, "{what}: the wall steps with its rims, 37 round a full turn");
            }
            let both = plate(Top::Doubled, Some(Top::Doubled), round, senses);
            assert_closed(&format!("{round:?} {senses:?}, two recesses"), &both, plate_volume(2.0));
        }
    }
}

/// Filled faces on two planes, even at one place, prove no opening: the solid
/// keeps its faces and its even steps.
#[test]
fn issue_14983_faces_on_planes_of_their_own_stay() {
    for (round, count) in [(Round::Cylinder, 64), (Round::Revolution, 72)] {
        let mesh = plate(Top::TwoPlanes, None, round, Senses::Wrong);
        let (up, down) = areas(&mesh, 0.1);
        assert!(up > 0.19 && down < 1e-6, "{round:?}: {up} m2 up and {down} m2 down in the top plane");
        assert_eq!(wall(&mesh, RECESS), count, "{round:?}: the wall keeps its even steps");
    }
}

/// One doubled face of two is proven: both stay.
#[test]
fn issue_14983_a_solid_is_cut_as_a_whole_or_not_at_all() {
    for (top, bottom) in [(Top::Doubled, Top::TwoPlanes), (Top::TwoPlanes, Top::Doubled)] {
        let mesh = plate(top, Some(bottom), Round::Cylinder, Senses::Wrong);
        let (stays, _) = areas(&plate(Top::TwoPlanes, Some(Top::TwoPlanes), Round::Cylinder, Senses::Wrong), 0.1);
        let ((up, _), (_, down)) = (areas(&mesh, 0.1), areas(&mesh, 0.0));
        assert!((up - stays).abs() < 1e-9 && (down - stays).abs() < 1e-6, "{top:?} {bottom:?}: {up} and {down} m2");
        assert_eq!(wall(&mesh, RECESS), 2 * 64, "{top:?} {bottom:?}: the walls keep their even steps");
    }
}

#[test]
fn issue_14983_the_parts_of_a_socket_open() {
    let (front, body, far) = (square(0.031, 0.001), square(0.032, 0.002), PI * PIN * PIN);
    for (ledge, hole) in [(Ledge::Round, PI * WELL * WELL), (Ledge::Touching, 2.0 * MOUTH * WELL)] {
        let mesh = socket(ledge);
        let volume = 0.001 * (front - PI * MOUTH * MOUTH) + 0.010 * body - 0.009 * hole - 0.001 * 2.0 * far;
        assert_closed(&format!("{ledge:?}"), &mesh, volume);
        // Between the parts, the rim of the body and the whole ledge face up.
        let (up, down) = areas(&mesh, -0.001);
        let area = body - front + PI * MOUTH * MOUTH - hole;
        assert!((up / area - 1.0).abs() < 0.02 && down < 1e-9, "{ledge:?}: {up} m2 up and {down} m2 down, not {area}");
        let (up, down) = areas(&mesh, -0.011);
        assert!((down / (body - 2.0 * far) - 1.0).abs() < 0.01 && up < 1e-9, "{ledge:?}: {up} m2 up and {down} m2 down");
    }
}

/// A block with round corners as a surface model. Its four flat walls are
/// polygons, and one of them has an `opening` written as a filled polygon.
fn block(opening: bool) -> Mesh {
    let mut s = Solid::new();
    let (low, high) = (s.square(0.0, 0.2, 0.02), s.square(0.1, 0.2, 0.02));
    let (bottom, top) = (s.level(0.0, false), s.level(0.1, true));
    s.filled(bottom, &reversed(&low.edges), true);
    s.filled(top, &high.edges, true);
    let first = s.faces.len();
    s.walls(&low, &high, false, Round::Cylinder);
    for i in (0..8).step_by(2) {
        s.faces[first + i] = s.plain([low.points[i], low.points[i + 1], high.points[i + 1], high.points[i]]);
    }
    if opening {
        let corners = [(-0.05, 0.03), (0.05, 0.03), (0.05, 0.07), (-0.05, 0.07)].map(|(y, z)| s.point(0.2, y, z));
        let face = s.plain(corners);
        s.faces.push(face);
    }
    s.mesh_as("IFCSHELLBASEDSURFACEMODEL((#21))", "SurfaceModel")
}

#[test]
fn issue_14983_polygons_on_top_of_each_other_count_as_well() {
    let corner = |mesh: &Mesh| {
        let on_corner = |p: &[f64; 3]| p[0] > 0.1799 && p[1] > 0.1799 && ((p[0] - 0.18).hypot(p[1] - 0.18) - 0.02).abs() < 1e-5;
        triangles(mesh).filter(|t| t.iter().all(on_corner) && t.iter().any(|p| p[2] != t[0][2])).count()
    };
    assert_eq!(corner(&block(false)), 2 * 10, "a round corner steps with its edges");
    assert_eq!(corner(&block(true)), 2 * 9 * 3, "under a doubled wall it keeps its even steps");
}

/// A slab whose recess leaves a wall of `wall` metres. Its two sides are never a
/// face and its opening, however thin it is.
fn slab(half: f64, wall: f64) -> Mesh {
    let mut s = Solid::new();
    let square = |s: &mut Solid, z: f64, h: f64| s.ring(z, &[(h, -h), (h, h), (-h, h), (-h, -h)], vec![None; 4]);
    let (low, high) = (square(&mut s, 0.0, half), square(&mut s, 1.0, half));
    let (rim, ceiling) = (square(&mut s, 0.0, 0.6 * half), square(&mut s, 1.0 - wall, 0.6 * half));
    s.walls(&low, &high, false, Round::Cylinder);
    s.walls(&rim, &ceiling, true, Round::Cylinder);
    let (top, bottom, inside) = (s.level(1.0, true), s.level(0.0, false), s.level(1.0 - wall, false));
    s.filled(top, &high.edges, true);
    s.holed(bottom, &reversed(&low.edges), &rim.edges);
    s.filled(inside, &reversed(&ceiling.edges), true);
    s.mesh()
}

#[test]
fn issue_14983_a_thin_wall_keeps_both_its_sides() {
    // 1 mm in a slab of 1 m, and 5 micrometres in one of 10 m.
    for (half, wall) in [(0.5, 1e-3), (5.0, 5e-6)] {
        let mesh = slab(half, wall);
        let (whole, recess) = (4.0 * half * half, 4.0 * 0.36 * half * half);
        let at = |from: f64, to: f64| {
            let mut area = 0.0;
            for [a, b, c] in triangles(&mesh).filter(|t| t.iter().all(|p| (from..to).contains(&p[2]))) {
                area += 0.5 * ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
            }
            area
        };
        let (top, ceiling) = (at(1.0 - wall / 2.0, 1.1), at(1.0 - 1.5 * wall, 1.0 - wall / 2.0));
        assert!((top / whole - 1.0).abs() < 1e-6, "{wall}: {top} m2 on top of {whole}");
        assert!((ceiling / -recess - 1.0).abs() < 1e-6, "{wall}: {ceiling} m2 under it of {recess}");
        assert_closed(&format!("{wall} m wall"), &mesh, whole - recess * (1.0 - wall));
    }
}
