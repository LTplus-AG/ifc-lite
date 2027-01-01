// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The tunnel cut: round openings through two flat faces, in one step (#16016).

use super::*;
use crate::extrusion::extrude_profile;
use crate::mesh_check::{directed_closed, directed_closed_exact, signed_volume};
use crate::profile::Profile2D;
use crate::Point3;
use nalgebra::Point2;
use nalgebra::{Matrix4, Rotation3, Vector3};

const CORNERS: usize = 128;
const RADIUS: f64 = 0.2;
const FLOOR: f64 = 0.0;

fn ring(centre: [f64; 2], corners: usize, radius: f64) -> Vec<Point2<f64>> {
    (0..corners)
        .map(|i| {
            let (sin, cos) = (std::f64::consts::TAU * i as f64 / corners as f64).sin_cos();
            Point2::new(centre[0] + radius * cos, centre[1] + radius * sin)
        })
        .collect()
}

fn rect(lo: [f64; 2], hi: [f64; 2]) -> Vec<Point2<f64>> {
    vec![Point2::new(lo[0], lo[1]), Point2::new(hi[0], lo[1]), Point2::new(hi[0], hi[1]), Point2::new(lo[0], hi[1])]
}

/// `outline` swept from z = `from` to z = `to`, then turned about the x axis.
fn sweep(outline: Vec<Point2<f64>>, from: f64, to: f64, turn: f64) -> Mesh {
    let place = Rotation3::from_axis_angle(&Vector3::x_axis(), turn).to_homogeneous()
        * Matrix4::new_translation(&Vector3::new(0.0, 0.0, from));
    extrude_profile(&Profile2D::new(outline), to - from, Some(place)).unwrap()
}

fn cutter(mesh: Mesh, turn: f64) -> CutterKind {
    let (lo, hi) = mesh.bounds();
    let depth = Rotation3::from_axis_angle(&Vector3::x_axis(), turn) * Vector3::z();
    CutterKind::NonRectangular(mesh, lo.cast(), hi.cast(), Some(depth))
}

fn round(centre: [f64; 2], from: f64, to: f64, turn: f64) -> CutterKind {
    cutter(sweep(ring(centre, CORNERS, RADIUS), from, to, turn), turn)
}

fn context(openings: Vec<CutterKind>) -> VoidContext {
    VoidContext { openings: openings.clone(), merged_openings: openings, param: None, bool2d: None }
}

fn polygon(corners: usize, radius: f64) -> f64 {
    corners as f64 / 2.0 * radius * radius * (std::f64::consts::TAU / corners as f64).sin()
}

/// A row of openings 0.6 m apart through a 0.3 m plate, in any position. The
/// row runs up the plate, so in a turned one the openings' boxes overlap.
fn cut_row(count: usize, turn: f64) -> (Mesh, Mesh) {
    let length = 0.6 * count as f64 + 0.4;
    let host = sweep(rect([0.0, 0.0], [1.0, length]), 0.0, 0.3, turn);
    let openings = (0..count).map(|i| round([0.5, 0.5 + 0.6 * i as f64], -0.5, 0.8, turn)).collect();
    let (cut, rest) = try_cut(&host, &context(openings), FLOOR).expect("a clean row of round openings");
    assert!(rest.is_none());
    (host, cut)
}

#[test]
fn a_row_of_round_openings_keeps_every_corner_and_no_extra_triangle() {
    for turn in [0.0, std::f64::consts::FRAC_PI_2, 0.4, std::f64::consts::FRAC_PI_4, 2.0, 4.0] {
        for count in [1, 8, 40] {
            let (host, cut) = cut_row(count, turn);
            assert!(directed_closed(&cut), "{count} openings, turned {turn}");
            // Per face: corners + 2 * holes - 2. Then the walls and four sides.
            let face = 4 + CORNERS * count + 2 * count - 2;
            assert_eq!(cut.triangle_count(), 2 * face + 2 * CORNERS * count + 8, "{count}, turned {turn}");
            let removed = signed_volume(&host) - signed_volume(&cut);
            let expected = 0.3 * polygon(CORNERS, RADIUS) * count as f64;
            assert!((removed - expected).abs() < 1e-4 * expected, "{removed} for {expected}, turned {turn}");
        }
    }
}

