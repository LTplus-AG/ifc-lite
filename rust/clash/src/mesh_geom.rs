// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Zero-clone geometry backing (`MeshGeom`), compact/wide BVH wrapper
//! (`MeshBvh`), and exact two-step `f32` instanced vertex quantization for
//! [`crate::tri_mesh::TriMesh`].

use std::rc::Rc;

use crate::aabb::Aabb;
#[cfg(test)]
use crate::bvh::Bvh;
use crate::bvh::{js_max, js_min};
use crate::tri_bvh::TriBvh;
use crate::vec3::Vec3;

/// Exact two-step `f32` quantization for GPU-instanced occurrences matching
/// `materializeInstances` (`scene-instance-materialization.ts`) followed by
/// `worldFramePositions` (`step.ts:253`). Skips `+ 0` when all three origin
/// components equal `0.0` so `-0.0` is preserved identically.
#[inline]
pub(crate) fn instanced_world_vertex_f32(
    x: f32,
    y: f32,
    z: f32,
    mat3: &[f32; 9],
    origin: &[f64; 3],
    origin_is_zero: bool,
) -> [f32; 3] {
    let xd = x as f64;
    let yd = y as f64;
    let zd = z as f64;
    let lx = (mat3[0] as f64 * xd + mat3[3] as f64 * yd + mat3[6] as f64 * zd) as f32;
    let ly = (mat3[1] as f64 * xd + mat3[4] as f64 * yd + mat3[7] as f64 * zd) as f32;
    let lz = (mat3[2] as f64 * xd + mat3[5] as f64 * yd + mat3[8] as f64 * zd) as f32;
    if origin_is_zero {
        [lx, ly, lz]
    } else {
        [
            ((lx as f64) + origin[0]) as f32,
            ((ly as f64) + origin[1]) as f32,
            ((lz as f64) + origin[2]) as f32,
        ]
    }
}

pub(crate) enum MeshGeom {
    /// Owned `f64` buffers (used by native unit tests with non-`f32` literal coordinates).
    #[cfg(test)]
    OwnedF64 {
        positions: Vec<f64>,
        indices: Vec<u32>,
    },
    /// Zero-clone slice into a shared flat `f32` arena (or per-instance transformed `f32` buffer).
    FlatF32 {
        positions: Rc<Vec<f32>>,
        pos_off: usize,
        vertex_count: usize,
        indices: Rc<Vec<u32>>,
        idx_off: usize,
        clean_indices: Option<Vec<u32>>,
    },
}

pub(crate) enum MeshBvh {
    #[cfg(test)]
    Wide(Bvh),
    Compact(TriBvh),
}

/// Reusable scratch buffers for `TriBvh` construction across meshes on one worker.
#[derive(Default)]
pub(crate) struct TriMeshScratch {
    pub(crate) tri_boxes: Vec<[f32; 6]>,
    pub(crate) bvh_indices: Vec<u32>,
}

#[inline]
pub(crate) fn compute_probe_seed(lo: [f64; 3], hi: [f64; 3], count: usize) -> f64 {
    let mut extent = 0.0f64;
    for a in 0..3 {
        let e = hi[a] - lo[a];
        if e > extent {
            extent = e;
        }
    }
    let mut divisor = 1.0f64;
    let mut cap: usize = 8;
    while cap <= count && divisor < 1048576.0 {
        divisor *= 2.0;
        cap *= 8;
    }
    let seed = extent / divisor;
    if seed > 0.0 && seed < f64::INFINITY { seed } else { 1.0 }
}

/// Sanitize triangle indices; returns `None` when all triangles are already valid
/// (the 99.99% common case — zero allocation).
pub(crate) fn sanitize_indices(src: &[u32], vertex_count: usize) -> (Option<Vec<u32>>, usize) {
    let tri_total = src.len() / 3;
    let all_valid = (0..tri_total).all(|t| {
        let o = t * 3;
        (src[o] as usize) < vertex_count
            && (src[o + 1] as usize) < vertex_count
            && (src[o + 2] as usize) < vertex_count
    });
    if all_valid {
        return (None, tri_total);
    }
    let mut clean: Vec<u32> = Vec::with_capacity(src.len());
    for t in 0..tri_total {
        let o = t * 3;
        if (src[o] as usize) < vertex_count
            && (src[o + 1] as usize) < vertex_count
            && (src[o + 2] as usize) < vertex_count
        {
            clean.extend_from_slice(&[src[o], src[o + 1], src[o + 2]]);
        }
    }
    let count = clean.len() / 3;
    (Some(clean), count)
}

