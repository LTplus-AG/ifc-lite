// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Decoder-free numerical step for the solid/solid boolean policy. Inputs are
//! the already-meshed host and operand; source walking, half-spaces and
//! grouped polygonal cutters keep their own semantics.
//!
//! The exact kernel has no operand-size cap. The old unconditional
//! `SolidSolidDifferenceSkipped` short-circuit meant every CSG primitive cut
//! (issue #780 bath, any `IfcCsgSolid` with a solid cutter) silently rendered
//! as the uncut host even when the operands were trivially small.

use super::authored_emptiness::leaves_nothing;
use super::cut_heuristics::{cutter_below_skip_ratio, quality_skips_small_cuts};
use super::BooleanClippingProcessor;
use crate::diagnostics::BoolOp;
use crate::{ClippingProcessor, Mesh, Result, TessellationQuality};

/// The complete policy read by one solid/solid numerical step.
#[derive(Debug, Clone, Copy)]
pub(crate) struct SolidBooleanPlan {
    /// `Difference`, `Union` or `Intersection`.
    pub(crate) operator: BoolOp,
    pub(crate) length_unit_scale: f64,
    pub(crate) quality: TessellationQuality,
    pub(crate) skip_small_cuts: bool,
}

impl SolidBooleanPlan {
    /// Whether a preview tier or the per-build switch leaves this small cut out (#1286).
    pub(crate) fn leaves_out(&self, first: &Mesh, second: &Mesh) -> bool {
        self.operator == BoolOp::Difference
            && (quality_skips_small_cuts(self.quality) || self.skip_small_cuts)
            && cutter_below_skip_ratio(first, second)
    }

    /// Apply the step to `first` (the host so far) and `second` (the meshed
    /// operand). `certain`: nothing was lost or in doubt while either was
    /// meshed; asked only about an empty result, as it may read a long log.
    ///
    /// The `bool` is true only when the result is empty and that needs no
    /// record of its own: an operand was dropped and that loss is on record, or
    /// the file describes nothing here, like `INTERSECTION(B, C)` of two solids
    /// apart (#14799). The second needs certain operands that prove it by
    /// themselves; the kernel's empty result does not.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(crate) fn evaluate(
        self,
        recorder: &BooleanClippingProcessor,
        first: Mesh,
        second: Mesh,
        second_explained: bool,
        exact: u8,
        certain: &dyn Fn() -> bool,
    ) -> Result<(Mesh, bool)> {
        if second.is_empty() {
            recorder.record_empty_operand(self.operator, second_explained);
            return Ok(if self.operator == BoolOp::Intersection {
                // Emptied by an operand that is explained or now on record.
                (Mesh::new(), true)
            } else {
                (first, false)
            });
        }
        // Small-cut skip: a cutter far smaller than its host (a steel
        // cope/notch, a small detail recess) costs a full exact subtract --
        // the dominant load-time cost on boolean-heavy steel -- for a
        // barely-visible change. Dropping it renders the host un-cut and
        // recovers Manifold-class load times. Enabled either by a preview
        // tessellation tier (Lowest/Low) OR by the per-build `skip_small_cuts`
        // field, which the viewer turns on WITHOUT dropping to a preview tier
        // so curves stay full-density while the tiny cuts are skipped (#1286).
        // With neither set (the default), EVERY cut runs.
        if self.leaves_out(&first, &second) {
            return Ok((first, false));
        }
        let clipper = ClippingProcessor::with_unit_scale(self.length_unit_scale);
        let mark = recorder.failure_mark();
        let result = match self.operator {
            // A rejection keeps the host un-cut; any failure is on record below.
            BoolOp::Difference => match clipper.subtract_operand(&first, &second).into_mesh() {
                Some(cut) => Ok(cut),
                None => {
                    recorder.absorb_failures(clipper.take_failures());
                    return Ok((first, false));
                }
            },
            BoolOp::Union => clipper.union_mesh(&first, &second),
            BoolOp::Intersection => clipper.intersection_mesh(&first, &second),
            // The spine step records and returns before an unknown operator
            // reaches here; keep the host rather than panic.
            BoolOp::Unknown => return Ok((first, false)),
        };
        recorder.absorb_failures(clipper.take_failures());
        let mesh = result?;
        let authored = mesh.is_empty() && !recorder.lost_since(mark) && certain()
            && leaves_nothing(&first, &second, self.operator, exact);
        Ok((mesh, authored))
    }
}
