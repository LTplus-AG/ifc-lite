// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The f32-collapse degenerate-triangle backstop: the env switch that disables
//! it, the drop itself, and the per-element tally of what it removed.
//!
//! Split out of the parent `element` module (whose child it is) because the
//! tally stopped being a pure diagnostic. It is now load-bearing for the #1891
//! closure verdict: the backstop is the ONE step of the per-`MeshData` funnel
//! that changes a mesh's topology, and it runs AFTER
//! `orient_mesh_outward_verdict` has already handed the hasher its verdict. A
//! dropped triangle takes its three welded edges with it, opening every
//! neighbour along them, so an element that drops anything can no longer be
//! certified closed — see
//! `GeometryHasher::retract_closure_if_mesh_edited`, which
//! `produce_element_meshes` feeds [`dropped_this_element`] into before reading
//! the verdict out.

use ifc_lite_geometry::Mesh;
use std::cell::Cell;

thread_local! {
    /// Per-element drop tally. Installed by [`ElementState::with_scope`], incremented by
    /// [`clean`], read by [`dropped_this_element`].
    ///
    /// Thread-local, installed by [`ElementState::with_scope`]: a native rayon
    /// worker can run a stolen element to completion in the middle of another
    /// one, so the scope saves the enclosing element's tally and restores it.
    static DROPPED: Cell<u64> = const { Cell::new(0) };
}

/// Whether the backstop is disabled.
///
/// On by default. Set `IFC_LITE_DISABLE_DEGENERATE_BACKSTOP=1` to keep the raw
/// (possibly fan-corrupted) triangles — an escape hatch for debugging the
/// heuristic or measuring exactly what it removes. Read once and cached.
pub(crate) fn disabled() -> bool {
    static DISABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *DISABLED.get_or_init(|| std::env::var("IFC_LITE_DISABLE_DEGENERATE_BACKSTOP").is_ok())
}

/// Owned tally between execution slices. The state can move between workers;
/// only its short-lived installed scope is bound to the executing thread.
#[derive(Debug, Default)]
pub(crate) struct ElementState {
    dropped: u64,
}

impl ElementState {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    #[cfg(test)]
    pub(crate) fn dropped(&self) -> u64 {
        self.dropped
    }

    /// Install this element for one synchronous slice, retaining its tally on
    /// normal return, an error value, or unwinding. No TLS guard crosses a yield.
    pub(crate) fn with_scope<T>(&mut self, operation: impl FnOnce() -> T) -> T {
        let saved = DROPPED.with(|counter| counter.replace(self.dropped));
        let _scope = StateScope {
            saved,
            state: self,
            _thread_bound: std::marker::PhantomData,
        };
        operation()
    }
}

struct StateScope<'a> {
    saved: u64,
    state: &'a mut ElementState,
    /// Not `Send`: it restores this thread's tally, so it must drop here.
    _thread_bound: std::marker::PhantomData<*const ()>,
}

impl Drop for StateScope<'_> {
    fn drop(&mut self) {
        self.state.dropped = DROPPED.with(|counter| counter.replace(self.saved));
    }
}

/// One element's open tally scope; dropping it restores the enclosing
/// element's tally.
#[cfg(test)]
#[must_use = "dropping the scope immediately restores the enclosing element's tally"]
pub(crate) struct ElementTally {
    saved: u64,
    /// Not `Send`: it restores this thread's tally, so it must drop here.
    _thread_bound: std::marker::PhantomData<*const ()>,
}

#[cfg(test)]
impl Drop for ElementTally {
    fn drop(&mut self) {
        DROPPED.with(|c| c.set(self.saved));
    }
}

/// Open one element's tally scope.
#[cfg(test)]
pub(crate) fn begin_element() -> ElementTally {
    ElementTally {
        saved: DROPPED.with(|c| c.replace(0)),
        _thread_bound: std::marker::PhantomData,
    }
}

/// Drop this mesh's collapsed triangles, tallying how many went.
///
/// At building-scale world coordinates an f32 mantissa can't separate
/// sub-15 µm-apart vertices, so triangles collapse into zero-area / long-thin
/// "fan" slivers that visibly span large georeferenced models. This drops the
/// unambiguously-degenerate ones at the single per-element `MeshData` funnel.
/// With local-frame precision on, the mesh is stored relative to `origin` (small
/// coords) so collapse is PREVENTED upstream and this drops nothing; it stays as
/// the defence-in-depth safety net for any element still too large for its frame.
///
/// A mesh whose every edge is used exactly once in each direction is left
/// alone: there a 1e5 aspect needle is a real face triangle, and dropping it
/// opened two side faces of a gable wall (#8156).
pub(crate) fn clean(mesh: &mut Mesh) {
    tally(mesh, Mesh::drop_degenerate_triangles_unless_closed);
}

/// [`clean`] for one layer of a split element. A layer is open where the next one
/// begins, so a needle there is not spared as in a closed mesh, and dropping it
/// opened the seam between the two (#16109). Only collapsed triangles go.
pub(crate) fn clean_layer(mesh: &mut Mesh) {
    tally(mesh, Mesh::drop_collapsed_triangles);
}

fn tally(mesh: &mut Mesh, cleanup: fn(&mut Mesh)) {
    if disabled() {
        return;
    }
    let indices_before = mesh.indices.len();
    cleanup(mesh);
    let dropped = ((indices_before - mesh.indices.len()) / 3) as u64;
    if dropped > 0 {
        DROPPED.with(|c| c.set(c.get() + dropped));
    }
}

/// Triangles dropped in the installed element scope, across every mesh of this
/// element.
pub(crate) fn dropped_this_element() -> u64 {
    DROPPED.with(|c| c.get())
}

#[cfg(test)]
#[path = "degenerate_state_tests.rs"]
mod state_tests;
