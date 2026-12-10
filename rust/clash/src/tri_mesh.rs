// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Per-element triangle mesh with a per-triangle BVH for narrow-phase queries.
//!
//! Faithful port of `packages/clash/src/engine-ts/tri-mesh.ts`. Production
//! meshes reference shared `f32` position/index arenas (or shared instanced
//! prototypes with exact two-step `f32` quantization) without cloning into
//! `Vec<f64>`, while widening vertices to `f64` in registers before every
//! geometric operation.

use std::cell::RefCell;
use std::rc::Rc;

use crate::aabb::Aabb;
#[cfg(not(target_arch = "wasm32"))]
use crate::bvh::Bvh;
pub(crate) use crate::mesh_geom::{instanced_world_vertex_f32, TriMeshScratch};
#[cfg(not(target_arch = "wasm32"))]
use crate::mesh_geom::vertex_f64;
use crate::mesh_geom::{
    compute_probe_seed, sanitize_indices, tri_bounds_f32, tri_bounds_from_verts, vertex_f32_slice,
    MeshBvh, MeshGeom,
};
use crate::obb::{detect_obb, MeshLike, Obb};
use crate::tri_bvh::TriBvh;
use crate::triangle::closest_pt_point_triangle;
use crate::vec3::{cross, dist_sq, dot, sub, Vec3};

/// Fixed ray direction for point-in-solid tests: `normalize([1, √3, √5])`.
pub(crate) const RAY_DIR: Vec3 = [0.3333333333333333, 0.5773502691896257, 0.7453559924999299];
/// Parallel-reject + forward-crossing threshold. Same literal in the TS kernel.
pub(crate) const RAY_EPS: f64 = 1e-9;

/// A triangle mesh with a per-triangle BVH over its triangle AABBs.
pub struct TriMesh {
    geom: MeshGeom,
    /// Number of valid triangles.
    pub count: usize,
    bvh: MeshBvh,
    probe_seed: f64,
    obb_cache: RefCell<Option<Option<Obb>>>,
}

#[inline]
fn cube_around(p: Vec3, h: f64) -> Aabb {
    Aabb::new([p[0] - h, p[1] - h, p[2] - h], [p[0] + h, p[1] + h, p[2] + h])
}

impl TriMesh {
    /// Build from owned world-space `positions` (`f64`) and local triangle `indices`.
    #[cfg(not(target_arch = "wasm32"))]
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
        let probe_seed = compute_probe_seed(lo, hi, count);
        let bvh = MeshBvh::Wide(Bvh::build(&items));
        Self {
            geom: MeshGeom::OwnedF64 { positions, indices },
            count,
            bvh,
            probe_seed,
            obb_cache: RefCell::new(None),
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
        let probe_seed = compute_probe_seed(lo, hi, count);
        let bvh = MeshBvh::Compact(TriBvh::build_with_scratch(&scratch.tri_boxes, &mut scratch.bvh_indices));
        Self {
            geom: MeshGeom::FlatF32 { positions, pos_off, vertex_count, indices, idx_off, clean_indices },
            count,
            bvh,
            probe_seed,
            obb_cache: RefCell::new(None),
        }
    }

