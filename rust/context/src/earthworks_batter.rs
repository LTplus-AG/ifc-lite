// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The sloped batters around grading pads, where one is asked for and possible.

use crate::earthworks_corners::{bare_corners, outer_corners, Gap};
use crate::earthworks_edges::{clip_edge_to_terrain, exterior_parts};
use crate::earthworks_ground::{eval_tri_z, Ground, Tri3};
use crate::earthworks_index::PlaceIndex;
use crate::earthworks_mesh::ParsedPad;
use crate::earthworks_toe::{corner_rays, Apron, SAME};
use crate::earthworks_volume::measure;
use crate::earthworks_work::ClipBudget;
use crate::geom2d::cross_2d;
use crate::geom2d_clip::{apart, bounds_2d, clip_tri_to_tri_xy, poly_area_2d_3d, subtract_convex_xy};

/// Ground closer to the pad's level than this needs no batter, in metres.
const AT_GRADE: f64 = 1e-6;

/// One face of a pad's batter.
pub(crate) struct BatterFace {
    pub pad: usize,
    pub cut: bool,
    /// Counter-clockwise in plan.
    pub tri: Tri3,
    pub footprint: [[f64; 2]; 3],
    /// A large triangle in the same plane. The face may be far too thin to tell
    /// which of two batters lies lower.
    pub plane: Tri3,
}

/// How far one pad's batters reach and how much ground they move.
#[derive(Clone, Copy, Default)]
pub(crate) struct BatterExtent {
    /// Farthest from the pad, and farthest straight out from an edge.
    pub width_m: f64,
    pub edge_width_m: f64,
    pub vertical_m: f64,
    pub bare_corners: usize,
    pub cut_m3: f64,
    pub fill_m3: f64,
}

#[derive(Default)]
pub(crate) struct Batters {
    pub faces: Vec<BatterFace>,
    /// What is left of the faces where batters meet.
    pub parts: Vec<Part>,
    pub extents: Vec<BatterExtent>,
    /// Where a slope was asked for around a corner and none was made.
    gaps: Vec<Gap>,
}

/// What one end of an edge leaves for the corner next to it.
#[derive(Clone, Copy)]
struct EdgeEnd {
    side: f64,
    width: f64,
}

impl Batters {
    /// Add the faces of one apron. Returns what lies at its first and last ray.
    fn lay(&mut self, pad: usize, apron: &Apron, pads: &[ParsedPad], ground: &mut Ground<'_>) -> Result<[Option<EdgeEnd>; 2], String> {
        let pieces = apron.toe(pads, ground)?;
        let end = |width: Option<f64>| width.map(|width| EdgeEnd { side: apron.side, width });
        let ends = [
            end(pieces.first().and_then(|p| p.width).map(|w| w[0])),
            end(pieces.last().and_then(|p| p.width).map(|w| w[1])),
        ];
        let mut before: Option<f64> = None;
        for piece in pieces {
            let (b0, b1) = (apron.base_at(piece.from), apron.base_at(piece.to));
            let Some([mut w0, w1]) = piece.width else {
                self.extents[pad].vertical_m += (b1[0] - b0[0]).hypot(b1[1] - b0[1]);
                if apron.is_corner() {
                    self.gaps.push(Gap { pad, corner: b0, out: apron.dir_at((piece.from + piece.to) / 2.0) });
                }
                before = None;
                continue;
            };
            // Pieces that meet share the very same point.
            if let Some(w) = before.filter(|w| (w - w0).abs() <= SAME) { w0 = w; }
            before = Some(w1);
            let extent = &mut self.extents[pad];
            let width = apron.length(piece.from, w0).max(apron.length(piece.to, w1));
            extent.width_m = extent.width_m.max(width);
            if !apron.is_corner() { extent.edge_width_m = extent.edge_width_m.max(width); }
            let on_pad = |p: [f64; 2]| [p[0], p[1], apron.level];
            let toe = |t: f64, w: f64| { let p = apron.at(t, w); [p[0], p[1], apron.height(w)] };
            let (q0, q1) = (toe(piece.from, w0), toe(piece.to, w1));
            for tri in [[on_pad(b0), q0, q1], [on_pad(b0), q1, on_pad(b1)]] {
                let doubled = cross_2d([tri[0][0], tri[0][1]], [tri[1][0], tri[1][1]], [tri[2][0], tri[2][1]]);
                // Too small to see; the ground stays in its place.
                if doubled.abs() < 1e-9 { continue; }
                let tri = if doubled > 0.0 { tri } else { [tri[0], tri[2], tri[1]] };
                self.faces.push(BatterFace { pad, cut: apron.side > 0.0, tri, footprint: tri.map(|p| [p[0], p[1]]), plane: apron.plane() });
            }
        }
        Ok(ends)
    }
}

