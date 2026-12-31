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
//! would get a hole it did not have, the sliver stays (`opened`; all-sliver parts: `parts`).

use super::Mesh;
use crate::math::v3;
use edges::{key_of, Edges, NONE};
use plan::{Apex, Plan};

#[path = "mesh_tjunction_edges.rs"]
mod edges;
#[path = "mesh_tjunction_opened.rs"]
mod opened;
#[path = "mesh_tjunction_parts.rs"] mod parts;
#[path = "mesh_tjunction_plan.rs"]
mod plan;

/// How often the pass over the folded edges may start again.
const MAX_REPEAT_PASSES: usize = 8;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Repair { None, Split, SplitDeep, Watertight, WatertightDeep, SourceWatertight, ExactIndexed }

impl Mesh {
    /// Index-only source cleanup, retaining exact collinear boundary subdivisions
    /// only when the neighbouring face shares the original edge indices (#7292).
    /// Positions, normals and parallel vertex buffers are never extended or moved.
    pub(crate) fn clean_degenerate_exact_indexed(&mut self) {
        self.drop_thin_triangles_inner(crate::kernel::mesh_bridge::SNAP_GRID, Repair::ExactIndexed);
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn drop_thin_triangles_inner(&mut self, h_eps: f64, repair: Repair) {
        if self.indices.len() < 3 {
            return;
        }
        let vertex_count = self.positions.len() / 3;
        // By number: the slivers, and the triangles nothing needs.
        let (mut slivers, mut gone) = (Vec::new(), Vec::new());
        for (k, tri) in self.indices.chunks_exact(3).enumerate() {
            if tri.iter().any(|&i| i as usize >= vertex_count) {
                gone.push(k as u32);
                continue;
            }
            let [a, b, c] = [tri[0], tri[1], tri[2]].map(|i| pos_of(self, i));
            match height(a, b, c) {
                Some(height) if height < h_eps => {
                    // With two corners in one place it has no edge of its own.
                    let bare = a == b || b == c || c == a;
                    let is_sliver = !bare && (repair != Repair::ExactIndexed || exact_collinear([a, b, c]));
                    let list = if is_sliver { &mut slivers } else { &mut gone };
                    list.push(k as u32);
                }
                Some(_) => {}
                None => gone.push(k as u32), // fully collapsed
            }
        }
        let whole = self.indices.len() / 3 * 3;
        if slivers.is_empty() && gone.is_empty() {
            self.indices.truncate(whole);
            return;
        }
        let mut stay = vec![true; whole / 3];
        for &k in slivers.iter().chain(&gone) {
            stay[k as usize] = false;
        }
        if repair == Repair::SourceWatertight && gone.is_empty() && slivers.len() >= 2 { self.keep_subgrid_shells(&mut stay, &mut slivers); }
        let (kept, new_restored) = if repair == Repair::None || slivers.is_empty() {
            let restored_set = self.restored_index_set();
            let mut new_restored = Vec::new();
            let mut kept = Vec::with_capacity(whole);
            for (k, (tri, &stays)) in self.indices.chunks_exact(3).zip(&stay).enumerate() {
                if !stays {
                    continue;
                }
                if let Some(ref set) = restored_set {
                    if set.contains(&(k as u32)) {
                        new_restored.push((kept.len() / 3) as u32);
                    }
                }
                kept.extend_from_slice(tri);
            }
            (kept, restored_set.is_some().then_some(new_restored))
        } else {
            let tris = self.repaired_without(slivers, stay, h_eps, repair);
            let new_restored = (!self.restored_needles.is_empty()).then_some(tris.restored);
            (tris.indices, new_restored)
        };
        // Another list of triangles: a stale tag would mis-bucket
        // `consolidate_coplanar` (`Mesh::plane_tags`).
        self.forget_plane_tags_unless(kept == self.indices[..whole]);
        self.indices = kept;
        if let Some(restored) = new_restored {
            self.restored_needles = restored;
        }
    }

    /// The triangles that `stay`, repaired where the `slivers` went.
    /// Watertight repair keeps the slivers the surface needs.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn repaired_without(&mut self, mut slivers: Vec<u32>, mut stay: Vec<bool>, h_eps: f64, repair: Repair) -> Tris {
        let mut edges = Edges::new(self, &slivers);
        let mut before = matches!(repair, Repair::Watertight | Repair::WatertightDeep | Repair::SourceWatertight)
            .then(|| opened::Original::new(self, edges.table(true), &slivers));
        if let Some(before) = before.as_ref().filter(|_| repair != Repair::WatertightDeep) {
            parts::keep_sliver_parts(self, edges.folded(), before.uses(), &mut stay, &mut slivers, h_eps);
        }
        let mut round = 0;
        loop {
            let (positions, normals) = (self.positions.len(), self.normals.len());
            let tris = split_across_dropped_slivers(self, &mut edges, &stay, &slivers, h_eps, repair, MAX_REPEAT_PASSES);
            let Some(before) = &mut before else { return tris };
            let opened = opened::opened_edges(self, edges.folded(), &tris, &slivers, h_eps, before);
            if opened.is_empty() {
                return tris;
            }
            // Without these slivers the surface has a hole it did not have:
            // they stay, and the others are judged again.
            self.positions.truncate(positions);
            self.normals.truncate(normals);
            edges.truncate(positions / 3);
            let at_limit = round >= MAX_REPEAT_PASSES;
            let selected = if at_limit || !opened.needed.contains(&true) {
                opened.patch_needed
            } else {
                opened.needed
            };
            // Restoring a real face can let a neighbour split at a collinear
            // corner on the next pass. At the limit keep the whole patch.
            let mut restored = false;
            for (&k, &needed) in slivers.iter().zip(&selected) {
                if needed && (at_limit || !exact_collinear(self.triangle(k).map(|v| pos_of(self, v)))) {
                    stay[k as usize] = true;
                    restored = true;
                }
            }
            // Only collinear bridges were selected. Splitting alone left
            // edges open, so keep those bridges and make progress.
            if !restored {
                for (&k, needed) in slivers.iter().zip(selected) {
                    stay[k as usize] = needed;
                }
            }
            if let Some(balance) = &mut before.balance {
                balance.mark_restored(edges.table(true), &slivers, &stay);
            }
            slivers.retain(|&k| !stay[k as usize]);
            round += 1;
        }
    }

