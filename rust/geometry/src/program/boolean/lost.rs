// SPDX-License-Identifier: MPL-2.0
//! What an operand that gives no solid costs the boolean around it (#14115,
//! #14734): a reference that does not resolve, a type without a meshing
//! branch, a mesh that is empty or an error. Leaving out only that operand can
//! cut more from the host than the file does, so [`drop_level`] picks how much
//! of the cutter around it goes with it.
use super::state::Steps;
use super::{BooleanMachine, Frame, Value};
use crate::processors::BooleanClippingProcessor;
use crate::{BoolFailureReason, BoolOp, Error, Mesh, Point3, Result, Vector3};
use ifc_lite_core::DecodedEntity;

/// Something a loss can empty: an operand being read, or what the spine around
/// it has made of its own operands so far (`result`), whose later steps still
/// run.
struct Pending {
    /// The operand's frame, or the one that suspends the spine.
    frame: usize,
    /// The step's operator; `Unknown` for a base, which is read before any, as
    /// `leaf_operand` attributes it.
    operator: BoolOp,
    result: bool,
    /// The failure log before it.
    mark: usize,
}

/// What a lost operand takes with it.
pub(super) enum Loss {
    /// It belongs to the item's own spine, in no solid step's SecondOperand.
    Item,
    /// Only itself.
    Operand,
    /// Its spine's result so far. The caller empties that, on record.
    Result,
    /// Something further out, which is now empty with the loss on record.
    Outer,
}

impl BooleanMachine {
    /// What can be emptied, outermost first, from the first solid step's
    /// SecondOperand on. `own`: the operator of an operand without a frame.
    fn pending(&self, own: Option<BoolOp>) -> Vec<Pending> {
        let own_frame = self.frames.len();
        let mut pending = Vec::new();
        for (frame, operator, before, mark) in (self.frames.iter().enumerate())
            .filter_map(|(index, frame)| match frame {
                Frame::AfterStep { steps, operator, mark, .. } => Some((index, *operator, steps.mark, *mark)),
                Frame::AfterBase { mark, .. } | Frame::AfterBatch { mark, .. } => Some((index, BoolOp::Unknown, 0, *mark)),
                _ => None,
            })
            // The caller sees to these two: no mark is needed.
            .chain(own.map(|operator| (own_frame, operator, 0, 0)))
        {
            if operator != BoolOp::Unknown {
                pending.push(Pending { frame, operator, result: true, mark: before });
            }
            pending.push(Pending { frame, operator, result: false, mark });
        }
        // The item's own base and result hold the host: no loss empties them.
        let host = pending.iter().take_while(|item| item.result || item.operator == BoolOp::Unknown).count();
        pending.drain(..host);
        pending
    }

    /// Empty `pending`, and retract what was recorded inside it for ONE record
    /// of the loss.
    fn empty_pending(&mut self, pending: &Pending, reason: BoolFailureReason, recorder: &BooleanClippingProcessor) {
        recorder.rewind_to(pending.mark);
        for frame in self.frames.drain(pending.frame + 1..) {
            if let Frame::ExitPath(id) = frame {
                self.visited.remove(id);
            }
        }
        recorder.record_failure(pending.operator, reason);
        if !pending.result {
            self.value = Some((Mesh::new(), true));
        } else if let Some(Frame::AfterStep { mut steps, .. }) = self.frames.pop() {
            steps.accept((Mesh::new(), true));
            self.frames.push(Frame::Steps(steps));
        }
    }

