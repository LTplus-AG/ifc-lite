// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The graded surface: pads and batters in the place of the ground that they
//! replace. It is built and checked in f64, then drawn in f32 and checked again.

use crate::earthworks::GradedTerrainMesh;
use crate::earthworks_batter::{trim_batters, Batters};
use crate::earthworks_ground::{PlaceIndex, Tri3};
use crate::earthworks_walls::{is_sliver, walls, Face};
use crate::geom2d::{bounds_2d, cross_2d, subtract_convex_xy};
use crate::overlap::shared_area;
use crate::rounding::{movement, rings_survive, rounded, survives_f32, TOO_FAR};

/// How far f32 may move a vertex sideways, in metres. Terrain 80 km across stays below it.
const MAX_SHIFT: f64 = 5e-3;
/// How far f32 may move a vertex up or down, in metres.
const MAX_LIFT: f64 = 1e-3;
/// Share of a depth or of a batter that f32 may change.
const MAX_CHANGE: f64 = 5e-2;
/// Share of the whole ground that f32 may change, at its outline.
const MAX_GROUND_CHANGE: f64 = 1e-2;
/// Depths below this are f64 noise, in metres.
const NO_DEPTH: f64 = 1e-6;

pub(crate) struct ParsedPad {
    pub closed_ccw: Vec<[f64; 2]>,
    pub tris: Vec<[[f64; 2]; 3]>,
    pub target_z: f64,
    pub batter_slope_ratio: Option<f64>,
    /// The deepest cut or fill on it.
    pub max_depth: f64,
}

/// Ensure a 3D triangle is oriented CCW in XY for barycentric/clip queries.
pub(crate) fn orient_ccw_xy(t: Tri3) -> Tri3 {
    let area2 = cross_2d([t[0][0], t[0][1]], [t[1][0], t[1][1]], [t[2][0], t[2][1]]);
    if area2 < 0.0 { [t[0], t[2], t[1]] } else { t }
}

fn plan(t: &Tri3) -> [[f64; 2]; 3] {
    t.map(|p| [p[0], p[1]])
}
fn area(t: [[f64; 2]; 3]) -> f64 {
    cross_2d(t[0], t[1], t[2]) / 2.0
}

/// The finished surface in f64. Its faces cover every square metre of the terrain
/// exactly once, and its walls close every step between them.
pub(crate) struct GradedSurface {
    ground: Vec<Tri3>,
    walls: Vec<Tri3>,
}

