// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Reading a host mesh and an opening as [`Solid`]s.

use super::{solids, Solid};
use crate::math::v3::V3;
use crate::mesh::Mesh;
use crate::router::voids::synthesis::host_vertices::reconcile_positions_with_host_vertices;
use crate::router::voids::{cutter_is_closed_manifold, translate_cutter_mesh, CutterKind, NORMALIZE_EPSILON};
use crate::router::voids::geom::opening_mesh_thinnest_axis_dir;
use crate::GeometryRouter;
use nalgebra::Vector3;
use rustc_hash::FxHashMap;
use std::ops::Range;

/// Coordinates past this would saturate the cutter weld key.
const MAX_COORD: f64 = 9.0e12;

/// Welded points and triangles of a mesh, `key` deciding which stored
/// positions are one point. `None` for a malformed buffer.
pub(super) fn welded<K: std::hash::Hash + Eq>(
    mesh: &Mesh,
    shift: V3,
    key: impl Fn([f32; 3], V3) -> K,
) -> Option<(Vec<V3>, Vec<[u32; 3]>)> {
    if !mesh.positions.len().is_multiple_of(3) || !mesh.indices.len().is_multiple_of(3) {
        return None;
    }
    let mut seen: FxHashMap<K, u32> = FxHashMap::default();
    let mut pts: Vec<V3> = Vec::new();
    let mut id = Vec::with_capacity(mesh.positions.len() / 3);
    for c in mesh.positions.chunks_exact(3) {
        let p: V3 = std::array::from_fn(|k| f64::from(c[k]) + shift[k]);
        if p.iter().any(|x| !(x.abs() < MAX_COORD)) {
            return None;
        }
        id.push(*seen.entry(key([c[0], c[1], c[2]], p)).or_insert_with(|| {
            pts.push(p);
            pts.len() as u32 - 1
        }));
    }
    let tris = mesh
        .indices
        .chunks_exact(3)
        .map(|t| Some([*id.get(t[0] as usize)?, *id.get(t[1] as usize)?, *id.get(t[2] as usize)?]))
        .collect::<Option<Vec<_>>>()?;
    Some((pts, tris))
}

/// The bits of a stored position, `-0.0` read as `0.0`.
pub(super) fn bits(c: [f32; 3], _: V3) -> [u32; 3] {
    c.map(|x| (x + 0.0).to_bits())
}

/// Consecutive runs of triangles that are closed on their own. Bodies stored
/// one after another may touch along a face without their edges being mixed up.
pub(super) fn closed_runs(tris: &[[u32; 3]]) -> Option<Vec<Range<usize>>> {
    let mut open: FxHashMap<(u32, u32), ()> = FxHashMap::default();
    let mut runs = Vec::new();
    let mut start = 0;
    for (i, t) in tris.iter().enumerate() {
        for (a, b) in super::sides(t) {
            if a == b || (open.remove(&(b, a)).is_none() && open.insert((a, b), ()).is_some()) {
                return None;
            }
        }
        if open.is_empty() {
            runs.push(start..i + 1);
            start = i + 1;
        }
    }
    (start == tris.len() && !runs.is_empty()).then_some(runs)
}

/// The closed bodies of a host mesh, in its own frame.
pub(super) fn host(mesh: &Mesh) -> Option<Vec<Solid>> {
    let (pts, tris) = welded(mesh, [0.0; 3], bits)?;
    let mut out = Vec::new();
    for run in closed_runs(&tris)? {
        let first = run.start as u32;
        out.extend(solids(&pts, &tris[run], first)?);
    }
    Some(out)
}

/// The bodies of [`host`], when every one of them has its material inside.
pub(super) fn outward(mesh: &Mesh) -> Option<Vec<Solid>> {
    host(mesh).filter(|bodies| bodies.iter().all(|s| s.volume > 0.0))
}