#[cfg(test)]
#[inline]
pub(crate) fn vertex_f64(positions: &[f64], i: u32) -> Vec3 {
    let o = (i as usize) * 3;
    [positions[o], positions[o + 1], positions[o + 2]]
}

#[inline]
pub(crate) fn vertex_f32_slice(positions: &[f32], i: u32) -> [f32; 3] {
    let o = (i as usize) * 3;
    [positions[o], positions[o + 1], positions[o + 2]]
}

#[inline]
pub(crate) fn tri_bounds_from_verts(va: Vec3, vb: Vec3, vc: Vec3) -> Aabb {
    Aabb::new(
        [
            js_min(js_min(va[0], vb[0]), vc[0]),
            js_min(js_min(va[1], vb[1]), vc[1]),
            js_min(js_min(va[2], vb[2]), vc[2]),
        ],
        [
            js_max(js_max(va[0], vb[0]), vc[0]),
            js_max(js_max(va[1], vb[1]), vc[1]),
            js_max(js_max(va[2], vb[2]), vc[2]),
        ],
    )
}

#[inline]
pub(crate) fn tri_bounds_f32(va: [f32; 3], vb: [f32; 3], vc: [f32; 3]) -> [f32; 6] {
    let a = [va[0] as f64, va[1] as f64, va[2] as f64];
    let b = [vb[0] as f64, vb[1] as f64, vb[2] as f64];
    let c = [vc[0] as f64, vc[1] as f64, vc[2] as f64];
    [
        js_min(js_min(a[0], b[0]), c[0]) as f32,
        js_min(js_min(a[1], b[1]), c[1]) as f32,
        js_min(js_min(a[2], b[2]), c[2]) as f32,
        js_max(js_max(a[0], b[0]), c[0]) as f32,
        js_max(js_max(a[1], b[1]), c[1]) as f32,
        js_max(js_max(a[2], b[2]), c[2]) as f32,
    ]
}

/// 10 diagonal slabs (6 face + 4 space diagonals) for O(1) exact separating-slab reject.
pub(crate) struct DopSlabs {
    min: [f64; 10],
    max: [f64; 10],
    valid: bool,
}

impl DopSlabs {
    pub(crate) fn empty() -> Self {
        Self { min: [f64::INFINITY; 10], max: [f64::NEG_INFINITY; 10], valid: false }
    }

    pub(crate) fn from_f32(pos: &[f32]) -> Self {
        let mut dmin = [f64::INFINITY; 10];
        let mut dmax = [f64::NEG_INFINITY; 10];
        if pos.len() < 3 { return Self::empty(); }
        for o in (0..pos.len() - 2).step_by(3) {
            let (x, y, z) = (pos[o] as f64, pos[o + 1] as f64, pos[o + 2] as f64);
            if !x.is_finite() || !y.is_finite() || !z.is_finite() { return Self::empty(); }
            let p = [x + y, x - y, x + z, x - z, y + z, y - z, x + y + z, x + y - z, x - y + z, x - y - z];
            for k in 0..10 {
                if p[k] < dmin[k] { dmin[k] = p[k]; }
                if p[k] > dmax[k] { dmax[k] = p[k]; }
            }
        }
        Self { min: dmin, max: dmax, valid: true }
    }

    #[inline]
    pub(crate) fn separated_from(&self, other: &Self, margin: f64) -> bool {
        if !self.valid || !other.valid || !margin.is_finite() { return false; }
        for k in 0..10 {
            let norm = if k < 6 { 1.414_213_562_373_095_4_f64 } else { 1.732_050_807_568_877_4_f64 };
            let scale = self.min[k].abs().max(self.max[k].abs())
                .max(other.min[k].abs()).max(other.max[k].abs()).max(1.0);
            let pad = margin * norm * (1.0 + 1e-9) + 1e-9 * scale;
            if self.min[k] - other.max[k] > pad || other.min[k] - self.max[k] > pad {
                return true;
            }
        }
        false
    }
}
