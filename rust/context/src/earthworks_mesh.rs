// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Graded excavation mesh synthesis and LandXML 1.2 TIN export for earthworks.

use crate::earthworks::GradedTerrainMesh;
use crate::geom2d::{cross_2d, point_in_poly_xy, subtract_triangle_xy, survives_f32, tri_area_2d};
use std::collections::HashMap;
use std::fmt::Write as _;

pub(crate) struct ParsedPad {
    pub closed_ccw: Vec<[f64; 2]>,
    pub tris: Vec<[[f64; 2]; 3]>,
    pub target_z: f64,
    pub batter_slope_ratio: Option<f64>,
}

type Tri3 = [[f64; 3]; 3];

/// Ensure a 3D triangle is oriented CCW in XY for barycentric/clip queries.
fn orient_ccw_xy(t: Tri3) -> Tri3 {
    let area2 = cross_2d([t[0][0], t[0][1]], [t[1][0], t[1][1]], [t[2][0], t[2][1]]);
    if area2 < 0.0 { [t[0], t[2], t[1]] } else { t }
}

fn eval_tri_z(t: &Tri3, p: [f64; 2]) -> Option<f64> {
    let (a, b, c) = ([t[0][0], t[0][1]], [t[1][0], t[1][1]], [t[2][0], t[2][1]]);
    let denom = cross_2d(a, b, c);
    if denom.abs() < 1e-12 { return None; }
    let w0 = cross_2d(b, c, p) / denom;
    let w1 = cross_2d(c, a, p) / denom;
    Some(w0 * t[0][2] + w1 * t[1][2] + (1.0 - w0 - w1) * t[2][2])
}

fn sample_terrain_z(p: [f64; 2], terrain: &[Tri3]) -> Option<f64> {
    for t in terrain {
        if p[0] < t[0][0].min(t[1][0]).min(t[2][0]) - 1e-7
            || p[0] > t[0][0].max(t[1][0]).max(t[2][0]) + 1e-7
            || p[1] < t[0][1].min(t[1][1]).min(t[2][1]) - 1e-7
            || p[1] > t[0][1].max(t[1][1]).max(t[2][1]) + 1e-7
        {
            continue;
        }
        let (a, b, c) = ([t[0][0], t[0][1]], [t[1][0], t[1][1]], [t[2][0], t[2][1]]);
        let denom = cross_2d(a, b, c);
        if denom.abs() < 1e-12 { continue; }
        let w0 = cross_2d(b, c, p) / denom;
        let w1 = cross_2d(c, a, p) / denom;
        let w2 = 1.0 - w0 - w1;
        if w0 >= -1e-7 && w1 >= -1e-7 && w2 >= -1e-7 {
            return Some(w0 * t[0][2] + w1 * t[1][2] + w2 * t[2][2]);
        }
    }
    None
}

