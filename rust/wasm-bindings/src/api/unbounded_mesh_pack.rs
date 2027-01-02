// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Compact GPU vertex/index/instance packing helpers for
//! [`super::unbounded_mesh`].
//!
//! Flat vertex layout (20 bytes):
//!   - `pos`: `f32x3` (12 B, Y-up relative to tile origin)
//!   - `oct_norm`: `snorm16x2` (4 B, octahedral normal encoding)
//!   - `local_prod_idx`: `u32` (4 B, index into per-tile product table)
//!
//! Prototype vertex layout (16 bytes):
//!   - `pos`: `f32x3` (12 B, canonical Y-up local frame)
//!   - `oct_norm`: `snorm16x2` (4 B)
//!
//! Instance record layout (56 bytes):
//!   - `col0..col2`: 3x `f32x4` (48 B, row-major 3x4 Y-up affine transform relative to tile origin)
//!   - `rgba8`: `u32` (4 B)
//!   - `express_id`: `u32` (4 B, full untagged 32-bit IFC expressId)

const FNV1A64_OFFSET: u64 = 0xcbf29ce484222325;

#[inline] #[cfg_attr(wasm_core_opt_size, optimize(size))]
fn fnv1a64_update(mut h: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x00000100000001B3);
    }
    h
}

pub(super) const FLAT_VERTEX_BYTES: usize = 20;
pub(super) const PROTO_VERTEX_BYTES: usize = 16;
pub(super) const INSTANCE_BYTES: usize = 56;
pub(super) const MAX_PAGE_VERTICES: usize = 65_535;

/// Octahedral normal encoding to `snorm16x2` packed into a `u32` (lo = x, hi = y).
#[inline] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn encode_oct_normal(nx: f32, ny: f32, nz: f32) -> u32 {
    let l1 = nx.abs() + ny.abs() + nz.abs();
    if l1 < 1e-12 || !l1.is_finite() {
        return 0;
    }
    let mut ox = nx / l1;
    let mut oy = ny / l1;
    if nz < 0.0 {
        let tx = (1.0 - oy.abs()) * if ox >= 0.0 { 1.0 } else { -1.0 };
        let ty = (1.0 - ox.abs()) * if oy >= 0.0 { 1.0 } else { -1.0 };
        ox = tx;
        oy = ty;
    }
    let sx = (ox.clamp(-1.0, 1.0) * 32767.0).round() as i16 as u16;
    let sy = (oy.clamp(-1.0, 1.0) * 32767.0).round() as i16 as u16;
    u32::from(sx) | (u32::from(sy) << 16)
}

#[inline] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn pack_rgba8(c: [f32; 4]) -> u32 {
    let r = (c[0].clamp(0.0, 1.0) * 255.0).round() as u32;
    let g = (c[1].clamp(0.0, 1.0) * 255.0).round() as u32;
    let b = (c[2].clamp(0.0, 1.0) * 255.0).round() as u32;
    let a = (c[3].clamp(0.0, 1.0) * 255.0).round() as u32;
    r | (g << 8) | (b << 16) | (a << 24)
}

/// Convert IFC Z-up `(x, y, z)` to WebGL/WebGPU Y-up `(x, z, -y)` (proper +90° X rotation).
#[inline] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn zup_to_yup(x: f64, y: f64, z: f64) -> [f64; 3] {
    [x, z, -y]
}

/// Conjugate a row-major 4x4 IFC Z-up affine matrix `M` into Y-up: `S * M * S^-1`
/// where `S(x, y, z) = (x, z, -y)` and `S^-1(x, y, z) = (x, -z, y)`, folding
/// `src_origin_zup` (`M * (p + origin) = M_lin * p + (M_lin * origin + t_M)`) in
/// `f64` so mapped sources with large national-grid `origin` retain full precision,
/// then subtracting `rtc_zup` before rotation and `tile_origin_yup` after rotation.
#[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn zup_world_to_yup_tile_rows(
    m: &[f64; 16],
    src_origin_zup: [f64; 3],
    rtc_zup: [f64; 3],
    tile_origin_yup: [f64; 3],
) -> [f32; 12] {
    let tx = m[0] * src_origin_zup[0] + m[1] * src_origin_zup[1] + m[2] * src_origin_zup[2] + m[3] - rtc_zup[0];
    let ty = m[4] * src_origin_zup[0] + m[5] * src_origin_zup[1] + m[6] * src_origin_zup[2] + m[7] - rtc_zup[1];
    let tz = m[8] * src_origin_zup[0] + m[9] * src_origin_zup[1] + m[10] * src_origin_zup[2] + m[11] - rtc_zup[2];
    // S(x,y,z) = (x, z, -y); S^-1(vx,vy,vz) = (vx, -vz, vy)
    // Row 0 (X_y =  X_z): [ m00,  m02, -m01,  tx - ox]
    // Row 1 (Y_y =  Z_z): [ m20,  m22, -m21,  tz - oy]
    // Row 2 (Z_y = -Y_z): [-m10, -m12,  m11, -ty - oz]
    [
        m[0] as f32, m[2] as f32, (-m[1]) as f32, (tx - tile_origin_yup[0]) as f32,
        m[8] as f32, m[10] as f32, (-m[9]) as f32, (tz - tile_origin_yup[1]) as f32,
        (-m[4]) as f32, (-m[6]) as f32, m[5] as f32, (-ty - tile_origin_yup[2]) as f32,
    ]
}

