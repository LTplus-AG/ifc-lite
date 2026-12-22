// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #8308: an omitted 3D Axis2 is IfcSecondProjAxis' +Y default, projected
//! against Axis3 and Axis1. It is not Axis3 × Axis1. The expected columns are
//! hand-derived from IfcBaseAxis(3, Axis1, Axis2, Axis3).

use super::*;

fn operator(record: &str) -> Matrix4<f64> {
    let content = format!(
        "#1=IFCDIRECTION((-1.,0.,0.));\n#2=IFCDIRECTION((0.,1.,0.));\n#3=IFCDIRECTION((0.,0.,-1.));\n\
         #4=IFCCARTESIANPOINT((0.,0.,0.));\n#5=IFCDIRECTION((1.,0.,0.));\n#6=IFCDIRECTION((0.6,0.8,0.));\n\
         #7=IFCDIRECTION((-0.8,0.6,0.));\n#8=IFCCARTESIANPOINT((0.,0.));\n#9=IFCDIRECTION((-1.,0.));\n\
         #11=IFCDIRECTION((0.,0.,1.));\n#12=IFCDIRECTION((0.,0.6,0.8));\n#10={record};\n"
    );
    let mut decoder = EntityDecoder::new(&content);
    let entity = decoder.decode_by_id(10).unwrap();
    parse_transformation_operator(&entity, &mut decoder).expect("operator should parse")
}

/// The X, Y, Z columns of the linear part.
fn columns(m: &Matrix4<f64>) -> [[f64; 3]; 3] {
    [0, 1, 2].map(|c| [m[(0, c)], m[(1, c)], m[(2, c)]])
}

fn assert_columns(record: &str, expected: [[f64; 3]; 3], det: f64) {
    let m = operator(record);
    let actual = columns(&m);
    for (a, e) in actual.iter().flatten().zip(expected.iter().flatten()) {
        assert!((a - e).abs() < 1e-12, "{record}: columns {actual:?}, expected {expected:?}");
    }
    assert!((m.determinant() - det).abs() < 1e-12, "{record}: det {}", m.determinant());
}

fn bits(m: &Matrix4<f64>) -> Vec<u64> {
    m.iter().map(|v| v.to_bits()).collect()
}

// #1985: Axis2 was never read, so a MIRRORING frame (Axis2 anti-parallel to
// Axis3 × Axis1) was silently un-mirrored into a right-handed one.
#[test]
fn operator_honours_a_mirroring_axis2() {
    let content = "\
#1=IFCDIRECTION((1.,0.,0.));
#2=IFCDIRECTION((0.,-1.,0.));
#3=IFCDIRECTION((0.,0.,1.));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#1,#2,#4,$,#3);
";
    let mut decoder = EntityDecoder::new(content);
    let entity = decoder.decode_by_id(5).unwrap();
    let m = parse_transformation_operator(&entity, &mut decoder)
        .expect("mirroring operator should parse");
    assert!(
        (m[(1, 1)] + 1.0).abs() < 1e-12,
        "Y axis must follow the supplied Axis2 (mirror), got {m:?}"
    );
    assert!(
        m.determinant() < 0.0,
        "a mirroring frame must keep its negative determinant: {m:?}"
    );
}

#[test]
fn omitted_axis2_with_reversed_axis1_is_a_mirror() {
    // D3 = +Z, D1 = -X; +Y is already perpendicular to both, so D2 = +Y.
    // Axis3 × Axis1 would give -Y: a 180° turn about Z instead of the mirror.
    for record in [
        "IFCCARTESIANTRANSFORMATIONOPERATOR3D(#1,$,#4,$,$)",
        // The #8308 reproduction: Scale 1 and Axis3 = +Z authored.
        "IFCCARTESIANTRANSFORMATIONOPERATOR3D(#1,$,#4,1.,#11)",
    ] {
        assert_columns(record, [[-1., 0., 0.], [0., 1., 0.], [0., 0., 1.]], -1.0);
    }
    // Omitting Axis2 and authoring it as +Y are the same operator, bit for bit.
    assert_eq!(
        bits(&operator("IFCCARTESIANTRANSFORMATIONOPERATOR3D(#1,$,#4,$,$)")),
        bits(&operator("IFCCARTESIANTRANSFORMATIONOPERATOR3D(#1,#2,#4,$,$)")),
    );
}

#[test]
fn omitted_axis2_with_reversed_axis3_is_a_mirror() {
    // D3 = -Z, D1 = IfcFirstProjAxis(-Z, $) = +X, D2 = +Y; Axis3 × Axis1 = -Y.
    assert_columns(
        "IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#4,$,#3)",
        [[1., 0., 0.], [0., 1., 0.], [0., 0., -1.]],
        -1.0,
    );
    // The non-uniform subtype shares the derivation; Scale2 scales the +Y column.
    assert_columns(
        "IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM($,$,#4,2.,#3,3.,4.)",
        [[2., 0., 0.], [0., 3., 0.], [0., 0., -4.]],
        -24.0,
    );
}

