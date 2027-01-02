// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The extraction-level output bound for `SymbolicData` (#2937, #2938).
//!
//! Split out of `primitives.rs` for the same reason `item_walk.rs` is split
//! out of `items.rs`: that file is the WIRE SHAPE of the symbolic stream, and
//! this is the policy deciding how much of it one extraction may produce. A
//! reader auditing the bound should not have to read five primitive structs
//! to find it, and a reader adding a primitive should not have to step around
//! the bound.

use super::output_cap_types::{SymbolicTruncation, SymbolicTruncationReason};
use super::output_cap_validate::all_finite;
use super::primitives::{
    SymbolicCircle, SymbolicData, SymbolicFillArea, SymbolicGridAxis, SymbolicPolyline,
    SymbolicText,
};

#[path = "output_cap_room.rs"]
mod room;

#[cfg(test)]
#[path = "execution_tests.rs"]
pub(super) mod execution_tests;
#[cfg(test)]
#[path = "producer_finiteness_tests.rs"]
mod producer_finiteness_tests;

/// Upper bound on the total number of symbolic primitives one extraction may
/// emit, across every product in the file.
///
/// The per-item recursion bounds in `item_walk.rs` bound ONE top-level
/// representation item. `extract_symbolic_data` calls the walk once per item of
/// every plan-symbol representation of every product and
/// accumulates into one `SymbolicData`, so the file-level total was
/// `items x per-item bound` and nothing bounded the extraction (#2937).
/// Measured on a crafted acyclic DAG: 20,002,500 polylines and **2.74 GB RSS from a 1.13 MB upload**, linear in file size, on a path the HTTP server calls
/// with raw uploaded bytes (`apps/server/src/services/streaming.rs`).
///
/// Sized to sit well above real drawings rather than close to them. A flat
/// `IfcGeometricCurveSet` of 200,050 curves is legitimate (plan hatching, a
/// survey drawing, an imported DWG), and a nested block import reaching
/// 500,000 is too, so this leaves roughly 4x headroom over the largest known
/// legitimate case while still refusing the 20M one. Hitting it is reported,
/// never silent -- see [`SymbolicData::truncated`].
pub const MAX_SYMBOLIC_ELEMENTS: usize = 2_000_000;

/// Upper bound on the estimated heap footprint of one extraction's output.
///
/// [`MAX_SYMBOLIC_ELEMENTS`] alone is NOT a memory bound, because per-primitive
/// size is attacker-controlled: `SymbolicPolyline.points` and
/// `SymbolicText.content` have no length limit anywhere in the extractor, and
/// the fan-out attack re-emits ONE leaf up to the cap, cloning its point vector
/// every time. So the leaf is paid for once in the file and two million times
/// in RAM. Measured against a count-only cap, leaf point count the only knob:
///
///   leaf pts   fixture     emitted      peak RSS
///          2   0.15 MB   2,000,000        278 MB
///        512   1.07 MB   2,000,000       8.47 GB
///       1024   2.03 MB   2,000,000      16.70 GB
///
/// Linear, and six times worse than the 2.74 GB the count cap was written to
/// fix. A count cap tuned on a 2-point fixture measures the fixture, not the
/// bound.
///
/// Every append charges its own estimated footprint, so a file of few enormous
/// primitives and a file of many tiny ones are stopped at the same number of
/// BYTES -- but only for fields the charge actually includes, which is why
/// every variable-length field must be in the payload and not just the obvious
/// one.
///
/// Headroom, stated honestly rather than as "far above any real drawing": 256
/// MiB is ~33.5M charged payload units. The largest cited legitimate cases
/// (200,050 curves; ~500,000 simple polylines, roughly 40 MB) clear it by ~6x.
/// A DENSE vector import does not have that margin -- 100k contour polylines at
/// 2,000 points each is ~200M coordinates and WOULD be truncated. That is a
/// real drawing, and the honest position is that it degrades visibly (the
/// result says so) rather than silently, which is the difference this change is
/// about. Raise the constant if such a file turns up; do not assume it cannot.
pub const MAX_SYMBOLIC_BYTES: usize = 256 * 1024 * 1024;

/// Heap footprint charged for one emitted primitive.
///
/// Deliberately an ESTIMATE, and deliberately an over-estimate of the
/// per-primitive constant: `Vec`/`String` headers, capacity slack and allocator
/// rounding are real and a bound that ignores them is not a bound. Calibrated
/// against the measurements above, which work out at roughly 64 bytes of
/// fixed overhead plus 8 bytes per coordinate once allocator behaviour is
/// included.
const PRIMITIVE_OVERHEAD_BYTES: usize = 64;
/// Charged per `f32` coordinate or per byte of text.
const BYTES_PER_COORD: usize = 8;

