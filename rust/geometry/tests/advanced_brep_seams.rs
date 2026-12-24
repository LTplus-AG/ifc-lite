// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Advanced breps with curved faces come out closed: an edge two faces share
//! is divided once and both use exactly those points. The volumes are those of
//! the solid with its circles replaced by the polygons they are divided into.

use std::f64::consts::{FRAC_PI_2, PI, TAU};

use ifc_lite_geometry::{Mesh, TessellationQuality};

#[path = "support/round_brep.rs"]
mod round_brep;
use round_brep::*;

/// How many different points of the mesh lie at height `z`, `radius` out.
fn round(mesh: &Mesh, radius: f64, z: f64) -> usize {
    let mut found: Vec<[u64; 2]> = (0..mesh.positions.len() / 3)
        .map(|k| corner(mesh, k as u32))
        .filter(|p| (p[2] - z).abs() < 1e-6 && (p[0].hypot(p[1]) - radius).abs() < 1e-6)
        .map(|p| [(p[0] + 0.0).to_bits(), (p[1] + 0.0).to_bits()])
        .collect();
    found.sort_unstable();
    found.dedup();
    found.len()
}

/// The area of a sector of `angle` whose arc is `n` chords.
fn sector(radius: f64, angle: f64, n: usize) -> f64 {
    0.5 * radius * radius * n as f64 * (angle / n as f64).sin()
}

fn assert_solid(name: &str, mesh: &Mesh, quality: TessellationQuality, expected: f64) {
    assert_eq!(open_edges(mesh), 0, "{name} at {quality:?} is closed");
    let found = volume(mesh);
    assert!((found - expected).abs() <= 1e-5 * expected, "{name} at {quality:?}: {found}, expected {expected}");
}

/// Steps round a full turn at least as fine as the division of edges promises.
fn assert_steps(n: usize, quality: TessellationQuality) {
    let least = match quality {
        TessellationQuality::Medium => 30,
        TessellationQuality::Highest => 120,
        _ => 6,
    };
    assert!(n >= least, "{n} steps at {quality:?}");
}

const R: f64 = 0.5;
const H: f64 = 2.0;
const UP: P = [0., 0., 1.];
const DOWN: P = [0., 0., -1.];
const X: P = [1., 0., 0.];

/// The two rims as full circles and the seam line between them.
fn rims(brep: &mut Brep, low: f64, high: f64, start: f64) -> [(usize, usize, P); 2] {
    [(low, 0.0, 0.0), (high, H, start)].map(|(radius, z, angle)| {
        let p = polar(radius, angle, z);
        let vertex = brep.vertex(p);
        (brep.arc(vertex, vertex, [0., 0., z], radius), vertex, p)
    })
}

fn caps(brep: &mut Brep, bottom: usize, top: usize) {
    let (floor, roof) = (brep.plane([0.; 3], DOWN, X), brep.plane([0., 0., H], UP, X));
    brep.face(floor, true, &[&[(bottom, false)]]);
    brep.face(roof, true, &[&[(top, true)]]);
}

#[test]
fn a_cylinder_with_a_seam_line_is_the_prism_of_its_rims() {
    let mut brep = Brep::default();
    let [bottom, top] = rims(&mut brep, R, R, 0.0);
    caps(&mut brep, bottom.0, top.0);
    let seam = brep.line((bottom.1, bottom.2), (top.1, top.2));
    let side = brep.cylinder(R);
    brep.face(side, true, &[&[(bottom.0, true), (seam, true), (top.0, false), (seam, false)]]);
    for quality in QUALITIES {
        let mesh = brep.mesh(quality);
        let n = round(&mesh, R, 0.0);
        assert_steps(n, quality);
        assert_solid("cylinder", &mesh, quality, sector(R, TAU, n) * H);
        // Divided round, not along: two triangles a step and the two caps.
        assert_eq!(mesh.indices.len() / 3, 2 * n + 2 * (n - 2), "{quality:?}");
    }
}

