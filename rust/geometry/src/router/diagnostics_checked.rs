// SPDX-License-Identifier: MPL-2.0
//! Terminal-aware final diagnostic drain without replaying processor callbacks.
use super::GeometryRouter;
use super::diagnostics::{ItemFailures, ProductFailures, UNATTRIBUTED_PRODUCT_ID};
use crate::BoolFailure;
use rustc_hash::{FxHashMap, FxHashSet};
use std::cell::{Cell, RefCell};

/// One report per item, in the order the walks reach them. The drain sorts them
/// once.
#[derive(Default)]
pub(super) struct ItemReports {
    items: FxHashSet<u32>,
    list: Vec<(u32, ItemFailures)>,
}

impl ItemReports {
    /// `false`, and nothing kept, when `item` has a report already.
    pub(super) fn add(&mut self, item: u32, reports: ItemFailures) -> bool {
        let new = self.items.insert(item);
        if new {
            self.list.push((item, reports));
        }
        new
    }

    /// In item id order, so every platform drains them alike.
    fn into_ordered(self) -> Vec<ItemFailures> {
        // Packed (id, place), as the column index sorts its ids: the engine
        // already holds this sort.
        let mut order: Vec<u64> =
            (0u64..).zip(&self.list).map(|(at, &(item, _))| (u64::from(item) << 32) | at).collect();
        order.sort_unstable();
        order.iter().map(|&key| self.list[key as u32 as usize].1.clone()).collect()
    }
}

#[derive(Default)]
pub(super) struct CsgScopeState {
    /// The current product's failures of its boolean items. A strategy retry
    /// meets the same items again and adds nothing, so only a final drain
    /// takes these (#14192).
    pub(super) item_reports: RefCell<ItemReports>,
    /// Records dropped because the product already holds the item's report.
    /// Only its change is read (`cut_cache::admission`).
    pub(super) repeated: Cell<u64>,
    pub(super) csg_product_depth: Cell<u32>,
    pub(super) csg_product_drained: Cell<bool>,
    pub(super) csg_opaque_unscoped: Cell<bool>,
    /// Bumped by every mark of `csg_opaque_unscoped`; a clear that ran drain
    /// hooks keeps the mark when a hook raised it again meanwhile (#8117).
    pub(super) csg_unscoped_generation: Cell<u64>,
}

impl GeometryRouter {
    /// Isolate recorded CSG reports for one synchronous product owner epoch.
    /// Nested products cannot drain their parent's records. Unconsumed records
    /// survive errors and unwind for explicit retrieval, without final hooks.
    pub fn with_product_csg_scope<T>(&self, work: impl FnOnce() -> T) -> T {
        // Existing processor storage belongs to the active parent (or the
        // root's preexisting source evidence), never to an entering child.
        self.capture_recorded_processor_failures();
        let depth = self.csg_scope.csg_product_depth.get();
        self.csg_scope.csg_product_depth.set(depth.saturating_add(1));
        let nested = depth > 0;
        let parent_drained = self.csg_scope.csg_product_drained.replace(false);
        // Opaque custom logs cannot be partitioned without running callbacks.
        // Nested work makes their ownership ambiguous until explicit retrieval
        // or the next top-level product settles them.
        if nested { self.mark_opaque_csg_unscoped(); }
        let parent = nested.then(|| self.csg_failures.take());
        let parent_items = nested.then(|| self.csg_scope.item_reports.take());
        let _scope = ProductReports {
            router: self,
            parent,
            parent_items,
            depth,
            parent_drained,
        };
        work()
    }

    /// Drain all current and stopped-product reports for explicit diagnostics.
    /// Canonical product publication and retry drains exclude stopped reports.
    pub fn take_csg_failures(&self) -> FxHashMap<u32, Vec<BoolFailure>> {
        let generation = self.csg_scope.csg_unscoped_generation.get();
        let mut current = self.take_current_csg_failures();
        self.add_item_reports(&mut current);
        let mut stopped = std::mem::take(&mut *self.stopped_csg_failures.borrow_mut());
        append_csg_failures(&mut stopped, current);
        // Only an explicit drain outside product work establishes a clean
        // boundary for opaque logs. A nested diagnostic caller cannot do so,
        // nor can a drain whose hooks raised new ambiguity (#8117).
        if self.csg_scope.csg_product_depth.get() == 0 { self.clear_opaque_csg_unscoped(generation); }
        stopped
    }