/// The extraction's accumulator: a `SymbolicData` under construction, plus the
/// bound it is being built under.
///
/// The bound lives HERE and not on `SymbolicData` because `SymbolicData` is the
/// wire type -- it is serialized into the response and into the on-disk parse
/// cache. A policy knob on it would have to be `#[serde(skip)]` with a
/// hand-written `Default` to stop `SymbolicData::default()` truncating on its
/// first append, and every struct literal in the repo would break on the
/// private field. None of that buys anything: the cap is a property of the
/// EXTRACTION, and this is where extraction state belongs.
///
/// It also makes the seam real rather than conventional. During extraction the
/// vectors are reachable only through `push_*`, because the emitters hold an
/// accumulator and not a `SymbolicData`; the `pub` fields on the wire type are
/// then harmless, since nothing is emitting through them.
pub(super) struct SymbolicAccumulator {
    data: SymbolicData,
    fill_items: Vec<Option<u32>>,
    /// Lazy canonical target resolvers by the bits of their length scale, one
    /// for each length unit the file's projects use.
    mapping_routers: Vec<(u64, ifc_lite_geometry::GeometryRouter)>,
    /// Cap for this extraction. Injectable so a test can use 500 rather than
    /// building a fixture that emits two million primitives.
    pub(super) limit: usize,
    /// Refused appends, counted for tests. See [`Self::refusals`].
    #[cfg(test)]
    pub(super) refusals: usize,
    /// Invalid geometry caught here, distinct from capacity refusals (#14201).
    #[cfg(test)]
    invalid_appends: usize,
    /// Estimated heap footprint charged so far. See [`MAX_SYMBOLIC_BYTES`].
    bytes: usize,
    /// Byte bound for this extraction, injectable alongside `limit`.
    pub(super) byte_limit: usize,
    /// Revisits the WHOLE extraction may still charge, shared across items (#2937).
    pub(super) revisit_budget: u32,
    /// The most severe bound that fired, if any. See [`SymbolicAccumulator::record`].
    reason: Option<SymbolicTruncationReason>,
    /// Set only by the EXTRACTION bounds, never by a per-item one.
    ///
    /// These are two different questions and conflating them is a bug: "was
    /// content dropped anywhere" is what the caller must be told, while "must
    /// I stop walking the rest of the file" is true only when the accumulator
    /// itself is full. A deep or fan-heavy single item drops its own content
    /// and must NOT abandon every remaining product.
    exhausted: bool,
}

impl SymbolicAccumulator {
    /// Accumulator under the shipped cap.
    pub(super) fn new() -> Self {
        Self {
            data: SymbolicData::default(),
            fill_items: Vec::new(),
            mapping_routers: Vec::new(),
            limit: MAX_SYMBOLIC_ELEMENTS,
            bytes: 0,
            byte_limit: MAX_SYMBOLIC_BYTES,
            revisit_budget: super::item_walk::MAX_ITEM_REVISITS,
            reason: None,
            exhausted: false,
            #[cfg(test)]
            refusals: 0,
            #[cfg(test)]
            invalid_appends: 0,
        }
    }

    /// The router for symbols in `unit_scale`, made once and only if mapped symbols occur.
    pub(super) fn mapping_router(&mut self, unit_scale: f64) -> &ifc_lite_geometry::GeometryRouter {
        let (bits, routers) = (unit_scale.to_bits(), &mut self.mapping_routers);
        let known = routers.iter().position(|(scale, _)| *scale == bits).unwrap_or_else(|| {
            routers.push((bits, ifc_lite_geometry::GeometryRouter::with_scale(unit_scale)));
            routers.len() - 1
        });
        &self.mapping_routers[known].1
    }

    /// Is the accumulator full, or its execution terminal? The walk and scan
    /// read THIS to stop early. A per-item bound marks truncation WITHOUT setting
    /// this, so one deep item does not abandon every later product.
    pub(super) fn is_exhausted(&self) -> bool {
        self.exhausted || ifc_lite_geometry::resource::is_stopped()
    }

