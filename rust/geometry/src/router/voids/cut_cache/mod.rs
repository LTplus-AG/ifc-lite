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
//! Each group's representative is its lowest express id. Its cut is computed
//! once, on whichever worker needs it first, through the ordinary uncached
//! path on the representative's own entity, so the representative's output is
//! exactly today's. Every other member gets that result moved by
//! `M = P_E · P_R⁻¹`, the element's resolved placement times the inverse of the
//! representative's (`map.rs`), when `M` is rigid; otherwise it is cut afresh.
//! A failed or partial cut is reused like any other: the representative's
//! output, whatever it was, is the copy's.
//!
//! The waiting rule keeps the output independent of scheduling: a worker that
//! finds the representative's cut in progress waits for it, or, if that worker
//! is itself the one computing it (a rayon steal re-entered the cache) or the
//! wait times out, computes the representative's cut privately. Either way a
//! copy receives the same representative result.
//!
//! What a copy no longer records: the CSG census, kernel failure logs, opening
//! classification counts, per-host opening diagnostics and rect-fast counters
//! of its own cut. The representative's are recorded once, by the job that
//! computed it, attributed to the representative's express id.
//! `IFC_LITE_CUT_CACHE=off` turns the cache off (read once per process).

mod key;
mod map;
mod stats;
#[cfg(test)]
mod tests;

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
use std::sync::{Arc, Condvar, Mutex};
use std::thread::ThreadId;
use std::time::Duration;

/// How long a worker waits for another worker's representative cut before it
/// computes the cut itself. Long enough that a legitimate heavy cut finishes
/// first; finite so a rayon steal cycle between two waiting workers resolves.
const WAIT: Duration = Duration::from_secs(5);

/// The cut cache of one geometry pass, shared by every per-element router.
pub type SharedCutCache = Arc<CutCache>;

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

/// The router settings a cut's output depends on that the key does not hold.
/// Every per-job router of a pass shares them; a router whose settings differ
/// from the computing one's takes the uncached path instead of reusing it.
#[derive(Clone, Copy, PartialEq)]
struct Frame {
    rtc: (f64, f64, f64),
    quality: crate::TessellationQuality,
    local_frame: bool,
    skip_small_cuts: bool,
    unit_scale: f64,
}

enum State<T> {
    Empty,
    Busy(ThreadId),
    Ready(Arc<Computed<T>>),
    Failed,
}

pub(crate) struct Cell<T> {
    state: Mutex<State<T>>,
    ready: Condvar,
}

enum Acquire<'c, T> {
    Ready(Arc<Computed<T>>),
    Failed,
    Claimed(Claim<'c, T>),
    /// The cut is in progress on this thread further down the stack, or the
    /// wait timed out: compute it without publishing.
    Private,
}

/// The right to compute a cell. Dropping it unpublished (a decode failure or
/// an unwind) marks the cell failed, so no waiter waits on it.
struct Claim<'c, T> {
    cell: &'c Cell<T>,
    done: bool,
}

impl<T> Cell<T> {
    fn new() -> Self {
        Self { state: Mutex::new(State::Empty), ready: Condvar::new() }
    }

    fn acquire(&self) -> Acquire<'_, T> {
        let me = std::thread::current().id();
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let mut timed_out = false;
        loop {
            match &*state {
                State::Ready(computed) => return Acquire::Ready(Arc::clone(computed)),
                State::Failed => return Acquire::Failed,
                State::Empty => {
                    *state = State::Busy(me);
                    return Acquire::Claimed(Claim { cell: self, done: false });
                }
                State::Busy(owner) if *owner == me || timed_out => return Acquire::Private,
                State::Busy(_) => {
                    let (next, wait) = self.ready.wait_timeout(state, WAIT).unwrap_or_else(|e| e.into_inner());
                    state = next;
                    timed_out = wait.timed_out();
                }
            }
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
        self.cell.ready.notify_all();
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
}

/// The representative's cut computed inside another element's job (a copy
/// claimed the cell, or computes it privately), in a CSG budget scope of its
/// own: the copy's spent budget must not change the representative's cut,
/// and the representative's cut must not spend the copy's.
fn compute_as_own_element<T: CutOutput>(router: &GeometryRouter, rep: &DecodedEntity, decoder: &mut EntityDecoder,
    void_index: &FxHashMap<u32, Vec<u32>>) -> Result<T> {
    let _scope = crate::kernel::budget::enter_element();
    T::compute(router, rep, decoder, void_index)
}

impl GeometryRouter {
    /// Share `cache` with this router: its voided entries then reuse the
    /// representative cut of each group of identical hosts.
    pub fn enable_cut_cache(&mut self, cache: SharedCutCache) {
        self.execution_owner.changed();
        self.cut_cache = Some(cache);
    }