/// Clip segment `p0 -> p1` against CCW terrain triangles, returning sorted non-overlapping
/// sub-segments `(t0, t1, z0, z1)` split at any exact `z == target_z` zero crossing.
fn clip_edge_to_terrain(p0: [f64; 2], p1: [f64; 2], target_z: f64, terrain: &[Tri3]) -> Vec<(f64, f64, f64, f64)> {
    let d = [p1[0] - p0[0], p1[1] - p0[1]];
    let (seg_min_x, seg_max_x) = (p0[0].min(p1[0]), p0[0].max(p1[0]));
    let (seg_min_y, seg_max_y) = (p0[1].min(p1[1]), p0[1].max(p1[1]));
    let mut raw = Vec::<(f64, f64, f64, f64)>::new();

    for t in terrain {
        if t[0][0].max(t[1][0]).max(t[2][0]) < seg_min_x - 1e-7
            || t[0][0].min(t[1][0]).min(t[2][0]) > seg_max_x + 1e-7
            || t[0][1].max(t[1][1]).max(t[2][1]) < seg_min_y - 1e-7
            || t[0][1].min(t[1][1]).min(t[2][1]) > seg_max_y + 1e-7
        {
            continue;
        }
        let edges = [
            ([t[0][0], t[0][1]], [t[1][0], t[1][1]]),
            ([t[1][0], t[1][1]], [t[2][0], t[2][1]]),
            ([t[2][0], t[2][1]], [t[0][0], t[0][1]]),
        ];
        let (mut tmin, mut tmax, mut ok) = (0.0f64, 1.0f64, true);
        for (u, v) in edges {
            let f0 = cross_2d(u, v, p0);
            let df = (v[0] - u[0]) * d[1] - (v[1] - u[1]) * d[0];
            if df.abs() < 1e-14 {
                if f0 < -1e-9 { ok = false; break; }
            } else if df > 0.0 {
                tmin = tmin.max(-f0 / df);
            } else {
                tmax = tmax.min(-f0 / df);
            }
            if tmin >= tmax - 1e-9 { ok = false; break; }
        }
        if !ok { continue; }
        let s0 = [p0[0] + d[0] * tmin, p0[1] + d[1] * tmin];
        let s1 = [p0[0] + d[0] * tmax, p0[1] + d[1] * tmax];
        if let (Some(z0), Some(z1)) = (eval_tri_z(t, s0), eval_tri_z(t, s1)) {
            raw.push((tmin, tmax, z0, z1));
        }
    }

    raw.sort_by(|a, b| a.0.total_cmp(&b.0).then_with(|| a.1.total_cmp(&b.1)));
    let mut out = Vec::with_capacity(raw.len() + 2);
    let mut cursor = 0.0f64;
    for (t0, t1, z0, z1) in raw {
        if t1 <= cursor + 1e-9 { continue; }
        let (a_t, a_z) = if t0 < cursor {
            (cursor, z0 + (z1 - z0) * ((cursor - t0) / (t1 - t0)))
        } else {
            (t0, z0)
        };
        cursor = t1;
        let (dz0, dz1) = (a_z - target_z, z1 - target_z);
        if (dz0 < -1e-9 && dz1 > 1e-9) || (dz0 > 1e-9 && dz1 < -1e-9) {
            let tm = a_t + (t1 - a_t) * (-dz0 / (dz1 - dz0)).clamp(0.0, 1.0);
            if tm > a_t + 1e-9 { out.push((a_t, tm, a_z, target_z)); }
            if t1 > tm + 1e-9 { out.push((tm, t1, target_z, z1)); }
        } else {
            out.push((a_t, t1, a_z, z1));
        }
    }
    out
}

/// Most steps to take towards a batter toe. Flat ground needs one; each further
/// step shrinks the error by `ratio * terrain slope`.
const MAX_TOE_STEPS: usize = 32;

/// Resolve outward batter daylight point on the terrain surface at `1V : ratio H`.
/// The toe is only resolved where that slope really meets the ground; otherwise the
/// caller gets the edge point itself and closes the step with a vertical face.
fn resolve_batter_toe(
    s: [f64; 2], z_at_s: f64, out_n: [f64; 2], ratio: f64, pad: &ParsedPad, pads: &[ParsedPad], terrain: &[Tri3],
) -> ([f64; 3], bool) {
    let mut w = ratio * (z_at_s - pad.target_z).abs();
    if w < 1e-6 { return ([s[0], s[1], z_at_s], false); }
    for _ in 0..MAX_TOE_STEPS {
        let q = [s[0] + out_n[0] * w, s[1] + out_n[1] * w];
        if !pads.iter().any(|other| point_in_poly_xy(q, &other.closed_ccw)) {
            if let Some(zq) = sample_terrain_z(q, terrain) {
                let w_next = ratio * (zq - pad.target_z).abs();
                if (w_next - w).abs() < 1e-4 { return ([q[0], q[1], zq], true); }
                w = w_next;
                continue;
            }
        }
        w *= 0.5;
        if w < 1e-4 { break; }
    }
    ([s[0], s[1], z_at_s], false)
}

