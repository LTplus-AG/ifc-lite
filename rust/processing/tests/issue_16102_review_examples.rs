// SPDX-License-Identifier: MPL-2.0
//! #16102: the examples that broke earlier versions of the rule for sectioned
//! solids past their line, each through a full production load.

#[path = "issue_16102/model.rs"]
mod model;

use model::{
    assert_drawn, assert_refused, beam, between, changed, circle, closed_profile, lengths, load, meshes_of, outline,
    overrun, section_on, with, LENGTH_ON_LINE, LEVELS, SQUARE,
};

/// The opening takes the whole section away between 49 and 51 m. The session has
/// a last attempt that knows no openings, and would draw the beam uncut.
#[test]
fn a_beam_with_an_opening_is_refused_in_every_attempt() {
    let opening = "#50=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,4.);\n\
        #51=IFCDIRECTION((0.,0.,1.));\n\
        #52=IFCCARTESIANPOINT((50.,0.,-1.));\n\
        #53=IFCAXIS2PLACEMENT3D(#52,$,$);\n\
        #54=IFCEXTRUDEDAREASOLID(#50,#53,#51,2.);\n\
        #55=IFCSHAPEREPRESENTATION(#21,'Body','SweptSolid',(#54));\n\
        #57=IFCPRODUCTDEFINITIONSHAPE($,$,(#55));\n\
        #56=IFCOPENINGELEMENT('opening---------------',$,'Opening',$,$,#22,#57,$,.OPENING.);\n\
        #58=IFCRELVOIDSELEMENT('voids-----------------',$,$,$,#25,#56);";
    assert_refused(&with(&overrun(), opening), "an opening through the whole section");
    // One that misses the beam is an opening of it all the same.
    assert_refused(&with(&overrun(), &opening.replace("(50.,0.,-1.)", "(50.,90.,-1.)")), "an opening beside it");
    // The same model is drawn once the opening belongs to nothing.
    let free = opening.split("#58=").next().unwrap();
    assert_drawn(&with(&overrun(), free), 200., (100_000, 110_000), "no opening of the beam");
}

/// Both positions say where the section looks. The twelve beams this is for leave it
/// to the line, so a section that is turned in the file is not drawn, whichever way.
#[test]
fn a_section_that_is_turned_on_its_line_is_refused() {
    for x in ["1.,0.,0.", "-1.,0.,0.", "0.,1.,0.", "0.8660254037844387,0.5,0."] {
        let source = with(&overrun(), &format!("#60=IFCDIRECTION((0.,0.,1.));\n#61=IFCDIRECTION(({x}));"));
        let turned = source.replace("LINEAR(#2000,$,$)", "LINEAR(#2000,#60,#61)").replace("LINEAR(#2001,$,$)", "LINEAR(#2001,#60,#61)");
        assert_refused(&turned, x);
    }
}

/// 65 km out an f32 holds every 7.8 mm. The neck of this outline, 1 mm wide, folds
/// through itself there, and the whole stays closed with almost the same volume.
#[test]
fn an_outline_that_f32_folds_is_refused() {
    let neck = [[-1., 0.], [2., 0.], [2., 1.], [0.03525, 1.], [0.509, 1.5], [1.04325, 2.], [1.012, 2.], [0.004, 1.], [-1., 1.]];
    let far = [[0., 65_536., 0.], [100., 65_536., 0.]];
    assert_refused(&section_on(&far, &[0., 110.], &closed_profile(80, &neck)), "the neck, 65 km out");
    assert_refused(&beam(&far, &[0., 110.]), "a plain rectangle there");
}

