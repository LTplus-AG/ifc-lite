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
//! splits the kept triangle across AC at M. Where it can't, and the surface
//! would get a hole it did not have, the sliver stays (`opened`). A small part
//! made of slivers alone stays too (`parts`).

use super::Mesh;
use crate::math::v3;
use plan::{Apex, Plan};
use rustc_hash::FxHashSet;

#[path = "mesh_tjunction_opened.rs"]
mod opened;
#[path = "mesh_tjunction_parts.rs"]
mod parts;
#[path = "mesh_tjunction_plan.rs"]
mod plan;

/// How often the pass over the folded edges may start again.
const MAX_REPEAT_PASSES: usize = 8;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Repair { None, Split, Watertight, ExactIndexed }

impl Mesh {
    /// Index-only source cleanup, retaining exact collinear boundary subdivisions
    /// only when the neighbouring face shares the original edge indices (#7292).
    /// A thin triangle whose place that leaves open stays, so a closed operand is
    /// still closed when it is cut (#14763). One without area is no help to the
    /// kernel and always goes: where that leaves a hole, every sliver goes.
    /// Positions, normals and parallel vertex buffers are never extended or moved.
    pub(crate) fn clean_degenerate_exact_indexed(&mut self) {
        self.drop_thin_triangles_inner(crate::kernel::mesh_bridge::SNAP_GRID, Repair::ExactIndexed);
    }

    pub(super) fn drop_thin_triangles_inner(&mut self, h_eps: f64, repair: Repair) {
        if self.indices.len() < 3 {
            return;
        }
        let whole = self.indices.len() / 3 * 3;
        // Slivers that stay, by the offset of their first index.
        let mut held: FxHashSet<usize> = FxHashSet::default();
        let mut drop_all = false;
        for round in 0.. {
            let (mut kept, slivers) = self.sort_out_slivers(h_eps, &held);
            if repair == Repair::None || slivers.is_empty() {
                self.replace_triangles(kept, whole);
                return;
            }
            let (positions, normals) = (self.positions.len(), self.normals.len());
            let corners: Vec<[u32; 3]> = slivers.iter().map(|&at| self.triangle(at)).collect();
            if round == 0 && repair == Repair::Watertight {
                let stay = parts::sliver_parts(self, &kept, &corners, h_eps);
                if !stay.is_empty() {
                    held.extend(stay.into_iter().map(|k| slivers[k]));
                    continue;
                }
            }
            // An operand's faces are split at exactly straight corners only.
            let mut split_at = corners.clone();
            split_at.retain(|&tri| repair != Repair::ExactIndexed || self.has_no_area(tri));
            split_across_dropped_slivers(self, &mut kept, &split_at, h_eps, repair, MAX_REPEAT_PASSES);
            if repair == Repair::Split {
                self.replace_triangles(kept, whole);
                return;
            }
            let opened = opened::opened_edges(self, &self.indices[..whole], &kept, &corners);
            if opened.is_empty() || drop_all {
                self.replace_triangles(kept, whole);
                return;
            }
            // Without these slivers the surface has a hole it did not have:
            // they stay, and the others are judged again.
            self.positions.truncate(positions);
            self.normals.truncate(normals);
            let before = held.len();
            for (&at, &tri) in slivers.iter().zip(&corners) {
                if opened.touches(self, tri) && (repair == Repair::Watertight || !self.has_no_area(tri)) {
                    held.insert(at);
                }
            }
            if held.len() == before || round == MAX_REPEAT_PASSES {
                if repair == Repair::Watertight {
                    held.extend(slivers);
                } else {
                    held.clear();
                    drop_all = true;
                }
            }
        }
    }

    /// The triangles to keep, and the offsets of the slivers under `h_eps` that
    /// are not `held`. Invalid triangles and those with two corners in one
    /// place are in neither.
    fn sort_out_slivers(&self, h_eps: f64, held: &FxHashSet<usize>) -> (Vec<u32>, Vec<usize>) {
        let vertex_count = self.positions.len() / 3;
        let mut kept = Vec::with_capacity(self.indices.len());
        let mut slivers = Vec::new();
        for (k, tri) in self.indices.chunks_exact(3).enumerate() {
            if tri.iter().any(|&i| i as usize >= vertex_count) {
                continue;
            }
            let [a, b, c] = [tri[0], tri[1], tri[2]].map(|i| pos_of(self, i));
            if a == b || b == c || c == a {
                continue; // no edge of its own, so nothing needs it
            }
            let Some(height) = height(a, b, c) else {
                continue;
            };
            if height < h_eps && !held.contains(&(k * 3)) {
                slivers.push(k * 3);
                continue; // collinear / zero-area sliver
            }
            kept.extend_from_slice(tri);
        }
        (kept, slivers)
    }

    fn has_no_area(&self, tri: [u32; 3]) -> bool {
        exact_collinear(tri.map(|i| pos_of(self, i)))
    }

    fn triangle(&self, at: usize) -> [u32; 3] {
        [self.indices[at], self.indices[at + 1], self.indices[at + 2]]
    }

    /// Take `kept` for the triangles. When it is not the first `whole` indices,
    /// a stale tag would mis-bucket `consolidate_coplanar` (`Mesh::plane_tags`).
    fn replace_triangles(&mut self, kept: Vec<u32>, whole: usize) {
        self.forget_plane_tags_unless(kept == self.indices[..whole]);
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
    emit_all(mesh, &mut plan, kept, h_eps, repair);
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
        emit_all(mesh, &mut plan, &mut tris, h_eps, repair);
        if !plan.drop_refused() {
            *kept = tris;
            break;
        }
        mesh.positions.truncate(positions);
        mesh.normals.truncate(normals);
    }
}

/// Re-emit the kept triangles, fanning each one that sits on a split edge.
fn emit_all(
    mesh: &mut Mesh,
    plan: &mut Plan,
    kept: &mut Vec<u32>,
    h_eps: f64,
    repair: Repair,
) {
    let mut out: Vec<u32> = Vec::with_capacity(kept.len() + 6);
    for tri in kept.chunks_exact(3) {
        let tri = [tri[0], tri[1], tri[2]];
        if tri.iter().filter(|&&i| plan.on_chain(i)).count() < 2 {
            out.extend_from_slice(&tri); // no edge can lie on a long edge
            continue;
        }
        emit(mesh, plan, tri, 0, h_eps, repair, &mut out);
    }
    *kept = out;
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
) {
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
        let mut points = vec![pos_of(mesh, u)];
        points.extend(
            ordered
                .iter()
                .map(|a| a.key.map(|c| f32::from_bits(c) as f64)),
        );
        points.push(pos_of(mesh, v));
        if depth == 4
            || points
                .windows(2)
                .any(|s| height(s[0], s[1], pw).is_none_or(|h| h < h_eps))
        {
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
        return;
    }
    out.extend_from_slice(&tri);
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
