// SPDX-License-Identifier: MPL-2.0
//! Small cuts wait until the other cuts of a spine are made, and are then made together or
//! left out (#16101, `small_cuts`). Only then it shows what they do to the part. And made
//! one by one, each would run over the triangles the ones before it left, and so would the
//! larger cuts that follow.
//!
//! They wait only where nothing but differences follows: these can be made in any order.
//! Before a union, and in a cutter, each is made where it stands. Only an item that is given
//! a place for them leaves any out, and only on its own spine.
use super::state::{Frame, Steps};
use super::{BooleanMachine, Operand};
use crate::processors::boolean::boolean_operator;
use crate::processors::boolean::small_cuts::{settle, Convex, Small};
use crate::processors::BooleanClippingProcessor;
use crate::{BoolOp, Mesh, Result};

/// The small cuts that wait, and the unit scale they were read with.
#[derive(Default)]
pub(super) struct Held {
    cuts: Vec<Small>,
    length_unit_scale: f64,
}

impl BooleanMachine {
    /// This item may leave small cuts out. Asked once, before the first step.
    pub(crate) fn may_leave_small_cuts_out(&mut self) {
        self.frames.insert(0, Frame::Held(Box::default()));
    }

    /// Whether this is the item's own spine, and the item may leave small cuts out.
    pub(super) fn leaves_small_cuts_out(&self) -> bool {
        let Some((Frame::Held(_), around)) = self.frames.split_first() else { return false };
        around.iter().all(|frame| matches!(frame, Frame::ExitPath(_)))
    }

    /// Whether a small cut that comes before the rest of `steps` can wait.
    pub(super) fn small_cuts_wait(&self, steps: &Steps) -> bool {
        !self.in_second_operand() && steps.nodes.iter().all(|node| matches!(boolean_operator(node), Ok(BoolOp::Difference)))
    }

    /// [`Self::small_cuts_wait`] was asked. Without `convex` the cut is made in the end.
    pub(super) fn hold(&mut self, cutter: Mesh, convex: Option<Convex>, length_unit_scale: f64) {
        let own = self.leaves_small_cuts_out();
        if !own && !matches!(self.frames.last(), Some(Frame::Held(_))) {
            self.frames.push(Frame::Held(Box::default()));
        }
        let place = if own { self.frames.first_mut() } else { self.frames.last_mut() };
        if let Some(Frame::Held(held)) = place {
            held.cuts.push(Small { cutter, convex });
            held.length_unit_scale = length_unit_scale;
        }
    }

    /// The spine is made but for these. Reads no source.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn settle_held(&mut self, held: Held, recorder: &BooleanClippingProcessor) -> Result<()> {
        if held.cuts.is_empty() {
            return Ok(());
        }
        self.value = Some(match self.take_value()? {
            Operand::Solid((mesh, explained), bound, _) => {
                let mesh = settle(recorder, mesh, held.cuts, held.length_unit_scale);
                Operand::Solid((mesh, explained), bound, 0)
            }
            everything => everything,
        });
        Ok(())
    }
}