/// 5,000 km out an f32 holds every half metre: the first beam would move by 0.2 m,
/// and the second would lose its slope, both with exactly the right volume.
#[test]
fn a_beam_that_f32_moves_or_levels_is_refused() {
    assert_refused(&beam(&[[0., 5_000_000.2, 0.], [100., 5_000_000.2, 0.]], &[0., 110.]), "moved by 0.2 m");
    let high = with(&beam(&[[0., 0., 5e6], [0.25, 0., 5_000_000.2]], &[0., 0.4]),
        "#60=IFCCARTESIANPOINT((0.,0.,-5000000.));\n#61=IFCAXIS2PLACEMENT3D(#60,$,$);");
    assert_refused(&changed(&high, "IFCLOCALPLACEMENT($,#20)", "IFCLOCALPLACEMENT($,#61)"), "its slope lost");
}

/// The line from `start` that runs by `run`, as a file writes it with six decimals.
fn run_from(start: [f64; 3], run: [f64; 3]) -> [[f64; 3]; 2] {
    [start, std::array::from_fn(|k| ((start[k] + run[k]) * 1e6).round() / 1e6)]
}

/// 100.1 - 100 is a little less than 0.1. The answer at a limit must not depend on
/// where the beam starts.
#[test]
fn the_limits_are_the_same_wherever_the_beam_starts() {
    for start in [[0.; 3], [100., 0., 0.], [0., 0., 100.], [-37.3, 12.1, 5.7], [120.3, -64.9, 33.3]] {
        for rise in [0.1, -0.1] {
            let line = run_from(start, [0.1, 0., rise]);
            assert_drawn(&beam(&line, &[0., 0.2]), 0.2, (141, 200), &format!("45 degrees from {start:?}, rise {rise}"));
        }
        let steep = run_from(start, [0.1, 0., 0.100_01]);
        assert_refused(&beam(&steep, &[0., 0.2]), &format!("a little steeper from {start:?}"));
        let left = |length: f64| beam(&run_from(start, [length, 0., 0.]), &[1., 1.1]);
        assert_refused(&left(1.001), &format!("1 mm left from {start:?}"));
        assert_refused(&left(1.009_9), &format!("9.9 mm left from {start:?}"));
        // 1.1 - 1 is a little more than 0.1, and -36.29 + 37.3 a little less than 1.01.
        let drawn = if start[0] == -37.3 { 9 } else { 10 };
        assert_drawn(&left(1.01), 0.02, (drawn, 101), &format!("10 mm left from {start:?}"));
    }
}

/// The twelve beams write four points and the four edges between them. The ordinary reader
/// completes an open outline, and skips a gap or a wrong index without saying so. So no
/// other way counts.
#[test]
fn an_outline_counts_only_as_the_twelve_beams_write_it() {
    const FOUR: &str = "(1.0,0.5),(1.0,-0.5),(-1.0,-0.5),(-1.0,0.5)";
    let lines = |indices: &[&str]| format!("({})", indices.iter().map(|i| format!("IFCLINEINDEX(({i}))")).collect::<Vec<_>>().join(","));
    let edges = lines(&["1,2", "2,3", "3,4", "4,1"]);
    assert_drawn(&overrun(), 200., (100_000, 110_000), "four edges");
    for segments in [
        lines(&["1,2", "3,4", "4,1"]),
        lines(&["1,2", "2,3", "3,4"]),
        lines(&["1,2", "2,3", "3,4", "4,1", "1,2"]),
        lines(&["2,3", "3,4", "4,1", "1,2"]),
        lines(&["1,2,99", "2,3", "3,4", "4,1"]),
        lines(&["1,2,99,3,4,1"]),
        lines(&["1,2", "2,3", "3,4", "4,99"]),
        lines(&["1,2,3,4,1"]),
        lines(&[&["1,2,3,4"; 40].join(",")]),
        edges.replacen("LINEINDEX((1,2))", "ARCINDEX((1,2))", 1),
        edges.replacen("((1,2))", "((1.,2))", 1),
        edges.replacen("((1,2))", "(1)", 1),
        edges.replacen("IFCLINEINDEX((1,2))", "(1,2)", 1),
        "$".into(),
    ] {
        assert_refused(&changed(&overrun(), &edges, &segments), &segments);
    }
    for points in [
        format!("{FOUR},(1.0,0.5)"),
        format!("{FOUR},(5.,5.)"),
        FOUR.replace("(-1.0,-0.5)", "(1.0,-0.5)"),
        FOUR.replace("(-1.0,-0.5),", ""),
        FOUR.replace("(-1.0,-0.5)", "(-1.0,-0.5,0.)"),
        FOUR.replace("(-1.0,-0.5)", "(-1.0)"),
        FOUR.replace("(-1.0,-0.5)", "(-1.0,$)"),
        FOUR.replace("(-1.0,-0.5)", "(-1.0,'-0.5')"),
        FOUR.replace("(-1.0,-0.5)", "$"),
    ] {
        assert_refused(&changed(&overrun(), FOUR, &points), &points);
    }
    let polyline = changed(&overrun(), &format!("IFCINDEXEDPOLYCURVE(#100002,{edges},$)"), "IFCPOLYLINE((#90,#91,#92,#93,#90))");
    assert_refused(&with(&polyline, "\
        #90=IFCCARTESIANPOINT((-1.,-0.5));\n#91=IFCCARTESIANPOINT((1.,-0.5));\n\
        #92=IFCCARTESIANPOINT((1.,0.5));\n#93=IFCCARTESIANPOINT((-1.,0.5));"), "a polyline");
}

