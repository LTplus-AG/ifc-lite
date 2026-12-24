// SPDX-License-Identifier: MPL-2.0
//! One finished shape as the bytes the file will carry.
//!
//! A shape is packed once, on the thread that finished it, and its mesh can go
//! right after. Positions are stored relative to the shape's OWN origin (f64),
//! so a shape modelled far from zero keeps its precision and one shape can be
//! placed many times. Indices are 16-bit; a shape above 65,535 vertices becomes
//! several primitives.

use ifc_lite_geometry::math::frame::zup_to_yup;

use super::index16::{for_each_part, Part};
use super::material::Dequant;
use super::view::geometry_ok;

/// Origins that a shape gets from its box lie on this grid (1/8 m): exact in
/// f64, and a node translation prints as a few digits instead of seventeen.
const GRID: f64 = 8.0;

pub(super) fn on_grid(v: [f64; 3]) -> [f64; 3] {
    // Past 2^50 a multiple of 1/8 may not exist; such a value stays as it is.
    v.map(|c| if c.abs() < 1e15 { (c * GRID).round() / GRID } else { c })
}

/// The mesh to pack. `zup`: IFC axes, turned to glTF's Y-up on the way.
#[derive(Clone, Copy)]
pub(super) struct Source<'a> {
    pub(super) positions: &'a [f32],
    pub(super) normals: &'a [f32],
    pub(super) indices: &'a [u32],
    pub(super) uvs: Option<&'a [f32]>,
    pub(super) origin: [f64; 3],
    pub(super) zup: bool,
}

/// One primitive: its vertices (positions, then normals) and its indices.
pub(super) struct PackedPart {
    pub(super) vertices: u32,
    pub(super) indices: u32,
    pub(super) min: [f32; 3],
    pub(super) max: [f32; 3],
}

pub(super) struct Packed {
    /// Per part: positions, then normals. `stride` bytes per entry.
    pub(super) vertex: Vec<u8>,
    pub(super) index: Vec<u8>,
    /// Per part, two per vertex; empty without texture coordinates.
    pub(super) uv: Vec<f32>,
    pub(super) parts: Vec<PackedPart>,
    /// Y-up, f64: `position in the baked frame = origin + stored position`.
    pub(super) origin: [f64; 3],
    /// Box of the shape around `origin`.
    pub(super) min: [f64; 3],
    pub(super) max: [f64; 3],
    /// `KHR_mesh_quantization`: `position = center + half * stored`.
    pub(super) dequant: Option<Dequant>,
}

/// Bytes per position and per normal.
pub(super) fn stride(quantized: bool) -> u32 {
    if quantized { 8 } else { 12 }
}

impl Packed {
    /// `None` for a mesh the exporters do not write (see [`geometry_ok`]).
    pub(super) fn new(mesh: Source<'_>, quantize: bool) -> Option<Self> {
        if !geometry_ok(mesh.positions, mesh.normals, mesh.indices) {
            return None;
        }
        let axes = |v: [f64; 3]| if mesh.zup { zup_to_yup(v) } else { v };
        let origin = axes(mesh.origin);
        let (lo, hi) = bounds(mesh.positions, axes);
        let (own, shift) = own_origin(origin, lo, hi);
        let (min, max) = (add(lo, shift), add(hi, shift));
        let vertex_count = mesh.positions.len() / 3;
        let mut out = Self {
            vertex: Vec::with_capacity(vertex_count * 2 * stride(quantize) as usize),
            index: Vec::with_capacity(mesh.indices.len() * 2),
            uv: Vec::new(),
            parts: Vec::with_capacity(1),
            origin: own,
            min,
            max,
            dequant: quantize.then(|| dequant_frame(min, max)),
        };
        // A pair of the wrong length leaves `uv` empty, and the caller refuses it.
        let uvs = mesh.uvs.filter(|uvs| uvs.len() == vertex_count * 2);
        let place = |v: usize| add(axes(vec3(mesh.positions, v)), shift);
        let normal = |v: usize| axes(vec3(mesh.normals, v));
        for_each_part(vertex_count, mesh.indices, |part| {
            out.push_part(&part, vertex_count, place, normal);
            if let Some(uvs) = uvs {
                match part.vertices {
                    None => out.uv.extend_from_slice(uvs),
                    Some(list) => out.uv.extend(list.iter().flat_map(|&v| {
                        let at = v as usize * 2;
                        [uvs[at], uvs[at + 1]]
                    })),
                }
            }
        });
        // Splitting can leave spare room; the bytes wait until the end of the export.
        out.vertex.shrink_to_fit();
        out.index.shrink_to_fit();
        Some(out)
    }

