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

const MEDIUM: TessellationQuality = TessellationQuality::Medium;

fn no_plan(_: &mut usize) -> Option<ShellFace<'_>> {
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
            // No face plan: no face came out round, so the steps of the edges.
            for round in [false, true] {
                let steps = lower_shell(round, quality, || vec![arc_segments(delta, quality)], no_plan);
                assert_eq!(steps, (vec![edge], false), "{degrees} degrees at {quality:?}");
            }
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
            let edge = gap_segments(gap, true, true, quality);
            assert_eq!(edge, gap_segments(gap, false, false, quality));
            let _restore = Restore(STEPS.replace(Steps::Finer));
            let (whole, part) = (gap_segments(gap, true, true, quality), gap_segments(gap, false, false, quality));
            assert!(part >= edge && whole >= part, "{degrees} degrees at {quality:?}: {edge}, {part}, {whole}");
            if degrees > 12 {
                assert_eq!(whole, arc_segments(gap, quality), "{degrees} degrees at {quality:?}");
            }
        }
    }
}

#[test]
fn a_shell_is_lowered_again_only_if_an_arc_took_finer_steps_14983() {
    for (round, arc, expected) in [(true, None, 1), (true, Some(1.0), 2), (false, Some(1.0), 1)] {
        let mut runs = 0;
        lower_shell(round, MEDIUM, || { runs += 1; vec![arc.map_or(0, |arc| arc_segments(arc, MEDIUM))] }, no_plan);
        assert_eq!(runs, expected, "on a round surface: {round}, arc: {arc:?}");
    }
}

#[test]
fn the_steps_are_put_back_also_after_a_panic_14983() {
    let quiet = std::panic::catch_unwind(|| lower_shell(true, MEDIUM, || -> Vec<usize> { panic!("expected by this test") }, no_plan));
    assert!(quiet.is_err());
    assert!(STEPS.get() == Steps::Edge);
}

#[test]
fn a_refusal_is_reported_once_however_often_a_shell_is_lowered_14983() {
    use crate::processors::advanced_face::{note_face_refused, take_face_refused};
    take_face_refused();
    for arcs in [false, true] {
        lower_shell(
            true,
            MEDIUM,
            || {
                note_face_refused(&ifc_lite_core::IfcType::IfcAdvancedFace);
                if arcs { arc_segments(1.0, MEDIUM); }
                vec![0]
            },
            no_plan,
        );
        assert_eq!(take_face_refused().len(), 1, "with arcs: {arcs}");
    }
}

/// The same angle as a literal, in radians from degrees, read from two points in
/// every direction, and one step of f64 to either side.
fn readings(degrees: f64) -> Vec<f64> {
    let exact = degrees / 360.0 * TAU;
    let mut all = vec![exact, degrees.to_radians()];
    for turn in 0..360 {
        let (from, to) = (f64::from(turn).to_radians(), (f64::from(turn) + degrees).to_radians());
        all.push((to.sin().atan2(to.cos()) - from.sin().atan2(from.cos())).rem_euclid(TAU));
    }
    all.extend(all.clone().into_iter().flat_map(|a| [a.next_down(), a.next_up()]));
    assert!(all.iter().any(|a| *a > exact) && all.iter().any(|a| *a < exact));
    all
}

#[test]
fn an_angle_on_a_limit_takes_the_same_steps_however_it_was_read_14983() {
    let _restore = Restore(STEPS.replace(Steps::Finer));
    for quality in ALL {
        for read in readings(6.0) {
            assert_eq!(arc_segments(read, quality), scale_segments(1, 2, 32, quality), "{read} at {quality:?}");
        }
        for read in readings(12.0) {
            for whole in [false, true] {
                assert_eq!(gap_segments(read, whole, false, quality), scale_segments(1, 1, 32, quality), "{read} at {quality:?}");
            }
            // Nothing else would divide a rim that no edge runs along.
            assert_eq!(gap_segments(read, true, true, quality), scale_segments(2, 6, 48, quality), "{read} at {quality:?}");
        }
        // Every other limit: a whole number of ten-degree steps.
        for tens in 1..=36_u8 {
            let steps = scale_segments(usize::from(tens) + 1, 6, 48, quality);
            for read in readings(f64::from(tens) * 10.0) {
                let read = if tens == 36 && read < PI { read + TAU } else { read };
                assert_eq!(arc_segments(read, quality), steps, "{read} at {quality:?}");
            }
        }
    }
    assert!(arc_segments(6.01_f64.to_radians(), MEDIUM) > 2 && gap_segments(12.01_f64.to_radians(), false, false, MEDIUM) > 1);
}

#[test]
fn an_angle_that_is_no_number_keeps_the_steps_of_an_edge_14983() {
    for angle in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let edge = (arc_segments(angle, MEDIUM), gap_segments(angle, true, true, MEDIUM));
        let _restore = Restore(STEPS.replace(Steps::Finer));
        assert_eq!((arc_segments(angle, MEDIUM), gap_segments(angle, true, true, MEDIUM)), edge, "{angle}");
        assert!(STEPS.get() == Steps::Finer, "{angle} took no finer steps");
        assert!(round_base(angle) >= 1);
    }
}

#[test]
fn a_fallback_counts_once_however_often_a_shell_is_lowered_14983() {
    use crate::trial_counts::{held, note, Fallback};
    for arcs in [false, true] {
        let outer = Trial::start();
        lower_shell(
            true,
            MEDIUM,
            || {
                note(Fallback::Stuck);
                note(Fallback::Untrimmed);
                if arcs { arc_segments(1.0, MEDIUM); }
                vec![0]
            },
            no_plan,
        );
        assert_eq!(held(), Some([1, 0, 1, 0]), "with arcs: {arcs}");
        outer.discard();
    }
}

#[test]
fn only_surfaces_that_give_a_round_face_are_round_14983() {
    let content = "#1=IFCPLANE($);\n#2=IFCCYLINDRICALSURFACE($,1.);\n#3=IFCSURFACEOFREVOLUTION($,$,$);\n\
        #4=IFCRECTANGULARTRIMMEDSURFACE(#3,0.,1.,0.,1.,.T.,.T.);\n#5=IFCCURVEBOUNDEDSURFACE(#4,(),.T.);\n\
        #6=IFCCURVEBOUNDEDSURFACE(#2,(),.T.);\n#7=IFCCURVEBOUNDEDSURFACE(#7,(),.T.);\n\
        #11=IFCADVANCEDFACE((),#1,.T.);\n#12=IFCADVANCEDFACE((),#2,.T.);\n#13=IFCADVANCEDFACE((),#3,.T.);\n\
        #14=IFCADVANCEDFACE((),#4,.T.);\n#15=IFCFACESURFACE((),#5,.T.);\n#16=IFCFACESURFACE((),#6,.T.);\n\
        #17=IFCADVANCEDFACE((),#7,.T.);\n#18=IFCADVANCEDFACE((),#99,.T.);\n#19=IFCFACE((#99));\n";
    let mut decoder = EntityDecoder::new(content);
    let round: Vec<u32> = (11..=20).filter(|&id| is_on_round_surface(id, &mut decoder)).collect();
    assert_eq!(round, [12, 13, 14, 15]);
}
