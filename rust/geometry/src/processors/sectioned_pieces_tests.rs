// SPDX-License-Identifier: MPL-2.0
//! A sectioned solid stays within the chord tolerance of its curve, without
//! many more pieces than that takes, and says so when a limit is in the way.
use super::MAX_PIECES;
use crate::processors::sectioned::{take_line_cuts, LineCut};
use crate::processors::SectionedSolidHorizontalProcessor;
use crate::profiles::MAX_SWEEP_VERTICES;
use crate::TessellationQuality::{self, Highest, Lowest, Medium};
use ifc_lite_core::{EntityDecoder, IfcSchema};
use nalgebra::{Point3, Vector3};

/// The outer ring of the first area at every station of solid `#45`.
fn rings(source: &str, quality: TessellationQuality) -> Vec<Vec<Point3<f64>>> {
    let mut decoder = EntityDecoder::new(source);
    let entity = decoder.decode_by_id(45).unwrap();
    let plan = SectionedSolidHorizontalProcessor::new(IfcSchema::new()).lower(&entity, &mut decoder, quality).unwrap();
    plan.rings_3d.iter().map(|ring| ring[0][0].clone()).collect()
}

/// Solid `#45` of `#11` between `(distance, lateral, vertical)` along `basis`.
fn solid(basis: u32, at: &[(f64, f64, f64)]) -> String {
    let (mut records, mut sections, mut positions) = (String::new(), Vec::new(), Vec::new());
    for (id, (distance, lateral, vertical)) in (100..).step_by(2).zip(at) {
        let next = id + 1;
        records += &format!(
            "#{id}=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({distance:?}),{lateral:?},{vertical:?},$,#{basis});
#{next}=IFCAXIS2PLACEMENTLINEAR(#{id},$,$);\n"
        );
        sections.push("#11".to_string());
        positions.push(format!("#{next}"));
    }
    format!("{records}#45=IFCSECTIONEDSOLIDHORIZONTAL(#{basis},({}),({}));", sections.join(","), positions.join(","))
}

/// Circle `#5` of `radius` around the origin, and a solid of `profile` on it.
fn on_circle(radius: f64, profile: &str, at: &[(f64, f64, f64)]) -> String {
    format!(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,$,$);
#5=IFCCIRCLE(#4,{radius:?});
#11={profile};
{}",
        solid(5, at)
    )
}

/// A 12 m wide section along `length` metres of an arc of `radius` around the
/// origin: for each piece the radii its outer edge starts at and dips to.
fn outer_edge(radius: f64, length: f64, profile: &str, quality: TessellationQuality) -> Vec<(f64, f64)> {
    let edge: Vec<_> = rings(&on_circle(radius, profile, &[(0., 0., 0.), (length, 0., 0.)]), quality)
        .iter()
        .map(|ring| *ring.iter().max_by(|a, b| a.x.hypot(a.y).total_cmp(&b.x.hypot(b.y))).unwrap())
        .collect();
    edge.windows(2)
        .map(|p| (p[0].x.hypot(p[0].y), ((p[0].x + p[1].x) / 2.).hypot((p[0].y + p[1].y) / 2.)))
        .collect()
}

/// The centre line of `#45` at `Medium` stays within 0.5 mm of `path`. `at`
/// finds the path's parameter of a point on it.
fn assert_follows(what: &str, source: &str, at: impl Fn(Point3<f64>) -> f64, path: impl Fn(f64) -> [f64; 3]) {
    let centre = |ring: &Vec<Point3<f64>>| Point3::from(ring.iter().map(|p| p.coords).sum::<Vector3<f64>>() / ring.len() as f64);
    let line: Vec<_> = rings(source, Medium).iter().map(centre).collect();
    let mut worst = 0.0_f64;
    for pair in line.windows(2) {
        let (from, to) = (at(pair[0]), at(pair[1]));
        let along = (pair[1] - pair[0]).normalize();
        for i in 0..=16 {
            let off = Point3::from(path(from + (to - from) * f64::from(i) / 16.)) - pair[0];
            let off = (off - along * off.dot(&along)).norm();
            assert!(i % 16 != 0 || off < 1e-6, "{what}: a section is {off} off the path");
            worst = worst.max(off);
        }
    }
    assert!(worst <= 5.005e-4, "{what}: {worst} with {} pieces", line.len() - 1);
    assert!(worst > 3.5e-4, "{what}: {worst}, more pieces than it takes ({})", line.len() - 1);
}

