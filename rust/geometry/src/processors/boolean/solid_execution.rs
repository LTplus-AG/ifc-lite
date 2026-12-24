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
    /// Apply the step to `first` (the host so far) and `second` (the meshed
    /// operand). `lossless`: nothing was lost while either was meshed.
    ///
    /// The `bool` is true only when the result is empty and that needs no
    /// record of its own: an operand was dropped and that loss is on record, or
    /// the file describes nothing here. The second needs the kernel's word (a
    /// conforming cut within its budget, nothing recorded) on lossless operands:
    /// `INTERSECTION(B, C)` of two solids apart is empty as authored (#14799).
    pub(crate) fn evaluate(
        self,
        recorder: &BooleanClippingProcessor,
        first: Mesh,
        second: Mesh,
        second_explained: bool,
        lossless: bool,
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
        if self.operator == BoolOp::Difference
            && (quality_skips_small_cuts(self.quality) || self.skip_small_cuts)
            && cutter_below_skip_ratio(&first, &second)
        {
            return Ok((first, false));
        }
        let clipper = ClippingProcessor::with_unit_scale(self.length_unit_scale);
        let mark = recorder.failure_mark();
        let authored = |mesh: &Mesh| {
            mesh.is_empty() && lossless && !recorder.lost_since(mark) && !crate::kernel::budget::tripped()
        };
        match self.operator {
            BoolOp::Difference => {
                let (outcome, conforming) = clipper.subtract_operand_with_conformity(&first, &second);
                recorder.absorb_failures(clipper.take_failures());
                // A rejection keeps the host un-cut; any failure is on record above.
                let mesh = outcome.into_mesh().unwrap_or(first);
                let explained = conforming && authored(&mesh);
                Ok((mesh, explained))
            }
            BoolOp::Union => {
                let result = clipper.union_mesh(&first, &second);
                recorder.absorb_failures(clipper.take_failures());
                result.map(|m| (m, false))
            }
            BoolOp::Intersection => {
                let result = clipper.intersection_with_conformity(&first, &second);
                recorder.absorb_failures(clipper.take_failures());
                result.map(|(mesh, conforming)| {
                    let explained = conforming && authored(&mesh);
                    (mesh, explained)
                })
            }
            // The spine step records and returns before an unknown operator
            // reaches here; keep the host rather than panic.
            BoolOp::Unknown => Ok((first, false)),
        }
    }
}