#[derive(Default)]
pub(super) struct Bounds3 {
    pub min: [f64; 3],
    pub max: [f64; 3],
    pub valid: bool,
}

impl Bounds3 {
    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub fn empty() -> Self {
        Self { min: [f64::INFINITY; 3], max: [f64::NEG_INFINITY; 3], valid: false }
    }

    #[inline] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub fn expand(&mut self, x: f64, y: f64, z: f64) {
        if !(x.is_finite() && y.is_finite() && z.is_finite()) { return; }
        self.valid = true;
        if x < self.min[0] { self.min[0] = x; }
        if y < self.min[1] { self.min[1] = y; }
        if z < self.min[2] { self.min[2] = z; }
        if x > self.max[0] { self.max[0] = x; }
        if y > self.max[1] { self.max[1] = y; }
        if z > self.max[2] { self.max[2] = z; }
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub fn expand_transformed_box(&mut self, rows: &[f32; 12], tile_org: [f64; 3], lmin: [f32; 3], lmax: [f32; 3]) {
        for &x in &[lmin[0], lmax[0]] {
            for &y in &[lmin[1], lmax[1]] {
                for &z in &[lmin[2], lmax[2]] {
                    let wx = f64::from(rows[0] * x + rows[1] * y + rows[2] * z + rows[3]) + tile_org[0];
                    let wy = f64::from(rows[4] * x + rows[5] * y + rows[6] * z + rows[7]) + tile_org[1];
                    let wz = f64::from(rows[8] * x + rows[9] * y + rows[10] * z + rows[11]) + tile_org[2];
                    self.expand(wx, wy, wz);
                }
            }
        }
    }
}

pub(super) struct PackedPage {
    pub vertices: Vec<u8>,
    pub indices: Vec<u16>,
    pub vertex_count: usize,
}

impl PackedPage {
    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub fn new() -> Self {
        Self { vertices: Vec::new(), indices: Vec::new(), vertex_count: 0 }
    }
}