/// The gable walls of AC20-FZK-Haus have mitred ends, so they are no sweep
/// through their thickness: the back face is shorter than the front one.
#[test]
fn a_wall_with_mitred_ends_is_cut_and_its_ends_stay_as_they_are() {
    let mut host = sweep(rect([0.0, 0.0], [3.0, 1.0]), 0.0, 0.3, 0.0);
    for p in host.positions.chunks_exact_mut(3).filter(|p| p[2] > 0.0) {
        p[0] = if p[0] > 1.0 { 2.7 } else { 0.3 };
    }
    let (cut, rest) = try_cut(&host, &context(vec![round([1.5, 0.5], -0.1, 0.4, 0.0)]), FLOOR).unwrap();
    assert!(rest.is_none() && directed_closed(&cut));
    let corners = |mesh: &Mesh| {
        let mut ends: Vec<[u32; 3]> = mesh.positions.chunks_exact(3)
            .filter(|p| p[0] < 0.5 || p[0] > 2.5)
            .map(|p| [p[0].to_bits(), p[1].to_bits(), p[2].to_bits()])
            .collect();
        ends.sort_unstable();
        ends.dedup();
        ends
    };
    assert_eq!(corners(&cut), corners(&host));
    let removed = signed_volume(&host) - signed_volume(&cut);
    assert!((removed - 0.3 * polygon(CORNERS, RADIUS)).abs() < 1e-5, "{removed}");
}

/// Half of an opening, whose cap at `seam` is a fan about its corner `first`.
fn half(centre: [f64; 2], from: f64, to: f64, seam: f64, first: usize) -> Mesh {
    let outline = ring(centre, CORNERS, RADIUS);
    let mut mesh = sweep(outline.clone(), from, to, 0.0);
    let z = seam as f32;
    for p in mesh.positions.chunks_exact_mut(3).filter(|p| (p[2] - z).abs() < 1e-6) {
        p[2] = z;
    }
    let flat = |t: &[u32]| t.iter().all(|&i| mesh.positions[3 * i as usize + 2] == z);
    let sides: Vec<u32> = mesh.indices.chunks_exact(3).filter(|t| !flat(t)).flatten().copied().collect();
    assert_eq!(mesh.indices.len() - sides.len(), 3 * (CORNERS - 2));
    mesh.indices = sides;
    let (up, base) = (seam == to, (mesh.positions.len() / 3) as u32);
    for p in outline {
        mesh.positions.extend([p.x as f32, p.y as f32, z]);
        mesh.normals.extend([0.0, 0.0, if up { 1.0 } else { -1.0 }]);
    }
    let corner = |i: usize| base + ((first + i) % CORNERS) as u32;
    for i in 1..CORNERS - 1 {
        let (a, b) = if up { (i, i + 1) } else { (i + 1, i) };
        mesh.indices.extend([corner(0), corner(a), corner(b)]);
    }
    assert!(directed_closed(&mesh));
    mesh
}

/// An opening in two halves that meet at `up` and `down`.
fn split(centre: [f64; 2], [up, down]: [f64; 2], fans: [usize; 2]) -> CutterKind {
    let mut halves = half(centre, -0.3, up, up, fans[0]);
    halves.merge(&half(centre, down, 0.6, down, fans[1]));
    cutter(halves, 0.0)
}

/// The two half-solids of one FZK window arrive as one mesh with a seam. The
/// caps there cover one another, also if they are not made of the same triangles.
#[test]
fn an_opening_in_two_halves_is_one_tunnel() {
    let host = sweep(rect([0.0, 0.0], [2.0, 1.0]), 0.0, 0.3, 0.0);
    for fans in [[0, 0], [0, 40], [64, 0]] {
        let opening = split([1.0, 0.5], [0.125, 0.125], fans);
        let (cut, rest) = try_cut(&host, &context(vec![opening]), FLOOR).unwrap_or_else(|| panic!("{fans:?}"));
        assert!(rest.is_none() && directed_closed(&cut));
        assert_eq!(cut.triangle_count(), 2 * (4 + CORNERS) + 2 * CORNERS + 8, "{fans:?}");
    }
}

