// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Welded connectivity and surface measurements for the cavity pass.

use crate::mesh::Mesh;
use crate::mesh_check::EdgeLedger;
use crate::union_find::UnionFind;
use rustc_hash::FxHashMap;

/// More single-use edges than this make parity against the outer shell unreliable.
const OUTER_OPEN_EDGE_RATIO_MAX: f64 = 0.05;

/// A mesh shattered into more shells is beyond the scope of this heuristic.
const MAX_CANDIDATES: usize = 10_000;

/// Triangles with an invalid vertex index have no component and are kept as-is.
pub(super) const UNASSIGNED: usize = usize::MAX;

pub(super) struct Components {
    pub(super) shells: Vec<Shell>,
    pub(super) by_triangle: Vec<usize>,
    pub(super) outer: usize,
}

pub(super) struct Shell {
    pub(super) area: f64,
    pub(super) min: [f64; 3],
    pub(super) max: [f64; 3],
    /// First vertex at each minimum (x, y, z), then each maximum. A component
    /// can protrude from a concave solid even when its centre is inside.
    pub(super) extremes: [[f64; 3]; 6],
}

impl Shell {
    fn new() -> Self {
        Self {
            area: 0.0,
            min: [f64::INFINITY; 3],
            max: [f64::NEG_INFINITY; 3],
            extremes: [[0.0; 3]; 6],
        }
    }

    fn add_triangle(&mut self, [a, b, c]: [[f64; 3]; 3]) {
        let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let cr = [
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        ];
        self.area += 0.5 * (cr[0] * cr[0] + cr[1] * cr[1] + cr[2] * cr[2]).sqrt();
        for vert in [a, b, c] {
            for k in 0..3 {
                if vert[k] < self.min[k] {
                    self.min[k] = vert[k];
                    self.extremes[k] = vert;
                }
                if vert[k] > self.max[k] {
                    self.max[k] = vert[k];
                    self.extremes[3 + k] = vert;
                }
            }
        }
    }
}

/// Preserve the position-only f32 quantization used by the mesh weld. A
/// vertex with a non-finite coordinate welds to nothing: `NaN as i64` is `0`,
/// so its key would join whatever sits at the origin.
fn weld_positions(mesh: &Mesh, weld_eps: f32) -> (Vec<u32>, UnionFind) {
    let pos_scale = 1.0 / weld_eps.max(f32::MIN_POSITIVE);
    let q = |v: f32| -> i64 { (v * pos_scale).round() as i64 };
    let mut canonical: FxHashMap<[i64; 3], u32> = FxHashMap::default();
    let mut weld = Vec::with_capacity(mesh.positions.len() / 3);
    let mut count = 0u32;
    for p in mesh.positions.chunks_exact(3) {
        let id = if p.iter().all(|v| v.is_finite()) {
            *canonical.entry([q(p[0]), q(p[1]), q(p[2])]).or_insert(count)
        } else {
            count
        };
        if id == count {
            count += 1;
        }
        weld.push(id);
    }
    (weld, UnionFind::new(count as usize))
}

fn welded_triangle(weld: &[u32], tri: &[u32]) -> Option<[u32; 3]> {
    Some([
        *weld.get(tri[0] as usize)?,
        *weld.get(tri[1] as usize)?,
        *weld.get(tri[2] as usize)?,
    ])
}

/// Read the original coordinates of a triangle validated by the weld lookup.
pub(super) fn triangle_positions(mesh: &Mesh, tri: &[u32]) -> [[f64; 3]; 3] {
    [tri[0], tri[1], tri[2]].map(|index| {
        let i = index as usize * 3;
        [
            mesh.positions[i] as f64,
            mesh.positions[i + 1] as f64,
            mesh.positions[i + 2] as f64,
        ]
    })
}

/// Identify shells in first-triangle order. Only a positive-area outer shell
/// with a sufficiently small open boundary can serve as the parity target.
pub(super) fn identify(mesh: &Mesh, weld_eps: f32) -> Option<Components> {
    let (weld, mut uf) = weld_positions(mesh, weld_eps);
    for tri in mesh.indices.chunks_exact(3) {
        if let Some([a, b, c]) = welded_triangle(&weld, tri) {
            uf.union(a, b);
            uf.union(b, c);
        }
    }

    let mut by_root = FxHashMap::default();
    let mut shells = Vec::new();
    let mut by_triangle = Vec::with_capacity(mesh.indices.len() / 3);
    for tri in mesh.indices.chunks_exact(3) {
        let Some([a, _, _]) = welded_triangle(&weld, tri) else {
            by_triangle.push(UNASSIGNED);
            continue;
        };
        let id = *by_root.entry(uf.find(a)).or_insert_with(|| {
            shells.push(Shell::new());
            shells.len() - 1
        });
        shells[id].add_triangle(triangle_positions(mesh, tri));
        by_triangle.push(id);
    }
    if shells.len() < 2 || shells.len() - 1 > MAX_CANDIDATES {
        return None;
    }
    let (outer, shell) = shells
        .iter()
        .enumerate()
        .max_by(|(_, a), (_, b)| a.area.total_cmp(&b.area))?;
    if !(shell.area > 0.0) {
        return None;
    }

    // Any two triangles sharing a welded edge already have the same root.
    // Only the largest shell contributes to the open-edge ratio.
    let triangles = mesh
        .indices
        .chunks_exact(3)
        .zip(&by_triangle)
        .filter(|(_, &id)| id == outer)
        .filter_map(|(tri, _)| welded_triangle(&weld, tri));
    let (open, edges) = EdgeLedger::indexed_boundary_counts(triangles);
    if edges == 0 || open as f64 / edges as f64 > OUTER_OPEN_EDGE_RATIO_MAX {
        return None;
    }
    Some(Components {
        shells,
        by_triangle,
        outer,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A NaN vertex must not weld into the vertex at the origin (both used to
    /// quantize to `[0, 0, 0]`), nor into another NaN vertex.
    #[test]
    fn non_finite_vertices_weld_to_nothing() {
        let mut mesh = Mesh::new();
        let nan = f32::NAN;
        mesh.positions = vec![0.0, 0.0, 0.0, nan, nan, nan, 0.0, nan, 0.0, 0.0, 0.0, 0.0];
        let (weld, _) = weld_positions(&mesh, 1e-6);
        assert_eq!(weld, vec![0, 1, 2, 0], "only the two origin vertices weld");
    }
}