    /// An operand that does not mesh inside a SecondOperand empties what
    /// [`drop_level`] picks: a solid step's SecondOperand, or the base or the
    /// result so far of a spine inside one. Its `Err` used to drop the element,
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
        self.empty_pending(&pending[drop_level(&pending)], reason, recorder);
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
    /// and empty it if that is further out than its own step. `own`: its
    /// operator while it has no frame yet. `recorded`: its loss is the log's
    /// last record; otherwise it goes down as `EmptyOperand`. The caller
    /// carries on with the others, whose records stay as they are.
    pub(super) fn lose(&mut self, own: Option<BoolOp>, recorded: bool, recorder: &BooleanClippingProcessor) -> Loss {
        let pending = self.pending(own);
        if self.retained.is_some() || pending.is_empty() {
            return Loss::Item;
        }
        let level = drop_level(&pending);
        if level + 1 == pending.len() {
            return Loss::Operand;
        }
        if own.is_some() && pending[level].frame == self.frames.len() {
            return Loss::Result;
        }
        let last = recorder.failure_mark().saturating_sub(usize::from(recorded));
        let reason = recorder.take_failures_since(last).pop().map_or(BoolFailureReason::EmptyOperand, |loss| loss.reason);
        self.empty_pending(&pending[level], reason, recorder);
        Loss::Outer
    }

    /// Go on after a step whose SecondOperand is lost, on record.
    pub(super) fn without_operand(&mut self, steps: Steps, operator: BoolOp, host: Mesh,
        recorder: &BooleanClippingProcessor) -> Result<()> {
        match self.lose(Some(operator), true, recorder) {
            Loss::Outer => Ok(()),
            Loss::Result => {
                // One record for the emptied spine, as `empty_pending` leaves.
                let lost = recorder.take_failures_since(recorder.failure_mark().saturating_sub(1));
                recorder.rewind_to(steps.mark);
                recorder.absorb_failures(lost);
                self.applied(steps, (Mesh::new(), true))
            }
            // INTERSECTION with nothing is nothing.
            _ if operator == BoolOp::Intersection => self.applied(steps, (Mesh::new(), true)),
            Loss::Item | Loss::Operand => self.applied(steps, (host, false)),
        }
    }

    /// Whether a DIFFERENCE step that takes too much off its host would take
    /// too much off the item's: it cuts the hole of a cutter.
    pub(super) fn cuts_a_hole(&self) -> bool {
        let around = differences(&self.pending(None));
        self.retained.is_none() && around > 0 && around % 2 != 1
    }

    /// What a plane clip leaves of `host`. A clip that empties it by a plane
    /// on one of its faces is taken back (`guard_against_full_host_removal`),
    /// but not off a cutter: that would then cut what the file does not.
    pub(super) fn clip_result(&self, host: Mesh, clipped: Mesh, point: Point3<f64>, normal: Vector3<f64>,
        recorder: &BooleanClippingProcessor) -> Mesh {
        if self.retained.is_none() && differences(&self.pending(None)) % 2 == 1 {
            return clipped;
        }
        recorder.guard_against_full_host_removal(host, clipped, point, normal)
    }
}

/// Which of `pending` (outermost first) a loss empties: the innermost whose
/// emptying cannot over-cut. Emptying a SecondOperand makes a DIFFERENCE's
/// result bigger and a UNION's or INTERSECTION's smaller; emptying a base or a
/// spine's result so far makes that spine's smaller. Every enclosing
/// DIFFERENCE (the operand sits in its SecondOperand) flips that.
/// The item may come out bigger (a cut left out), or smaller with no
/// DIFFERENCE around the operand (a solid left out), but never smaller through
/// a DIFFERENCE: `DIFFERENCE(host, DIFFERENCE(A, bad))` cuts nothing rather
/// than all of A, while a UNION with `c` still cuts `c`, whether that union is
/// around `bad`, around `DIFFERENCE(A, bad)` or a later step, in either order.
/// The outermost, a solid step's operand, always qualifies.
///
/// That is safe, not always least: which operand holds which is not looked at,
/// so a hole that is `INTERSECTION(B, bad)` takes its whole cutter along.
fn drop_level(pending: &[Pending]) -> usize {
    (0..pending.len())
        .rev()
        .find(|&level| {
            let flips = differences(&pending[..level]);
            let item = &pending[level];
            let bigger = (item.operator == BoolOp::Difference && !item.result) != (flips % 2 == 1);
            bigger || flips == 0
        })
        .unwrap_or(0)
}

/// How many DIFFERENCEs have their SecondOperand in `pending`.
fn differences(pending: &[Pending]) -> usize {
    pending.iter().filter(|item| item.operator == BoolOp::Difference && !item.result).count()
}
