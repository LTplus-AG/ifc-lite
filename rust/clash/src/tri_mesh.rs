// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Per-element triangle mesh with a per-triangle BVH for narrow-phase queries.
//!
//! Faithful port of `packages/clash/src/engine-ts/tri-mesh.ts`. Geometry is
//! ingested from `f32` buffers but stored and queried in `f64`; vertices are
//! already world-space, so no transform is applied.

use std::cell::RefCell;
use std::rc::Rc;

use crate::aabb::Aabb;
#[cfg(test)]
use crate::bvh::Bvh;
pub(crate) use crate::mesh_geom::{instanced_world_vertex_f32, TriMeshScratch};
#[cfg(test)]
use crate::mesh_geom::vertex_f64;
use crate::mesh_geom::{
    compute_probe_seed, sanitize_indices, tri_bounds_f32, tri_bounds_from_verts, vertex_f32_slice,
    DopSlabs, MeshBvh, MeshGeom,
};
use crate::obb::{detect_obb, MeshLike, Obb};
use crate::shells::ShellCache;
use crate::tri_bvh::TriBvh;
use crate::triangle::closest_pt_point_triangle;
use crate::vec3::{cross, dist_sq, dot, sub, Vec3};

/// Fixed ray direction for point-in-solid tests: `normalize([1, √3, √5])`.
/// NON-axis-aligned, so a ray that meets an edge is rare; [`ray_side`] settles
/// those that do. Exact IEEE-754 literals, byte-identical to the
/// TS kernel's `RAY_DIR` — `|RAY_DIR| == 1` exactly.
pub(crate) const RAY_DIR: Vec3 = [0.3333333333333333, 0.5773502691896257, 0.7453559924999299];
/// Forward-crossing threshold. Same literal in the TS kernel.
pub(crate) const RAY_EPS: f64 = 1e-9;

/// A triangle mesh with a per-triangle BVH over its triangle AABBs.
pub struct TriMesh {
    geom: MeshGeom,
    /// Number of triangles.
    pub count: usize,
    bvh: MeshBvh,
    probe_seed: f64,
    dop: DopSlabs,
    obb_cache: RefCell<Option<Option<Obb>>>,
    pub(crate) shells: ShellCache,
}

/// The side of the edge `a→b` on which the ray from the origin along [`RAY_DIR`]
/// passes, scaled by the edge. Swapping `a` and `b` only flips the sign, bit for
/// bit, so the two triangles at an edge never both claim the ray, nor both leave
/// it. An exact zero gets the smallest number, with a sign by the order of the
/// ends. Mirrors the TS `raySide`.
fn ray_side(a: Vec3, b: Vec3) -> f64 {
    let s = dot(RAY_DIR, cross(a, b));
    if s != 0.0 {
        return s;
    }
    let tiny = f64::from_bits(1);
    match (0..3).find(|&k| a[k] != b[k]) {
        Some(k) if a[k] < b[k] => tiny,
        Some(_) => -tiny,
        None => 0.0,
    }
}

/// Whether the ray from `p` along [`RAY_DIR`] crosses the triangle ahead of `p`:
/// it passes all three edges on one side. The sides are also the weights of the
/// crossing point. Mirrors the TS `rayCrosses`.
fn ray_crosses(p: Vec3, [v0, v1, v2]: [Vec3; 3]) -> bool {
    let (a, b, c) = (sub(v0, p), sub(v1, p), sub(v2, p));
    let (wa, wb, wc) = (ray_side(b, c), ray_side(c, a), ray_side(a, b));
    if !((wa > 0.0 && wb > 0.0 && wc > 0.0) || (wa < 0.0 && wb < 0.0 && wc < 0.0)) {
        return false;
    }
    (wa * dot(RAY_DIR, a) + wb * dot(RAY_DIR, b) + wc * dot(RAY_DIR, c)) / (wa + wb + wc) > RAY_EPS
}

/// The axis-aligned cube of half-size `h` centred on `p`.
fn cube_around(p: Vec3, h: f64) -> Aabb {
    Aabb::new([p[0] - h, p[1] - h, p[2] - h], [p[0] + h, p[1] + h, p[2] + h])
}