#[test]
fn a_cylinder_between_two_loops_needs_no_seam_line() {
    for start in [0.0, 1.0, 3.5] {
        let mut brep = Brep::default();
        let [bottom, top] = rims(&mut brep, R, R, start);
        caps(&mut brep, bottom.0, top.0);
        let side = brep.cylinder(R);
        brep.face(side, true, &[&[(bottom.0, true)], &[(top.0, false)]]);
        for quality in QUALITIES {
            let mesh = brep.mesh(quality);
            let n = round(&mesh, R, 0.0);
            let prism = sector(R, TAU, n) * H;
            assert_eq!(open_edges(&mesh), 0, "rims {start} apart at {quality:?}");
            // Rims turned against each other bulge out over the prism, never
            // out of the cylinder.
            let found = volume(&mesh);
            assert!(found >= prism * (1.0 - 1e-5) && found <= PI * R * R * H, "{found} at {quality:?}, {start}");
            assert_eq!(mesh.indices.len() / 3, 2 * n + 2 * (n - 2), "{quality:?}");
        }
    }
}

#[test]
fn a_cylinder_of_two_halves_is_the_same_prism() {
    let mut brep = Brep::default();
    let at = |angle: f64, z: f64| polar(R, angle, z);
    let corners = [at(0.0, 0.0), at(PI, 0.0), at(0.0, H), at(PI, H)].map(|p| (brep.vertex(p), p));
    let [a, b, c, d] = corners;
    let arcs = [(a, b, 0.0), (b, a, 0.0), (c, d, H), (d, c, H)].map(|(p, q, z)| brep.arc(p.0, q.0, [0., 0., z], R));
    let (first, second) = (brep.line(a, c), brep.line(b, d));
    let (floor, roof) = (brep.plane([0.; 3], DOWN, X), brep.plane([0., 0., H], UP, X));
    brep.face(floor, true, &[&[(arcs[1], false), (arcs[0], false)]]);
    brep.face(roof, true, &[&[(arcs[2], true), (arcs[3], true)]]);
    let side = brep.cylinder(R);
    brep.face(side, true, &[&[(arcs[0], true), (second, true), (arcs[2], false), (first, false)]]);
    brep.face(side, true, &[&[(arcs[1], true), (first, true), (arcs[3], false), (second, false)]]);
    for quality in QUALITIES {
        let mesh = brep.mesh(quality);
        let n = round(&mesh, R, 0.0);
        assert_steps(n, quality);
        assert_solid("two halves", &mesh, quality, sector(R, TAU, n) * H);
    }
}

#[test]
fn half_a_cylinder_meets_its_flat_side() {
    // The side both ways round: along its normal and against it.
    for same_sense in [true, false] {
        let mut brep = Brep::default();
        let at = |angle: f64, z: f64| polar(R, angle, z);
        let [a, b, c, d] = [at(0.0, 0.0), at(PI, 0.0), at(0.0, H), at(PI, H)].map(|p| (brep.vertex(p), p));
        let (low, high) = (brep.arc(a.0, b.0, [0.; 3], R), brep.arc(c.0, d.0, [0., 0., H], R));
        let (first, second) = (brep.line(a, c), brep.line(b, d));
        let (under, over) = (brep.line(b, a), brep.line(d, c));
        let (floor, roof) = (brep.plane([0.; 3], DOWN, X), brep.plane([0., 0., H], UP, X));
        let flat = brep.plane([0.; 3], [0., -1., 0.], X);
        brep.face(floor, true, &[&[(under, false), (low, false)]]);
        brep.face(roof, true, &[&[(high, true), (over, true)]]);
        brep.face(flat, true, &[&[(under, true), (first, true), (over, false), (second, false)]]);
        let side = brep.cylinder(R);
        brep.face(side, same_sense, &[&[(low, true), (second, true), (high, false), (first, false)]]);
        for quality in QUALITIES {
            let mesh = brep.mesh(quality);
            let n = round(&mesh, R, 0.0) - 1;
            assert_solid("half", &mesh, quality, sector(R, PI, n) * H);
        }
    }
}

