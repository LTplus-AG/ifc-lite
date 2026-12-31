// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Preserve the lateral tessellation of isolated blind pockets (#14980).
//!
//! A remote floor can qualify a cap whose box probe lands in a hole
//! outside its footprint. Removing that spurious extension also switches the whole batch
//! from fused slabs to a single N-ary cut. Even an untouched hole can move:
//! different diagonals intersect the skin at different rounded positions.
//! Keep the old construction partition only inside homogeneous material.
//! The vertical map back to the prepared depth fixes the skin pointwise.

use super::{prisms::Footprint, Mesh, UnionCand};
use crate::kernel::mesh_bridge::{snap, SNAP_GRID};
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use crate::router::voids::geom::point_inside_mesh_agreed;
use nalgebra::{Point3, Vector2, Vector3};

type XY = Vector2<f64>;
const MARGIN: f64 = 4.0 * SNAP_GRID;
/// Allow only roundoff when identifying vertices fixed to the host skin.
const SKIN_EPS_M: f64 = 1e-12;
const MAX_FACES: usize = 256;

// A margin for rejecting near neighbours and identifying snapped copies of
// a corner. Never used to merge points or to relax the topology ledger.
struct Quad([XY; 4]);

impl Quad {
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn from_prism(mesh: &Mesh, f: &Footprint) -> Option<Self> {
        if mesh.indices.len() != 36 || mesh.positions.len() > 108 || !paired(mesh) {
            return None;
        }
        let mut columns = Vec::with_capacity(4);
        for p in mesh.positions.chunks_exact(3) {
            let xy = XY::new(p[0] as f64, p[1] as f64);
            if !columns.contains(&xy) {
                columns.push(xy);
            }
        }
        let mut points: [XY; 4] = columns.try_into().ok()?;
        let centre = points.iter().copied().sum::<XY>() / 4.0;
        if points.iter().any(|&p| (p - centre).norm() <= MARGIN) {
            return None;
        }
        // Sort cyclically using half planes and cross products. Reject
        // repeated, collinear or nonconvex edges below. Fixed 4-element
        // insertion sort avoids instantiating `slice::sort_by` on `Vector2<f64>`.
        let cmp = |a: &XY, b: &XY| {
            let (u, v) = (a - centre, b - centre);
            let half = |p: XY| p.y > 0.0 || (p.y == 0.0 && p.x >= 0.0);
            half(v)
                .cmp(&half(u))
                .then_with(|| crate::cmp_f64_nan_last(0.0, u.perp(&v)))
        };
        for i in 1..4 {
            let mut j = i;
            while j > 0 && cmp(&points[j - 1], &points[j]).is_gt() {
                points.swap(j - 1, j);
                j -= 1;
            }
        }
        let quad = Self(points);
        for i in 0..4 {
            if quad.distance(i, points[(i + 2) % 4]) <= MARGIN || quad.distance(i, centre) <= MARGIN
            {
                return None;
            }
        }
        // Exactly two triangles at each prepared cap. All others must
        // follow one vertical edge of the convex footprint.
        let mut caps = [0, 0];
        let (vertices, _) = mesh.positions.as_chunks::<3>();
        for t in mesh.indices.chunks_exact(3) {
            let pts = [
                *vertices.get(t[0] as usize)?,
                *vertices.get(t[1] as usize)?,
                *vertices.get(t[2] as usize)?,
            ];
            if !pts
                .iter()
                .all(|p| p[2] as f64 == f.z_lo || p[2] as f64 == f.z_hi)
            {
                return None;
            }
            if pts.iter().all(|p| p[2] == pts[0][2]) {
                caps[usize::from(pts[0][2] as f64 == f.z_hi)] += 1;
            } else if !quad.on_side(&pts.map(xy)) {
                return None;
            }
        }
        (caps == [2, 2]).then_some(quad)
    }

    // Positive inside the counterclockwise edge.
    fn distance(&self, i: usize, p: XY) -> f64 {
        let a = self.0[i];
        (self.0[(i + 1) % 4] - a).normalize().perp(&(p - a))
    }

    fn separated(&self, other: &[XY]) -> bool {
        (0..4).any(|i| other.iter().all(|&p| self.distance(i, p) < -MARGIN))
    }