#[test]
fn omitted_axis2_in_an_oblique_frame_projects_plus_y() {
    // D3 = +X, D1 = (0, 0.6, 0.8). Axis3 × Axis1 = (0, -0.8, 0.6), but
    // IfcSecondProjAxis projects +Y: (0,1,0) - 0.6·D1 = (0, 0.64, -0.48), which
    // normalises to (0, 0.8, -0.6). That is a mirror: det = -1.
    assert_columns(
        "IFCCARTESIANTRANSFORMATIONOPERATOR3D(#12,$,#4,$,#5)",
        [[0., 0.6, 0.8], [0., 0.8, -0.6], [1., 0., 0.]],
        -1.0,
    );
}

#[test]
fn omitted_axis2_in_a_right_handed_frame_keeps_the_cross_product_bits() {
    // D1 = (0.6, 0.8, 0): +Y projects onto (-0.8, 0.6, 0) = Axis3 × Axis1, so
    // the frame stays a rotation and keeps the exact cross-product bits.
    let omitted = operator("IFCCARTESIANTRANSFORMATIONOPERATOR3D(#6,$,#4,$,$)");
    let authored = operator("IFCCARTESIANTRANSFORMATIONOPERATOR3D(#6,#7,#4,$,$)");
    assert_eq!(bits(&omitted), bits(&authored));
    assert_columns(
        "IFCCARTESIANTRANSFORMATIONOPERATOR3D(#6,$,#4,$,$)",
        [[0.6, 0.8, 0.], [-0.8, 0.6, 0.], [0., 0., 1.]],
        1.0,
    );
    // The identity operator is untouched.
    assert_eq!(
        bits(&operator("IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#4,$,$)")),
        bits(&Matrix4::identity()),
    );
}

#[test]
fn omitted_axis2_that_projects_to_nothing_falls_back_to_the_cross_product() {
    // D1 = +Y: the +Y default has no component left, which the schema leaves
    // undefined. Axis3 × Axis1 = -X keeps the frame a finite quarter turn.
    assert_columns(
        "IFCCARTESIANTRANSFORMATIONOPERATOR3D(#2,$,#4,$,$)",
        [[0., 1., 0.], [-1., 0., 0.], [0., 0., 1.]],
        1.0,
    );
    // D3 = +X, D1 = IfcFirstProjAxis(+X, $) = +Y, and +Y collapses again: Y = +Z.
    assert_columns(
        "IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#4,$,#5)",
        [[0., 1., 0.], [0., 0., 1.], [1., 0., 0.]],
        1.0,
    );
}

#[test]
fn omitted_axis2_of_a_2d_operator_is_the_orthogonal_complement() {
    // IfcBaseAxis 2D: no Axis2 means D2 = IfcOrthogonalComplement(D1). With
    // Axis1 = -X that is -Y, a 180° turn, never the 3D +Y default's mirror.
    assert_columns(
        "IFCCARTESIANTRANSFORMATIONOPERATOR2D(#9,$,#8,$)",
        [[-1., 0., 0.], [0., -1., 0.], [0., 0., 1.]],
        1.0,
    );
}

// A finite IfcDirection of magnitude 1e200 overflowed the norm to +inf, so
// `try_normalize` returned (0,0,0): Axis3 gave a NaN Y column, Axis2 a zero
// one (det 0), and a 2D Axis2 collapsed X and Y. For these axis-aligned or
// otherwise non-degenerate cases the frame matches the same direction at unit
// magnitude. (An Axis2 nearly parallel to Axis1 is covered by the #14257 tests
// at the end of this file.)
#[test]
fn huge_direction_ratios_build_the_unit_magnitude_frame_14048() {
    let cases = [
        ("#3=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#2,$,#1);", "(0.,0.,1.0E200)", "(0.,0.,1.)"),
        ("#3=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,#1,#2,$,$);", "(0.,-1.0E200,0.)", "(0.,-1.,0.)"),
        ("#3=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#1,$,#2,$,$);", "(1.0E200,1.0E200,0.)", "(1.,1.,0.)"),
        ("#3=IFCCARTESIANTRANSFORMATIONOPERATOR2D($,#1,#2,$);", "(1.0E200,1.0E200)", "(1.,1.)"),
    ];
    for (record, huge, unit) in cases {
        let parse = |ratios: &str| {
            let point = if record.contains("2D(") { "(0.,0.)" } else { "(0.,0.,0.)" };
            let content = format!("#1=IFCDIRECTION({ratios});\n#2=IFCCARTESIANPOINT({point});\n{record}\n");
            let mut decoder = EntityDecoder::new(&content);
            let entity = decoder.decode_by_id(3).unwrap();
            parse_transformation_operator(&entity, &mut decoder).expect("operator should parse")
        };
        let (m, expected) = (parse(huge), parse(unit));
        assert!(m.iter().all(|v| v.is_finite()), "{record} {huge}: NaN in {m:?}");
        assert!((m.determinant().abs() - 1.0).abs() < 1e-12, "{record} {huge}: det {}", m.determinant());
        assert!((m - expected).amax() < 1e-12, "{record} {huge}: {m:?} != {expected:?}");
    }
}

