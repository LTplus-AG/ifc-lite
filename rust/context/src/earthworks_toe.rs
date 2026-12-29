// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Where a batter meets the ground. The batter from a piece of pad edge is one
//! plane. At an outer corner the planes of both edges run on until they meet. The
//! toe is where such a plane first cuts the terrain: a line with a corner at every
//! terrain edge that it crosses.

use crate::earthworks_edges::{clip_edge_to_terrain, enters_pad};
use crate::earthworks_ground::{Ground, Tri3};
use crate::earthworks_mesh::ParsedPad;
use crate::geom2d::cross_2d;
use crate::geom2d_clip::{apart, bounds_2d};

type P2 = [f64; 2];

/// Two toes closer than this are the same point, in metres.
pub(crate) const SAME: f64 = 1e-5;

/// f64 noise in a height or distance, in metres.
const NOISE: f64 = 1e-6;

fn mix(a: P2, b: P2, t: f64) -> P2 {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}
fn cross(a: P2, b: P2) -> f64 {
    cross_2d([0.0; 2], a, b)
}

/// The rays between the batter planes around an outer corner, from one edge's outward
/// direction to the next one's. Every pair of neighbours spans one plane, and each
/// plane has the requested slope: on a ray where two of them meet, `w` along it is
/// `w` square to both. The wider the turn between two planes, the flatter the line
/// where they meet, and on a hillside a flat line runs on far beyond the slopes
/// beside it. At most 30 degrees apart, it is within 4% of the requested slope.
pub(crate) fn corner_rays(from: P2, to: P2) -> Vec<P2> {
    let turn = cross(from, to).atan2(from[0] * to[0] + from[1] * to[1]);
    let steps = (turn / std::f64::consts::FRAC_PI_6 - 1e-9).ceil().max(1.0) as usize;
    let out = |i: usize| {
        if i == 0 { return from; }
        if i == steps { return to; }
        let (sin, cos) = (turn * i as f64 / steps as f64).sin_cos();
        [from[0] * cos - from[1] * sin, from[0] * sin + from[1] * cos]
    };
    let meet = |(a, b): (P2, P2)| {
        let scale = 1.0 + a[0] * b[0] + a[1] * b[1];
        [(a[0] + b[0]) / scale, (a[1] + b[1]) / scale]
    };
    let mut rays = vec![from];
    rays.extend((0..steps).map(|i| meet((out(i), out(i + 1)))));
    rays.push(to);
    rays
}

/// The rays along which one batter plane falls or rises from a pad: side by side
/// from a piece of its edge, or spread out from a corner. After `w` along any of
/// them the plane lies `w / ratio` above or below the pad.
pub(crate) struct Apron {
    pub base: [P2; 2],
    pub dir: [P2; 2],
    /// 1 for a cut, where the batter climbs, and -1 for a fill.
    pub side: f64,
    pub level: f64,
    pub ratio: f64,
}

/// A part of an apron, between two of its rays. `width` is how far out the toe
/// lies on each of them, in units of `dir`; `None` if the slope never meets the ground.
#[derive(Clone, Copy, Debug)]
pub(crate) struct ToePiece {
    pub from: f64,
    pub to: f64,
    pub width: Option<[f64; 2]>,
}

impl Apron {
    pub(crate) fn base_at(&self, t: f64) -> P2 {
        mix(self.base[0], self.base[1], t)
    }
    pub(crate) fn is_corner(&self) -> bool {
        self.base[0] == self.base[1]
    }
    pub(crate) fn dir_at(&self, t: f64) -> P2 {
        mix(self.dir[0], self.dir[1], t)
    }
    /// How long `w` along ray `t` is in metres.
    pub(crate) fn length(&self, t: f64, w: f64) -> f64 {
        let dir = self.dir_at(t);
        w * dir[0].hypot(dir[1])
    }
    pub(crate) fn at(&self, t: f64, w: f64) -> P2 {
        let (base, dir) = (self.base_at(t), self.dir_at(t));
        [base[0] + dir[0] * w, base[1] + dir[1] * w]
    }
    pub(crate) fn height(&self, w: f64) -> f64 {
        self.level + self.side * w / self.ratio
    }
    /// Three points of the plane, ten metres apart.
    pub(crate) fn plane(&self) -> Tri3 {
        let out = |dir: P2, w: f64| [self.base[0][0] + dir[0] * w, self.base[0][1] + dir[1] * w, self.height(w)];
        let other = if self.is_corner() {
            out(self.dir[1], 10.0)
        } else {
            let along = [self.base[1][0] - self.base[0][0], self.base[1][1] - self.base[0][1]];
            let length = along[0].hypot(along[1]) / 10.0;
            [self.base[0][0] + along[0] / length, self.base[0][1] + along[1] / length, self.level]
        };
        [out(self.dir[0], 0.0), out(self.dir[0], 10.0), other]
    }
    /// The ray through `p` and the distance along it.
    fn locate(&self, p: P2) -> (f64, f64) {
        let from = |o: P2| [p[0] - o[0], p[1] - o[1]];
        let along = [self.base[1][0] - self.base[0][0], self.base[1][1] - self.base[0][1]];
        let q = from(self.base[0]);
        if along == [0.0; 2] {
            let whole = cross(self.dir[0], self.dir[1]);
            let (a, b) = (cross(q, self.dir[1]) / whole, cross(self.dir[0], q) / whole);
            (b / (a + b), a + b)
        } else {
            let whole = cross(along, self.dir[0]);
            (cross(q, self.dir[0]) / whole, cross(along, q) / whole)
        }
    }
    /// How far the plane still runs inside the ground: positive before the toe.
    fn buried(&self, w: f64, z: f64) -> f64 {
        self.ratio * self.side * (z - self.level) - w
    }

