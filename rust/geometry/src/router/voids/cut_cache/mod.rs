// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The cut cache: one boolean cut per group of identical voided hosts.
//!
//! Steel detailers (Tekla) export tens of thousands of hosts whose bodies and
//! openings repeat exactly, each copy placed somewhere else. The void path
//! cuts every copy afresh, although the cut of one copy, moved rigidly, is the
//! cut of the others. A pre-pass ([`CutCache::build`]) groups voided hosts,
//! three or more at a time, by structure (`key.rs`): the host's type and body,
//! and each opening's type, body and placement in the host. Only hosts whose
//! every opening is placed directly relative to the host's placement get a key,
//! so the openings sit in the host's frame identically in every copy.
//!
//! The lowest express id is the representative. Its own job publishes only
//! a complete, successful cut. Copies can move that result rigidly into their
//! own placements. Until publication, a lookup returns immediately and the
//! copy runs its own cut. Native processing runs each representative before its copies when they share a chunk.
//!
//! Successful cache hits reuse geometry and the consumed-host signal. The
//! representative records the successful cut's census and opening diagnostics.
//! Rejected cuts are computed and diagnosed independently for every member.
//! `IFC_LITE_CUT_CACHE=off` turns the cache off (read once per process).

mod admission;
use admission::CutObservation;
mod key;
mod map;
mod stats;
#[cfg(test)]
mod tests;

use crate::rect_fast::own_planes::Left;
use crate::router::GeometryRouter;
use crate::styled_parts::StyledParts;
use crate::{Mesh, Result};
use ifc_lite_core::{DecodedEntity, EntityDecoder};
use map::RigidMap;
use stats::{count, COUNTERS};
pub use stats::{
    cut_cache_collect_groups, cut_cache_enabled, cut_cache_set_enabled_override, take_cut_cache_groups,
    take_cut_cache_stats, CutCacheStats,
};
use nalgebra::Matrix4;
use rustc_hash::FxHashMap;
use std::sync::{Arc, Mutex};

/// The cut cache of one geometry pass, shared by every per-element router.
pub type SharedCutCache = Arc<CutCache>;

pub(crate) struct RouterCutCache {
    shared: SharedCutCache,
    observation: std::cell::Cell<Option<CutObservation>>,
}

/// Groups of identical voided hosts and the representative cut of each.
pub struct CutCache {
    slots: Vec<Slot>,
    host_slot: FxHashMap<u32, u32>,
}

/// One group: its representative, and the representative's cut through each
/// of the two voided entries (per-item sub-meshes, merged frame parts).
pub(crate) struct Slot {
    rep: u32,
    styled: Cell<StyledParts>,
    parts: Cell<Vec<Mesh>>,
}

/// A representative's finished cut and what moving it to a copy needs.
struct Computed<T> {
    output: T,
    /// See [`GeometryRouter::left_grid`].
    left: Option<Left>,
    /// The representative's resolved, scaled placement (`P_R`).
    placement: Matrix4<f64>,
    /// The representative's `IfcProductDefinitionShape`, for pairing its item
    /// ids with a copy's.
    shape: Option<u32>,
    /// The cut emptied the host: copies are consumed too.
    consumed: bool,
    /// The cut ran in the RTC frame with a vertex far from its origin
    /// (`map::is_far`): copies are cut afresh rather than handed its rounding.
    far: bool,
    /// The router settings the cut was computed under.
    frame: Frame,
}

/// Settings that affect the cut but are absent from the grouping key.
/// Projects can use different units within a pass. Reuse requires a match
/// with the frame captured before the representative's cut.
#[derive(Clone, Copy, PartialEq)]
struct Frame {
    rtc: (f64, f64, f64),
    quality: crate::TessellationQuality,
    local_frame: bool,
    skip_small_cuts: bool,
    unit_scale: f64,
    plane_angle_to_radians: f64,
}

enum State<T> {
    Empty,
    Busy,
    Ready(Arc<Computed<T>>),
    Failed,
}

pub(crate) struct Cell<T> {
    state: Mutex<State<T>>,
}

enum Acquire<'c, T> {
    Ready(Arc<Computed<T>>),
    Failed,
    Claimed(Claim<'c, T>),
    Unavailable,
}

/// The right to compute a cell. Dropping it unpublished (a decode failure or
/// an unwind) marks the cell failed, so no waiter waits on it.
struct Claim<'c, T> {
    cell: &'c Cell<T>,
    done: bool,
}

impl<T> Cell<T> {
    fn new() -> Self {
        Self { state: Mutex::new(State::Empty) }
    }

    fn acquire(&self, is_representative: bool) -> Acquire<'_, T> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        match &*state {
            State::Ready(computed) => Acquire::Ready(Arc::clone(computed)),
            State::Failed => Acquire::Failed,
            State::Empty if is_representative => {
                *state = State::Busy;
                Acquire::Claimed(Claim { cell: self, done: false })
            }
            State::Empty | State::Busy => Acquire::Unavailable,
        }
    }
}

