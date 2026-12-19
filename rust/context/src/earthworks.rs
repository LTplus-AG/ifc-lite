// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Exact analytical cut-and-fill earthworks volume calculation, excavation pad
//! grading mesh generation, and LandXML TIN surface export.
//!
//! Clipped terrain triangles whose vertical delta `z_terrain - z_pad` crosses
//! zero are split along the exact `dz = 0` contour line so cut and fill prism
//! volumes integrate with zero discretization error.
//!
//! Every pad must lie completely on the terrain. A pad over missing terrain is
//! refused, because its unmeasured part would otherwise read as zero cut and fill.

use crate::earthworks_batter::{batters, Batters};
use crate::earthworks_ground::{Ground, Tri3};
use crate::earthworks_mesh::{draw, grade, orient_ccw_xy, ParsedPad};
use crate::geom2d::{
    bounds_2d, clip_half_plane, clip_tri_to_tri_xy, poly_area_2d_3d, signed_area_2d, tri_area_2d, triangulate_ccw, MAX_METRES,
};
use crate::landxml_tin::encode_landxml_tin;
use crate::overlap::{outline_area, shared_ground};
use serde::{Deserialize, Serialize};

const MAX_TRIANGLES: usize = 500_000;
const MAX_PADS: usize = 64;
const MAX_PAD_VERTICES: usize = 4_096;
const GROUND_TWICE: &str = "the terrain covers the same ground twice";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TerrainMeshInput {
    pub origin: [f64; 3],
    /// Flat XYZ relative to `origin` in projected metres.
    pub positions: Vec<f64>,
    pub indices: Vec<u32>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GradingPadInput {
    pub id: String,
    /// Closed convex or concave metric XY ring in the same CRS as `TerrainMeshInput`.
    pub polygon_xy: Vec<[f64; 2]>,
    /// Target finished grade elevation (metres, same vertical datum as terrain).
    pub target_elevation_m: f64,
    /// Optional horizontal:vertical batter slope ratio (e.g. 1.5 = 1V:1.5H).
    #[serde(default)]
    pub batter_slope_ratio: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct EarthworksRequest {
    pub terrain: TerrainMeshInput,
    pub pads: Vec<GradingPadInput>,
    #[serde(default)]
    pub include_graded_mesh: bool,
    #[serde(default)]
    pub include_landxml: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PadEarthworksSummary {
    pub id: String,
    pub target_elevation_m: f64,
    pub cut_volume_m3: f64,
    pub fill_volume_m3: f64,
    pub net_volume_m3: f64,
    pub cut_area_m2: f64,
    pub fill_area_m2: f64,
    pub max_cut_depth_m: f64,
    pub max_fill_depth_m: f64,
    pub perimeter_m: f64,
    /// Farthest that a sloped batter reaches out from the pad. 0 without one.
    pub batter_footprint_width_m: f64,
    /// Pad edge that stands vertical although a batter was asked for, because the
    /// slope never meets the ground on the terrain or only beyond another pad.
    pub vertical_batter_length_m: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GradedTerrainMesh {
    pub origin: [f64; 3],
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub indices: Vec<u32>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct EarthworksResult {
    pub pads: Vec<PadEarthworksSummary>,
    pub total_cut_volume_m3: f64,
    pub total_fill_volume_m3: f64,
    pub total_net_volume_m3: f64,
    pub total_cut_area_m2: f64,
    pub total_fill_area_m2: f64,
    pub graded_mesh: Option<GradedTerrainMesh>,
    pub landxml_surface: Option<String>,
}

/// Triangulate a simple 2D polygon (open CCW ring) into convex sub-triangles for clipping.
fn decompose_pad_triangles(open_ccw: &[[f64; 2]]) -> Result<Vec<[[f64; 2]; 3]>, String> {
    let tris = triangulate_ccw(open_ccw)?;
    Ok(tris.into_iter().map(|[a, b, c]| [open_ccw[a], open_ccw[b], open_ccw[c]]).collect())
}

struct Accum {
    cut_vol: f64,
    fill_vol: f64,
    cut_area: f64,
    fill_area: f64,
    max_cut: f64,
    max_fill: f64,
}

/// Integrate exact cut and fill volumes over one triangle (a, b, c) relative to `z_pad`.
fn integrate_triangle(a: [f64; 3], b: [f64; 3], c: [f64; 3], z_pad: f64, acc: &mut Accum) {
    let area = tri_area_2d(a, b, c);
    if area < 1e-12 { return; }
    let mut verts = [(a, a[2] - z_pad), (b, b[2] - z_pad), (c, c[2] - z_pad)];
    for &(_, d) in &verts {
        if d > acc.max_cut { acc.max_cut = d; }
        if -d > acc.max_fill { acc.max_fill = -d; }
    }
    // Ground already at the target grade is neither cut nor fill.
    if verts.iter().all(|&(_, d)| d == 0.0) { return; }
    if verts.iter().all(|&(_, d)| d >= 0.0) {
        acc.cut_area += area;
        acc.cut_vol += area * (verts[0].1 + verts[1].1 + verts[2].1) / 3.0;
        return;
    }
    if verts.iter().all(|&(_, d)| d <= 0.0) {
        acc.fill_area += area;
        acc.fill_vol += area * (-(verts[0].1 + verts[1].1 + verts[2].1)) / 3.0;
        return;
    }
    // Split along exact dz = 0 contour: sort by signed dz so lone vertex is isolated.
    verts.sort_by(|x, y| x.1.total_cmp(&y.1));
    let interp = |u: ([f64; 3], f64), v: ([f64; 3], f64)| -> [f64; 3] {
        let t = (-u.1 / (v.1 - u.1)).clamp(0.0, 1.0);
        [
            u.0[0] + (v.0[0] - u.0[0]) * t,
            u.0[1] + (v.0[1] - u.0[1]) * t,
            z_pad,
        ]
    };
    if verts[1].1 >= 0.0 {
        // Lone negative vertex verts[0]; verts[1], verts[2] >= 0.
        let p01 = interp(verts[0], verts[1]);
        let p02 = interp(verts[0], verts[2]);
        let a_fill = tri_area_2d(verts[0].0, p01, p02);
        acc.fill_area += a_fill;
        acc.fill_vol += a_fill * (-verts[0].1) / 3.0;
        let a_c1 = tri_area_2d(p01, verts[1].0, verts[2].0);
        let a_c2 = tri_area_2d(p01, verts[2].0, p02);
        acc.cut_area += a_c1 + a_c2;
        acc.cut_vol += a_c1 * (verts[1].1 + verts[2].1) / 3.0 + a_c2 * verts[2].1 / 3.0;
    } else {
        // Lone positive vertex verts[2]; verts[0], verts[1] < 0.
        let p02 = interp(verts[0], verts[2]);
        let p12 = interp(verts[1], verts[2]);
        let a_cut = tri_area_2d(p02, p12, verts[2].0);
        acc.cut_area += a_cut;
        acc.cut_vol += a_cut * verts[2].1 / 3.0;
        let a_f1 = tri_area_2d(verts[0].0, verts[1].0, p12);
        let a_f2 = tri_area_2d(verts[0].0, p12, p02);
        acc.fill_area += a_f1 + a_f2;
        acc.fill_vol += a_f1 * (-(verts[0].1 + verts[1].1)) / 3.0 + a_f2 * (-verts[0].1) / 3.0;
    }
}

/// The terrain's vertices around its first one, and where `t.origin` lies from there.
/// National coordinates leave f64 half a nanometre, which is too coarse to tell
/// on which side of a short edge a point lies.
fn validate_terrain(t: &TerrainMeshInput) -> Result<(Vec<[f64; 3]>, [f64; 3]), String> {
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

struct ValidatedPad<'a> {
    input: &'a GradingPadInput,
    closed_ccw: Vec<[f64; 2]>,
    perimeter_m: f64,
    tris: Vec<[[f64; 2]; 3]>,
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
}

fn validate_pad<'a>(pad: &'a GradingPadInput, terrain: &TerrainMeshInput) -> Result<ValidatedPad<'a>, String> {
    if pad.id.is_empty() || pad.id.len() > 128 || !pad.target_elevation_m.is_finite() {
        return Err("invalid grading pad id or target elevation".into());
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
    let tris = decompose_pad_triangles(&open)?;
    let [min_x, min_y, max_x, max_y] = bounds_2d(open.iter().copied());
    Ok(ValidatedPad { input: pad, closed_ccw, perimeter_m, tris, min_x, min_y, max_x, max_y })
}

fn pads_overlap_xy(a: &ValidatedPad<'_>, b: &ValidatedPad<'_>) -> bool {
    if a.max_x <= b.min_x
        || b.max_x <= a.min_x
        || a.max_y <= b.min_y
        || b.max_y <= a.min_y
    {
        return false;
    }
    // Pads that touch may overlap by the precision of their national coordinates.
    let allowance = a.perimeter_m.min(b.perimeter_m) * 1e-8;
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

/// Compute exact analytical cut/fill volumes and optional graded TIN mesh + LandXML export.
pub fn compute_earthworks(req: &EarthworksRequest) -> Result<EarthworksResult, String> {
    let (local, origin) = validate_terrain(&req.terrain)?;
    let terrain: Vec<Tri3> = req
        .terrain
        .indices
        .chunks_exact(3)
        .map(|t| orient_ccw_xy([t[0], t[1], t[2]].map(|i| local[i as usize])))
        .collect();
    // Ground that is there twice would be dug out twice, and hides ground that is missing.
    let doubled = shared_ground(terrain.len(), |t| terrain[t].map(|p| [p[0], p[1]]))?;
    let ground_area = terrain.iter().map(|t| tri_area_2d(t[0], t[1], t[2])).sum::<f64>();
    if doubled.iter().map(|piece| outline_area(piece)).sum::<f64>() > ground_area * 1e-6 {
        return Err(GROUND_TWICE.into());
    }
    if req.pads.is_empty() || req.pads.len() > MAX_PADS {
        return Err("earthworks requires 1..64 grading pads".into());
    }
    let validated = req.pads.iter().map(|pad| validate_pad(pad, &req.terrain)).collect::<Result<Vec<_>, _>>()?;
    for (i, a) in validated.iter().enumerate() {
        for b in &validated[(i + 1)..] {
            if pads_overlap_xy(a, b) {
                return Err(format!("grading pads '{}' and '{}' overlap in XY", a.input.id, b.input.id));
            }
        }
    }
    let mut summaries = Vec::with_capacity(validated.len());
    let mut parsed_pads = Vec::with_capacity(validated.len());
    let (mut tot_cut, mut tot_fill, mut tot_ca, mut tot_fa) = (0.0, 0.0, 0.0, 0.0);

    for vpad in validated {
        let pad = vpad.input;
        let mut covered = 0.0f64;
        let mut acc = Accum { cut_vol: 0.0, fill_vol: 0.0, cut_area: 0.0, fill_area: 0.0, max_cut: 0.0, max_fill: 0.0 };

        for &[a, b, c] in &terrain {
            if a[0].max(b[0]).max(c[0]) < vpad.min_x || a[0].min(b[0]).min(c[0]) > vpad.max_x
                || a[1].max(b[1]).max(c[1]) < vpad.min_y || a[1].min(b[1]).min(c[1]) > vpad.max_y { continue; }
            for clip_t in &vpad.tris {
                let poly = clip_tri_to_tri_xy([a, b, c], *clip_t);
                if poly.len() < 3 { continue; }
                covered += poly_area_2d_3d(&poly);
                for k in 1..(poly.len() - 1) {
                    integrate_triangle(poly[0], poly[k], poly[k + 1], pad.target_elevation_m, &mut acc);
                }
            }
        }
        // Rounding allowance: a millionth of the area plus a micrometre of outline.
        let pad_area = signed_area_2d(&vpad.closed_ccw);
        let allowance = (pad_area + vpad.perimeter_m) * 1e-6;
        // What little is left of doubled ground may still matter on a small pad.
        let twice = doubled.iter().flat_map(|piece| vpad.tris.iter().map(move |t| {
            let piece: Vec<[f64; 3]> = piece.iter().map(|p| [p[0], p[1], 0.0]).collect();
            poly_area_2d_3d(&(0..3).fold(piece, |piece, i| clip_half_plane(&piece, t[i], t[(i + 1) % 3])))
        })).sum::<f64>();
        if twice > allowance { return Err(GROUND_TWICE.into()); }
        if covered < pad_area - allowance {
            return Err(format!("grading pad '{}' is not completely on the terrain ({covered:.3} of {pad_area:.3} m2)", pad.id));
        }
        let max_depth = acc.max_cut.max(acc.max_fill);
        let batter_slope_ratio = pad.batter_slope_ratio.filter(|r| r.is_finite() && *r > 0.0);
        if batter_slope_ratio.is_some_and(|r| !(max_depth * r).is_finite()) { return Err("batter slope ratio is too large".into()); }
        tot_cut += acc.cut_vol;
        tot_fill += acc.fill_vol;
        tot_ca += acc.cut_area;
        tot_fa += acc.fill_area;
        summaries.push(PadEarthworksSummary {
            id: pad.id.clone(),
            target_elevation_m: pad.target_elevation_m,
            cut_volume_m3: acc.cut_vol,
            fill_volume_m3: acc.fill_vol,
            net_volume_m3: acc.cut_vol - acc.fill_vol,
            cut_area_m2: acc.cut_area,
            fill_area_m2: acc.fill_area,
            max_cut_depth_m: acc.max_cut,
            max_fill_depth_m: acc.max_fill,
            perimeter_m: vpad.perimeter_m,
            batter_footprint_width_m: 0.0,
            vertical_batter_length_m: 0.0,
        });
        parsed_pads.push(ParsedPad {
            closed_ccw: vpad.closed_ccw,
            tris: vpad.tris,
            target_z: pad.target_elevation_m,
            batter_slope_ratio,
            max_depth,
        });
    }

    let want_mesh = req.include_graded_mesh || req.include_landxml;
    let sloped = parsed_pads.iter().any(|pad| pad.batter_slope_ratio.is_some());
    let mut graded = None;
    // Batters that cannot be built are refused, whether the caller wants the mesh or not.
    if want_mesh || sloped {
        let batters = if sloped {
            batters(&parsed_pads, &Ground::new(&terrain)?)
        } else {
            Batters { faces: Vec::new(), extents: Vec::new() }
        };
        for (summary, extent) in summaries.iter_mut().zip(&batters.extents) {
            summary.batter_footprint_width_m = extent.width_m;
            summary.vertical_batter_length_m = extent.vertical_m;
        }
        let surface = grade(&terrain, &parsed_pads, &batters)?;
        if want_mesh {
            let drawn = draw(&surface, origin, &parsed_pads, &batters)?;
            graded = Some(GradedTerrainMesh { origin: req.terrain.origin, ..drawn });
        }
    }
    let landxml = match &graded {
        Some(mesh) if req.include_landxml => Some(encode_landxml_tin(mesh)?),
        _ => None,
    };
    Ok(EarthworksResult {
        pads: summaries,
        total_cut_volume_m3: tot_cut,
        total_fill_volume_m3: tot_fill,
        total_net_volume_m3: tot_cut - tot_fill,
        total_cut_area_m2: tot_ca,
        total_fill_area_m2: tot_fa,
        graded_mesh: if req.include_graded_mesh { graded } else { None },
        landxml_surface: landxml,
    })
}

#[cfg(test)]
#[path = "earthworks_tests.rs"]
mod tests;
#[cfg(test)]
#[path = "earthworks_surface_tests.rs"]
mod surface_tests;
#[cfg(test)]
#[path = "earthworks_closed_tests.rs"]
mod closed_tests;
