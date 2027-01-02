// SPDX-License-Identifier: MPL-2.0
//! Binary buffer chunking and encoding (f32 and `KHR_mesh_quantization`).
//!
//! `Chunker` is the single owner of binary runs, chunk flushing, 4-byte alignment, and
//! index-width selection; accessor assembly in [`super::emit_mesh`] consumes the written
//! ranges it returns.

use crate::error::ExportError;

use super::build::MeshView;
use super::schema::{Buffer, BufferView};

/// The largest buffer glTF can describe: `buffer.byteLength` and every
/// offset into it are 32-bit.
#[cfg(not(test))]
fn buffer_limit() -> u64 {
    u32::MAX as u64
}

// Test seam (#14048): a test lowers the limit for its own thread, so the
// over-4-GiB refusal runs end to end on a model of a few bytes. The cell lives
// in the tests, which then still build against a chunker without the seam.
#[cfg(test)]
fn buffer_limit() -> u64 {
    super::tests::BUFFER_LIMIT.with(std::cell::Cell::get)
}

/// Written binary offsets and bounds returned by [`Chunker::write_mesh_f32`].
pub(super) struct WrittenMeshF32 {
    pub(super) bv: u32,
    pub(super) pos_off: u32,
    pub(super) norm_off: u32,
    pub(super) idx_off: u32,
    pub(super) min: [f32; 3],
    pub(super) max: [f32; 3],
}

/// Written binary offsets, quantized bounds, and dequant frame returned by
/// [`Chunker::write_mesh_quantized`].
pub(super) struct WrittenMeshQuantized {
    pub(super) bv: u32,
    pub(super) pos_off: u32,
    pub(super) norm_off: u32,
    pub(super) idx_off: u32,
    pub(super) qmin: [i16; 3],
    pub(super) qmax: [i16; 3],
    pub(super) center: [f64; 3],
    pub(super) half: [f64; 3],
    pub(super) small_indices: bool,
}

/// Streams geometry into one or more glTF buffers. Each buffer holds three bufferViews
/// (positions | normals | indices, plus optional UVs and embedded images); a buffer is
/// flushed when adding the next mesh would push it over `cap`.
pub(super) struct Chunker<'s> {
    pos: Vec<u8>,
    norm: Vec<u8>,
    idx: Vec<u8>,
    uv: Vec<u8>,
    #[cfg(test)]
    pub(super) img: Vec<u8>,
    #[cfg(not(test))]
    img: Vec<u8>,
    #[cfg(test)]
    pub(super) buffer_views: Vec<BufferView>,
    #[cfg(not(test))]
    buffer_views: Vec<BufferView>,
    buffers: Vec<Buffer>,
    vec3_stride: u32, // 8 quantized SHORT (6 tight + 2 pad), 12 f32
    cap: usize,
    next_buffer: u32,
    sink: Option<&'s mut dyn FnMut(String, Vec<u8>)>,
    /// [`buffer_limit`] when this chunker was made.
    limit: u64,
    /// The largest buffer that passed `limit`, recorded instead of panicking;
    /// [`Chunker::refuse_oversize`] turns it into `TooLarge`.
    oversize: Option<u64>,
}

impl<'s> Chunker<'s> {
    pub(super) fn new(
        vec3_stride: u32,
        cap: usize,
        sink: Option<&'s mut dyn FnMut(String, Vec<u8>)>,
    ) -> Self {
        Self {
            pos: Vec::new(),
            norm: Vec::new(),
            idx: Vec::new(),
            uv: Vec::new(),
            img: Vec::new(),
            buffer_views: Vec::new(),
            buffers: Vec::new(),
            vec3_stride,
            cap,
            next_buffer: 0,
            sink,
            limit: buffer_limit(),
            oversize: None,
        }
    }

    /// Record a buffer of `bytes` if it is past the limit; true when it is.
    fn note_oversize(&mut self, bytes: u64) -> bool {
        if bytes <= self.limit {
            return false;
        }
        self.oversize = Some(self.oversize.map_or(bytes, |seen| seen.max(bytes)));
        true
    }

