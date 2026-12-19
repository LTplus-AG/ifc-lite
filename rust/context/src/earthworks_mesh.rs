// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Graded excavation mesh synthesis for earthworks.

use crate::earthworks::GradedTerrainMesh;
use crate::earthworks_batter::{trim_batters, TieBacks};
use crate::geom2d::{cross_2d, poly_area_2d_3d, subtract_convex_xy, tri_area_2d};
use crate::rounding::{movement, overlapping_faces, rings_survive, rounded, survives_f32, TOO_FAR};

/// How far f32 may move ground sideways, in metres. Terrain 80 km across stays below it.
const MAX_SHIFT: f64 = 5e-3;
/// How far f32 may move ground up or down, in metres.
const MAX_LIFT: f64 = 1e-3;

pub(crate) struct ParsedPad {
    pub closed_ccw: Vec<[f64; 2]>,
    pub tris: Vec<[[f64; 2]; 3]>,
    pub target_z: f64,
    pub batter_slope_ratio: Option<f64>,
}

pub(crate) type Tri3 = [[f64; 3]; 3];

/// Ensure a 3D triangle is oriented CCW in XY for barycentric/clip queries.
pub(crate) fn orient_ccw_xy(t: Tri3) -> Tri3 {
    let area2 = cross_2d([t[0][0], t[0][1]], [t[1][0], t[1][1]], [t[2][0], t[2][1]]);
    if area2 < 0.0 { [t[0], t[2], t[1]] } else { t }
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

/// Cut the pads and their batters out of the terrain and fill the opening with
/// them. Every square metre of the terrain is covered exactly once, or it is an error.
pub(crate) fn build_graded_mesh(
    terrain: &[Tri3], origin: [f64; 3], pads: &[ParsedPad], tie: &TieBacks,
) -> Result<GradedTerrainMesh, String> {
    let moved = movement(terrain.iter().flatten().map(|p| [p[0], p[1]]), origin);
    let corners = || terrain.iter().flatten().map(|p| p[2]).chain(pads.iter().map(|pad| pad.target_z));
    if moved > MAX_SHIFT || movement(corners().map(|z| [0.0, 0.0, z]), [0.0, 0.0, origin[2]]) > MAX_LIFT {
        return Err(TOO_FAR.into());
    }
    for pad in pads {
        rings_survive(&[&pad.closed_ccw[..pad.closed_ccw.len() - 1]], origin)?;
    }
    let plan = |t: &Tri3| t.map(|p| [p[0], p[1]]);
    let area = |t: &[[f64; 2]; 3]| cross_2d(t[0], t[1], t[2]).abs() / 2.0;
    let (was, changed) = tie.batters.iter().fold((0.0, 0.0), |(was, changed), face| {
        let exact = area(&plan(&face.tri));
        (was + exact, changed + (area(&plan(&face.tri).map(|p| rounded(p, origin))) - exact).abs())
    });
    if changed > was * 5e-2 { return Err(TOO_FAR.into()); }

    let pad_faces = pads.iter().flat_map(|pad| pad.tris.iter().map(|t| t.map(|p| [p[0], p[1], pad.target_z]).to_vec()));
    let mut faces: Vec<Vec<[f64; 3]>> = pad_faces.chain(trim_batters(&tie.batters)?).collect();
    for tri in terrain {
        let mut remaining = vec![tri.to_vec()];
        let openings = pads.iter().flat_map(|pad| &pad.tris).chain(tie.batters.iter().map(|b| &b.footprint));
        for opening in openings {
            remaining = subtract_convex_xy(remaining, opening);
            if remaining.is_empty() { break; }
        }
        faces.extend(remaining);
    }
    let mut mesh = GradedTerrainMesh {
        origin, positions: Vec::new(), normals: Vec::new(), indices: Vec::new(),
    };
    let mut covered = 0.0;
    for face in &faces {
        covered += poly_area_2d_3d(face);
        for k in 1..(face.len() - 1) {
            if tri_area_2d(face[0], face[k], face[k + 1]) > 1e-10 {
                push_tri(&mut mesh, [face[0], face[k], face[k + 1]], true)?;
            }
        }
    }
    let ground = terrain.iter().map(|t| area(&plan(t))).sum::<f64>();
    let drawn = |i: usize| {
        let i = mesh.indices[i] as usize * 3;
        [f64::from(mesh.positions[i]), f64::from(mesh.positions[i + 1])]
    };
    let overlap = overlapping_faces(mesh.indices.len() / 3, |t| [drawn(3 * t), drawn(3 * t + 1), drawn(3 * t + 2)], moved)?;
    if overlap.is_some() || (covered - ground).abs() > ground * 1e-6 {
        return Err("a batter runs into a grading pad or past the edge of the terrain; move the pads apart or use steeper batters".into());
    }
    for &tri in &tie.walls { push_tri(&mut mesh, tri, false)?; }
    Ok(mesh)
}