fn ccw_footprint(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> Option<[[f64; 2]; 3]> {
    let (p0, p1, p2) = ([a[0], a[1]], [b[0], b[1]], [c[0], c[1]]);
    let cr = cross_2d(p0, p1, p2);
    if cr.abs() < 1e-9 { None } else if cr > 0.0 { Some([p0, p1, p2]) } else { Some([p0, p2, p1]) }
}

struct EdgePartition {
    exterior: Vec<(f64, f64)>,
    shared: Vec<(f64, f64, f64)>,
}

/// Partition pad edge `p_a -> p_b` into exterior terrain-meeting sub-intervals and shared intervals
/// abutting opposite edges of adjacent pads `(u0, u1, neighbor_target_z)`.
fn partition_pad_edge(
    pad_idx: usize,
    p_a: [f64; 2],
    p_b: [f64; 2],
    pads: &[ParsedPad],
) -> EdgePartition {
    let (dx, dy) = (p_b[0] - p_a[0], p_b[1] - p_a[1]);
    let len = dx.hypot(dy);
    if len <= 1e-12 {
        return EdgePartition { exterior: Vec::new(), shared: Vec::new() };
    }
    let (ux, uy) = (dx / len, dy / len);
    let mut shared = Vec::<(f64, f64, f64)>::new();
    for (j, other) in pads.iter().enumerate() {
        if j == pad_idx { continue; }
        for edge in other.closed_ccw.windows(2) {
            let (c, d) = (edge[0], edge[1]);
            let (cdx, cdy) = (d[0] - c[0], d[1] - c[1]);
            let cd_len = cdx.hypot(cdy);
            if cd_len <= 1e-12 || (cdx * ux + cdy * uy) / cd_len >= -1.0 + 1e-6 { continue; }
            let perp_c = ((c[0] - p_a[0]) * uy - (c[1] - p_a[1]) * ux).abs();
            let perp_d = ((d[0] - p_a[0]) * uy - (d[1] - p_a[1]) * ux).abs();
            if perp_c >= 1e-7 || perp_d >= 1e-7 { continue; }
            let tc = ((c[0] - p_a[0]) * ux + (c[1] - p_a[1]) * uy) / len;
            let td = ((d[0] - p_a[0]) * ux + (d[1] - p_a[1]) * uy) / len;
            let (u0, u1) = (tc.min(td).max(0.0), tc.max(td).min(1.0));
            if u1 - u0 > 1e-9 { shared.push((u0, u1, other.target_z)); }
        }
    }
    shared.sort_by(|a, b| a.0.total_cmp(&b.0).then_with(|| a.1.total_cmp(&b.1)));
    let mut exterior = Vec::<(f64, f64)>::new();
    let mut cursor = 0.0f64;
    for &(u0, u1, _) in &shared {
        if u0 > cursor + 1e-9 { exterior.push((cursor, u0)); }
        cursor = cursor.max(u1);
    }
    if 1.0 > cursor + 1e-9 { exterior.push((cursor, 1.0)); }
    EdgePartition { exterior, shared }
}

struct TieBackGeometry {
    up_tris: Vec<Tri3>,
    wall_tris: Vec<Tri3>,
    subtract_tris: Vec<[[f64; 2]; 3]>,
}

fn synthesize_pad_tie_backs(pads: &[ParsedPad], terrain: &[Tri3]) -> TieBackGeometry {
    let mut geom = TieBackGeometry { up_tris: Vec::new(), wall_tris: Vec::new(), subtract_tris: Vec::new() };
    for (pad_idx, pad) in pads.iter().enumerate() {
        geom.subtract_tris.extend_from_slice(&pad.tris);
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
                        let (toe0, sl0) = resolve_batter_toe(s0, z0, out_n, ratio, pad, pads, terrain);
                        let (toe1, sl1) = resolve_batter_toe(s1, z1, out_n, ratio, pad, pads, terrain);
                        if sl0 && e0 <= 1e-6 && t0 <= 1e-6 { edge_start_toe[i] = Some(toe0); }
                        if sl1 && e1 >= 1.0 - 1e-6 && t1 >= 1.0 - 1e-6 { edge_end_toe[i] = Some(toe1); }
                        if sl0 || sl1 {
                            for tri in [[p0_pad, toe0, toe1], [p0_pad, toe1, p1_pad]] {
                                if let Some(fp) = ccw_footprint(tri[0], tri[1], tri[2]) {
                                    geom.up_tris.push(tri);
                                    geom.subtract_tris.push(fp);
                                } else {
                                    // Only one toe resolved, so this face stands vertical.
                                    geom.wall_tris.push(tri);
                                }
                            }
                        } else {
                            geom.wall_tris.extend([[p0_pad, toe0, toe1], [p0_pad, toe1, p1_pad]]);
                        }
                    } else {
                        let (t0_pt, t1_pt) = ([s0[0], s0[1], z0], [s1[0], s1[1], z1]);
                        geom.wall_tris.extend([[p0_pad, t0_pt, t1_pt], [p0_pad, t1_pt, p1_pad]]);
                    }
                }
            }
            for (u0, u1, other_z) in shared {
                if pad.target_z <= other_z + 1e-6 { continue; }
                let s0 = [p_a[0] + (p_b[0] - p_a[0]) * u0, p_a[1] + (p_b[1] - p_a[1]) * u0];
                let s1 = [p_a[0] + (p_b[0] - p_a[0]) * u1, p_a[1] + (p_b[1] - p_a[1]) * u1];
                let (s0_hi, s1_hi) = ([s0[0], s0[1], pad.target_z], [s1[0], s1[1], pad.target_z]);
                let (s0_lo, s1_lo) = ([s0[0], s0[1], other_z], [s1[0], s1[1], other_z]);
                geom.wall_tris.extend([[s0_hi, s0_lo, s1_lo], [s0_hi, s1_lo, s1_hi]]);
            }
        }
        if pad.batter_slope_ratio.is_some() {
            for i in 0..n {
                let prev = (i + n - 1) % n;
                if cross_2d([0.0, 0.0], out_normals[prev], out_normals[i]) <= 1e-6 { continue; }
                if let (Some(q_prev), Some(q_next)) = (edge_end_toe[prev], edge_start_toe[i]) {
                    let corner = [open[i][0], open[i][1], pad.target_z];
                    if let Some(fp) = ccw_footprint(corner, q_prev, q_next) {
                        geom.up_tris.push([corner, q_prev, q_next]);
                        geom.subtract_tris.push(fp);
                    }
                }
            }
        }
    }
    geom
}