    /// [`ExportError::TooLarge`] if any buffer passed the glTF 32-bit limit,
    /// carrying the largest BIN size (a lower bound on the GLB container).
    /// Every caller checks this before it packs or serializes (#14048).
    pub(super) fn refuse_oversize(&self) -> Result<(), ExportError> {
        match self.oversize {
            Some(bytes) => Err(ExportError::TooLarge { bytes }),
            None => Ok(()),
        }
    }

    fn bv_base(&self) -> u32 {
        self.buffer_views.len() as u32
    }

    fn maybe_flush(&mut self, next_bytes: usize) {
        let used = self.pos.len() + self.norm.len() + self.idx.len() + self.uv.len();
        if used > 0 && used.saturating_add(next_bytes) > self.cap {
            self.flush();
        }
    }

    pub(super) fn flush(&mut self) {
        if self.pos.is_empty() {
            if self.sink.is_none() && self.next_buffer == 0 {
                self.buffers.push(Buffer { byte_length: 0, uri: None });
                self.next_buffer += 1;
            }
            return;
        }
        let (pl, nl, il, ul) = (self.pos.len(), self.norm.len(), self.idx.len(), self.uv.len());
        // Summed in u64: four runs can pass `usize` on wasm32.
        if self.note_oversize([pl, nl, il, ul].iter().map(|&n| n as u64).sum()) {
            // The export is refused, so drop the runs rather than describe
            // them; a zero-length placeholder keeps one buffer per flush.
            self.pos.clear();
            self.norm.clear();
            self.idx.clear();
            self.uv.clear();
            self.buffers.push(Buffer { byte_length: 0, uri: None });
            self.next_buffer += 1;
            return;
        }
        let total = pl + nl + il + ul;
        let buf = self.next_buffer;
        self.buffer_views.push(BufferView {
            buffer: buf,
            byte_offset: 0,
            byte_length: pl as u32,
            byte_stride: Some(self.vec3_stride),
            target: Some(34962),
        });
        self.buffer_views.push(BufferView {
            buffer: buf,
            byte_offset: pl as u32,
            byte_length: nl as u32,
            byte_stride: Some(self.vec3_stride),
            target: Some(34962),
        });
        self.buffer_views.push(BufferView {
            buffer: buf,
            byte_offset: (pl + nl) as u32,
            byte_length: il as u32,
            byte_stride: None,
            target: Some(34963),
        });
        if ul > 0 {
            self.buffer_views.push(BufferView {
                buffer: buf,
                byte_offset: (pl + nl + il) as u32,
                byte_length: ul as u32,
                byte_stride: Some(8),
                target: Some(34962),
            });
        }
        match self.sink.as_mut() {
            Some(sink) => {
                let mut bin = Vec::with_capacity(total);
                bin.extend_from_slice(&self.pos);
                bin.extend_from_slice(&self.norm);
                bin.extend_from_slice(&self.idx);
                bin.extend_from_slice(&self.uv);
                self.pos.clear();
                self.norm.clear();
                self.idx.clear();
                self.uv.clear();
                let name = format!("buffer{buf}.bin");
                self.buffers.push(Buffer { byte_length: total as u32, uri: Some(name.clone()) });
                sink(name, bin);
            }
            None => {
                debug_assert!(
                    self.next_buffer == 0,
                    "single-buffer GLB path must flush exactly once (cap == usize::MAX)",
                );
                self.buffers.push(Buffer { byte_length: total as u32, uri: None });
            }
        }
        self.next_buffer += 1;
    }