    /// Record that a per-item bound dropped content. Called by the walk, which
    /// is the only place that knows a bound fired -- refusing to append is not
    /// the same event and would report the wrong reason.
    pub(super) fn note_item_bound(&mut self, reason: SymbolicTruncationReason) {
        self.record(reason);
    }

    /// Charge one revisit against the extraction-wide pool (#2937); `false` means spent.
    pub(super) fn charge_revisit(&mut self) -> bool {
        self.revisit_budget
            .checked_sub(1)
            .map(|left| self.revisit_budget = left)
            .is_some()
    }

    /// Keep the MOST SEVERE reason, not the first.
    ///
    /// First-wins is right within a bound class -- the second refusal at the
    /// same cap is the same event continuing -- and wrong ACROSS classes. A
    /// per-item bound firing on the first product is ordinary; the whole-output
    /// cap firing later is the DoS-scale event, and scan order is
    /// attacker-controlled. First-wins therefore let a file that blew the
    /// 2,000,000-element ceiling report the mild `item-revisits` instead, with
    /// its numeric limit dropped, purely because an unrelated item truncated
    /// earlier in the file.
    fn record(&mut self, reason: SymbolicTruncationReason) {
        let severity = |r: SymbolicTruncationReason| match r {
            SymbolicTruncationReason::ElementCount | SymbolicTruncationReason::OutputBytes => 1,
            SymbolicTruncationReason::ItemDepth
            | SymbolicTruncationReason::ItemRevisits
            | SymbolicTruncationReason::ItemCycle => 0,
        };
        match self.reason {
            Some(existing) if severity(existing) >= severity(reason) => {}
            _ => self.reason = Some(reason),
        }
    }

    /// Total primitives emitted so far, across every collection.
    pub(super) fn len(&self) -> usize {
        self.data.len()
    }

    /// Would appending a primitive of `payload` units exceed either bound?
    ///
    /// Two bounds, and the honest reason is NOT symmetry. Bytes alone would do
    /// as a memory bound: every append charges at least
    /// `PRIMITIVE_OVERHEAD_BYTES`, so 256 MiB caps a tiny-primitive flood at
    /// ~4.2M anyway. The count bound earns its place differently -- its
    /// constant is sized on drawing semantics (4x the largest legitimate case)
    /// and it bounds the per-primitive costs downstream of this crate that a
    /// byte estimate does not govern: JSON serialization, cache writes, and
    /// client-side render setup are per-ELEMENT, not per-byte.
    fn exceeded_by(&self, payload: usize) -> Option<SymbolicTruncationReason> {
        if self.len() >= self.limit {
            return Some(SymbolicTruncationReason::ElementCount);
        }
        if self.bytes + PRIMITIVE_OVERHEAD_BYTES + payload * BYTES_PER_COORD > self.byte_limit {
            return Some(SymbolicTruncationReason::OutputBytes);
        }
        None
    }

    /// Charge an accepted append against the byte budget.
    fn charge(&mut self, payload: usize) {
        self.bytes += PRIMITIVE_OVERHEAD_BYTES + payload * BYTES_PER_COORD;
    }

    /// The one place an append is accepted or refused.
    ///
    /// Every `push_*` differs only in its payload charge and its target vector;
    /// the decision (does this fit, which bound did it break, mark exhausted) is
    /// identical. Keeping it in five copies is how `push_text` came to omit
    /// `alignment` from its payload and under-count the byte bound by 13.5x, so
    /// a sixth primitive must not have to re-derive the block to get it right.
    fn try_push<F>(&mut self, payload: usize, valid: bool, push: F)
    where
        F: FnOnce(&mut SymbolicData),
    {
        // Execution stops are source-owned, not malformed input or truncation.
        if ifc_lite_geometry::resource::check_current().is_err() {
            return;
        }
        #[cfg(test)]
        if !valid {
            self.invalid_appends += 1;
        }
        if valid {
            if let Some(reason) = self.exceeded_by(payload) {
                self.record(reason);
                self.exhausted = true;
                #[cfg(test)]
                {
                    self.refusals += 1;
                }
            } else {
                self.charge(payload);
                push(&mut self.data);
            }
        }
    }

    /// Append a grid axis unless the extraction has hit its cap.
    pub(super) fn push_grid_axis(&mut self, axis: SymbolicGridAxis) {
        // `tag` comes from the file. Grid extraction is top-level and
        // file-bounded so it has no fan-out amplifier, but an uncharged
        // heap field is the same class of hole as `alignment` was.
        let payload = axis.tag.len();
        self.try_push(payload, all_finite(&axis.endpoints), |data| {
            data.grid_axes.push(axis)
        });
    }

