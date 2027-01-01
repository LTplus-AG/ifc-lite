// SPDX-License-Identifier: MPL-2.0
use super::*;
use std::f64::consts::{PI, TAU};

const ALL: [TessellationQuality; 5] = [
    TessellationQuality::Lowest,
    TessellationQuality::Low,
    TessellationQuality::Medium,
    TessellationQuality::High,
    TessellationQuality::Highest,
];

fn no_plan(_: &mut usize) -> Option<&mut FacePlan> {
    None
}

/// What a round face took on its own, before it followed its edges, with the
/// rounding of a span that is read from points.
fn of_a_face(span: f64, quality: TessellationQuality) -> [usize; 2] {
    let base = ((span + 1e-12) / (PI / 18.0)).ceil() as usize;
    [scale_segments(base, 6, 32, quality), scale_segments(base, 4, 48, quality)]
}

#[test]
fn finer_arcs_are_never_coarser_than_a_round_face_or_an_edge_14983() {
    for quality in ALL {
        for degrees in 1..=360 {
            let delta = f64::from(degrees) / 360.0 * TAU;
            let edge = arc_segments(delta, quality);
            let finer = lower_shell(|| vec![arc_segments(delta, quality)], no_plan);
            // No face plan: not a shell with round faces, so its own steps.
            assert_eq!(finer, [edge], "{degrees} degrees at {quality:?}");
            let _restore = Restore(STEPS.replace(Steps::Finer));
            let finer = arc_segments(delta, quality);
            if degrees <= 6 {
                assert_eq!(finer, edge, "a short arc of {degrees} degrees at {quality:?}");
                continue;
            }
            for other in [edge].into_iter().chain(of_a_face(delta, quality)) {
                assert!(finer >= other, "{degrees} degrees at {quality:?}: {finer} steps, not {other}");
            }
        }
    }
}

#[test]
fn a_rim_without_edge_points_has_the_steps_of_the_arc_across_it_14983() {
    for quality in ALL {
        for degrees in 1..=360 {
            let gap = f64::from(degrees) / 360.0 * TAU;
            let edge = gap_segments(gap, true, quality);
            assert_eq!(edge, gap_segments(gap, false, quality));
            let _restore = Restore(STEPS.replace(Steps::Finer));
            let (whole, part) = (gap_segments(gap, true, quality), gap_segments(gap, false, quality));
            assert!(part >= edge && whole >= part, "{degrees} degrees at {quality:?}: {edge}, {part}, {whole}");
            if degrees > 12 {
                assert_eq!(whole, arc_segments(gap, quality), "{degrees} degrees at {quality:?}");
            }
        }
    }
}

#[test]
fn a_shell_is_lowered_again_only_if_an_arc_took_finer_steps_14983() {
    let mut runs = 0;
    lower_shell(|| { runs += 1; vec![0] }, no_plan);
    assert_eq!(runs, 1, "no arc");
    lower_shell(|| { runs += 1; vec![arc_segments(1.0, TessellationQuality::Medium)] }, no_plan);
    assert_eq!(runs, 3, "arcs, but no round face that follows them");
}

#[test]
fn the_steps_are_put_back_also_after_a_panic_14983() {
    let quiet = std::panic::catch_unwind(|| lower_shell(|| -> Vec<usize> { panic!("expected by this test") }, no_plan));
    assert!(quiet.is_err());
    assert!(STEPS.get() == Steps::Edge);
}

#[test]
fn a_refusal_is_reported_once_however_often_a_shell_is_lowered_14983() {
    use crate::processors::advanced_face::{note_face_refused, take_face_refused};
    take_face_refused();
    for arcs in [false, true] {
        lower_shell(
            || {
                note_face_refused(&ifc_lite_core::IfcType::IfcAdvancedFace);
                if arcs { arc_segments(1.0, TessellationQuality::Medium); }
                vec![0]
            },
            no_plan,
        );
        assert_eq!(take_face_refused().len(), 1, "with arcs: {arcs}");
    }
}
