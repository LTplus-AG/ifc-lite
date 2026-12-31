// SPDX-License-Identifier: MPL-2.0
//! What an operand that gives no solid costs the boolean around it (#14734): a
//! reference that does not resolve, a type without a meshing branch, an empty
//! mesh. An operand that ends in an error still ends its item.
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
use super::bound::Bound;
use super::state::Steps;
use super::{BooleanMachine, Frame, Value};
use crate::processors::BooleanClippingProcessor;
use crate::scalar::{exact_axes_since, narrowing_mark, NarrowingMark};
use crate::{BoolOp, Mesh, Result};

/// What an operand, or a spine so far, has come to.
pub(super) enum Operand {
    /// A solid, what bounds the one in the file, and a per-axis bitmask
    /// (`1 << k`) of whether its leaf vertices narrowed from `f64` to `f32`
    /// without rounding.
    Solid(Value, Bound, u8),
    /// All of space, standing in for a lost operand in the hole of a cutter.
    /// Its loss is on record.
    Everything,
}

/// Recorder and narrowing marks captured before meshing a leaf operand.
pub(super) struct ReadMark {
    failures: usize,
    doubts: usize,
    narrowed: NarrowingMark,
}

impl ReadMark {
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn begin(recorder: &BooleanClippingProcessor) -> Self {
        Self {
            failures: recorder.failure_mark(),
            doubts: recorder.doubts(),
            narrowed: narrowing_mark(),
        }
    }
}

impl BooleanMachine {
    /// How many DIFFERENCEs have the current step or operand in their
    /// SecondOperand.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn differences(&self) -> usize {
        self.frames.iter().filter(|frame| matches!(frame, Frame::AfterStep { operator: BoolOp::Difference, .. })).count()
    }

    /// Whether a step that takes too much off its host would take too much off
    /// the item's: it cuts the hole of a cutter.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn cuts_a_hole(&self) -> bool {
        self.retained.is_none() && is_hole(self.differences())
    }

    /// Whether a step takes something off a cutter: taking too much off that
    /// only makes it cut less.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn trims_a_cutter(&self) -> bool {
        self.retained.is_none() && self.differences() % 2 == 1
    }

    /// Whether this is inside some solid step's SecondOperand. The item's own
    /// spine is not: it holds the host.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn in_second_operand(&self) -> bool {
        self.frames.iter().any(|frame| matches!(frame, Frame::AfterStep { .. }))
    }

    /// What stands in for an operand lost on record. `own`: its operator while
    /// it has no frame yet, `Unknown` otherwise and for a base.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn stand_in(&self, own: BoolOp) -> Operand {
        let around = self.differences() + usize::from(own == BoolOp::Difference);
        match self.retained.is_none() && is_hole(around) {
            true => Operand::Everything,
            false => Operand::Solid((Mesh::new(), true), Bound::ANYWHERE, 0),
        }
    }

    /// The operator of the operand being read, `Unknown` for a base as
    /// `leaf_operand` attributes it.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn operand_operator(&self) -> BoolOp {
        (self.frames.iter().rev())
            .find_map(|frame| match frame {
                Frame::AfterStep { operator, .. } => Some(*operator),
                Frame::AfterBase(_) | Frame::AfterBatch { .. } => Some(BoolOp::Unknown),
                _ => None,
            })
            .unwrap_or(BoolOp::Unknown)
    }

    /// Commit a meshed leaf operand, or take what stands in for it when it is
    /// empty. For a boolean operand, the spine checks whether the emptiness was
    /// explained or proven before choosing the same stand-in.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn finish_operand(
        &mut self,
        recorder: &BooleanClippingProcessor,
        (mesh, recorded): Value,
        mark: ReadMark,
    ) {
        let exact = exact_axes_since(mark.narrowed, mesh.vertex_count());
        self.value = Some(match self.cuts_a_hole() {
            true if mesh.is_empty() => {
                recorder.record_empty_operand(self.operand_operator(), recorded);
                Operand::Everything
            }
            // Only the hole of a cutter asks for its bound.
            true if recorder.doubts() == mark.doubts && !recorder.lost_since(mark.failures) => {
                let bound = Bound::of(&mesh, exact);
                Operand::Solid((mesh, recorded), bound, exact)
            }
            _ => Operand::Solid((mesh, recorded), Bound::ANYWHERE, exact),
        });
    }

    /// Go on after a step whose SecondOperand is lost: the log's last record.
    #[cold]
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn without_operand(&mut self, mut steps: Steps, operator: BoolOp, host: Mesh,
        recorder: &BooleanClippingProcessor) -> Result<()> {
        steps.bound = steps.bound.after(operator, Bound::ANYWHERE);
        match self.stand_in(operator) {
            Operand::Everything => {
                let mark = recorder.failure_mark().saturating_sub(1);
                self.with_everything(steps, operator, host, None, mark, recorder)
            }
            // INTERSECTION with nothing is nothing.
            Operand::Solid(nothing, _, _) if operator == BoolOp::Intersection => self.applied(steps, nothing),
            Operand::Solid(..) => self.applied(steps, (host, false)),
        }
    }

    /// A step in which the host (`steps.everything`), `second` (`None` when
    /// everything) or both are everything. `mark`: the failure log before
    /// `second`. `steps.bound` is already that of the result.
    #[cold]
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn with_everything(&mut self, mut steps: Steps, operator: BoolOp, host: Mesh, second: Option<Value>,
        mark: usize, recorder: &BooleanClippingProcessor) -> Result<()> {
        let result = match operator {
            BoolOp::Intersection if steps.everything => second,
            BoolOp::Intersection => Some((host, false)),
            _ => {
                // The host is gone, and what was recorded of it with it: one
                // cutter left out, one record.
                let lost = recorder.take_failures_since(mark);
                recorder.rewind_to(steps.mark);
                recorder.absorb_failures(lost);
                match operator {
                    BoolOp::Difference => Some((Mesh::new(), true)),
                    _ => None,
                }
            }
        };
        steps.everything = result.is_none();
        // Whether what is left is a loss on record is `result`'s own to say.
        steps.empty_explained = steps.everything;
        match result {
            Some(value) => self.applied(steps, value),
            None => {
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
