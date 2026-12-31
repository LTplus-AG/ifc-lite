// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15367: when a profile or one of its curves omits a required IFC value and
//! the reader substitutes a default, an empty boolean operand built on it is
//! not empty as authored and must keep its `EmptyOperand` record on both the
//! production walk and construction lowering paths.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::kernel::mesh_volume::mesh_volume;
use ifc_lite_geometry::{BoolFailureReason, BoolOp, GeometryRouter};

/// Host `#6` (4 x 4 x 1, volume 16), B's profile `#15` (1 x 1), placement `#12`
/// at (0, 0, -1), and C `#19` (0.5 x 0.5 at (-1.4, -1.4), disjoint from [-1, 1]^2).
const SOLIDS: &str = "#1=IFCCARTESIANPOINT((0.,0.,0.));\n\
#2=IFCDIRECTION((0.,0.,1.));\n\
#3=IFCDIRECTION((1.,0.,0.));\n\
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n\
#5=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,4.);\n\
#6=IFCEXTRUDEDAREASOLID(#5,#4,#2,1.);\n\
#11=IFCCARTESIANPOINT((0.,0.,-1.));\n\
#12=IFCAXIS2PLACEMENT3D(#11,#2,#3);\n\
#15=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);\n\
#17=IFCCARTESIANPOINT((-1.4,-1.4,-1.));\n\
#18=IFCAXIS2PLACEMENT3D(#17,#2,#3);\n\
#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.5,0.5);\n\
#19=IFCEXTRUDEDAREASOLID(#20,#18,#2,3.);\n";

/// Production walk of item `#50`.
fn walk(tail: &str) -> (f64, Vec<(BoolOp, BoolFailureReason)>) {
    let data = format!("{SOLIDS}{tail}");
    let mut decoder = EntityDecoder::new(&data);
    let entity = decoder.decode_by_id(50).expect("the item decodes");
    let router = GeometryRouter::new();
    let mesh = router
        .process_representation_item(&entity, &mut decoder)
        .expect("the item meshes");
    let failures = router
        .take_csg_failures()
        .into_values()
        .flatten()
        .map(|failure| (failure.op, failure.reason))
        .collect();
    (mesh_volume(&mesh), failures)
}

/// Construction graph evaluation of item `#50`.
fn graph(tail: &str) -> (f64, Vec<(BoolOp, BoolFailureReason)>) {
    let data = format!("{SOLIDS}{tail}");
    let batch = GeometryRouter::new()
        .plan_construction_items(&mut EntityDecoder::new(&data), &[50], 1)
        .expect("the item plans");
    let result = batch.evaluate().expect("the item meshes");
    let failures = result.diagnostics[0]
        .iter()
        .map(|failure| (failure.op, failure.reason.clone()))
        .collect();
    (mesh_volume(&result.definitions[0]), failures)
}

fn assert_both(what: &str, tail: &str, losses: usize) {
    let expected = vec![(BoolOp::Difference, BoolFailureReason::EmptyOperand); losses];
    for (way, (volume, failures)) in [("walk", walk(tail)), ("graph", graph(tail))] {
        assert!(
            (volume - 16.0).abs() < 1e-3,
            "{what} ({way}): volume {volume}, expected 16.0; {failures:?}"
        );
        assert_eq!(failures, expected, "{what} ({way})");
    }
}

