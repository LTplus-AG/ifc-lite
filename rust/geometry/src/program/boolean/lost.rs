// SPDX-License-Identifier: MPL-2.0
//! What an operand that gives no solid costs the boolean around it (#14115,
//! #14734): a reference that does not resolve, a type without a meshing
//! branch, a mesh that is empty or an error. Leaving out only that operand can
//! cut more from the host than the file does, so [`drop_level`] picks how much
//! of the cutter around it goes with it.
use super::{BooleanMachine, Frame, Value};
use crate::processors::BooleanClippingProcessor;
use crate::{BoolFailureReason, BoolOp, Error, Mesh, Result};
use ifc_lite_core::DecodedEntity;

/// A pending operand: its frame, its operator and the failure log before it.
type Pending = (usize, BoolOp, usize);

/// What a lost operand takes with it.
pub(super) enum Loss {
    /// It belongs to the item's own spine, in no solid step's SecondOperand.
    Item,
    /// Only itself.
    Operand,
    /// An operand around it, which is now empty with the loss on record.
    Outer,
}

impl BooleanMachine {
    /// The operands being read, outermost first, from the first solid step's
    /// SecondOperand on. `own`: the operator of one that has no frame yet.
    fn pending(&self, own: Option<BoolOp>) -> Vec<Pending> {
        (self.frames.iter().enumerate())
            .filter_map(|(index, frame)| match frame {
                Frame::AfterStep { operator, mark, .. } => Some((index, *operator, *mark)),
                // A base is read before its spine's operators: `Unknown`, as
                // `leaf_operand` attributes it.
                Frame::AfterBase { mark, .. } | Frame::AfterBatch { mark, .. } => Some((index, BoolOp::Unknown, *mark)),
                _ => None,
            })
            .chain(own.map(|operator| (self.frames.len(), operator, 0)))
            .skip_while(|&(_, operator, _)| operator == BoolOp::Unknown)
            .collect()
    }

    /// Hand the pending operand an empty mesh, and retract what its subtree
    /// recorded for ONE record of the loss.
    fn empty_pending(&mut self, (index, operator, mark): Pending, reason: BoolFailureReason,
        recorder: &BooleanClippingProcessor) {
        recorder.rewind_to(mark);
        for frame in self.frames.drain(index + 1..) {
            if let Frame::ExitPath(id) = frame {
                self.visited.remove(id);
            }
        }
        recorder.record_failure(operator, reason);
        self.value = Some((Mesh::new(), true));
    }

    /// An operand that does not mesh inside a SecondOperand empties the
    /// pending operand [`drop_level`] picks: a solid step's SecondOperand, or
    /// the base of a spine inside one. Its `Err` used to drop the element,
    /// host included (#14115). The item's own base (no solid step around it),
    /// a resource stop and a retained replay still propagate.
    pub(super) fn drop_cutter(&mut self, error: Error, operand: &DecodedEntity, recorder: &BooleanClippingProcessor)
        -> Result<()> {
        if self.retained.is_some() || matches!(error, Error::ProgramStopped(_)) {
            return Err(error);
        }
        let pending = self.pending(None);
        if pending.is_empty() {
            return Err(error);
        }
        crate::diag::diag_debug!(
            { operand = operand.id, error = %error, "boolean: operand could not be meshed, cutter dropped" }
            else {
                #[cfg(feature = "debug_geometry")]
                eprintln!("[ifc-lite][boolean] operand #{} not meshed, cutter dropped: {error}", operand.id);
            }
        );
        let reason = BoolFailureReason::UnsupportedOperand(operand.ifc_type.to_string());
        self.empty_pending(pending[drop_level(&pending)], reason, recorder);
        Ok(())
    }

    /// A leaf operand's mesh, or its loss when that is empty. An operand that
    /// is a boolean and comes out empty is no loss: its own operands were read,
    /// and nothing is what they leave.
    pub(super) fn operand_meshed(&mut self, value: Value, recorder: &BooleanClippingProcessor) {
        let lost = value.0.is_empty().then(|| self.lose(None, value.1, recorder));
        if !matches!(lost, Some(Loss::Outer)) {
            self.value = Some(value);
        }
    }

    /// Decide what goes with an operand that gives no solid, without an error,
    /// and empty it if that is an operand around the lost one. `own`: its
    /// operator while it has no frame yet. `recorded`: its loss is the log's
    /// last record; otherwise it goes down as `EmptyOperand`. The caller
    /// carries on with `Item` and `Operand`, whose records stay as they are.
    pub(super) fn lose(&mut self, own: Option<BoolOp>, recorded: bool, recorder: &BooleanClippingProcessor) -> Loss {
        let pending = self.pending(own);
        if self.retained.is_some() || pending.is_empty() {
            return Loss::Item;
        }
        let level = drop_level(&pending);
        if level + 1 == pending.len() {
            return Loss::Operand;
        }
        let last = recorder.failure_mark().saturating_sub(usize::from(recorded));
        let reason = recorder.take_failures_since(last).pop().map_or(BoolFailureReason::EmptyOperand, |loss| loss.reason);
        self.empty_pending(pending[level], reason, recorder);
        Loss::Outer
    }
}

/// Which pending operand (outermost first) takes a dropped one:
/// the innermost whose emptying cannot over-cut. Emptying a SecondOperand
/// makes a DIFFERENCE's result bigger and a UNION's or INTERSECTION's
/// smaller; emptying a base (`Unknown`) makes any spine's smaller. Every
/// enclosing DIFFERENCE (the operand sits in its SecondOperand) flips that.
/// The item may come out bigger (a cut left out), or smaller with no
/// DIFFERENCE around the operand (a solid left out), but never smaller through
/// a DIFFERENCE: `DIFFERENCE(host, DIFFERENCE(A, bad))` drops the whole cutter
/// rather than cut all of A, while `DIFFERENCE(host, UNION(c, bad))` still
/// cuts `c`, in either order. The outermost, a solid step, always qualifies.
fn drop_level(pending: &[Pending]) -> usize {
    let operators: Vec<BoolOp> = pending.iter().map(|&(_, operator, _)| operator).collect();
    (0..operators.len())
        .rev()
        .find(|&level| {
            let flips = operators[..level].iter().filter(|&&outer| outer == BoolOp::Difference).count();
            let bigger = (operators[level] == BoolOp::Difference) != (flips % 2 == 1);
            bigger || flips == 0
        })
        .unwrap_or(0)
}
