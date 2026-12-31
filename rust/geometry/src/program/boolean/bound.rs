// SPDX-License-Identifier: MPL-2.0
//! Where a hole of a cutter can lie at most, from its operands as they were
//! read (#14734).
//!
//! A cut that leaves something may have taken a thin part along, so what a later
//! step makes of the result proves nothing (`BooleanClippingProcessor::doubt`).
//! A box around the solid BEFORE the cut still holds: `B - x` lies in B whatever
//! x is and whatever the kernel made of it. If B and C lie apart, so do `B - x`
//! and C. No box is ever taken from the result of a step.
use crate::processors::boolean::closed_box;
use crate::scalar::EXACT_ALL;
use crate::{BoolOp, Mesh};

/// A box, as its lower and upper corner, around the solid the file describes.
/// Boxed so `Steps`, `Batch`, `Operand` and `Frame` pay one pointer instead of
/// 56 bytes inline when no bound is tracked (every non-hole operand).
/// `None`: it could lie anywhere.
pub(super) struct Bound(Option<Box<BoxBound>>);

struct BoxBound {
    corners: [[f64; 3]; 2],
    /// Per-axis bitmask (`1 << k`): set only when every vertex of the leaf
    /// operands on that axis narrowed from `f64` to `f32` without rounding, so
    /// touching `f32` endpoints prove true contact rather than a quantized
    /// overlap.
    exact: u8,
}

/// The box of a solid that is not there: it adds nothing to a UNION.
const NOWHERE: BoxBound = BoxBound {
    corners: [[f64::INFINITY; 3], [f64::NEG_INFINITY; 3]],
    exact: EXACT_ALL,
};

impl Bound {
    pub const ANYWHERE: Self = Self(None);

    /// Around a leaf operand that was read without a loss or a doubt.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn of(mesh: &Mesh, exact: u8) -> Self {
        // A solid without thickness has lost it to rounding.
        let Some(corners) = closed_box(mesh) else { return Self::ANYWHERE };
        if flat(&corners) {
            return Self::ANYWHERE;
        }
        Self(Some(Box::new(BoxBound { corners, exact })))
    }

    /// Around the solid after one step, given what bounds its SecondOperand.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn after(self, operator: BoolOp, second: Self) -> Self {
        Self(match (operator, self.0, second.0) {
            (BoolOp::Difference, first, _) => first,
            (BoolOp::Intersection, Some(mut a), Some(b)) => {
                combine(&mut a, &b, true);
                // Strict separation in f32 proves no authored overlap; touching
                // endpoints only do so when neither operand rounded on that axis.
                if empty(&a.corners, a.exact) {
                    *a = NOWHERE;
                }
                Some(a)
            }
            (BoolOp::Intersection, first, second) => first.or(second),
            (BoolOp::Union, Some(mut a), Some(b)) => {
                combine(&mut a, &b, false);
                Some(a)
            }
            _ => None,
        })
    }

    /// Whether the file is proven to describe nothing here.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn is_nowhere(&self) -> bool {
        self.0.as_deref().is_some_and(|b| b.corners[0][0] == f64::INFINITY)
    }
}

fn combine(a: &mut BoxBound, b: &BoxBound, intersect: bool) {
    for k in 0..3 {
        if intersect {
            a.corners[0][k] = a.corners[0][k].max(b.corners[0][k]);
            a.corners[1][k] = a.corners[1][k].min(b.corners[1][k]);
        } else {
            a.corners[0][k] = a.corners[0][k].min(b.corners[0][k]);
            a.corners[1][k] = a.corners[1][k].max(b.corners[1][k]);
        }
    }
    a.exact &= b.exact;
}

/// Whether the box has no volume.
fn flat([low, high]: &[[f64; 3]; 2]) -> bool {
    (0..3).any(|k| low[k] >= high[k])
}

/// Whether an intersection box is proven to have no authored volume.
fn empty([low, high]: &[[f64; 3]; 2], exact: u8) -> bool {
    (0..3).any(|k| low[k] > high[k] || ((exact & (1 << k)) != 0 && low[k] == high[k]))
}
