// SPDX-License-Identifier: MPL-2.0

use super::*;
use ifc_lite_core::build_entity_index;

/// 50 m line east, 100 m left arc of R 200, 80 m clothoid (A 150) walked from
/// its parent's 0, then the same arc walked backwards (a right turn), each with
/// a placement of its own. `#90` is the composite; `tail` adds segments to it.
fn plan(tail: &str) -> Option<PlanLine> {
    let ifc = format!(
        "DATA;\n#1=IFCCARTESIANPOINT((0.,0.));\n#2=IFCDIRECTION((1.,0.));\n#3=IFCAXIS2PLACEMENT2D(#1,#2);\n\
         #4=IFCVECTOR(#2,1.);\n#5=IFCLINE(#1,#4);\n#6=IFCCIRCLE(#3,200.);\n#7=IFCCLOTHOID(#3,150.);\n\
         #10=IFCCURVESEGMENT(.CONTINUOUS.,#3,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(50.),#5);\n\
         #11=IFCCARTESIANPOINT((50.,0.));\n#12=IFCAXIS2PLACEMENT2D(#11,#2);\n\
         #13=IFCCURVESEGMENT(.CONTINUOUS.,#12,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(100.),#6);\n\
         #14=IFCCARTESIANPOINT((500.,0.));\n#15=IFCDIRECTION((0.6,0.8));\n#16=IFCAXIS2PLACEMENT2D(#14,#15);\n\
         #17=IFCCURVESEGMENT(.CONTINUOUS.,#16,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(80.),#7);\n\
         #18=IFCCARTESIANPOINT((900.,0.));\n#19=IFCAXIS2PLACEMENT2D(#18,#2);\n\
         #20=IFCCURVESEGMENT(.CONTINUOUS.,#19,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(-100.),#6);\n\
         #21=IFCCURVESEGMENT(.DISCONTINUOUS.,#19,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(0.),#5);\n\
         #22=IFCCURVESEGMENT(.DISCONTINUOUS.,#19,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(9.),#1);\n\
         #90=IFCCOMPOSITECURVE((#10,#13,#17,#20{tail}),.F.);\nENDSEC;\n"
    );
    let index = build_entity_index(&ifc);
    let mut decoder = EntityDecoder::with_index(&ifc, index);
    let base = decoder.decode_by_id(90).unwrap();
    PlanLine::from_base(&base, &mut decoder).unwrap()
}

fn assert_at(plan: &PlanLine, station: f64, expected: (f64, f64, f64)) {
    let (x, y, heading) = plan.at(station);
    let off = (x - expected.0).hypot(y - expected.1);
    assert!(off < 1e-9 && (heading - expected.2).abs() < 1e-12, "{station}: {x} {y} {heading} vs {expected:?}");
}

#[test]
fn arcs_and_lines_are_exact_between_the_samples() {
    let plan = plan("").unwrap();
    assert_at(&plan, 12.34, (12.34, 0.0, 0.0));
    // Half-way between two 1 m samples a chord is 0.6 mm off and turned by
    // up to 2.5 mrad.
    for s in [0.5, 33.337, 99.999, 100.0] {
        let turn: f64 = s / 200.0;
        assert_at(&plan, 50.0 + s, (50.0 + 200.0 * turn.sin(), 200.0 * (1.0 - turn.cos()), turn));
        assert_at(&plan, 230.0 + s, (900.0 + 200.0 * turn.sin(), -200.0 * (1.0 - turn.cos()), -turn));
    }
}

#[test]
fn a_clothoid_is_integrated_from_its_nearest_sample() {
    let plan = plan("").unwrap();
    let place = 0.8_f64.atan2(0.6);
    for s in [0.25, 41.7, 79.5, 80.0] {
        let n = 200_000;
        let h = s / f64::from(n);
        let heading = |u: f64| place + u * u / (2.0 * 150.0 * 150.0);
        // Midpoint rule: error below 1e-12 m at this step.
        let (x, y) = (0..n).map(|i| heading((f64::from(i) + 0.5) * h)).fold((500.0, 0.0), |(x, y), a| {
            (x + h * a.cos(), y + h * a.sin())
        });
        assert_at(&plan, 150.0 + s, (x, y, heading(s)));
    }
}

#[test]
fn a_closing_marker_is_skipped_and_an_unread_parent_refuses_the_plan() {
    let marked = plan(",#21").unwrap();
    assert_at(&marked, 50.0, (50.0, 0.0, 0.0)); // the incoming line owns the joint
    assert_eq!(marked.at(330.0), marked.at(331.0), "held at the end");
    assert!(plan(",#22").is_none());
}