/// Records of a straight 400 m plan `#7`, and `#17` with `profile` on it.
fn on_line(plan: &str, profile: &str) -> String {
    format!(
        "#1=IFCCARTESIANPOINT((0.,0.));
#2=IFCDIRECTION((1.,0.));
#3=IFCVECTOR(#2,1.);
#4=IFCLINE(#1,#3);
#5=IFCAXIS2PLACEMENT2D(#1,#2);
#6=IFCCURVESEGMENT(.CONTINUOUS.,#5,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(400.),#4);
#7={plan};
#9=IFCCARTESIANPOINT((400.,0.));
#11=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);
{profile}
"
    )
}

const SEGMENT_PLAN: &str = "IFCCOMPOSITECURVE((#6),.F.)";

const DECK: &str = "IFCRECTANGLEPROFILEDEF(.AREA.,$,$,12.,1.)";

#[test]
fn a_piece_stays_within_the_tolerance_at_its_outer_edge() {
    for (radius, length) in [(660., 26.), (600., 500.), (20., 30.)] {
        for quality in [Lowest, Medium, Highest] {
            let tolerance = quality.chord_tolerance(1.0);
            let pieces = outer_edge(radius, length, DECK, quality);
            let worst = pieces.iter().map(|(at, mid)| at - mid).fold(0.0, f64::max);
            assert!(worst <= tolerance, "R {radius} {quality:?}: {worst} over {tolerance}");
            // A quarter fewer pieces would be too far off, unless it's the turn that asks.
            let turned = length / radius / 0.0349 * quality.density_factor();
            assert!(worst > tolerance * 0.5 || pieces.len() as f64 <= turned.ceil() + 1., "R {radius} {quality:?}: {worst}");
        }
    }
    assert!(take_line_cuts().is_empty());
}

#[test]
fn a_limit_in_the_way_is_reported() {
    // 1,571 km at a radius of 1,000 km takes about 25,000 pieces.
    let pieces = outer_edge(1e6, 1.57e6, DECK, Medium).len();
    assert_eq!(pieces, MAX_PIECES);
    let cuts = take_line_cuts();
    assert!(matches!(cuts[..], [LineCut::TooFewPieces { source_id: 45, drawn: MAX_PIECES, needed: 24_000..=25_500 }]), "{cuts:?}");
}

#[test]
fn a_hollow_solid_is_not_refused_for_being_closer_to_its_curve() {
    // Turn asks for few pieces, closeness for 4,096 of them. With a circle's
    // ring points inside and outside that is over the limit for holes.
    let pipe = "IFCCIRCLEHOLLOWPROFILEDEF(.AREA.,$,$,6.,1.)";
    let pieces = outer_edge(1e6, 1.57e6, pipe, Medium).len();
    assert!(pieces < MAX_PIECES && pieces * 16 <= MAX_SWEEP_VERTICES, "{pieces}");
    assert!(matches!(take_line_cuts()[..], [LineCut::TooFewPieces { drawn, .. }] if drawn == pieces));
}

#[test]
fn short_spans_of_a_hollow_solid_keep_their_piece() {
    // The third span asks for 2,684 pieces of 72 points. Sharing the limit out
    // by need alone left nothing for the two before it, then gave them one
    // each and was over the limit.
    let pipe = "IFCCIRCLEHOLLOWPROFILEDEF(.AREA.,$,$,1.,0.25)";
    let stations = [0., 1., 2., 12_002.].map(|s| (s, 0., 0.));
    let sections = rings(&on_circle(5000., pipe, &stations), Medium).len();
    assert!((1700..=MAX_SWEEP_VERTICES / 72).contains(&sections), "{sections}");
    assert!(matches!(take_line_cuts()[..], [LineCut::TooFewPieces { drawn, .. }] if drawn == sections - 3));
}