// Rescaling a huge Axis2 must not change whether its projection is
// admitted: (1e101, -1e94, 0) projects to -1e94 Y (a mirror), but after
// dividing by 1e101 the projection was 1e-7, below the absolute 1e-6
// threshold, and the mirror was dropped. After dividing (1e200, -1, 0)
// by 1e200 the projection is 1e-200, whose squared norm underflows to 0
// (dropping the mirror too), and (1e156, -2e-6, 0) left a subnormal
// projection that normalized to a non-unit Y. Explicit Axis1 = +X, 3D and 2D.
#[test]
fn huge_axis2_keeps_its_authored_mirror_14048() {
    let mut cases = Vec::new();
    for y in ["1.0E101,-1.0E94", "1.0E200,-1.", "1.0E170,-1.", "1.0E156,-2.0E-6"] {
        cases.push(("#4=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#1,#2,#3,$,$);", "(0.,0.,0.)", "(1.,0.,0.)".to_string(), format!("({y},0.)")));
        cases.push(("#4=IFCCARTESIANTRANSFORMATIONOPERATOR2D(#1,#2,#3,$);", "(0.,0.)", "(1.,0.)".to_string(), format!("({y})")));
    }
    for (record, point, axis1, axis2) in cases {
        let content = format!("#1=IFCDIRECTION({axis1});\n#2=IFCDIRECTION({axis2});\n#3=IFCCARTESIANPOINT({point});\n{record}\n");
        let mut decoder = EntityDecoder::new(&content);
        let entity = decoder.decode_by_id(4).unwrap();
        let m = parse_transformation_operator(&entity, &mut decoder).expect("operator should parse");
        let y = m.fixed_view::<3, 1>(0, 1);
        assert!((y.norm() - 1.0).abs() < 1e-12, "{record} {axis2}: |Y| = {}: {m:?}", y.norm());
        assert!((m[(1, 1)] + 1.0).abs() < 1e-12, "{record} {axis2}: Y must be the authored -Y: {m:?}");
        assert!((m.determinant() + 1.0).abs() < 1e-12, "{record} {axis2}: det {}", m.determinant());
    }
}

/// An Axis2 a few ULPs off a non-axis-aligned Axis1, at a magnitude past the
/// rescale threshold, parsed with Axis3 omitted.
fn nearly_parallel_axis2(axis2: &str) -> Matrix4<f64> {
    let content = format!(
        "#1=IFCDIRECTION((1.,1.,0.));\n#2=IFCDIRECTION(({axis2}));\n#3=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #4=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#1,#2,#3,$,$);\n"
    );
    let mut decoder = EntityDecoder::new(&content);
    let entity = decoder.decode_by_id(4).unwrap();
    parse_transformation_operator(&entity, &mut decoder).expect("operator should parse")
}

/// `ratios` scaled by the exact power of two `2^k`, as `IfcDirection` text.
fn scaled_ratios(ratios: [f64; 3], k: i32) -> String {
    let scale = 2f64.powi(k);
    ratios.map(|r| format!("{:?}", r * scale).replace('e', "E")).join(",")
}

// The review's Axis2, two ULPs off the diagonal Axis1 at ~1e102, scaled by
// 2^400 so it is rescaled. Dividing it by its largest ratio rounded each ratio
// on its own, by as much as the authored difference, and Y left the plane
// perpendicular to X (X·Y = -0.7071, det -0.7071). The exact rescale builds the
// frame the unscaled direction builds. That frame is Z × X: off this diagonal
// Axis1 a tilt of two ULPs may be rounding, so it is not a mirror at any
// magnitude. Off an axis-aligned Axis1 it is one (#14257, below).
#[test]
fn rescaled_axis2_ulps_off_a_diagonal_axis1_builds_the_unscaled_frame_14048() {
    // Parsed, not written as literals: the first is not its shortest form.
    let [a, b] = ["1.0000000000000001E102", "9.999999999999999E101"].map(|r| r.parse::<f64>().unwrap());
    let m = nearly_parallel_axis2(&scaled_ratios([a, b, 0.0], 400));
    assert_orthonormal(&m, "E102 * 2^400");
    assert!(
        (m.determinant() - 1.0).abs() < 1e-12,
        "det {} in {m:?}",
        m.determinant()
    );
    assert_eq!(
        bits(&m),
        bits(&nearly_parallel_axis2(&scaled_ratios([a, b, 0.0], 0)))
    );
}