/// The ordinary readers put a default in place of some values that do not read. A solid
/// that is refused must not become a box that way. So one value that reads differently
/// than in the twelve beams, or is missing or one too many, keeps it left out. #9999 is
/// no record, #1 a point, #20 a placement and #3 the line.
#[test]
fn one_value_that_does_not_read_keeps_the_solid_left_out() {
    let damaged: [(&str, &[&str]); 17] = [
        ("#22,#24,$,$)", &["#22,$,$,$)", "#22,'#24',$,$)", "#22,#9999,$,$)", "#22,#23,$,$)", "#9999,#24,$,$)", "#1,#24,$,$)"]),
        ("IFCPRODUCTDEFINITIONSHAPE($,$,(#23))", &[
            "IFCPRODUCTDEFINITIONSHAPE($,$,#23)", "IFCPRODUCTDEFINITIONSHAPE($,$,(#23,$))", "IFCPRODUCTDEFINITIONSHAPE($,$,(#23,'x'))",
            "IFCPRODUCTDEFINITIONSHAPE($,$,(#23,#9999))", "IFCPRODUCTDEFINITIONSHAPE($,$,(#23,#1))", "IFCPRODUCTDEFINITIONSHAPE($,$,(#23,#23))",
            "IFCPRODUCTDEFINITIONSHAPE($,$,$)", "IFCPRODUCTDEFINITIONSHAPE($,(#23))", "IFCPRODUCTDEFINITIONSHAPE($,$,(#23),$)",
            "IFCPRODUCTREPRESENTATION($,$,(#23))",
        ]),
        ("IFCSHAPEREPRESENTATION(#21,'Body','AdvancedSweptSolid',(#15))", &[
            "IFCSHAPEREPRESENTATION(#21,$,'AdvancedSweptSolid',(#15))", "IFCSHAPEREPRESENTATION(#21,IFCLABEL('Body'),'AdvancedSweptSolid',(#15))",
            "IFCSHAPEREPRESENTATION(#21,.BODY.,'AdvancedSweptSolid',(#15))", "IFCSHAPEREPRESENTATION(#21,'body','AdvancedSweptSolid',(#15))",
            "IFCSHAPEREPRESENTATION(#21,'Body','AdvancedSweptSolid',#15)", "IFCSHAPEREPRESENTATION(#21,'Body','AdvancedSweptSolid',(#15,$))",
            "IFCSHAPEREPRESENTATION(#21,'Body','AdvancedSweptSolid',(#15,#9999))", "IFCSHAPEREPRESENTATION(#21,'Body','AdvancedSweptSolid',(#15,#15))",
            "IFCSHAPEREPRESENTATION(#21,'Body','AdvancedSweptSolid',())", "IFCSHAPEREPRESENTATION(#21,'Body','AdvancedSweptSolid',(#15),$)",
            "IFCSHAPEREPRESENTATION(#21,'Body',(#15))", "IFCREPRESENTATION(#21,'Body','AdvancedSweptSolid',(#15))",
        ]),
        ("(#3,(#10,#10),(#3000,#3001))", &[
            "(#3,(#10,#10),(#3000,#3001),.T.)", "(#3,(#10,#10),(#3000,#3001),.F.)", "(#3,(#10,#10),(#3000,#3001),$)", "(#3,(#10,#10))",
            "($,(#10,#10),(#3000,#3001))", "(#9999,(#10,#10),(#3000,#3001))", "(#1,(#10,#10),(#3000,#3001))", "('#3',(#10,#10),(#3000,#3001))",
            "(#3,#10,(#3000,#3001))", "(#3,(#10),(#3000,#3001))", "(#3,(#10,$),(#3000,#3001))", "(#3,(#10,#9999),(#3000,#3001))",
            "(#3,(#10,#1),(#3000,#3001))", "(#3,(#10,#10,#10),(#3000,#3001))", "(#3,(#10,#10),(#3000,#3001,$))", "(#3,(#10,#10),(#3001))",
            "(#3,(#10,#10),(#3000,#9999,#3001))", "(#3,(#10,#10),($,#3001))", "(#3,(#10,#10),$)",
        ]),
        ("IFCPOLYLINE((#1000,#1001))", &[
            "IFCPOLYLINE((#1000,$,#1001))", "IFCPOLYLINE((#1000,#9999,#1001))", "IFCPOLYLINE((#1000,#1001,'x'))", "IFCPOLYLINE((#1000,#1001,#20))",
            "IFCPOLYLINE((#1000,#1001),$)", "IFCPOLYLINE((#1001))", "IFCPOLYLINE(#1001)", "IFCPOLYLINE()", "IFCPOLYLINE($)",
        ]),
        ("((100.0,0.0,0.0))", &[
            "((100.0,0.0))", "((100.0,0.0,0.0,0.0))", "((100.0,0.0,$))", "((100.0,0.0,*))", "((100.0,0.0,'0'))", "((100.0,'0',0.0))",
            "((100.0,0.0,1.E400))", "((IFCLENGTHMEASURE(100.0),0.0,0.0))", "((100.0,0.0,0.0),$)", "((100.0,0.0,(0.0)))",
        ]),
        ("#3001=IFCAXIS2PLACEMENTLINEAR(#2001,$,$)", &[
            "#3001=IFCAXIS2PLACEMENTLINEAR(#2001,'x',$)", "#3001=IFCAXIS2PLACEMENTLINEAR(#2001,$,'x')", "#3001=IFCAXIS2PLACEMENTLINEAR(#2001,*,$)",
            "#3001=IFCAXIS2PLACEMENTLINEAR(#2001,$,#9999)", "#3001=IFCAXIS2PLACEMENTLINEAR(#2001,$,#1)", "#3001=IFCAXIS2PLACEMENTLINEAR(#2001,$)",
            "#3001=IFCAXIS2PLACEMENTLINEAR(#2001,$,$,$)", "#3001=IFCAXIS2PLACEMENTLINEAR($,$,$)", "#3001=IFCAXIS2PLACEMENTLINEAR(#9999,$,$)",
            "#3001=IFCLOCALPLACEMENT($,#20)",
        ]),
        ("(IFCLENGTHMEASURE(110.0),$,$,$,#3)", &[
            "(IFCLENGTHMEASURE(110.0),'0.25',$,$,#3)", "(IFCLENGTHMEASURE(110.0),$,'0.25',$,#3)", "(IFCLENGTHMEASURE(110.0),$,$,'0.25',#3)",
            "(IFCLENGTHMEASURE(110.0),0.25,$,$,#3)", "(IFCLENGTHMEASURE(110.0),$,0.25,$,#3)", "(IFCLENGTHMEASURE(110.0),$,$,1,#3)",
            "(IFCLENGTHMEASURE(110.0),*,$,$,#3)", "(IFCLENGTHMEASURE(110.0),$,#1,$,#3)", "(IFCLENGTHMEASURE(110.0),$,$,IFCLENGTHMEASURE(0.),#3)",
            "(110.0,$,$,$,#3)", "('110',$,$,$,#3)", "($,$,$,$,#3)", "(IFCPARAMETERVALUE(110.0),$,$,$,#3)", "(IFCLENGTHMEASURE('110'),$,$,$,#3)",
            "(IFCLENGTHMEASURE(1.E39),$,$,$,#3)", "(IFCLENGTHMEASURE(1.E400),$,$,$,#3)", "(IFCLENGTHMEASURE(),$,$,$,#3)",
            "(IFCLENGTHMEASURE(110.0,0.0),$,$,$,#3)", "(IFCLENGTHMEASURE(110.0),$,$,$,$)", "(IFCLENGTHMEASURE(110.0),$,$,$,#9999)",
            "(IFCLENGTHMEASURE(110.0),$,$,$,#1)", "(IFCLENGTHMEASURE(110.0),$,$,$)", "(IFCLENGTHMEASURE(110.0),$,$,$,#3,$)",
        ]),
        ("IFCDERIVEDPROFILEDEF(.AREA.,$,#100000,#100004,$)", &[
            "IFCDERIVEDPROFILEDEF(.CURVE.,$,#100000,#100004,$)", "IFCDERIVEDPROFILEDEF($,$,#100000,#100004,$)", "IFCDERIVEDPROFILEDEF(.AREA.,1,#100000,#100004,$)",
            "IFCDERIVEDPROFILEDEF(.AREA.,$,$,#100004,$)", "IFCDERIVEDPROFILEDEF(.AREA.,$,#9999,#100004,$)", "IFCDERIVEDPROFILEDEF(.AREA.,$,#1,#100004,$)",
            "IFCDERIVEDPROFILEDEF(.AREA.,$,#100000,$,$)", "IFCDERIVEDPROFILEDEF(.AREA.,$,#100000,#9999,$)", "IFCDERIVEDPROFILEDEF(.AREA.,$,#100000,#20,$)",
            "IFCDERIVEDPROFILEDEF(.AREA.,$,#100000,#100004)", "IFCDERIVEDPROFILEDEF(.AREA.,$,#100000,#100004,$,$)", "IFCMIRROREDPROFILEDEF(.AREA.,$,#100000,*,$)",
        ]),
        ("IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'Diaphragm',#100001)", &[
            "IFCARBITRARYCLOSEDPROFILEDEF(.CURVE.,'Diaphragm',#100001)", "IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'Diaphragm',$)",
            "IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'Diaphragm',#9999)", "IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'Diaphragm',#3)",
            "IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'Diaphragm')", "IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'Diaphragm',#100001,$)",
            "IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,'Diaphragm',#100001,())",
        ]),
        ("IFCLINEINDEX((4,1))),$)", &["IFCLINEINDEX((4,1))),.T.)", "IFCLINEINDEX((4,1))),.F.)", "IFCLINEINDEX((4,1))),'x')", "IFCLINEINDEX((4,1))))"]),
        ("IFCINDEXEDPOLYCURVE(#100002,", &["IFCINDEXEDPOLYCURVE($,", "IFCINDEXEDPOLYCURVE(#9999,", "IFCINDEXEDPOLYCURVE(#1,"]),
        ("(-1.0,-0.5)", &["(-1.0,1.E39)", "(-1.0,1.E400)", "(-1.0,*)", "(-1.0,#1)", "(-1.0,(-0.5))", "()"]),
        ("(-1.0,0.5)),$)", &["(-1.0,0.5)),('a'))", "(-1.0,0.5)),1)", "(-1.0,0.5)),$,$)", "(-1.0,0.5)))"]),
        ("OPERATOR2D(#100005,#100006,#100007,$)", &[
            "OPERATOR2D($,#100006,#100007,$)", "OPERATOR2D(#100005,$,#100007,$)", "OPERATOR2D(#100005,#100006,$,$)",
            "OPERATOR2D(#9999,#100006,#100007,$)", "OPERATOR2D(#1,#100006,#100007,$)", "OPERATOR2D(#100006,#100005,#100007,$)",
            "OPERATOR2D(#100005,#100005,#100007,$)", "OPERATOR2D(#100005,#100006,#100005,$)", "OPERATOR2D(#100005,#100006,#100007,2.)",
            "OPERATOR2D(#100005,#100006,#100007,'x')", "OPERATOR2D(#100005,#100006,#100007)", "OPERATOR2DNONUNIFORM(#100005,#100006,#100007,$,$)",
        ]),
        ("IFCDIRECTION((1.,0.))", &[
            "IFCDIRECTION((-1.,0.))", "IFCDIRECTION((2.,0.))", "IFCDIRECTION((1.,1.E-9))", "IFCDIRECTION((1.,0.,0.))", "IFCDIRECTION((1.))",
            "IFCDIRECTION((1.,'0'))", "IFCDIRECTION((1.,$))", "IFCDIRECTION($)",
        ]),
        ("IFCCARTESIANPOINT((0.,0.))", &[
            "IFCCARTESIANPOINT((0.25,0.))", "IFCCARTESIANPOINT((0.,0.,0.))", "IFCCARTESIANPOINT((0.))", "IFCCARTESIANPOINT((0.,'0.25'))", "IFCCARTESIANPOINT($)",
        ]),
    ];
    for (written, instead) in damaged {
        for other in instead {
            let result = load(&changed(&overrun(), written, other), LEVELS[2]);
            assert!(meshes_of(&result, 25).is_empty(), "{other}: drawn");
            assert!(lengths(&result).is_empty(), "{other}: reported as drawn");
        }
    }
    // What says the same in another way is drawn: a name, and an offset of 0.
    for (written, other) in [
        ("(IFCLENGTHMEASURE(110.0),$,$,$,#3)", "(IFCLENGTHMEASURE(110.0),0.,0,-0.,#3)"),
        ("(IFCLENGTHMEASURE(110.0),$,$,$,#3)", "(IFCLENGTHMEASURE(110),$,$,$,#3)"),
        ("IFCDERIVEDPROFILEDEF(.AREA.,$,#100000,#100004,$)", "IFCDERIVEDPROFILEDEF(.AREA.,'a',#100000,#100004,'b')"),
        ("'Diaphragm'", "$"),
    ] {
        assert_drawn(&changed(&overrun(), written, other), 200., (100_000, 110_000), other);
    }
}

