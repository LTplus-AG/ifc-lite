// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14799: an operand that is empty because the file describes nothing there
//! (the intersection of two solids that lie apart, a solid less a larger one)
//! was recorded as `EmptyOperand`, as if a cutter had been lost. An operand
//! that is empty because something WAS lost must stay on record, once.
//!
//! The host is a 4 x 4 x 1 box, volume 16. A is a 2 x 2 column through its
//! middle, B a 1 x 1 column inside A, C a 0.5 x 0.5 column clear of both.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::kernel::mesh_volume::mesh_volume;
use ifc_lite_geometry::{BoolFailureReason, GeometryRouter};

/// Host `#6`, A `#14`, B `#16`, C `#19`. The columns run from z = -1 to z = 2.
const SOLIDS: &str = "#1=IFCCARTESIANPOINT((0.,0.,0.));\n\
#2=IFCDIRECTION((0.,0.,1.));\n\
#3=IFCDIRECTION((1.,0.,0.));\n\
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n\
#5=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,4.);\n\
#6=IFCEXTRUDEDAREASOLID(#5,#4,#2,1.);\n\
#11=IFCCARTESIANPOINT((0.,0.,-1.));\n\
#12=IFCAXIS2PLACEMENT3D(#11,#2,#3);\n\
#13=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,2.);\n\
#14=IFCEXTRUDEDAREASOLID(#13,#12,#2,3.);\n\
#15=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);\n\
#16=IFCEXTRUDEDAREASOLID(#15,#12,#2,3.);\n\
#17=IFCCARTESIANPOINT((-1.4,-1.4,-1.));\n\
#18=IFCAXIS2PLACEMENT3D(#17,#2,#3);\n\
#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.5,0.5);\n\
#19=IFCEXTRUDEDAREASOLID(#20,#18,#2,3.);\n";

/// The polygonal subtype has no registered processor (#16095).
const LOST: &str = "#29=IFCPOLYLINE((#11,#1));\n\
#30=IFCSWEPTDISKSOLIDPOLYGONAL(#29,0.5,$,$,$,$);\n";

/// Mesh item `#50` of `SOLIDS` plus `tail`: its volume and the recorded losses.
fn mesh(tail: &str) -> (f64, Vec<BoolFailureReason>) {
    let data = format!("{SOLIDS}{tail}");
    let mut decoder = EntityDecoder::new(&data);
    let entity = decoder.decode_by_id(50).expect("the item decodes");
    let router = GeometryRouter::new();
    let mesh = router.process_representation_item(&entity, &mut decoder).expect("the item meshes");
    let failures = router.take_csg_failures().into_values().flatten().map(|failure| failure.reason).collect();
    (mesh_volume(&mesh), failures)
}

/// Item `#50` encloses `volume` and nothing is on record.
fn assert_as_authored(what: &str, tail: &str, volume: f64) {
    let (actual, failures) = mesh(tail);
    assert!((actual - volume).abs() < 1e-3, "{what}: volume {actual}, expected {volume}; {failures:?}");
    assert!(failures.is_empty(), "{what}: empty as authored is no loss: {failures:?}");
}

/// Item `#50` encloses `volume` with exactly one loss on record.
fn assert_one_loss(what: &str, tail: &str, volume: f64) -> BoolFailureReason {
    let (actual, mut failures) = mesh(tail);
    assert!((actual - volume).abs() < 1e-3, "{what}: volume {actual}, expected {volume}; {failures:?}");
    assert_eq!(failures.len(), 1, "{what}: one loss, one record: {failures:?}");
    failures.remove(0)
}

#[test]
fn issue_14799_a_cutter_that_is_the_intersection_of_solids_apart_is_no_loss() {
    assert_as_authored("H - (B * C)",
        "#40=IFCBOOLEANRESULT(.INTERSECTION.,#16,#19);\n#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n", 16.0);
}

#[test]
fn issue_14799_a_union_with_an_intersection_of_solids_apart_is_no_loss() {
    let empty = "#40=IFCBOOLEANRESULT(.INTERSECTION.,#16,#19);\n";
    assert_as_authored("H + (B * C)", &format!("{empty}#50=IFCBOOLEANRESULT(.UNION.,#6,#40);\n"), 16.0);
    assert_as_authored("(B * C) + H", &format!("{empty}#50=IFCBOOLEANRESULT(.UNION.,#40,#6);\n"), 16.0);
}

#[test]
fn issue_14799_a_cutter_less_a_larger_solid_is_no_loss() {
    assert_as_authored("H - (B - A)",
        "#40=IFCBOOLEANRESULT(.DIFFERENCE.,#16,#14);\n#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n", 16.0);
}

/// The emptiness is carried up through every level, not only to the next step.
#[test]
fn issue_14799_an_empty_cutter_nested_deeper_is_no_loss() {
    assert_as_authored("H - (A * (B * C))",
        "#39=IFCBOOLEANRESULT(.INTERSECTION.,#16,#19);\n#40=IFCBOOLEANRESULT(.INTERSECTION.,#14,#39);\n\
#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n", 16.0);
    assert_as_authored("H - ((B - A) - C)",
        "#39=IFCBOOLEANRESULT(.DIFFERENCE.,#16,#14);\n#40=IFCBOOLEANRESULT(.DIFFERENCE.,#39,#19);\n\
#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n", 16.0);
}

