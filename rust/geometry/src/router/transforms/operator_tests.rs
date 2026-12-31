// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

// A zero IfcDirection((0,0,0)) as Axis1 made a bare normalize() emit NaN, and
// the operator matrix was returned Ok, silently poisoning every mapped vertex.
// The matrix must now be finite; its LocalOrigin is still mandatory (#7779).
#[test]
fn cartesian_transformation_operator_zero_axis_stays_finite() {
    let content = "\
#1=IFCDIRECTION((0.,0.,0.));
#2=IFCCARTESIANPOINT((0.,0.,0.));
#3=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#1,$,#2,$,$);
";
    let mut decoder = EntityDecoder::new(content);
    let entity = decoder.decode_by_id(3).unwrap();
    let m = parse_transformation_operator(&entity, &mut decoder)
        .expect("operator should still parse");
    assert!(m.iter().all(|v| v.is_finite()), "NaN in transform matrix: {m:?}");
}

// #1985: `IfcCartesianTransformationOperator2DnonUniform` keeps Scale2 at
// attribute 4 (it has no Axis3). Reading the 3D layout took Scale2 from the
// nonexistent attribute 5 — so Y silently fell back to the X scale — and fed
// attribute 4 (a REAL) to the Axis3 direction parse.
#[test]
fn operator_2d_non_uniform_reads_scale2_from_attribute_4() {
    let content = "\
#1=IFCCARTESIANPOINT((0.,0.));
#2=IFCCARTESIANTRANSFORMATIONOPERATOR2DNONUNIFORM($,$,#1,2.,5.);
";
    let mut decoder = EntityDecoder::new(content);
    let entity = decoder.decode_by_id(2).unwrap();
    let m = parse_transformation_operator(&entity, &mut decoder)
        .expect("2D non-uniform operator should parse");
    assert!((m[(0, 0)] - 2.0).abs() < 1e-12, "X scale: {m:?}");
    assert!((m[(1, 1)] - 5.0).abs() < 1e-12, "Y scale (Scale2, attr 4): {m:?}");
    // No Scale3 on the 2D form: Z keeps the uniform Scale, and the plane
    // normal stays +Z (attribute 4 must NOT have been read as Axis3).
    assert!((m[(2, 2)] - 2.0).abs() < 1e-12, "Z scale: {m:?}");
    assert!(m[(0, 2)].abs() < 1e-12 && m[(1, 2)].abs() < 1e-12, "Z axis: {m:?}");
}

// A frame WITHOUT a mirror (Axis2 agreeing with Axis3 × Axis1) must
// stay bit-identical to the plain cross product, so the frozen output corpus
// is unperturbed by the Axis2 support above. Axis3 = -X keeps the omitted
// twin right-handed too: its +Y default projects onto Axis3 × Axis1. With
// Axis3 = +X it would be a mirror (#8308, `operator_axis2_tests.rs`).
#[test]
fn consistent_axis2_keeps_the_cross_product_bits() {
    let with_axis2 = "\
#1=IFCDIRECTION((0.,0.6,0.8));
#2=IFCDIRECTION((0.,0.8,-0.6));
#3=IFCDIRECTION((-1.,0.,0.));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#1,#2,#4,$,#3);
";
    let without_axis2 = "\
#1=IFCDIRECTION((0.,0.6,0.8));
#3=IFCDIRECTION((-1.,0.,0.));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#1,$,#4,$,#3);
";
    let parse = |content: &str| {
        let mut decoder = EntityDecoder::new(content);
        let entity = decoder.decode_by_id(5).unwrap();
        parse_transformation_operator(&entity, &mut decoder).expect("operator should parse")
    };
    let a = parse(with_axis2);
    let b = parse(without_axis2);
    assert_eq!(
        a.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
        b.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
        "a consistent Axis2 must not perturb the derived frame"
    );
}
