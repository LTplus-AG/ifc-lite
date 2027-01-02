// SPDX-License-Identifier: MPL-2.0
//! Charge complete clothoids before integrating them (#15107).
use super::interval_steps;
use crate::{Error, Result};
use std::cell::Cell;

// At four subdivisions per metre, allow roughly 1,000 km per segment.
// Actual charges include the initial offset, rounding and at least two
// steps per station. Validation and repeated uses spend the same scan cap.
const SEGMENT_STEPS: usize = 1 << 22;
const SCAN_STEPS: usize = 8 * SEGMENT_STEPS;

thread_local! {
    static LEFT: Cell<Option<usize>> = const { Cell::new(None) };
}

/// Share a single clothoid allowance across a synchronous file scan on this
/// thread. Nested validation, profile walks and repeated axes all spend it.
pub fn with_alignment_sampling_budget<T>(sample: impl FnOnce() -> T) -> T {
    let _budget = scope();
    sample()
}

/// Standalone walks own their allowance. Inner walks leave the caller's
/// balance in place, including when an axis fails partway through.
pub(crate) fn scope() -> impl Drop {
    struct Scope(bool);
    impl Drop for Scope {
        fn drop(&mut self) {
            if self.0 {
                LEFT.set(None);
            }
        }
    }
    let outer = LEFT.get().is_none();
    if outer {
        #[cfg(test)]
        let steps = NEXT_LIMIT.take().unwrap_or(SCAN_STEPS);
        #[cfg(not(test))]
        let steps = SCAN_STEPS;
        LEFT.set(Some(steps));
    }
    Scope(outer)
}

/// A failure after another curve spent part of this scan's allowance
/// need not recur in a fresh scan. Don't memoize it on the decoder.
pub(crate) fn has_full_allowance() -> bool {
    LEFT.get().is_none_or(|remaining| remaining == SCAN_STEPS)
}

/// Repeat a walk this scan has already paid for. It costs at most as much
/// again, and must not refuse a curve the paid walk admitted.
pub(crate) fn repeat<T>(walk: impl FnOnce() -> T) -> T {
    let left = LEFT.replace(None);
    let result = walk();
    LEFT.set(left);
    result
}

pub(super) fn reserve(
    id: u32,
    start: f64,
    length: f64,
    step: f64,
    stations: impl Iterator<Item = f64>,
) -> Result<()> {
    // Refuse absurd lengths before even walking the stations. Include the
    // initial integral and the zero-width first interval in the exact count.
    if !start.is_finite()
        || !(start + length).is_finite()
        || !step.is_finite()
        || step <= 0.0
        || length.abs() > SEGMENT_STEPS as f64 * step
    {
        return Err(Error::geometry(format!(
            "Clothoid segment #{id} outside the integration limit ({SEGMENT_STEPS} steps)"
        )));
    }
    let mut steps = interval_steps(0.0, start, step);
    let mut previous = start;
    for station in stations {
        steps += interval_steps(previous, station, step);
        previous = station;
    }
    if steps > SEGMENT_STEPS {
        return Err(Error::geometry(format!(
            "Clothoid segment #{id} needs {steps} integration steps (limit {SEGMENT_STEPS})"
        )));
    }
    if let Some(left) = LEFT.get() {
        let remaining = left.checked_sub(steps).ok_or_else(|| {
            Error::geometry(format!(
                "Clothoid scan budget exceeded at segment #{id} ({steps} steps needed, {left} left)"
            ))
        })?;
        LEFT.set(Some(remaining));
    }
    Ok(())
}

// Count the actual Simpson subdivisions separately from the reservation.
// These tests detect both omitted charges and late refusal after integration.
#[cfg(test)]
thread_local! {
    static NEXT_LIMIT: Cell<Option<usize>> = const { Cell::new(None) };
    static INTEGRATED: Cell<usize> = const { Cell::new(0) };
}

#[cfg(test)]
pub(super) fn count_integrated(n: usize) {
    INTEGRATED.set(INTEGRATED.get() + n);
}

#[cfg(test)]
mod tests {
    use crate::sample_alignment_axes;

    // Of an 8 m segment: 8 steps to the start, 2 at station zero, then 8
    // intervals of 4.
    const PASS: usize = 8 + 2 + 8 * 4;