impl TriMesh {
    /// Build from world-space `positions` (`f64`) and local triangle `indices`.
    #[cfg(test)]
    pub fn new(positions: Vec<f64>, indices: Vec<u32>) -> Self {
        let vertex_count = positions.len() / 3;
        let (clean, count) = sanitize_indices(&indices, vertex_count);
        let indices = clean.unwrap_or(indices);
        let mut items: Vec<(u32, Aabb)> = Vec::with_capacity(count);
        let mut lo = [f64::INFINITY; 3];
        let mut hi = [f64::NEG_INFINITY; 3];
        for t in 0..count {
            let o = t * 3;
            let bounds = tri_bounds_from_verts(
                vertex_f64(&positions, indices[o]),
                vertex_f64(&positions, indices[o + 1]),
                vertex_f64(&positions, indices[o + 2]),
            );
            for a in 0..3 {
                if bounds.min[a] < lo[a] { lo[a] = bounds.min[a]; }
                if bounds.max[a] > hi[a] { hi[a] = bounds.max[a]; }
            }
            items.push((t as u32, bounds));
        }
        Self {
            geom: MeshGeom::OwnedF64 { positions, indices },
            count,
            bvh: MeshBvh::Wide(Bvh::build(&items)),
            probe_seed: compute_probe_seed(lo, hi, count),
            dop: DopSlabs::empty(),
            obb_cache: RefCell::new(None),
            shells: ShellCache::default(),
        }
    }

    /// Build a zero-clone `TriMesh` backed by a shared flat `f32` arena and compact `TriBvh`.
    pub(crate) fn from_flat_f32(
        positions: Rc<Vec<f32>>,
        pos_off: usize,
        pos_len: usize,
        indices: Rc<Vec<u32>>,
        idx_off: usize,
        idx_len: usize,
        scratch: &mut TriMeshScratch,
    ) -> Self {
        let vertex_count = pos_len / 3;
        let idx_slice = &indices[idx_off..idx_off + idx_len];
        let (clean_indices, count) = sanitize_indices(idx_slice, vertex_count);
        let active_idx = clean_indices.as_deref().unwrap_or(idx_slice);
        let pos_slice = &positions[pos_off..pos_off + pos_len];

        scratch.tri_boxes.clear();
        scratch.tri_boxes.reserve(count);
        let mut lo = [f64::INFINITY; 3];
        let mut hi = [f64::NEG_INFINITY; 3];
        for t in 0..count {
            let o = t * 3;
            let tb = tri_bounds_f32(
                vertex_f32_slice(pos_slice, active_idx[o]),
                vertex_f32_slice(pos_slice, active_idx[o + 1]),
                vertex_f32_slice(pos_slice, active_idx[o + 2]),
            );
            for a in 0..3 {
                if (tb[a] as f64) < lo[a] { lo[a] = tb[a] as f64; }
                if (tb[a + 3] as f64) > hi[a] { hi[a] = tb[a + 3] as f64; }
            }
            scratch.tri_boxes.push(tb);
        }
        let dop = DopSlabs::from_f32(pos_slice);
        let probe_seed = compute_probe_seed(lo, hi, count);
        let bvh = MeshBvh::Compact(TriBvh::build_with_scratch(&scratch.tri_boxes, &mut scratch.bvh_indices));
        Self {
            geom: MeshGeom::FlatF32 { positions, pos_off, vertex_count, indices, idx_off, clean_indices },
            count, bvh, probe_seed, dop, obb_cache: RefCell::new(None), shells: ShellCache::default(),
        }
    }

    pub(crate) fn from_instanced_f32(
        proto_pos: &[f32], indices: Rc<Vec<u32>>, idx_off: usize, idx_len: usize,
        mat3: [f32; 9], origin: [f64; 3], scratch: &mut TriMeshScratch,
    ) -> Self {
        let origin_is_zero = origin[0] == 0.0 && origin[1] == 0.0 && origin[2] == 0.0;
        let mut world = Vec::with_capacity(proto_pos.len());
        for c in proto_pos.chunks_exact(3) {
            world.extend_from_slice(&instanced_world_vertex_f32(c[0], c[1], c[2], &mat3, &origin, origin_is_zero));
        }
        let world_len = world.len();
        Self::from_flat_f32(Rc::new(world), 0, world_len, indices, idx_off, idx_len, scratch)
    }

    pub(crate) fn empty() -> Self {
        Self {
            geom: MeshGeom::FlatF32 {
                positions: Rc::new(Vec::new()), pos_off: 0, vertex_count: 0,
                indices: Rc::new(Vec::new()), idx_off: 0, clean_indices: None,
            },
            count: 0, bvh: MeshBvh::Compact(TriBvh::empty()),
            probe_seed: 1.0, dop: DopSlabs::empty(), obb_cache: RefCell::new(None), shells: ShellCache::default(),
        }
    }

