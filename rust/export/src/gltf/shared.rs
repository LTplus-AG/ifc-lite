// SPDX-License-Identifier: MPL-2.0
//! A shape several products use: finished once, packed once per scale.
//!
//! The geometry caches hold it as meshed. Between there and a placed copy the
//! pipeline joins equal vertices, turns triangles outward and drops collapsed
//! ones. The file must hold the shape after those steps, and copies are
//! compared with that.

use std::sync::{Arc, Mutex, OnceLock};

use ifc_lite_geometry::{calculate_normals, mesh_weld, orient_mesh_outward_verdict, Mesh};

use super::pack::{Packed, Source};
use super::place::{is_copy, Placement, Triangles};

pub(super) struct SharedShape {
    source: Arc<Mesh>,
    finished: OnceLock<Mesh>,
    /// By the bits of the scale.
    packed: Mutex<Vec<(u32, State)>>,
}

enum State {
    Ready(Box<Packed>),
    /// Already in the scene.
    Taken,
    /// Not a mesh the exporter writes; its copies go their own way.
    Refused,
}

impl SharedShape {
    pub(super) fn new(source: Arc<Mesh>) -> Self {
        Self { source, finished: OnceLock::new(), packed: Mutex::default() }
    }

    /// The shape as every copy carries it, in its own coordinates. Whoever
    /// comes first makes it; the source is the same for all, so is the result.
    pub(super) fn mesh(&self) -> &Mesh {
        self.finished.get_or_init(|| finish(&self.source))
    }

    /// Whether `placed` can be drawn as this shape at `at`.
    pub(super) fn fits(&self, placed: Triangles<'_>, at: &Placement) -> bool {
        let mesh = self.mesh();
        let source = Triangles {
            positions: &mesh.positions,
            normals: &mesh.normals,
            indices: &mesh.indices,
            origin: mesh.origin,
        };
        is_copy(source, placed, at)
    }

    /// Pack this scale on first use. Others wait for it rather than pack it again.
    pub(super) fn usable(&self, scale: f32, quantize: bool) -> bool {
        let mut packed = self.packed.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((_, state)) = packed.iter().find(|(bits, _)| *bits == scale.to_bits()) {
            return !matches!(state, State::Refused);
        }
        let state = match self.pack(scale, quantize) {
            Some(shape) => State::Ready(Box::new(shape)),
            None => State::Refused,
        };
        let usable = matches!(state, State::Ready(_));
        packed.push((scale.to_bits(), state));
        usable
    }

    /// The packed shape, for the scene; `None` when it is already there.
    pub(super) fn take(&self, scale: f32) -> Option<Packed> {
        let mut packed = self.packed.lock().unwrap_or_else(|e| e.into_inner());
        let (_, state) = packed.iter_mut().find(|(bits, _)| *bits == scale.to_bits())?;
        if !matches!(state, State::Ready(_)) {
            return None;
        }
        match std::mem::replace(state, State::Taken) {
            State::Ready(shape) => Some(*shape),
            _ => None,
        }
    }

    fn pack(&self, scale: f32, quantize: bool) -> Option<Packed> {
        let mesh = self.mesh();
        let scaled: Vec<f32>;
        let (positions, origin) = if scale == 1.0 {
            (&mesh.positions, mesh.origin)
        } else {
            scaled = mesh.positions.iter().map(|p| p * scale).collect();
            (&scaled, mesh.origin.map(|o| o * scale as f64))
        };
        let (normals, indices) = (&mesh.normals, &mesh.indices);
        Packed::new(Source { positions, normals, indices, uvs: None, origin, zup: true }, quantize)
    }
}

/// The steps between the cache and a placed copy, in the pipeline's order:
/// `router::transforms::place_mesh`, then `presentation_source::submeshes`,
/// then `element_degenerate::clean`.
fn finish(source: &Mesh) -> Mesh {
    let mut mesh = source.clone();
    mesh_weld::weld(&mut mesh, None);
    if orient_mesh_outward_verdict(&mut mesh).flipped {
        calculate_normals(&mut mesh);
    }
    mesh.drop_degenerate_triangles_unless_closed();
    mesh
}

#[cfg(test)]
#[path = "shared_tests.rs"]
mod tests;
