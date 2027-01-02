// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The boolean processor's own failure log: record, drain, hand off, plus the
//! `GeometryProcessor` trait impl those methods serve (module-size ratchet
//! moved the whole impl block here when #4083 added two more methods to it).
//!
//! Split out of `boolean/mod.rs` (module-size ratchet) when the one-record-
//! per-step rule needed a home (#3821).

use super::BooleanClippingProcessor;
use crate::diagnostics::{BoolFailure, BoolFailureReason, BoolOp};
use crate::placement::substitutions;
use crate::router::GeometryProcessor;
use crate::{Mesh, Result, TessellationQuality};
use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcSchema, IfcType};

impl GeometryProcessor for BooleanClippingProcessor {
    fn process(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        _schema: &IfcSchema,
        quality: TessellationQuality,
    ) -> Result<Mesh> {
        // The program's continuation, drained with this processor as its
        // recorder; the router drives the same continuation step by step.
        crate::program::BooleanMachine::new(entity, quality).drain(self, decoder).map(|(mesh, _)| mesh)
    }

    fn boolean_recorder(&self) -> Option<&BooleanClippingProcessor> {
        Some(self)
    }

    fn supported_types(&self) -> Vec<IfcType> {
        vec![IfcType::IfcBooleanResult, IfcType::IfcBooleanClippingResult]
    }

    /// Hand the log to the router (#3821); rationale on the trait method.
    fn take_bool_failures(&self) -> Vec<BoolFailure> {
        self.take_failures()
    }

    /// #4083: reuses `failure_mark` below.
    fn bool_failure_count(&self) -> usize {
        self.failure_mark()
    }

    /// #4083: reuses `rewind_to` below.
    fn truncate_bool_failures_to(&self, since: usize) {
        self.rewind_to(since);
    }
}

impl BooleanClippingProcessor {
    /// Drain the boolean-failure log accumulated since this processor was
    /// created (or the last `take_failures` call).
    pub fn take_failures(&self) -> Vec<BoolFailure> {
        std::mem::take(&mut *self.failures.borrow_mut())
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(crate) fn record_failure(&self, op: BoolOp, reason: BoolFailureReason) {
        self.failures.borrow_mut().push(BoolFailure::new(op, reason));
    }

    /// Move a drained log into this processor's log. Used after a transient
    /// helper — a `ClippingProcessor`, or the `CsgSolidProcessor` built for an
    /// `IfcCsgSolid` operand — is about to drop and would take its records
    /// with it. Takes the drained `Vec` rather than the producer, so one
    /// method covers every transient kind.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(crate) fn absorb_failures(&self, failures: Vec<BoolFailure>) {
        self.failures.borrow_mut().extend(failures);
    }

    /// A mark in the failure log, for [`Self::rewind_to`].
    pub(crate) fn failure_mark(&self) -> usize {
        self.failures.borrow().len()
    }

    /// Whether anything recorded since `mark` is a loss.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(crate) fn lost_since(&self, mark: usize) -> bool {
        self.failures.borrow().get(mark..).is_some_and(records_a_loss)
    }

    /// Note a mesh that may not be what the file describes, though no loss is on
    /// record: a cut that left something, whose tolerance may have taken a thin
    /// part along, or a flag that did not read. Nothing that turns out empty after
    /// it is empty as authored (#14799). A rewind keeps the count, which only means
    /// a record more.
    pub(crate) fn doubt(&self) {
        self.doubts.set(self.doubts.get() + 1);
    }

    /// Read an operand with `read`: in [`Self::doubt`] when a required value in
    /// it is replaced with a fallback.
    pub(crate) fn reading<T>(&self, read: impl FnOnce() -> T) -> T {
        let before = substitutions();
        let value = read();
        if substitutions() != before {
            self.doubt();
        }
        value
    }

    /// How many steps are in [`Self::doubt`] so far.
    pub(crate) fn doubts(&self) -> usize {
        self.doubts.get()
    }

    /// Take only what was recorded since `mark`. Earlier records still belong to
    /// the current attempt and follow the usual retry rules.
    pub(crate) fn take_failures_since(&self, mark: usize) -> Vec<BoolFailure> {
        let mut log = self.failures.borrow_mut();
        let mark = mark.min(log.len());
        log.split_off(mark)
    }

    /// Discard everything recorded since `mark`.
    ///
    /// Only for a SPECULATIVE attempt whose work the caller is about to redo.
    /// The batched polygonal chain is an attempt at a chain the
    /// sequential walk also resolves; when it gives up, the spine walk
    /// re-meshes the same base operand and the same cutters and records the
    /// same losses again. Its trial subtracts already dropped their own probe
    /// failures for this reason, but the base operand did not, so one authored
    /// unsupported operand under a deferring chain was counted TWICE — the
    /// total inflated and the reason breakdown skewed, which is what the
    /// viewer's "top failure reason" reads.
    ///
    /// NOT a way to suppress a failure that really happened: the record has to
    /// stay reachable from somewhere, and here that somewhere is the second
    /// walk. A failure the sequential path does NOT re-encounter (the
    /// `CutterUnionUnavailable` the union attempt alone can see) must be
    /// recorded AFTER the rewind, not before it.
    pub(crate) fn rewind_to(&self, mark: usize) {
        self.failures.borrow_mut().truncate(mark);
    }

    /// Record the `EmptyOperand` consequence for an operand that meshed
    /// empty — UNLESS its emptiness is `explained`: [`Self::leaf_operand`] (or
    /// the continuation) reports the loss already on record (an unsupported
    /// operand, or a nested one emptied by a drop inside it), or the operand is
    /// empty as authored (#14799). One dropped step, one record: see the flag's
    /// rationale there.
    pub(crate) fn record_empty_operand(&self, op: BoolOp, explained: bool) {
        if !explained {
            self.record_failure(op, BoolFailureReason::EmptyOperand);
        }
    }
}

/// Whether any of `failures` lost geometry. `NoBoundsOverlap` did not: a
/// cutter apart from its host removes nothing by definition.
pub(crate) fn records_a_loss(failures: &[BoolFailure]) -> bool {
    failures.iter().any(|f| f.reason != BoolFailureReason::NoBoundsOverlap)
}
