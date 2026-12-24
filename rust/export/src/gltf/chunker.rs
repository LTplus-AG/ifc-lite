// SPDX-License-Identifier: MPL-2.0
//! Buffers of the multi-buffer glTF: chunking and encoding (f32 and `KHR_mesh_quantization`).
//!
//! `Chunker` is the single owner of binary runs, chunk flushing, 4-byte alignment, and
//! index-width selection; accessor assembly in [`super::emit_mesh`] consumes the written
//! ranges it returns.

use crate::error::ExportError;

use super::schema::{Buffer, BufferView};
use super::view::MeshView;

/// The largest buffer glTF can describe: `buffer.byteLength` and every
/// offset into it are 32-bit.
#[cfg(not(test))]
pub(super) fn buffer_limit() -> u64 {
    u32::MAX as u64
}

// Test seam (#14048): a test lowers the limit for its own thread, so the
// over-4-GiB refusal runs end to end on a model of a few bytes. The cell lives
// in the tests, which then still build against a chunker without the seam.
#[cfg(test)]
pub(super) fn buffer_limit() -> u64 {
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

/// Streams geometry into the external buffers of a multi-buffer glTF. Each buffer holds
/// three bufferViews (positions | normals | indices) and goes to `sink` when adding the
/// next mesh would push it over `cap`.
pub(super) struct Chunker<'s> {
    pos: Vec<u8>,
    norm: Vec<u8>,
    idx: Vec<u8>,
    buffer_views: Vec<BufferView>,
    buffers: Vec<Buffer>,
    vec3_stride: u32, // 8 quantized SHORT (6 tight + 2 pad), 12 f32
    cap: usize,
    next_buffer: u32,
    sink: &'s mut dyn FnMut(String, Vec<u8>),
    /// [`buffer_limit`] when this chunker was made.
    limit: u64,
    /// The largest buffer that passed `limit`, recorded instead of panicking;
    /// [`Chunker::refuse_oversize`] turns it into `TooLarge`.
    oversize: Option<u64>,
}

impl<'s> Chunker<'s> {
    pub(super) fn new(vec3_stride: u32, cap: usize, sink: &'s mut dyn FnMut(String, Vec<u8>)) -> Self {
        Self {
            pos: Vec::new(),
            norm: Vec::new(),
            idx: Vec::new(),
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
    /// carrying the largest buffer's size. The caller checks this before it
    /// serializes (#14048).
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
        let used = self.pos.len() + self.norm.len() + self.idx.len();
        if used > 0 && used.saturating_add(next_bytes) > self.cap {
            self.flush();
        }
    }

    pub(super) fn flush(&mut self) {
        if self.pos.is_empty() {
            return;
        }
        let (pl, nl, il) = (self.pos.len(), self.norm.len(), self.idx.len());
        // Summed in u64: three runs can pass `usize` on wasm32.
        if self.note_oversize([pl, nl, il].iter().map(|&n| n as u64).sum()) {
            // The export is refused, so drop the runs rather than describe
            // them; a zero-length placeholder keeps one buffer per flush.
            self.pos.clear();
            self.norm.clear();
            self.idx.clear();
            self.buffers.push(Buffer { byte_length: 0, uri: None });
            self.next_buffer += 1;
            return;
        }
        let total = pl + nl + il;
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
        let mut bin = Vec::with_capacity(total);
        bin.extend_from_slice(&self.pos);
        bin.extend_from_slice(&self.norm);
        bin.extend_from_slice(&self.idx);
        self.pos.clear();
        self.norm.clear();
        self.idx.clear();
        let name = format!("buffer{buf}.bin");
        self.buffers.push(Buffer { byte_length: total as u32, uri: Some(name.clone()) });
        (self.sink)(name, bin);
        self.next_buffer += 1;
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

        let mut min = [f32::INFINITY; 3];
        let mut max = [f32::NEG_INFINITY; 3];
        for p in mesh.positions.chunks_exact(3) {
            let mut vbuf = [0u8; 12];
            for k in 0..3 {
                let baked = (p[k] as f64 + vertex_offset[k]) as f32;
                vbuf[k * 4..k * 4 + 4].copy_from_slice(&baked.to_le_bytes());
                if baked < min[k] {
                    min[k] = baked;
                }
                if baked > max[k] {
                    max[k] = baked;
                }
            }
            self.pos.extend_from_slice(&vbuf);
        }
        self.norm.extend_from_slice(bytemuck::cast_slice::<f32, u8>(mesh.normals));
        self.idx.extend_from_slice(bytemuck::cast_slice::<u32, u8>(mesh.indices));
        WrittenMeshF32 { bv, pos_off, norm_off, idx_off, min, max }
    }

    pub(super) fn write_mesh_quantized(&mut self, mesh: &MeshView) -> WrittenMeshQuantized {
        let nverts = (mesh.positions.len() / 3) as u32;
        self.maybe_flush(nverts as usize * 16 + mesh.indices.len() * 4);
        let bv = self.bv_base();
        let (center, half) = local_quantize_frame(mesh.positions);

        self.pos.reserve(nverts as usize * 8);
        let pos_off = self.pos.len() as u32;
        let mut qmin = [i16::MAX; 3];
        let mut qmax = [i16::MIN; 3];
        for p in mesh.positions.chunks_exact(3) {
            let mut vbuf = [0u8; 8];
            for k in 0..3 {
                let n = ((p[k] as f64 - center[k]) / half[k]).clamp(-1.0, 1.0);
                let q = (n * 32767.0).round() as i16;
                vbuf[k * 2..k * 2 + 2].copy_from_slice(&q.to_le_bytes());
                qmin[k] = qmin[k].min(q);
                qmax[k] = qmax[k].max(q);
            }
            self.pos.extend_from_slice(&vbuf);
        }

        self.norm.reserve(nverts as usize * 8);
        let norm_off = self.norm.len() as u32;
        for nrm in mesh.normals.chunks_exact(3) {
            let mut v = [nrm[0] as f64 * half[0], nrm[1] as f64 * half[1], nrm[2] as f64 * half[2]];
            let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
            if len > 0.0 {
                v = [v[0] / len, v[1] / len, v[2] / len];
            }
            let mut vbuf = [0u8; 8];
            for (k, c) in v.into_iter().enumerate() {
                let q = (c.clamp(-1.0, 1.0) * 32767.0).round() as i16;
                vbuf[k * 2..k * 2 + 2].copy_from_slice(&q.to_le_bytes());
            }
            self.norm.extend_from_slice(&vbuf);
        }

        let small_indices = indices_fit_u16(nverts);
        let idx_off = self.idx.len() as u32;
        self.idx.reserve(mesh.indices.len() * if small_indices { 2 } else { 4 } + 3);
        if small_indices {
            for &i in mesh.indices {
                self.idx.extend_from_slice(&(i as u16).to_le_bytes());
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
