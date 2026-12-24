// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The exact measures of a flat section, and of what sweeping it gives.

use super::case::{Closure, Detail, Expected, Facets};
use super::P2;
use std::f64::consts::{FRAC_PI_4, PI, TAU};

/// An arc is drawn in straight steps with their ends on it. This many to a
/// full turn are enough; our choice. A step `d` leaves out `1 - sin(d) / d`
/// of the sector and makes the arc shorter by `1 - sin(d/2) / (d/2)`.
const STEPS: f64 = 24.0;

/// The part of a round area that straight steps may leave out: 1.1 %.
pub fn sector_loss() -> f64 {
    let step = TAU / STEPS;
    1.0 - step.sin() / step
}

/// The part of an arc's length that straight steps may leave out: 0.3 %.
pub fn arc_loss() -> f64 {
    let half = PI / STEPS;
    1.0 - half.sin() / half
}

/// How far the middle of a step may lie inside a circle of radius `r`.
pub fn sagitta(r: f64) -> f64 {
    r * (1.0 - (PI / STEPS).cos())
}

#[derive(Clone, Debug)]
pub struct Section {
    pub area: f64,
    /// Of all contours, those of holes included.
    pub perimeter: f64,
    /// Corners that are not rounded.
    pub corners: Vec<P2>,
    /// Corners of all contours when arcs are drawn in [`STEPS`].
    vertices: usize,
    holes: usize,
    pieces: usize,
    bounds: (P2, P2),
    /// The area of all sectors whose arc bulges out of the material, and of
    /// those whose arc bulges into it.
    sectors: (f64, f64),
    /// The length of all arcs.
    arcs: f64,
    /// How far an extreme point may lie inside `bounds`.
    sagitta: f64,
}

impl Section {
    /// A polygon, counter-clockwise.
    pub fn polygon(outline: &[P2]) -> Self {
        let sharp: Vec<_> = outline.iter().map(|p| [p[0], p[1], 0.0]).collect();
        Self::rounded(&sharp)
    }

