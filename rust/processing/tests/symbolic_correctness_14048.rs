// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14048 (packet B228): symbolic extraction correctness.
//!
//! Integration tests through the public extraction API only, so the revert
//! oracle still compiles them with the production change reverted.

use ifc_lite_processing::{
    extract_symbolic_data, extract_symbolic_data_with_provenance, SymbolicData,
    SymbolicDataWithProvenance,
};

const HEADER: &str = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('b228'),'2;1');\n\
FILE_NAME('t.ifc','2026-12-21T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\n\
ENDSEC;\nDATA;\n\
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6d',$,'P',$,$,$,$,(#2),#3);\n\
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);\n\
#3=IFCUNITASSIGNMENT((#6,#7));\n\
#4=IFCCARTESIANPOINT((0.,0.,0.));\n\
#5=IFCAXIS2PLACEMENT3D(#4,$,$);\n\
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#7=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n\
#40=IFCLOCALPLACEMENT($,#5);\n";

fn file(body: &str) -> String {
    format!("{HEADER}{body}ENDSEC;\nEND-ISO-10303-21;\n")
}

fn extract(body: &str) -> SymbolicData {
    extract_symbolic_data(&file(body)).expect("symbolic extraction completes")
}

// ── IfcTrimmedCurve ─────────────────────────────────────────────────────────

/// One annotation whose item is a trimmed radius-2 circle at the origin.
fn trimmed(trim1: &str, trim2: &str, sense: &str, master: &str, extra: &str) -> SymbolicData {
    extract(&trimmed_body(trim1, trim2, sense, master, extra))
}

fn trimmed_body(trim1: &str, trim2: &str, sense: &str, master: &str, extra: &str) -> String {
    format!(
        "#50=IFCCARTESIANPOINT((0.,0.,0.));\n#51=IFCAXIS2PLACEMENT3D(#50,$,$);\n\
         #53=IFCCIRCLE(#51,2.);\n{extra}\
         #60=IFCTRIMMEDCURVE(#53,{trim1},{trim2},{sense},{master});\n\
         #61=IFCSHAPEREPRESENTATION(#2,'Annotation','Annotation2D',(#60));\n\
         #62=IFCPRODUCTDEFINITIONSHAPE($,$,(#61));\n\
         #63=IFCANNOTATION('2xScRe4drECQ4DMSqUjd6d',$,'Arc',$,$,#40,#62);\n"
    )
}

/// Whether the polyline passes within 0.1 of the plan point (x, y). The plan Y
/// axis is the world Y axis flipped.
fn passes(points: &[f32], x: f32, y: f32) -> bool {
    points
        .chunks_exact(2)
        .any(|p| (p[0] - x).abs() < 0.1 && (p[1] - y).abs() < 0.1)
}

/// A full turn authored against the sense (`0..TAU`, `.F.`) is the whole
/// circle traversed clockwise. Base wrapped the end to 0, a zero span that
/// collapsed it to a two-point degenerate chord.
#[test]
fn full_turn_against_the_sense_is_the_whole_circle() {
    let data = trimmed(
        "(IFCPARAMETERVALUE(0.))",
        "(IFCPARAMETERVALUE(6.283185307179586))",
        ".F.",
        ".PARAMETER.",
        "",
    );
    assert_eq!(data.polylines.len(), 1, "{:?}", data.polylines);
    let points = &data.polylines[0].points;
    assert!(points.len() > 4, "collapsed to a chord: {points:?}");
    for (x, y) in [(2.0, 0.0), (0.0, 2.0), (-2.0, 0.0), (0.0, -2.0)] {
        assert!(
            passes(points, x, y),
            "full circle misses ({x}, {y}): {points:?}"
        );
    }
    // Clockwise in world (decreasing angle): the first step goes to world -Y,
    // which is plan +Y.
    assert!(points[3] > 0.0, "a .F. sweep runs clockwise: {points:?}");
}

/// `0..360` in a degree-unit file is the whole circle for either sense and
/// either order, also when the file's degree factor is rounded so the product
/// lands just short of a turn or just past it. `0.0174532925199` is what
/// AC20-FZK-Haus authors. Control: a quarter arc in the same units stays a
/// quarter arc.
#[test]
fn full_turns_survive_a_rounded_degree_factor() {
    for factor in [
        "0.0174532925199",
        "0.0174532925",
        "0.017453292519943295",
        "0.01745329",
        "0.0174533",
    ] {
        let degrees = |end1: &str, end2: &str, sense: &str| {
            let radians = "#7=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n";
            let degree = format!(
                "#7=IFCCONVERSIONBASEDUNIT(#8,.PLANEANGLEUNIT.,'DEGREE',#9);\n\
                 #8=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);\n\
                 #9=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE({factor}),#10);\n\
                 #10=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n"
            );
            let body = trimmed_body(
                &format!("(IFCPARAMETERVALUE({end1}))"),
                &format!("(IFCPARAMETERVALUE({end2}))"),
                sense,
                ".PARAMETER.",
                "",
            );
            let content = file(&body);
            assert!(content.contains(radians), "header changed");
            extract_symbolic_data(&content.replace(radians, &degree)).expect("extracts")
        };
        for (start, end, sense) in [
            ("0.", "360.", ".F."),
            ("0.", "360.", ".T."),
            ("360.", "0.", ".T."),
            ("0.", "-360.", ".T."),
        ] {
            let data = degrees(start, end, sense);
            assert_eq!(data.polylines.len(), 1, "{factor} {start}..{end} {sense}");
            let points = &data.polylines[0].points;
            for (x, y) in [(2.0, 0.0), (0.0, 2.0), (-2.0, 0.0), (0.0, -2.0)] {
                assert!(
                    passes(points, x, y),
                    "{factor} {start}..{end} {sense} misses ({x}, {y}): {points:?}"
                );
            }
        }
        let quarter = degrees("0.", "90.", ".T.");
        assert!(
            !passes(&quarter.polylines[0].points, -2.0, 0.0),
            "{factor}: quarter arc"
        );
    }
}

/// Trims that end barely past a turn along the sense are the whole circle:
/// `0..6.2832` in radians, or `0..360` under a degree factor of `0.0175`. So is
/// `-360..360` under that factor, which is twice as far past its second turn.
/// `0..361` reads the same. The allowance is 0.1 radians past one or two turns
/// and 0.2 past ten: the rows from `6.383085307` to `63.031953072` end 0.0001
/// inside or outside it.
/// Controls: past the allowance the recovery rule keeps the remainder. 366
/// degrees is an arc of 6, and 450, 810 and 28890 degrees (80 turns and a
/// quarter) are the arc to 90. 359.5 to 0.5 is an arc of one degree.
#[test]
fn full_turns_survive_rounded_trims() {
    const RADIANS: &str = "#7=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n";
    let run = |factor: Option<&str>, start: &str, end: &str, sense: &str| {
        let content = file(&trimmed_body(
            &format!("(IFCPARAMETERVALUE({start}))"),
            &format!("(IFCPARAMETERVALUE({end}))"),
            sense,
            ".PARAMETER.",
            "",
        ));
        assert!(content.contains(RADIANS), "header changed");
        let units = factor.map_or(RADIANS.to_string(), |factor| {
            format!(
                "#7=IFCCONVERSIONBASEDUNIT(#8,.PLANEANGLEUNIT.,'DEGREE',#9);\n\
                 #8=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);\n\
                 #9=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE({factor}),#10);\n\
                 #10=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n"
            )
        });
        let data = extract_symbolic_data(&content.replace(RADIANS, &units)).expect("extracts");
        assert_eq!(data.polylines.len(), 1, "{factor:?} {start}..{end} {sense}");
        let points = &data.polylines[0].points;
        // World +X, +Y, -X and -Y, in plan coordinates.
        [(2.0, 0.0), (0.0, -2.0), (-2.0, 0.0), (0.0, 2.0)].map(|(x, y)| passes(points, x, y))
    };
    let (degree, whole) = (Some("0.0174532925199"), [true; 4]);
    let short = [true, false, false, false];
    let wrong: Vec<_> = [
        (None, "0.", "6.2832", ".T.", whole),
        (None, "-3.1416", "3.1416", ".T.", whole),
        (None, "6.2832", "0.", ".F.", whole),
        (None, "0.", "6.383085307", ".T.", whole),
        (None, "0.", "6.383285307", ".T.", short),
        (None, "6.383085307", "0.", ".F.", whole),
        (None, "6.383285307", "0.", ".F.", short),
        (None, "0.", "12.666270614", ".T.", whole),
        (None, "0.", "12.666470614", ".T.", short),
        (None, "0.", "63.031753072", ".T.", whole),
        (None, "0.", "63.031953072", ".T.", short),
        (Some("0.0175"), "0.", "360.", ".T.", whole),
        (Some("0.0175"), "-360.", "360.", ".T.", whole),
        (Some("0.0175"), "360.", "-360.", ".F.", whole),
        (degree, "0.", "720.", ".T.", whole),
        (degree, "0.", "361.", ".T.", whole),
        (degree, "0.", "366.", ".T.", short),
        (degree, "0.", "450.", ".T.", [true, true, false, false]),
        (degree, "0.", "810.", ".T.", [true, true, false, false]),
        (degree, "0.", "28890.", ".T.", [true, true, false, false]),
        (degree, "359.5", "0.5", ".T.", short),
    ]
    .into_iter()
    .map(|(factor, start, end, sense, want)| {
        let got = run(factor, start, end, sense);
        (factor, start, end, sense, got, want)
    })
    .filter(|(.., got, want)| got != want)
    .collect();
    assert!(wrong.is_empty(), "{wrong:#?}");
}

/// Two near-coincident Cartesian trims either side of the +-PI seam bound a
/// short arc. The full-turn slack is for authored parameters only.
#[test]
fn near_coincident_points_across_the_seam_stay_a_short_arc() {
    let points = "#70=IFCCARTESIANPOINT((-2.,0.00000001,0.));\n\
                  #71=IFCCARTESIANPOINT((-2.,-0.00000001,0.));\n";
    let data = trimmed("(#70)", "(#71)", ".T.", ".CARTESIAN.", points);
    assert_eq!(data.polylines.len(), 1, "{:?}", data.polylines);
    assert!(
        !passes(&data.polylines[0].points, 2.0, 0.0),
        "{:?}",
        data.polylines
    );
}

/// Trims more than one turn apart: a single seam wrap left the sweep running
/// against its sense, drawing the quarter arc on the wrong side. IFC gives no
/// exact reading of such trims. The recovery rule draws the remainder along the
/// sense: 0 -> -450 degrees with `.T.` is the 270 degree arc counter-clockwise,
/// and 0 -> 450 degrees with `.F.` the 270 degree arc clockwise; both pass
/// through (-2, 0).
#[test]
fn trims_more_than_a_turn_apart_keep_their_sense() {
    for (end, sense) in [(-7.853981633974483_f64, ".T."), (7.853981633974483, ".F.")] {
        let data = trimmed(
            "(IFCPARAMETERVALUE(0.))",
            &format!("(IFCPARAMETERVALUE({end:?}))"),
            sense,
            ".PARAMETER.",
            "",
        );
        assert_eq!(
            data.polylines.len(),
            1,
            "{end} {sense}: {:?}",
            data.polylines
        );
        let points = &data.polylines[0].points;
        assert!(
            passes(points, -2.0, 0.0),
            "{end} {sense}: the 270 degree arc must pass through (-2, 0): {points:?}"
        );
        let n = points.len();
        assert!(
            passes(&points[..2], 2.0, 0.0),
            "{end} {sense}: start {points:?}"
        );
        let expected_end_y = if sense == ".T." { 2.0 } else { -2.0 };
        assert!(
            passes(&points[n - 2..], 0.0, expected_end_y),
            "{end} {sense}: end {points:?}"
        );
    }
}

/// The same recovery rule for a trim past one turn in the direction of the
/// sense: the remainder is drawn, not the whole circle. 0 -> 450 degrees with
/// `.T.` is the 90 degree arc counter-clockwise, and 0 -> -450 degrees with
/// `.F.` the 90 degree arc clockwise. Neither reaches (-2, 0).
#[test]
fn a_trim_past_one_turn_is_the_arc_to_that_angle() {
    for (end, sense, end_y) in [
        (7.853981633974483_f64, ".T.", -2.0),
        (-7.853981633974483, ".F.", 2.0),
    ] {
        let data = trimmed(
            "(IFCPARAMETERVALUE(0.))",
            &format!("(IFCPARAMETERVALUE({end:?}))"),
            sense,
            ".PARAMETER.",
            "",
        );
        assert_eq!(data.polylines.len(), 1, "{end} {sense}");
        let points = &data.polylines[0].points;
        assert!(
            passes(&points[..2], 2.0, 0.0),
            "{end} {sense}: start {points:?}"
        );
        assert!(
            passes(&points[points.len() - 2..], 0.0, end_y),
            "{end} {sense}: end {points:?}"
        );
        assert!(
            !passes(points, -2.0, 0.0),
            "{end} {sense}: past the trim {points:?}"
        );
    }
}

/// An authored Cartesian trim that yields no angle (a point refused by input
/// admission, or one at the centre) rejects the curve. Base silently used the
/// 0 / TAU domain bound for it and drew a fabricated arc.
#[test]
fn unusable_cartesian_trims_reject_the_curve() {
    let refused = "#70=IFCCARTESIANPOINT((1.E400,0.,0.));\n#71=IFCCARTESIANPOINT((0.,2.,0.));\n";
    let centre = "#70=IFCCARTESIANPOINT((0.,0.,0.));\n#71=IFCCARTESIANPOINT((0.,2.,0.));\n";
    for (what, extra) in [("refused", refused), ("centre", centre)] {
        let data = trimmed("(#70)", "(#71)", ".T.", ".CARTESIAN.", extra);
        assert!(
            data.polylines.is_empty(),
            "{what} trim drew {:?}",
            data.polylines
        );
    }
    // Control: two usable points still draw their quarter arc.
    let usable = "#70=IFCCARTESIANPOINT((2.,0.,0.));\n#71=IFCCARTESIANPOINT((0.,2.,0.));\n";
    let data = trimmed("(#70)", "(#71)", ".T.", ".CARTESIAN.", usable);
    assert_eq!(data.polylines.len(), 1, "{:?}", data.polylines);
}

// ── Text height and colour ──────────────────────────────────────────────────

/// One `IfcTextLiteralWithExtent`, extent `0.5 x size_y`, with `extra` records.
fn text(size_y: &str, extra: &str) -> String {
    file(&format!(
        "#200=IFCCARTESIANPOINT((10.,5.,0.));\n#201=IFCAXIS2PLACEMENT3D(#200,$,$);\n\
         #202=IFCPLANAREXTENT(0.5,{size_y});\n\
         #203=IFCTEXTLITERALWITHEXTENT('Hello',#201,.RIGHT.,#202,'center');\n\
         #204=IFCSHAPEREPRESENTATION(#2,'Annotation','Annotation2D',(#203));\n\
         #205=IFCPRODUCTDEFINITIONSHAPE($,$,(#204));\n\
         #206=IFCANNOTATION('AnnoText00000000000001',$,'Label',$,$,#40,#205);\n{extra}"
    ))
}

/// The enriched result must survive the JSON cache round trip the server uses.
fn round_trip(ifc: &str) -> SymbolicDataWithProvenance {
    let data = extract_symbolic_data_with_provenance(ifc).expect("symbolic extraction completes");
    let bytes = serde_json::to_vec(&data).expect("serializes");
    serde_json::from_slice(&bytes).unwrap_or_else(|e| {
        panic!(
            "cached symbols must deserialize ({e}): {}",
            String::from_utf8_lossy(&bytes)
        )
    })
}

/// A finite extent past f32's range (or a negative one) is no glyph height.
/// Base emitted it: infinity serialized as JSON `null`, which broke the
/// `SymbolicDataWithProvenance` cache read, and a negative height reached the
/// renderer.
#[test]
fn text_heights_are_finite_and_nonnegative() {
    for size_y in ["1.E300", "-0.4"] {
        let data = round_trip(&text(size_y, ""));
        for t in &data.data().texts {
            assert!(t.height.is_finite() && t.height >= 0.0, "{size_y}: {t:?}");
        }
    }
    // Control: an ordinary extent keeps its cap height (0.7 x SizeInY).
    let data = round_trip(&text("0.4", ""));
    assert_eq!(data.data().texts.len(), 1);
    assert!((data.data().texts[0].height - 0.28).abs() < 1e-6);
}

/// A refused extent (#7678 D15) drops the text. Base's `.ok()` swallowed the
/// refusal and drew it at the fabricated fallback cap height.
#[test]
fn a_refused_text_extent_drops_the_text() {
    let data = extract_symbolic_data(&text("1.E400", "")).expect("symbolic extraction completes");
    assert!(data.texts.is_empty(), "{:?}", data.texts);
}

/// The colour of `text` with an `IfcTextStyle` whose `Colour` is `#210`.
fn text_color(colour: &str) -> [f32; 4] {
    let style = format!(
        "#210={colour};\n\
         #211=IFCTEXTSTYLEFORDEFINEDFONT(#210,$);\n\
         #212=IFCTEXTSTYLE('s',#211,$,$,.F.);\n\
         #213=IFCSTYLEDITEM(#203,(#212),$);\n"
    );
    let data = round_trip(&text("0.4", &style));
    assert_eq!(data.data().texts.len(), 1, "{colour}");
    data.data().texts[0].color
}

/// Text reads its colour as fills do: components are clamped to 0..1. Base
/// emitted `1.E300` as an infinite component, serialized as JSON `null`.
#[test]
fn an_out_of_range_text_colour_is_clamped() {
    for (colour, want) in [
        ("IFCCOLOURRGB($,1.E300,0.,0.)", [1.0, 0.0, 0.0, 1.0]),
        ("IFCCOLOURRGB($,-0.5,0.25,2.)", [0.0, 0.25, 1.0, 1.0]),
        ("IFCCOLOURRGB($,0.25,0.5,0.75)", [0.25, 0.5, 0.75, 1.0]),
    ] {
        assert_eq!(text_color(colour), want, "{colour}");
    }
}

/// `IfcTextStyleForDefinedFont.Colour` may be a predefined colour. Base drew
/// such text in the default near-black. A name the schema does not list is no
/// colour, so the default stays.
#[test]
fn a_predefined_text_colour_is_drawn() {
    let predefined = |name: &str| text_color(&format!("IFCDRAUGHTINGPREDEFINEDCOLOUR('{name}')"));
    assert_eq!(predefined("red"), [1.0, 0.0, 0.0, 1.0]);
    assert_eq!(predefined("cyan"), [0.0, 1.0, 1.0, 1.0]);
    assert_eq!(predefined("orange"), [0.05, 0.05, 0.05, 1.0]);
}

// ── Representation context refusal ─────────────────────────────────────────

/// Two annotations: `#80` in context `#20` (`precision` and WCS `wcs`), and
/// `#90` in the clean model context, which always draws.
fn context(precision: &str, wcs: &str) -> SymbolicData {
    extract(&format!(
        "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,{precision},{wcs},$);\n\
         #21=IFCCARTESIANPOINT((1.E400,0.,0.));\n\
         #30=IFCCARTESIANPOINT((0.,0.));\n#31=IFCCARTESIANPOINT((1.,0.));\n\
         #32=IFCPOLYLINE((#30,#31));\n\
         #33=IFCSHAPEREPRESENTATION(#20,'Annotation','Curve2D',(#32));\n\
         #34=IFCPRODUCTDEFINITIONSHAPE($,$,(#33));\n\
         #80=IFCANNOTATION('AnnoLine00000000000080',$,'A',$,$,#40,#34);\n\
         #35=IFCSHAPEREPRESENTATION(#2,'Annotation','Curve2D',(#32));\n\
         #36=IFCPRODUCTDEFINITIONSHAPE($,$,(#35));\n\
         #90=IFCANNOTATION('AnnoLine00000000000090',$,'B',$,$,#40,#36);\n"
    ))
}

fn ids(data: &SymbolicData) -> Vec<u32> {
    data.polylines.iter().map(|p| p.express_id).collect()
}

/// A context or WCS refused by input admission drops the symbol (#7678 D15),
/// as a refused placement does. Base read the refusal as `unresolved()` and
/// kept the symbol at the origin.
#[test]
fn a_refused_context_or_wcs_drops_the_symbol() {
    assert_eq!(ids(&context("1.E-5", "#5")), vec![80, 90], "control");
    assert_eq!(ids(&context("1.E400", "#5")), vec![90], "refused context");
    assert_eq!(ids(&context("1.E-5", "#21")), vec![90], "refused WCS");
}

// ── Type RepresentationMaps fill provenance ────────────────────────────────

/// An occurrence with only a Body, typed by a furniture type whose FootPrint
/// map holds a direct fill `#36`. `maps` lists the type's maps (`#30`
/// FootPrint, `#31` Body).
fn typed_fill(maps: &str) -> SymbolicDataWithProvenance {
    let ifc = file(&format!(
        "#10=IFCFURNITURE('g',$,'F',$,$,#40,#41,$,$);\n\
         #41=IFCPRODUCTDEFINITIONSHAPE($,$,(#45));\n\
         #45=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#81));\n\
         #81=IFCPOLYLINE((#82,#83));\n\
         #82=IFCCARTESIANPOINT((0.,0.));\n#83=IFCCARTESIANPOINT((9.,9.));\n\
         #20=IFCFURNITURETYPE('t',$,'FT',$,$,$,{maps},$,$,.NOTDEFINED.);\n\
         #21=IFCRELDEFINESBYTYPE('r',$,$,$,(#10),#20);\n\
         #30=IFCREPRESENTATIONMAP(#32,#33);\n\
         #31=IFCREPRESENTATIONMAP(#32,#34);\n\
         #32=IFCAXIS2PLACEMENT2D(#35,$);\n#35=IFCCARTESIANPOINT((0.,0.));\n\
         #33=IFCSHAPEREPRESENTATION($,'FootPrint','Curve2D',(#36));\n\
         #34=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#81));\n\
         #36=IFCANNOTATIONFILLAREA(#37,$);\n\
         #37=IFCPOLYLINE((#300,#301,#302,#303,#300));\n\
         #300=IFCCARTESIANPOINT((0.,0.));\n#301=IFCCARTESIANPOINT((1.,0.));\n\
         #302=IFCCARTESIANPOINT((1.,1.));\n#303=IFCCARTESIANPOINT((0.,1.));\n"
    ));
    extract_symbolic_data_with_provenance(&ifc).expect("symbolic extraction completes")
}

/// #4459: a direct fill is bound to its item only in a sole representation.
/// The type-map walk hardcoded `single_representation = true`, so a fill on a
/// type with several maps still claimed direct mesh identity.
#[test]
fn a_fill_on_a_multi_map_type_claims_no_direct_item() {
    let multi = typed_fill("(#30,#31)");
    assert_eq!(multi.data().fills.len(), 1, "{:?}", multi.data().fills);
    assert_eq!(
        multi.fill_items(),
        &[None],
        "two maps: no sole representation"
    );
    // Control: a sole map keeps the direct binding.
    let sole = typed_fill("(#30)");
    assert_eq!(sole.data().fills.len(), 1, "{:?}", sole.data().fills);
    assert_eq!(sole.fill_items(), &[Some(36)]);
}