/// The preview levels thin the outer ring and not the hole, which then cuts through
/// it. And one hole listed again and again is a small file and a large mesh.
#[test]
fn a_section_with_a_hole_is_refused() {
    let hole: Vec<[f64; 2]> = (0..32)
        .map(|k| std::f64::consts::PI * (1. / 32. - f64::from(k) / 16.))
        .map(|angle| [0.999 * angle.cos(), 0.999 * angle.sin()])
        .collect();
    let thin = format!("{}{}#80=IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#81,(#91));", outline(80, &circle(64)), outline(90, &hole));
    assert_refused(&between(80, 80, &thin), "a wall of 1 mm");
    let repeated = format!(
        "{}#90=IFCCARTESIANPOINT((0.,0.));\n#91=IFCPOLYLINE(({}));\n#80=IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#81,({}));",
        outline(80, &SQUARE), ["#90"; 8].join(","), ["#91"; 16].join(","),
    );
    assert_refused(&between(80, 80, &repeated), "one point as a hole, sixteen times");
}

/// Seventeen maps inside each other, each placed twice by the one above: more
/// items than the walk may visit. #300 is the outermost item.
fn nested_maps() -> String {
    let mut records = String::from(
        "#90=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);\n\
         #91=IFCCARTESIANPOINT((0.,0.,5.));\n\
         #92=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#91,1.,$);\n\
         #93=IFCDIRECTION((0.,0.,1.));\n\
         #94=IFCEXTRUDEDAREASOLID(#10,#20,#93,1.);\n\
         #95=IFCSHAPEREPRESENTATION(#21,'Body','SweptSolid',(#94));\n\
         #470=IFCREPRESENTATIONMAP(#20,#95);\n",
    );
    for level in 0..17 {
        let (map, next) = (300 + 10 * level, 310 + 10 * level);
        records += &format!(
            "#{map}=IFCMAPPEDITEM(#{},#90);\n#{}=IFCMAPPEDITEM(#{},#92);\n",
            if level == 16 { 470 } else { next + 2 },
            map + 1,
            if level == 16 { 470 } else { next + 2 },
        );
        if level > 0 {
            records += &format!(
                "#{}=IFCSHAPEREPRESENTATION(#21,'Body','MappedRepresentation',(#{map},#{}));\n\
                 #{}=IFCREPRESENTATIONMAP(#20,#{});\n",
                map + 3, map + 1, map + 2, map + 3,
            );
        }
    }
    records
}

