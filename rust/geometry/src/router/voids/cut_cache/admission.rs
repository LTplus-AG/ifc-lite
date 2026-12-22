// SPDX-License-Identifier: MPL-2.0

use crate::GeometryRouter;
use std::cell::Cell;

#[derive(Clone, Copy)]
pub(super) struct CutObservation {
    id: u32,
    saw_cut: bool,
    complete: bool,
}

impl GeometryRouter {
    /// Record only the final outcomes of this representative's host parts.
    /// Speculative fast paths keep their own effects until accepted.
    pub(super) fn observe_cut<T>(&self, observation: &Cell<Option<CutObservation>>, id: u32,
        openings: &[u32], run: impl FnOnce() -> T) -> (T, bool) {
        let before = self.host_opening_diagnostics.borrow().get(&id).map_or(0, |report| report.openings.len());
        let before_losses = self.cut_input_losses();

        let previous = observation.replace(Some(CutObservation { id, saw_cut: false, complete: true }));
        struct Restore<'a> {
            observation: &'a Cell<Option<CutObservation>>,
            previous: Option<CutObservation>,
        }
        impl Drop for Restore<'_> {
            fn drop(&mut self) {
                self.observation.set(self.previous);
            }
        }
        let restore = Restore { observation, previous };
        let result = run();
        let observed = observation.get().is_some_and(|cut| cut.saw_cut && cut.complete);
        drop(restore);

        let diagnostics = self.host_opening_diagnostics.borrow();
        let classified = diagnostics.get(&id).is_some_and(|report| {
            let recorded: rustc_hash::FxHashSet<_> = report.openings.get(before..).unwrap_or_default()
                .iter().map(|opening| opening.opening_id).collect();
            !openings.is_empty() && openings.iter().all(|id| recorded.contains(id))
        });
        (result, observed && classified && self.cut_input_losses() == before_losses)
    }

    /// Every loss recorded so far, including those whose record was dropped
    /// because another attempt or product already holds the report.
    fn cut_input_losses(&self) -> (usize, usize, u64) {
        (
            self.csg_failure_total() + self.csg_scope.retracted.get(),
            self.processors.values().map(|processor| processor.bool_failure_count()).sum(),
            self.unsupported_item_count(),
        )
    }

    pub(crate) fn observe_cut_part(&self, id: u32, complete: impl FnOnce() -> bool) {
        let Some(cache) = &self.cut_cache else { return };
        if let Some(mut cut) = cache.observation.get().filter(|cut| cut.id == id) {
            cut.saw_cut = true;
            cut.complete &= complete();
            cache.observation.set(Some(cut));
        }
    }
}