impl<T> Claim<'_, T> {
    fn publish(mut self, computed: Option<Arc<Computed<T>>>) {
        self.finish(computed);
    }

    fn finish(&mut self, computed: Option<Arc<Computed<T>>>) {
        self.done = true;
        let mut state = self.cell.state.lock().unwrap_or_else(|e| e.into_inner());
        *state = computed.map_or(State::Failed, State::Ready);
    }
}

impl<T> Drop for Claim<'_, T> {
    fn drop(&mut self) {
        if !self.done {
            self.finish(None);
        }
    }
}

impl CutCache {
    fn slot(&self, host: u32) -> Option<&Slot> {
        self.host_slot.get(&host).and_then(|&index| self.slots.get(index as usize))
    }

    /// The representative of `host`'s group, when it has one.
    pub fn representative(&self, host: u32) -> Option<u32> {
        self.slot(host).map(|slot| slot.rep)
    }

    /// Number of groups (three or more identical hosts).
    pub fn group_count(&self) -> usize {
        self.slots.len()
    }
}

/// A voided entry's output, as the cache stores and moves it.
pub(crate) trait CutOutput: Clone + Send + Sync + Sized {
    fn cell(slot: &Slot) -> &Cell<Self>;
    fn compute(router: &GeometryRouter, host: &DecodedEntity, decoder: &mut EntityDecoder,
        void_index: &FxHashMap<u32, Vec<u32>>) -> Result<Self>;
    /// The item ids that must be paired with a copy's (none for frame parts).
    fn item_ids(&self) -> Vec<u32>;
    fn meshes(&self) -> impl Iterator<Item = &Mesh>;
    fn moved(&self, map: &RigidMap, ids: &FxHashMap<u32, u32>) -> Option<Self>;
    /// This output, which has one mesh, with `mesh` for it.
    fn with_mesh(&self, mesh: &Mesh) -> Self;
}

impl CutOutput for StyledParts {
    fn cell(slot: &Slot) -> &Cell<Self> {
        &slot.styled
    }

    fn compute(router: &GeometryRouter, host: &DecodedEntity, decoder: &mut EntityDecoder,
        void_index: &FxHashMap<u32, Vec<u32>>) -> Result<Self> {
        router.styled_submeshes_and_voids_uncached(host, decoder, void_index)
    }

    /// Each part's item id and its `IfcMappedItem` occurrence chain (#10698):
    /// a copy's chain names the copy's own mapped items.
    fn item_ids(&self) -> Vec<u32> {
        self.parts.iter().flat_map(|part| std::iter::once(part.sub.geometry_id).chain(part.occurrences.iter().copied()))
            .collect()
    }

    fn meshes(&self) -> impl Iterator<Item = &Mesh> {
        self.parts.iter().map(|part| &part.sub.mesh)
    }

    fn moved(&self, map: &RigidMap, ids: &FxHashMap<u32, u32>) -> Option<Self> {
        map::move_styled_parts(self, map, ids)
    }

    fn with_mesh(&self, mesh: &Mesh) -> Self {
        let mut output = self.clone();
        output.parts.iter_mut().for_each(|part| part.sub.mesh = mesh.clone());
        output
    }
}

impl CutOutput for Vec<Mesh> {
    fn cell(slot: &Slot) -> &Cell<Self> {
        &slot.parts
    }

    fn compute(router: &GeometryRouter, host: &DecodedEntity, decoder: &mut EntityDecoder,
        void_index: &FxHashMap<u32, Vec<u32>>) -> Result<Self> {
        router.process_element_with_voids_parts_uncached(host, decoder, void_index)
    }

    fn item_ids(&self) -> Vec<u32> {
        Vec::new()
    }

    fn meshes(&self) -> impl Iterator<Item = &Mesh> {
        self.iter()
    }

    fn moved(&self, map: &RigidMap, _ids: &FxHashMap<u32, u32>) -> Option<Self> {
        self.iter().map(|mesh| map::move_mesh(mesh, map)).collect()
    }

    fn with_mesh(&self, mesh: &Mesh) -> Self {
        vec![mesh.clone()]
    }
}

impl GeometryRouter {
    /// Share `cache` with this router: its voided entries then reuse the
    /// representative cut of each group of identical hosts.
    pub fn enable_cut_cache(&mut self, cache: SharedCutCache) {
        self.execution_owner.changed();
        self.cut_cache = Some(RouterCutCache { shared: cache, observation: std::cell::Cell::new(None) });
    }

    fn cut_frame(&self, plane_angle_to_radians: f64) -> Frame {
        Frame {
            rtc: self.rtc_offset(),
            quality: self.tessellation_quality(),
            local_frame: self.local_frame_enabled(),
            skip_small_cuts: self.skip_small_cuts(),
            unit_scale: self.unit_scale(),
            plane_angle_to_radians,
        }
    }