    pub(crate) fn mem_bytes(&self) -> usize {
        let bvh_bytes = match &self.bvh {
            MeshBvh::Compact(b) => b.mem_bytes(),
            #[cfg(test)]
            MeshBvh::Wide(b) => b.mem_bytes(),
        };
        let extra = match &self.geom {
            #[cfg(test)]
            MeshGeom::OwnedF64 { positions, indices } => positions.capacity() * 8 + indices.capacity() * 4,
            MeshGeom::FlatF32 { positions, clean_indices, .. } => {
                (if Rc::strong_count(positions) == 1 { positions.capacity() * 4 } else { 0 })
                    + clean_indices.as_ref().map_or(0, |v| v.capacity() * 4)
            }
        };
        bvh_bytes + extra + std::mem::size_of::<Self>()
    }

    /// Memoized `Obb` for this mesh, or `None` when the mesh is not (within
    /// tolerance) a rectangular box. See `obb.rs` for the detection rule.
    pub fn get_obb(&self) -> Option<Obb> {
        if let Some(cached) = *self.obb_cache.borrow() {
            return cached;
        }
        let computed = detect_obb(self);
        *self.obb_cache.borrow_mut() = Some(computed);
        computed
    }

    /// World-space vertex `i`.
    #[inline]
    pub fn vertex(&self, i: u32) -> Vec3 {
        let o = (i as usize) * 3;
        match &self.geom {
            #[cfg(test)]
            MeshGeom::OwnedF64 { positions, .. } => [positions[o], positions[o + 1], positions[o + 2]],
            MeshGeom::FlatF32 { positions, pos_off, .. } => {
                let p = *pos_off + o;
                [positions[p] as f64, positions[p + 1] as f64, positions[p + 2] as f64]
            }
        }
    }

    /// The three world-space vertices of triangle `t`.
    #[inline]
    pub fn tri(&self, t: usize) -> [Vec3; 3] {
        let [i0, i1, i2] = self.tri_indices(t);
        [self.vertex(i0), self.vertex(i1), self.vertex(i2)]
    }

    /// Axis-aligned bounds of triangle `t`.
    #[inline]
    pub fn tri_bounds(&self, t: usize) -> Aabb {
        let [va, vb, vc] = self.tri(t);
        tri_bounds_from_verts(va, vb, vc)
    }

    #[inline]
    pub(crate) fn dop_separated_from(&self, other: &TriMesh, margin: f64) -> bool {
        self.dop.separated_from(&other.dop, margin)
    }

    #[inline]
    pub fn query_tris_into(&self, bounds: &Aabb, out: &mut Vec<u32>) {
        if self.count == 0 { return; }
        match &self.bvh {
            MeshBvh::Compact(b) => b.query_aabb_into(bounds, out),
            #[cfg(test)]
            MeshBvh::Wide(b) => b.query_aabb_into(bounds, out),
        }
    }

    #[inline]
    pub(crate) fn collect_overlapping_tris(&self, other: &TriMesh, margin: f64, out: &mut Vec<u32>) -> bool {
        if self.count == 0 || other.count == 0 { return true; }
        match (&self.bvh, &other.bvh) {
            (MeshBvh::Compact(a), MeshBvh::Compact(b)) => { a.collect_overlapping_small_tris(b, margin, out); true }
            #[cfg(test)]
            _ => false,
        }
    }