// An Axis2 close to Axis1, whose projection (~1.4e-6) is admitted at both
// magnitudes, authored at ~1 and scaled by an exact power of two (2^700) past
// the rescale threshold: one direction, so one frame, bit for bit. Dividing by
// the largest ratio rounded the second ratio and moved the projected Y.
#[test]
fn power_of_two_scaled_axis2_builds_the_same_frame_bits_14048() {
    let unit = nearly_parallel_axis2(&scaled_ratios([1.000001, 0.999999, 0.0], 0));
    let huge = nearly_parallel_axis2(&scaled_ratios([1.000001, 0.999999, 0.0], 700));
    assert!(unit.determinant() < 0.0, "the authored mirror is kept: {unit:?}");
    assert_eq!(bits(&huge), bits(&unit), "{huge:?} != {unit:?}");
}

// A mixed-magnitude Axis2: a 1E308 ratio beside a -1E-6 one. Bringing the
// 1E308 ratio to ~1 made the small one subnormal; it read back as
// +9.999999999177334e-7, failed the 1e-6 admission and lost the mirror (+Y,
// det +1). Main, unscaled, keeps it: -Y, det -1. Rescaling only to ~2^500
// keeps every ratio normal.
#[test]
fn mixed_magnitude_axis2_keeps_its_small_ratio_and_the_mirror_14048() {
    for axis1 in ["$", "#5"] {
        for axis3 in ["$", "#6"] {
            let content = format!(
                "#1=IFCDIRECTION((1.E308,-1.0000000000000002E-6,0.));\n#2=IFCCARTESIANPOINT((0.,0.,0.));\n\
                 #5=IFCDIRECTION((1.,0.,0.));\n#6=IFCDIRECTION((0.,0.,1.));\n\
                 #4=IFCCARTESIANTRANSFORMATIONOPERATOR3D({axis1},#1,#2,$,{axis3});\n"
            );
            let mut decoder = EntityDecoder::new(&content);
            let entity = decoder.decode_by_id(4).unwrap();
            let m = parse_transformation_operator(&entity, &mut decoder).expect("operator should parse");
            let label = format!("Axis1 {axis1}, Axis3 {axis3}");
            assert_eq!([m[(0, 1)], m[(1, 1)], m[(2, 1)]], [0.0, -1.0, 0.0], "{label}: Y in {m:?}");
            assert!((m.determinant() + 1.0).abs() < 1e-12, "{label}: det {}", m.determinant());
        }
    }
}

// IfcBaseAxis 2D: with no Axis1, X is Axis2's clockwise perpendicular when
// Axis2's in-plane part is not negligible. With Z = 1e308, scaling the
// full vector first underflows the squared XY length even before the
// length can be scaled back up. Neither Z value may change the frame.
#[test]
fn rescaled_2d_axis2_still_fixes_the_base_x_axis_14048() {
    for z in ["1.E200", "1.E308", "-1.E308"] {
        let content = format!(
            "#1=IFCDIRECTION((1.E-5,0.,{z}));\n#2=IFCCARTESIANPOINT((0.,0.));\n\
             #3=IFCCARTESIANTRANSFORMATIONOPERATOR2D($,#1,#2,$);\n"
        );
        let mut decoder = EntityDecoder::new(&content);
        let entity = decoder.decode_by_id(3).unwrap();
        let m = parse_transformation_operator(&entity, &mut decoder).expect("operator should parse");
        assert_eq!([m[(0, 0)], m[(1, 0)], m[(2, 0)]], [0.0, -1.0, 0.0], "Z={z}: X in {m:?}");
        assert_eq!([m[(0, 1)], m[(1, 1)], m[(2, 1)]], [1.0, 0.0, 0.0], "Z={z}: Y in {m:?}");
    }
}

/// Every pair of columns perpendicular and every column of unit length.
fn assert_orthonormal(m: &Matrix4<f64>, label: &str) {
    let linear = m.fixed_view::<3, 3>(0, 0);
    let error = (linear.transpose() * linear - nalgebra::Matrix3::identity()).amax();
    assert!(error < 1e-9, "{label}: not orthonormal by {error}: {m:?}");
}

/// `ratios` (STEP reals, comma separated) times `10^k`, as decimal text: what a
/// file holds, so each scale rounds on its own.
fn times_ten_to(ratios: &str, k: i32) -> String {
    let scale = |ratio: &str| {
        let (mantissa, exponent) = ratio.split_once('E').unwrap_or((ratio, "0"));
        format!("{mantissa}E{}", exponent.parse::<i32>().unwrap() + k)
    };
    ratios.split(',').map(scale).collect::<Vec<_>>().join(",")
}