    /// Embed one encoded image in the single GLB buffer after its flushed runs (#7955 J5).
    pub(super) fn embed_image(&mut self, bytes: &[u8]) -> u32 {
        debug_assert!(
            self.sink.is_none() && self.buffers.len() == 1,
            "embedded images need the single GLB buffer",
        );
        let runs = self.pos.len() + self.norm.len() + self.idx.len() + self.uv.len();
        let padding = (4 - (runs + self.img.len()) % 4) % 4;
        self.img.resize(self.img.len() + padding, 0);
        let offset = runs + self.img.len();
        self.img.extend_from_slice(bytes);
        let total = runs + self.img.len();
        // Past the limit the offsets below truncate; the recorded oversize
        // refuses the export before any of them is written out.
        self.note_oversize(runs as u64 + self.img.len() as u64);
        self.buffers[0].byte_length = total as u32;
        self.buffer_views.push(BufferView {
            buffer: 0,
            byte_offset: offset as u32,
            byte_length: bytes.len() as u32,
            byte_stride: None,
            target: None,
        });
        self.buffer_views.len() as u32 - 1
    }

    /// Write `TEXCOORD_0` UVs for the mesh just emitted, returning `(buffer_view, byte_offset)`.
    pub(super) fn write_uvs(&mut self, uvs: &[f32]) -> (u32, u32) {
        let uv_off = self.uv.len() as u32;
        self.uv.extend_from_slice(bytemuck::cast_slice::<f32, u8>(uvs));
        (self.bv_base() + 3, uv_off)
    }

    /// Borrow the five contiguous binary runs for single-buffer GLB packing.
    pub(super) fn runs(&self) -> [&[u8]; 5] {
        [&self.pos, &self.norm, &self.idx, &self.uv, &self.img]
    }

    /// Take the accumulated bufferViews and buffers after the final flush.
    pub(super) fn take_buffers(&mut self) -> (Vec<BufferView>, Vec<Buffer>) {
        (std::mem::take(&mut self.buffer_views), std::mem::take(&mut self.buffers))
    }

    pub(super) fn write_mesh_f32(&mut self, mesh: &MeshView, vertex_offset: [f64; 3]) -> WrittenMeshF32 {
        self.maybe_flush(mesh.positions.len() * 8 + mesh.indices.len() * 4);
        let bv = self.bv_base();
        let pos_off = self.pos.len() as u32;
        let norm_off = self.norm.len() as u32;
        let idx_off = self.idx.len() as u32;
        self.pos.reserve(mesh.positions.len() * 4);
        self.norm.reserve(mesh.normals.len() * 4);
        self.idx.reserve(mesh.indices.len() * 4);

        const BATCH_VERTS: usize = 256;
        let mut min = [f32::INFINITY; 3];
        let mut max = [f32::NEG_INFINITY; 3];
        let mut batch = [0.0f32; BATCH_VERTS * 3];
        let zero_offset = vertex_offset.map(f64::to_bits) == [0u64; 3];
        for verts in mesh.positions.chunks(BATCH_VERTS * 3) {
            let mut n = 0usize;
            for p in verts.chunks_exact(3) {
                for k in 0..3 {
                    let baked = if zero_offset {
                        p[k] + 0.0f32
                    } else {
                        (p[k] as f64 + vertex_offset[k]) as f32
                    };
                    batch[n + k] = baked;
                    if baked < min[k] {
                        min[k] = baked;
                    }
                    if baked > max[k] {
                        max[k] = baked;
                    }
                }
                n += 3;
            }
            self.pos.extend_from_slice(bytemuck::cast_slice::<f32, u8>(&batch[..n]));
        }
        self.norm.extend_from_slice(bytemuck::cast_slice::<f32, u8>(mesh.normals));
        self.idx.extend_from_slice(bytemuck::cast_slice::<u32, u8>(mesh.indices));
        WrittenMeshF32 { bv, pos_off, norm_off, idx_off, min, max }
    }

