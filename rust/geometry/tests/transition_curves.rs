// SPDX-License-Identifier: MPL-2.0
//! Every transition curve of an IFC4X3 alignment follows its exact axis.
//!
//! The reference axis does not use the sampler's formulas: it integrates the
//! curvature over the segment that IFC 4.3.2.0 §8.7.2.2 tabulates per
//! segment type. The entity constants come from equating the two.
use ifc_lite_core::{EntityDecoder, IfcSchema};
use ifc_lite_geometry::{
    sample_alignment_axes, GeometryRouter, Point3, ProfileProcessor, TessellationQuality,
};
use std::f64::consts::PI;

type Axis = Vec<[f64; 3]>;

/// A point every `length / panels`: x, y and heading, from the curvature
/// `kappa` by three-point Gauss rules for both integrals.
fn exact(kappa: &dyn Fn(f64) -> f64, length: f64, panels: usize) -> Axis {
    let nodes = [(-0.6_f64.sqrt(), 5.0 / 9.0), (0.0, 8.0 / 9.0), (0.6_f64.sqrt(), 5.0 / 9.0)];
    let turn = |from: f64, to: f64| -> f64 {
        let half = (to - from) / 2.0;
        nodes.iter().map(|(x, w)| w * kappa(from + half * (x + 1.0))).sum::<f64>() * half
    };
    let h = length / panels as f64;
    let (mut x, mut y, mut heading) = (0.0, 0.0, 0.0);
    let mut axis = vec![[x, y, heading]];
    for i in 0..panels {
        let from = i as f64 * h;
        for (node, weight) in nodes {
            let angle: f64 = heading + turn(from, from + h / 2.0 * (node + 1.0));
            x += weight * h / 2.0 * angle.cos();
            y += weight * h / 2.0 * angle.sin();
        }
        heading += turn(from, from + h);
        axis.push([x, y, heading]);
    }
    axis
}

struct Curve {
    name: &'static str,
    length: f64,
    kappa: Box<dyn Fn(f64) -> f64>,
    /// The entity for a file whose length unit is `unit` metres.
    entity: Box<dyn Fn(f64) -> String>,
}

/// The length `A` whose term adds `slope · sⁿ` to the curvature.
fn term(slope: f64, order: i32) -> Option<f64> {
    (slope != 0.0).then(|| slope.signum() * slope.abs().powf(-1.0 / (order + 1) as f64))
}

fn spiral(entity: &'static str, terms: Vec<Option<f64>>) -> Box<dyn Fn(f64) -> String> {
    Box::new(move |unit| {
        let terms: Vec<_> =
            terms.iter().map(|a| a.map_or("$".into(), |a| format!("{:?}", a / unit))).collect();
        format!("{entity}(#13,{})", terms.join(","))
    })
}

/// All five spirals over `l` metres from curvature `k1` to `k2`.
fn spirals(l: f64, k1: f64, k2: f64) -> Vec<Curve> {
    let d = k2 - k1;
    let k0 = term(k1, 0);
    let curve = |name, length, kappa, entity| Curve { name, length, kappa, entity };
    vec![
        curve("Helmert, first half", l / 2.0, Box::new(move |s| k1 + 2.0 * (s / l).powi(2) * d),
            spiral("IFCSECONDORDERPOLYNOMIALSPIRAL", vec![term(2.0 * d / l.powi(2), 2), None, k0])),
        curve("Helmert, second half", l / 2.0,
            Box::new(move |s| k1 + (1.0 - 2.0 * (0.5 - s / l).powi(2)) * d),
            spiral("IFCSECONDORDERPOLYNOMIALSPIRAL",
                vec![term(-2.0 * d / l.powi(2), 2), term(2.0 * d / l, 1), term(k1 + d / 2.0, 0)])),
        curve("Bloss", l, Box::new(move |s| k1 + (3.0 - 2.0 * s / l) * (s / l).powi(2) * d),
            spiral("IFCTHIRDORDERPOLYNOMIALSPIRAL",
                vec![term(-2.0 * d / l.powi(3), 3), term(3.0 * d / l.powi(2), 2), None, k0])),
        curve("Viennese bend", l,
            Box::new(move |s| {
                let x = s / l;
                k1 + d * x.powi(4) * (35.0 - 84.0 * x + 70.0 * x * x - 20.0 * x.powi(3))
            }),
            spiral("IFCSEVENTHORDERPOLYNOMIALSPIRAL",
                vec![term(-20.0 * d / l.powi(7), 7), term(70.0 * d / l.powi(6), 6),
                    term(-84.0 * d / l.powi(5), 5), term(35.0 * d / l.powi(4), 4), None, None, None, k0])),
        curve("cosine", l, Box::new(move |s| k1 + 0.5 * (1.0 - (PI * s / l).cos()) * d),
            spiral("IFCCOSINESPIRAL", vec![Some(-2.0 / d), term(k1 + d / 2.0, 0)])),
        curve("sine", l,
            Box::new(move |s| k1 + (s / l - (2.0 * PI * s / l).sin() / (2.0 * PI)) * d),
            spiral("IFCSINESPIRAL", vec![Some(-2.0 * PI / d), term(d / l, 1), k0])),
    ]
}