/// The batters of every pad that asks for one.
pub(crate) fn batters(pads: &[ParsedPad], ground: &mut Ground<'_>) -> Result<Batters, String> {
    let mut made = Batters { extents: vec![BatterExtent::default(); pads.len()], ..Default::default() };
    for (pad_idx, pad) in pads.iter().enumerate() {
        let Some(ratio) = pad.batter_slope_ratio else { continue };
        let open = &pad.closed_ccw[..pad.closed_ccw.len() - 1];
        let n = open.len();
        let outward: Vec<[f64; 2]> = (0..n).map(|i| {
            let (a, b) = (open[i], open[(i + 1) % n]);
            let len = (b[0] - a[0]).hypot(b[1] - a[1]);
            if len > 1e-12 { [(b[1] - a[1]) / len, -(b[0] - a[0]) / len] } else { [0.0, 0.0] }
        }).collect();
        let mut starts: Vec<Option<EdgeEnd>> = vec![None; n];
        let mut stops = starts.clone();
        for i in 0..n {
            let (a, b, out) = (open[i], open[(i + 1) % n], outward[i]);
            if out == [0.0; 2] { continue; }
            let on_edge = |from: [f64; 2], to: [f64; 2], t: f64| [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];
            for (e0, e1) in exterior_parts(a, b, pads.iter().map(|pad| &pad.closed_ccw[..])) {
                let (from, to) = (on_edge(a, b, e0), on_edge(a, b, e1));
                for (t0, t1, z0, z1) in clip_edge_to_terrain(from, to, pad.target_z, ground)? {
                    let deepest = if (z0 - pad.target_z).abs() > (z1 - pad.target_z).abs() { z0 } else { z1 };
                    if (deepest - pad.target_z).abs() < AT_GRADE { continue; }
                    let apron = Apron {
                        base: [on_edge(from, to, t0), on_edge(from, to, t1)],
                        dir: [out; 2],
                        side: (deepest - pad.target_z).signum(),
                        level: pad.target_z,
                        ratio,
                    };
                    let [first, last] = made.lay(pad_idx, &apron, pads, ground)?;
                    if e0 <= 1e-9 && t0 <= 1e-9 { starts[i] = first; }
                    if e1 >= 1.0 - 1e-9 && t1 >= 1.0 - 1e-9 { stops[i] = last; }
                }
            }
        }
        let real: Vec<[bool; 2]> = (0..n).map(|i| {
            let parts = exterior_parts(open[i], open[(i + 1) % n], [&pad.closed_ccw[..]]);
            [parts.first().is_some_and(|part| part.0 <= 1e-9), parts.last().is_some_and(|part| part.1 >= 1.0 - 1e-9)]
        }).collect();
        for [arrives, leaves] in outer_corners(open, &outward, &real) {
            let corner = open[(arrives + 1) % n];
            // Around an outer corner, if the batters on both sides of it get there.
            let side = match (stops[arrives], starts[leaves]) {
                (Some(p), Some(q)) if p.width > SAME && q.width > SAME && p.side == q.side => Some(p.side),
                _ => None,
            };
            for rays in corner_rays(outward[arrives], outward[leaves]).windows(2) {
                let Some(side) = side else {
                    made.gaps.push(Gap { pad: pad_idx, corner, out: [rays[0][0] + rays[1][0], rays[0][1] + rays[1][1]] });
                    continue;
                };
                let apron = Apron { base: [corner; 2], dir: [rays[0], rays[1]], side, level: pad.target_z, ratio };
                made.lay(pad_idx, &apron, pads, ground)?;
            }
        }
    }
    let bare = bare_corners(&made.gaps, &made.faces, pads, ground)?;
    for (extent, bare) in made.extents.iter_mut().zip(bare) { extent.bare_corners = bare; }
    made.parts = trim_batters(&made.faces, ground.budget)?;
    measure(&mut made, ground)?;
    Ok(made)
}