    /// Triangle indices whose bounds intersect `bounds`.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn query_tris(&self, bounds: &Aabb) -> Vec<u32> {
        let mut out = Vec::new();
        self.query_tris_into(bounds, &mut out);
        out
    }

    /// Mean of every vertex, summed in index order. A rigid-invariant interior
    /// probe for the volumetric-overlap check in the narrow phase: the midpoint
    /// of two solids' vertex centroids lands in their shared volume for a genuine
    /// overlap (but on/outside the interface for a bare face touch). Iterated in
    /// index order and summed in `f64`, bit-identical to the TS `vertexCentroid`.
    pub fn vertex_centroid(&self) -> Vec3 {
        let n = self.vertex_count();
        if n == 0 { return [0.0, 0.0, 0.0]; }
        let mut s = [0.0f64; 3];
        for i in 0..n {
            let v = self.vertex(i as u32);
            s[0] += v[0]; s[1] += v[1]; s[2] += v[2];
        }
        let nf = n as f64;
        [s[0] / nf, s[1] / nf, s[2] / nf]
    }

    fn closest_over_slice(&self, p: Vec3, tris: &[u32]) -> (f64, Vec3) {
        let mut best = (f64::INFINITY, p);
        for &t in tris {
            let [a, b, c] = self.tri(t as usize);
            let q = closest_pt_point_triangle(p, a, b, c);
            let d2 = dist_sq(p, q);
            if d2 < best.0 { best = (d2, q); }
        }
        (best.0.sqrt(), best.1)
    }

    fn closest_over_all(&self, p: Vec3) -> (f64, Vec3) {
        let mut best = (f64::INFINITY, p);
        for t in 0..self.count {
            let [a, b, c] = self.tri(t);
            let q = closest_pt_point_triangle(p, a, b, c);
            let d2 = dist_sq(p, q);
            if d2 < best.0 { best = (d2, q); }
        }
        (best.0.sqrt(), best.1)
    }

    /// Exact distance from `p` to this mesh's surface: the minimum point-to-
    /// triangle distance over the whole mesh (returns `(dist, closest_point)`).
    ///
    /// TODO(remove-by: `crossing_vertex_penetration` stops needing a
    /// point-to-surface distance for the contained-pair floor test, or on
    /// maintainer request; owner @BIMvoice): tracking issue
    /// https://github.com/LTplus-AG/ifc-lite/issues/2646.
    pub fn closest_on_surface(&self, p: Vec3) -> (f64, Vec3) {
        if self.count == 0 {
            return (f64::INFINITY, p);
        }
        let mut h = self.probe_seed;
        let mut hits = Vec::new();
        // 64 doublings from a positive seed overflow to infinity, whose cube
        // intersects every finite box — so the loop only runs out on NaN
        // geometry, which falls through to the exhaustive scan rather than
        // spinning.
        for _ in 0..64 {
            hits.clear();
            self.query_tris_into(&cube_around(p, h), &mut hits);
            if !hits.is_empty() {
                let near = self.closest_over_slice(p, &hits);
                if near.0 <= h {
                    return near;
                }
                hits.clear();
                self.query_tris_into(&cube_around(p, near.0), &mut hits);
                if !hits.is_empty() {
                    return self.closest_over_slice(p, &hits);
                }
                return self.closest_over_all(p);
            }
            h *= 2.0;
        }
        self.closest_over_all(p)
    }

    /// True when `p` is inside this closed mesh: fixed-direction ray parity, each
    /// crossing decided by [`ray_crosses`].
    pub fn contains_point(&self, p: Vec3) -> bool {
        let mut hits = Vec::new();
        match &self.bvh {
            MeshBvh::Compact(b) => b.raycast_into(p, RAY_DIR, &mut hits),
            #[cfg(test)]
            MeshBvh::Wide(b) => b.raycast_into(p, RAY_DIR, &mut hits),
        }
        hits.iter().filter(|&&t| ray_crosses(p, self.tri(t as usize))).count() % 2 == 1
    }

    /// Number of vertices in this mesh (positions are packed `x, y, z`).
    pub(crate) fn vertex_count(&self) -> usize {
        match &self.geom {
            #[cfg(test)]
            MeshGeom::OwnedF64 { positions, .. } => positions.len() / 3,
            MeshGeom::FlatF32 { vertex_count, .. } => *vertex_count,
        }
    }

    /// The three vertex indices of triangle `t` (local, 0-based).
    pub(crate) fn tri_indices(&self, t: usize) -> [u32; 3] {
        let o = t * 3;
        match &self.geom {
            #[cfg(test)]
            MeshGeom::OwnedF64 { indices, .. } => [indices[o], indices[o + 1], indices[o + 2]],
            MeshGeom::FlatF32 { indices, idx_off, clean_indices, .. } => {
                if let Some(clean) = clean_indices {
                    [clean[o], clean[o + 1], clean[o + 2]]
                } else {
                    let p = *idx_off + o;
                    [indices[p], indices[p + 1], indices[p + 2]]
                }
            }
        }
    }
}

impl MeshLike for TriMesh {
    fn tri_count(&self) -> usize {
        self.count
    }
    fn tri_verts(&self, t: usize) -> [Vec3; 3] {
        self.tri(t)
    }
}
