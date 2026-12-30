// SPDX-License-Identifier: MPL-2.0
//! #15107. Exercise the public strict sampler and the permissive renderer path.
use ifc_lite_core::{EntityDecoder, IfcSchema};
use ifc_lite_geometry::{
    sample_alignment_axes, AlignmentSamplingDiagnosticCode, Point3, ProfileProcessor,
    TessellationQuality,
};

fn model(prefix: &str, constant: &str, length: &str) -> String {
    format!(
        "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;DATA;
#1=IFCPROJECT('p',$,$,$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));#3=IFCSIUNIT(*,.LENGTHUNIT.,{prefix},.METRE.);
#10=IFCCARTESIANPOINT((0.,0.));#13=IFCAXIS2PLACEMENT2D(#10,$);
#17=IFCCLOTHOID(#13,{constant});
#24=IFCCURVESEGMENT(.CONTINUOUS.,#13,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE({length}),#17);
#25=IFCCOMPOSITECURVE((#24),.F.);
#26=IFCSHAPEREPRESENTATION($,'Axis',$,(#25));
#27=IFCPRODUCTDEFINITIONSHAPE($,$,(#26));
#28=IFCALIGNMENT('a',$,'Road',$,$,$,#27,$);
ENDSEC;END-ISO-10303-21;"
    )
}

fn points(data: &str) -> ifc_lite_geometry::Result<Vec<Point3<f64>>> {
    let mut decoder = EntityDecoder::new(data);
    let curve = decoder.decode_by_id(25)?;
    ProfileProcessor::new(IfcSchema::new()).get_curve_points(
        &curve,
        &mut decoder,
        TessellationQuality::Medium,
    )
}

// Reproduce main's composite Simpson rule independently for a forward
// clothoid at the origin. Use the target's trig functions for exact parity.
fn check_points(data: &str, a: f64, length: f64, intervals: usize, exact: bool) {
    let actual = points(data).unwrap();
    assert_eq!(actual.len(), intervals + 1);
    let k = 1.0 / (2.0 * a * a);
    let mut xy = [0.0_f64; 2];
    let mut from = 0.0;
    for (i, point) in actual.iter().enumerate() {
        let to = length * (i as f64 / intervals as f64);
        let steps = (((to - from) / 0.25).ceil() as usize)
            .max(2)
            .next_multiple_of(2);
        let h = (to - from) / steps as f64;
        for (axis, value) in xy.iter_mut().enumerate() {
            let f = |s: f64| {
                let angle = k * s * s;
                if axis == 0 {
                    angle.cos()
                } else {
                    angle.sin()
                }
            };
            let mut sum = f(from) + f(to);
            for j in 1..steps {
                sum += f(from + j as f64 * h) * if j % 2 == 1 { 4.0 } else { 2.0 };
            }
            *value += sum * (h / 3.0);
        }
        if exact {
            assert_eq!(
                [point.x, point.y, point.z].map(f64::to_bits),
                [xy[0], xy[1], 0.0].map(f64::to_bits),
                "metre station {i}"
            );
        } else {
            // The millimetre result may round differently from the old
            // 0.25 mm integration. Compare every station within 1 nm.
            let error_mm = (point.x - xy[0]).hypot(point.y - xy[1]);
            assert!(
                error_mm < 1e-6 && point.z == 0.0,
                "mm station {i}: {error_mm}"
            );
        }
        from = to;
    }
}

#[test]
fn issue_15107_normal_metre_and_millimetre_clothoids_keep_every_point() {
    check_points(&model("$", "100.", "50."), 100.0, 50.0, 50, true);
    check_points(
        &model(".MILLI.", "100000.", "50000."),
        100_000.0,
        50_000.0,
        4096,
        false,
    );
}

#[test]
fn issue_15107_refuses_the_whole_axis_and_names_the_segment() {
    let data = model("$", "100.", "1.E7");
    let report = sample_alignment_axes(&data, Default::default()).unwrap();
    assert!(report.axes.is_empty());
    assert!(
        report.diagnostics.iter().any(|d| {
            d.express_id == Some(28)
                && matches!(d.code, AlignmentSamplingDiagnosticCode::InvalidAxis)
                && d.message.contains("Clothoid segment #24")
                && d.message.contains("integration limit")
        }),
        "{:?}",
        report.diagnostics
    );
}

#[test]
fn issue_15107_reverse_overrun_cannot_fall_back_to_a_projected_chord() {
    let error = points(&model("$", "100.", "-1.E7")).unwrap_err();
    assert!(error.to_string().contains("Clothoid segment #24"));
}

#[test]
fn issue_15107_millimetre_corridor_keeps_all_stations_and_the_strict_axis() {
    use std::fmt::Write;

    // Join 48 individually placed 200 m transitions. Use one measured
    // displacement to place the next origin exactly on the previous end.
    // Mirrored parents keep the corridor close to the X axis.
    const SEGMENTS: usize = 48;
    let template = model(".MILLI.", "1000000.", "200000.");
    let step = *points(&template).unwrap().last().unwrap();
    let mut records = String::from("#18=IFCCLOTHOID(#13,-1000000.);\n");
    let mut ids = Vec::new();
    let mut x = 0.0_f64;
    for i in 0..SEGMENTS {
        let location = 100 + 3 * i;
        let placement = location + 1;
        let id = location + 2;
        let (y, parent) = if i % 2 == 1 { (step.y, 18) } else { (0.0, 17) };
        writeln!(records, "#{location}=IFCCARTESIANPOINT(({x:?},{y:?}));").unwrap();
        writeln!(records, "#{placement}=IFCAXIS2PLACEMENT2D(#{location},$);").unwrap();
        writeln!(records, "#{id}=IFCCURVESEGMENT(.CONTINUOUS.,#{placement},IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(200000.),#{parent});").unwrap();
        ids.push(format!("#{id}"));
        x += step.x;
    }
    let before = template.split_once("#24=").unwrap().0;
    let after = template.split_once("#26=").unwrap().1;
    let data = format!(
        "{before}{records}#25=IFCCOMPOSITECURVE(({}),.F.);\n#26={after}",
        ids.join(",")
    );
    let path = points(&data).unwrap();
    assert_eq!(path.len(), SEGMENTS * 4096 + 1);
    let pitch = 200_000.0 / 4096.0;
    for pair in path.windows(2) {
        let chord = pair[1] - pair[0];
        assert!(chord.x > 0.0 && (chord.norm() - pitch).abs() < 1e-5);
    }

    // Exercise validation and drawing in the same scan. Together the old
    // file-unit rule charged more than 76 million steps for this corridor.
    let options = ifc_lite_geometry::AlignmentSamplingOptions {
        spacing_m: 199.0,
        ..Default::default()
    };
    let report = sample_alignment_axes(&data, options).unwrap();
    assert_eq!(report.axes.len(), 1, "{:?}", report.diagnostics);
    let axis = &report.axes[0];
    assert!((axis.geometric_horizontal_length_m - 9600.0).abs() < 0.001);
    assert_eq!(axis.samples.len(), 50);
    let end = axis.samples.last().unwrap().point;
    assert!((end[0] - x * 0.001).abs() < 1e-5 && end[1].abs() < 1e-5);
}