    /// Build a zero-clone `TriMesh` over a shared `f32` prototype with exact two-step
    /// quantization and compact `TriBvh`.
    pub(crate) fn from_instanced_f32(
        positions: Rc<Vec<f32>>,
        indices: Rc<Vec<u32>>,
        mat3: [f32; 9],
        origin: [f64; 3],
        scratch: &mut TriMeshScratch,
    ) -> Self {
        let vertex_count = positions.len() / 3;
        let origin_is_zero = origin[0] == 0.0 && origin[1] == 0.0 && origin[2] == 0.0;
        let (clean_indices, count) = sanitize_indices(&indices, vertex_count);
        let active_idx = clean_indices.as_deref().unwrap_or(&indices);

        scratch.tri_boxes.clear();
        scratch.tri_boxes.reserve(count);
        let mut lo = [f64::INFINITY; 3];
        let mut hi = [f64::NEG_INFINITY; 3];
        for t in 0..count {
            let o = t * 3;
            let i0 = (active_idx[o] as usize) * 3;
            let i1 = (active_idx[o + 1] as usize) * 3;
            let i2 = (active_idx[o + 2] as usize) * 3;
            let va = instanced_world_vertex_f32(positions[i0], positions[i0 + 1], positions[i0 + 2], &mat3, &origin, origin_is_zero);
            let vb = instanced_world_vertex_f32(positions[i1], positions[i1 + 1], positions[i1 + 2], &mat3, &origin, origin_is_zero);
            let vc = instanced_world_vertex_f32(positions[i2], positions[i2 + 1], positions[i2 + 2], &mat3, &origin, origin_is_zero);
            let tb = tri_bounds_f32(va, vb, vc);
            for a in 0..3 {
                if (tb[a] as f64) < lo[a] { lo[a] = tb[a] as f64; }
                if (tb[a + 3] as f64) > hi[a] { hi[a] = tb[a + 3] as f64; }
            }
            scratch.tri_boxes.push(tb);
        }
        let probe_seed = compute_probe_seed(lo, hi, count);
        let bvh = MeshBvh::Compact(TriBvh::build_with_scratch(&scratch.tri_boxes, &mut scratch.bvh_indices));
        Self {
            geom: MeshGeom::InstancedTwoStep { positions, indices, clean_indices, mat3, origin, origin_is_zero },
            count,
            bvh,
            probe_seed,
            obb_cache: RefCell::new(None),
        }
    }

    pub(crate) fn empty() -> Self {
        let mut s = TriMeshScratch::default();
        Self::from_flat_f32(Rc::new(Vec::new()), 0, 0, Rc::new(Vec::new()), 0, 0, &mut s)
    }

    /// Approximate heap bytes exclusively owned by this `TriMesh` (excluding shared arenas).
    pub(crate) fn mem_bytes(&self) -> usize {
        let bvh_bytes = match &self.bvh {
            MeshBvh::Compact(b) => b.mem_bytes(),
            #[cfg(not(target_arch = "wasm32"))]
            MeshBvh::Wide(b) => b.mem_bytes(),
        };
        let extra = match &self.geom {
            #[cfg(not(target_arch = "wasm32"))]
            MeshGeom::OwnedF64 { positions, indices } => positions.capacity() * 8 + indices.capacity() * 4,
            MeshGeom::FlatF32 { clean_indices, .. } | MeshGeom::InstancedTwoStep { clean_indices, .. } => {
                clean_indices.as_ref().map_or(0, |v| v.capacity() * 4)
            }
        };
        bvh_bytes + extra + std::mem::size_of::<Self>()
    }

    pub fn get_obb(&self) -> Option<Obb> {
        if let Some(cached) = *self.obb_cache.borrow() {
            return cached;
        }
        let computed = detect_obb(self);
        *self.obb_cache.borrow_mut() = Some(computed);
        computed
    }

    #[inline]
    pub fn vertex(&self, i: u32) -> Vec3 {
        let o = (i as usize) * 3;
        match &self.geom {
            #[cfg(not(target_arch = "wasm32"))]
            MeshGeom::OwnedF64 { positions, .. } => [positions[o], positions[o + 1], positions[o + 2]],
            MeshGeom::FlatF32 { positions, pos_off, .. } => {
                let p = *pos_off + o;
                [positions[p] as f64, positions[p + 1] as f64, positions[p + 2] as f64]
            }
            MeshGeom::InstancedTwoStep { positions, mat3, origin, origin_is_zero, .. } => {
                let v = instanced_world_vertex_f32(
                    positions[o], positions[o + 1], positions[o + 2], mat3, origin, *origin_is_zero,
                );
                [v[0] as f64, v[1] as f64, v[2] as f64]
            }
        }
    }

    #[inline]
    pub fn tri(&self, t: usize) -> [Vec3; 3] {
        let [i0, i1, i2] = self.tri_indices(t);
        [self.vertex(i0), self.vertex(i1), self.vertex(i2)]
    }

    #[inline]
    pub fn tri_bounds(&self, t: usize) -> Aabb {
        let [va, vb, vc] = self.tri(t);
        tri_bounds_from_verts(va, vb, vc)
    }