/// The operator whose axes have these ratios; `$` omits one. Two ratios in
/// `axis2` make it a 2D operator, whose Axis3 must then be `$`.
fn operator_with_axes(axis1: &str, axis2: &str, axis3: &str) -> Matrix4<f64> {
    let two_d = axis2.split(',').count() == 2;
    let (mut content, mut refs) = (String::new(), Vec::new());
    for (id, ratios) in [(1, axis1), (2, axis2), (3, axis3)] {
        if ratios == "$" {
            refs.push("$".to_string());
        } else {
            content.push_str(&format!("#{id}=IFCDIRECTION(({ratios}));\n"));
            refs.push(format!("#{id}"));
        }
    }
    let (point, kind, last) = if two_d {
        ("0.,0.", "2D", String::new())
    } else {
        ("0.,0.,0.", "3D", format!(",{}", refs[2]))
    };
    content.push_str(&format!(
        "#4=IFCCARTESIANPOINT(({point}));\n\
         #5=IFCCARTESIANTRANSFORMATIONOPERATOR{kind}({},{},#4,${last});\n",
        refs[0], refs[1]
    ));
    let mut decoder = EntityDecoder::new(&content);
    let entity = decoder.decode_by_id(5).unwrap();
    parse_transformation_operator(&entity, &mut decoder).expect("operator should parse")
}

// #14257: Axis2 was admitted when its projection was longer than an absolute
// 1e-6. From a magnitude of about 1e10 the rounding left by the projection is
// longer than that, and Y was built from it.
#[test]
fn axis2_parallel_to_axis1_is_refused_at_every_scale_14257() {
    // Two ULPs at most: at E16, E19 and E22 the two ratios even parse to the
    // same number, so no rule that admits the tilt elsewhere could be consistent.
    let digits = "1.0000000000000001,9.999999999999999E-1";
    let flat = operator_with_axes("1.,1.", "1.,1.", "$");
    let spatial = operator_with_axes("1.,1.,0.", "1.,1.,0.", "$");
    assert!((spatial.determinant() - 1.0).abs() < 1e-12, "{spatial:?}");
    for k in [0, 12, 16, 19, 20, 22, 50, 102, 120, 150, 300, -150, -300] {
        let axis2 = times_ten_to(digits, k);
        assert_eq!(
            bits(&operator_with_axes("1.,1.", &axis2, "$")),
            bits(&flat),
            "2D {axis2}"
        );
        let m = operator_with_axes("1.,1.,0.", &format!("{axis2},0."), "$");
        assert_eq!(bits(&m), bits(&spatial), "3D {axis2}: {m:?}");
    }
    // The issue's other report: det was 0.034.
    let m = operator_with_axes("$", "1.E12,0.,0.", "1.,2.,3.");
    assert_orthonormal(&m, "1E12");
    assert!(
        (m.determinant() - 1.0).abs() < 1e-12,
        "det {}",
        m.determinant()
    );
}

// One direction, one frame: `10^k` times the same ratios is the same Axis2, so
// it is a mirror at every `k` or at none, and the frame does not move.
#[test]
fn axis2_builds_the_same_frame_at_every_scale_14257() {
    // (Axis1, Axis2, Axis3, mirror). (1,2,3) and (3,0,-1) give Z × X = (2,-10,6).
    let cases = [
        ("$", "0.,-1.,0.", "$", true),
        ("$", "0.3,-0.7,0.2", "$", true),
        ("$", "0.3,0.7,0.2", "$", false),
        // 1e-7 off Axis1 = +X, but nothing in it rounds.
        ("$", "1.,-1.E-7,0.", "$", true),
        ("1.,2.,3.", "0.2,-1.,0.6", "3.,0.,-1.", false),
        ("1.,2.,3.", "-0.2,1.,-0.6", "3.,0.,-1.", true),
        // Along Axis1, against it, and in the plane of Axis1 and Axis3.
        ("1.,2.,3.", "0.1,0.2,0.3", "3.,0.,-1.", false),
        ("1.,2.,3.", "-0.7,-1.4,-2.1", "3.,0.,-1.", false),
        ("1.,2.,3.", "0.4,0.2,0.2", "3.,0.,-1.", false),
        ("$", "1.,0.,0.", "1.,2.,3.", false),
        // 2D, where Axis2 alone also fixes X.
        ("$", "0.,-1.", "$", false),
        ("$", "-0.3,-0.4", "$", false),
        ("1.,0.", "0.3,-0.4", "$", true),
        ("1.,2.", "0.1,0.2", "$", false),
    ];
    let mut wrong = Vec::new();
    for (axis1, axis2, axis3, mirror) in cases {
        let det = if mirror { -1.0 } else { 1.0 };
        let unit = operator_with_axes(axis1, axis2, axis3);
        for k in -300..=300 {
            let m = operator_with_axes(axis1, &times_ten_to(axis2, k), axis3);
            if (m.determinant() - det).abs() < 1e-9 && (m - unit).amax() < 1e-9 {
                assert_orthonormal(&m, axis2);
            } else {
                wrong.push((axis1, axis2, axis3, k, m.determinant()));
            }
        }
    }
    assert!(
        wrong.is_empty(),
        "{} wrong frames, first {:?}",
        wrong.len(),
        &wrong[..wrong.len().min(8)]
    );
}

