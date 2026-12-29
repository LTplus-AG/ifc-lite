// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The sliver rule shared by [`Mesh::drop_thin_triangles`] and the T-junction
//! repair behind [`Mesh::clean_degenerate_watertight`] (#5313).
//!
//! A sub-grid collinear sliver (A, C, M) carries no area, so dropping it is
//! visually lossless. It is not always topologically lossless: when M is a
//! real vertex of the neighbouring triangles (an extrusion's side walls A-M and
//! M-C, the next face of a brep), the neighbours end at M while the triangle
//! across AC ends at A and C, and the surface is open along A-M-C. The repair
//! splits the kept triangle across AC at M.

use super::Mesh;
use crate::math::v3;
use plan::{Apex, Plan};

#[path = "mesh_tjunction_plan.rs"]
mod plan;

/// How often the pass over the folded edges may start again.
const MAX_REPEAT_PASSES: usize = 8;

/// Legacy recursion cap for [`Repair::Watertight`] and [`Repair::ExactIndexed`]
/// so uncut source meshes stay bit-identical (e.g. `472_2222.ifc`).
const DEFAULT_MAX_SPLIT_DEPTH: u32 = 4;

/// Recursion cap for [`Repair::WatertightDeep`] during void-host and void-cut
/// T-junction repair: real walls with long runs of collinear boundary vertices
/// can nest binary earcut fans deeper than 4 levels (#14763).
const VOID_HOST_MAX_SPLIT_DEPTH: u32 = 64;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Repair { None, Watertight, WatertightDeep, ExactIndexed }

impl Mesh {
    /// Index-only source cleanup, retaining exact collinear boundary subdivisions
    /// only when the neighbouring face shares the original edge indices (#7292).
    /// Positions, normals and parallel vertex buffers are never extended or moved.
    pub(crate) fn clean_degenerate_exact_indexed(&mut self) {
        self.drop_thin_triangles_inner(crate::kernel::mesh_bridge::SNAP_GRID, Repair::ExactIndexed);
    }

    /// Watertight T-junction repair with deep collinear split recursion for
    /// void-host and void-cut cleanup (#14763).
    pub(crate) fn clean_degenerate_watertight_deep(&mut self) {
        self.drop_thin_triangles_inner(
            crate::kernel::mesh_bridge::SNAP_GRID,
            Repair::WatertightDeep,
        );
    }

    pub(super) fn drop_thin_triangles_inner(&mut self, h_eps: f64, repair: Repair) {
        if self.indices.len() < 3 {
            return;
        }
        let vertex_count = self.positions.len() / 3;
        let restored_set = self.restored_index_set();
        let mut new_restored = Vec::new();
        let mut kept = Vec::with_capacity(self.indices.len());
        let mut slivers: Vec<[u32; 3]> = Vec::new();
        for (n, tri) in self.indices.chunks_exact(3).enumerate() {
            if (tri[0] as usize) >= vertex_count
                || (tri[1] as usize) >= vertex_count
                || (tri[2] as usize) >= vertex_count
            {
                continue;
            }
            let [a, b, c] = [tri[0], tri[1], tri[2]].map(|i| pos_of(self, i));
            let Some(height) = height(a, b, c) else {
                continue; // fully collapsed
            };
            if height < h_eps {
                if repair != Repair::ExactIndexed || exact_collinear([a, b, c]) {
                    slivers.push([tri[0], tri[1], tri[2]]);
                }
                continue; // collinear / zero-area sliver
            }
            if let Some(ref set) = restored_set {
                if set.contains(&(n as u32)) {
                    new_restored.push((kept.len() / 3) as u32);
                }
            }
            kept.extend_from_slice(tri);
        }
        // The split below clears `plane_tags` on its own path too; surviving
        // `restored_needles` are remapped across both compaction and splitting.
        self.forget_plane_tags_unless(kept.len() == self.indices.len() / 3 * 3);
        if restored_set.is_some() {
            self.restored_needles = new_restored;
        }
        if repair != Repair::None && !slivers.is_empty() {
            split_across_dropped_slivers(
                self,
                &mut kept,
                &slivers,
                h_eps,
                repair,
                MAX_REPEAT_PASSES,
            );
        }
        self.indices = kept;
    }
}

