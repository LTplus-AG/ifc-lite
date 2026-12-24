// SPDX-License-Identifier: MPL-2.0
//! What an operand that gives no solid costs the boolean around it (#14115,
//! #14734): a reference that does not resolve, a type without a meshing
//! branch, a mesh that is empty or an error.
//!
//! The file does not say what is missing, so it is taken as whatever cannot cut
//! too much. In a cutter that is nothing. In the hole of a cutter it is
//! [`Operand::Everything`]: a hole that is too large only makes its cutter cut
//! less. Every DIFFERENCE around the operand's SecondOperand flips that, and
//! UNION, INTERSECTION and DIFFERENCE carry it outwards as plain set algebra:
//! `DIFFERENCE(host, DIFFERENCE(A, lost))` cuts nothing rather than all of A,
//! `DIFFERENCE(host, UNION(DIFFERENCE(A, lost), C))` still cuts C, and a hole
//! `INTERSECTION(UNION(B, lost), C)` is C. The order of the operands of a UNION
//! or an INTERSECTION does not change the solid. With no DIFFERENCE around it a
//! lost solid is left out.
//!
//! A loss that is reached is recorded, and one that can change the solid leaves
//! at least one record in either order. How many there are, and for which
//! operand, can depend on the order: a step that no longer matters is not read.
use super::state::Steps;
use super::{BooleanMachine, Frame, Value};
use crate::processors::BooleanClippingProcessor;
use crate::{BoolFailureReason, BoolOp, Error, Mesh, Result};
use ifc_lite_core::DecodedEntity;

/// What an operand, or a spine so far, has come to.
pub(super) enum Operand {
    Solid(Value),
    /// All of space, standing in for a lost operand in the hole of a cutter.
    /// Its loss is on record.
    Everything,
}

impl BooleanMachine {
    /// How many DIFFERENCEs have the current step or operand in their
    /// SecondOperand.
    fn differences(&self) -> usize {
        self.frames.iter().filter(|frame| matches!(frame, Frame::AfterStep { operator: BoolOp::Difference, .. })).count()
    }

    /// Whether a step that takes too much off its host would take too much off
    /// the item's: it cuts the hole of a cutter.
    pub(super) fn cuts_a_hole(&self) -> bool {
        self.retained.is_none() && is_hole(self.differences())
    }

    /// Whether a step takes something off a cutter: taking too much off that
    /// only makes it cut less.
    pub(super) fn trims_a_cutter(&self) -> bool {
        self.retained.is_none() && self.differences() % 2 == 1
    }

    /// Whether this is inside some solid step's SecondOperand. The item's own
    /// spine is not: it holds the host.
    pub(super) fn in_second_operand(&self) -> bool {
        self.frames.iter().any(|frame| matches!(frame, Frame::AfterStep { .. }))
    }

    /// What stands in for an operand lost on record. `own`: its operator while
    /// it has no frame yet, `Unknown` otherwise and for a base.
    pub(super) fn stand_in(&self, own: BoolOp) -> Operand {
        let around = self.differences() + usize::from(own == BoolOp::Difference);
        match self.retained.is_none() && is_hole(around) {
            true => Operand::Everything,
            false => Operand::Solid((Mesh::new(), true)),
        }
    }

    /// The operand being read: its operator, `Unknown` for a base as
    /// `leaf_operand` attributes it, and the failure log before it.
    fn operand_frame(&self) -> (BoolOp, usize) {
        (self.frames.iter().rev())
            .find_map(|frame| match frame {
                Frame::AfterStep { operator, mark, .. } => Some((*operator, *mark)),
                Frame::AfterBase { mark, .. } | Frame::AfterBatch { mark, .. } => Some((BoolOp::Unknown, *mark)),
                _ => None,
            })
            .unwrap_or((BoolOp::Unknown, 0))
    }

    /// An operand that does not mesh inside a SecondOperand is lost, on ONE
    /// record. Its `Err` used to drop the element, host included (#14115). The
    /// item's own base (no solid step around it), a resource stop and a
    /// retained replay still propagate.
    pub(super) fn drop_operand(&mut self, error: Error, operand: &DecodedEntity, recorder: &BooleanClippingProcessor)
        -> Result<()> {
        if self.retained.is_some() || matches!(error, Error::ProgramStopped(_)) || !self.in_second_operand() {
            return Err(error);
        }
        crate::diag::diag_debug!(
            { operand = operand.id, error = %error, "boolean: operand could not be meshed, left out" }
            else {
                #[cfg(feature = "debug_geometry")]
                eprintln!("[ifc-lite][boolean] operand #{} not meshed, left out: {error}", operand.id);
            }
        );
        let (operator, mark) = self.operand_frame();
        recorder.rewind_to(mark);
        recorder.record_failure(operator, BoolFailureReason::UnsupportedOperand(operand.ifc_type.to_string()));
        self.value = Some(self.stand_in(BoolOp::Unknown));
        Ok(())
    }

    /// A leaf operand's mesh, or what stands in for it when that is empty. An
    /// operand that is a boolean and comes out empty is no loss: its own
    /// operands were read, and nothing is what they leave.
    pub(super) fn operand_meshed(&mut self, (mesh, recorded): Value, recorder: &BooleanClippingProcessor) {
        self.value = Some(if mesh.is_empty() && self.cuts_a_hole() {
            recorder.record_empty_operand(self.operand_frame().0, recorded);
            Operand::Everything
        } else {
            Operand::Solid((mesh, recorded))
        });
    }

    /// Go on after a step whose SecondOperand is lost: the log's last record.
    pub(super) fn without_operand(&mut self, steps: Steps, operator: BoolOp, host: Mesh,
        recorder: &BooleanClippingProcessor) -> Result<()> {
        match self.stand_in(operator) {
            Operand::Everything => {
                let mark = recorder.failure_mark().saturating_sub(1);
                self.with_everything(steps, operator, host, Operand::Everything, mark, recorder)
            }
            // INTERSECTION with nothing is nothing.
            Operand::Solid(nothing) if operator == BoolOp::Intersection => self.applied(steps, nothing),
            Operand::Solid(_) => self.applied(steps, (host, false)),
        }
    }

    /// A step in which the host (`steps.everything`), `second` or both are
    /// everything. `mark`: the failure log before `second`.
    pub(super) fn with_everything(&mut self, mut steps: Steps, operator: BoolOp, host: Mesh, second: Operand,
        mark: usize, recorder: &BooleanClippingProcessor) -> Result<()> {
        let result = match operator {
            BoolOp::Intersection if steps.everything => second,
            BoolOp::Intersection => Operand::Solid((host, false)),
            _ => {
                // The host is gone, and what was recorded of it with it: one
                // cutter left out, one record.
                let lost = recorder.take_failures_since(mark);
                recorder.rewind_to(steps.mark);
                recorder.absorb_failures(lost);
                match operator {
                    BoolOp::Difference => Operand::Solid((Mesh::new(), true)),
                    _ => Operand::Everything,
                }
            }
        };
        steps.everything = matches!(result, Operand::Everything);
        // Whether what is left is a loss on record is `result`'s own to say.
        steps.empty_recorded = steps.everything;
        match result {
            Operand::Solid(value) => self.applied(steps, value),
            Operand::Everything => {
                self.frames.push(Frame::Steps(steps));
                Ok(())
            }
        }
    }
}

/// Whether an operand with `differences` around it is the hole of a cutter, or
/// a hole in the hole of a hole.
fn is_hole(differences: usize) -> bool {
    differences > 0 && differences.is_multiple_of(2)
}