    /// Where the plane first leaves the ground along ray `t`. `None` if it
    /// leaves the terrain before that.
    fn first_exit(&self, t: f64, reach: f64, ground: &mut Ground<'_>) -> Result<Option<f64>, String> {
        // Most toes are near, so do not search the whole reach at once.
        let mut far = reach.min(8.0);
        loop {
            let mut reached = 0.0;
            for (t0, t1, z0, z1) in clip_edge_to_terrain(self.at(t, 0.0), self.at(t, far), self.level, ground)? {
                let (w0, w1) = (t0 * far, t1 * far);
                if w0 - reached > NOISE { return Ok(None); }
                reached = w1;
                let (h0, h1) = (self.buried(w0, z0), self.buried(w1, z1));
                if h1 > 0.0 { continue; }
                return Ok(Some(if h0 > 0.0 { w0 + (w1 - w0) * h0 / (h0 - h1) } else { w0 }));
            }
            if far - reached > NOISE || far >= reach { return Ok(None); }
            far = (far * 4.0).min(reach);
        }
    }

    /// Whether the plane stays in the ground along ray `t` until `w`.
    fn buried_until(&self, t: f64, w: f64, ground: &mut Ground<'_>) -> Result<bool, String> {
        if w <= SAME { return Ok(true); }
        let mut reached = 0.0;
        let slack = NOISE * (1.0 + self.ratio);
        for (t0, t1, z0, z1) in clip_edge_to_terrain(self.at(t, 0.0), self.at(t, w), self.level, ground)? {
            if (t0 - reached) * w > NOISE || self.buried(t0 * w, z0) < -slack || self.buried(t1 * w, z1) < -slack {
                return Ok(false);
            }
            reached = t1;
        }
        Ok((1.0 - reached) * w <= NOISE)
    }

    /// The rays where the toe can turn, jump, start or end.
    fn turns(&self, reach: f64, pads: &[ParsedPad], ground: &mut Ground<'_>) -> Result<Vec<f64>, String> {
        let swept = [self.at(0.0, 0.0), self.at(1.0, 0.0), self.at(1.0, reach), self.at(0.0, reach)];
        let area = bounds_2d(swept);
        let mut places: Vec<P2> = Vec::new();
        for face in ground.over(&swept)? {
            let corners = face.map(|p| (p, self.buried(self.locate_width([p[0], p[1]]), p[2])));
            for i in 0..3 {
                let ((a, ha), (b, hb)) = (corners[i], corners[(i + 1) % 3]);
                if (ha > 0.0) != (hb > 0.0) {
                    places.push(mix([a[0], a[1]], [b[0], b[1]], ha / (ha - hb)));
                }
            }
        }
        let inside = |p: &&P2| p[0] >= area[0] && p[0] <= area[2] && p[1] >= area[1] && p[1] <= area[3];
        ground.budget.charge(ground.outline.len() + pads.iter().map(|pad| pad.closed_ccw.len()).sum::<usize>(), 1)?;
        places.extend(ground.outline.iter().chain(pads.iter().flat_map(|pad| &pad.closed_ccw)).filter(inside));
        let mut turns = vec![0.0, 1.0];
        for p in places {
            let (t, w) = self.locate(p);
            if t > 0.0 && t < 1.0 && w > 0.0 && w <= reach && self.buried_until(t, w - SAME, ground)? {
                turns.push(t);
            }
        }
        Ok(self.sorted(turns))
    }