#[test]
fn openings_that_do_not_run_clear_through_come_back() {
    let host = sweep(rect([0.0, 0.0], [4.0, 1.0]), 0.0, 0.3, 0.0);
    let clear = || round([0.5, 0.5], -0.1, 0.4, 0.0);
    let cases = [
        ("ends half a millimetre before the far face", vec![round([2.0, 0.5], 0.0005, 0.4, 0.0)]),
        ("within the material", vec![round([2.0, 0.5], 0.1, 0.2, 0.0)]),
        ("leaning away from its own direction", vec![reshaped([2.0, 0.5], |p| if p[2] > 0.1 { p[0] += 0.001 })]),
        ("wider in the middle", vec![reshaped([2.0, 0.5], |p| if p[2] == 0.125 { p[0] += 0.0001 * (p[0] - 2.0).signum() })]),
        ("a recess over the edge", vec![round([2.0, 0.9], 0.1, 0.4, 0.0)]),
        ("five micrometres from the edge", vec![round([2.0, 0.200_005], -0.1, 0.4, 0.0)]),
        ("cutting the host in two", vec![cutter(sweep(ring([2.5, 0.5], CORNERS, 0.7), -0.1, 0.4, 0.0), 0.0)]),
        ("in two halves with a tenth of a millimetre between", vec![split([2.0, 0.5], [0.125, 0.1251], [0, 0])]),
        ("beside the host", vec![round([9.0, 0.5], -0.1, 0.4, 0.0)]),
        ("a corner on the edge of a box", vec![round([2.0, 0.5], -0.1, 0.4, 0.0), cutter(sweep(rect([2.2, 0.4], [2.5, 0.6]), -0.1, 0.4, 0.0), 0.0)]),
        ("five micrometres beside a box", vec![round([2.0, 0.5], -0.1, 0.4, 0.0), cutter(sweep(rect([2.200_005, 0.4], [2.5, 0.6]), -0.1, 0.4, 0.0), 0.0)]),
        ("overlapping, one of them a recess", vec![round([2.0, 0.5], -0.1, 0.4, 0.0), round([2.2, 0.5], 0.1, 0.4, 0.0)]),
        ("overlapping, one of them a recess over the edge", vec![round([2.0, 0.7], -0.1, 0.4, 0.0), round([2.2, 0.9], 0.1, 0.4, 0.0)]),
    ];
    for (name, others) in cases {
        assert!(try_cut(&host, &context(others.clone()), FLOOR).is_none(), "{name} alone");
        let count = others.len();
        let all = std::iter::once(clear()).chain(others).collect();
        let (cut, rest) = try_cut(&host, &context(all), FLOOR).expect(name);
        assert_eq!(rest.expect(name).merged_openings.len(), count, "{name}");
        assert!(directed_closed(&cut), "{name}");
    }
}

/// What two circles of one radius share at a distance.
fn lens_of(radius: f64, distance: f64) -> f64 {
    let half = distance / 2.0;
    2.0 * (radius * radius * (half / radius).acos() - half * (radius * radius - half * half).sqrt())
}

/// An opening over the edge changes the outline of a host that is a straight
/// sweep itself. A host that is none keeps its route.
#[test]
fn openings_over_the_edge_change_the_outline_of_a_straight_host() {
    let circle = polygon(CORNERS, RADIUS);
    // An arched door on the base of the wall: 1 m wide, 1 m up to the arch.
    let mut door = vec![Point2::new(1.0, 0.0), Point2::new(2.0, 0.0)];
    door.extend((0..=64).map(|i| {
        let (sin, cos) = (std::f64::consts::PI * i as f64 / 64.0).sin_cos();
        Point2::new(1.5 + 0.5 * cos, 1.0 + 0.5 * sin)
    }));
    let arch = 1.0 + 0.5 * polygon(128, 0.5);
    for turn in [0.0, 0.4, 2.0] {
        let host = sweep(rect([0.0, 0.0], [4.0, 2.0]), 0.0, 0.3, turn);
        let door = || cutter(sweep(door.clone(), -0.1, 0.4, turn), turn);
        let at = |x: f64, y: f64| round([x, y], -0.1, 0.4, turn);
        for (name, openings, removed) in [
            ("a door", vec![door()], arch),
            ("half a circle", vec![at(3.0, 2.0)], circle / 2.0),
            ("a quarter", vec![at(4.0, 2.0)], circle / 4.0),
            ("flush with the outside", vec![round([3.0, 2.0], 0.0, 0.3, turn)], circle / 2.0),
            ("a door and a clean one", vec![door(), at(3.0, 1.0)], arch + circle),
            ("a clean one and a door it overlaps not", vec![at(2.0, 1.55), door()], arch + circle),
            ("half a millimetre from the edge", vec![at(3.0, 0.2005)], circle),
        ] {
            let (cut, rest) = try_cut(&host, &context(openings.clone()), FLOOR).expect(name);
            assert!(rest.is_none() && directed_closed(&cut), "{name}, turned {turn}");
            let change = signed_volume(&host) - signed_volume(&cut);
            assert!((change - 0.3 * removed).abs() < 1e-5, "{name}, turned {turn}: {change} for {}", 0.3 * removed);
        }
        let mut mitred = sweep(rect([0.0, 0.0], [4.0, 2.0]), 0.0, 0.3, 0.0);
        mitred.positions.chunks_exact_mut(3).filter(|p| p[0] > 1.0 && p[2] > 0.0).for_each(|p| p[0] = 3.7);
        assert!(try_cut(&mitred, &context(vec![round([1.0, 2.0], -0.1, 0.4, 0.0)]), FLOOR).is_none());
    }
}