/// The cubic parabola y = x³ / (6RL), `length` metres along the curve.
fn cubic(l: f64, k: f64, length: f64) -> Curve {
    let a = k / (6.0 * l);
    // Curvature over arc length, by walking x with small midpoint steps.
    let rate = move |x: f64| 1.0 / (1.0 + (3.0 * a * x * x).powi(2)).sqrt();
    let steps = 400_000;
    let h = l / steps as f64;
    let mut x = vec![0.0_f64];
    for i in 0..steps {
        let mid = x[i] + h / 2.0 * rate(x[i]);
        x.push(x[i] + h * rate(mid));
    }
    Curve {
        name: "cubic parabola",
        length,
        kappa: Box::new(move |s| {
            let at = s / h;
            let i = (at as usize).min(steps - 1);
            let x = x[i] + (x[i + 1] - x[i]) * (at - i as f64);
            6.0 * a * x * rate(x).powi(3)
        }),
        entity: Box::new(move |unit| {
            format!("IFCPOLYNOMIALCURVE(#13,(0.,1.),(0.,0.,0.,{:?}),$)", a * unit * unit)
        }),
    }
}

fn unit_records(unit: f64) -> String {
    if unit == 1.0 {
        return "#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into();
    }
    format!(
        "#3=IFCCONVERSIONBASEDUNIT(#4,.LENGTHUNIT.,'unit',#5);#4=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#5=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE({unit:?}),#6);#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);"
    )
}

fn file(unit: f64, records: &str, segments: &str) -> String {
    format!(
        "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;DATA;
#1=IFCPROJECT('p',$,$,$,$,$,$,$,#2);#2=IFCUNITASSIGNMENT((#3));{}
#10=IFCCARTESIANPOINT((0.,0.));#13=IFCAXIS2PLACEMENT2D(#10,$);
{records}
#25=IFCCOMPOSITECURVE(({segments}),.F.);
#26=IFCSHAPEREPRESENTATION($,'Axis',$,(#25));
#27=IFCPRODUCTDEFINITIONSHAPE($,$,(#26));
#28=IFCALIGNMENT('a',$,'Road',$,$,$,#27,$);
ENDSEC;END-ISO-10303-21;",
        unit_records(unit)
    )
}

/// One segment at the origin, heading along +X. Lengths in file units.
fn single(unit: f64, entity: &str, start: f64, length: f64) -> String {
    let records = format!(
        "#17={entity};
#24=IFCCURVESEGMENT(.CONTINUOUS.,#13,IFCLENGTHMEASURE({start:?}),IFCLENGTHMEASURE({length:?}),#17);"
    );
    file(unit, &records, "#24")
}

fn drawn(data: &str) -> ifc_lite_geometry::Result<Vec<Point3<f64>>> {
    let mut decoder = EntityDecoder::new(data);
    let curve = decoder.decode_by_id(25)?;
    ProfileProcessor::new(IfcSchema::new()).get_curve_points(&curve, &mut decoder, TessellationQuality::Medium)
}