    fn push_part(
        &mut self,
        part: &Part<'_>,
        vertex_count: usize,
        place: impl Fn(usize) -> [f64; 3],
        normal: impl Fn(usize) -> [f64; 3],
    ) {
        let count = part.vertices.map_or(vertex_count, <[u32]>::len);
        let nth = |i: usize| part.vertices.map_or(i, |list| list[i] as usize);
        let (mut min, mut max) = ([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]);
        let mut grow = |v: [f32; 3]| {
            for k in 0..3 {
                min[k] = min[k].min(v[k]);
                max[k] = max[k].max(v[k]);
            }
        };
        match self.dequant {
            None => {
                for i in 0..count {
                    let p = place(nth(i)).map(|c| c as f32);
                    grow(p);
                    self.vertex.extend_from_slice(bytemuck::cast_slice(&p));
                }
                for i in 0..count {
                    let n = normal(nth(i)).map(|c| c as f32);
                    self.vertex.extend_from_slice(bytemuck::cast_slice(&n));
                }
            }
            Some((center, half)) => {
                for i in 0..count {
                    let p = place(nth(i));
                    let q = short4(std::array::from_fn(|k| (p[k] - center[k]) / half[k]));
                    grow([q[0] as f32, q[1] as f32, q[2] as f32]);
                    self.vertex.extend_from_slice(bytemuck::cast_slice(&q));
                }
                for i in 0..count {
                    // The reader divides by the scale, so multiply by it here.
                    let n = normal(nth(i));
                    let v: [f64; 3] = std::array::from_fn(|k| n[k] * half[k]);
                    let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
                    let unit = if len > 0.0 { v.map(|c| c / len) } else { v };
                    self.vertex.extend_from_slice(bytemuck::cast_slice(&short4(unit)));
                }
            }
        }
        self.index.extend_from_slice(bytemuck::cast_slice(part.indices));
        self.parts.push(PackedPart {
            vertices: count as u32,
            indices: part.indices.len() as u32,
            min,
            max,
        });
    }

    pub(super) fn vertices(&self) -> usize {
        self.parts.iter().map(|p| p.vertices as usize).sum()
    }

    pub(super) fn triangles(&self) -> usize {
        self.parts.iter().map(|p| p.indices as usize / 3).sum()
    }

    /// Equal for shapes with the same stored bytes, wherever they stand.
    /// Hashes run by run, so a small shape needs no heap state.
    pub(super) fn content_key(&self) -> u128 {
        use ifc_lite_core::hash::content_key;
        let mut key = 0u128;
        let mut mix = |value: u128| {
            let mut pair = [0u8; 32];
            pair[..16].copy_from_slice(&key.to_le_bytes());
            pair[16..].copy_from_slice(&value.to_le_bytes());
            key = content_key(&pair);
        };
        mix(content_key(&self.vertex));
        mix(content_key(&self.index));
        if let Some((center, half)) = self.dequant {
            center.iter().chain(&half).for_each(|v| mix(v.to_bits() as u128));
        }
        for p in &self.parts {
            mix((p.vertices as u128) << 32 | p.indices as u128);
        }
        key
    }
}

fn vec3(values: &[f32], at: usize) -> [f64; 3] {
    std::array::from_fn(|k| values[at * 3 + k] as f64)
}

fn add(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|k| a[k] + b[k])
}

/// A normalized SHORT triple with the padding glTF's 4-byte alignment needs.
fn short4(v: [f64; 3]) -> [i16; 4] {
    let q = |c: f64| (c.clamp(-1.0, 1.0) * 32767.0).round() as i16;
    [q(v[0]), q(v[1]), q(v[2]), 0]
}

fn bounds(positions: &[f32], axes: impl Fn([f64; 3]) -> [f64; 3]) -> ([f64; 3], [f64; 3]) {
    let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for v in 0..positions.len() / 3 {
        let p = vec3(positions, v);
        for k in 0..3 {
            lo[k] = lo[k].min(p[k]);
            hi[k] = hi[k].max(p[k]);
        }
    }
    let (a, b) = (axes(lo), axes(hi));
    // The turn swaps an axis' sign, and with it the two ends.
    (std::array::from_fn(|k| a[k].min(b[k])), std::array::from_fn(|k| a[k].max(b[k])))
}

/// The shape's own origin, and what to add to its positions to be relative to it.
///
/// A shape already near its origin keeps it, and its positions stay bit for bit.
/// One far from it (native meshes come with origin zero and positions in the
/// building's frame) moves by whole grid steps to its centre. The step depends
/// on the positions alone, so equal meshes stay equal wherever they stand.
fn own_origin(origin: [f64; 3], lo: [f64; 3], hi: [f64; 3]) -> ([f64; 3], [f64; 3]) {
    let size = (0..3).map(|k| hi[k] - lo[k]).fold(0.0, f64::max);
    let mid: [f64; 3] = std::array::from_fn(|k| lo[k] * 0.5 + hi[k] * 0.5);
    let near = (0..3).all(|k| mid[k].abs() <= size);
    if near || !mid.iter().chain(&origin).all(|c| c.is_finite()) {
        return (origin, [0.0; 3]);
    }
    let step = on_grid(mid);
    (add(origin, step), step.map(|c| -c))
}

/// Box centre and half extent; an axis without extent gets 1.
fn dequant_frame(min: [f64; 3], max: [f64; 3]) -> Dequant {
    let center = std::array::from_fn(|k| (min[k] + max[k]) * 0.5);
    let half = std::array::from_fn(|k| {
        let h = (max[k] - min[k]) * 0.5;
        if h > 0.0 { h } else { 1.0 }
    });
    (center, half)
}

#[cfg(test)]
#[path = "pack_tests.rs"]
mod tests;