/// Cut the pads and their batters out of the terrain and fill the opening with them.
pub(crate) fn grade(terrain: &[Tri3], pads: &[ParsedPad], batters: &Batters) -> Result<GradedSurface, String> {
    let pad_faces = pads.iter().flat_map(|pad| {
        pad.tris.iter().map(|t| t.map(|p| [p[0], p[1], pad.target_z])).map(|plane| Face { outline: plane.to_vec(), plane })
    });
    let mut faces: Vec<Face> = pad_faces.collect();
    let parts = trim_batters(&batters.faces)?;
    faces.extend(parts.into_iter().map(|(i, outline)| Face { outline, plane: batters.faces[i].plane }));
    let made = faces.len();
    let openings: Vec<&[[f64; 2]; 3]> =
        pads.iter().flat_map(|pad| &pad.tris).chain(batters.faces.iter().map(|b| &b.footprint)).collect();
    let index = PlaceIndex::new(openings.len(), |i| bounds_2d(*openings[i]))?;
    for tri in terrain {
        let mut remaining = vec![tri.to_vec()];
        for i in index.near(bounds_2d(plan(tri))) {
            remaining = subtract_convex_xy(remaining, openings[i]);
            if remaining.is_empty() { break; }
        }
        faces.extend(remaining.into_iter().map(|outline| Face { outline, plane: *tri }));
    }
    let ground: Vec<Tri3> = faces
        .iter()
        .filter(|f| !f.is_sliver())
        .flat_map(|f| (1..f.outline.len() - 1).map(|k| [f.outline[0], f.outline[k], f.outline[k + 1]]))
        .filter(|t| !is_sliver(t))
        .collect();
    let expected = terrain.iter().map(|t| area(plan(t))).sum::<f64>();
    let covered = ground.iter().map(|t| area(plan(t))).sum::<f64>();
    let doubled = shared_area(ground.len(), |i| plan(&ground[i]))?;
    if (covered - expected).abs().max(doubled) > expected * 1e-6 {
        let pad=&pads[0].closed_ccw; let c=pad[0];
        let inside=|o:&[[f64;2]],p:[f64;2]| (0..o.len()).all(|i| cross_2d(o[i],o[(i+1)%o.len()],p)>0.0);
        let mut n=0; 
        'o: for x in 0..800 { for y in 0..800 { let p=[c[0]-20.0+x as f64*0.0631, c[1]-20.0+y as f64*0.0631];
          let f=faces.iter().filter(|f| inside(&f.outline.iter().map(|q|[q[0],q[1]]).collect::<Vec<_>>(),p)).count();
          if f!=1 { let b:Vec<_>=batters.faces.iter().enumerate().filter(|(_,b)|inside(&b.footprint,p)).map(|(i,b)|(i,b.cut,crate::earthworks_ground::eval_tri_z(&b.plane,p).unwrap()-pads[0].target_z, b.footprint.map(|q|[((q[0]-c[0])*1e4).round()/1e4,((q[1]-c[1])*1e4).round()/1e4]))).collect();
            eprintln!("DBG covered {f}x at {:?}: {:?}", [p[0]-c[0],p[1]-c[1]], b); n+=1; if n>3 {break 'o;} } } }
        eprintln!("DBG pad {:?} missing {}", pad.iter().map(|p|[p[0]-c[0],p[1]-c[1]]).collect::<Vec<_>>(), covered-expected);
        return Err("a batter runs into a grading pad or past the edge of the terrain; move the pads apart or use steeper batters".into());
    }
    let walls = walls(&faces, made)?;
    Ok(GradedSurface { ground, walls })
}

fn push_tri(mesh: &mut GradedTerrainMesh, tri: Tri3) -> Result<(), String> {
    let [a, b, c] = tri;
    let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [
        ab[1] * ac[2] - ab[2] * ac[1],
        ab[2] * ac[0] - ab[0] * ac[2],
        ab[0] * ac[1] - ab[1] * ac[0],
    ];
    let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
    let [x, y, z] = movement(tri, mesh.origin);
    if x.max(y) > MAX_SHIFT || z > MAX_LIFT { return Err(TOO_FAR.into()); }
    if len < 1e-12 || !survives_f32(tri, mesh.origin)? { return Ok(()); }
    let unit = n.map(|v| (v / len) as f32);
    let base = (mesh.positions.len() / 3) as u32;
    for p in tri {
        mesh.positions.extend(rounded(p, mesh.origin).map(|v| v as f32));
        mesh.normals.extend_from_slice(&unit);
    }
    mesh.indices.extend_from_slice(&[base, base + 1, base + 2]);
    Ok(())
}

/// The surface as f32 vertices around `origin`, which is given in its own coordinates. Everything that the summary
/// reports has to be there once it is drawn, or it is an error.
pub(crate) fn draw(
    surface: &GradedSurface, origin: [f64; 3], pads: &[ParsedPad], batters: &Batters,
) -> Result<GradedTerrainMesh, String> {
    let mut mesh = GradedTerrainMesh { origin, positions: Vec::new(), normals: Vec::new(), indices: Vec::new() };
    for &tri in &surface.ground { push_tri(&mut mesh, tri)?; }
    let ground_faces = mesh.indices.len() / 3;
    for &tri in &surface.walls { push_tri(&mut mesh, tri)?; }

    let [x, y, _] = movement(surface.ground.iter().flatten().copied(), origin);
    for (i, pad) in pads.iter().enumerate() {
        rings_survive(&[&pad.closed_ccw[..pad.closed_ccw.len() - 1]], origin)?;
        // Around the pad, where its depth shows.
        let made = || batters.faces.iter().filter(|face| face.pad == i);
        let [min_x, min_y, max_x, max_y] = bounds_2d(pad.closed_ccw.iter().copied().chain(made().flat_map(|f| f.footprint)));
        let here = surface.ground.iter().chain(&surface.walls).flatten().copied().filter(|p| {
            p[0] >= min_x - 1e-6 && p[0] <= max_x + 1e-6 && p[1] >= min_y - 1e-6 && p[1] <= max_y + 1e-6
        });
        if pad.max_depth > NO_DEPTH && 2.0 * movement(here, origin)[2] > MAX_CHANGE * pad.max_depth {
            return Err(TOO_FAR.into());
        }
        let was = made().map(|face| area(face.footprint)).sum::<f64>();
        let changed = made()
            .map(|face| (area(face.footprint.map(|p| rounded(p, origin))) - area(face.footprint)).abs())
            .sum::<f64>();
        if changed > was * MAX_CHANGE { return Err(TOO_FAR.into()); }
    }
    let drawn = |t: usize| {
        [0, 1, 2].map(|k| {
            let i = mesh.indices[3 * t + k] as usize * 3;
            [f64::from(mesh.positions[i]), f64::from(mesh.positions[i + 1])]
        })
    };
    let was = surface.ground.iter().map(|t| area(plan(t))).sum::<f64>();
    let is = (0..ground_faces).map(|t| area(drawn(t))).sum::<f64>();
    // Faces that met along an edge may now reach over it by as much as it moved.
    let edges = surface.ground.iter().map(|t| {
        (0..3).map(|i| (t[(i + 1) % 3][0] - t[i][0]).hypot(t[(i + 1) % 3][1] - t[i][1])).sum::<f64>()
    });
    let reach = edges.sum::<f64>() * (x + y) + was * 1e-6;
    if (is - was).abs() > was * MAX_GROUND_CHANGE || shared_area(ground_faces, drawn)? > reach {
        return Err(TOO_FAR.into());
    }
    Ok(mesh)
}
