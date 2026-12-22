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
//! across AC starts at A and C, and the surface is open along A-M-C. The repair
//! splits the kept triangle across AC at M.

use super::Mesh;
use crate::source_corners::{exact_collinear, AuthoredCorners};
pub(super) use crate::source_corners::{height, pos_of};
use plan::{Apex, Plan};
use std::ops::Range;

#[path = "mesh_tjunction_plan.rs"]
mod plan;
#[path = "mesh_tjunction_sides.rs"]
mod sides;
use sides::{point, too_thin};

/// How often the pass over the folded edges may start again.
const MAX_REPEAT_PASSES: usize = 8;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Repair { None, Watertight, Source, ExactIndexed }

impl Mesh {
    /// Authored surfaces can resolve edges shorter than the boolean snap grid,
    /// so their real corners stay. Boolean refinement and adoption still use
    /// the grid-based watertight pass, and so do the triangles at the index
    /// ranges `cut` (boolean items). Sides are split alike in both. Returns
    /// whether a corner was kept.
    pub(crate) fn clean_source_surface(&mut self, cut: &[Range<usize>]) -> bool {
        self.clean_with_corners(&mut AuthoredCorners::new(cut))
    }

    pub(crate) fn clean_with_corners(&mut self, corners: &mut AuthoredCorners) -> bool {
        self.drop_thin(crate::kernel::mesh_bridge::SNAP_GRID, Repair::Source, corners)
    }

    /// Index-only source cleanup, retaining exact collinear boundary subdivisions
    /// only when the neighbouring face shares the original edge indices (#7292).
    /// Positions, normals and parallel vertex buffers are never extended or moved.
    pub(crate) fn clean_degenerate_exact_indexed(&mut self) {
        self.drop_thin_triangles_inner(crate::kernel::mesh_bridge::SNAP_GRID, Repair::ExactIndexed);
    }

    pub(super) fn drop_thin_triangles_inner(&mut self, h_eps: f64, repair: Repair) {
        self.drop_thin(h_eps, repair, &mut AuthoredCorners::default());
    }

    fn drop_thin(&mut self, h_eps: f64, repair: Repair, corners: &mut AuthoredCorners) -> bool {
        if self.indices.len() < 3 {
            return false;
        }
        let vertex_count = self.positions.len() / 3;
        let mut kept = Vec::with_capacity(self.indices.len());
        // Every sub-grid triangle, and whether it is a kept authored corner.
        let mut slivers: Vec<([u32; 3], bool)> = Vec::new();
        for (t, tri) in self.indices.chunks_exact(3).enumerate() {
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
                let corner = repair == Repair::Source && corners.keep(self, 3 * t, [a, b, c], height);
                if corner {
                    kept.extend_from_slice(tri);
                    corners.from.iter_mut().for_each(|from| from.push(3 * t));
                }
                if repair != Repair::ExactIndexed || exact_collinear([a, b, c]) {
                    slivers.push(([tri[0], tri[1], tri[2]], corner));
                }
                continue; // collinear / zero-area sliver
            }
            kept.extend_from_slice(tri);
            corners.from.iter_mut().for_each(|from| from.push(3 * t));
        }
        // The split below clears the tags on its own path too.
        self.forget_plane_tags_unless(kept.len() == self.indices.len() / 3 * 3);
        if repair != Repair::None && !slivers.is_empty() {
            split_across_dropped_slivers(self, &mut kept, &slivers, h_eps, repair, &mut corners.from, MAX_REPEAT_PASSES);
        }
        self.indices = kept;
        slivers.iter().any(|(_, corner)| *corner)
    }
}

/// Split the kept triangles across the long edges of the dropped `slivers`.
/// `kept` and `from` are rewritten in place; an apex copy (when normals differ)
/// is appended to `mesh`.
fn split_across_dropped_slivers(
    mesh: &mut Mesh,
    kept: &mut Vec<u32>,
    slivers: &[([u32; 3], bool)],
    h_eps: f64,
    repair: Repair,
    from: &mut Option<Vec<usize>>,
    max_repeat_passes: usize,
) {
    let Some(mut plan) = Plan::new(mesh, kept, slivers, h_eps, repair) else {
        return;
    };
    let mut split = emit_all(mesh, &mut plan, kept, h_eps, repair, from);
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
        let (mut tris, mut tris_from) = (kept.clone(), from.clone());
        let folded_split = emit_all(mesh, &mut plan, &mut tris, h_eps, repair, &mut tris_from);
        if !plan.drop_refused() {
            (*kept, *from) = (tris, tris_from);
            split |= folded_split;
            break;
        }
        mesh.positions.truncate(positions);
        mesh.normals.truncate(normals);
    }
    if split {
        // Triangle count and order changed: a stale tag would mis-bucket
        // `consolidate_coplanar` (see `Mesh::plane_tags`).
        mesh.plane_tags = None;
    }
}

/// Re-emit the kept triangles, fanning each one that sits on a split edge.
/// Returns whether any was split.
fn emit_all(
    mesh: &mut Mesh,
    plan: &mut Plan,
    kept: &mut Vec<u32>,
    h_eps: f64,
    repair: Repair,
    from: &mut Option<Vec<usize>>,
) -> bool {
    let mut starts = Vec::new();
    let mut out: Vec<u32> = Vec::with_capacity(kept.len() + 6);
    let mut split = false;
    for tri in kept.chunks_exact(3) {
        if from.is_some() {
            starts.push(out.len() / 3); // where its pieces start
        }
        let tri = [tri[0], tri[1], tri[2]];
        if tri.iter().filter(|&&i| plan.on_chain(i)).count() < 2 {
            out.extend_from_slice(&tri); // no edge can lie on a long edge
            continue;
        }
        plan.start_triangle(mesh, tri, h_eps);
        split |= emit(mesh, plan, tri, 0, h_eps, repair, &mut out);
    }
    if let Some(from) = from {
        starts.push(out.len() / 3);
        *from = from.iter().zip(starts.windows(2)).flat_map(|(&at, w)| std::iter::repeat_n(at, w[1] - w[0])).collect();
    }
    *kept = out;
    split
}

/// Push `tri`, split along the first of its edges that carries apexes. Each
/// level consumes one of the triangle's original edges, so three levels cover
/// every edge; the cap is a backstop, not a limit real input reaches.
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
            list
        } else {
            list.into_iter().rev().collect()
        };
        let pw = pos_of(mesh, w);
        if repair == Repair::ExactIndexed && !pw.iter().all(|v| v.is_finite()) {
            continue; // invalid geometry keeps the legacy index-only path
        }
        let mut points = vec![pos_of(mesh, u)];
        points.extend(ordered.iter().map(|a| point(a.key)));
        points.push(pos_of(mesh, v));
        if depth == 4 || too_thin(&points, pw, h_eps) {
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
#[path = "mesh_tjunction_tests.rs"]
mod tests;
