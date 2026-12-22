// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Shared Rust 3D building massing extrusion and bounded glTF 2.0 (.glb) encoder.
//! Missing heights never become measured elevations: estimated massing is always
//! opt-in and explicitly tagged on every emitted feature and GLB node extra.

use crate::overlap::shared_area;
use crate::rounding::{rings_survive, rounded, TOO_FAR};
use crate::geom2d::{
    approx_eq_2d, cross_2d, in_cone_ccw, on_segment_2d, point_in_open_poly_xy, segments_intersect_closed,
    signed_area_2d, triangulate_ccw, MAX_METRES,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[path = "massing_glb.rs"]
mod glb;
pub use glb::encode_massing_glb;

const MAX_RING_VERTICES: usize = 65_536;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum MassingHeight {
    /// Height directly declared by the source attribute (relative to local base plane).
    SourceAttribute { height_m: f64, min_height_m: f64 },
    /// Explicitly opt-in visual massing estimate when source height is absent.
    Estimated { height_m: f64 },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MassingFeatureInput {
    pub id: String,
    /// Exterior ring followed by interior hole rings, closed metric XY in target CRS.
    pub rings: Vec<Vec<[f64; 2]>>,
    pub height: MassingHeight,
    pub source_wkb_hex: String,
    pub attributes: Value,
    /// Optional sampled ground/terrain elevation (metres) where the building sits.
    #[serde(default)]
    pub base_elevation_m: f64,
    /// Optional downward foundation skirt depth (metres) below `base_elevation_m`.
    #[serde(default)]
    pub foundation_depth_m: f64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MassingPart {
    pub name: String,
    pub first_index: u32,
    pub index_count: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MassingMesh {
    pub id: String,
    pub origin: [f64; 3],
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub indices: Vec<u32>,
    #[serde(default)]
    pub parts: Vec<MassingPart>,
    pub estimated: bool,
    pub height_provenance: &'static str,
    pub height_m: f64,
    pub min_height_m: f64,
}

fn edge_blocks_segment(hp: [f64; 2], ep: [f64; 2], u: [f64; 2], v: [f64; 2]) -> bool {
    let shares_hp = approx_eq_2d(u, hp) || approx_eq_2d(v, hp);
    let shares_ep = approx_eq_2d(u, ep) || approx_eq_2d(v, ep);
    if shares_hp && shares_ep {
        return true;
    }
    if shares_hp {
        let other = if approx_eq_2d(u, hp) { v } else { u };
        return on_segment_2d(hp, ep, other);
    }
    if shares_ep {
        let other = if approx_eq_2d(u, ep) { v } else { u };
        return on_segment_2d(hp, ep, other);
    }
    segments_intersect_closed(hp, ep, u, v)
}

fn has_line_of_sight(
    hp: [f64; 2],
    ep: [f64; 2],
    poly: &[[f64; 2]],
    hole: &[[f64; 2]],
    other_holes: &[&[[f64; 2]]],
    orig_exterior: &[[f64; 2]],
    all_holes: &[Vec<[f64; 2]>],
) -> bool {
    if approx_eq_2d(hp, ep) {
        return false;
    }
    let mid = [(hp[0] + ep[0]) * 0.5, (hp[1] + ep[1]) * 0.5];
    if !point_in_open_poly_xy(mid, orig_exterior)
        || all_holes.iter().any(|h| point_in_open_poly_xy(mid, h))
    {
        return false;
    }
    let blocked = |ring: &[[f64; 2]]| {
        let n = ring.len();
        (0..n).any(|i| edge_blocks_segment(hp, ep, ring[i], ring[(i + 1) % n]))
    };
    !blocked(poly) && !blocked(hole) && !other_holes.iter().any(|h| blocked(h))
}

fn bridge_holes(exterior: Vec<[f64; 2]>, holes: &[Vec<[f64; 2]>]) -> Result<Vec<[f64; 2]>, String> {
    if holes.is_empty() {
        return Ok(exterior);
    }
    let orig_exterior = exterior.clone();
    let mut poly = exterior;
    let mut sorted_holes: Vec<(f64, usize)> = holes
        .iter()
        .enumerate()
        .filter_map(|(idx, h)| h.iter().map(|p| p[0]).reduce(f64::max).map(|mx| (mx, idx)))
        .collect();
    sorted_holes.sort_by(|a, b| b.0.total_cmp(&a.0));

    for (order_pos, &(_, hole_idx)) in sorted_holes.iter().enumerate() {
        let hole = &holes[hole_idx];
        if hole.len() < 3 {
            continue;
        }
        let other_holes: Vec<&[[f64; 2]]> = sorted_holes[order_pos + 1..]
            .iter()
            .map(|&(_, idx)| holes[idx].as_slice())
            .collect();
        let mut h_order: Vec<usize> = (0..hole.len()).collect();
        h_order.sort_by(|&a, &b| hole[b][0].total_cmp(&hole[a][0]));

        let mut bridged = None;
        for h_i in h_order {
            let hp = hole[h_i];
            let h_prev = hole[(h_i + hole.len() - 1) % hole.len()];
            let h_next = hole[(h_i + 1) % hole.len()];
            let mut candidates: Vec<(u8, f64, usize)> = poly
                .iter()
                .enumerate()
                .map(|(i, ep)| {
                    let side = u8::from(ep[0] < hp[0] - 1e-9);
                    let dist = (ep[0] - hp[0]).hypot(ep[1] - hp[1]);
                    (side, dist, i)
                })
                .collect();
            candidates.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.total_cmp(&b.1)));

            let pn = poly.len();
            for (_, _, best) in candidates {
                let ep = poly[best];
                let p_prev = poly[(best + pn - 1) % pn];
                let p_next = poly[(best + 1) % pn];
                if !in_cone_ccw(p_prev, ep, p_next, hp) || !in_cone_ccw(h_prev, hp, h_next, ep) {
                    continue;
                }
                if has_line_of_sight(hp, ep, &poly, hole, &other_holes, &orig_exterior, holes) {
                    bridged = Some((h_i, best));
                    break;
                }
            }
            if bridged.is_some() {
                break;
            }
        }
        let (h_i, best) = bridged.ok_or_else(|| {
            "footprint hole has no unobstructed line-of-sight bridge to exterior".to_string()
        })?;
        let mut merged = Vec::with_capacity(poly.len() + hole.len() + 2);
        merged.extend_from_slice(&poly[..=best]);
        for k in 0..hole.len() {
            merged.push(hole[(h_i + k) % hole.len()]);
        }
        merged.push(hole[h_i]);
        merged.push(poly[best]);
        merged.extend_from_slice(&poly[best + 1..]);
        poly = merged;
    }
    Ok(poly)
}

fn normalize_open_ring(ring: &[[f64; 2]], want_ccw: bool) -> Result<Vec<[f64; 2]>, String> {
    if ring.len() < 4 || ring.len() > MAX_RING_VERTICES || ring.first() != ring.last() {
        return Err("massing requires closed finite polygon rings".into());
    }
    if ring.iter().flatten().any(|v| !v.is_finite() || v.abs() > MAX_METRES) {
        return Err("massing coordinates must be finite metric XY".into());
    }
    let area = signed_area_2d(ring);
    if area.abs() < 1e-9 {
        return Err("degenerate zero-area footprint ring".into());
    }
    let mut open = ring[..ring.len() - 1].to_vec();
    if (area > 0.0) != want_ccw {
        open.reverse();
    }
    Ok(open)
}

/// The outline of a cap with its holes bridged in, and its triangles.
type Cap = (Vec<[f64; 2]>, Vec<[usize; 3]>);

/// The roof or floor of a prism. Refuses
/// a prism whose openings, outline or height `[z0, z1]` are lost in f32.
fn cap_triangles(
    exterior: &[[f64; 2]], holes: &[Vec<[f64; 2]>], origin: [f64; 3], [z0, z1]: [f64; 2],
) -> Result<Cap, String> {
    let cap_poly = bridge_holes(exterior.to_vec(), holes)?;
    let drawn = |i: usize| rounded(cap_poly[i], origin);
    // Corners that are nearly straight round to nothing; the walls close over them.
    let whole = triangulate_ccw(&cap_poly)?;
    let covered = whole.iter().map(|t| cross_2d(cap_poly[t[0]], cap_poly[t[1]], cap_poly[t[2]]) / 2.0).sum::<f64>();
    if shared_area(whole.len(), |t| whole[t].map(|i| cap_poly[i]))? > covered * 1e-6 {
        return Err("footprint covers the same ground twice".into());
    }
    let cap_tris: Vec<[usize; 3]> = whole
        .into_iter()
        .filter(|t| cross_2d(drawn(t[0]), drawn(t[1]), drawn(t[2])) > 0.0)
        .collect();
    let rings: Vec<&[[f64; 2]]> = std::iter::once(exterior).chain(holes.iter().map(Vec::as_slice)).collect();
    rings_survive(&rings, origin)?;
    let drawn_height = rounded([0.0, 0.0, z1], origin)[2] - rounded([0.0, 0.0, z0], origin)[2];
    if cap_tris.is_empty() || drawn_height <= 0.0 || (drawn_height - (z1 - z0)).abs() > (z1 - z0) * 5e-2 {
        return Err(TOO_FAR.into());
    }
    Ok((cap_poly, cap_tris))
}

/// Extrude a closed planar footprint (with optional holes) into a 3D prism mesh.
pub fn extrude_footprint_massing(input: &MassingFeatureInput) -> Result<MassingMesh, String> {
    if input.id.is_empty() || input.id.len() > 256 {
        return Err("bounded feature id required".into());
    }
    if input.rings.is_empty() {
        return Err("footprint must contain an exterior ring".into());
    }
    if !input.base_elevation_m.is_finite() || input.base_elevation_m.abs() > 1.0e6 {
        return Err("base_elevation_m must be finite".into());
    }
    if !input.foundation_depth_m.is_finite()
        || input.foundation_depth_m < 0.0
        || input.foundation_depth_m > 500.0
    {
        return Err("foundation_depth_m must be finite and in [0, 500] metres".into());
    }
    let (z0, z1, estimated, provenance) = match input.height {
        MassingHeight::SourceAttribute { height_m, min_height_m } => {
            if !height_m.is_finite()
                || !min_height_m.is_finite()
                || height_m <= min_height_m
                || height_m > 2000.0
                || min_height_m < -500.0
            {
                return Err("source height must be finite and greater than min_height".into());
            }
            // An explicit skirt extends to a depth below ground. Never raise
            // a basement, and preserve a raised bottom if no skirt was requested.
            let bottom = if input.foundation_depth_m > 0.0 {
                min_height_m.min(-input.foundation_depth_m)
            } else {
                min_height_m
            };
            (
                input.base_elevation_m + bottom,
                input.base_elevation_m + height_m,
                false,
                "source-attribute-relative",
            )
        }
        MassingHeight::Estimated { height_m } => {
            if !height_m.is_finite() || height_m <= 0.0 || height_m > 500.0 {
                return Err("estimated massing height must be in (0, 500] metres".into());
            }
            (
                input.base_elevation_m - input.foundation_depth_m,
                input.base_elevation_m + height_m,
                true,
                "estimated-massing",
            )
        }
    };

    let exterior = normalize_open_ring(&input.rings[0], true)?;
    let mut holes = Vec::with_capacity(input.rings.len() - 1);
    for ring in &input.rings[1..] {
        holes.push(normalize_open_ring(ring, false)?);
    }
    let origin = [exterior[0][0], exterior[0][1], input.base_elevation_m];

    let (cap_poly, cap_tris) = cap_triangles(&exterior, &holes, origin, [z0, z1])?;

    let mut positions = Vec::<f32>::new();
    let mut normals = Vec::<f32>::new();
    let mut indices = Vec::<u32>::new();

    let push_v = |p: [f64; 3], n: [f32; 3], pos: &mut Vec<f32>, norm: &mut Vec<f32>| -> u32 {
        let idx = (pos.len() / 3) as u32;
        pos.extend_from_slice(&[
            (p[0] - origin[0]) as f32,
            (p[1] - origin[1]) as f32,
            (p[2] - origin[2]) as f32,
        ]);
        norm.extend_from_slice(&n);
        idx
    };

    // Roof cap (+Z)
    let roof_first = indices.len() as u32;
    let roof_base = (positions.len() / 3) as u32;
    for p in &cap_poly {
        push_v([p[0], p[1], z1], [0.0, 0.0, 1.0], &mut positions, &mut normals);
    }
    for [a, b, c] in &cap_tris {
        indices.extend_from_slice(&[roof_base + *a as u32, roof_base + *b as u32, roof_base + *c as u32]);
    }
    let roof_count = indices.len() as u32 - roof_first;

    // Outward walls for exterior (CCW) and interior holes (CW), plus floor cap (-Z).
    let wall_first = indices.len() as u32;
    for ring in std::iter::once(&exterior).chain(holes.iter()) {
        let n = ring.len();
        for i in 0..n {
            let p0 = ring[i];
            let p1 = ring[(i + 1) % n];
            let dx = p1[0] - p0[0];
            let dy = p1[1] - p0[1];
            let len = dx.hypot(dy);
            if len < 1e-9 {
                continue;
            }
            let [b0, b1, t1, t0] = [[p0[0], p0[1], z0], [p1[0], p1[1], z0], [p1[0], p1[1], z1], [p0[0], p0[1], z1]];
            if rounded(p0, origin) == rounded(p1, origin) {
                continue;
            }
            let wn = [(dy / len) as f32, (-dx / len) as f32, 0.0];
            let v0 = push_v(b0, wn, &mut positions, &mut normals);
            let v1 = push_v(b1, wn, &mut positions, &mut normals);
            let v2 = push_v(t1, wn, &mut positions, &mut normals);
            let v3 = push_v(t0, wn, &mut positions, &mut normals);
            indices.extend_from_slice(&[v0, v1, v2, v0, v2, v3]);
        }
    }
    let floor_base = (positions.len() / 3) as u32;
    for p in &cap_poly {
        push_v([p[0], p[1], z0], [0.0, 0.0, -1.0], &mut positions, &mut normals);
    }
    for [a, b, c] in &cap_tris {
        indices.extend_from_slice(&[floor_base + *a as u32, floor_base + *c as u32, floor_base + *b as u32]);
    }
    let wall_count = indices.len() as u32 - wall_first;

    let mut parts = Vec::with_capacity(2);
    if roof_count > 0 {
        parts.push(MassingPart { name: "roof".into(), first_index: roof_first, index_count: roof_count });
    }
    if wall_count > 0 {
        parts.push(MassingPart { name: "wall".into(), first_index: wall_first, index_count: wall_count });
    }

    Ok(MassingMesh {
        id: input.id.clone(),
        origin,
        positions,
        normals,
        indices,
        parts,
        estimated,
        height_provenance: provenance,
        height_m: z1,
        min_height_m: z0,
    })
}

#[cfg(test)]
#[path = "massing_tests.rs"]
mod tests;
