// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The faces that tie grading pads to the ground around them: sloped batters where
//! one is asked for and possible, vertical walls elsewhere.

use crate::earthworks_edges::{batter_toe, clip_edge_to_terrain, eval_tri_z, partition_pad_edge, EdgePartition};
use crate::earthworks_mesh::{ParsedPad, Tri3};
use crate::geom2d::{bounds_2d, clip_tri_to_tri_xy, cross_2d, poly_area_2d_3d, subtract_convex_xy};

fn ccw_footprint(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> Option<[[f64; 2]; 3]> {
    let (p0, p1, p2) = ([a[0], a[1]], [b[0], b[1]], [c[0], c[1]]);
    let cr = cross_2d(p0, p1, p2);
    if cr.abs() < 1e-9 { None } else if cr > 0.0 { Some([p0, p1, p2]) } else { Some([p0, p2, p1]) }
}

/// One sloped face of a pad's batter.
pub(crate) struct BatterFace {
    pub cut: bool,
    pub tri: Tri3,
    /// Its outline on the ground, counter-clockwise.
    pub footprint: [[f64; 2]; 3],
}

/// How far one pad's batters reach.
#[derive(Clone, Copy, Default)]
pub(crate) struct BatterExtent {
    pub width_m: f64,
    pub vertical_m: f64,
}

/// The faces between the pads and the ground.
pub(crate) struct TieBacks {
    pub batters: Vec<BatterFace>,
    pub walls: Vec<Tri3>,
    pub extents: Vec<BatterExtent>,
}

impl TieBacks {
    /// Sort a face into the sloped or the vertical ones. `tri[0]` lies on the pad.
    fn push(&mut self, tri: Tri3) {
        match ccw_footprint(tri[0], tri[1], tri[2]) {
            Some(footprint) => {
                let cut = tri.iter().map(|p| p[2] - tri[0][2]).sum::<f64>() > 0.0;
                self.batters.push(BatterFace { cut, tri, footprint });
            }
            None => self.walls.push(tri),
        }
    }
}

pub(crate) fn tie_pads_to_ground(pads: &[ParsedPad], terrain: &[Tri3]) -> TieBacks {
    let mut geom =
        TieBacks { batters: Vec::new(), walls: Vec::new(), extents: vec![BatterExtent::default(); pads.len()] };
    for (pad_idx, pad) in pads.iter().enumerate() {
        let open = &pad.closed_ccw[..pad.closed_ccw.len() - 1];
        let n = open.len();
        let out_normals: Vec<[f64; 2]> = (0..n).map(|i| {
            let (a, b) = (open[i], open[(i + 1) % n]);
            let len = (b[0] - a[0]).hypot(b[1] - a[1]);
            if len > 1e-12 { [(b[1] - a[1]) / len, -(b[0] - a[0]) / len] } else { [0.0, 0.0] }
        }).collect();
        let mut edge_start_toe: Vec<Option<[f64; 3]>> = vec![None; n];
        let mut edge_end_toe: Vec<Option<[f64; 3]>> = vec![None; n];

        for i in 0..n {
            let (p_a, p_b, out_n) = (open[i], open[(i + 1) % n], out_normals[i]);
            if out_n == [0.0, 0.0] { continue; }
            let EdgePartition { exterior, shared } = partition_pad_edge(pad_idx, p_a, p_b, pads);
            for (e0, e1) in exterior {
                let sub_a = [p_a[0] + (p_b[0] - p_a[0]) * e0, p_a[1] + (p_b[1] - p_a[1]) * e0];
                let sub_b = [p_a[0] + (p_b[0] - p_a[0]) * e1, p_a[1] + (p_b[1] - p_a[1]) * e1];
                for (t0, t1, z0, z1) in clip_edge_to_terrain(sub_a, sub_b, pad.target_z, terrain) {
                    let s0 = [sub_a[0] + (sub_b[0] - sub_a[0]) * t0, sub_a[1] + (sub_b[1] - sub_a[1]) * t0];
                    let s1 = [sub_a[0] + (sub_b[0] - sub_a[0]) * t1, sub_a[1] + (sub_b[1] - sub_a[1]) * t1];
                    if (z0 - pad.target_z).abs() < 1e-6 && (z1 - pad.target_z).abs() < 1e-6 { continue; }
                    let (p0_pad, p1_pad) = ([s0[0], s0[1], pad.target_z], [s1[0], s1[1], pad.target_z]);
                    if let Some(ratio) = pad.batter_slope_ratio {
                        let along = [-out_n[1], out_n[0]];
                        let back = [out_n[1], -out_n[0]];
                        let toe = |s, z, along, inner| {
                            batter_toe(s, z, out_n, ratio, pad.target_z, pads, terrain, along, inner)
                        };
                        let at_grade = |z: f64| (z - pad.target_z).abs() * ratio < 1e-6;
                        let (found0, found1) = (toe(s0, z0, along, t0 > 1e-6), toe(s1, z1, back, t1 < 1.0 - 1e-6));
                        let toe0 = found0.map_or([s0[0], s0[1], z0], |t| t.0);
                        let toe1 = found1.map_or([s1[0], s1[1], z1], |t| t.0);
                        if found0.is_some() && e0 <= 1e-6 && t0 <= 1e-6 { edge_start_toe[i] = Some(toe0); }
                        if found1.is_some() && e1 >= 1.0 - 1e-6 && t1 >= 1.0 - 1e-6 { edge_end_toe[i] = Some(toe1); }
                        let extent = &mut geom.extents[pad_idx];
                        extent.width_m = [found0, found1].iter().flatten().fold(extent.width_m, |w, t| w.max(t.1));
                        if (found0.is_none() && !at_grade(z0)) || (found1.is_none() && !at_grade(z1)) {
                            extent.vertical_m += (s1[0] - s0[0]).hypot(s1[1] - s0[1]);
                        }
                        // A face with one toe at the edge itself stands vertical there.
                        for tri in [[p0_pad, toe0, toe1], [p0_pad, toe1, p1_pad]] {
                            geom.push(tri);
                        }
                    } else {
                        let (t0_pt, t1_pt) = ([s0[0], s0[1], z0], [s1[0], s1[1], z1]);
                        geom.walls.extend([[p0_pad, t0_pt, t1_pt], [p0_pad, t1_pt, p1_pad]]);
                    }
                }
            }
            for (u0, u1, other_z) in shared {
                if pad.target_z <= other_z + 1e-6 { continue; }
                let s0 = [p_a[0] + (p_b[0] - p_a[0]) * u0, p_a[1] + (p_b[1] - p_a[1]) * u0];
                let s1 = [p_a[0] + (p_b[0] - p_a[0]) * u1, p_a[1] + (p_b[1] - p_a[1]) * u1];
                let (s0_hi, s1_hi) = ([s0[0], s0[1], pad.target_z], [s1[0], s1[1], pad.target_z]);
                let (s0_lo, s1_lo) = ([s0[0], s0[1], other_z], [s1[0], s1[1], other_z]);
                geom.walls.extend([[s0_hi, s0_lo, s1_lo], [s0_hi, s1_lo, s1_hi]]);
            }
        }
        if pad.batter_slope_ratio.is_some() {
            for i in 0..n {
                let prev = (i + n - 1) % n;
                if cross_2d([0.0, 0.0], out_normals[prev], out_normals[i]) <= 1e-6 { continue; }
                if let (Some(q_prev), Some(q_next)) = (edge_end_toe[prev], edge_start_toe[i]) {
                    let corner = [open[i][0], open[i][1], pad.target_z];
                    geom.push([corner, q_prev, q_next]);
                }
            }
        }
    }
    geom
}

/// Face pairs to compare when batters meet.
const MAX_PAIRS: usize = 4_000_000;

/// The batter faces without the parts where another batter goes further. Where two
/// cuts meet, the ground between them is taken down to the lower one; where two
/// fills meet, it is filled up to the higher one.
pub(crate) fn trim_batters(batters: &[BatterFace]) -> Result<Vec<Vec<[f64; 3]>>, String> {
    let boxes: Vec<[f64; 4]> = batters.iter().map(|b| bounds_2d(b.footprint)).collect();
    let mut order: Vec<usize> = (0..batters.len()).collect();
    order.sort_by(|&a, &b| boxes[a][0].total_cmp(&boxes[b][0]));
    let mut trimmed: Vec<Vec<Vec<[f64; 3]>>> = batters.iter().map(|b| vec![b.tri.to_vec()]).collect();
    let mut pairs = 0usize;
    for (k, &i) in order.iter().enumerate() {
        for &j in order[k + 1..].iter().take_while(|&&j| boxes[j][0] < boxes[i][2]) {
            pairs += 1;
            if pairs > MAX_PAIRS { return Err("batters have too many faces to compare".into()); }
            if boxes[j][1] >= boxes[i][3] || boxes[i][1] >= boxes[j][3] { continue; }
            let (a, b) = (&batters[i], &batters[j]);
            // Where both lie, with the height of `a` above `b`.
            let shared = clip_tri_to_tri_xy(a.tri, b.footprint);
            if shared.len() < 3 || poly_area_2d_3d(&shared) <= 1e-9 { continue; }
            let above: Option<Vec<[f64; 3]>> =
                shared.iter().map(|p| eval_tri_z(&b.tri, [p[0], p[1]]).map(|z| [p[0], p[1], p[2] - z])).collect();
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
                    trimmed[face] = subtract_convex_xy(std::mem::take(&mut trimmed[face]), &outline);
                }
            }
        }
    }
    Ok(trimmed.into_iter().flatten().collect())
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