    /// Append a polyline unless the extraction has hit its cap.
    pub(super) fn push_polyline(&mut self, mut polyline: SymbolicPolyline) {
        let payload =
            polyline.points.len() + polyline.ifc_type.len() + polyline.representation.len();
        self.try_push(payload, all_finite(&polyline.points), |data| {
            polyline.points.shrink_to_fit(); // Only what was charged for.
            data.polylines.push(polyline)
        });
    }

    /// Append a circle unless the extraction has hit its cap.
    ///
    /// Re-checks finiteness here — the single chokepoint every circle push
    /// feeds through — rather than trusting the caller: `items.rs` validates
    /// only the LOCAL center before transforming it, so a malformed ambient
    /// placement can still turn a finite local point into a non-finite one.
    pub(super) fn push_circle(&mut self, circle: SymbolicCircle) {
        let valid = all_finite(&[circle.center_x, circle.center_y, circle.radius]);
        let payload = 8 + circle.ifc_type.len() + circle.representation.len();
        self.try_push(payload, valid, |data| data.circles.push(circle));
    }

    /// Append a text annotation unless the extraction has hit its cap.
    pub(super) fn push_text(&mut self, text: SymbolicText) {
        // alignment is read straight from IfcTextLiteralWithExtent's
        // BoxAlignment attribute with no length bound, and text literals are
        // dispatched INSIDE the fan-out walk, so it is cloned on every
        // emission. Omitting it made the byte bound a 13.5x under-count:
        // 800,100 texts charged 54.9 MB while the process held 3.45 GB and
        // `truncated` stayed None.
        let payload = text.content.len()
            + text.alignment.len()
            + text.ifc_type.len()
            + text.representation.len();
        self.try_push(payload, all_finite(&[text.x, text.y]), |data| {
            data.texts.push(text)
        });
    }

    /// Append a filled region unless the extraction has hit its cap.
    #[cfg(test)]
    pub(super) fn push_fill(&mut self, fill: SymbolicFillArea) {
        self.push_fill_with_provenance(fill, None);
    }

    pub(super) fn push_fill_with_provenance(
        &mut self,
        mut fill: SymbolicFillArea,
        item: Option<u32>,
    ) {
        let before = self.data.fills.len();
        let payload = std::mem::size_of::<Option<u32>>()
            + fill.points.len()
            + fill.holes_offsets.len()
            + fill.ifc_type.len()
            + fill.representation.len();
        self.try_push(payload, all_finite(&fill.points), |data| {
            fill.points.shrink_to_fit(); // As for a polyline.
            data.fills.push(fill)
        });
        if self.data.fills.len() > before {
            self.fill_items.push(item);
        }
    }

    pub(super) fn into_provenance(
        self,
    ) -> Result<super::SymbolicDataWithProvenance, ifc_lite_core::resource_stop::ProgramStop> {
        let (data, items) = self.finish()?;
        Ok(super::SymbolicDataWithProvenance::new(data, items))
    }

    /// Finish, stamping the diagnostics field iff an append was ever refused.
    #[cfg(test)]
    pub(super) fn into_data(
        self,
    ) -> Result<SymbolicData, ifc_lite_core::resource_stop::ProgramStop> {
        self.finish().map(|(data, _)| data)
    }

    // Publish data and provenance together. A terminal source owns the error;
    // neither an earlier prefix nor fallback-origin geometry may escape (#7914).
    fn finish(
        mut self,
    ) -> Result<(SymbolicData, Vec<Option<u32>>), ifc_lite_core::resource_stop::ProgramStop> {
        ifc_lite_geometry::resource::check_current()?;
        if let Some(reason) = self.reason {
            let emitted = self.data.len();
            let limit = match reason {
                SymbolicTruncationReason::ElementCount => Some(self.limit),
                SymbolicTruncationReason::OutputBytes => Some(self.byte_limit),
                // These count revisits and depth, not primitives, so
                // reporting one next to a primitive `emitted` would invite
                // the reader to compare two numbers in different units.
                SymbolicTruncationReason::ItemDepth
                | SymbolicTruncationReason::ItemRevisits
                | SymbolicTruncationReason::ItemCycle => None,
            };
            self.data.truncated = Some(SymbolicTruncation {
                reason,
                emitted,
                limit,
            });
        }
        Ok((self.data, self.fill_items))
    }
}