    /// Triangle number `k`.
    fn triangle(&self, k: u32) -> [u32; 3] {
        let at = k as usize * 3;
        [self.indices[at], self.indices[at + 1], self.indices[at + 2]]
    }
}

/// Triangles, and by triangle its number in the mesh or, for a piece of one,
/// [`NONE`].
struct Tris {
    indices: Vec<u32>,
    origin: Vec<u32>,
    restored: Vec<u32>,
}

impl Tris {
    /// Without a triangle, with room for a few more than `mesh` has.
    fn new(mesh: &Mesh) -> Self {
        let triangles = mesh.indices.len() / 3 + 2;
        Self {
            indices: Vec::with_capacity(triangles * 3),
            origin: Vec::with_capacity(triangles),
            restored: Vec::new(),
        }
    }

    fn push(&mut self, tri: [u32; 3], origin: u32) {
        self.indices.extend_from_slice(&tri);
        self.origin.push(origin);
    }

    fn iter(&self) -> impl Iterator<Item = ([u32; 3], u32)> + '_ {
        self.indices.chunks_exact(3).map(|t| [t[0], t[1], t[2]]).zip(self.origin.iter().copied())
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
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
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn height(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> Option<f64> {
    // Square root preserves order. Take it once and reuse both sides of the normal.
    let (ab, ac, bc) = (v3::sub(b, a), v3::sub(c, a), v3::sub(c, b));
    let longest = v3::dot(ab, ab).max(v3::dot(bc, bc)).max(v3::dot(ac, ac)).sqrt();
    if longest <= 0.0 {
        return None;
    }
    Some(v3::norm(v3::cross(ab, ac)) / longest)
}

/// The triangles that `stay`, split across the long edges of the dropped
/// `slivers`. An apex copy (when normals differ) is appended to `mesh`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn split_across_dropped_slivers(
    mesh: &mut Mesh, edges: &mut Edges, stay: &[bool], slivers: &[u32],
    h_eps: f64, repair: Repair, max_repeat_passes: usize,
) -> Tris {
    let mut plan = Plan::new(mesh, edges, stay, slivers, h_eps, repair);
    let restored_set = mesh.restored_index_set();
    let mut kept = Tris::new(mesh);
    for (k, _) in stay.iter().enumerate().filter(|&(_, &stays)| stays) {
        let start = kept.origin.len() as u32;
        let (tri, k) = (mesh.triangle(k as u32), k as u32);
        emit(mesh, edges, &mut plan, tri, k, 0, h_eps, repair, &mut kept);
        if let Some(ref set) = restored_set {
            if set.contains(&k) {
                kept.restored.extend(start..kept.origin.len() as u32);
            }
        }
    }
    // The folded edges get their own pass over that result, so every triangle
    // still on one is split at the same list. If one of them refuses, the list
    // goes and the pass starts again: splitting only its neighbours would open
    // a solid that was closed. The number of repeat passes is limited; at the
    // limit the first pass's result stays as it is.
    let folded_restored: Option<rustc_hash::FxHashSet<u32>> =
        (!kept.restored.is_empty()).then(|| kept.restored.iter().copied().collect());
    for _ in 0..=max_repeat_passes {
        if !plan.start_folded_pass() {
            break;
        }
        let (positions, normals) = (mesh.positions.len(), mesh.normals.len());
        let mut tris = Tris::new(mesh);
        for (tri_idx, (tri, origin)) in kept.iter().enumerate() {
            let start = tris.origin.len() as u32;
            emit(mesh, edges, &mut plan, tri, origin, 0, h_eps, repair, &mut tris);
            if let Some(ref set) = folded_restored {
                if set.contains(&(tri_idx as u32)) {
                    tris.restored.extend(start..tris.origin.len() as u32);
                }
            }
        }
        if !plan.drop_refused() {
            return tris;
        }
        mesh.positions.truncate(positions);
        mesh.normals.truncate(normals);
        edges.truncate(positions / 3);
    }
    kept
}

/// Push `tri`, triangle `origin` of the mesh or a piece of one, split if one of
/// its edges carries apexes.
#[allow(clippy::too_many_arguments, reason = "The state of one pass, and the triangle")]
#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn emit(
    mesh: &mut Mesh, edges: &mut Edges, plan: &mut Plan, tri: [u32; 3], origin: u32,
    depth: u32, h_eps: f64, repair: Repair, out: &mut Tris,
) {
    let sides = edges.table(plan.fold).sides_of(tri, origin);
    if sides.iter().all(|&side| plan.apexes(side).is_empty())
        || !split(mesh, edges, plan, tri, sides, depth, h_eps, repair, out)
    {
        out.push(tri, origin);
    }
}