/// A pipe, or a solid bar without `bore`, cut square below and mitred above.
#[test]
fn a_pipe_cut_at_a_slant_ends_in_its_ellipses() {
    for (slope, bore) in [(0.5, None), (1.0, None), (1.0, Some(0.4))] {
        let mut brep = Brep::default();
        let (normal, along) = ([-slope, 0., 1.], [1., 0., slope]);
        let mut rims = Vec::new();
        for radius in [Some(R), bore].into_iter().flatten() {
            let (low, high) = (brep.vertex([radius, 0., 0.]), brep.vertex([radius, 0., H + slope * radius]));
            let bottom = brep.arc(low, low, [0.; 3], radius);
            let at = brep.placement([0., 0., H], normal, along);
            let curve =
                brep.add(format!("IFCELLIPSE(#{at},{},{})", real(radius * slope.hypot(1.0)), real(radius)));
            rims.push((radius, bottom, brep.edge(high, high, curve)));
        }
        let (floor, roof) = (brep.plane([0.; 3], DOWN, X), brep.plane([0., 0., H], normal, along));
        // The bore bounds the ends from inside and looks at the axis.
        let ends = |end: usize| -> Vec<[(usize, bool); 1]> {
            let edge = |(k, rim): (usize, &(f64, usize, usize))| [([rim.1, rim.2][end], (end == 1) == (k == 0))];
            rims.iter().enumerate().map(edge).collect()
        };
        for (end, plane) in [floor, roof].into_iter().enumerate() {
            let loops = ends(end);
            brep.face(plane, true, &loops.iter().map(|edges| &edges[..]).collect::<Vec<_>>());
        }
        for (k, &(radius, bottom, top)) in rims.iter().enumerate() {
            let side = brep.cylinder(radius);
            brep.face(side, k == 0, &[&[(bottom, k == 0)], &[(top, k == 1)]]);
        }
        for quality in QUALITIES {
            let mesh = brep.mesh(quality);
            let n = round(&mesh, R, 0.0);
            let area = sector(R, TAU, n) - bore.map_or(0.0, |radius| sector(radius, TAU, n));
            assert_solid(&format!("slope {slope}, bore {bore:?}"), &mesh, quality, area * H);
        }
    }
}

/// A niche a fifth of the turn wide cut into the side, half way up: the side
/// has a loop inside whose upright edges have no points between their ends.
#[test]
fn a_side_with_a_niche_stays_round_beside_it() {
    assert_opening_in_the_side(false);
}

/// The same opening right through the wall of a pipe: both round sides have it.
#[test]
fn a_pipe_keeps_the_hole_in_its_side() {
    assert_opening_in_the_side(true);
}

fn assert_opening_in_the_side(pipe: bool) {
    let (back, angles, heights) = (0.3, [TAU / 15.0, TAU * 4.0 / 15.0], [0.5, 1.5]);
    let mut brep = Brep::default();
    let [bottom, top] = rims(&mut brep, R, R, 0.0);
    let bore = if pipe { Some(rims(&mut brep, back, back, 0.0)) } else { None };
    if let Some([low, high]) = bore {
        let (floor, roof) = (brep.plane([0.; 3], DOWN, X), brep.plane([0., 0., H], UP, X));
        brep.face(floor, true, &[&[(bottom.0, false)], &[(low.0, true)]]);
        brep.face(roof, true, &[&[(top.0, true)], &[(high.0, false)]]);
    } else {
        caps(&mut brep, bottom.0, top.0);
    }
    // Corners by radius (front, back), angle and height.
    let corners = [R, back].map(|r| angles.map(|u| heights.map(|z| polar(r, u, z)).map(|p| (brep.vertex(p), p))));
    let arcs = [0, 1].map(|i| {
        [0, 1].map(|k| {
            let radius = [R, back][i];
            brep.arc(corners[i][0][k].0, corners[i][1][k].0, [0., 0., heights[k]], radius)
        })
    });
    let ups = [0, 1].map(|i| [0, 1].map(|j| brep.line(corners[i][j][0], corners[i][j][1])));
    let ins = [0, 1].map(|j| [0, 1].map(|k| brep.line(corners[0][j][k], corners[1][j][k])));
    let (side, inner) = (brep.cylinder(R), brep.cylinder(back));
    brep.face(side, true, &[
        &[(bottom.0, true)],
        &[(top.0, false)],
        &[(ups[0][0], true), (arcs[0][1], true), (ups[0][1], false), (arcs[0][0], false)],
    ]);
    let ring = [(arcs[1][0], true), (ups[1][1], true), (arcs[1][1], false), (ups[1][0], false)];
    if let Some([low, high]) = bore {
        brep.face(inner, false, &[&[(low.0, false)], &[(high.0, true)], &ring]);
    } else {
        brep.face(inner, true, &[&ring]);
    }
    for (k, normal) in [UP, DOWN].into_iter().enumerate() {
        let plane = brep.plane([0., 0., heights[k]], normal, X);
        let along = k == 0;
        let mut ring = [(arcs[0][k], true), (ins[1][k], true), (arcs[1][k], false), (ins[0][k], false)];
        if !along {
            ring.reverse();
            ring.iter_mut().for_each(|edge| edge.1 = !edge.1);
        }
        brep.face(plane, true, &[&ring]);
    }
    for (j, &angle) in angles.iter().enumerate() {
        let turn = if j == 0 { 1.0 } else { -1.0 };
        let normal = [-angle.sin() * turn, angle.cos() * turn, 0.];
        let plane = brep.plane([0.; 3], normal, polar(1.0, angle, 0.0));
        let mut ring = [(ins[j][0], true), (ups[1][j], true), (ins[j][1], false), (ups[0][j], false)];
        if j == 1 {
            ring.reverse();
            ring.iter_mut().for_each(|edge| edge.1 = !edge.1);
        }
        brep.face(plane, true, &[&ring]);
    }
    for quality in [TessellationQuality::Medium, TessellationQuality::High, TessellationQuality::Highest] {
        let mesh = brep.mesh(quality);
        let n = round(&mesh, R, 0.0);
        let niche = sector(R, TAU / 5.0, n / 5) - sector(back, TAU / 5.0, n / 5);
        let area = sector(R, TAU, n) - if pipe { sector(back, TAU, n) } else { 0.0 };
        assert_solid("opening", &mesh, quality, area * H - niche * (heights[1] - heights[0]));
    }
}