/// A shaft that leans against the faces it crosses, as a vertical one does in a
/// sloped roof. Its ends are square to it, or lie as the faces do.
#[test]
fn a_leaning_shaft_goes_through_with_its_own_outline() {
    let host = sweep(rect([0.0, 0.0], [3.0, 2.0]), 0.0, 0.3, 0.0);
    for lean in [0.1f64, 0.35, 0.8] {
        let straight = CutterKind::NonRectangular(
            {
                let place = Matrix4::new_translation(&Vector3::new(1.5, 1.0, 0.15))
                    * Rotation3::from_axis_angle(&Vector3::x_axis(), lean).to_homogeneous()
                    * Matrix4::new_translation(&Vector3::new(0.0, 0.0, -0.8));
                extrude_profile(&Profile2D::new(ring([0.0, 0.0], CORNERS, RADIUS)), 1.6, Some(place)).unwrap()
            },
            Point3::origin(), Point3::origin(),
            Some(Rotation3::from_axis_angle(&Vector3::x_axis(), lean) * Vector3::z()),
        );
        let mut sheared = sweep(ring([1.5, 1.0], CORNERS, RADIUS), -0.2, 0.5, 0.0);
        sheared.positions.chunks_exact_mut(3).for_each(|p| p[1] -= (p[2] - 0.15) * lean.tan() as f32);
        let mut sheared = cutter(sheared, lean);
        if let CutterKind::NonRectangular(_, _, _, depth) = &mut sheared {
            *depth = Some(Rotation3::from_axis_angle(&Vector3::x_axis(), lean) * Vector3::z());
        }
        for (name, opening, area) in [
            ("square ends", straight, polygon(CORNERS, RADIUS) / lean.cos()),
            ("ends along the faces", sheared, polygon(CORNERS, RADIUS)),
        ] {
            let (cut, rest) = try_cut(&host, &context(vec![opening]), FLOOR).expect(name);
            assert!(rest.is_none() && directed_closed(&cut), "{name}, {lean}");
            assert_eq!(cut.triangle_count(), 2 * (4 + CORNERS) + 2 * CORNERS + 8, "{name}, {lean}");
            let change = signed_volume(&host) - signed_volume(&cut);
            assert!((change - 0.3 * area).abs() < 1e-5, "{name}, {lean}: {change} for {}", 0.3 * area);
        }
    }
    // Too flat, and one whose square end stays within the material.
    for (lean, reach) in [(1.2, 3.0), (0.35, 0.3)] {
        let turn = Rotation3::from_axis_angle(&Vector3::x_axis(), lean);
        let place = Matrix4::new_translation(&Vector3::new(1.5, 1.0, 0.15)) * turn.to_homogeneous();
        let mesh = extrude_profile(&Profile2D::new(ring([0.0, 0.0], CORNERS, 0.05)), reach / 2.0, Some(place)).unwrap();
        let opening = CutterKind::NonRectangular(mesh, Point3::origin(), Point3::origin(), Some(turn * Vector3::z()));
        assert!(try_cut(&host, &context(vec![opening]), FLOOR).is_none(), "{lean}");
    }
}