/// Largest distance in metres from `axis` to the drawn line.
fn off_axis(axis: &Axis, line: &[Point3<f64>], unit: f64) -> f64 {
    let mut worst = 0.0_f64;
    for [x, y, _] in axis {
        let nearest = line.windows(2).map(|w| {
            let (ax, ay) = (w[0].x * unit, w[0].y * unit);
            let (ex, ey) = (w[1].x * unit - ax, w[1].y * unit - ay);
            let t = (((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey)).clamp(0.0, 1.0);
            (x - ax - t * ex).hypot(y - ay - t * ey)
        });
        worst = worst.max(nearest.fold(f64::INFINITY, f64::min));
    }
    worst
}

fn check(what: &str, curve: &Curve, unit: f64) {
    let what = format!("{what}, {}, unit {unit}", curve.name);
    let data = single(unit, &(curve.entity)(unit), 0.0, curve.length / unit);
    let line = drawn(&data).unwrap();
    let axis = exact(&*curve.kappa, curve.length, 2_000);
    let off = off_axis(&axis, &line, unit);
    assert!(off < 0.6e-3, "{what}: {off} m off the axis with {} points", line.len());

    // Every drawn point, the end included, lies on the axis at its station.
    let chords = line.len() - 1;
    let stations = exact(&*curve.kappa, curve.length, chords * 8);
    for (i, p) in line.iter().enumerate() {
        let [x, y, _] = stations[i * 8];
        let error = (p.x * unit - x).hypot(p.y * unit - y);
        assert!(error < 1e-6, "{what}: point {i} of {chords} is {error} m off");
    }
    // The last chord has the direction of the axis in its middle.
    let last = line[chords] - line[chords - 1];
    let turn = last.y.atan2(last.x) - stations[chords * 8 - 4][2];
    assert!(turn.sin().abs() < 1e-4, "{what}: end direction off by {turn}");
}

#[test]
fn transition_curves_follow_the_axis_to_both_sides() {
    for (what, l, k1, k2) in [
        ("into a left arc", 100.0, 0.0, 1.0 / 300.0),
        ("into a right arc", 100.0, 0.0, -1.0 / 300.0),
        ("out of an arc", 100.0, 1.0 / 300.0, 0.0),
        ("right to left", 60.0, -1.0 / 600.0, 1.0 / 400.0),
        ("fast line", 200.0, 0.0, 1.0 / 1500.0),
        ("tram", 20.0, 0.0, 1.0 / 25.0),
    ] {
        for curve in spirals(l, k1, k2) {
            check(what, &curve, 1.0);
        }
        if k1 == 0.0 {
            check(what, &cubic(l, k2, 0.95 * l), 1.0);
        }
    }
}

#[test]
fn transition_curves_follow_the_axis_in_millimetres_and_feet() {
    for unit in [0.001, 0.3048] {
        for curve in spirals(100.0, 0.0, 1.0 / 300.0) {
            check("left", &curve, unit);
            // On this gentle bend, changing units must not multiply the
            // work or exhaust a sampling cap. Allow rounding at ceil().
            let data = single(unit, &(curve.entity)(unit), 0.0, curve.length / unit);
            let chords = drawn(&data).unwrap().len() - 1;
            assert!(chords.abs_diff(curve.length as usize) <= 1, "{}: {chords}", curve.name);
        }
        check("left", &cubic(100.0, -1.0 / 300.0, 95.0), unit);
    }
}

/// The part of a curve from `start`, and the same part driven backwards.
#[test]
fn transition_curves_start_anywhere_and_run_both_ways() {
    let mut curves = spirals(100.0, 0.0, 1.0 / 300.0);
    curves.retain(|c| ["Bloss", "Viennese bend"].contains(&c.name));
    curves.push(cubic(100.0, 1.0 / 300.0, 95.0));
    for curve in &curves {
        let (start, length) = (30.0, 50.0);
        let entity = (curve.entity)(1.0);
        let forward = exact(&|s| (curve.kappa)(start + s), length, 1_000);
        let back = exact(&|s| -(curve.kappa)(start + length - s), length, 1_000);
        for (axis, from, by) in [(&forward, start, length), (&back, start + length, -length)] {
            let line = drawn(&single(1.0, &entity, from, by)).unwrap();
            let off = off_axis(axis, &line, 1.0);
            let end = axis[1_000];
            let p = line[line.len() - 1];
            let gap = (p.x - end[0]).hypot(p.y - end[1]);
            assert!(off < 0.6e-3 && gap < 1e-6, "{} from {from} by {by}: {off}, end {gap}", curve.name);
        }
    }
    // A cosine or sine wave spans its segment, so only the sense can change.
    for curve in spirals(100.0, 0.0, 1.0 / 300.0).iter().filter(|c| c.name.ends_with("sine")) {
        let back = exact(&|s| -(curve.kappa)(100.0 - s), 100.0, 1_000);
        let line = drawn(&single(1.0, &(curve.entity)(1.0), 100.0, -100.0)).unwrap();
        assert!(off_axis(&back, &line, 1.0) < 0.6e-3, "{} backwards", curve.name);
    }
}

/// 50 m straight, 100 m transition, 50 m arc, with and without the closing
/// zero-length segment: points along the axis and objects placed on it.
#[test]
fn objects_stand_on_the_axis_of_a_whole_track() {
    for unit in [1.0, 0.001] {
        let mut curves = spirals(100.0, 0.0, 1.0 / 300.0);
        curves.retain(|c| c.length == 100.0);
        for curve in &curves {
            for closed in [true, false] {
                whole_track(curve, unit, closed);
            }
        }
    }
}

fn whole_track(curve: &Curve, unit: f64, closed: bool) {
    let track = |s: f64| match s {
        s if s < 50.0 => 0.0,
        s if s > 150.0 => 1.0 / 300.0,
        s => (curve.kappa)(s - 50.0),
    };
    let axis = exact(&track, 200.0, 20_000);
    let mut records = format!(
        "#14=IFCDIRECTION((1.,0.));#15=IFCVECTOR(#14,1.);#16=IFCLINE(#10,#15);\n#17={};\n#18=IFCCIRCLE(#13,{:?});\n",
        (curve.entity)(unit),
        300.0 / unit
    );
    let mut segments = Vec::new();
    let end = if closed { 4 } else { 3 };
    for (i, (from, length, parent)) in
        [(0, 50.0, 16), (50, 100.0, 17), (150, 50.0, 18), (200, 0.0, 16)].into_iter().enumerate().take(end)
    {
        let [x, y, heading] = axis[from * 100];
        let id = 40 + 4 * i;
        records += &format!(
            "#{id}=IFCCARTESIANPOINT(({:?},{:?}));#{}=IFCDIRECTION(({:?},{:?}));#{}=IFCAXIS2PLACEMENT2D(#{id},#{});
#{}=IFCCURVESEGMENT(.CONTSAMEGRADIENT.,#{},IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE({:?}),#{parent});\n",
            x / unit, y / unit, id + 1, heading.cos(), heading.sin(), id + 2, id + 1, id + 3, id + 2, length / unit
        );
        segments.push(format!("#{}", id + 3));
    }
    let stations = [25, 75, 100, 125, 150, 175];
    for (i, s) in stations.iter().enumerate() {
        let id = 70 + 3 * i;
        records += &format!(
            "#{id}=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({:?}),$,$,$,#25);#{}=IFCAXIS2PLACEMENTLINEAR(#{id},$,$);#{}=IFCLINEARPLACEMENT($,#{},$);\n",
            *s as f64 / unit, id + 1, id + 2, id + 1
        );
    }
    let data = file(unit, &records, &segments.join(","));
    let what = format!("{}, unit {unit}, closed {closed}", curve.name);

    let mut decoder = EntityDecoder::new(&data);
    let router = GeometryRouter::with_scale(unit);
    for (i, s) in stations.iter().enumerate() {
        let placement = decoder.decode_by_id(72 + 3 * i as u32).unwrap();
        let m = router.resolve_linear_placement_local_strict(&placement, &mut decoder).unwrap();
        let [x, y, heading] = axis[s * 100];
        let gap = (m[12] * unit - x).hypot(m[13] * unit - y);
        assert!(gap < 0.6e-3, "{what}: object at {s} m is {gap} m off");
        // The frame follows one chord, so it may turn by half a step.
        let turn = (m[1].atan2(m[0]) - heading).sin().abs();
        assert!(turn < 2.5e-3, "{what}: object at {s} m turned by {turn}");
    }

    let report = sample_alignment_axes(&data, Default::default()).unwrap();
    assert_eq!(report.axes.len(), 1, "{what}: {:?}", report.diagnostics);
    assert!((report.axes[0].geometric_horizontal_length_m - 200.0).abs() < 1e-6, "{what}");
    for sample in &report.axes[0].samples {
        let at = sample.geometric_horizontal_distance_m * 100.0;
        let i = (at as usize).min(axis.len() - 2);
        let t = at - i as f64;
        let [x, y] = [0, 1].map(|c| axis[i][c] + t * (axis[i + 1][c] - axis[i][c]));
        let gap = (sample.point[0] - x).hypot(sample.point[1] - y);
        assert!(gap < 0.6e-3, "{what}: axis at {} m is {gap} m off", at / 100.0);
    }
}

#[test]
fn very_long_transition_curves_are_refused_by_name_before_the_work() {
    for (entity, name) in [
        ("IFCTHIRDORDERPOLYNOMIALSPIRAL(#13,-110.,100.,$,$)", "IfcThirdOrderPolynomialSpiral"),
        ("IFCCOSINESPIRAL(#13,-600.,600.)", "IfcCosineSpiral"),
        ("IFCPOLYNOMIALCURVE(#13,(0.,1.),(0.,0.,0.,1.E-9),$)", "IfcPolynomialCurve"),
    ] {
        for length in [1.0e7, -1.0e7, 1.0e300] {
            let error = drawn(&single(1.0, entity, 0.0, length)).unwrap_err().to_string();
            assert!(error.contains(name) && error.contains("integration limit"), "{error}");
        }
    }
}

// #16116: endpoint tangents and the midpoint alone miss this reverse bend.
#[test]
fn a_short_reverse_bend_needs_more_than_one_chord() {
    for unit in [1.0, 0.001, 0.3048] {
        let curve = spirals(1.0, -1.0 / 12.5, 1.0 / 12.5)
            .into_iter().find(|curve| curve.name == "cosine").unwrap();
        let line = drawn(&single(unit, &(curve.entity)(unit), 0.0, 1.0 / unit)).unwrap();
        let axis = exact(&*curve.kappa, 1.0, 2_000);
        assert!(off_axis(&axis, &line, unit) < 0.6e-3);
    }
}

#[test]
fn chord_limit_refuses_a_tight_transition_instead_of_returning_a_coarse_axis() {
    let entity = "IFCCOSINESPIRAL(#13,-600.,600.)";
    let error = drawn(&single(1.0, entity, 0.0, 10_000.0)).unwrap_err().to_string();
    assert!(error.contains("IfcCosineSpiral") && error.contains("chord limit"), "{error}");
    // A much gentler bend can still fit.
    let gentle = "IFCCOSINESPIRAL(#13,-6000.,6000.)";
    let line = drawn(&single(1.0, gentle, 0.0, 10_000.0)).unwrap();
    assert_eq!(line.len(), 4097);
}

#[test]
fn polynomial_parameter_trims_are_never_read_as_lengths() {
    let entity = "IFCPOLYNOMIALCURVE(#13,(0.,1.),(0.,0.,0.,1.E-5),$)";
    let data = single(1.0, entity, 30.0, 50.0);
    for value in ["30.0", "50.0"] {
        let data = data.replace(&format!("IFCLENGTHMEASURE({value})"), &format!("IFCPARAMETERVALUE({value})"));
        let report = sample_alignment_axes(&data, Default::default()).unwrap();
        assert!(report.axes.is_empty() && !report.diagnostics.is_empty());
        assert!(!drawn(&data).is_ok_and(|line| line.len() >= 2));
    }
}

/// What cannot be read keeps the one chord it had and names itself.
#[test]
fn unreadable_curves_are_not_guessed() {
    for entity in [
        "IFCCOSINESPIRAL(#13,$,600.)",
        "IFCCOSINESPIRAL(#13,-600.,0.)",
        "IFCTHIRDORDERPOLYNOMIALSPIRAL(#13,-110.,'x',$,$)",
        "IFCPOLYNOMIALCURVE(#13,(0.,1.),$,(0.,0.,1.))",
        "IFCPOLYNOMIALCURVE(#13,(0.,1.),(0.,0.,0.,1.E-6),(0.,0.1))",
        "IFCPOLYNOMIALCURVE(#13,(0.,1.),(0.,0.,0.,0.,0.,0.,0.,0.,1.E-20),$)",
    ] {
        let data = single(1.0, entity, 0.0, 100.0);
        assert_eq!(drawn(&data).unwrap().len(), 2, "{entity}");
        let report = sample_alignment_axes(&data, Default::default()).unwrap();
        assert!(report.axes.is_empty() && !report.diagnostics.is_empty(), "{entity}");
    }
    // No direction anywhere along the curve: refused.
    let still = drawn(&single(1.0, "IFCPOLYNOMIALCURVE(#13,(5.,0.),(5.,0.),$)", 0.0, 100.0));
    assert!(still.unwrap_err().to_string().contains("no finite course"));
}

// #16116: use one decoder, covering the placement memo as well as the basis
// memo. Per-product processing can use a different decoder for every sign.
#[test]
fn cached_linear_placements_repeat_only_their_own_curve_report() {
    let data = file(1.0, "
#17=IFCCOSINESPIRAL(#13,$,600.);
#24=IFCCURVESEGMENT(.CONTINUOUS.,#13,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(100.),#17);
#31=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(50.),$,$,$,#25);
#32=IFCAXIS2PLACEMENTLINEAR(#31,$,$);
#33=IFCLINEARPLACEMENT($,#32,$);
#34=IFCLOCALPLACEMENT(#33,#13);
#50=IFCBUILDINGELEMENTPROXY('p',$,$,$,$,#34,$,$,$);
#51=IFCBUILDINGELEMENTPROXY('q',$,$,$,$,#33,$,$,$);", "#24");
    let mut decoder = EntityDecoder::new(&data);
    let router = GeometryRouter::with_scale(1.0);
    // A standalone profile read must not be counted against an unrelated
    // product resolved on the same thread.
    assert_eq!(drawn(&data).unwrap().len(), 2);
    let unrelated = decoder.decode_by_id(28).unwrap();
    router.resolve_scaled_placement(&unrelated, &mut decoder).unwrap();
    assert!(router.take_unsupported_items().is_empty());
    for id in [50, 51, 50] {
        let sign = decoder.decode_by_id(id).unwrap();
        let matrix = router.resolve_scaled_placement(&sign, &mut decoder).unwrap();
        assert_eq!(matrix[12], 50.0);
        assert_eq!(router.take_unsupported_items().get("IfcCosineSpiral"), Some(&1));
    }
}

#[test]
fn missing_trims_are_reported_but_zero_length_markers_are_quiet() {
    for (start, length, expected) in [
        ("$", "IFCLENGTHMEASURE(10.)", 1),
        ("IFCLENGTHMEASURE(0.)", "$", 1),
        ("IFCLENGTHMEASURE(0.)", "IFCLENGTHMEASURE(0.)", 0),
    ] {
        let data = file(1.0, &format!("
#17=IFCCOSINESPIRAL(#13,-600.,600.);
#24=IFCCURVESEGMENT(.CONTINUOUS.,#13,{start},{length},#17);"), "#24");
        let mut decoder = EntityDecoder::new(&data);
        let curve = decoder.decode_by_id(25).unwrap();
        let _axis = ifc_lite_geometry::AlignmentCurve::parse(&curve, &mut decoder);
        assert_eq!(decoder.refused_records(), expected, "{start}, {length}");
    }
}

// #16116: the product route has a dedicated ribbon processor. It does not
// go through the same diagnostic drain as a swept disk representation item.
#[test]
fn the_alignment_itself_reports_an_unreadable_curve() {
    let data = single(1.0, "IFCCOSINESPIRAL(#13,$,600.)", 0.0, 100.0);
    let mut decoder = EntityDecoder::new(&data);
    let router = GeometryRouter::with_scale(1.0);
    let alignment = decoder.decode_by_id(28).unwrap();
    let mesh = router.process_element(&alignment, &mut decoder).unwrap();
    assert!(!mesh.positions.is_empty());
    assert_eq!(router.take_unsupported_items().get("IfcCosineSpiral"), Some(&1));
    router.resolve_scaled_placement(&alignment, &mut decoder).unwrap();
    assert!(router.take_unsupported_items().is_empty());
}

// #16116: the same polynomial can occur as a plan curve or a vertical
// parabola. Only the former gains admission in the strict axis API.
#[test]
fn horizontal_polynomials_do_not_change_vertical_validation() {
    let plan = single(1.0, "IFCPOLYNOMIALCURVE(#13,(0.,1.),(0.,0.,0.0001),$)", 0.0, 100.0);
    assert_eq!(sample_alignment_axes(&plan, Default::default()).unwrap().axes.len(), 1);
    let gradient = plan.replace("#26=IFCSHAPEREPRESENTATION($,'Axis',$,(#25));", "
#30=IFCCARTESIANPOINT((100.,1.));
#31=IFCDIRECTION((1.,0.02));
#32=IFCAXIS2PLACEMENT2D(#30,#31);
#33=IFCVECTOR(#31,1.);
#34=IFCLINE(#30,#33);
#35=IFCCURVESEGMENT(.CONTINUOUS.,#32,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(0.),#34);
#36=IFCGRADIENTCURVE((#24,#35),.F.,#25,$);
#26=IFCSHAPEREPRESENTATION($,'Axis',$,(#36));");
    let report = sample_alignment_axes(&gradient, Default::default()).unwrap();
    assert!(report.axes.is_empty());
    assert!(report.diagnostics.iter().any(|d| d.message.contains("CurveSegment #24 is unsupported")));
    // The renderer still evaluates its height from the two authored grades.
    let mut decoder = EntityDecoder::new(&gradient);
    let curve = decoder.decode_by_id(36).unwrap();
    let axis = ifc_lite_geometry::AlignmentCurve::parse(&curve, &mut decoder).unwrap().unwrap();
    assert!((axis.evaluate(50.0).origin.z - 0.25).abs() < 1e-12);
}

#[test]
fn tight_cosine_ribbon_follows_the_refined_axis() {
    let data = single(1.0, "IFCCOSINESPIRAL(#13,-50.,50.)", 0.0, 20.0);
    let mut decoder = EntityDecoder::new(&data);
    let alignment = decoder.decode_by_id(28).unwrap();
    let mesh = GeometryRouter::with_scale(1.0).process_element(&alignment, &mut decoder).unwrap();
    let axis = exact(&|s| (1.0 - (PI * s / 20.0).cos()) / 50.0, 20.0, 2_000);
    // Welding may change vertex order. Recover each station from its two
    // sides using the triangle indices of the ribbon.
    let point = |i: u32| {
        let v = &mesh.positions[3 * i as usize..];
        Point3::new(f64::from(v[0]), f64::from(v[1]), f64::from(v[2]))
    };
    let centre = |a, b| point(a).lerp(&point(b), 0.5);
    let mut line = Vec::new();
    for pair in mesh.indices.chunks_exact(6) {
        line.push(centre(pair[0], pair[1]));
    }
    let last = &mesh.indices[mesh.indices.len() - 3..];
    line.push(centre(last[1], last[2]));
    assert!(off_axis(&axis, &line, 1.0) < 1e-3);
}

// #16116. A straight, a 100 m Bloss transition, then an arc at constant
// curvature. Round the last placement like an exporter, independently of
// the sampler's endpoint.
fn bloss_track(straight: f64, radius: f64, arc: f64, unit: f64, decimals: usize) -> String {
    let curves = spirals(100.0, 0.0, 1.0 / radius);
    let bloss = &curves[2];
    let [x, y, h] = exact(&bloss.kappa, 100.0, 1_000)[1_000];
    let start = straight / unit;
    let x = (straight + x) / unit;
    let y = y / unit;
    let records = format!(
        "#14=IFCDIRECTION((1.,0.));#15=IFCVECTOR(#14,1.);#16=IFCLINE(#10,#15);
#17={};#18=IFCCIRCLE(#13,{:?});
#19=IFCCARTESIANPOINT(({start:?},0.));#20=IFCAXIS2PLACEMENT2D(#19,$);
#21=IFCCARTESIANPOINT(({x:.decimals$},{y:.decimals$}));
#22=IFCDIRECTION(({:?},{:?}));#23=IFCAXIS2PLACEMENT2D(#21,#22);
#30=IFCCURVESEGMENT(.CONTINUOUS.,#13,0.,{start:?},#16);
#31=IFCCURVESEGMENT(.CONTINUOUS.,#20,0.,{:?},#17);
#32=IFCCURVESEGMENT(.CONTINUOUS.,#23,0.,{:?},#18);",
        (bloss.entity)(unit), radius / unit, h.cos(), h.sin(), 100.0 / unit, arc / unit
    );
    file(unit, &records, "#30,#31,#32")
}

#[test]
fn long_ribbons_keep_the_grid_and_extra_transition_stations() {
    for (straight, unit) in [(6_000.0, 1.0), (3_000.0, 0.001)] {
        let data = bloss_track(straight, 300.0, 50.0, unit, 8);
        let mut decoder = EntityDecoder::new(&data);
        let router = GeometryRouter::with_scale(unit);
        let alignment = decoder.decode_by_id(28).unwrap();
        let mesh = router.process_element(&alignment, &mut decoder).unwrap();
        assert!(mesh.indices.len() > 5_000 * 6, "grid alone at {unit} m per unit");
        assert!(router.take_unsupported_items().is_empty());
    }
}

#[test]
fn rounded_joins_keep_both_ribbon_edges_on_their_own_side() {
    for radius in [300.0, 450.0, 600.0] {
        // At R300 the 50.506 m lead-in rounds the arc start to (150.25,
        // 4.99). The resulting 2.81 mm join points nearly backwards.
        for (straight, decimals) in [(50.506, 2), (50.5, 3), (50.5, 6), (50.5, 8)] {
            let data = bloss_track(straight, radius, 50.0, 1.0, decimals);
            let mut decoder = EntityDecoder::new(&data);
            let alignment = decoder.decode_by_id(28).unwrap();
            let mesh = GeometryRouter::with_scale(1.0).process_element(&alignment, &mut decoder).unwrap();
            let y = |i: u32| f64::from(mesh.positions[3 * i as usize + 1]);
            let mut saw_midpoint = false;
            let check = |left, right| {
                // Heading stays between 0 and 1/3 radian on this track.
                assert!(y(left) - y(right) > 0.46, "R {radius}, {decimals} decimal places");
            };
            for pair in mesh.indices.chunks_exact(6) {
                check(pair[0], pair[1]);
                check(pair[5], pair[2]);
                let x = f64::from(mesh.positions[3 * pair[0] as usize]) + mesh.origin[0];
                if (x - 100.5).abs() < 0.6 {
                    // At the midpoint of this Bloss bend even the outer edge
                    // is below 1 m. A single chord puts it above 1 m.
                    assert!(y(pair[0]) + mesh.origin[1] < 1.0);
                    saw_midpoint = true;
                }
            }
            assert!(saw_midpoint);
        }
    }
}

#[test]
fn exhausting_extra_ribbon_knots_reports_and_keeps_the_grid() {
    // Two six-turn segments of nearly constant R25 need about 6,000 extra
    // knots. Each segment is below its own 4,096-chord limit.
    let length = 12.0 * PI * 25.0;
    let records = format!(
        "#17=IFCCOSINESPIRAL(#13,1.E12,25.);
#23=IFCCURVESEGMENT(.CONTINUOUS.,#13,0.,{length:?},#17);
#24=IFCCURVESEGMENT(.CONTINUOUS.,#13,0.,{length:?},#17);"
    );
    let data = file(1.0, &records, "#23,#24");
    let mut decoder = EntityDecoder::new(&data);
    let router = GeometryRouter::with_scale(1.0);
    let alignment = decoder.decode_by_id(28).unwrap();
    let mesh = router.process_element(&alignment, &mut decoder).unwrap();
    assert_eq!(mesh.indices.len(), (2.0 * length).ceil() as usize * 6);
    assert!(router.take_unsupported_items().contains_key("IfcAlignment"));
}

#[test]
fn a_tilted_transition_uses_the_projected_frame_and_refuses_bad_coordinates() {
    let data = single(1.0, "IFCCOSINESPIRAL(#13,-600.,600.)", 0.0, 20.0)
        .replace("#24=IFCCURVESEGMENT(.CONTINUOUS.,#13", "#34=IFCCARTESIANPOINT((0.,0.,0.));
#35=IFCDIRECTION((1.,0.,1.));#36=IFCDIRECTION((1.,0.,0.));
#37=IFCAXIS2PLACEMENT3D(#34,#35,#36);#24=IFCCURVESEGMENT(.CONTINUOUS.,#37");
    let points = drawn(&data).unwrap();
    assert!(points.len() > 2);
    assert!(points.iter().all(|p| (p.x + p.z).abs() < 1e-10));
    assert!(points.last().unwrap().y > 0.1);

    let broken = data.replace("(0.,0.,0.)", "(0.,'x',0.)");
    let mut decoder = EntityDecoder::new(&broken);
    let curve = decoder.decode_by_id(25).unwrap();
    let result = ProfileProcessor::new(IfcSchema::new()).get_curve_points(
        &curve, &mut decoder, TessellationQuality::Medium,
    );
    assert!(result.is_err());
    assert_eq!(decoder.refused_records(), 1);
}

// #16116. Genuine 20, 30 and 49 mm arc chords must still set the direction
// after the transition. The final section turns by arc / radius.
#[test]
fn closely_spaced_arc_chords_still_orient_the_ribbon() {
    for (unit, spacing) in [(0.001, 0.020), (0.001, 0.030), (0.001, 0.049), (0.0254, 0.030)] {
        let arc = spacing * 4096.0;
        let data = bloss_track(50.506, 300.0, arc, unit, 2);
        let mut decoder = EntityDecoder::new(&data);
        let alignment = decoder.decode_by_id(28).unwrap();
        let mesh = GeometryRouter::with_scale(unit).process_element(&alignment, &mut decoder).unwrap();
        let last = &mesh.indices[mesh.indices.len() - 3..];
        let left = &mesh.positions[last[2] as usize * 3..];
        let right = &mesh.positions[last[1] as usize * 3..];
        let heading = f64::from(right[0] - left[0]).atan2(f64::from(left[1] - right[1]));
        // The 0.5 mm band is only about 16 f32 steps wide at 350 m.
        assert!((heading - (50.0 + arc) / 300.0).abs() < 0.1, "{unit}, {spacing}: {heading}");
        let mid = mesh.indices.chunks_exact(6).find(|pair| {
            (f64::from(mesh.positions[3 * pair[0] as usize]) + mesh.origin[0] - 100.5).abs() < 0.6
        }).unwrap();
        assert!(f64::from(mesh.positions[3 * mid[0] as usize + 1]) + mesh.origin[1] < 1.0);
    }
}

#[test]
fn a_swept_rectangle_stays_square_at_the_rounded_join() {
    let data = bloss_track(50.506, 300.0, 50.0, 1.0, 2).replace("ENDSEC;END-ISO", "
#40=IFCCURVESEGMENT(.CONTINUOUS.,#13,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(201.),#16);
#41=IFCGRADIENTCURVE((#40),.F.,#25,$);
#42=IFCDIRECTION((0.,0.,1.));#43=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.2,2.);
#44=IFCFIXEDREFERENCESWEPTAREASOLID(#43,$,#41,$,$,#42);
#45=IFCSHAPEREPRESENTATION($,'Body','AdvancedSweptSolid',(#44));
#46=IFCPRODUCTDEFINITIONSHAPE($,$,(#45));
#47=IFCBUILDINGELEMENTPROXY('s',$,'Road',$,$,$,#46,$,$);
ENDSEC;END-ISO");
    let mut decoder = EntityDecoder::new(&data);
    let element = decoder.decode_by_id(47).unwrap();
    let mesh = GeometryRouter::with_scale(1.0).process_element(&element, &mut decoder).unwrap();
    let (sin, cos) = (50.0_f64 / 300.0).sin_cos();
    let mut corners = 0;
    for p in mesh.positions.chunks_exact(3) {
        let x = f64::from(p[0]) + mesh.origin[0] - 150.25;
        let y = f64::from(p[1]) + mesh.origin[1] - 4.99;
        if (x * cos + y * sin).abs() < 0.5 {
            let side = (y * cos - x * sin).abs();
            assert!((side - 1.0).abs() < 0.004, "turned section at {p:?}");
            corners += 1;
        }
    }
    assert!(corners >= 8, "expected both ends of the rounded join");
}

// #16116. The centreline alone cannot distinguish a short authored line
// from the gap to a closing marker at the very same coordinates.
fn small_piece(segments: &str) -> String {
    file(1.0, "
#14=IFCDIRECTION((1.,0.));#15=IFCVECTOR(#14,1.);#16=IFCLINE(#10,#15);
#17=IFCPOLYNOMIALCURVE(#13,(0.,1.),(0.,0.),$);
#18=IFCDIRECTION((1.,1.));#19=IFCCARTESIANPOINT((1.,0.));
#20=IFCAXIS2PLACEMENT2D(#19,#18);
#21=IFCCARTESIANPOINT((1.0212132034355965,0.02121320343559643));
#22=IFCAXIS2PLACEMENT2D(#21,$);
#23=IFCCARTESIANPOINT((1.,0.,1.));#24=IFCAXIS2PLACEMENT3D(#23,$,$);
#30=IFCCURVESEGMENT(.CONTINUOUS.,#13,0.,1.,#17);
#31=IFCCURVESEGMENT(.DISCONTINUOUS.,#20,0.,0.03,#16);
#32=IFCCURVESEGMENT(.DISCONTINUOUS.,#22,0.,0.,#16);
#33=IFCCURVESEGMENT(.CONTINUOUS.,#24,0.,0.,#16);
#34=IFCCOMPOSITECURVE((#30,#33,#32),.F.);
#35=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.F.,#34);
#36=IFCCOMPOSITECURVE((#35),.F.);
#37=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#36);
#38=IFCAXIS2PLACEMENT2D(#19,$);
#39=IFCCURVESEGMENT(.CONTINUOUS.,#38,0.,0.04,#16);
#40=IFCCARTESIANPOINT((1.04,0.));#41=IFCAXIS2PLACEMENT2D(#40,$);
#42=IFCCIRCLE(#13,25.);#43=IFCCURVESEGMENT(.DISCONTINUOUS.,#41,0.,2.,#42);
", segments)
}

fn ribbon_headings(data: &str) -> Vec<(f64, f64)> {
    let mut decoder = EntityDecoder::new(data);
    let alignment = decoder.decode_by_id(28).unwrap();
    let mesh = GeometryRouter::with_scale(1.0).process_element(&alignment, &mut decoder).unwrap();
    let section = |l: u32, r: u32| {
        let left = &mesh.positions[3 * l as usize..];
        let right = &mesh.positions[3 * r as usize..];
        let heading = f64::from(right[0] - left[0]).atan2(f64::from(left[1] - right[1]));
        (f64::from(left[0] + right[0]) * 0.5 + mesh.origin[0], heading)
    };
    let mut frames = vec![section(mesh.indices[0], mesh.indices[1])];
    frames.extend(mesh.indices.chunks_exact(6).map(|quad| section(quad[5], quad[2])));
    frames
}

#[test]
fn a_written_30_mm_kink_and_a_rounding_gap_have_different_end_sections() {
    let written = small_piece("#30,#31");
    let gap = small_piece("#30,#32");
    let points = drawn(&written).unwrap();
    let other = drawn(&gap).unwrap();
    assert_eq!(points.len(), 3);
    assert_eq!(other.len(), points.len());
    assert!(points.iter().zip(other).all(|(a, b)| (a - b).norm() < 1e-12));
    let end = |data: &str| ribbon_headings(data).last().unwrap().1;
    assert!((end(&written) - PI / 4.0).abs() < 1e-6);
    assert!(end(&gap).abs() < 1e-6);
    // A 30 mm gap beside a 40 mm chord is still large enough to keep
    // its own heading. A declared discontinuity always keeps it.
    let comparable = small_piece("#30,#39,#32").replace("1.021213", "1.061213");
    assert!((end(&comparable) - PI / 4.0).abs() < 1e-6);
    let kink = gap.replace(".CONTINUOUS.,#13", ".DISCONTINUOUS.,#13");
    assert!((end(&kink) - PI / 4.0).abs() < 1e-6);
}

#[test]
fn the_short_line_before_a_25_m_radius_arc_keeps_its_own_direction() {
    let frames = ribbon_headings(&small_piece("#30,#39,#43"));
    let (_, h) = frames.iter().find(|(x, _)| (x - 1.04).abs() < 1e-6).expect("line end");
    assert!(h.abs() < 1e-6, "borrowed the first arc chord at {h} radians");
}

#[test]
fn a_reversed_nested_gap_survives_projection_of_a_vertical_edge() {
    // The last gap becomes the first edge. The vertical step in #33
    // vanishes and the only substantial chord now heads west.
    let frames = ribbon_headings(&small_piece("#37"));
    assert!((frames[0].1.abs() - PI).abs() < 1e-6);
    let forward = ribbon_headings(&small_piece("#30,#33,#32"));
    assert!(forward.last().unwrap().1.abs() < 1e-6);
}