/// A convex part of a batter face, with the index of that face.
pub(crate) type Part = (usize, Vec<[f64; 3]>);

/// Face pairs to compare when batters meet.
const MAX_PAIRS: usize = 4_000_000;

/// The batter faces without the parts where another batter goes further. Where two
/// cuts meet, the ground between them is taken down to the lower one; where two
/// fills meet, it is filled up to the higher one.
fn trim_batters(batters: &[BatterFace], budget: &mut ClipBudget) -> Result<Vec<Part>, String> {
    let boxes: Vec<[f64; 4]> = batters.iter().map(|b| bounds_2d(b.footprint)).collect();
    let index = PlaceIndex::new(batters.len(), |i| batters[i].footprint.to_vec())?;
    let mut trimmed: Vec<Vec<Vec<[f64; 3]>>> = batters.iter().map(|b| vec![b.tri.to_vec()]).collect();
    let mut pairs = 0usize;
    for i in 0..batters.len() {
        for j in index.over(&batters[i].footprint, budget)?.into_iter().filter(|&j| j > i) {
            pairs += 1;
            if pairs > MAX_PAIRS { return Err("batters have too many faces to compare".into()); }
            if apart(boxes[i], boxes[j]) { continue; }
            let (a, b) = (&batters[i], &batters[j]);
            // Where both lie, with the height of `a` above `b`.
            budget.charge(1, 1)?;
            let shared = clip_tri_to_tri_xy(a.tri, b.footprint);
            if shared.len() < 3 || poly_area_2d_3d(&shared) <= 1e-9 { continue; }
            let above: Option<Vec<[f64; 3]>> =
                shared.iter().map(|p| height_above(&a.plane, &b.plane, [p[0], p[1]])).collect();
            let Some(above) = above else { continue };
            if a.cut != b.cut && above.iter().any(|p| p[2].abs() > 1e-3) {
                return Err("a cut batter and a fill batter cover the same ground; move the pads apart or use steeper batters".into());
            }
            // Faces at the same height are one surface, which the first one keeps.
            let sign = if a.cut { 1.0 } else { -1.0 };
            let same = above.iter().all(|p| p[2].abs() <= 1e-7);
            for (face, side) in [(i, sign), (j, -sign)] {
                let loses = if same { if face == i { Vec::new() } else { above.clone() } } else { keep_above(&above, side) };
                if loses.len() >= 3 {
                    let outline: Vec<[f64; 2]> = loses.iter().map(|p| [p[0], p[1]]).collect();
                    budget.charge(trimmed[face].len(), 1)?;
                    trimmed[face] = subtract_convex_xy(std::mem::take(&mut trimmed[face]), &outline);
                }
            }
        }
    }
    Ok(trimmed.into_iter().enumerate().flat_map(|(i, parts)| parts.into_iter().map(move |part| (i, part))).collect())
}

/// `p` with the height of one plane above the other there.
fn height_above(a: &Tri3, b: &Tri3, p: [f64; 2]) -> Option<[f64; 3]> {
    Some([p[0], p[1], eval_tri_z(a, p)? - eval_tri_z(b, p)?])
}

/// The part of a convex polygon where `side * z` is positive.
fn keep_above(poly: &[[f64; 3]], side: f64) -> Vec<[f64; 3]> {
    let mut out = Vec::with_capacity(poly.len() + 1);
    for (i, &p) in poly.iter().enumerate() {
        let q = poly[(i + 1) % poly.len()];
        if side * p[2] >= 0.0 { out.push(p); }
        if (p[2] > 0.0 && q[2] < 0.0) || (p[2] < 0.0 && q[2] > 0.0) {
            let t = p[2] / (p[2] - q[2]);
            out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, 0.0]);
        }
    }
    out
}