/// Openings that share material leave together: the walls between them go, and
/// what is counted twice leaves once.
#[test]
fn openings_that_overlap_are_cut_along_their_common_outline() {
    let circle = polygon(CORNERS, RADIUS);
    for turn in [0.0, 0.4, 2.0] {
        let host = sweep(rect([0.0, 0.0], [4.0, 1.0]), 0.0, 0.3, turn);
        let at = |x: f64, y: f64| round([x, y], -0.1, 0.4, turn);
        let recess = |x: f64| round([x, 0.5], 0.1, 0.4, turn);
        for (name, openings, removed) in [
            ("twice", vec![at(2.0, 0.5), at(2.0, 0.5)], 0.3 * circle),
            ("a recess twice", vec![recess(2.0), recess(2.0)], 0.2 * circle),
            ("overlapping", vec![at(2.0, 0.5), at(2.2, 0.5)], 0.3 * (2.0 * circle - lens_of(RADIUS, 0.2))),
            ("half a millimetre apart", vec![at(2.0, 0.5), at(2.4005, 0.5)], 0.6 * circle),
            ("touching in a corner", vec![at(2.0, 0.5), at(2.4, 0.5)], 0.6 * circle),
            ("five micrometres apart", vec![at(2.0, 0.5), at(2.400_005, 0.5)], 0.6 * circle),
            ("a row that touches", vec![at(1.6, 0.5), at(2.0, 0.5), at(2.4, 0.5)], 0.9 * circle),
            ("a recess that touches another", vec![recess(2.0), recess(2.4)], 0.4 * circle),
            ("boxes overlap, outlines do not", vec![at(2.0, 0.3), at(2.35, 0.6)], 0.6 * circle),
            // A hexagon of circles that overlap leaves the material in its middle.
            ("around an island", (0..6).map(|i| {
                let (sin, cos) = (std::f64::consts::TAU * i as f64 / 6.0).sin_cos();
                cutter(sweep(ring([2.0 + 0.2 * cos, 0.5 + 0.2 * sin], CORNERS, 0.11), -0.1, 0.4, turn), turn)
            }).collect(), 0.3 * 6.0 * (polygon(CORNERS, 0.11) - lens_of(0.11, 0.2))),
        ] {
            let (cut, rest) = try_cut(&host, &context(openings), FLOOR).expect(name);
            assert!(rest.is_none() && directed_closed(&cut), "{name}, turned {turn}");
            let change = signed_volume(&host) - signed_volume(&cut);
            // The lens of the circles is larger than that of the polygons, by
            // less than the circles are larger themselves.
            assert!((change - removed).abs() < 2e-5, "{name}, turned {turn}: {change} for {removed}");
        }
    }
}

/// A round opening in two halves that meet at z = 0.125, moved corner by corner.
fn reshaped(centre: [f64; 2], change: impl Fn(&mut [f32])) -> CutterKind {
    let mut mesh = sweep(ring(centre, CORNERS, RADIUS), -0.1, 0.125, 0.0);
    mesh.merge(&sweep(ring(centre, CORNERS, RADIUS), 0.125, 0.4, 0.0));
    mesh.positions.chunks_exact_mut(3).for_each(change);
    cutter(mesh, 0.0)
}

/// In any position, and from either side: the floor is where the
/// opening ends, and the far face stays whole.
#[test]
fn a_round_recess_gets_a_floor_where_it_ends() {
    for turn in [0.0, 0.4, std::f64::consts::FRAC_PI_2, 2.0, 4.0] {
        let host = sweep(rect([0.0, 0.0], [2.0, 1.0]), 0.0, 0.3, turn);
        for (from, to, depth) in [(0.1, 0.4, 0.2), (-0.1, 0.05, 0.05)] {
            let (cut, rest) = try_cut(&host, &context(vec![round([1.0, 0.5], from, to, turn)]), FLOOR).unwrap();
            assert!(rest.is_none() && directed_closed(&cut), "turned {turn}");
            assert_eq!(cut.triangle_count(), (4 + CORNERS) + (CORNERS - 2) + 2 * CORNERS + 10, "turned {turn}");
            let removed = signed_volume(&host) - signed_volume(&cut);
            assert!((removed - depth * polygon(CORNERS, RADIUS)).abs() < 1e-5, "{removed}, turned {turn}");
        }
    }
}