fn push_tri(mesh: &mut GradedTerrainMesh, tri: Tri3, force_up: bool) -> Result<(), String> {
    let [a, b, c] = tri;
    let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let mut n = [
        ab[1] * ac[2] - ab[2] * ac[1],
        ab[2] * ac[0] - ab[0] * ac[2],
        ab[0] * ac[1] - ab[1] * ac[0],
    ];
    let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
    if len < 1e-12 || !survives_f32(tri, mesh.origin)? { return Ok(()); }
    let (v1, v2) = if force_up && n[2] < 0.0 { n = [-n[0], -n[1], -n[2]]; (c, b) } else { (b, c) };
    let unit = [(n[0] / len) as f32, (n[1] / len) as f32, (n[2] / len) as f32];
    let base = (mesh.positions.len() / 3) as u32;
    for p in [a, v1, v2] {
        mesh.positions.extend_from_slice(&[
            (p[0] - mesh.origin[0]) as f32,
            (p[1] - mesh.origin[1]) as f32,
            (p[2] - mesh.origin[2]) as f32,
        ]);
        mesh.normals.extend_from_slice(&unit);
    }
    mesh.indices.extend_from_slice(&[base, base + 1, base + 2]);
    Ok(())
}

pub(crate) fn build_graded_mesh(
    world: &[[f64; 3]], indices: &[u32], origin: [f64; 3], pads: &[ParsedPad],
) -> Result<GradedTerrainMesh, String> {
    let terrain_tris: Vec<Tri3> = indices
        .chunks_exact(3)
        .map(|tri| orient_ccw_xy([world[tri[0] as usize], world[tri[1] as usize], world[tri[2] as usize]]))
        .collect();
    let tie = synthesize_pad_tie_backs(pads, &terrain_tris);
    let mut mesh = GradedTerrainMesh {
        origin, positions: Vec::new(), normals: Vec::new(), indices: Vec::new(),
    };
    for tri in &terrain_tris {
        let mut remaining = vec![tri.to_vec()];
        for clip_t in &tie.subtract_tris {
            remaining = subtract_triangle_xy(remaining, *clip_t);
            if remaining.is_empty() { break; }
        }
        for poly in remaining {
            for k in 1..(poly.len() - 1) {
                if tri_area_2d(poly[0], poly[k], poly[k + 1]) > 1e-10 {
                    push_tri(&mut mesh, [poly[0], poly[k], poly[k + 1]], true)?;
                }
            }
        }
    }
    for pad in pads {
        for t in &pad.tris {
            push_tri(&mut mesh, [
                [t[0][0], t[0][1], pad.target_z],
                [t[1][0], t[1][1], pad.target_z],
                [t[2][0], t[2][1], pad.target_z],
            ], true)?;
        }
    }
    for &tri in &tie.up_tris { push_tri(&mut mesh, tri, true)?; }
    for &tri in &tie.wall_tris { push_tri(&mut mesh, tri, false)?; }
    Ok(mesh)
}

