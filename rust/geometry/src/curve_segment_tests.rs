// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

fn samples(ifc: &str, id: u32) -> Vec<Point3<f64>> {
    let index = ifc_lite_core::build_entity_index(ifc);
    let mut decoder = EntityDecoder::with_index(ifc, index);
    let seg = decoder.decode_by_id(id).unwrap();
    sample_curve_segment(&seg, &mut decoder).expect("supported segment")
}

const HEADER: &str = "DATA;\n#1=IFCCARTESIANPOINT((0.,0.));\n#2=IFCDIRECTION((1.,0.));\n#3=IFCAXIS2PLACEMENT2D(#1,#2);\n";

#[test]
fn line_segment_runs_along_ref_direction() {
    let ifc = format!(
        "{HEADER}#4=IFCVECTOR(#2,1.);\n#5=IFCLINE(#1,#4);\n\
         #6=IFCCARTESIANPOINT((10.,5.));\n#7=IFCDIRECTION((0.,1.));\n#8=IFCAXIS2PLACEMENT2D(#6,#7);\n\
         #9=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(20.),#5);\nENDSEC;\n"
    );
    let p = samples(&ifc, 9);
    assert!((p[0] - Point3::new(10.0, 5.0, 0.0)).norm() < 1e-9);
    assert!((p.last().unwrap() - Point3::new(10.0, 25.0, 0.0)).norm() < 1e-9);
}

#[test]
fn circle_segment_follows_the_arc_not_the_chord() {
    // Quarter circle R = 100 starting at (0,0) heading +X, turning left:
    // ends at (100, 100); its midpoint is R(1−cos45°) off the chord.
    let ifc = format!(
        "{HEADER}#5=IFCCIRCLE(#3,100.);\n\
         #9=IFCCURVESEGMENT(.CONTINUOUS.,#3,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE({}),#5);\nENDSEC;\n",
        std::f64::consts::FRAC_PI_2 * 100.0
    );
    let p = samples(&ifc, 9);
    assert!((p.last().unwrap() - Point3::new(100.0, 100.0, 0.0)).norm() < 1e-6);
    let mid = p[p.len() / 2];
    let expected = Point3::new(100.0 * (std::f64::consts::FRAC_PI_4).sin(), 100.0 * (1.0 - std::f64::consts::FRAC_PI_4.cos()), 0.0);
    assert!((mid - expected).norm() < 0.05, "mid {mid:?} vs {expected:?}");
}

#[test]
fn negative_circle_length_turns_right() {
    let ifc = format!(
        "{HEADER}#5=IFCCIRCLE(#3,100.);\n\
         #9=IFCCURVESEGMENT(.CONTINUOUS.,#3,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE({}),#5);\nENDSEC;\n",
        -std::f64::consts::FRAC_PI_2 * 100.0
    );
    let end = *samples(&ifc, 9).last().unwrap();
    assert!((end - Point3::new(100.0, -100.0, 0.0)).norm() < 1e-6, "{end:?}");
}

#[test]
fn clothoid_matches_series_expansion() {
    // A = 100, L = 50: x ≈ L − L⁵/(40A⁴), y ≈ L³/(6A²) − L⁷/(336A⁶).
    let ifc = format!(
        "{HEADER}#5=IFCCLOTHOID(#3,100.);\n\
         #9=IFCCURVESEGMENT(.CONTINUOUS.,#3,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(50.),#5);\nENDSEC;\n"
    );
    let end = *samples(&ifc, 9).last().unwrap();
    let (l, a) = (50.0_f64, 100.0_f64);
    let x = l - l.powi(5) / (40.0 * a.powi(4));
    let y = l.powi(3) / (6.0 * a * a) - l.powi(7) / (336.0 * a.powi(6));
    assert!((end.x - x).abs() < 1e-4 && (end.y - y).abs() < 1e-4, "{end:?} vs ({x}, {y})");
}

#[test]
fn clothoid_incremental_integration_preserves_nonzero_and_reverse_stations() {
    let k = 1.0 / (2.0 * 100.0_f64.powi(2));
    for (from, to) in [(25.0, 75.0), (75.0, 25.0), (-25.0, 25.0)] {
        let mut sum = Vector2::zeros();
        for i in 0..100 {
            let a = from + (to - from) * i as f64 / 100.0;
            let b = from + (to - from) * (i + 1) as f64 / 100.0;
            sum += clothoid_interval(a, b, k, INTEGRATION_STEP_M);
        }
        let expected = clothoid_interval(0.0, to, k, INTEGRATION_STEP_M)
            - clothoid_interval(0.0, from, k, INTEGRATION_STEP_M);
        assert!((sum - expected).norm() < 1e-6, "{from} → {to}: {sum:?} vs {expected:?}");
    }
}