/// Two leaves with a gap between them, and two that touch.
#[test]
fn an_opening_through_two_leaves_goes_through_both() {
    for second in [0.2, 0.1] {
        let mut host = sweep(rect([0.0, 0.0], [2.0, 1.0]), 0.0, 0.1, 0.0);
        host.merge(&sweep(rect([0.0, 0.0], [2.0, 1.0]), second, 0.3, 0.0));
        let (cut, rest) = try_cut(&host, &context(vec![round([1.0, 0.5], -0.1, 0.4, 0.0)]), FLOOR).unwrap();
        assert!(rest.is_none() && directed_closed(&cut));
        let removed = signed_volume(&host) - signed_volume(&cut);
        assert!((removed - (0.4 - second) * polygon(CORNERS, RADIUS)).abs() < 1e-5, "{removed}");
    }
}

#[test]
fn a_box_beside_a_round_opening_is_cut_with_it_but_not_alone() {
    let window = CutterKind::Rectangular(Point3::new(1.5, 0.2, -0.1), Point3::new(2.5, 0.8, 0.4), Some(Vector3::z()));
    let removed = 0.3 * (0.6 + polygon(CORNERS, RADIUS));
    // The larger face gives the direction: once the lower one, once the upper.
    for lower in [true, false] {
        let mut host = sweep(rect([0.0, 0.0], [3.0, 1.0]), 0.0, 0.3, 0.0);
        for p in host.positions.chunks_exact_mut(3).filter(|p| (p[2] > 0.0) == lower && p[0] > 1.0) {
            p[0] = 2.8;
        }
        assert!(try_cut(&host, &context(vec![window.clone()]), FLOOR).is_none());
        let both = context(vec![round([0.5, 0.5], -0.1, 0.4, 0.0), window.clone()]);
        let (cut, rest) = try_cut(&host, &both, FLOOR).unwrap();
        assert!(rest.is_none() && directed_closed(&cut));
        let change = signed_volume(&host) - signed_volume(&cut);
        assert!((change - removed).abs() < 1e-5, "{change}");
    }
}

/// Outlines of fewer than 24 corners were never thinned: such hosts keep their route.
#[test]
fn a_coarse_outline_alone_is_left_to_the_prism_cut() {
    let host = sweep(rect([0.0, 0.0], [2.0, 1.0]), 0.0, 0.3, 0.0);
    for (corners, cut) in [(23, false), (24, true)] {
        let opening = cutter(sweep(ring([1.0, 0.5], corners, RADIUS), -0.1, 0.4, 0.0), 0.0);
        assert_eq!(try_cut(&host, &context(vec![opening]), FLOOR).is_some(), cut, "{corners} corners");
    }
}

/// Two bodies in one element that overlap: the faces do not come by turns.
#[test]
fn a_recess_into_layers_that_overlap_comes_back() {
    let mut host = sweep(rect([0.0, 0.0], [2.0, 1.0]), 0.0, 0.15, 0.0);
    host.merge(&sweep(rect([0.0, 0.0], [2.0, 1.0]), 0.1, 0.3, 0.0));
    for from in [0.05, -0.1] {
        assert!(try_cut(&host, &context(vec![round([1.0, 0.5], from, 0.4, 0.0)]), FLOOR).is_none(), "from {from}");
    }
}

/// A sliver at the first seam has a cap to spare. It must not stand in for the
/// cap on the far side of a gap of 10 cm.
#[test]
fn a_gap_behind_a_sliver_is_no_seam() {
    let host = sweep(rect([0.0, 0.0], [2.0, 1.0]), 0.0, 0.3, 0.0);
    let part = |from: f64, to: f64| sweep(ring([1.0, 0.5], CORNERS, RADIUS), from, to, 0.0);
    let mut parts = part(-0.3, 0.1);
    parts.merge(&part(0.1, 0.100_001));
    parts.merge(&part(0.2, 0.6));
    assert!(try_cut(&host, &context(vec![cutter(parts, 0.0)]), FLOOR).is_none());
}