/// Push `tri`, split along the first of its `sides` that carries apexes.
/// Nested collinear fans on void hosts may require more than four splits
/// (#14763). Keep ordinary source cleanup and exact indexed repair at four.
///
/// A split whose pieces would include a sub-grid sliver is refused and the
/// triangle kept whole (the T-junction stays). That happens when the
/// triangle's third vertex lies on the line of the split edge, e.g. a fan of
/// thin triangles from one far vertex onto a row of collinear points:
/// splitting there would emit exactly the zero-area triangle this pass exists
/// to remove. Returns whether it was split.
#[allow(clippy::too_many_arguments, reason = "The state of one pass, and the triangle")]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn split(
    mesh: &mut Mesh, edges: &mut Edges, plan: &mut Plan, tri: [u32; 3], sides: [u32; 3],
    depth: u32, h_eps: f64, repair: Repair, out: &mut Tris,
) -> bool {
    for (e, side) in sides.into_iter().enumerate() {
        let list = plan.apexes(side);
        if list.is_empty() {
            continue;
        }
        let (u, v, w) = (tri[e], tri[(e + 1) % 3], tri[(e + 2) % 3]);
        let forward = key_of(mesh, u, plan.fold) <= key_of(mesh, v, plan.fold);
        let (lo, hi) = if forward { (u, v) } else { (v, u) };
        // Coordinate-only matches across another face may require a new
        // vertex/normal/UV. Index-only cleanup cannot make that change.
        if repair == Repair::ExactIndexed
            && list.iter().any(|a| a.source.0 != lo || a.source.1 != hi)
        {
            continue;
        }
        // The apexes from `u` to `v`.
        let ordered = |i: usize| &list[if forward { i } else { list.len() - 1 - i }];
        let pw = pos_of(mesh, w);
        if repair == Repair::ExactIndexed && !pw.iter().all(|v| v.is_finite()) {
            continue; // invalid geometry keeps the legacy index-only path
        }
        let point = |i: usize| pos_of(mesh, if i < list.len() { ordered(i).source.2 } else { v });
        let is_thin = |from, to| height(from, to, pw).is_none_or(|h| h < h_eps);
        let max_depth = if matches!(repair, Repair::SplitDeep | Repair::WatertightDeep) { 64 } else { 4 };
        if depth >= max_depth
            || is_thin(pos_of(mesh, u), point(0))
            || (0..list.len()).any(|i| is_thin(point(i), point(i + 1)))
            || list.iter().any(|apex| plan.already_paired(mesh, edges.table(true).place(apex.source.2), w))
        {
            plan.refuse(side);
            continue;
        }
        let mut chain = Vec::with_capacity(list.len() + 2);
        chain.push(u);
        for i in 0..list.len() {
            let apex = ordered(i);
            chain.push(if repair == Repair::ExactIndexed {
                apex.source.2
            } else {
                apex_vertex(mesh, edges, apex, lo, hi)
            });
        }
        chain.push(v);
        for s in chain.windows(2) {
            emit(mesh, edges, plan, [s[0], s[1], w], NONE, depth + 1, h_eps, repair, out);
        }
        return true;
    }
    false
}

/// The vertex index to use for `apex` inside a triangle whose split edge runs
/// `lo` → `hi` (canonical order). Reuses the sliver's own apex when the
/// triangle shares the sliver's edge indices (same face, same attributes) or
/// the mesh carries no normals; otherwise appends a copy at the apex's exact
/// position with the normal interpolated along the edge. A position buffer
/// that is not whole vertices takes the reuse path too: an index appended
/// after its stray floats would name a vertex straddling them.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn apex_vertex(mesh: &mut Mesh, edges: &mut Edges, apex: &Apex, lo: u32, hi: u32) -> u32 {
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
    let normal = if len > crate::math::tol::DIRECTION_MIN_LEN { mix.map(|c| c / len) } else { nl };
    let index = (mesh.positions.len() / 3) as u32;
    // The source apex's own bits, not its key: the copy must be the
    // same f32 point to bit-keyed consumers.
    let source = apex.source.2 as usize * 3;
    mesh.positions.extend_from_within(source..source + 3);
    mesh.normals.extend(normal.map(|c| c as f32));
    edges.push_copy(apex.source.2);
    index
}

#[cfg(test)]
#[path = "mesh_tjunction_tests.rs"]
mod tests;