    fn on_side(&self, tri: &[XY; 3]) -> bool {
        (0..4).any(|i| tri.iter().all(|&p| self.distance(i, p).abs() < MARGIN))
    }
}

fn xy(p: [f32; 3]) -> XY {
    XY::new(p[0] as f64, p[1] as f64)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn paired(mesh: &Mesh) -> bool {
    if mesh.indices.len() > 3 * MAX_FACES
        || mesh.positions.len() > 9 * MAX_FACES
        || !mesh.positions.len().is_multiple_of(3)
        || !mesh.indices.len().is_multiple_of(3)
        || !mesh.positions.iter().all(|x| x.is_finite())
        || mesh
            .indices
            .iter()
            .any(|&i| i as usize >= mesh.positions.len() / 3)
    {
        return false;
    }
    [VertexKey::Bits, VertexKey::BitsZeroFolded]
        .into_iter()
        .all(|key| {
            let edges = EdgeLedger::build(mesh, key, Degenerate::Reject);
            !edges.rejected() && !edges.is_empty() && edges.strictly_paired()
        })
}

pub(super) struct Floor {
    quad: Quad,
    construction: f64,
    prepared: f64,
    skin: f64,
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn partition(
    host: &Mesh,
    cands: &[UnionCand],
    members: &[usize],
    axis: &Vector3<f64>,
    fps: &mut [Footprint],
) -> Option<Floor> {
    let [a, b] = members else { return None };
    let [first, second] = fps else { return None };
    if *axis != Vector3::z()
        || first.z_lo != second.z_lo
        || first.z_hi != second.z_hi
        || host.indices.len() > 3 * MAX_FACES
        || host.positions.len() > 9 * MAX_FACES
    {
        return None;
    }
    if !host.positions.iter().all(|x| x.abs() < 256.0) {
        // Beyond here an f32 ULP can exceed the construction grid.
        return None;
    }
    let quads = [
        Quad::from_prism(&cands[*a].mesh, first)?,
        Quad::from_prism(&cands[*b].mesh, second)?,
    ];
    if !quads[0].separated(&quads[1].0) || !quads[1].separated(&quads[0].0) {
        return None;
    }
    let (vertices, _) = host.positions.as_chunks::<3>();
    let skin = snap(vertices.iter().map(|p| p[2] as f64).reduce(f64::max)?);
    let skin = if skin == 0.0 { 0.0 } else { skin };
    let prepared = snap(first.z_lo);
    if skin <= prepared + MARGIN || first.z_hi <= skin + MARGIN || !paired(host) {
        return None;
    }
    // The coincident remote cap must really exist. Exclude hosts with a
    // second surface in the skin's grid cell.
    let mut remote = None;
    for t in host.indices.chunks_exact(3) {
        let z = [t[0], t[1], t[2]].map(|i| vertices[i as usize][2] as f64);
        if z.iter().all(|&h| h == z[0] && snap(h) == prepared) {
            remote = Some(remote.map_or(z[0], |h: f64| h.min(z[0])));
        }
        if z.iter()
            .any(|&h| snap(h) == skin && (h - skin).abs() > SKIN_EPS_M)
        {
            return None;
        }
    }
    let remote = remote?;
    let bounds = |points: &[XY]| {
        points
            .iter()
            .fold((points[0], points[0]), |(lo, hi), p| (lo.inf(p), hi.sup(p)))
    };
    let (lo, hi) = bounds(&vertices.iter().copied().map(xy).collect::<Vec<_>>());
    let centre = (lo + hi) * 0.5;
    let pad = ((first.z_hi - first.z_lo) * 0.30).max(0.01);
    let depth = (first.z_lo.min(remote) - pad) as f32 as f64;
    if !depth.is_finite() || depth <= -256.0 {
        return None;
    }
    let construction = snap(depth);
    let mut selected = None;
    for (i, quad) in quads.into_iter().enumerate() {
        let (lo, hi) = bounds(&quad.0);
        let probe = centre.sup(&lo).inf(&hi);
        if !quad.separated(&[probe]) {
            continue;
        }
        let at = |p: XY| {
            point_inside_mesh_agreed(host, Point3::new(p.x, p.y, (construction + prepared) * 0.5))
        };
        if at(probe) != Some(false) {
            continue;
        }
        // A single inside sample certifies the entire connected column
        // only after excluding EVERY intervening surface, including a pier
        // that crosses it without contributing a vertex inside.
        if selected.is_some() || at(quad.0.iter().copied().sum::<XY>() * 0.25) != Some(true) {
            return None;
        }
        for t in host.indices.chunks_exact(3) {
            let pts = [t[0], t[1], t[2]].map(|j| vertices[j as usize]);
            if pts.iter().all(|p| (p[2] as f64 - skin).abs() <= SKIN_EPS_M)
                || pts.iter().all(|p| (p[2] as f64) < construction - MARGIN)
                || quad.separated(&pts.map(xy))
            {
                continue;
            }
            return None;
        }
        selected = Some((
            i,
            Floor {
                quad,
                construction,
                prepared,
                skin,
            },
        ));
    }
    let (i, floor) = selected?;
    fps[i].z_lo = depth;
    Some(floor)
}

impl Floor {
    // The caller discards the entire speculative cut on any failure.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn restore(&self, mesh: &mut Mesh) -> bool {
        if !paired(mesh) || mesh.normals.len() != mesh.positions.len() {
            return false;
        }
        let (points, _) = mesh.positions.as_chunks_mut::<3>();
        let mut corners = 0u8;
        let mut cap_faces = 0;
        for t in mesh.indices.chunks_exact(3) {
            let pts = [t[0], t[1], t[2]].map(|i| points[i as usize]);
            let planar = pts.map(xy);
            if self.quad.separated(&planar)
                || pts
                    .iter()
                    .all(|p| (p[2] as f64) < self.construction - MARGIN)
            {
                continue;
            }
            let low = pts.map(|p| p[2] as f64 == self.construction);
            if pts
                .iter()
                .zip(low)
                .any(|(p, bottom)| !bottom && (p[2] as f64 - self.skin).abs() > SKIN_EPS_M)
            {
                return false;
            }
            if low.iter().all(|b| *b) {
                let [a, b, c] = planar;
                if (b - a).perp(&(c - a)) <= 0.0 {
                    return false;
                }
                cap_faces += 1;
                for v in planar {
                    let Some(i) = self.quad.0.iter().position(|p| (p - v).norm() < MARGIN) else {
                        return false;
                    };
                    corners |= 1 << i;
                }
            } else if low.iter().any(|b| *b)
                && (!self.quad.on_side(&planar)
                    || planar.iter().any(|&v| self.quad.separated(&[v])))
            {
                return false;
            }
        }
        if cap_faces != 2 || corners != 15 {
            return false;
        }
        // Inverse transpose for the local Z scale. The skin and floor
        // normals remain axial. All copies of a positional key move together.
        let inverse = (self.skin - self.construction) / (self.skin - self.prepared);
        for (p, n) in points.iter_mut().zip(mesh.normals.chunks_exact_mut(3)) {
            if (p[2] as f64 - self.skin).abs() <= SKIN_EPS_M {
                p[2] = self.skin as f32;
            }
            if self.quad.separated(&[xy(*p)]) {
                continue;
            }
            if p[2] as f64 == self.construction {
                p[2] = self.prepared as f32;
            } else if p[2] as f64 != self.skin {
                continue;
            }
            if n[2] != 0.0 && (n[0] != 0.0 || n[1] != 0.0) {
                let Some(v) = Vector3::new(n[0] as f64, n[1] as f64, n[2] as f64 * inverse)
                    .try_normalize(0.0)
                else {
                    return false;
                };
                n.copy_from_slice(v.cast::<f32>().as_slice());
            }
        }
        let (triangles, _) = mesh.indices.as_chunks::<3>();
        let centre = self.quad.0.iter().copied().sum::<XY>() * 0.25;
        let at = |z| point_inside_mesh_agreed(mesh, Point3::new(centre.x, centre.y, z));
        if at((self.construction + self.prepared) * 0.5) != Some(true)
            || at((self.prepared + self.skin) * 0.5) != Some(false)
        {
            return false;
        }
        let (points, _) = mesh.positions.as_chunks::<3>();
        triangles.iter().all(|t| {
            let [a, b, c] = t.map(|i| points[i as usize].map(f64::from));
            crate::math::v3::tri_normal(a, b, c) != [0.0; 3]
        }) && mesh.normals.iter().all(|v| v.is_finite())
            && paired(mesh)
    }
}