/// Only what is one body, and loses something, is swept again.
#[test]
fn an_opening_over_the_edge_of_one_body_leaves_the_others_as_they_are() {
    let over = || context(vec![round([1.0, 1.0], -0.1, 0.4, 0.0)]);
    let mut bodies = sweep(rect([0.0, 0.0], [2.0, 1.0]), 0.0, 0.3, 0.0);
    bodies.merge(&sweep(rect([3.0, 0.0], [5.0, 1.0]), 0.0, 0.3, 0.0));
    assert!(try_cut(&bodies, &over(), FLOOR).is_none());
    let bend = [[0.0, 0.0], [2.0, 0.0], [2.0, 0.5], [0.5, 0.5], [0.5, 2.0], [0.0, 2.0]].map(|[x, y]| Point2::new(x, y));
    let host = sweep(bend.to_vec(), 0.0, 0.3, 0.0);
    assert!(try_cut(&host, &context(vec![round([1.3, 1.3], -0.1, 0.4, 0.0)]), FLOOR).is_none());
}

/// An outline thinner than the grid is two points, and no outline.
#[test]
fn an_outline_thinner_than_the_grid_is_refused() {
    let host = Solid::new(&ptris_from_mesh(&sweep(rect([0.0, 0.0], [2.0, 1.0]), 0.0, 0.3, 0.0)).unwrap(), [0.0; 3]);
    let view = View::new(&host, [0.0, 0.0, 1.0]).unwrap();
    let square = |x: f64| vec![[x, 0.0, 0.0], [x + 0.1, 0.0, 0.0], [x + 0.1, 0.1, 0.0], [x, 0.1, 0.0]];
    assert_eq!(joined(&view, &[square(0.0), square(1.0)]).unwrap().len(), 2);
    let thin = vec![[0.5, 0.5, 0.0], [1.5, 0.5, 0.0], [1.5, 0.500_001, 0.0]];
    assert!(joined(&view, &[square(0.0), thin]).is_none());
}

/// Two leaves 0.3 mm apart, `x` along from the origin: closed, or open towards
/// each other.
fn leaves(x: f64, open: bool) -> Mesh {
    let outline = || rect([x, 0.0], [x + 2.0, 1.0]);
    let (mut host, upper) = (sweep(outline(), 0.0, 0.1, 0.0), sweep(outline(), 0.1003, 0.3, 0.0));
    host.merge(&upper);
    if open {
        let between = |t: &&[u32]| t.iter().all(|&i| (0.05..0.15).contains(&host.positions[3 * i as usize + 2]));
        host.indices = host.indices.chunks_exact(3).filter(|t| !between(t)).flatten().copied().collect();
        assert_eq!(host.triangle_count(), 20);
    }
    host
}

/// Far from the origin a float step is as wide as a small gap. Joining the seams
/// of a host must not close a gap the file has, whether its sides are closed or
/// not, and it still has to join a seam.
#[test]
fn a_gap_between_two_leaves_stays_at_any_distance() {
    for x in [0.0, 50.0, 200.0, 900.0] {
        for open in [false, true] {
            let host = leaves(x, open);
            let joined = join_seams(&host);
            assert_eq!(joined.is_some(), open, "at {x} m");
            assert!(joined.is_none_or(|joined| joined.positions == host.positions), "at {x} m, open: {open}");
            let cut = try_cut(&host, &context(vec![round([x + 1.0, 0.5], -0.1, 0.4, 0.0)]), FLOOR);
            assert_eq!(cut.is_some(), !open, "at {x} m: only a closed host is cut in one step");
            let Some((cut, _)) = cut else { continue };
            for corner in host.positions.chunks_exact(3) {
                assert!(cut.positions.chunks_exact(3).any(|p| p == corner), "{corner:?} has moved, at {x} m");
            }
        }
        let mut host = sweep(rect([x, 0.0], [x + 2.0, 1.0]), 0.0, 0.3, 0.0);
        for p in host.positions[..9].iter_mut().step_by(3).filter(|p| **p > 0.0) {
            *p = p.next_up();
        }
        assert!(!directed_closed_exact(&host), "premise: a seam at {x} m");
        assert!(directed_closed_exact(&join_seams(&host).unwrap()), "the seam is still open at {x} m");
    }
}
