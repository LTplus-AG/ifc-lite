// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Faces on cones, spheres and tori are curved and closed. They came out as the
//! flat polygon of their edges, or not at all: a ball without a rim is nothing
//! when it is flat.

use std::f64::consts::{FRAC_PI_2, PI, TAU};

use ifc_lite_geometry::{Mesh, TessellationQuality};

#[path = "support/round_brep.rs"]
mod round_brep;
use round_brep::*;

const UP: P = [0., 0., 1.];
const DOWN: P = [0., 0., -1.];
const X: P = [1., 0., 0.];

/// Closed, and smaller than the smooth solid by no more than its division into
/// flat pieces explains.
fn assert_round(name: &str, brep: &Brep, smooth: f64) {
    for (quality, off) in [
        (TessellationQuality::Lowest, 0.4),
        (TessellationQuality::Medium, 0.02),
        (TessellationQuality::Highest, 0.0015),
    ] {
        let mesh = brep.mesh(quality);
        assert_eq!(open_edges(&mesh), 0, "{name} at {quality:?} is closed");
        let found = volume(&mesh);
        assert!(found < smooth && found > smooth * (1.0 - off), "{name} at {quality:?}: {found} of {smooth}");
    }
}

/// Distinct corners at height `z`.
fn corners_at(mesh: &Mesh, z: f64) -> usize {
    let on = |k: &u32| (corner(mesh, *k)[2] - z).abs() < 1e-6;
    let mut found: Vec<_> =
        mesh.indices.iter().filter(|k| on(k)).map(|&k| corner(mesh, k).map(|c| (c + 0.0).to_bits())).collect();
    found.sort_unstable();
    found.dedup();
    found.len()
}

#[test]
fn a_cone_reaches_its_tip() {
    let (radius, height) = (0.5_f64, 2.0_f64);
    for seam in [false, true] {
        let mut brep = Brep::default();
        let (foot, tip) = ([radius, 0., 0.], [0., 0., height]);
        let vertex = brep.vertex(foot);
        let rim = brep.arc(vertex, vertex, [0.; 3], radius);
        let floor = brep.plane([0.; 3], DOWN, X);
        brep.face(floor, true, &[&[(rim, false)]]);
        // A cone widens along its axis, so this one looks down from half way.
        let at = brep.placement([0., 0., height / 2.], DOWN, X);
        let cone =
            brep.add(format!("IFCCONICALSURFACE(#{at},{},{})", real(radius / 2.), real((radius / height).atan())));
        if seam {
            let top = brep.vertex(tip);
            let line = brep.line((vertex, foot), (top, tip));
            brep.face(cone, true, &[&[(rim, true), (line, true), (line, false)]]);
        } else {
            brep.face(cone, true, &[&[(rim, true)]]);
        }
        for quality in QUALITIES {
            let mesh = brep.mesh(quality);
            let n = corners_at(&mesh, 0.0);
            let expected = 0.5 * n as f64 * (TAU / n as f64).sin() * radius * radius * height / 3.0;
            let found = volume(&mesh);
            assert_eq!(open_edges(&mesh), 0, "seam {seam} at {quality:?} is closed");
            assert!((found - expected).abs() < 1e-5 * expected, "seam {seam} at {quality:?}: {found}, {expected}");
            assert_eq!(mesh.indices.len() / 3, n + n - 2, "divided round, not along: {quality:?}");
        }
    }
}

#[test]
fn a_ball_is_whole_between_one_seam() {
    let mut brep = Brep::default();
    let (south, north) = (brep.vertex([0., 0., -1.]), brep.vertex([0., 0., 1.]));
    // Seen against y, from x to z.
    let meridian = brep.circle([0.; 3], [0., -1., 0.], X, 1.0);
    let seam = brep.edge(south, north, meridian);
    let at = brep.placement([0.; 3], UP, X);
    let sphere = brep.add(format!("IFCSPHERICALSURFACE(#{at},1.)"));
    brep.face(sphere, true, &[&[(seam, true), (seam, false)]]);
    assert_round("ball", &brep, 2.0 * TAU / 3.0);
}

/// The sphere lies on the side of the rim its loop and `SameSense` give, above
/// or below.
#[test]
fn a_cap_of_a_ball_lies_on_the_side_of_its_loop() {
    let (radius, cut) = (1.0_f64, 0.6_f64);
    let across = (radius * radius - cut * cut).sqrt();
    for above in [true, false] {
        let mut brep = Brep::default();
        let vertex = brep.vertex([across, 0., cut]);
        let rim = brep.arc(vertex, vertex, [0., 0., cut], across);
        let plane = brep.plane([0., 0., cut], if above { DOWN } else { UP }, X);
        brep.face(plane, true, &[&[(rim, !above)]]);
        let at = brep.placement([0.; 3], UP, X);
        let sphere = brep.add(format!("IFCSPHERICALSURFACE(#{at},{})", real(radius)));
        brep.face(sphere, true, &[&[(rim, above)]]);
        let height = if above { radius - cut } else { radius + cut };
        assert_round(&format!("cap, above {above}"), &brep, PI * height * height * (3. * radius - height) / 3.);
    }
}

#[test]
fn a_ring_closes_both_ways_round() {
    let (major, minor) = (1.0, 0.25);
    let mut brep = Brep::default();
    let vertex = brep.vertex([major + minor, 0., 0.]);
    let long = brep.arc(vertex, vertex, [0.; 3], major + minor);
    let tube = brep.circle([major, 0., 0.], [0., -1., 0.], X, minor);
    let short = brep.edge(vertex, vertex, tube);
    let at = brep.placement([0.; 3], UP, X);
    let torus = brep.add(format!("IFCTOROIDALSURFACE(#{at},{},{})", real(major), real(minor)));
    brep.face(torus, true, &[&[(long, true), (short, true), (long, false), (short, false)]]);
    assert_round("ring", &brep, TAU * major * PI * minor * minor);
}

/// A quarter of a ring between two flat ends, as in the bend of a pipe.
#[test]
fn a_bend_meets_its_two_ends() {
    let (major, minor) = (1.0, 0.25);
    for seam in [false, true] {
        let mut brep = Brep::default();
        let ends = [([1., 0., 0.], [0., -1., 0.]), ([0., 1., 0.], [1., 0., 0.])];
        let [first, last] = ends.map(|(out, axis)| {
            let vertex = brep.vertex(out.map(|c: f64| c * (major + minor)));
            let circle = brep.circle(out.map(|c| c * major), axis, out, minor);
            (vertex, brep.edge(vertex, vertex, circle))
        });
        // The first end looks against the bend, the last one along it.
        let start = brep.plane([1., 0., 0.], [0., -1., 0.], X);
        let stop = brep.plane([0., 1., 0.], [-1., 0., 0.], UP);
        brep.face(start, true, &[&[(first.1, true)]]);
        brep.face(stop, true, &[&[(last.1, false)]]);
        let at = brep.placement([0.; 3], UP, X);
        let torus = brep.add(format!("IFCTOROIDALSURFACE(#{at},{},{})", real(major), real(minor)));
        if seam {
            let outer = brep.arc(first.0, last.0, [0.; 3], major + minor);
            brep.face(torus, true, &[&[(outer, true), (last.1, true), (outer, false), (first.1, false)]]);
        } else {
            brep.face(torus, true, &[&[(first.1, false)], &[(last.1, true)]]);
        }
        assert_round(&format!("bend, seam {seam}"), &brep, FRAC_PI_2 * major * PI * minor * minor);
    }
}