/// Append a Z-up mesh into `<= 65,535`-vertex `u16`-indexed pages (20 B/vertex).
/// Returns the number of valid triangles actually emitted into `pages`.
#[allow(clippy::too_many_arguments)]
#[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn append_flat_mesh_paged(
    positions: &[f32],
    normals: &[f32],
    indices: &[u32],
    mesh_origin_zup: [f64; 3],
    local_prod_idx: u32,
    tile_origin_yup: [f64; 3],
    pages: &mut Vec<PackedPage>,
    bounds: &mut Bounds3,
) -> u32 {
    let vcount = positions.len() / 3;
    if vcount == 0 || indices.len() < 3 { return 0; }
    let has_normals = normals.len() >= vcount * 3;
    let mut emitted: u32 = 0;

    // Fast path: whole mesh fits inside the active page.
    if vcount <= MAX_PAGE_VERTICES {
        let has_valid = indices
            .chunks_exact(3)
            .any(|t| (t[0] as usize) < vcount && (t[1] as usize) < vcount && (t[2] as usize) < vcount);
        if !has_valid { return 0; }
        let need_new = pages.last().is_none_or(|p| p.vertex_count + vcount > MAX_PAGE_VERTICES);
        if need_new { pages.push(PackedPage::new()); }
        let page = pages.last_mut().unwrap();
        let base = page.vertex_count as u16;
        page.vertices.reserve(vcount * FLAT_VERTEX_BYTES);
        for v in 0..vcount {
            let [yx, yy, yz] = zup_to_yup(
                f64::from(positions[v * 3]) + mesh_origin_zup[0],
                f64::from(positions[v * 3 + 1]) + mesh_origin_zup[1],
                f64::from(positions[v * 3 + 2]) + mesh_origin_zup[2],
            );
            bounds.expand(yx, yy, yz);
            let lx = (yx - tile_origin_yup[0]) as f32;
            let ly = (yy - tile_origin_yup[1]) as f32;
            let lz = (yz - tile_origin_yup[2]) as f32;
            let oct = if has_normals {
                encode_oct_normal(normals[v * 3], normals[v * 3 + 2], -normals[v * 3 + 1])
            } else {
                encode_oct_normal(0.0, 1.0, 0.0)
            };
            page.vertices.extend_from_slice(&lx.to_le_bytes());
            page.vertices.extend_from_slice(&ly.to_le_bytes());
            page.vertices.extend_from_slice(&lz.to_le_bytes());
            page.vertices.extend_from_slice(&oct.to_le_bytes());
            page.vertices.extend_from_slice(&local_prod_idx.to_le_bytes());
        }
        page.vertex_count += vcount;
        page.indices.reserve(indices.len());
        for tri in indices.chunks_exact(3) {
            let (a, b, c) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
            if a < vcount && b < vcount && c < vcount {
                page.indices.push(base + a as u16);
                page.indices.push(base + b as u16);
                page.indices.push(base + c as u16);
                emitted = emitted.saturating_add(1);
            }
        }
        return emitted;
    }

    // Oversized mesh (>65k vertices): split triangle-by-triangle across pages.
    for tri in indices.chunks_exact(3) {
        if tri.iter().any(|&idx| (idx as usize) >= vcount) { continue; }
        let need_new = pages.last().is_none_or(|p| p.vertex_count + 3 > MAX_PAGE_VERTICES);
        if need_new { pages.push(PackedPage::new()); }
        let page = pages.last_mut().unwrap();
        let base = page.vertex_count as u16;
        for (k, &idx) in tri.iter().enumerate() {
            let v = idx as usize;
            let [yx, yy, yz] = zup_to_yup(
                f64::from(positions[v * 3]) + mesh_origin_zup[0],
                f64::from(positions[v * 3 + 1]) + mesh_origin_zup[1],
                f64::from(positions[v * 3 + 2]) + mesh_origin_zup[2],
            );
            bounds.expand(yx, yy, yz);
            let lx = (yx - tile_origin_yup[0]) as f32;
            let ly = (yy - tile_origin_yup[1]) as f32;
            let lz = (yz - tile_origin_yup[2]) as f32;
            let oct = if has_normals {
                encode_oct_normal(normals[v * 3], normals[v * 3 + 2], -normals[v * 3 + 1])
            } else {
                encode_oct_normal(0.0, 1.0, 0.0)
            };
            page.vertices.extend_from_slice(&lx.to_le_bytes());
            page.vertices.extend_from_slice(&ly.to_le_bytes());
            page.vertices.extend_from_slice(&lz.to_le_bytes());
            page.vertices.extend_from_slice(&oct.to_le_bytes());
            page.vertices.extend_from_slice(&local_prod_idx.to_le_bytes());
            page.indices.push(base + k as u16);
        }
        page.vertex_count += 3;
        emitted = emitted.saturating_add(1);
    }
    emitted
}

pub(super) struct FlatTileBuffers {
    pub opaque_pages: Vec<PackedPage>,
    pub trans_pages: Vec<PackedPage>,
    pub product_ids: Vec<u32>,
    pub product_colors: Vec<u32>,
    pub flat_triangles: u32,
    slot_map: rustc_hash::FxHashMap<(u32, u32), u32>,
}

impl FlatTileBuffers {
    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub fn new() -> Self {
        Self {
            opaque_pages: Vec::new(),
            trans_pages: Vec::new(),
            product_ids: Vec::new(),
            product_colors: Vec::new(),
            flat_triangles: 0,
            slot_map: rustc_hash::FxHashMap::default(),
        }
    }