#[test]
fn the_report_names_both_numbers_of_the_same_span() {
    // 7 m at R 2 turn into 101 pieces, 89.8 m at R 200 need 101 and get 100.
    let (x, y) = (2. * 3.5_f64.sin(), 2. * (1. - 3.5_f64.cos()));
    let pipes: String = (0..9)
        .map(|i| {
            let (p, a, c) = (60 + i, 70 + i, 80 + i);
            let height = f64::from(i) * 0.1 - 0.4;
            format!(
                "#{p}=IFCCARTESIANPOINT((0.,{height:?}));
#{a}=IFCAXIS2PLACEMENT2D(#{p},$);
#{c}=IFCCIRCLEHOLLOWPROFILEDEF(.AREA.,$,#{a},0.04,0.01);\n"
            )
        })
        .collect();
    let areas: Vec<String> = (80..89).map(|id| format!("#{id}")).collect();
    let source = format!(
        "#1=IFCCARTESIANPOINT((0.,0.));
#2=IFCDIRECTION((1.,0.));
#3=IFCVECTOR(#2,1.);
#4=IFCLINE(#1,#3);
#5=IFCAXIS2PLACEMENT2D(#1,#2);
#6=IFCCIRCLE(#5,2.);
#7=IFCCIRCLE(#5,200.);
#8=IFCCURVESEGMENT(.CONTINUOUS.,#5,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(7.),#6);
#9=IFCCARTESIANPOINT(({x:?},{y:?}));
#10=IFCDIRECTION(({:?},{:?}));
#12=IFCAXIS2PLACEMENT2D(#9,#10);
#13=IFCCURVESEGMENT(.CONTINUOUS.,#12,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(89.8),#7);
#14=IFCCOMPOSITECURVE((#8,#13),.F.);
#15=IFCCURVESEGMENT(.CONTINUOUS.,#5,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(96.8),#4);
#17=IFCGRADIENTCURVE((#15),.F.,#14,$);
{pipes}#11=IFCCOMPOSITEPROFILEDEF(.AREA.,$,({}),$);
{}",
        3.5_f64.cos(),
        3.5_f64.sin(),
        areas.join(","),
        solid(17, &[(0., 0., 0.), (7., 0., 0.), (96.8, 0., 0.)])
    );
    assert_eq!(rings(&source, Medium).len(), 202);
    let cuts = take_line_cuts();
    assert!(matches!(cuts[..], [LineCut::TooFewPieces { drawn: 100, needed: 101, .. }]), "{cuts:?}");
}

#[test]
fn a_crest_is_followed_on_a_sampled_plan_too() {
    let crest = "#8=IFCCARTESIANPOINT((0.,100.));
#12=IFCDIRECTION((1.,0.02));
#10=IFCAXIS2PLACEMENT2D(#8,#12);
#13=IFCPOLYNOMIALCURVE(#5,(0.,1.),(0.,0.02,-1.E-4),$);
#14=IFCCURVESEGMENT(.CONTINUOUS.,#10,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(200.),#13);
#15=IFCCARTESIANPOINT((200.,100.));
#16=IFCDIRECTION((1.,-0.02));
#18=IFCAXIS2PLACEMENT2D(#15,#16);
#19=IFCCURVESEGMENT(.CONTINUOUS.,#18,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(200.04),#4);
#17=IFCGRADIENTCURVE((#14,#19),.F.,#7,$);";
    for plan in [SEGMENT_PLAN, "IFCPOLYLINE((#1,#9))"] {
        let source = on_line(plan, crest) + &solid(17, &[(0., 0., 0.), (200., 0., 0.)]);
        assert_follows(plan, &source, |p| p.x, |x| [x, 0., 100. + 0.02 * x - 1e-4 * x * x]);
    }
}

#[test]
fn distances_along_the_slope_are_followed() {
    // z = x² / 200 up to x = 100, 114.78 m along the slope. Equal shares of
    // that are longer in plan where the slope is small.
    let ramp = "#8=IFCPOLYNOMIALCURVE(#5,(0.,1.),(0.,0.,0.005),$);
#14=IFCCURVESEGMENT(.CONTINUOUS.,#5,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(114.779357469632),#8);
#15=IFCCARTESIANPOINT((100.,50.));
#16=IFCDIRECTION((1.,1.));
#18=IFCAXIS2PLACEMENT2D(#15,#16);
#19=IFCCURVESEGMENT(.CONTINUOUS.,#18,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(424.26),#4);
#17=IFCGRADIENTCURVE((#14,#19),.F.,#7,$);
#20=IFCDISTANCEEXPRESSION(0.,0.,0.,0.,.F.);
#21=IFCDISTANCEEXPRESSION(114.779357469632,0.,0.,0.,.F.);
#45=IFCSECTIONEDSOLIDHORIZONTAL(#17,(#11,#11),(#20,#21));";
    assert_follows("slope", &on_line(SEGMENT_PLAN, ramp), |p| p.x, |x| [x, 0., x * x / 200.]);
}

