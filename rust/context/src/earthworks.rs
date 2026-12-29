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
use crate::earthworks_edges::exterior_parts;
use crate::earthworks_ground::{Ground, Tri3};
use crate::earthworks_input::{check_ground, validate_pads, validate_terrain};
use crate::earthworks_mesh::{draw, grade, orient_ccw_xy, ParsedPad};
use crate::earthworks_work::ClipBudget;
use crate::geom2d_clip::{clip_tri_to_tri_xy, poly_area_2d_3d, tri_area_2d};
use crate::landxml_tin::{encode_landxml_tin, Stamp};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TerrainMeshInput {
    pub origin: [f64; 3],
    /// Flat XYZ relative to `origin` in projected metres.
    pub positions: Vec<f64>,
    pub indices: Vec<u32>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GradingPadInput {
    pub id: String,
    /// Closed convex or concave metric XY ring in the same CRS as `TerrainMeshInput`.
    pub polygon_xy: Vec<[f64; 2]>,
    /// Target finished grade elevation (metres, same vertical datum as terrain).
    pub target_elevation_m: f64,
    /// Optional horizontal:vertical batter slope ratio (e.g. 1.5 = 1V:1.5H).
    /// 0 is a vertical edge, like none at all.
    #[serde(default)]
    pub batter_slope_ratio: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EarthworksRequest {
    pub terrain: TerrainMeshInput,
    pub pads: Vec<GradingPadInput>,
    #[serde(default)]
    pub include_graded_mesh: bool,
    #[serde(default)]
    pub include_landxml: bool,
    /// `YYYY-MM-DD` and `HH:MM:SS` for the file header. LandXML 1.2 requires both,
    /// and the caller owns the clock, so that the same request gives the same file.
    #[serde(default)]
    pub landxml_date: Option<String>,
    #[serde(default)]
    pub landxml_time: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PadEarthworksSummary {
    pub id: String,
    pub target_elevation_m: f64,
    /// Volumes, areas and depths of the pad only, without the slopes around it.
    pub cut_volume_m3: f64,
    pub fill_volume_m3: f64,
    pub net_volume_m3: f64,
    pub cut_area_m2: f64,
    pub fill_area_m2: f64,
    pub max_cut_depth_m: f64,
    pub max_fill_depth_m: f64,
    /// Around the pad and its courtyards, without the cuts that join their rings.
    pub perimeter_m: f64,
    /// Ground cut and filled for the sloped batters around the pad. Where two
    /// batters meet, each counts its own part.
    pub batter_cut_volume_m3: f64,
    pub batter_fill_volume_m3: f64,
    /// Farthest that a sloped batter reaches from the pad, corners included. 0 without one.
    pub batter_footprint_width_m: f64,
    /// Farthest that one reaches straight out from an edge. On a hillside a slope
    /// around a corner may run on much farther than this.
    pub batter_edge_width_m: f64,
    /// Pad edge that stands vertical although a batter was asked for, because the
    /// slope never meets the ground on the terrain or only beyond another pad. Edge
    /// where the slope of a deeper pad (cut) or a higher pad (fill) cuts off the pad's
    /// own slope at once is not counted, and neither is an edge that two pads share.
    pub vertical_batter_length_m: f64,
    /// Outer corners that got no slope, although one was asked for, and have a vertical
    /// step beside them to the ground or to another pad's slope. A corner whose own
    /// slope another pad's slope cuts off at once is not counted.
    pub vertical_batter_corners: usize,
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
    /// The totals cover the pads only, without the slopes around them.
    pub total_cut_volume_m3: f64,
    pub total_fill_volume_m3: f64,
    pub total_net_volume_m3: f64,
    pub total_cut_area_m2: f64,
    pub total_fill_area_m2: f64,
    /// Ground cut and filled for the slopes, on top of the totals above.
    pub total_batter_cut_volume_m3: f64,
    pub total_batter_fill_volume_m3: f64,
    pub graded_mesh: Option<GradedTerrainMesh>,
    pub landxml_surface: Option<String>,
}

#[derive(Default)]
pub(crate) struct Accum {
    pub cut_vol: f64,
    pub fill_vol: f64,
    cut_area: f64,
    fill_area: f64,
    max_cut: f64,
    max_fill: f64,
}

/// Integrate exact cut and fill volumes over one triangle (a, b, c) relative to `z_pad`.
pub(crate) fn integrate_triangle(a: [f64; 3], b: [f64; 3], c: [f64; 3], z_pad: f64, acc: &mut Accum) {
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

/// Compute exact analytical cut/fill volumes and optional graded TIN mesh + LandXML export.
pub fn compute_earthworks(req: &EarthworksRequest) -> Result<EarthworksResult, String> {
    compute(req).map(|(result, _)| result)
}

/// The result, and the budget as the work left it.
fn compute(req: &EarthworksRequest) -> Result<(EarthworksResult, ClipBudget), String> {
    let stamp = if req.include_landxml { Some(Stamp::new(req.landxml_date.as_deref(), req.landxml_time.as_deref())?) } else { None };
    let (local, origin) = validate_terrain(&req.terrain)?;
    let mut budget = ClipBudget::reserve(&req.pads, req.terrain.indices.len() / 3)?;
    let terrain: Vec<Tri3> = req
        .terrain
        .indices
        .chunks_exact(3)
        .map(|t| orient_ccw_xy([t[0], t[1], t[2]].map(|i| local[i as usize])))
        .collect();
    let validated = validate_pads(&req.pads, &req.terrain)?;
    check_ground(&terrain, &validated, &mut budget)?;
    let mut summaries = Vec::with_capacity(validated.len());
    let mut parsed_pads = Vec::with_capacity(validated.len());
    let (mut tot_cut, mut tot_fill, mut tot_ca, mut tot_fa) = (0.0, 0.0, 0.0, 0.0);

    for vpad in validated {
        let pad = vpad.input;
        let mut covered = 0.0f64;
        let mut acc = Accum::default();
        let [min_x, min_y, max_x, max_y] = vpad.bounds;
        for &[a, b, c] in &terrain {
            if a[0].max(b[0]).max(c[0]) < min_x || a[0].min(b[0]).min(c[0]) > max_x
                || a[1].max(b[1]).max(c[1]) < min_y || a[1].min(b[1]).min(c[1]) > max_y { continue; }
            for clip_t in &vpad.tris {
                let poly = clip_tri_to_tri_xy([a, b, c], *clip_t);
                if poly.len() < 3 { continue; }
                covered += poly_area_2d_3d(&poly);
                for k in 1..(poly.len() - 1) {
                    integrate_triangle(poly[0], poly[k], poly[k + 1], pad.target_elevation_m, &mut acc);
                }
            }
        }
        let pad_area = vpad.area_m2;
        if covered < pad_area - vpad.allowance_m2 {
            return Err(format!("grading pad '{}' is not completely on the terrain ({covered:.3} of {pad_area:.3} m2)", pad.id));
        }
        let max_depth = acc.max_cut.max(acc.max_fill);
        let batter_slope_ratio = pad.batter_slope_ratio.filter(|r| *r > 0.0);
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
            perimeter_m: vpad.closed_ccw.windows(2).map(|edge| {
                let parts = exterior_parts(edge[0], edge[1], [&vpad.closed_ccw[..]]);
                (edge[1][0] - edge[0][0]).hypot(edge[1][1] - edge[0][1]) * parts.iter().map(|(from, to)| to - from).sum::<f64>()
            }).sum(),
            batter_cut_volume_m3: 0.0,
            batter_fill_volume_m3: 0.0,
            batter_footprint_width_m: 0.0,
            batter_edge_width_m: 0.0,
            vertical_batter_length_m: 0.0,
            vertical_batter_corners: 0,
        });
        parsed_pads.push(ParsedPad {
            closed_ccw: vpad.closed_ccw,
            bounds: vpad.bounds,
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
            batters(&parsed_pads, &mut Ground::new(&terrain, &mut budget)?)?
        } else {
            Batters::default()
        };
        for (summary, extent) in summaries.iter_mut().zip(&batters.extents) {
            summary.batter_cut_volume_m3 = extent.cut_m3;
            summary.batter_fill_volume_m3 = extent.fill_m3;
            summary.batter_footprint_width_m = extent.width_m;
            summary.batter_edge_width_m = extent.edge_width_m;
            summary.vertical_batter_length_m = extent.vertical_m;
            summary.vertical_batter_corners = extent.bare_corners;
        }
        let surface = grade(&terrain, &parsed_pads, &batters, &mut budget)?;
        if want_mesh {
            let drawn = draw(&surface, origin, &parsed_pads, &batters)?;
            graded = Some(GradedTerrainMesh { origin: req.terrain.origin, ..drawn });
        }
    }
    let landxml = match (&graded, stamp) {
        (Some(mesh), Some(stamp)) => Some(encode_landxml_tin(mesh, &stamp)?),
        _ => None,
    };
    let slopes = |volume: fn(&PadEarthworksSummary) -> f64| summaries.iter().map(volume).sum::<f64>();
    let (slope_cut, slope_fill) = (slopes(|pad| pad.batter_cut_volume_m3), slopes(|pad| pad.batter_fill_volume_m3));
    let result = EarthworksResult {
        pads: summaries,
        total_cut_volume_m3: tot_cut,
        total_fill_volume_m3: tot_fill,
        total_net_volume_m3: tot_cut - tot_fill,
        total_cut_area_m2: tot_ca,
        total_fill_area_m2: tot_fa,
        total_batter_cut_volume_m3: slope_cut,
        total_batter_fill_volume_m3: slope_fill,
        graded_mesh: if req.include_graded_mesh { graded } else { None },
        landxml_surface: landxml,
    };
    Ok((result, budget))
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
#[cfg(test)]
#[path = "earthworks_slope_tests.rs"]
mod slope_tests;
#[cfg(test)]
#[path = "earthworks_corner_tests.rs"]
mod corner_tests;