#[test]
fn issue_15367_derived_profile_missing_operator_stays_on_record() {
    for (what, profile, losses) in [
        (
            "derived with operator",
            "#31=IFCCARTESIANTRANSFORMATIONOPERATOR2D($,$,#1,$);\n\
             #32=IFCDERIVEDPROFILEDEF(.AREA.,$,#15,#31,$);\n",
            0,
        ),
        (
            "derived with null operator",
            "#32=IFCDERIVEDPROFILEDEF(.AREA.,$,#15,$,$);\n",
            1,
        ),
        (
            "derived with absent operator",
            "#32=IFCDERIVEDPROFILEDEF(.AREA.,$,#15);\n",
            1,
        ),
        (
            "mirrored profile (implicit operator)",
            "#32=IFCMIRROREDPROFILEDEF(.AREA.,$,#15,$,$);\n",
            0,
        ),
    ] {
        let tail = format!(
            "{profile}#33=IFCEXTRUDEDAREASOLID(#32,#12,#2,3.);\n\
             #40=IFCBOOLEANRESULT(.INTERSECTION.,#33,#19);\n\
             #50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
        );
        assert_both(what, &tail, losses);
    }

    // Also cover `regions.rs` (`process_regions` on a composite containing a derived profile).
    for (what, op, losses) in [("composite derived present", "#31", 0), ("composite derived null", "$", 1)] {
        let tail = format!(
            "#31=IFCCARTESIANTRANSFORMATIONOPERATOR2D($,$,#1,$);\n\
             #32=IFCDERIVEDPROFILEDEF(.AREA.,$,#15,{op},$);\n\
             #34=IFCCOMPOSITEPROFILEDEF(.AREA.,$,(#32),$);\n\
             #33=IFCEXTRUDEDAREASOLID(#34,#12,#2,3.);\n\
             #40=IFCBOOLEANRESULT(.INTERSECTION.,#33,#19);\n\
             #50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
        );
        assert_both(what, &tail, losses);
    }

    // An operator pointing to a missing entity still errors rather than substituting.
    let data = format!(
        "{SOLIDS}#32=IFCDERIVEDPROFILEDEF(.AREA.,$,#15,#999,$);\n\
         #33=IFCEXTRUDEDAREASOLID(#32,#12,#2,3.);\n"
    );
    let mut decoder = EntityDecoder::new(&data);
    let entity = decoder.decode_by_id(33).expect("solid decodes");
    assert!(
        GeometryRouter::new()
            .process_representation_item(&entity, &mut decoder)
            .is_err(),
        "missing operator entity must stay an error"
    );
}

#[test]
fn issue_15367_full_2d_conic_missing_radii_stays_on_record() {
    for (what, curve, losses) in [
        ("full circle present", "#34=IFCCIRCLE(#31,0.5);", 0),
        ("full circle missing radius", "#34=IFCCIRCLE(#31,$);", 1),
        ("full circle null position", "#34=IFCCIRCLE($,0.5);", 1),
        ("full circle non-ref position", "#34=IFCCIRCLE(42,0.5);", 1),
        ("full circle absent position", "#34=IFCCIRCLE();", 1),
        ("full ellipse present", "#34=IFCELLIPSE(#31,0.5,0.4);", 0),
        ("full ellipse missing SemiAxis1", "#34=IFCELLIPSE(#31,$,0.4);", 1),
        ("full ellipse missing SemiAxis2", "#34=IFCELLIPSE(#31,0.5,$);", 1),
        ("full ellipse null position", "#34=IFCELLIPSE($,0.5,0.4);", 1),
    ] {
        let tail = format!(
            "#30=IFCCARTESIANPOINT((0.,0.));\n\
             #31=IFCAXIS2PLACEMENT2D(#30,$);\n\
             {curve}\n\
             #32=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#34);\n\
             #33=IFCEXTRUDEDAREASOLID(#32,#12,#2,3.);\n\
             #40=IFCBOOLEANRESULT(.INTERSECTION.,#33,#19);\n\
             #50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
        );
        assert_both(what, &tail, losses);
    }

    // A Position pointing to a missing entity still errors rather than substituting.
    let data = format!(
        "{SOLIDS}#34=IFCCIRCLE(#999,0.5);\n\
         #32=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#34);\n\
         #33=IFCEXTRUDEDAREASOLID(#32,#12,#2,3.);\n"
    );
    let mut decoder = EntityDecoder::new(&data);
    let entity = decoder.decode_by_id(33).expect("solid decodes");
    assert!(
        GeometryRouter::new()
            .process_representation_item(&entity, &mut decoder)
            .is_err(),
        "missing conic position entity must stay an error"
    );
}