/// The closed bodies of one opening in the host's frame, material outward.
/// Corners authored twice, once in the host's profile and once in the opening,
/// are brought onto the host's copy first (#6940, #7024).
pub(super) fn cutter(op: &CutterKind, host: &Mesh) -> Option<Vec<Solid>> {
    let (pts, mut tris) = match op {
        CutterKind::Rectangular(lo, hi, dir) => box_mesh(
            std::array::from_fn(|k| lo[k] - host.origin[k]),
            std::array::from_fn(|k| hi[k] - host.origin[k]),
            *dir,
            host,
        )?,
        CutterKind::DiagonalRectangular(m, _) | CutterKind::NonRectangular(m, ..) => {
            let dir = op.cutter().depth().unwrap_or_else(|| opening_mesh_thinnest_axis_dir(m));
            let deseamed;
            let m = if cutter_is_closed_manifold(m) {
                m
            } else {
                deseamed = GeometryRouter::remove_internal_membrane(m, dir);
                if !cutter_is_closed_manifold(&deseamed) {
                    return None;
                }
                &deseamed
            };
            let mut moved = translate_cutter_mesh(m, host.origin);
            let changed = reconcile_positions_with_host_vertices(
                &mut moved,
                host,
                dir.try_normalize(NORMALIZE_EPSILON)?,
            );
            let shift = std::array::from_fn(|k| m.origin[k] - host.origin[k]);
            let (m, shift) = if changed { (&moved, [0.0; 3]) } else { (m, shift) };
            // The 10 um weld the closed-manifold check above reads.
            welded(m, shift, |_, p| p.map(|x| (x / 1.0e-5).round() as i64))?
        }
    };
    tris.retain(|t| t[0] != t[1] && t[1] != t[2] && t[2] != t[0]);
    let read = |tris: &[[u32; 3]]| solids(&pts, tris, 0);
    let mut out = read(&tris)?;
    if out.iter().all(|s| s.volume < 0.0) {
        for t in &mut tris {
            t.swap(1, 2);
        }
        out = read(&tris)?;
    }
    (!out.is_empty() && out.iter().all(|s| s.volume > 0.0)).then_some(out)
}

/// A box from its bounds, or its corners as the host stores them.
fn box_mesh(
    lo: V3,
    hi: V3,
    dir: Option<Vector3<f64>>,
    host: &Mesh,
) -> Option<(Vec<V3>, Vec<[u32; 3]>)> {
    if (0..3).any(|k| !(hi[k] - lo[k] >= 1.0e-4) || !lo[k].is_finite() || !hi[k].is_finite()) {
        return None;
    }
    let size: V3 = std::array::from_fn(|k| hi[k] - lo[k]);
    let axis = match dir {
        Some(d) => (0..3).reduce(|a, b| if d[b].abs() > d[a].abs() { b } else { a })?,
        None => (0..3).reduce(|a, b| if size[b] < size[a] { b } else { a })?,
    };
    let corners: Vec<V3> = (0..8usize)
        .map(|c| std::array::from_fn(|k| if c & (1 << k) == 0 { lo[k] } else { hi[k] }))
        .collect();
    let tris = vec![
        [0, 2, 3], [0, 3, 1], [4, 5, 7], [4, 7, 6], [0, 1, 5], [0, 5, 4],
        [2, 6, 7], [2, 7, 3], [0, 4, 6], [0, 6, 2], [1, 3, 7], [1, 7, 5],
    ];
    let mut moved = Mesh::new();
    moved.positions = corners.iter().flatten().map(|&x| x as f32).collect();
    moved.indices = tris.iter().flatten().copied().collect();
    let mut depth = Vector3::zeros();
    depth[axis] = 1.0;
    if reconcile_positions_with_host_vertices(&mut moved, host, depth) {
        let pts = moved.positions.chunks_exact(3).map(|c| std::array::from_fn(|k| f64::from(c[k])));
        return Some((pts.collect(), tris));
    }
    Some((corners, tris))
}
