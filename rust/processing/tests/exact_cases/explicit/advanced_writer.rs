// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Writes an upright prism as an `IfcAdvancedBrep`: flat caps, a flat face
//! for each straight side and a cylindrical one for each arc.

use crate::support::{real, refs, StepModel, P2, P3};

/// How a contour goes on from a corner to the next.
#[derive(Clone, Copy, Debug)]
pub enum Side {
    Line,
    /// An arc around `centre`: counter-clockwise or not.
    Arc {
        centre: P2,
        ccw: bool,
    },
}

/// Corners and what follows each of them. The material lies on the left: the
/// outer contour is counter-clockwise, those of holes are clockwise.
pub type Contour = Vec<(P2, Side)>;

const UP: P3 = [0.0, 0.0, 1.0];
const DOWN: P3 = [0.0, 0.0, -1.0];
const X: P3 = [1.0, 0.0, 0.0];

/// What a contour leaves for the caps: its lower and upper edges, all of them
/// directed along the contour.
struct Rims {
    lower: Vec<u32>,
    upper: Vec<u32>,
}

/// The solid between z = 0 and `height` inside the first of `contours` and
/// outside the others. Returns the id of the `IfcAdvancedBrep`.
pub fn prism(model: &mut StepModel, contours: &[Contour], height: f64) -> u32 {
    let mut faces = Vec::new();
    let rims: Vec<Rims> = contours
        .iter()
        .map(|contour| walls(model, contour, height, &mut faces))
        .collect();
    let upper: Vec<Vec<(u32, bool)>> = rims
        .iter()
        .map(|rim| rim.upper.iter().map(|&edge| (edge, true)).collect())
        .collect();
    // Seen from below a contour runs the other way.
    let lower: Vec<Vec<(u32, bool)>> = rims
        .iter()
        .map(|rim| rim.lower.iter().rev().map(|&edge| (edge, false)).collect())
        .collect();
    for (z, normal, loops) in [(height, UP, upper), (0.0, DOWN, lower)] {
        let frame = model.axis([0.0, 0.0, z], normal, X);
        let plane = model.add(&format!("IFCPLANE(#{frame})"));
        let cap = face(model, plane, true, &loops);
        faces.push(cap);
    }
    let shell = model.add(&format!("IFCCLOSEDSHELL(({}))", refs(&faces)));
    model.add(&format!("IFCADVANCEDBREP(#{shell})"))
}

/// The upright faces along `contour`.
fn walls(model: &mut StepModel, contour: &[(P2, Side)], height: f64, faces: &mut Vec<u32>) -> Rims {
    let n = contour.len();
    let mut ring = |z: f64| -> Vec<u32> {
        contour
            .iter()
            .map(|&([x, y], _)| {
                let point = model.point([x, y, z]);
                model.add(&format!("IFCVERTEXPOINT(#{point})"))
            })
            .collect()
    };
    let (below, above) = (ring(0.0), ring(height));
    let lower = rim(model, contour, &below, 0.0);
    let upper = rim(model, contour, &above, height);
    let posts: Vec<u32> = contour
        .iter()
        .zip(below.iter().zip(&above))
        .map(|(&([x, y], _), (&from, &to))| line_edge(model, ([x, y, 0.0], UP, height), from, to))
        .collect();
    for (i, &(from, side)) in contour.iter().enumerate() {
        let next = (i + 1) % n;
        // Seen from outside: along the bottom, up, back along the top, down.
        let bound = vec![
            (lower[i], true),
            (posts[next], true),
            (upper[i], false),
            (posts[i], false),
        ];
        let (surface, outward) = match side {
            Side::Line => {
                let (along, _) = towards(from, contour[next].0);
                let frame = model.axis(
                    [from[0], from[1], 0.0],
                    [along[1], -along[0], 0.0],
                    [along[0], along[1], 0.0],
                );
                (model.add(&format!("IFCPLANE(#{frame})")), true)
            }
            Side::Arc { centre, ccw } => {
                let (_, radius) = towards(centre, from);
                let frame = model.axis([centre[0], centre[1], 0.0], UP, X);
                let radius = real(radius);
                let surface = model.add(&format!("IFCCYLINDRICALSURFACE(#{frame},{radius})"));
                // The surface's own normal points away from its axis.
                (surface, ccw)
            }
        };
        let wall = face(model, surface, outward, &[bound]);
        faces.push(wall);
    }
    Rims { lower, upper }
}

/// The edges of `contour` at height `z`, between the vertices `ends`.
fn rim(model: &mut StepModel, contour: &[(P2, Side)], ends: &[u32], z: f64) -> Vec<u32> {
    let n = contour.len();
    let mut edges = Vec::new();
    for (i, &(from, side)) in contour.iter().enumerate() {
        let next = (i + 1) % n;
        let edge = match side {
            Side::Line => {
                let ([x, y], length) = towards(from, contour[next].0);
                let line = ([from[0], from[1], z], [x, y, 0.0], length);
                line_edge(model, line, ends[i], ends[next])
            }
            Side::Arc { centre, ccw } => {
                let (_, radius) = towards(centre, from);
                let frame = model.axis([centre[0], centre[1], z], UP, X);
                let circle = model.add(&format!("IFCCIRCLE(#{frame},{})", real(radius)));
                edge_curve(model, circle, ends[i], ends[next], ccw)
            }
        };
        edges.push(edge);
    }
    edges
}

/// The direction and the distance from `a` to `b`.
fn towards(a: P2, b: P2) -> (P2, f64) {
    let length = (b[0] - a[0]).hypot(b[1] - a[1]);
    ([(b[0] - a[0]) / length, (b[1] - a[1]) / length], length)
}

fn line_edge(
    model: &mut StepModel,
    (start, direction, length): (P3, P3, f64),
    from: u32,
    to: u32,
) -> u32 {
    let (start, direction) = (model.point(start), model.direction(direction));
    let vector = model.add(&format!("IFCVECTOR(#{direction},{})", real(length)));
    let line = model.add(&format!("IFCLINE(#{start},#{vector})"));
    edge_curve(model, line, from, to, true)
}

fn edge_curve(model: &mut StepModel, curve: u32, from: u32, to: u32, same: bool) -> u32 {
    let same = flag(same);
    model.add(&format!("IFCEDGECURVE(#{from},#{to},#{curve},{same})"))
}

fn flag(value: bool) -> &'static str {
    if value {
        ".T."
    } else {
        ".F."
    }
}

/// A face on `surface` within `loops`, the outer one first, each a list of
/// edges and whether the edge is passed in its own direction.
fn face(model: &mut StepModel, surface: u32, same: bool, loops: &[Vec<(u32, bool)>]) -> u32 {
    let mut bounds = Vec::new();
    for (i, edges) in loops.iter().enumerate() {
        let oriented: Vec<u32> = edges
            .iter()
            .map(|&(edge, forward)| {
                let forward = flag(forward);
                model.add(&format!("IFCORIENTEDEDGE(*,*,#{edge},{forward})"))
            })
            .collect();
        let edges = model.add(&format!("IFCEDGELOOP(({}))", refs(&oriented)));
        let kind = if i == 0 {
            "FACEOUTERBOUND"
        } else {
            "FACEBOUND"
        };
        bounds.push(model.add(&format!("IFC{kind}(#{edges},.T.)")));
    }
    let (bounds, same) = (refs(&bounds), flag(same));
    model.add(&format!("IFCADVANCEDFACE(({bounds}),#{surface},{same})"))
}