// In an axis-aligned frame Z × X has two exact zeros, so our own arithmetic adds no
// rounding to the tilt: the sign of the one ratio left decides, however small it is
// and at ordinary magnitude too, even where an exporter's rounding wrote it. An
// absolute 1e-6 dropped the mirrors below it.
#[test]
fn a_tiny_tilt_in_an_axis_aligned_frame_is_a_mirror_14257() {
    for tilt in ["1.E-5", "1.E-7", "1.E-16", "1.E-300"] {
        for (sign, det) in [("-", -1.0), ("", 1.0)] {
            for (axis1, axis2, axis3) in [
                ("$", format!("1.,{sign}{tilt},0."), "$"),
                ("1.,0.", format!("1.,{sign}{tilt}"), "$"),
                ("0.,3.,0.", format!("0.,1.,{sign}{tilt}"), "2.,0.,0."),
            ] {
                let m = operator_with_axes(axis1, &axis2, axis3);
                assert_orthonormal(&m, &axis2);
                assert!(
                    (m.determinant() - det).abs() < 1e-12,
                    "{axis1} {axis2} {axis3}: det {}",
                    m.determinant()
                );
            }
        }
    }
}

// Bringing 1E308 down to ~2^500 takes a ratio below about 1E-166 to zero. The
// side is read from the authored ratios, so the mirror stays.
#[test]
fn a_mirror_survives_beside_a_huge_ratio_14257() {
    for tilt in ["1.E-160", "1.E-200", "1.E-307"] {
        for (sign, det) in [("-", -1.0), ("", 1.0)] {
            for (axis1, axis2, axis3) in [
                ("$", format!("1.E308,{sign}{tilt},0."), "$"),
                ("$", format!("-1.E308,{sign}{tilt},0."), "$"),
                ("1.,0.", format!("1.E308,{sign}{tilt}"), "$"),
                ("0.,3.,0.", format!("0.,1.E308,{sign}{tilt}"), "2.,0.,0."),
            ] {
                let m = operator_with_axes(axis1, &axis2, axis3);
                assert_orthonormal(&m, &axis2);
                assert!(
                    (m.determinant() - det).abs() < 1e-12,
                    "{axis1} {axis2} {axis3}: det {}",
                    m.determinant()
                );
            }
        }
    }
}

// An axis that loses a small ratio at unit length must not make an Axis2 along
// it, or on the unmirrored side of it, look tilted to the mirrored side. Each row
// is a large ratio, the small one beside it in that axis, and the small one in
// Axis2.
#[test]
fn an_axis2_along_an_axis_that_lost_a_ratio_is_no_mirror_14257() {
    for (large, axis_small, axis2_small) in [
        ("1.E308", "-1.E-200", "-1.E-200"),
        ("1.E308", "-1.E-200", "-1.E-201"),
        ("1.E308", "-1.E-200", "1.E-201"),
        ("1.E308", "-1.E-160", "-1.E-160"),
        ("1.E308", "-1.E-160", "-1.E-161"),
        ("1.E308", "-1.E-17", "-1.E-17"),
        ("1.E150", "-1.E-200", "-1.E-200"),
        ("3.", "-5.E-324", "-5.E-324"),
    ] {
        for (axis1, axis2, axis3) in [
            (
                format!("{large},{axis_small},0."),
                format!("{large},{axis2_small},0."),
                "$".to_string(),
            ),
            (
                format!("{large},{axis_small}"),
                format!("{large},{axis2_small}"),
                "$".to_string(),
            ),
            // Along Axis3 instead: Axis1 = +Y.
            (
                "0.,1.,0.".to_string(),
                format!("{large},0.,{axis2_small}"),
                format!("{large},0.,{axis_small}"),
            ),
        ] {
            let m = operator_with_axes(&axis1, &axis2, &axis3);
            let label = format!("{axis1} | {axis2} | {axis3}");
            assert_orthonormal(&m, &label);
            assert!(
                (m.determinant() - 1.0).abs() < 1e-12,
                "{label}: det {}",
                m.determinant()
            );
        }
    }
    // A real mirror beside the same Axis1 stays one.
    for axis2 in [
        "0.,-1.,0.",
        "0.,-1.E-200,0.",
        "1.E308,-1.E-10,0.",
        "0.3,-0.7,0.2",
    ] {
        let m = operator_with_axes("1.E308,-1.E-200,0.", axis2, "$");
        assert_orthonormal(&m, axis2);
        assert!(
            (m.determinant() + 1.0).abs() < 1e-12,
            "{axis2}: det {}",
            m.determinant()
        );
    }
}

// Axis1 nearly parallel to Axis3 fixes X only to about 1e-8 off perpendicular.
// Projecting off Z and then X carried that error into Y, enlarged by how close
// Axis2 lies to X: Y leaned 0.4 degrees towards Z.
#[test]
fn a_mirrored_y_is_perpendicular_when_axis1_is_nearly_axis3_14257() {
    for axis2 in ["-3.0002,-5.9999,5.", "-3.00002,-5.99999,5.", "0.,1.,0."] {
        let m = operator_with_axes("1.,2.,3.00000001", axis2, "1.,2.,3.");
        let [x, y, z] = [0, 1, 2].map(|c| Vector3::new(m[(0, c)], m[(1, c)], m[(2, c)]));
        assert!(m.determinant() < 0.0, "{axis2}: a mirror: {m:?}");
        for (dot, axis) in [(y.dot(&x), "X"), (y.dot(&z), "Z")] {
            assert!(dot.abs() < 1e-12, "{axis2}: Y·{axis} is {dot}: {m:?}");
        }
        assert!((y.norm() - 1.0).abs() < 1e-12, "{axis2}: |Y| {}", y.norm());
    }
}