    fn cut_frame(&self) -> Frame {
        Frame {
            rtc: self.rtc_offset(),
            quality: self.tessellation_quality(),
            local_frame: self.local_frame_enabled(),
            skip_small_cuts: self.skip_small_cuts(),
            unit_scale: self.unit_scale(),
        }
    }

    /// `element`'s voided output through the cut cache, or `None` to take the
    /// uncached path (no cache, not grouped, or the move was refused).
    pub(crate) fn cached_cut<T: CutOutput>(&self, element: &DecodedEntity, decoder: &mut EntityDecoder,
        void_index: &FxHashMap<u32, Vec<u32>>) -> Option<Result<T>> {
        let slot = self.cut_cache.as_ref()?.slot(element.id)?;
        // Index-only hygiene is set per element from outside the key, a nested
        // entry in a cut frame has no RTC offset to move by, and a cell's output
        // is charged to no account, so execution under one takes the charged path.
        if self.preserve_triangle_order.get() || self.in_cut_frame() || crate::resource::is_active() {
            return None;
        }
        let is_rep = slot.rep == element.id;
        match T::cell(slot).acquire() {
            Acquire::Failed => {
                count(&COUNTERS.failed);
                None
            }
            Acquire::Ready(computed) if computed.frame != self.cut_frame() => {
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
            Acquire::Claimed(claim) if is_rep => {
                let result = T::compute(self, element, decoder, void_index);
                claim.publish(self.capture(&result, element, decoder));
                count(&COUNTERS.computed);
                Some(result)
            }
            Acquire::Claimed(claim) => {
                let rep = decoder.decode_by_id(slot.rep).ok()?;
                let result = compute_as_own_element::<T>(self, &rep, decoder, void_index);
                let computed = self.capture(&result, &rep, decoder);
                claim.publish(computed.clone());
                count(&COUNTERS.computed);
                self.copy_of(&*computed?, element, decoder).map(Ok)
            }
            Acquire::Private if is_rep => None,
            Acquire::Private => {
                let rep = decoder.decode_by_id(slot.rep).ok()?;
                let result = compute_as_own_element::<T>(self, &rep, decoder, void_index);
                count(&COUNTERS.computed_privately);
                let computed = self.capture(&result, &rep, decoder)?;
                self.copy_of(&computed, element, decoder).map(Ok)
            }
        }
    }

    /// What a copy needs of the representative `rep`'s finished cut; `None`
    /// for an error result or an unplaced representative.
    fn capture<T: CutOutput>(&self, result: &Result<T>, rep: &DecodedEntity, decoder: &mut EntityDecoder)
        -> Option<Arc<Computed<T>>> {
        let output = result.as_ref().ok()?.clone();
        // Under the local frame the void path cuts in the host's own frame.
        let far = !self.local_frame_enabled() && output.meshes().any(map::is_far);
        let placement = self.resolve_object_placement(rep, decoder).ok().filter(|p| p.is_placed())?;
        Some(Arc::new(Computed {
            output,
            placement: placement.transform,
            shape: crate::representation::structural::product_shape_id(rep),
            consumed: self.host_consumed_by_void(rep.id),
            far,
            frame: self.cut_frame(),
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
                computed.output.moved(&rigid, &ids)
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