#[test]
fn a_cone_turned_from_a_line_is_the_frustum_of_its_rims() {
    let narrow = 0.25;
    for seam in [false, true] {
        let mut brep = Brep::default();
        let [bottom, top] = rims(&mut brep, R, narrow, 0.0);
        caps(&mut brep, bottom.0, top.0);
        let (from, to) = (brep.point([R, 0., 0.]), brep.point([narrow, 0., H]));
        let line = brep.add(format!("IFCPOLYLINE((#{from},#{to}))"));
        let side = brep.revolved(line);
        if seam {
            let seam = brep.line((bottom.1, bottom.2), (top.1, top.2));
            brep.face(side, false, &[&[(bottom.0, true), (seam, true), (top.0, false), (seam, false)]]);
        } else {
            brep.face(side, false, &[&[(bottom.0, true)], &[(top.0, false)]]);
        }
        for quality in QUALITIES {
            let mesh = brep.mesh(quality);
            let n = round(&mesh, R, 0.0);
            let area = |radius: f64| sector(radius, TAU, n);
            let expected = (area(R) + area(narrow) + (area(R) * area(narrow)).sqrt()) * H / 3.0;
            assert_solid("frustum", &mesh, quality, expected);
            assert_eq!(mesh.indices.len() / 3, 2 * n + 2 * (n - 2), "{quality:?}");
        }
    }
}

/// Half a ball: a quarter circle turned round the axis it ends on, bounded by
/// its rim alone and by the rim and a seam up to the pole.
#[test]
fn a_dome_closes_at_its_pole() {
    for seam in [false, true] {
        let mut brep = Brep::default();
        let (foot, pole) = (brep.vertex([1., 0., 0.]), brep.vertex([0., 0., 1.]));
        let rim = brep.arc(foot, foot, [0.; 3], 1.0);
        let floor = brep.plane([0.; 3], DOWN, X);
        brep.face(floor, true, &[&[(rim, false)]]);
        // Upright circle: x to z is counter-clockwise seen against y.
        let at = brep.placement([0.; 3], [0., -1., 0.], X);
        let circle = brep.add(format!("IFCCIRCLE(#{at},1.)"));
        let quarter = brep.add(format!(
            "IFCTRIMMEDCURVE(#{circle},(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE({})),.T.,.PARAMETER.)",
            real(FRAC_PI_2)
        ));
        let dome = brep.revolved(quarter);
        if seam {
            let up = brep.edge(foot, pole, circle);
            brep.face(dome, false, &[&[(rim, true), (up, true), (up, false)]]);
        } else {
            brep.face(dome, false, &[&[(rim, true)]]);
        }
        let ball = TAU / 3.0;
        for (quality, off) in [
            (TessellationQuality::Lowest, 0.35),
            (TessellationQuality::Medium, 0.02),
            (TessellationQuality::Highest, 0.0015),
        ] {
            let mesh = brep.mesh(quality);
            assert_eq!(open_edges(&mesh), 0, "seam {seam} at {quality:?} is closed");
            let found = volume(&mesh);
            assert!(found < ball && found > ball * (1.0 - off), "seam {seam} at {quality:?}: {found} of {ball}");
        }
    }
}