// The control: an ordinary mirror keeps the bits of the plain projection, and a
// quarter turn whose sine carries f64 or f32 rounding stays a turn, whether +Y is
// omitted or authored.
#[test]
fn ordinary_axis2_keeps_its_output_bits_14257() {
    for (axis1, axis2, axis3) in [
        ("$", "0.,-1.,0.", "$"),
        ("$", "0.3,-0.7,0.2", "$"),
        ("1.,2.,3.", "-0.2,1.,-0.6", "3.,0.,-1."),
        ("0.6,0.8,0.", "0.8,-0.6,0.", "$"),
    ] {
        let m = operator_with_axes(axis1, axis2, axis3);
        let [x, y, z] = [0, 1, 2].map(|c| Vector3::new(m[(0, c)], m[(1, c)], m[(2, c)]));
        let raw = Vector3::from_iterator(axis2.split(',').map(|r| r.parse::<f64>().unwrap()));
        let projected = raw - z * raw.dot(&z);
        let projected = (projected - x * projected.dot(&x)).normalize();
        assert_eq!(
            y.map(f64::to_bits),
            projected.map(f64::to_bits),
            "{axis1} {axis2} {axis3}: {m:?}"
        );
        assert!(
            (m.determinant() + 1.0).abs() < 1e-12,
            "{axis2}: det {}",
            m.determinant()
        );
    }
    for axis1 in ["-6.123E-17,1.,0.", "-4.371139E-8,1.,0."] {
        for axis2 in ["$", "0.,1.,0."] {
            let m = operator_with_axes(axis1, axis2, "$");
            assert!(
                (m.determinant() - 1.0).abs() < 1e-12,
                "{axis1} {axis2}: {m:?}"
            );
        }
    }
}

// With an oblique Axis3 the small ratio an exporter leaves in Axis1 (cos 90° is
// 6.1E-17) is rounded away while X and Z × X are computed, so an Axis2 equal to
// Axis1 seemed to lie off it, at ordinary length. The axes as authored decide.
#[test]
fn an_axis2_equal_to_a_noisy_axis1_is_no_mirror_14257() {
    let small = [
        "6.123233995736766E-17",
        "1.E-17",
        "1.2246467991473532E-16",
        "1.E-20",
        "1.E-200",
    ];
    let mut rows = vec![
        ("0.,6.123233995736766E-17,1.".to_string(), "1.,2.,3."),
        ("1.,-1.E-17,0.".to_string(), "1.,1.,1."),
        ("1.,-2.E-17,0.".to_string(), "1.,1.,1."),
        ("1.E6,-1.E-12,0.".to_string(), "1.,1.,1."),
        ("10.,-1.877527055812E-15,0.".to_string(), "-2.,3.,1."),
        ("1.E12,-1.E-6,0.".to_string(), "1.,1.,1."),
        ("1.E100,-1.,0.".to_string(), "1.,1.,1."),
        // Longer than a square can hold, and with Axis3 as long.
        ("1.E308,-1.E291,0.".to_string(), "1.,1.,1."),
        ("1.E150,-1.E133,0.".to_string(), "1.E150,1.E150,1.E150"),
    ];
    for axis3 in [
        "1.,1.,1.",
        "1.,2.,3.",
        "1.,1.,2.",
        "0.3,-0.7,0.2",
        "0.4,0.15,-0.34",
        "3.,0.,-1.",
        "$",
    ] {
        for ratio in small {
            for (a, b) in [("", ""), ("", "-"), ("-", ""), ("-", "-")] {
                rows.push((format!("1.,{a}{ratio},{b}{ratio}"), axis3));
                rows.push((format!("{a}{ratio},1.,{b}{ratio}"), axis3));
                rows.push((format!("{a}{ratio},{b}{ratio},1."), axis3));
                rows.push((format!("1.,{a}{ratio},0."), axis3));
                rows.push((format!("0.,{a}{ratio},1."), axis3));
            }
        }
    }
    let mut wrong = Vec::new();
    for (axis1, axis3) in &rows {
        let m = operator_with_axes(axis1, axis1, axis3);
        assert_orthonormal(&m, axis1);
        if (m.determinant() - 1.0).abs() > 1e-12 {
            wrong.push((axis1, axis3));
        }
    }
    assert!(
        wrong.is_empty(),
        "{} of {} mirrored, first {:?}",
        wrong.len(),
        rows.len(),
        wrong[0]
    );
}

