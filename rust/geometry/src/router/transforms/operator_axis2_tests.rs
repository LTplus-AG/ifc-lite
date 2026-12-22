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
// magnitude. (A huge Axis2 parallel to a non-axis-aligned Axis1 is already
// degenerate, det 0, at base; it is not claimed here.)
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
// perpendicular to X (X·Y = -0.7071, det -0.7071). The exact rescale builds
// the frame the unscaled direction builds: orthonormal, det -1. This pins this
// one input; it makes no claim about main's absolute admission at large
// magnitudes in general.
#[test]
fn rescaled_axis2_ulps_off_a_diagonal_axis1_builds_the_unscaled_mirror_14048() {
    // Parsed, not written as literals: the first is not its shortest form.
    let [a, b] = ["1.0000000000000001E102", "9.999999999999999E101"].map(|r| r.parse::<f64>().unwrap());
    let m = nearly_parallel_axis2(&scaled_ratios([a, b, 0.0], 400));
    let [x, y, z] = [0, 1, 2].map(|c| Vector3::new(m[(0, c)], m[(1, c)], m[(2, c)]));
    for (name, axis) in [("X", x), ("Y", y), ("Z", z)] {
        assert!((axis.norm() - 1.0).abs() < 1e-12, "|{name}| = {} in {m:?}", axis.norm());
    }
    assert!(x.dot(&y).abs() < 1e-12, "X·Y = {} in {m:?}", x.dot(&y));
    assert!(y.dot(&z).abs() < 1e-12, "Y·Z = {} in {m:?}", y.dot(&z));
    assert!((m.determinant() + 1.0).abs() < 1e-12, "det {} in {m:?}", m.determinant());
}

// An Axis2 close to Axis1, whose projection (~1.4e-6) is admitted at both
// magnitudes, authored at ~1 and scaled by an exact power of two (2^700) past
// the rescale threshold: one direction, so one frame, bit for bit. Dividing by
// the largest ratio rounded the second ratio and moved the projected Y.
// (A closer pair is not comparable: at ~1 its projection falls under the
// absolute admission threshold and takes Z × X, as on main.)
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