    /// Restore an unambiguous boundary for opaque custom logs at the start of
    /// a top-level product's owner epoch, before any of its numerical work.
    /// A stopped or nested earlier epoch left reports there whose product is
    /// unknown; they move to the stopped bucket (explicit retrieval only).
    /// Without this, every later product on a reused router would route its
    /// own retry and final reports there too: an abandoned attempt would be
    /// retained instead of discarded, and publication would lose its reports.
    /// Runs the drain hooks inside the epoch, like every other drain. A nested
    /// product cannot settle: its parent's in-flight reports share the logs.
    /// A custom hook that charges, stops or runs nested products therefore
    /// acts inside the NEXT product's epoch and resource domain.
    /// The boundary is restored only if no hook raised new ambiguity during
    /// the drain (#8117). A hook whose nested product stopped or ended
    /// undrained leaves reports nobody owns, so this product's drains keep
    /// routing opaque reports to the stopped bucket, and the next top-level
    /// product settles again.
    pub fn settle_opaque_csg_failures(&self) {
        if self.csg_scope.csg_product_depth.get() == 1 && self.csg_scope.csg_opaque_unscoped.get() {
            let generation = self.csg_scope.csg_unscoped_generation.get();
            self.drain_processor_failures();
            self.clear_opaque_csg_unscoped(generation);
        }
    }

    /// Mark opaque custom logs as of unknown ownership. Every mark advances
    /// the generation, so a clear that ran drain hooks cannot erase a mark
    /// one of those hooks raised.
    fn mark_opaque_csg_unscoped(&self) {
        self.csg_scope.csg_opaque_unscoped.set(true);
        self.csg_scope.csg_unscoped_generation.set(self.csg_scope.csg_unscoped_generation.get().wrapping_add(1));
    }

    /// Restore the boundary unless a mark happened since `generation` was read.
    fn clear_opaque_csg_unscoped(&self, generation: u64) {
        if self.csg_scope.csg_unscoped_generation.get() == generation {
            self.csg_scope.csg_opaque_unscoped.set(false);
        }
    }

    /// Isolate already-recorded reports when production stops before finalization.
    /// Does not invoke processor hooks or adopt ambient thread-local reports.
    /// Explicit diagnostic retrieval still returns these reports exactly once.
    pub fn quarantine_recorded_csg_failures(&self) {
        self.mark_opaque_csg_unscoped();
        self.park_recorded_csg_failures();
    }

    /// Retain a final drain whose output failed source or owner validation.
    /// Consumes already-drained reports without invoking hooks or changing
    /// attribution. Only explicit [`Self::take_csg_failures`] retrieves them;
    /// subsequent products and retry drains cannot adopt them.
    pub fn quarantine_unpublished_csg_failures(&self, failures: FxHashMap<u32, Vec<BoolFailure>>) {
        append_csg_failures(&mut self.stopped_csg_failures.borrow_mut(), failures);
    }

    /// Total CSG failures, INCLUDING the unattributed bucket (real failures,
    /// unknown owner) and the item reports awaiting the final drain.
    /// Peeks, like [`Self::csg_failure_product_count`].
    pub fn csg_failure_total(&self) -> usize {
        let current = self.csg_failures.borrow();
        let stopped = self.stopped_csg_failures.borrow();
        let items = self.csg_scope.item_reports.borrow();
        let logged: usize = current.values().chain(stopped.values()).map(Vec::len).sum();
        logged + items.list.iter().map(|(_, item)| item.total()).sum::<u64>() as usize
    }

    /// Add the item reports to `target`. The router does not know their product.
    fn add_item_reports(&self, target: &mut FxHashMap<u32, Vec<BoolFailure>>) {
        copy_item_records(target, &self.take_item_failures());
    }

    /// Take the item reports in item id order.
    fn take_item_failures(&self) -> Vec<ItemFailures> {
        self.csg_scope.item_reports.take().into_ordered()
    }

    fn park_recorded_csg_failures(&self) {
        self.capture_recorded_processor_failures();
        let mut failures = self.csg_failures.take();
        self.add_item_reports(&mut failures);
        append_csg_failures(&mut self.stopped_csg_failures.borrow_mut(), failures);
    }

    /// Drain repeatable work, excluding item reports and quarantined stopped reports.
    /// This is the accumulation router has observed since it was
    /// created (or the last `take_csg_failures` call). The single drain point:
    /// the native pipeline and the wasm batch path both call this and nothing
    /// else.
    ///
    /// Two kinds of record come out, distinguished by their key:
    ///
    ///  * Keyed by IFC product express id — the void-subtraction path
    ///    (multi-layer wall sub-meshes, single-mesh `process_element_with_voids_parts`),
    ///    which knows the host element whose opening / clip tripped a fallback.
    ///  * Keyed by [`UNATTRIBUTED_PRODUCT_ID`] — the registered processors' own
    ///    logs (swept by [`Self::drain_processor_failures`], #3821, including
    ///    what the transient boolean under an `IfcCsgSolid` hands back to
    ///    `CsgSolidProcessor`) and the producer-less hatch.
    ///
    /// The failures of a boolean item, taken when the item ends, are not here:
    /// they wait in `item_reports` for [`Self::finish_product_failures`].
    fn take_current_csg_failures(&self) -> FxHashMap<u32, Vec<BoolFailure>> {
        // Sweep the processors' own logs, then fold in any failures from a
        // context with no router handle at all (`PENDING_MAPPED_BOOL_FAILURES`,
        // which has no producer today). Neither carries a product attribution,
        // so both land in the unattributed bucket, not a fake host id.
        self.drain_processor_failures();
        let pending = crate::diagnostics::take_pending_mapped_bool_failures();
        if !pending.is_empty() {
            self.csg_failures
                .borrow_mut()
                .entry(UNATTRIBUTED_PRODUCT_ID)
                .or_default()
                .extend(pending);
        }
        std::mem::take(&mut *self.csg_failures.borrow_mut())
    }