    /// Distance along the rays only, which is linear in `p`.
    fn locate_width(&self, p: P2) -> f64 {
        let q = [p[0] - self.base[0][0], p[1] - self.base[0][1]];
        let along = [self.base[1][0] - self.base[0][0], self.base[1][1] - self.base[0][1]];
        if along == [0.0; 2] {
            (cross(q, self.dir[1]) + cross(self.dir[0], q)) / cross(self.dir[0], self.dir[1])
        } else {
            cross(along, q) / cross(along, self.dir[0])
        }
    }

    /// In order, without rays that lie on top of each other. Keeps both ends.
    fn sorted(&self, mut turns: Vec<f64>) -> Vec<f64> {
        let length = (self.base[1][0] - self.base[0][0]).hypot(self.base[1][1] - self.base[0][1]);
        let apart = if length > 0.0 { (1e-7 / length).min(0.25) } else { 1e-9 };
        turns.sort_by(f64::total_cmp);
        let mut kept: Vec<f64> = Vec::with_capacity(turns.len());
        for t in turns {
            if kept.last().is_none_or(|&last| t - last > apart) { kept.push(t); }
        }
        if let Some(last) = kept.last_mut() { *last = 1.0; }
        kept
    }

    /// The toe along the whole apron, as straight pieces.
    pub(crate) fn toe(&self, pads: &[ParsedPad], ground: &mut Ground<'_>) -> Result<Vec<ToePiece>, String> {
        let reach = self.ratio * ground.deepest(self.side, self.level) + 1.0;
        let turns = self.turns(reach, pads, ground)?;
        let mut pieces = Vec::new();
        for pair in turns.windows(2) {
            let (from, to) = (pair[0], pair[1]);
            let inner = [0.25, 0.75].map(|t| from + (to - from) * t);
            // Judged inside the piece, because the toe may jump at its ends.
            let [left, right] = inner.map(|t| self.first_exit(t, reach, ground));
            let (Some(w0), Some(w1)) = (left?, right?) else {
                pieces.push(ToePiece { from, to, width: None });
                continue;
            };
            let (p, q) = (self.at(inner[0], w0), self.at(inner[1], w1));
            let line = [q[0] - p[0], q[1] - p[1]];
            let width = |t: f64| {
                let (base, dir) = (self.base_at(t), self.dir_at(t));
                let whole = cross(dir, line);
                let exact = cross([p[0] - base[0], p[1] - base[1]], line) / whole;
                let straight = w0 + (w1 - w0) * (t - inner[0]) / (inner[1] - inner[0]);
                let usable = exact.is_finite() && whole.abs() > 1e-9 * line[0].hypot(line[1]);
                (if usable { exact } else { straight }).clamp(0.0, reach)
            };
            let ends = (self.at(from, width(from)), self.at(to, width(to)));
            let mut parts = vec![from, to];
            // Where the toe runs into a pad or out of one.
            let place = bounds_2d([ends.0, ends.1]);
            ground.budget.charge(pads.len(), 1)?;
            for pad in pads.iter().filter(|pad| !apart(place, pad.bounds)) {
                ground.budget.charge(pad.closed_ccw.len() - 1, 1)?;
                for edge in pad.closed_ccw.windows(2) {
                    let (a, b) = (cross_2d(edge[0], edge[1], ends.0), cross_2d(edge[0], edge[1], ends.1));
                    if (a > 0.0) == (b > 0.0) { continue; }
                    let p = mix(ends.0, ends.1, a / (a - b));
                    let beyond = |k: usize| p[k] < edge[0][k].min(edge[1][k]) - NOISE || p[k] > edge[0][k].max(edge[1][k]) + NOISE;
                    if beyond(0) || beyond(1) { continue; }
                    let t = self.locate(p).0;
                    if t > from && t < to { parts.push(t); }
                }
            }
            parts.sort_by(f64::total_cmp);
            for part in parts.windows(2).filter(|part| part[1] > part[0]) {
                let middle = (part[0] + part[1]) / 2.0;
                let (start, end) = (self.at(middle, 0.0), self.at(middle, width(middle)));
                let mut blocked = false;
                for pad in pads {
                    if enters_pad(start, end, pad, ground.budget)? {
                        blocked = true;
                        break;
                    }
                }
                let width = (!blocked).then(|| [width(part[0]), width(part[1])]);
                pieces.push(ToePiece { from: part[0], to: part[1], width });
            }
        }
        Ok(pieces)
    }
}
