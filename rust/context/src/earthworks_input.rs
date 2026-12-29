// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What a request has to satisfy before anything is measured: finite terrain that
//! covers its ground once, and pads with sound outlines that keep apart.

use crate::earthworks::{GradingPadInput, TerrainMeshInput};
use crate::earthworks_ground::Tri3;
use crate::earthworks_work::ClipBudget;
use crate::geom2d::{signed_area_2d, triangulate_ccw, MAX_METRES};
use crate::geom2d_clip::{apart, bounds_2d, clip_half_plane, clip_tri_to_tri_xy, poly_area_2d_3d, tri_area_2d};
use crate::overlap::{outline_area, pair_area, shared_ground};
use std::collections::HashSet;

const MAX_TRIANGLES: usize = 500_000;
const MAX_PADS: usize = 64;
const MAX_PAD_VERTICES: usize = 4_096;
const GROUND_TWICE: &str = "the terrain covers the same ground twice";

/// How far pieces of ground that only touch may overlap, in metres: the precision
/// of their national coordinates.
const TOUCHING: f64 = 1e-8;

/// The terrain's vertices around its first one, and where `t.origin` lies from there.
/// National coordinates leave f64 half a nanometre, which is too coarse to tell
/// on which side of a short edge a point lies.
pub(crate) fn validate_terrain(t: &TerrainMeshInput) -> Result<(Vec<[f64; 3]>, [f64; 3]), String> {
    if !t.origin.iter().all(|v| v.is_finite()) { return Err("nonfinite terrain origin".into()); }
    if t.positions.len() < 9 || !t.positions.len().is_multiple_of(3) { return Err("terrain positions must be finite XYZ triples".into()); }
    if t.indices.is_empty() || !t.indices.len().is_multiple_of(3) || t.indices.len() / 3 > MAX_TRIANGLES {
        return Err("terrain indices empty or exceed 500,000 triangles".into());
    }
    let vcount = t.positions.len() / 3;
    let mut local = Vec::with_capacity(vcount);
    for c in t.positions.chunks_exact(3) {
        if !c.iter().all(|v| v.is_finite()) { return Err("nonfinite terrain coordinate".into()); }
        let point = [t.origin[0] + c[0], t.origin[1] + c[1], t.origin[2] + c[2]];
        if point.iter().any(|v| v.abs() > MAX_METRES) { return Err("terrain coordinate exceeds 1e9 metres".into()); }
        local.push([c[0] - t.positions[0], c[1] - t.positions[1], point[2]]);
    }
    if t.indices.iter().any(|&i| (i as usize) >= vcount) { return Err("terrain index out of bounds".into()); }
    Ok((local, [-t.positions[0], -t.positions[1], t.origin[2]]))
}

pub(crate) struct ValidatedPad<'a> {
    pub input: &'a GradingPadInput,
    pub closed_ccw: Vec<[f64; 2]>,
    /// Length of the outline as it was given, with any cut to a courtyard both ways.
    pub perimeter_m: f64,
    pub area_m2: f64,
    /// What rounding may do to its area: a millionth of it plus a micrometre of outline.
    pub allowance_m2: f64,
    pub tris: Vec<[[f64; 2]; 3]>,
    pub bounds: [f64; 4],
}

fn validate_pad<'a>(pad: &'a GradingPadInput, terrain: &TerrainMeshInput) -> Result<ValidatedPad<'a>, String> {
    if pad.id.is_empty() || pad.id.len() > 128 || !pad.target_elevation_m.is_finite() {
        return Err("invalid grading pad id or target elevation".into());
    }
    if pad.batter_slope_ratio.is_some_and(|ratio| !ratio.is_finite() || ratio < 0.0) {
        return Err(format!("batter slope ratio of grading pad '{}' must not be negative", pad.id));
    }
    if pad.polygon_xy.len() < 4 || pad.polygon_xy.len() > MAX_PAD_VERTICES || pad.polygon_xy.first() != pad.polygon_xy.last() {
        return Err("grading pad polygon_xy must be a closed ring of 4..4096 points".into());
    }
    if pad.polygon_xy.iter().flatten().chain([&pad.target_elevation_m]).any(|v| !v.is_finite() || v.abs() > MAX_METRES) {
        return Err("grading pad contains a nonfinite coordinate or one beyond 1e9 metres".into());
    }
    let ring: Vec<[f64; 2]> =
        pad.polygon_xy.iter().map(|p| [0, 1].map(|k| p[k] - terrain.origin[k] - terrain.positions[k])).collect();
    let area = signed_area_2d(&ring);
    if area.abs() < 1e-6 {
        return Err("degenerate zero-area grading pad".into());
    }
    let mut open = ring[..ring.len() - 1].to_vec();
    if area < 0.0 {
        open.reverse();
    }
    let mut closed_ccw = open.clone();
    closed_ccw.push(open[0]);
    let perimeter_m = closed_ccw
        .windows(2)
        .map(|e| (e[1][0] - e[0][0]).hypot(e[1][1] - e[0][1]))
        .sum::<f64>();
    let area_m2 = area.abs();
    let allowance_m2 = (area_m2 + perimeter_m) * 1e-6;
    // Rounding alone could hide all of it, on the terrain or beside it.
    if area_m2 <= allowance_m2 {
        return Err(format!("grading pad '{}' is too thin to compute", pad.id));
    }
    let tris: Vec<[[f64; 2]; 3]> = triangulate_ccw(&open)?.into_iter().map(|t| t.map(|i| open[i])).collect();
    // An outline that runs around some ground twice would count it twice.
    if covers_twice(&tris, perimeter_m * TOUCHING) {
        return Err(format!("the outline of grading pad '{}' covers the same ground twice", pad.id));
    }
    let bounds = bounds_2d(open.iter().copied());
    Ok(ValidatedPad { input: pad, closed_ccw, perimeter_m, area_m2, allowance_m2, tris, bounds })
}