    /// [`Self::take_csg_failures`] for a terminal-aware final drain. If a
    /// processor's drain hook stops execution, the drained records are retained
    /// separately for an explicit diagnostic caller. Later product publication
    /// and retry drains cannot adopt or discard those stopped reports.
    pub fn take_csg_failures_checked(
        &self,
    ) -> Result<FxHashMap<u32, Vec<BoolFailure>>, crate::resource::ProgramStop> {
        let mut failures = self.drain_attempt_checked()?;
        self.add_item_reports(&mut failures);
        Ok(failures)
    }

    /// Discard reports that the next strategy will reproduce. The product's item
    /// reports stay for its final drain: the retry may not mesh those items
    /// again, and one it does mesh again adds no second report.
    pub fn discard_retried_csg_failures(&self) -> Result<(), crate::resource::ProgramStop> {
        self.drain_attempt_checked().map(drop)
    }

    fn drain_attempt_checked(
        &self,
    ) -> Result<FxHashMap<u32, Vec<BoolFailure>>, crate::resource::ProgramStop> {
        if let Err(stop) = crate::resource::check_current() {
            self.quarantine_recorded_csg_failures();
            return Err(stop);
        }
        let mut failures = self.take_current_csg_failures();
        match crate::resource::check_current() {
            Ok(()) => Ok(failures),
            Err(stop) => {
                self.mark_opaque_csg_unscoped();
                self.add_item_reports(&mut failures);
                append_csg_failures(&mut self.stopped_csg_failures.borrow_mut(), failures);
                Err(stop)
            }
        }
    }

    /// Complete the current product's final diagnostic drain. Unlike an
    /// intermediate retry drain, success establishes that this epoch has no
    /// remaining constructors or final callbacks, not that output is committed.
    /// Call only at publication, and retain the returned reports until source
    /// and owner validation succeed. On rejection, return them through
    /// [`Self::quarantine_unpublished_csg_failures`].
    pub fn finish_product_csg_failures(
        &self,
    ) -> Result<FxHashMap<u32, Vec<BoolFailure>>, crate::resource::ProgramStop> {
        let ProductFailures { mut records, items } = self.finish_product_failures()?;
        copy_item_records(&mut records, &items);
        Ok(records)
    }

    /// [`Self::finish_product_csg_failures`] with the failures of the product's
    /// boolean items kept apart, one entry per item and still shared with other
    /// products. The caller knows the product: it can attribute them, or count
    /// them with [`ItemFailureCounts::add`](crate::ItemFailureCounts::add).
    pub fn finish_product_failures(&self) -> Result<ProductFailures, crate::resource::ProgramStop> {
        let records = self.drain_attempt_checked()?;
        let items = self.take_item_failures();
        self.csg_scope.csg_product_drained.set(true);
        Ok(ProductFailures { records, items })
    }
}

/// Copy the kept records of `items` ahead of the processor logs already in
/// `target`: the boolean processor's log is swept before the CSG solid's, and
/// its item reports keep that place.
fn copy_item_records(target: &mut FxHashMap<u32, Vec<BoolFailure>>, items: &[ItemFailures]) {
    if items.is_empty() {
        return;
    }
    let mut ordered = Vec::new();
    for item in items {
        ordered.extend_from_slice(item.records());
    }
    let logged = target.entry(UNATTRIBUTED_PRODUCT_ID).or_default();
    ordered.append(logged);
    *logged = ordered;
}

#[cold]
#[inline(never)]
fn append_csg_failures(
    retained: &mut FxHashMap<u32, Vec<BoolFailure>>,
    failures: FxHashMap<u32, Vec<BoolFailure>>,
) {
    for (id, records) in failures {
        retained.entry(id).or_default().extend(records);
    }
}

/// The guard runs after owner commit validation too, including WrongOwner.
struct ProductReports<'a> {
    router: &'a GeometryRouter,
    parent: Option<FxHashMap<u32, Vec<BoolFailure>>>,
    depth: u32,
    parent_drained: bool,
    parent_items: Option<ItemReports>,
}
impl Drop for ProductReports<'_> {
    fn drop(&mut self) {
        if !self.router.csg_scope.csg_product_drained.get() {
            self.router.mark_opaque_csg_unscoped();
        }
        self.router.park_recorded_csg_failures();
        if let Some(parent) = self.parent.take() {
            *self.router.csg_failures.borrow_mut() = parent;
        }
        if let Some(items) = self.parent_items.take() {
            self.router.csg_scope.item_reports.replace(items);
        }
        self.router.csg_scope.csg_product_depth.set(self.depth);
        self.router.csg_scope.csg_product_drained.set(self.parent_drained);
    }
}