    fn scan(length: &str) -> crate::AlignmentSamplingReport {
        scan_uses(length, "#24,#24")
    }

    fn scan_uses(length: &str, uses: &str) -> crate::AlignmentSamplingReport {
        let data = format!(
            "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;DATA;
#1=IFCPROJECT('p',$,$,$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCCARTESIANPOINT((0.,0.));#13=IFCAXIS2PLACEMENT2D(#10,$);
#17=IFCCLOTHOID(#13,100.);
#24=IFCCURVESEGMENT(.CONTINUOUS.,#13,IFCLENGTHMEASURE(2.),IFCLENGTHMEASURE({length}),#17);
#25=IFCCOMPOSITECURVE(({uses}),.F.);
#26=IFCSHAPEREPRESENTATION($,'Axis',$,(#25));
#27=IFCPRODUCTDEFINITIONSHAPE($,$,(#26));
#28=IFCALIGNMENT('a',$,'Road',$,$,$,#27,$);
#29=IFCALIGNMENT('b',$,'Road',$,$,$,#27,$);
ENDSEC;END-ISO-10303-21;"
        );
        super::INTEGRATED.set(0);
        sample_alignment_axes(&data, Default::default()).unwrap()
    }

    #[test]
    fn issue_15107_extreme_segments_do_no_integration() {
        for length in ["1.E7", "-1.E7", "1.E300"] {
            let report = scan(length);
            assert_eq!(super::INTEGRATED.get(), 0);
            assert!(report.axes.is_empty());
            assert_eq!(report.diagnostics.len(), 2);
            assert!(report
                .diagnostics
                .iter()
                .all(|d| d.message.contains("integration limit")));
        }
    }

    #[test]
    fn issue_15107_initial_intervals_count_toward_the_segment_limit() {
        // The length alone fits exactly. The initial offset and first
        // zero-width interval put the full reservation ten steps over.
        let report = scan("1048576.");
        assert_eq!(super::INTEGRATED.get(), 0);
        assert!(report.axes.is_empty());
        assert_eq!(report.diagnostics.len(), 2);
        assert!(report.diagnostics[0]
            .message
            .contains("4194314 integration steps"));
    }

    #[test]
    fn issue_15107_charge_validation_and_every_use_across_axes() {
        // Each axis validates the ID once and draws both occurrences.
        super::NEXT_LIMIT.set(Some(5 * PASS));
        let report = scan("8.");
        assert_eq!(super::INTEGRATED.get(), 5 * PASS);
        assert_eq!(report.axes.len(), 1);
        assert_eq!(report.axes[0].express_id, 28);
        assert!(report
            .diagnostics
            .iter()
            .any(|d| { d.express_id == Some(29) && d.message.contains("Clothoid scan budget") }));

        assert_eq!(scan("8.").axes.len(), 2);
        assert_eq!(super::INTEGRATED.get(), 6 * PASS);
    }

    // The jump back between the two uses above makes the chords longer than
    // the curve. A single use is measurably shorter and needs a station map.
    #[test]
    fn issue_15022_an_exhausted_station_map_refuses_the_axis() {
        super::NEXT_LIMIT.set(Some(2 * PASS));
        let report = scan_uses("8.", "#24");
        assert_eq!(super::INTEGRATED.get(), 2 * PASS);
        assert!(report.axes.is_empty());
        assert!(report
            .diagnostics
            .iter()
            .any(|d| { d.express_id == Some(28) && d.message.contains("Clothoid scan budget") }));

        assert_eq!(scan_uses("8.", "#24").axes.len(), 2);
        assert_eq!(super::INTEGRATED.get(), 6 * PASS);
    }

