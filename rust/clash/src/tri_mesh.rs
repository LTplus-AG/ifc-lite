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
    dop: DopSlabs,
    obb_cache: RefCell<Option<Option<Obb>>>,
}

#[inline]
fn cube_around(p: Vec3, h: f64) -> Aabb {
    Aabb::new([p[0] - h, p[1] - h, p[2] - h], [p[0] + h, p[1] + h, p[2] + h])
}

impl TriMesh {
    /// Build from owned world-space `positions` (`f64`) and local triangle `indices`.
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
        let probe_seed = compute_probe_seed(lo, hi, count);
        let bvh = MeshBvh::Wide(Bvh::build(&items));
        Self {
            geom: MeshGeom::OwnedF64 { positions, indices },
            count,
            bvh,
            probe_seed,
            dop: DopSlabs::empty(),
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
        let dop = DopSlabs::from_f32(pos_slice);
        let probe_seed = compute_probe_seed(lo, hi, count);
        let bvh = MeshBvh::Compact(TriBvh::build_with_scratch(&scratch.tri_boxes, &mut scratch.bvh_indices));
        Self {
            geom: MeshGeom::FlatF32 { positions, pos_off, vertex_count, indices, idx_off, clean_indices },
            count,
            bvh,
            probe_seed,
            dop,
            obb_cache: RefCell::new(None),
        }
    }

    /// Build a `TriMesh` for an instanced occurrence by applying the exact two-step
    /// `f32` quantization once per unique prototype vertex (`vertex_count` ops instead
    /// of per-triangle-vertex re-evaluation in the narrow phase), sharing the prototype's
    /// `Rc<Vec<u32>>` index buffer and counting the transient `Vec<f32>` in `mem_bytes()`.
    pub(crate) fn from_instanced_f32(
        positions: Rc<Vec<f32>>,
        indices: Rc<Vec<u32>>,
        mat3: [f32; 9],
        origin: [f64; 3],
        scratch: &mut TriMeshScratch,
    ) -> Self {
        let vertex_count = positions.len() / 3;
        let origin_is_zero = origin[0] == 0.0 && origin[1] == 0.0 && origin[2] == 0.0;
        let mut world = Vec::with_capacity(vertex_count * 3);
        for v in 0..vertex_count {
            let o = v * 3;
            let p = instanced_world_vertex_f32(
                positions[o], positions[o + 1], positions[o + 2], &mat3, &origin, origin_is_zero,
            );
            world.extend_from_slice(&p);
        }
        let world_len = world.len();
        let idx_len = indices.len();
        Self::from_flat_f32(Rc::new(world), 0, world_len, indices, 0, idx_len, scratch)
    }

    pub(crate) fn empty() -> Self {
        let mut s = TriMeshScratch::default();
        Self::from_flat_f32(Rc::new(Vec::new()), 0, 0, Rc::new(Vec::new()), 0, 0, &mut s)
    }

    /// Approximate heap bytes exclusively owned by this `TriMesh` (excluding shared arenas).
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
                let owned_pos = if Rc::strong_count(positions) == 1 { positions.capacity() * 4 } else { 0 };
                owned_pos + clean_indices.as_ref().map_or(0, |v| v.capacity() * 4)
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
            #[cfg(test)]
            MeshGeom::OwnedF64 { positions, .. } => [positions[o], positions[o + 1], positions[o + 2]],
            MeshGeom::FlatF32 { positions, pos_off, .. } => {
                let p = *pos_off + o;
                [positions[p] as f64, positions[p + 1] as f64, positions[p + 2] as f64]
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

    /// Dual-BVH pruning when both meshes use compact `TriBvh`s; returns `true`
    /// if `out` was populated with the exact set of overlapping `self` triangles.
    #[inline]
    pub(crate) fn collect_overlapping_tris(
        &self,
        other: &TriMesh,
        margin: f64,
        out: &mut Vec<u32>,
    ) -> bool {
        if self.count == 0 || other.count == 0 {
            return true;
        }
        match (&self.bvh, &other.bvh) {
            (MeshBvh::Compact(a), MeshBvh::Compact(b)) => {
                a.collect_overlapping_small_tris(b, margin, out);
                true
            }
            #[cfg(test)]
            _ => false,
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
            #[cfg(test)]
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
            #[cfg(test)]
            MeshGeom::OwnedF64 { positions, .. } => positions.len() / 3,
            MeshGeom::FlatF32 { vertex_count, .. } => *vertex_count,
        }
    }

    #[inline]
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
    fn tri_count(&self) -> usize { self.count }
    fn tri_verts(&self, t: usize) -> [Vec3; 3] { self.tri(t) }
}