#[test]
fn issue_15367_trimmed_2d_conic_missing_values_stays_on_record() {
    let t1 = "(IFCPARAMETERVALUE(0.5))";
    let t2 = "(IFCPARAMETERVALUE(3.141592653589793))";
    for (what, basis, trimmed, losses) in [
        (
            "trimmed 2d circle present",
            "#34=IFCCIRCLE(#31,0.5);",
            format!("#35=IFCTRIMMEDCURVE(#34,{t1},{t2},.T.,.PARAMETER.);"),
            0,
        ),
        (
            "trimmed 2d circle sense .F. authored",
            "#34=IFCCIRCLE(#31,0.5);",
            format!("#35=IFCTRIMMEDCURVE(#34,{t1},{t2},.F.,.PARAMETER.);"),
            0,
        ),
        (
            "trimmed 2d circle missing radius",
            "#34=IFCCIRCLE(#31,$);",
            format!("#35=IFCTRIMMEDCURVE(#34,{t1},{t2},.T.,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed 2d circle null position",
            "#34=IFCCIRCLE($,0.5);",
            format!("#35=IFCTRIMMEDCURVE(#34,{t1},{t2},.T.,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed 2d circle missing trim1",
            "#34=IFCCIRCLE(#31,0.5);",
            format!("#35=IFCTRIMMEDCURVE(#34,$,{t2},.T.,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed 2d circle missing trim2",
            "#34=IFCCIRCLE(#31,0.5);",
            format!("#35=IFCTRIMMEDCURVE(#34,{t1},$,.T.,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed 2d circle unreadable trim1",
            "#34=IFCCIRCLE(#31,0.5);",
            format!("#35=IFCTRIMMEDCURVE(#34,(IFCPARAMETERVALUE('bad')),{t2},.T.,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed 2d circle null sense",
            "#34=IFCCIRCLE(#31,0.5);",
            format!("#35=IFCTRIMMEDCURVE(#34,{t1},{t2},$,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed 2d circle absent sense",
            "#34=IFCCIRCLE(#31,0.5);",
            format!("#35=IFCTRIMMEDCURVE(#34,{t1},{t2});"),
            1,
        ),
        (
            "trimmed 2d ellipse present",
            "#34=IFCELLIPSE(#31,0.5,0.4);",
            format!("#35=IFCTRIMMEDCURVE(#34,{t1},{t2},.T.,.PARAMETER.);"),
            0,
        ),
        (
            "trimmed 2d ellipse missing SemiAxis1",
            "#34=IFCELLIPSE(#31,$,0.4);",
            format!("#35=IFCTRIMMEDCURVE(#34,{t1},{t2},.T.,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed 2d ellipse missing SemiAxis2",
            "#34=IFCELLIPSE(#31,0.5,$);",
            format!("#35=IFCTRIMMEDCURVE(#34,{t1},{t2},.T.,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed 2d ellipse missing trim1",
            "#34=IFCELLIPSE(#31,0.5,0.4);",
            format!("#35=IFCTRIMMEDCURVE(#34,$,{t2},.T.,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed 2d ellipse missing trim2",
            "#34=IFCELLIPSE(#31,0.5,0.4);",
            format!("#35=IFCTRIMMEDCURVE(#34,{t1},$,.T.,.PARAMETER.);"),
            1,
        ),
    ] {
        let tail = format!(
            "#30=IFCCARTESIANPOINT((0.,0.));\n\
             #31=IFCAXIS2PLACEMENT2D(#30,$);\n\
             {basis}\n\
             {trimmed}\n\
             #32=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#35);\n\
             #33=IFCEXTRUDEDAREASOLID(#32,#12,#2,3.);\n\
             #40=IFCBOOLEANRESULT(.INTERSECTION.,#33,#19);\n\
             #50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
        );
        assert_both(what, &tail, losses);
    }
}

#[test]
fn issue_15367_trimmed_3d_conic_directrix_missing_values_stays_on_record() {
    let t1 = "(IFCPARAMETERVALUE(0.5))";
    let t2 = "(IFCPARAMETERVALUE(3.141592653589793))";
    for (what, basis, trimmed, losses) in [
        (
            "trimmed 3d circle present",
            "#32=IFCCIRCLE(#31,0.5);",
            format!("#33=IFCTRIMMEDCURVE(#32,{t1},{t2},.T.,.PARAMETER.);"),
            0,
        ),
        (
            "trimmed 3d circle sense .F. authored",
            "#32=IFCCIRCLE(#31,0.5);",
            format!("#33=IFCTRIMMEDCURVE(#32,{t1},{t2},.F.,.PARAMETER.);"),
            0,
        ),
        (
            "trimmed 3d circle missing radius",
            "#32=IFCCIRCLE(#31,$);",
            format!("#33=IFCTRIMMEDCURVE(#32,{t1},{t2},.T.,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed 3d circle missing trim1",
            "#32=IFCCIRCLE(#31,0.5);",
            format!("#33=IFCTRIMMEDCURVE(#32,$,{t2},.T.,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed 3d circle missing trim2",
            "#32=IFCCIRCLE(#31,0.5);",
            format!("#33=IFCTRIMMEDCURVE(#32,{t1},$,.T.,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed 3d circle null sense",
            "#32=IFCCIRCLE(#31,0.5);",
            format!("#33=IFCTRIMMEDCURVE(#32,{t1},{t2},$,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed 3d circle absent sense",
            "#32=IFCCIRCLE(#31,0.5);",
            format!("#33=IFCTRIMMEDCURVE(#32,{t1},{t2});"),
            1,
        ),
        (
            "trimmed 3d ellipse present",
            "#32=IFCELLIPSE(#31,0.5,0.4);",
            format!("#33=IFCTRIMMEDCURVE(#32,{t1},{t2},.T.,.PARAMETER.);"),
            0,
        ),
        (
            "trimmed 3d ellipse missing SemiAxis1",
            "#32=IFCELLIPSE(#31,$,0.4);",
            format!("#33=IFCTRIMMEDCURVE(#32,{t1},{t2},.T.,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed 3d ellipse missing SemiAxis2",
            "#32=IFCELLIPSE(#31,0.5,$);",
            format!("#33=IFCTRIMMEDCURVE(#32,{t1},{t2},.T.,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed 3d ellipse missing trim1",
            "#32=IFCELLIPSE(#31,0.5,0.4);",
            format!("#33=IFCTRIMMEDCURVE(#32,$,{t2},.T.,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed 3d ellipse missing trim2",
            "#32=IFCELLIPSE(#31,0.5,0.4);",
            format!("#33=IFCTRIMMEDCURVE(#32,{t1},$,.T.,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed 3d ellipse null sense",
            "#32=IFCELLIPSE(#31,0.5,0.4);",
            format!("#33=IFCTRIMMEDCURVE(#32,{t1},{t2},$,.PARAMETER.);"),
            1,
        ),
    ] {
        let tail = format!(
            "#30=IFCCARTESIANPOINT((0.,0.,0.5));\n\
             #31=IFCAXIS2PLACEMENT3D(#30,#2,#3);\n\
             {basis}\n\
             {trimmed}\n\
             #34=IFCSWEPTDISKSOLID(#33,0.1,$,$,$);\n\
             #40=IFCBOOLEANRESULT(.INTERSECTION.,#34,#19);\n\
             #50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
        );
        assert_both(what, &tail, losses);
    }
}

#[test]
fn issue_15367_trimmed_line_directrix_missing_values_stays_on_record() {
    let t1 = "(IFCPARAMETERVALUE(0.1))";
    let t2 = "(IFCPARAMETERVALUE(0.9))";
    for (what, trimmed, losses) in [
        (
            "trimmed line present .T.",
            format!("#33=IFCTRIMMEDCURVE(#32,{t1},{t2},.T.,.PARAMETER.);"),
            0,
        ),
        (
            "trimmed line present .F.",
            format!("#33=IFCTRIMMEDCURVE(#32,{t1},{t2},.F.,.PARAMETER.);"),
            0,
        ),
        (
            "trimmed line missing trim1",
            format!("#33=IFCTRIMMEDCURVE(#32,$,{t2},.T.,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed line missing trim2",
            format!("#33=IFCTRIMMEDCURVE(#32,{t1},$,.T.,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed line null sense",
            format!("#33=IFCTRIMMEDCURVE(#32,{t1},{t2},$,.PARAMETER.);"),
            1,
        ),
        (
            "trimmed line absent sense",
            format!("#33=IFCTRIMMEDCURVE(#32,{t1},{t2});"),
            1,
        ),
    ] {
        let tail = format!(
            "#30=IFCCARTESIANPOINT((0.,0.,0.5));\n\
             #31=IFCVECTOR(#3,0.5);\n\
             #32=IFCLINE(#30,#31);\n\
             {trimmed}\n\
             #34=IFCSWEPTDISKSOLID(#33,0.1,$,$,$);\n\
             #40=IFCBOOLEANRESULT(.INTERSECTION.,#34,#19);\n\
             #50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
        );
        assert_both(what, &tail, losses);
    }
}

#[test]
fn issue_15367_bare_3d_ellipse_directrix_missing_semi_axis2_stays_on_record() {
    for (what, semi2, start, end, losses) in [
        ("bare 3d ellipse present", "0.4", "0.5", "3.141592653589793", 0),
        ("bare 3d ellipse omitted optional sweep bounds", "0.4", "$", "$", 0),
        ("bare 3d ellipse missing SemiAxis2", "$", "0.5", "3.141592653589793", 1),
    ] {
        let tail = format!(
            "#30=IFCCARTESIANPOINT((0.,0.,0.5));\n\
             #31=IFCAXIS2PLACEMENT3D(#30,#2,#3);\n\
             #32=IFCELLIPSE(#31,0.5,{semi2});\n\
             #34=IFCSWEPTDISKSOLID(#32,0.1,$,{start},{end});\n\
             #40=IFCBOOLEANRESULT(.INTERSECTION.,#34,#19);\n\
             #50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
        );
        assert_both(what, &tail, losses);
    }

    // Length-bound swept-area solid exercising `directrix_length.rs` (`LengthScale::Ellipse`).
    for (what, semi2, losses) in [
        ("length-bound swept-area ellipse present", "0.4", 0),
        ("length-bound swept-area ellipse missing SemiAxis2", "$", 1),
    ] {
        let tail = format!(
            "#30=IFCCARTESIANPOINT((0.,0.,0.5));\n\
             #31=IFCAXIS2PLACEMENT3D(#30,#2,#3);\n\
             #32=IFCELLIPSE(#31,0.5,{semi2});\n\
             #33=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.1,0.1);\n\
             #34=IFCFIXEDREFERENCESWEPTAREASOLID(#33,$,#32,IFCLENGTHMEASURE(0.2),IFCLENGTHMEASURE(1.0),#2);\n\
             #40=IFCBOOLEANRESULT(.INTERSECTION.,#34,#19);\n\
             #50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
        );
        assert_both(what, &tail, losses);
    }
}

#[test]
fn issue_15367_c_shape_missing_girth_stays_on_record() {
    for (what, girth, losses) in [
        ("c-shape girth present (fillet optional)", "0.1", 0),
        ("c-shape girth missing", "$", 1),
    ] {
        let tail = format!(
            "#32=IFCCSHAPEPROFILEDEF(.AREA.,$,$,0.5,0.4,0.05,{girth},$);\n\
             #33=IFCEXTRUDEDAREASOLID(#32,#12,#2,3.);\n\
             #40=IFCBOOLEANRESULT(.INTERSECTION.,#33,#19);\n\
             #50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
        );
        assert_both(what, &tail, losses);
    }
}

#[test]
fn issue_15367_advanced_brep_conic_missing_radius_stays_on_record() {
    // Closed [0, 0.5]^3 box disjoint from C (#19). When the top edge's conic
    // omits a required radius, `advanced_face/conics.rs` defaults it to 0.0 and
    // falls back to the straight chord, keeping the box closed.
    for (what, edge_curve, edge_ref, losses) in [
        ("advanced brep straight edge", "", "$", 0),
        ("advanced brep circle missing radius", "#160=IFCCIRCLE(#4,$);\n", "#160", 1),
        ("advanced brep ellipse missing SemiAxis1", "#160=IFCELLIPSE(#4,$,0.4);\n", "#160", 1),
        ("advanced brep ellipse missing SemiAxis2", "#160=IFCELLIPSE(#4,0.5,$);\n", "#160", 1),
    ] {
        let tail = format!(
            "#100=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #101=IFCCARTESIANPOINT((0.5,0.,0.));\n\
             #102=IFCCARTESIANPOINT((0.5,0.5,0.));\n\
             #103=IFCCARTESIANPOINT((0.,0.5,0.));\n\
             #104=IFCCARTESIANPOINT((0.,0.,0.5));\n\
             #105=IFCCARTESIANPOINT((0.5,0.,0.5));\n\
             #106=IFCCARTESIANPOINT((0.5,0.5,0.5));\n\
             #107=IFCCARTESIANPOINT((0.,0.5,0.5));\n\
             #114=IFCVERTEXPOINT(#104);\n\
             #115=IFCVERTEXPOINT(#105);\n\
             #116=IFCVERTEXPOINT(#106);\n\
             #117=IFCVERTEXPOINT(#107);\n\
             {edge_curve}\
             #120=IFCEDGECURVE(#114,#115,{edge_ref},.T.);\n\
             #121=IFCEDGECURVE(#115,#116,$,.T.);\n\
             #122=IFCEDGECURVE(#116,#117,$,.T.);\n\
             #123=IFCEDGECURVE(#117,#114,$,.T.);\n\
             #124=IFCORIENTEDEDGE(*,*,#120,.T.);\n\
             #125=IFCORIENTEDEDGE(*,*,#121,.T.);\n\
             #126=IFCORIENTEDEDGE(*,*,#122,.T.);\n\
             #127=IFCORIENTEDEDGE(*,*,#123,.T.);\n\
             #128=IFCEDGELOOP((#124,#125,#126,#127));\n\
             #129=IFCFACEOUTERBOUND(#128,.T.);\n\
             #130=IFCPLANE(#4);\n\
             #131=IFCPOLYLOOP((#100,#103,#102,#101));\n\
             #132=IFCFACEOUTERBOUND(#131,.T.);\n\
             #133=IFCADVANCEDFACE((#132),#130,.T.);\n\
             #134=IFCADVANCEDFACE((#129),#130,.T.);\n\
             #135=IFCPOLYLOOP((#100,#101,#105,#104));\n\
             #136=IFCFACEOUTERBOUND(#135,.T.);\n\
             #137=IFCADVANCEDFACE((#136),#130,.T.);\n\
             #138=IFCPOLYLOOP((#102,#103,#107,#106));\n\
             #139=IFCFACEOUTERBOUND(#138,.T.);\n\
             #140=IFCADVANCEDFACE((#139),#130,.T.);\n\
             #141=IFCPOLYLOOP((#100,#104,#107,#103));\n\
             #142=IFCFACEOUTERBOUND(#141,.T.);\n\
             #143=IFCADVANCEDFACE((#142),#130,.T.);\n\
             #144=IFCPOLYLOOP((#101,#102,#106,#105));\n\
             #145=IFCFACEOUTERBOUND(#144,.T.);\n\
             #146=IFCADVANCEDFACE((#145),#130,.T.);\n\
             #147=IFCCLOSEDSHELL((#133,#134,#137,#140,#143,#146));\n\
             #33=IFCADVANCEDBREP(#147);\n\
             #40=IFCBOOLEANRESULT(.INTERSECTION.,#33,#19);\n\
             #50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
        );
        assert_both(what, &tail, losses);
    }
}

#[test]
fn issue_15367_advanced_brep_conic_present_controls() {
    // Valid circle and ellipse present-value controls on closed quarter-conic
    // `IfcAdvancedBrep` geometry (hitting `Conic::sample` with `losses = 0`).
    for (what, a, b, bottom_conic, top_conic) in [
        (
            "advanced brep valid circle present",
            "0.5",
            "0.5",
            "#160=IFCCIRCLE(#150,0.5);",
            "#161=IFCCIRCLE(#151,0.5);",
        ),
        (
            "advanced brep valid ellipse present",
            "0.5",
            "0.4",
            "#160=IFCELLIPSE(#150,0.5,0.4);",
            "#161=IFCELLIPSE(#151,0.5,0.4);",
        ),
    ] {
        let tail = format!(
            "#100=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #101=IFCCARTESIANPOINT(({a},0.,0.));\n\
             #102=IFCCARTESIANPOINT((0.,{b},0.));\n\
             #103=IFCCARTESIANPOINT((0.,0.,0.5));\n\
             #104=IFCCARTESIANPOINT(({a},0.,0.5));\n\
             #105=IFCCARTESIANPOINT((0.,{b},0.5));\n\
             #110=IFCVERTEXPOINT(#100);\n\
             #111=IFCVERTEXPOINT(#101);\n\
             #112=IFCVERTEXPOINT(#102);\n\
             #113=IFCVERTEXPOINT(#103);\n\
             #114=IFCVERTEXPOINT(#104);\n\
             #115=IFCVERTEXPOINT(#105);\n\
             #150=IFCAXIS2PLACEMENT3D(#100,#2,#3);\n\
             #151=IFCAXIS2PLACEMENT3D(#103,#2,#3);\n\
             #152=IFCDIRECTION((0.,-1.,0.));\n\
             #153=IFCAXIS2PLACEMENT3D(#100,#152,#3);\n\
             #154=IFCDIRECTION((-1.,0.,0.));\n\
             #155=IFCAXIS2PLACEMENT3D(#100,#154,#2);\n\
             {bottom_conic}\n\
             {top_conic}\n\
             #162=IFCTRIMMEDCURVE(#160,(#101),(#102),.T.,.CARTESIAN.);\n\
             #163=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#162);\n\
             #164=IFCSURFACEOFLINEAREXTRUSION(#163,$,#2,0.5);\n\
             #120=IFCEDGECURVE(#111,#112,#160,.T.);\n\
             #121=IFCEDGECURVE(#114,#115,#161,.T.);\n\
             #122=IFCEDGECURVE(#110,#111,$,.T.);\n\
             #123=IFCEDGECURVE(#112,#110,$,.T.);\n\
             #124=IFCEDGECURVE(#113,#114,$,.T.);\n\
             #125=IFCEDGECURVE(#115,#113,$,.T.);\n\
             #126=IFCEDGECURVE(#112,#115,$,.T.);\n\
             #127=IFCEDGECURVE(#114,#111,$,.T.);\n\
             #170=IFCORIENTEDEDGE(*,*,#123,.F.);\n\
             #171=IFCORIENTEDEDGE(*,*,#120,.F.);\n\
             #172=IFCORIENTEDEDGE(*,*,#122,.F.);\n\
             #173=IFCEDGELOOP((#170,#171,#172));\n\
             #174=IFCFACEOUTERBOUND(#173,.T.);\n\
             #175=IFCPLANE(#150);\n\
             #176=IFCADVANCEDFACE((#174),#175,.F.);\n\
             #177=IFCORIENTEDEDGE(*,*,#124,.T.);\n\
             #178=IFCORIENTEDEDGE(*,*,#121,.T.);\n\
             #179=IFCORIENTEDEDGE(*,*,#125,.T.);\n\
             #180=IFCEDGELOOP((#177,#178,#179));\n\
             #181=IFCFACEOUTERBOUND(#180,.T.);\n\
             #182=IFCPLANE(#151);\n\
             #183=IFCADVANCEDFACE((#181),#182,.T.);\n\
             #184=IFCORIENTEDEDGE(*,*,#120,.T.);\n\
             #185=IFCORIENTEDEDGE(*,*,#126,.T.);\n\
             #186=IFCORIENTEDEDGE(*,*,#121,.F.);\n\
             #187=IFCORIENTEDEDGE(*,*,#127,.T.);\n\
             #188=IFCEDGELOOP((#184,#185,#186,#187));\n\
             #189=IFCFACEOUTERBOUND(#188,.T.);\n\
             #190=IFCADVANCEDFACE((#189),#164,.T.);\n\
             #191=IFCPLANE(#153);\n\
             #192=IFCPOLYLOOP((#100,#101,#104,#103));\n\
             #193=IFCFACEOUTERBOUND(#192,.T.);\n\
             #194=IFCADVANCEDFACE((#193),#191,.T.);\n\
             #195=IFCPLANE(#155);\n\
             #196=IFCPOLYLOOP((#100,#103,#105,#102));\n\
             #197=IFCFACEOUTERBOUND(#196,.T.);\n\
             #198=IFCADVANCEDFACE((#197),#195,.T.);\n\
             #199=IFCCLOSEDSHELL((#176,#183,#190,#194,#198));\n\
             #33=IFCADVANCEDBREP(#199);\n\
             #40=IFCBOOLEANRESULT(.INTERSECTION.,#33,#19);\n\
             #50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
        );
        assert_both(what, &tail, 0);
    }
}