    fn placement_model(tail: &str) -> String {
        format!(
            "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4X3'));ENDSEC;DATA;
#10=IFCCARTESIANPOINT((0.,0.));#13=IFCAXIS2PLACEMENT2D(#10,$);
#17=IFCCLOTHOID(#13,100.);
#24=IFCCURVESEGMENT(.CONTINUOUS.,#13,IFCLENGTHMEASURE(2.),IFCLENGTHMEASURE(8.),#17);
#25=IFCCOMPOSITECURVE((#24,#26),.F.);
#26=IFCCURVESEGMENT(.CONTINUOUS.,#13,IFCLENGTHMEASURE(2.),IFCLENGTHMEASURE({tail}),#17);
#30=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(1.),$,$,$,#25);
#31=IFCAXIS2PLACEMENTLINEAR(#30,$,$);
#32=IFCLINEARPLACEMENT($,#31,$);
#33=IFCLINEARPLACEMENT($,#31,$);
ENDSEC;END-ISO-10303-21;"
        )
    }

    #[test]
    fn issue_15107_rejected_basis_integrates_its_valid_prefix_only_once() {
        let data = placement_model("1.E7");
        let mut decoder = ifc_lite_core::EntityDecoder::new(&data);
        super::INTEGRATED.set(0);
        for id in [32, 33] {
            let node = decoder.decode_by_id(id).unwrap();
            assert!(crate::placement::resolve_chain(&node, &mut decoder).is_err());
            assert_eq!(super::INTEGRATED.get(), 42, "placement #{id}");
            assert!(decoder.get_placement_transform_cached(id).is_none());
        }
    }

    #[test]
    fn issue_15107_partial_scan_failure_does_not_poison_a_fresh_placement() {
        let data = placement_model("8.");
        let mut decoder = ifc_lite_core::EntityDecoder::new(&data);
        let first = decoder.decode_by_id(32).unwrap();
        let second = decoder.decode_by_id(33).unwrap();
        super::NEXT_LIMIT.set(Some(42));
        super::with_alignment_sampling_budget(|| {
            assert!(crate::placement::resolve_chain(&first, &mut decoder).is_err());
        });
        assert!(decoder.get_linear_basis_cached(25).is_none());
        assert!(crate::placement::resolve_chain(&second, &mut decoder).is_ok());
    }

    /// Reading the plan's own segments walks them once more than the chords do.
    #[test]
    fn a_placement_that_fits_the_allowance_is_not_refused_for_its_plan() {
        let data = placement_model("8.").replace("(#24,#26)", "(#24)").replace(
            "#30=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(1.),$,$,$,#25);",
            "#27=IFCDIRECTION((1.,0.));#28=IFCVECTOR(#27,1.);#29=IFCLINE(#10,#28);
#34=IFCCURVESEGMENT(.CONTINUOUS.,#13,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(8.),#29);
#35=IFCGRADIENTCURVE((#34),.F.,#25,$);
#30=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(1.),$,$,$,#35);",
        );
        let mut decoder = ifc_lite_core::EntityDecoder::new(&data);
        let node = decoder.decode_by_id(32).unwrap();
        // One walk for the chords, one for the map of their stations.
        super::NEXT_LIMIT.set(Some(2 * PASS));
        let placed = crate::placement::resolve_chain(&node, &mut decoder);
        assert!(placed.is_ok(), "{placed:?}");
        assert!(super::has_full_allowance(), "the allowance ends with its scan");
    }

    #[test]
    fn issue_15107_millimetre_exit_charges_physical_steps_in_both_directions() {
        // 1,045 m to the start, then 4,096 intervals of about 255 mm
        // in reverse. The old 0.25 mm rule exhausted the segment budget.
        let data = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4X3'));ENDSEC;DATA;
#1=IFCPROJECT('p',$,$,$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#10=IFCCARTESIANPOINT((0.,0.));#13=IFCAXIS2PLACEMENT2D(#10,$);
#17=IFCCLOTHOID(#13,1500000.);
#24=IFCCURVESEGMENT(.CONTINUOUS.,#13,IFCLENGTHMEASURE(1045000.),IFCLENGTHMEASURE(-1045000.),#17);
ENDSEC;END-ISO-10303-21;";
        let mut decoder = ifc_lite_core::EntityDecoder::new(data);
        let segment = decoder.decode_by_id(24).unwrap();
        super::INTEGRATED.set(0);
        let points = super::super::sample_curve_segment(&segment, &mut decoder).unwrap();
        assert_eq!(points.len(), 4097);
        assert_eq!(super::INTEGRATED.get(), 4180 + 2 + 4096 * 2);
    }
}