// Beside such an Axis1, the side of Axis2 is that of the small ratios together:
// Axis3 · (Axis1 × Axis2) is +1E-21 for the first row and -1E-21 for the second.
#[test]
fn an_axis2_beside_a_noisy_axis1_takes_its_own_side_14257() {
    for (axis2, det) in [("1.,-0.9E-20,0.", 1.0), ("1.,-1.1E-20,0.", -1.0)] {
        let m = operator_with_axes("1.,-1.E-20,0.", axis2, "1.,1.,1.");
        assert_orthonormal(&m, axis2);
        assert!((m.determinant() - det).abs() < 1e-12, "{axis2}: {m:?}");
    }
}

// The control for the first test: a real mirror beside the same small ratios stays
// one, at every length, and the scales of a non-uniform operator have no part in it.
#[test]
fn a_mirror_beside_a_noisy_axis1_stays_a_mirror_14257() {
    for (axis1, axis2, axis3) in [
        ("1.,-1.E-17,0.", "0.,-1.,1.", "1.,1.,1."),
        ("1.,-1.E-17,0.", "1.,-1.01,1.", "1.,1.,1."),
        ("0.,6.123233995736766E-17,1.", "-2.,1.,0.", "1.,2.,3."),
        ("1.E308,-1.E291,0.", "0.,-1.,1.", "1.,1.,1."),
        ("1.,-1.E-17,0.", "0.,-1.,0.", "$"),
        ("$", "0.,1.,-1.", "0.,-1.,-1."),
    ] {
        for k in [-300, -20, 0, 20, 300] {
            let axis2 = times_ten_to(axis2, k);
            let m = operator_with_axes(axis1, &axis2, axis3);
            assert_orthonormal(&m, &axis2);
            assert!(
                (m.determinant() + 1.0).abs() < 1e-12,
                "{axis1} | {axis2} | {axis3}: {m:?}"
            );
        }
        // Subnormal ratios are exact too.
        let axis2 = times_ten_to(axis2, -318);
        let m = operator_with_axes(axis1, &axis2, axis3);
        assert!(
            (m.determinant() + 1.0).abs() < 1e-12,
            "{axis1} | {axis2} | {axis3}: {m:?}"
        );
    }
    for (axis2, det) in [("1.,-1.E-17,0.", 30.0), ("0.,-1.,1.", -30.0)] {
        let content = format!(
            "#1=IFCDIRECTION((1.,-1.E-17,0.));\n#2=IFCDIRECTION(({axis2}));\n#3=IFCDIRECTION((1.,1.,1.));\n\
             #4=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #5=IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM(#1,#2,#4,2.,#3,3.,5.);\n"
        );
        let mut decoder = EntityDecoder::new(&content);
        let entity = decoder.decode_by_id(5).unwrap();
        let m =
            parse_transformation_operator(&entity, &mut decoder).expect("operator should parse");
        assert!(
            (m.determinant() - det).abs() < 1e-9,
            "{axis2}: det {}",
            m.determinant()
        );
    }
}

// An Axis1 too short to be read, or parallel to Axis3, gives way to another axis,
// and its ratios do not describe the frame. Only a tilt above 1e-6, as a length and
// as a part of Axis2's largest ratio, chooses a side there. An equal Axis2 never does.
#[test]
fn an_axis2_beside_a_replaced_axis_14257() {
    for (axis1, axis2, axis3, det) in [
        ("1.E-10,-1.E-12,0.", "1.E-10,-1.E-12,0.", "$", 1.0),
        ("-8.E-10,0.,1.", "-8.E-10,0.,1.", "$", 1.0),
        ("-3.E1,2.E7,1.E19", "-3.E1,2.E7,1.E19", "$", 1.0),
        ("3.E1,-2.E7,-1.E19", "3.E1,-2.E7,-1.E19", "$", 1.0),
        ("-9.E30,-5.E9,-1.E300", "-9.E30,-5.E9,-1.E300", "$", 1.0),
        ("9.E30,5.E9,-1.E300", "9.E30,5.E9,-1.E300", "$", 1.0),
        ("0.,0.,1.", "1.E20,0.,1.E20", "$", 1.0),
        ("0.,0.,1.", "-1.E20,0.,1.E20", "$", -1.0),
        ("0.,1.E-10,0.", "0.,-1.,0.", "$", -1.0),
        (
            "-6.123233995736766E-17,0.,1.",
            "-6.123233995736766E-17,0.,1.",
            "0.,0.,1.",
            1.0,
        ),
        ("1.,0.,0.", "1.,0.,-1.E-9", "0.,1.E-10,0.", 1.0),
        ("1.,0.,0.", "0.,-1.,0.", "0.,1.E-10,0.", -1.0),
    ] {
        let m = operator_with_axes(axis1, axis2, axis3);
        assert_orthonormal(&m, axis2);
        assert!(
            (m.determinant() - det).abs() < 1e-12,
            "{axis1} | {axis2} | {axis3}: {m:?}"
        );
    }
}