#[test]
fn the_tip_of_an_ellipse_is_followed() {
    // The tip, where R is 1 m and 0.36 m, lies at 203.2 m and 201.3 m.
    for (half, from, to) in [(10., 150., 250.), (6., 140., 260.)] {
        let source = format!(
            "#1=IFCCARTESIANPOINT((0.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,$,$);
#5=IFCELLIPSE(#4,100.,{half:?});
#11=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.01,0.01);
{}",
            solid(5, &[(from, 0., 0.), (to, 0., 0.)])
        );
        let angle = |p: Point3<f64>| (p.y / half).atan2(p.x / 100.).rem_euclid(std::f64::consts::TAU);
        assert_follows("ellipse", &source, angle, |t| [100. * t.cos(), half * t.sin(), 0.]);
    }
}

/// A flat plan under a rising arc that is vertical `radius` metres along it.
fn rising_arc(radius: f64, at: &[(f64, f64, f64)]) -> String {
    let arc = format!(
        "#8=IFCCIRCLE(#5,{radius:?});
#14=IFCCURVESEGMENT(.CONTINUOUS.,#5,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE({:?}),#8);
#17=IFCGRADIENTCURVE((#14),.F.,#7,$);",
        radius * std::f64::consts::FRAC_PI_2
    );
    on_line(SEGMENT_PLAN, &arc) + &solid(17, at)
}

#[test]
fn an_arc_that_ends_vertical_is_followed_or_reported() {
    let source = rising_arc(10., &[(0., 0., 0.), (9.999, 0., 0.)]);
    assert_follows("steep", &source, |p| p.x, |x| [x, 0., 10. - (100. - x * x).sqrt()]);
    assert!(take_line_cuts().is_empty());

    // Up to the vertical end itself it takes 4,101 and 5,001 pieces.
    for (radius, pieces) in [(8.2, 4_101), (10., 5_001)] {
        let source = rising_arc(radius, &[(0., 0., 0.), (radius, 0., 0.)]);
        assert_eq!(rings(&source, Medium).len(), MAX_PIECES + 1);
        let cuts = take_line_cuts();
        let [LineCut::TooFewPieces { drawn: MAX_PIECES, needed, .. }] = cuts[..] else { panic!("{cuts:?}") };
        assert!(needed.abs_diff(pieces) < 5, "R {radius}: {needed}");
    }
}

#[test]
fn an_offset_that_moves_away_from_the_curve_is_followed() {
    // Outwards from R 100 to R 105 over 10 m.
    let deck = "IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.)";
    let source = on_circle(100., deck, &[(0., 0., 0.), (10., -5., 0.)]);
    let path = |a: f64| [(100. + 50. * a) * a.cos(), (100. + 50. * a) * a.sin(), 0.];
    assert_follows("lateral", &source, |p| p.y.atan2(p.x), path);

    // 3 m outside a vertical arc of R 10, upright sections move along R 13.
    let source = rising_arc(10., &[(0., 0., -3.), (0.99, 0., -3.)]);
    assert_follows("vertical", &source, |p| p.x, |x| [x, 0., 10. - (169. - x * x).sqrt()]);
}

#[test]
fn a_corner_at_the_first_section_is_not_a_bend() {
    // A line that touches an arc of R 1,000 m, sampled to 16 chords. The first
    // section stands on the joint and heads along the line, all others along
    // the first chord. No number of pieces takes that corner away.
    let plan = "IFCINDEXEDPOLYCURVE(#50,(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4))),.F.)";
    let level = "#50=IFCCARTESIANPOINTLIST2D(((0.,0.),(10.,0.),(1010.,1000.),(10.,2000.)),$);
#14=IFCCURVESEGMENT(.CONTINUOUS.,#5,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(3000.),#4);
#17=IFCGRADIENTCURVE((#14),.F.,#7,$);";
    let source = on_line(plan, level) + &solid(17, &[(10., 0., 0.), (110., 0., 0.)]);
    assert_eq!(rings(&source, Medium).len(), 4, "pi / 32 of turning takes three pieces");
    assert!(take_line_cuts().is_empty());
}