    /// A polygon, counter-clockwise, each corner given as x, y and the radius
    /// it is rounded with. Only right-angled corners can be rounded: the arc
    /// takes `(1 - pi/4) r^2` away, or adds it in a corner pointing inwards,
    /// and shortens the outline by `(2 - pi/2) r`.
    pub fn rounded(outline: &[[f64; 3]]) -> Self {
        let mut section = Self {
            area: 0.0,
            perimeter: 0.0,
            corners: Vec::new(),
            vertices: 0,
            holes: 0,
            pieces: 1,
            bounds: ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]),
            sectors: (0.0, 0.0),
            arcs: 0.0,
            sagitta: 0.0,
        };
        let n = outline.len();
        for (i, &[x, y, r]) in outline.iter().enumerate() {
            let ([x0, y0, _], [x1, y1, _]) = (outline[(i + n - 1) % n], outline[(i + 1) % n]);
            section.area += (x * y1 - x1 * y) / 2.0;
            section.perimeter += (x1 - x).hypot(y1 - y);
            section.widen([x, y]);
            if r == 0.0 {
                section.corners.push([x, y]);
                section.vertices += 1;
                continue;
            }
            let (before, after) = ([x - x0, y - y0], [x1 - x, y1 - y]);
            let along = before[0] * after[0] + before[1] * after[1];
            assert!(along.abs() < 1e-12, "corner {i} is not right-angled");
            let sector = FRAC_PI_4 * r * r;
            if before[0] * after[1] > before[1] * after[0] {
                section.area -= r * r - sector;
                section.sectors.0 += sector;
            } else {
                section.area += r * r - sector;
                section.sectors.1 += sector;
            }
            section.perimeter -= (2.0 - PI / 2.0) * r;
            section.arcs += PI / 2.0 * r;
            section.vertices += STEPS as usize / 4 + 1;
        }
        assert!(section.area > 0.0, "the outline is clockwise");
        section
    }

    pub fn circle(r: f64) -> Self {
        Self::ellipse(r, r)
    }

    /// Its circumference by Ramanujan's second formula, right to 1e-7 for
    /// `a / b` up to 2.
    pub fn ellipse(a: f64, b: f64) -> Self {
        let h = ((a - b) / (a + b)).powi(2);
        let perimeter = PI * (a + b) * (1.0 + 3.0 * h / (10.0 + (4.0 - 3.0 * h).sqrt()));
        Self {
            area: PI * a * b,
            perimeter,
            corners: Vec::new(),
            vertices: STEPS as usize,
            holes: 0,
            pieces: 1,
            bounds: ([-a, -b], [a, b]),
            sectors: (PI * a * b, 0.0),
            arcs: perimeter,
            sagitta: sagitta(a.max(b)),
        }
    }

    /// The part of a flat ring from radius `inner`, which may be 0, to `outer`,
    /// from the x axis on counter-clockwise by `angle`, less than a full turn.
    pub fn ring_piece(inner: f64, outer: f64, angle: f64) -> Self {
        let (x, y) = (angle.cos(), angle.sin());
        let (half, across) = (angle / 2.0, outer - inner);
        let mut section = Self {
            area: half * (outer * outer - inner * inner),
            perimeter: angle * (outer + inner) + 2.0 * across,
            corners: vec![
                [inner, 0.0],
                [outer, 0.0],
                [inner * x, inner * y],
                [outer * x, outer * y],
            ],
            vertices: 0,
            holes: 0,
            pieces: 1,
            bounds: ([0.0; 2], [0.0; 2]),
            sectors: (half * outer * outer, half * inner * inner),
            arcs: angle * (outer + inner),
            sagitta: sagitta(outer),
        };
        section.bounds = (section.corners[0], section.corners[0]);
        for corner in section.corners.clone() {
            section.widen(corner);
        }
        // Where the outer arc crosses an axis it is widest.
        for (quarter, p) in [[0.0, 1.0], [-1.0, 0.0], [0.0, -1.0]].iter().enumerate() {
            if angle > (quarter as f64 + 1.0) * PI / 2.0 {
                section.widen(p.map(|v| v * outer));
            }
        }
        let on_an_arc = (angle / TAU * STEPS).ceil() as usize + 1;
        section.vertices = on_an_arc + if inner > 0.0 { on_an_arc } else { 1 };
        section
    }

    fn widen(&mut self, p: P2) {
        for (k, v) in p.into_iter().enumerate() {
            self.bounds.0[k] = self.bounds.0[k].min(v);
            self.bounds.1[k] = self.bounds.1[k].max(v);
        }
    }

    /// The same with `hole` cut out of it.
    pub fn without(mut self, hole: Section) -> Self {
        self.area -= hole.area;
        self.perimeter += hole.perimeter;
        self.corners.extend(hole.corners);
        self.vertices += hole.vertices;
        self.holes += 1;
        self.sectors.0 += hole.sectors.1;
        self.sectors.1 += hole.sectors.0;
        self.arcs += hole.arcs;
        self
    }

    /// Both together, not touching.
    pub fn and(mut self, other: Section) -> Self {
        self.widen(other.bounds.0);
        self.widen(other.bounds.1);
        self.area += other.area;
        self.perimeter += other.perimeter;
        self.corners.extend(other.corners);
        self.vertices += other.vertices;
        self.holes += other.holes;
        self.pieces += other.pieces;
        self.sectors.0 += other.sectors.0;
        self.sectors.1 += other.sectors.1;
        self.arcs += other.arcs;
        self.sagitta = self.sagitta.max(other.sagitta);
        self
    }

    /// The solid from z = 0 to `depth`. Its triangles are counted as those of
    /// a plate, see [`super::Face::plate`].
    pub fn extruded(&self, depth: f64) -> Expected {
        let (low, high) = self.bounds;
        let (less, more) = (
            self.sectors.0 * sector_loss(),
            self.sectors.1 * sector_loss(),
        );
        let corners = |z| self.corners.iter().map(move |p| [p[0], p[1], z]);
        Expected {
            volume: self.area * depth,
            area: 2.0 * self.area + self.perimeter * depth,
            bounds: ([low[0], low[1], 0.0], [high[0], high[1], depth]),
            min_triangles: 4 * (self.vertices + self.holes - self.pieces),
            euler: 2 * self.pieces as i64 - 2 * self.holes as i64,
            closure: Closure::Manifold,
            detail: Detail {
                corners: corners(0.0).chain(corners(depth)).collect(),
                facets: Facets {
                    volume: (less * depth, more * depth),
                    area: (2.0 * less + self.arcs * arc_loss() * depth, 2.0 * more),
                    bounds: self.sagitta,
                },
                ..Detail::default()
            },
        }
    }
}