    #[inline]
    pub fn query_tris_into(&self, bounds: &Aabb, out: &mut Vec<u32>) {
        if self.count == 0 { return; }
        match &self.bvh {
            MeshBvh::Compact(b) => b.query_aabb_into(bounds, out),
            #[cfg(not(target_arch = "wasm32"))]
            MeshBvh::Wide(b) => b.query_aabb_into(bounds, out),
        }
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn query_tris(&self, bounds: &Aabb) -> Vec<u32> {
        let mut out = Vec::new();
        self.query_tris_into(bounds, &mut out);
        out
    }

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

    pub fn closest_on_surface(&self, p: Vec3) -> (f64, Vec3) {
        if self.count == 0 { return (f64::INFINITY, p); }
        let mut h = self.probe_seed;
        let mut hits = Vec::new();
        for _ in 0..64 {
            hits.clear();
            self.query_tris_into(&cube_around(p, h), &mut hits);
            if !hits.is_empty() {
                let near = self.closest_over_slice(p, &hits);
                if near.0 <= h { return near; }
                hits.clear();
                self.query_tris_into(&cube_around(p, near.0), &mut hits);
                if !hits.is_empty() { return self.closest_over_slice(p, &hits); }
                return self.closest_over_all(p);
            }
            h *= 2.0;
        }
        self.closest_over_all(p)
    }

    #[allow(clippy::manual_range_contains)]
    pub fn contains_point(&self, p: Vec3) -> bool {
        let mut crossings: u32 = 0;
        let mut hits = Vec::new();
        match &self.bvh {
            MeshBvh::Compact(b) => b.raycast_into(p, RAY_DIR, &mut hits),
            #[cfg(not(target_arch = "wasm32"))]
            MeshBvh::Wide(b) => b.raycast_into(p, RAY_DIR, &mut hits),
        }
        for t in hits {
            let [v0, v1, v2] = self.tri(t as usize);
            let e1 = sub(v1, v0);
            let e2 = sub(v2, v0);
            let pv = cross(RAY_DIR, e2);
            let det = dot(e1, pv);
            if det > -RAY_EPS && det < RAY_EPS { continue; }
            let inv = 1.0 / det;
            let tv = sub(p, v0);
            let u = dot(tv, pv) * inv;
            if u < 0.0 || u > 1.0 { continue; }
            let qv = cross(tv, e1);
            let v = dot(RAY_DIR, qv) * inv;
            if v < 0.0 || u + v > 1.0 { continue; }
            if dot(e2, qv) * inv > RAY_EPS { crossings += 1; }
        }
        crossings & 1 == 1
    }

    #[inline]
    pub(crate) fn vertex_count(&self) -> usize {
        match &self.geom {
            #[cfg(not(target_arch = "wasm32"))]
            MeshGeom::OwnedF64 { positions, .. } => positions.len() / 3,
            MeshGeom::FlatF32 { vertex_count, .. } => *vertex_count,
            MeshGeom::InstancedTwoStep { positions, .. } => positions.len() / 3,
        }
    }

    #[inline]
    pub(crate) fn tri_indices(&self, t: usize) -> [u32; 3] {
        let o = t * 3;
        match &self.geom {
            #[cfg(not(target_arch = "wasm32"))]
            MeshGeom::OwnedF64 { indices, .. } => [indices[o], indices[o + 1], indices[o + 2]],
            MeshGeom::FlatF32 { indices, idx_off, clean_indices, .. } => {
                if let Some(clean) = clean_indices {
                    [clean[o], clean[o + 1], clean[o + 2]]
                } else {
                    let p = *idx_off + o;
                    [indices[p], indices[p + 1], indices[p + 2]]
                }
            }
            MeshGeom::InstancedTwoStep { indices, clean_indices, .. } => {
                let s = clean_indices.as_deref().unwrap_or(indices);
                [s[o], s[o + 1], s[o + 2]]
            }
        }
    }
}

impl MeshLike for TriMesh {
    fn tri_count(&self) -> usize { self.count }
    fn tri_verts(&self, t: usize) -> [Vec3; 3] { self.tri(t) }
}