    #[allow(clippy::too_many_arguments)]
    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub fn append_mesh(
        &mut self,
        express_id: u32,
        color: [f32; 4],
        positions: &[f32],
        normals: &[f32],
        indices: &[u32],
        origin: [f64; 3],
        tile_origin_yup: [f64; 3],
        bounds: &mut Bounds3,
    ) -> u32 {
        if positions.is_empty() || indices.is_empty() { return 0; }
        let rgba8 = pack_rgba8(color);
        let key = (express_id, rgba8);
        let existing = self.slot_map.get(&key).copied();
        let prod_slot = existing.unwrap_or(self.product_ids.len() as u32);
        let target_pages = if color[3] >= 0.99 { &mut self.opaque_pages } else { &mut self.trans_pages };
        let emitted = append_flat_mesh_paged(
            positions, normals, indices, origin, prod_slot, tile_origin_yup, target_pages, bounds,
        );
        if emitted > 0 {
            if existing.is_none() {
                self.slot_map.insert(key, prod_slot);
                self.product_ids.push(express_id);
                self.product_colors.push(rgba8);
            }
            self.flat_triangles = self.flat_triangles.saturating_add(emitted);
        }
        emitted
    }
}

pub(super) struct PackedPrototype {
    pub rep_map_id: u32,
    pub content_hash_lo: u32,
    pub content_hash_hi: u32,
    pub vertices: Vec<u8>,
    pub indices: Vec<u32>,
    pub local_min: [f32; 3],
    pub local_max: [f32; 3],
}

/// Pack a canonical local-space Z-up `Mesh` into a 16 B/vert Y-up prototype with
/// an exact emitted-byte content hash for cross-tile deduplication.
#[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn pack_canonical_prototype(
    rep_map_id: u32,
    positions: &[f32],
    normals: &[f32],
    indices: &[u32],
) -> PackedPrototype {
    let vcount = positions.len() / 3;
    let has_normals = normals.len() >= vcount * 3;
    let mut vertices = Vec::with_capacity(vcount * PROTO_VERTEX_BYTES);
    let mut lmin = [f32::INFINITY; 3];
    let mut lmax = [f32::NEG_INFINITY; 3];
    let mut has_finite = false;

    for v in 0..vcount {
        // Canonicalize -0.0 to +0.0 before emitting and hashing so identical
        // coordinates never split hashes while every distinct emitted vertex
        // (even sub-0.1 mm) produces a distinct hash.
        let canon = |c: f32| if c == 0.0 { 0.0f32 } else { c };
        let px = canon(positions[v * 3]);
        let py = canon(positions[v * 3 + 2]);
        let pz = canon(-positions[v * 3 + 1]);
        if px.is_finite() && py.is_finite() && pz.is_finite() {
            has_finite = true;
            if px < lmin[0] { lmin[0] = px; }
            if py < lmin[1] { lmin[1] = py; }
            if pz < lmin[2] { lmin[2] = pz; }
            if px > lmax[0] { lmax[0] = px; }
            if py > lmax[1] { lmax[1] = py; }
            if pz > lmax[2] { lmax[2] = pz; }
        }
        let oct = if has_normals {
            encode_oct_normal(normals[v * 3], normals[v * 3 + 2], -normals[v * 3 + 1])
        } else {
            encode_oct_normal(0.0, 1.0, 0.0)
        };
        vertices.extend_from_slice(&px.to_le_bytes());
        vertices.extend_from_slice(&py.to_le_bytes());
        vertices.extend_from_slice(&pz.to_le_bytes());
        vertices.extend_from_slice(&oct.to_le_bytes());
    }
    let mut h = fnv1a64_update(FNV1A64_OFFSET, &(vertices.len() as u64).to_le_bytes());
    h = fnv1a64_update(h, &vertices);
    h = fnv1a64_update(h, &(indices.len() as u64).to_le_bytes());
    for &idx in indices {
        h = fnv1a64_update(h, &idx.to_le_bytes());
    }
    PackedPrototype {
        rep_map_id,
        content_hash_lo: h as u32,
        content_hash_hi: (h >> 32) as u32,
        vertices,
        indices: indices.to_vec(),
        local_min: if has_finite { lmin } else { [0.0; 3] },
        local_max: if has_finite { lmax } else { [0.0; 3] },
    }
}

#[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn append_instance_record(buf: &mut Vec<u8>, rows: &[f32; 12], rgba8: u32, express_id: u32) {
    buf.reserve(INSTANCE_BYTES);
    for &f in rows {
        buf.extend_from_slice(&f.to_le_bytes());
    }
    buf.extend_from_slice(&rgba8.to_le_bytes());
    buf.extend_from_slice(&express_id.to_le_bytes());
}