    pub(super) fn write_mesh_quantized(&mut self, mesh: &MeshView) -> WrittenMeshQuantized {
        const BATCH_VERTS: usize = 256;
        let nverts = (mesh.positions.len() / 3) as u32;
        self.maybe_flush(nverts as usize * 16 + mesh.indices.len() * 4);
        let bv = self.bv_base();
        let (center, half) = local_quantize_frame(mesh.positions);

        self.pos.reserve(nverts as usize * 8);
        let pos_off = self.pos.len() as u32;
        let mut qmin = [i16::MAX; 3];
        let mut qmax = [i16::MIN; 3];
        let mut qbatch = [0i16; BATCH_VERTS * 4];
        for verts in mesh.positions.chunks(BATCH_VERTS * 3) {
            let mut n = 0usize;
            for p in verts.chunks_exact(3) {
                for k in 0..3 {
                    let norm = ((p[k] as f64 - center[k]) / half[k]).clamp(-1.0, 1.0);
                    let q = (norm * 32767.0).round() as i16;
                    qbatch[n + k] = q;
                    qmin[k] = qmin[k].min(q);
                    qmax[k] = qmax[k].max(q);
                }
                n += 4; // 4th lane stays 0 (8-byte stride pad)
            }
            self.pos.extend_from_slice(bytemuck::cast_slice::<i16, u8>(&qbatch[..n]));
        }

        self.norm.reserve(nverts as usize * 8);
        let norm_off = self.norm.len() as u32;
        for norms in mesh.normals.chunks(BATCH_VERTS * 3) {
            let mut n = 0usize;
            for nrm in norms.chunks_exact(3) {
                let mut v = [nrm[0] as f64 * half[0], nrm[1] as f64 * half[1], nrm[2] as f64 * half[2]];
                let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
                if len > 0.0 {
                    v = [v[0] / len, v[1] / len, v[2] / len];
                }
                for (k, c) in v.into_iter().enumerate() {
                    qbatch[n + k] = (c.clamp(-1.0, 1.0) * 32767.0).round() as i16;
                }
                n += 4;
            }
            self.norm.extend_from_slice(bytemuck::cast_slice::<i16, u8>(&qbatch[..n]));
        }

        let small_indices = indices_fit_u16(nverts);
        let idx_off = self.idx.len() as u32;
        self.idx.reserve(mesh.indices.len() * if small_indices { 2 } else { 4 } + 3);
        if small_indices {
            let mut ibatch = [0u16; 1024];
            for chunk in mesh.indices.chunks(ibatch.len()) {
                for (dst, &i) in ibatch.iter_mut().zip(chunk) {
                    *dst = i as u16;
                }
                self.idx.extend_from_slice(bytemuck::cast_slice::<u16, u8>(&ibatch[..chunk.len()]));
            }
        } else {
            self.idx.extend_from_slice(bytemuck::cast_slice::<u32, u8>(mesh.indices));
        }
        while !self.idx.len().is_multiple_of(4) {
            self.idx.push(0);
        }
        WrittenMeshQuantized { bv, pos_off, norm_off, idx_off, qmin, qmax, center, half, small_indices }
    }
}

/// Whether a mesh of `nverts` vertices may use `UNSIGNED_SHORT` (5123) indices.
///
/// glTF 2.0 §3.7.2.1 forbids the component type's maximum value as an index
/// (it is the primitive-restart sentinel), so the largest legal `u16` index is
/// 65534 and the largest `u16` mesh is 65535 vertices. The one predicate for
/// every assembler: the declared `componentType` and the bytes written agree.
pub(super) fn indices_fit_u16(nverts: u32) -> bool {
    nverts <= u16::MAX as u32
}

/// Per-mesh local bbox center + half-extent (degenerate axes guarded to 1.0).
fn local_quantize_frame(positions: &[f32]) -> ([f64; 3], [f64; 3]) {
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for p in positions.chunks_exact(3) {
        for k in 0..3 {
            let v = p[k] as f64;
            lo[k] = lo[k].min(v);
            hi[k] = hi[k].max(v);
        }
    }
    let mut center = [0.0f64; 3];
    let mut half = [1.0f64; 3];
    for k in 0..3 {
        center[k] = (lo[k] + hi[k]) * 0.5;
        let h = (hi[k] - lo[k]) * 0.5;
        if h > 0.0 {
            half[k] = h;
        }
    }
    (center, half)
}