#[test]
fn a_body_that_is_not_read_to_its_end_is_not_this_solid_alone() {
    for items in ["#15,#300", "#300,#15"] {
        let source = changed(&with(&overrun(), &nested_maps()), "'AdvancedSweptSolid',(#15)", &format!("'SolidModel',({items})"));
        for level in LEVELS {
            let result = load(&source, level);
            assert!(meshes_of(&result, 25).iter().all(|m| m.geometry_item_id != Some(15)), "{items}, {level:?}");
            assert!(lengths(&result).is_empty(), "{items}, {level:?}");
        }
    }
}

/// The body and its fallback are the same solid, written twice. Neither is whole.
#[test]
fn a_fallback_that_is_past_the_line_too_is_refused() {
    let copy = with(&overrun(), "\
        #16=IFCSECTIONEDSOLIDHORIZONTAL(#3,(#10,#10),(#3000,#3001));\n\
        #75=IFCSHAPEREPRESENTATION(#21,'Body-FallBack','AdvancedSweptSolid',(#16));");
    assert_refused(&changed(&copy, "$,$,(#23)", "$,$,(#23,#75)"), "Body and Body-FallBack");
}

/// Twenty shortened beams and one product over its work limit: the limit is still
/// named, whichever products come first in the list.
#[test]
fn shortened_beams_leave_the_work_warnings_their_places() {
    for product in [7, 9000] {
        let mut records = nested_maps() + &format!("\
            #96=IFCSHAPEREPRESENTATION(#21,'Body','MappedRepresentation',(#300));\n\
            #97=IFCPRODUCTDEFINITIONSHAPE($,$,(#96));\n\
            #{product}=IFCBUILDINGELEMENTPROXY('too-many-items--------',$,'Proxy',$,$,#22,#97,$,$);\n");
        for id in 4000..4019 {
            records += &format!("#{id}=IFCBEAM('beam-{id}-------------',$,'Beam',$,$,#22,#24,$,$);\n");
        }
        for level in LEVELS {
            let result = load(&with(&overrun(), &records), level);
            let diagnostics = result.stats.geometry_diagnostics.as_ref().unwrap();
            let work: Vec<_> = diagnostics.budget_refusals.iter().filter(|e| e.budget != LENGTH_ON_LINE).collect();
            assert!(!work.is_empty(), "{level:?}: the work limit is not named");
            assert!(work.iter().all(|e| e.product_id == Some(product)), "{level:?}: {work:?}");
            assert_eq!(lengths(&result).len(), 16, "{level:?}");
            assert_eq!(diagnostics.total_budget_refusals, 20 + work.len() as u64, "{level:?}");
        }
    }
}
