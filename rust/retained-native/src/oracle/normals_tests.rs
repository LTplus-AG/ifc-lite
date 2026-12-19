// SPDX-License-Identifier: MPL-2.0
//! #14048 (B259): a degenerate sweep has no source normal. `signum` cannot carry the check:
//! `0.0.signum()` is 1 and NaN passes `== 0.`, so these used to emit surfaces.
use super::*;

const WALL: &str = include_str!("../../../../tests/fixtures/synthetic-retained/m4-band-appearance.ifc");

fn source(text: &str) -> AnalyticExtrusion {
    let sources = ifc_lite_processing::extract_analytic_quantity_sources(text.as_bytes(), None);
    sources.extrusion_definitions.sources[0].source.clone()
}
fn circle() -> AnalyticExtrusion {
    source(&WALL.replace("IFCRECTANGLEPROFILEDEF(.AREA.,$,#17,2.,0.6)", "IFCCIRCLEPROFILEDEF(.AREA.,$,#17,0.3)"))
}
fn with_arcs(mut source: AnalyticExtrusion, edit: impl Fn(&mut f64, &mut f64)) -> AnalyticExtrusion {
    for boundary in &mut source.profile.as_mut().unwrap().loops {
        for segment in &mut boundary.segments {
            if let AnalyticCurveSegment::Arc { radius, sweep_angle, .. } = segment { edit(radius, sweep_angle); }
        }
    }
    source
}

#[test]
fn issue_14048_a_direction_in_the_profile_plane_has_no_caps() {
    assert!(extrusion(&source(WALL), &IDENTITY).is_some(), "the authored wall has source normals");
    // A side wall parallel to the direction already had no normal; a diagonal one and an arc
    // wall do, so only the sweep check can refuse these.
    for (profile, axis) in [(source(WALL), [0.6, 0.8, 0.]), (circle(), [1., 0., 0.]), (circle(), [f64::NAN, 0., 0.])] {
        let mut flat = profile;
        flat.axis_unit_vector = Some(axis);
        assert!(extrusion(&flat, &IDENTITY).is_none(), "{axis:?} sweeps no solid");
    }
}

#[test]
fn issue_14048_a_zero_or_nonfinite_arc_has_no_wall() {
    assert!(extrusion(&circle(), &IDENTITY).is_some(), "the authored circle has source normals");
    for (r, sweep) in [(0.3, 0.), (0.3, f64::NAN), (0., std::f64::consts::TAU), (-0.3, std::f64::consts::TAU)] {
        let bad = with_arcs(circle(), |radius, sweep_angle| { *radius = r; *sweep_angle = sweep; });
        assert!(extrusion(&bad, &IDENTITY).is_none(), "radius {r}, sweep {sweep}");
    }
}

#[test]
fn issue_14048_a_disk_needs_a_radius_and_a_sweeping_directrix() {
    let line = AnalyticCurveSegment::Line { start: [0.; 3], end: [1., 0., 0.] };
    let arc = |sweep_angle| AnalyticCurveSegment::Arc {
        center: [0.; 3], normal: [0., 0., 1.], x_axis: [1., 0., 0.], radius: 2., start_angle: 0., sweep_angle };
    assert!(disk(std::slice::from_ref(&line), 0.1, Some(0.05)).is_some());
    assert!(disk(&[arc(1.)], 0.1, None).is_some());
    for (segment, radius, inner) in [(line.clone(), 0., None), (line.clone(), f64::NAN, None),
        (line.clone(), 0.1, Some(0.2)), (line, 0.1, Some(0.)), (arc(0.), 0.1, None), (arc(f64::NAN), 0.1, None)] {
        assert!(disk(std::slice::from_ref(&segment), radius, inner).is_none(), "{segment:?} r={radius} inner={inner:?}");
    }
}
