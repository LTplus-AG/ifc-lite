// SPDX-License-Identifier: MPL-2.0
//! A shape several products use: finished once, packed once.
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
    /// `None` inside: finishing changed nothing, the source is the shape. Most
    /// shapes are like that, and a model of unique ones must not keep two.
    finished: OnceLock<Option<Mesh>>,
    packed: PackOnce,
}

/// Packed by the first thread that needs it, handed to the scene once.
#[derive(Default)]
pub(super) struct PackOnce(Mutex<State>);

#[derive(Default)]
enum State {
    #[default]
    New,
    Ready(Box<Packed>),
    /// Already in the scene.
    Taken,
    /// Not a mesh the exporter writes; its copies go their own way.
    Refused,
}

impl SharedShape {
    pub(super) fn new(source: Arc<Mesh>) -> Self {
        Self { source, finished: OnceLock::new(), packed: PackOnce::default() }
    }

    /// The shape as every copy carries it, in its own coordinates. Whoever
    /// comes first makes it; the source is the same for all, so is the result.
    pub(super) fn mesh(&self) -> &Mesh {
        self.finished.get_or_init(|| finish(&self.source)).as_ref().unwrap_or(&self.source)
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

    pub(super) fn usable(&self, quantize: bool) -> bool {
        self.packed.usable(|| {
            let Mesh { positions, normals, indices, origin, .. } = self.mesh();
            Packed::new(Source { positions, normals, indices, uvs: None, origin: *origin, zup: true }, quantize)
        })
    }

    pub(super) fn take(&self) -> Option<Packed> {
        self.packed.take()
    }
}

impl PackOnce {
    /// Whether the shape can be written; `pack` runs on first use only. Others
    /// wait for it rather than pack it again.
    pub(super) fn usable(&self, pack: impl FnOnce() -> Option<Packed>) -> bool {
        let mut packed = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if matches!(*packed, State::New) {
            *packed = pack().map_or(State::Refused, |p| State::Ready(Box::new(p)));
        }
        !matches!(*packed, State::Refused)
    }

    /// The packed shape, for the scene; `None` when it is already there.
    pub(super) fn take(&self) -> Option<Packed> {
        let mut packed = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if !matches!(*packed, State::Ready(_)) {
            return None;
        }
        match std::mem::replace(&mut *packed, State::Taken) {
            State::Ready(shape) => Some(*shape),
            _ => None,
        }
    }
}

/// The steps between the cache and a placed copy, in the pipeline's order:
/// `router::transforms::place_mesh`, then `presentation_source::submeshes`,
/// then `element_degenerate::clean`.
fn finish(source: &Mesh) -> Option<Mesh> {
    let mut mesh = source.clone();
    mesh_weld::weld(&mut mesh, None);
    if orient_mesh_outward_verdict(&mut mesh).flipped {
        calculate_normals(&mut mesh);
    }
    mesh.drop_degenerate_triangles_unless_closed();
    let same = mesh.indices == source.indices && mesh.positions == source.positions && mesh.normals == source.normals;
    (!same).then_some(mesh)
}

#[cfg(test)]
#[path = "shared_tests.rs"]
mod tests;