    /// `element`'s voided output through the cut cache, or `None` to take the
    /// uncached path (no cache, not grouped, or the move was refused).
    pub(crate) fn cached_cut<T: CutOutput>(&self, element: &DecodedEntity, decoder: &mut EntityDecoder,
        void_index: &FxHashMap<u32, Vec<u32>>) -> Option<Result<T>> {
        let cache = self.cut_cache.as_ref()?;
        let slot = cache.shared.slot(element.id)?;
        // Index-only hygiene is set per element from outside the key, a nested
        // entry in a cut frame has no RTC offset to move by, and a cell's output
        // is charged to no account, so execution under one takes the charged path.
        if self.preserve_triangle_order.get() || self.in_cut_frame() || crate::resource::is_active() {
            return None;
        }
        let cut_frame = self.cut_frame(decoder.plane_angle_to_radians());
        let is_rep = slot.rep == element.id;
        match T::cell(slot).acquire(is_rep) {
            Acquire::Failed => {
                count(&COUNTERS.failed);
                None
            }
            Acquire::Ready(computed) if computed.frame != cut_frame => {
                if !is_rep {
                    count(&COUNTERS.declined);
                }
                None
            }
            Acquire::Ready(computed) if is_rep => {
                count(&COUNTERS.representative_served);
                if computed.consumed {
                    self.record_void_consumed_host(element.id);
                }
                Some(Ok(computed.output.clone()))
            }
            Acquire::Ready(computed) => self.copy_of(&computed, element, decoder).map(Ok),
            Acquire::Claimed(claim) => {
                let openings = void_index.get(&element.id).map(Vec::as_slice).unwrap_or_default();
                let (result, admitted) = self.observe_cut(&cache.observation, element.id, openings, || {
                    T::compute(self, element, decoder, void_index)
                });
                let computed = admitted.then(|| self.capture(&result, element, decoder, cut_frame)).flatten();
                claim.publish(computed);
                count(&COUNTERS.computed);
                Some(result)
            }
            Acquire::Unavailable => None,
        }
    }

    /// What a copy needs of the representative `rep`'s finished cut; `None`
    /// for an error result, an unexplained empty result or an unplaced representative.
    fn capture<T: CutOutput>(
        &self,
        result: &Result<T>,
        rep: &DecodedEntity,
        decoder: &mut EntityDecoder,
        frame: Frame,
    ) -> Option<Arc<Computed<T>>> {
        let output = result.as_ref().ok()?;
        let consumed = self.host_consumed_by_void(rep.id);
        if !consumed && !output.meshes().any(|mesh| !mesh.is_empty()) {
            return None;
        }
        // Under the local frame the void path cuts in the host's own frame.
        // A wall off the grid moves where the one on the grid does: 1 km can lie between.
        let left = self.left_grid.take();
        let far = !self.local_frame_enabled()
            && left.as_ref().map_or_else(|| output.meshes().any(map::is_far), |left| map::is_far(&left.on_grid));
        let placement = self.resolve_object_placement(rep, decoder).ok().filter(|p| p.is_placed())?;
        Some(Arc::new(Computed {
            output: output.clone(),
            left,
            placement: placement.transform,
            shape: crate::representation::structural::product_shape_id(rep),
            consumed,
            far,
            frame,
        }))
    }

    /// The representative's cut moved onto `element`, or `None` (counted as
    /// declined) when the move is refused.
    fn copy_of<T: CutOutput>(&self, computed: &Computed<T>, element: &DecodedEntity, decoder: &mut EntityDecoder)
        -> Option<T> {
        let moved = self.resolve_object_placement(element, decoder)
            .ok()
            .filter(|p| p.is_placed() && !computed.far)
            .and_then(|placement| {
                RigidMap::between(&computed.placement, &placement.transform, self.rtc_offset(), self.local_frame_enabled())
            })
            .and_then(|rigid| {
                let wanted = computed.output.item_ids();
                let ids = if wanted.is_empty() {
                    FxHashMap::default()
                } else {
                    let element_shape = crate::representation::structural::product_shape_id(element)?;
                    map::pair_ids(decoder, computed.shape?, element_shape, &wanted)?
                };
                let moved = computed.output.moved(&rigid, &ids);
                let Some(left) = &computed.left else { return moved };
                // Where the file's planes are not stored better, the copy gets the cut on the grid.
                let on_grid = computed.output.with_mesh(&left.on_grid).moved(&rigid, &ids)?;
                let fits = |own: &T| own.meshes().zip(on_grid.meshes()).all(|(own, grid)| left.compare(own, grid).is_ok());
                Some(moved.filter(fits).unwrap_or(on_grid))
            });
        match moved {
            Some(output) => {
                count(&COUNTERS.served);
                if computed.consumed {
                    self.record_void_consumed_host(element.id);
                }
                Some(output)
            }
            None => {
                count(&COUNTERS.declined);
                None
            }
        }
    }
}