pub(crate) fn encode_landxml_tin(mesh: &GradedTerrainMesh) -> String {
    // Weld shared vertices using mm-quantized local coordinates for a clean manifold TIN.
    let vcount = mesh.positions.len() / 3;
    let mut vertex_map = HashMap::<(i64, i64, i64), u32>::with_capacity(vcount);
    let mut unique_pnts = Vec::<[f64; 3]>::new();
    let mut remap = Vec::<u32>::with_capacity(vcount);

    for i in 0..vcount {
        let (lx, ly, lz) = (
            f64::from(mesh.positions[i * 3]),
            f64::from(mesh.positions[i * 3 + 1]),
            f64::from(mesh.positions[i * 3 + 2]),
        );
        let key = ((lx * 1000.0).round() as i64, (ly * 1000.0).round() as i64, (lz * 1000.0).round() as i64);
        let id = *vertex_map.entry(key).or_insert_with(|| {
            let next_id = unique_pnts.len() as u32;
            unique_pnts.push([mesh.origin[0] + lx, mesh.origin[1] + ly, mesh.origin[2] + lz]);
            next_id
        });
        remap.push(id);
    }

    let mut xml = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <LandXML xmlns=\"http://www.landxml.org/schema/LandXML-1.2\" version=\"1.2\">\n\
         <Units><Metric linearUnit=\"meter\" areaUnit=\"squareMeter\" volumeUnit=\"cubicMeter\"/></Units>\n\
         <Surfaces><Surface name=\"IfcLiteGradedTerrain\"><Definition surfType=\"TIN\">\n<Pnts>\n",
    );
    for (i, p) in unique_pnts.iter().enumerate() {
        let _ = writeln!(xml, "<P id=\"{}\">{:.4} {:.4} {:.4}</P>", i + 1, p[1], p[0], p[2]);
    }
    xml.push_str("</Pnts>\n<Faces>\n");
    for f in mesh.indices.chunks_exact(3) {
        let (a, b, c) = (remap[f[0] as usize], remap[f[1] as usize], remap[f[2] as usize]);
        if a != b && b != c && c != a {
            let _ = writeln!(xml, "<F>{} {} {}</F>", a + 1, b + 1, c + 1);
        }
    }
    xml.push_str("</Faces>\n</Definition></Surface></Surfaces>\n</LandXML>\n");
    xml
}