/// The counter-case: the same shapes, empty because an operand was lost.
#[test]
fn issue_14799_a_cutter_emptied_by_a_lost_operand_stays_on_record() {
    for (what, cutter) in [
        ("H - (B * lost)", "INTERSECTION.,#16,#30"),
        ("H - (lost * B)", "INTERSECTION.,#30,#16"),
        ("H - (lost - B)", "DIFFERENCE.,#30,#16"),
    ] {
        let tail = format!("{LOST}#40=IFCBOOLEANRESULT(.{cutter});\n#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n");
        let reason = assert_one_loss(what, &tail, 16.0);
        assert!(matches!(reason, BoolFailureReason::UnsupportedOperand(_)), "{what}: the cause: {reason:?}");
    }
}

/// `(B + lost) * C` is empty, but the lost part may have reached C: both the
/// loss and the emptied cutter stay on record, as before.
#[test]
fn issue_14799_an_intersection_emptied_after_a_loss_stays_on_record() {
    let (volume, failures) = mesh(&format!(
        "{LOST}#39=IFCBOOLEANRESULT(.UNION.,#16,#30);\n#40=IFCBOOLEANRESULT(.INTERSECTION.,#39,#19);\n\
#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
    ));
    assert!((volume - 16.0).abs() < 1e-3, "volume {volume}; {failures:?}");
    assert!(failures.iter().any(|reason| matches!(reason, BoolFailureReason::UnsupportedOperand(_))), "{failures:?}");
    assert!(failures.iter().any(|reason| matches!(reason, BoolFailureReason::EmptyOperand)), "{failures:?}");
}

/// Without an AgreementFlag the file does not say which side of the plane goes.
/// The default takes all of A here, the other side nothing: a loss.
#[test]
fn issue_14799_a_cutter_emptied_by_a_half_space_without_a_side_stays_on_record() {
    let clip = |flag: &str| {
        format!(
            "#31=IFCCARTESIANPOINT((0.,0.,3.));\n#32=IFCAXIS2PLACEMENT3D(#31,#2,#3);\n#33=IFCPLANE(#32);\n\
#35=IFCHALFSPACESOLID(#33,{flag});\n#40=IFCBOOLEANRESULT(.DIFFERENCE.,#14,#35);\n\
#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
        )
    };
    assert_as_authored("the side is given", &clip(".T."), 16.0);
    assert_eq!(assert_one_loss("no side", &clip("$"), 16.0), BoolFailureReason::EmptyOperand);
}

/// B ends at x = 0.5. A column that starts 5 micrometres before that overlaps it
/// in the file, but not on the kernel's grid: that emptiness is not authored.
#[test]
fn issue_14799_an_overlap_thinner_than_the_kernel_grid_stays_on_record() {
    let beside = |x: f64| {
        format!(
            "#31=IFCCARTESIANPOINT(({x:?},0.,-1.));\n#32=IFCAXIS2PLACEMENT3D(#31,#2,#3);\n\
#33=IFCEXTRUDEDAREASOLID(#15,#32,#2,3.);\n#40=IFCBOOLEANRESULT(.INTERSECTION.,#16,#33);\n\
#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
        )
    };
    assert_as_authored("side by side", &beside(1.0), 16.0);
    assert_eq!(assert_one_loss("5 micrometres of overlap", &beside(0.999995), 16.0), BoolFailureReason::EmptyOperand);
}

/// The construction graph's reading of the same item.
fn graph(tail: &str) -> (f64, Vec<BoolFailureReason>) {
    let data = format!("{SOLIDS}{tail}");
    let batch = GeometryRouter::new()
        .plan_construction_items(&mut EntityDecoder::new(&data), &[50], 1)
        .expect("the item plans");
    let result = batch.evaluate().expect("the item meshes");
    let failures = result.diagnostics[0].iter().map(|failure| failure.reason.clone()).collect();
    (mesh_volume(&result.definitions[0]), failures)
}

/// B's profile scaled by an operator: 4 times as large it reaches C and cuts its
/// 0.25 out of the host. A scale that is there but does not read becomes 1, which
/// stays clear of C, but that is not what the file says.
#[test]
fn issue_14799_a_cutter_with_an_unreadable_scale_stays_on_record() {
    for (scale, volume, losses) in [
        ("2D($,$,#1,$)", 16.0, 0),
        ("2D($,$,#1,'4.')", 16.0, 1),
        ("2D($,$,#1,4.)", 15.75, 0),
        ("2DNONUNIFORM($,$,#1,1.,$)", 16.0, 0),
        ("2DNONUNIFORM($,$,#1,1.,'4.')", 16.0, 1),
        ("2DNONUNIFORM($,$,#1,4.,4.)", 15.75, 0),
    ] {
        let tail = format!(
            "#31=IFCCARTESIANTRANSFORMATIONOPERATOR{scale};\n#32=IFCDERIVEDPROFILEDEF(.AREA.,$,#15,#31,$);\n\
#33=IFCEXTRUDEDAREASOLID(#32,#12,#2,3.);\n#40=IFCBOOLEANRESULT(.INTERSECTION.,#33,#19);\n\
#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
        );
        for (way, (actual, failures)) in [("walk", mesh(&tail)), ("graph", graph(&tail))] {
            assert!((actual - volume).abs() < 1e-3, "{scale}, {way}: volume {actual}, expected {volume}; {failures:?}");
            assert_eq!(failures, vec![BoolFailureReason::EmptyOperand; losses], "{scale}, {way}");
        }
    }
}