fn exact_collinear(points: [[f64; 3]; 3]) -> bool {
    points.iter().flatten().all(|v| v.is_finite())
        && [(0, 1), (1, 2), (2, 0)].into_iter().all(|(x, y)| {
            let p = points.map(|p| [p[x], p[y]]);
            crate::math::geom2d::orientation(p[0], p[1], p[2]) == 0
        })
}

pub(super) fn pos_of(mesh: &Mesh, i: u32) -> [f64; 3] {
    let b = i as usize * 3;
    [mesh.positions[b] as f64, mesh.positions[b + 1] as f64, mesh.positions[b + 2] as f64]
}

/// Height of triangle (a, b, c) over its longest edge (= 2·area / longest),
/// the measure a sliver is judged by. `None` when all three points coincide.
pub(super) fn height(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> Option<f64> {
    let longest = v3::dist(a, b).max(v3::dist(b, c)).max(v3::dist(c, a));
    if longest <= 0.0 {
        return None;
    }
    Some(v3::norm(v3::tri_normal(a, b, c)) / longest)
}

/// Split the kept triangles across the long edges of the dropped `slivers`.
/// `kept` is rewritten in place; an apex copy (when normals differ) is
/// appended to `mesh`.
fn split_across_dropped_slivers(
    mesh: &mut Mesh,
    kept: &mut Vec<u32>,
    slivers: &[[u32; 3]],
    h_eps: f64,
    repair: Repair,
    max_repeat_passes: usize,
) {
    let Some(mut plan) = Plan::new(mesh, kept, slivers, h_eps, repair) else {
        return;
    };
    let mut restored = std::mem::take(&mut mesh.restored_needles);
    let mut split = emit_all(mesh, &mut plan, kept, &mut restored, h_eps, repair);
    // The folded edges get their own pass over that result, so every triangle
    // still on one is split at the same list. If one of them refuses, the list
    // goes and the pass starts again: splitting only its neighbours would open
    // a solid that was closed. The number of repeat passes is limited; at the
    // limit the first pass's result stays as it is.
    for _ in 0..=max_repeat_passes {
        if !plan.start_folded_pass() {
            break;
        }
        let (positions, normals) = (mesh.positions.len(), mesh.normals.len());
        let mut tris = kept.clone();
        let mut tris_restored = restored.clone();
        let folded_split = emit_all(mesh, &mut plan, &mut tris, &mut tris_restored, h_eps, repair);
        if !plan.drop_refused() {
            *kept = tris;
            restored = tris_restored;
            split |= folded_split;
            break;
        }
        mesh.positions.truncate(positions);
        mesh.normals.truncate(normals);
    }
    mesh.restored_needles = restored;
    if split {
        // Triangle count and order changed: a stale tag would mis-bucket
        // `consolidate_coplanar` (see `Mesh::plane_tags`).
        mesh.plane_tags = None;
    }
}

/// Re-emit the kept triangles, fanning each one that sits on a split edge.
/// Returns whether any was split, remapping `restored` markers to the emitted
/// triangle indices.
fn emit_all(
    mesh: &mut Mesh,
    plan: &mut Plan,
    kept: &mut Vec<u32>,
    restored: &mut Vec<u32>,
    h_eps: f64,
    repair: Repair,
) -> bool {
    let restored_set: Option<rustc_hash::FxHashSet<u32>> =
        (!restored.is_empty()).then(|| restored.iter().copied().collect());
    let mut out_restored = Vec::new();
    let mut out: Vec<u32> = Vec::with_capacity(kept.len() + 6);
    let mut split = false;
    for (tri_idx, tri) in kept.chunks_exact(3).enumerate() {
        let tri = [tri[0], tri[1], tri[2]];
        let start = (out.len() / 3) as u32;
        if tri.iter().filter(|&&i| plan.on_chain(i)).count() < 2 {
            out.extend_from_slice(&tri); // no edge can lie on a long edge
        } else {
            split |= emit(mesh, plan, tri, 0, h_eps, repair, &mut out);
        }
        if let Some(ref set) = restored_set {
            if set.contains(&(tri_idx as u32)) {
                out_restored.extend(start..(out.len() / 3) as u32);
            }
        }
    }
    *kept = out;
    if restored_set.is_some() {
        *restored = out_restored;
    }
    split
}

/// Push `tri`, split along the first of its edges that carries apexes. Uncut
/// source cleanup keeps [`DEFAULT_MAX_SPLIT_DEPTH`], while void-host and
/// void-cut repair uses [`VOID_HOST_MAX_SPLIT_DEPTH`] so nested collinear
/// earcut fans finish splitting cleanly (#14763).
///
/// A split whose pieces would include a sub-grid sliver is refused and the
/// triangle kept whole (the T-junction stays). That happens when the
/// triangle's third vertex lies on the line of the split edge, e.g. a fan of
/// thin triangles from one far vertex onto a row of collinear points:
/// splitting there would emit exactly the zero-area triangle this pass exists
/// to remove.
fn emit(
    mesh: &mut Mesh,
    plan: &mut Plan,
    tri: [u32; 3],
    depth: u32,
    h_eps: f64,
    repair: Repair,
    out: &mut Vec<u32>,
) -> bool {
    for e in 0..3 {
        let (u, v, w) = (tri[e], tri[(e + 1) % 3], tri[(e + 2) % 3]);
        let Some((list, forward)) = plan.apexes(mesh, u, v) else {
            continue;
        };
        let (lo, hi) = if forward { (u, v) } else { (v, u) };
        // Coordinate-only matches across another face may require a new
        // vertex/normal/UV. Index-only cleanup cannot make that change.
        if repair == Repair::ExactIndexed
            && list.iter().any(|a| a.source.0 != lo || a.source.1 != hi)
        {
            continue;
        }
        let ordered: Vec<Apex> = if forward {
            list.to_vec()
        } else {
            list.iter().rev().copied().collect()
        };
        let pw = pos_of(mesh, w);
        if repair == Repair::ExactIndexed && !pw.iter().all(|v| v.is_finite()) {
            continue; // invalid geometry keeps the legacy index-only path
        }
        let max_depth = if repair == Repair::WatertightDeep {
            VOID_HOST_MAX_SPLIT_DEPTH
        } else {
            DEFAULT_MAX_SPLIT_DEPTH
        };
        let refused = depth == max_depth || {
            let mut points = Vec::with_capacity(ordered.len() + 2);
            points.push(pos_of(mesh, u));
            points.extend(
                ordered
                    .iter()
                    .map(|a| a.key.map(|c| f32::from_bits(c) as f64)),
            );
            points.push(pos_of(mesh, v));
            points
                .windows(2)
                .any(|s| height(s[0], s[1], pw).is_none_or(|h| h < h_eps))
        };
        if refused {
            plan.refuse(mesh, u, v);
            continue;
        }
        let mut chain = vec![u];
        for apex in ordered {
            chain.push(if repair == Repair::ExactIndexed {
                apex.source.2
            } else {
                apex_vertex(mesh, &apex, lo, hi)
            });
        }
        chain.push(v);
        for s in chain.windows(2) {
            emit(mesh, plan, [s[0], s[1], w], depth + 1, h_eps, repair, out);
        }
        return true;
    }
    out.extend_from_slice(&tri);
    false
}

/// The vertex index to use for `apex` inside a triangle whose split edge runs
/// `lo` → `hi` (canonical order). Reuses the sliver's own apex when the
/// triangle shares the sliver's edge indices (same face, same attributes) or
/// the mesh carries no normals; otherwise appends a copy at the apex's exact
/// position with the normal interpolated along the edge. A position buffer
/// that is not whole vertices takes the reuse path too: an index appended
/// after its stray floats would name a vertex straddling them.
fn apex_vertex(mesh: &mut Mesh, apex: &Apex, lo: u32, hi: u32) -> u32 {
    let has_normals = mesh.normals.len() == mesh.positions.len();
    let whole_vertices = mesh.positions.len().is_multiple_of(3);
    if !has_normals || !whole_vertices || (apex.source.0 == lo && apex.source.1 == hi) {
        return apex.source.2;
    }
    let n = |i: u32| {
        let b = i as usize * 3;
        [mesh.normals[b] as f64, mesh.normals[b + 1] as f64, mesh.normals[b + 2] as f64]
    };
    let (nl, nh) = (n(lo), n(hi));
    let mix = [0, 1, 2].map(|k| nl[k] + (nh[k] - nl[k]) * apex.t);
    let len = (mix[0] * mix[0] + mix[1] * mix[1] + mix[2] * mix[2]).sqrt();
    let normal = if len > 1e-12 { mix.map(|c| c / len) } else { nl };
    let index = (mesh.positions.len() / 3) as u32;
    // The source apex's own bits, not its key: the copy must be the
    // same f32 point to bit-keyed consumers.
    let source = apex.source.2 as usize * 3;
    mesh.positions.extend_from_within(source..source + 3);
    mesh.normals.extend(normal.map(|c| c as f32));
    index
}

#[cfg(test)]
mod restored_marker_tests {
    use super::{split_across_dropped_slivers, Repair};
    use crate::kernel::mesh_bridge::SNAP_GRID;
    use crate::Mesh;

    fn add_seam(mesh: &mut Mesh, z: f32, far: [f32; 2]) -> ([u32; 9], [u32; 3]) {
        let v = mesh.vertex_count() as u32;
        for [x, y, z] in [
            [0.0, 0.0, z],
            [1.0, 0.0, z],
            [0.5, 0.0, z],
            [0.5, 0.0, z + 1.0],
            [0.0, -0.0, z],
            [1.0, -0.0, z],
            [far[0], far[1], z],
        ] {
            mesh.positions.extend([x, y, z]);
            mesh.normals.extend([0.0, 0.0, 1.0]);
        }
        ([0, 2, 3, 2, 1, 3, 5, 4, 6].map(|i| i + v), [v, v + 1, v + 2])
    }

    /// Folded-pass rollback at limit `0` preserves `[2, 5]`; at limit `1`,
    /// splitting face `2` fans it into `[2, 3]` and shifts face `5` to `6`.
    #[test]
    fn folded_rollback_preserves_and_remaps_restored_markers() {
        let mut mesh = Mesh::new();
        let (first, first_sliver) = add_seam(&mut mesh, 0.0, [0.5, -1.0]);
        let (second, second_sliver) = add_seam(&mut mesh, 4.0, [3.0, -4.0 / 65536.0]);
        let kept = [first, second].concat();
        mesh.restored_needles = vec![2, 5];

        let run = |limit| {
            let (mut m, mut k) = (mesh.clone(), kept.clone());
            split_across_dropped_slivers(&mut m, &mut k, &[first_sliver, second_sliver], SNAP_GRID, Repair::Watertight, limit);
            m.restored_needles
        };
        assert_eq!(run(0), vec![2, 5], "rollback at limit 0 keeps original markers");
        assert_eq!(run(1), vec![2, 3, 6], "split at limit 1 fans 2 -> [2, 3] and shifts 5 -> 6");
    }
}

#[cfg(test)]
#[path = "mesh_tjunction_tests.rs"]
mod tests;