/// Whether the triangles of one pad share more ground than `allowance`.
/// `ClipBudget::reserve` has paid for every pair.
fn covers_twice(tris: &[[[f64; 2]; 3]], allowance: f64) -> bool {
    let placed: Vec<_> = tris.iter().map(|t| (bounds_2d(*t), t)).collect();
    let mut twice = 0.0;
    for (i, (place, tri)) in placed.iter().enumerate() {
        for (other_place, other) in &placed[i + 1..] {
            if apart(*place, *other_place) { continue; }
            twice += pair_area(tri, other);
            if twice > allowance { return true; }
        }
    }
    false
}

fn pads_overlap_xy(a: &ValidatedPad<'_>, b: &ValidatedPad<'_>) -> bool {
    if apart(a.bounds, b.bounds) { return false; }
    let allowance = a.perimeter_m.min(b.perimeter_m) * TOUCHING;
    let mut overlap_area = 0.0f64;
    for t_a in &a.tris {
        let tri_a = [
            [t_a[0][0], t_a[0][1], 0.0],
            [t_a[1][0], t_a[1][1], 0.0],
            [t_a[2][0], t_a[2][1], 0.0],
        ];
        for t_b in &b.tris {
            let poly = clip_tri_to_tri_xy(tri_a, *t_b);
            if poly.len() >= 3 {
                overlap_area += poly_area_2d_3d(&poly);
                if overlap_area > allowance {
                    return true;
                }
            }
        }
    }
    false
}

/// The pads of a request, each sound by itself and none on top of another.
pub(crate) fn validate_pads<'a>(pads: &'a [GradingPadInput], terrain: &TerrainMeshInput) -> Result<Vec<ValidatedPad<'a>>, String> {
    if pads.is_empty() || pads.len() > MAX_PADS {
        return Err("earthworks requires 1..64 grading pads".into());
    }
    let mut ids = HashSet::with_capacity(pads.len());
    if let Some(pad) = pads.iter().find(|pad| !ids.insert(&pad.id)) {
        return Err(format!("two grading pads have the id '{}'", pad.id));
    }
    let validated = pads.iter().map(|pad| validate_pad(pad, terrain)).collect::<Result<Vec<_>, _>>()?;
    for (i, a) in validated.iter().enumerate() {
        for b in &validated[(i + 1)..] {
            if pads_overlap_xy(a, b) {
                return Err(format!("grading pads '{}' and '{}' overlap in XY", a.input.id, b.input.id));
            }
        }
    }
    Ok(validated)
}

/// Ground that is there twice would be dug out twice, and hides ground that is
/// missing. What little rounding leaves of it may still matter on a small pad.
pub(crate) fn check_ground(terrain: &[Tri3], pads: &[ValidatedPad<'_>], budget: &mut ClipBudget) -> Result<(), String> {
    let most = terrain.iter().map(|t| tri_area_2d(t[0], t[1], t[2])).sum::<f64>() * 1e-6;
    let mut doubled = 0.0;
    let mut on_pads = vec![0.0; pads.len()];
    shared_ground(terrain.len(), |t| terrain[t].map(|p| [p[0], p[1]]), |piece| {
        budget.charge(1, 1)?;
        doubled += outline_area(piece);
        if doubled > most { return Err(GROUND_TWICE.into()); }
        let place = bounds_2d(piece.iter().copied());
        for (pad, on_pad) in pads.iter().zip(&mut on_pads).filter(|(pad, _)| !apart(place, pad.bounds)) {
            budget.charge(pad.tris.len(), 1)?;
            let piece: Vec<[f64; 3]> = piece.iter().map(|p| [p[0], p[1], 0.0]).collect();
            *on_pad += pad.tris.iter().map(|t| {
                poly_area_2d_3d(&(0..3).fold(piece.clone(), |piece, i| clip_half_plane(&piece, t[i], t[(i + 1) % 3])))
            }).sum::<f64>();
            if *on_pad > pad.allowance_m2 { return Err(GROUND_TWICE.into()); }
        }
        Ok(())
    })
}
