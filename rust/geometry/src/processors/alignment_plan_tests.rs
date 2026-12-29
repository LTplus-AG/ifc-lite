// SPDX-License-Identifier: MPL-2.0
//! Owned ribbon replay, extent and bounded sampling invariants.
use crate::program::OwnedConstructor;
use crate::processors::IfcAlignmentProcessor;
use ifc_lite_core::EntityDecoder;

fn lower(length: f64) -> OwnedConstructor {
    use crate::router::GeometryProcessor;
    let source = format!(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCCARTESIANPOINT((0.,{length},0.));
#3=IFCPOLYLINE((#1,#2));
#15=IFCALIGNMENT('id',$,$,$,$,$,#3,$,$);"
    );
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(15).unwrap();
    IfcAlignmentProcessor::new()
        .lower_owned(&entity, &mut decoder, crate::TessellationQuality::Medium, None)
        .expect("alignment constructor")
        .unwrap()
}

fn area(mesh: &crate::Mesh) -> f64 {
    mesh.indices
        .chunks_exact(3)
        .map(|triangle| {
            let point = |index: u32| {
                let i = index as usize * 3;
                nalgebra::Vector3::new(
                    mesh.positions[i] as f64,
                    mesh.positions[i + 1] as f64,
                    mesh.positions[i + 2] as f64,
                )
            };
            let a = point(triangle[0]);
            (point(triangle[1]) - a)
                .cross(&(point(triangle[2]) - a))
                .norm()
                * 0.5
        })
        .sum()
}

#[test]
fn alignment_ribbon_replays_after_decoder_disposal_with_fixed_width() {
    let plan = lower(4.);
    let mesh = plan.clone().evaluate().unwrap();
    assert_eq!(mesh.positions.len() / 3, 10);
    assert_eq!(mesh.indices.len() / 3, 8);
    assert!((area(&mesh) - 2.).abs() < 1e-12);
    assert!(mesh.positions.chunks_exact(3).all(|p| p[2] == 0.));
    assert_eq!(mesh.positions, plan.evaluate().unwrap().positions);
}

#[test]
fn long_alignment_sampling_stays_bounded_and_reaches_endpoint() {
    let mesh = lower(20000.).evaluate().unwrap();
    assert_eq!(mesh.positions.len() / 3, 10002);
    assert_eq!(mesh.indices.len() / 3, 10000);
    assert_eq!(mesh.positions[mesh.positions.len() - 2], 20000.);
    assert!((area(&mesh) - 10000.).abs() < 1e-8);
}

#[test]
fn alignment_without_axis_preserves_explicit_refusal() {
    let mut decoder = EntityDecoder::new("#15=IFCALIGNMENT('id',$,$,$,$,$,$,$,$);");
    let entity = decoder.decode_by_id(15).unwrap();
    let error = IfcAlignmentProcessor::new()
        .lower(&entity, &mut decoder)
        .unwrap_err();
    assert!(error
        .to_string()
        .contains("missing recognisable Axis curve"));
}

#[test]
fn ribbon_is_ccw_from_plus_z_with_left_vertices_on_the_left() {
    let mesh = lower(4.).evaluate().unwrap();
    // Heading +Y: left of the axis is -X, right is +X, per sample pair.
    assert!(mesh.positions[0] < 0. && mesh.positions[3] > 0.);
    for triangle in mesh.indices.chunks_exact(3) {
        let point = |index: u32| {
            let i = index as usize * 3;
            nalgebra::Vector3::new(
                mesh.positions[i] as f64,
                mesh.positions[i + 1] as f64,
                mesh.positions[i + 2] as f64,
            )
        };
        let a = point(triangle[0]);
        let normal = (point(triangle[1]) - a).cross(&(point(triangle[2]) - a));
        assert!(normal.z > 0., "triangle {triangle:?} faces down");
    }
}

/// An alignment heading east along the northing 5,500,000, where one f32 ULP
/// is 0.5: the ribbon's ±0.25 edges both round onto the axis.
const GEOREFERENCED: &str = "#1=IFCCARTESIANPOINT((500000.,5500000.,0.));
#2=IFCCARTESIANPOINT((500004.,5500000.,0.));
#3=IFCPOLYLINE((#1,#2));
#15=IFCALIGNMENT('id',$,$,$,$,$,#3,$,$);";

/// Every cross-section's width, left vertex to right, in the mesh's frame.
fn widths(mesh: &crate::Mesh) -> Vec<f64> {
    mesh.positions
        .chunks_exact(6)
        .map(|pair| {
            let d = |k: usize| pair[k + 3] as f64 - pair[k] as f64;
            (d(0).powi(2) + d(1).powi(2) + d(2).powi(2)).sqrt()
        })
        .collect()
}

#[test]
fn georeferenced_ribbon_keeps_its_width_on_the_product_path_a068() {
    use crate::router::GeometryProcessor;
    let mut decoder = EntityDecoder::new(GEOREFERENCED);
    let entity = decoder.decode_by_id(15).unwrap();
    let schema = ifc_lite_core::IfcSchema::new();
    let mesh = IfcAlignmentProcessor::new()
        .process(&entity, &mut decoder, &schema, crate::TessellationQuality::Medium)
        .unwrap();
    // Narrowed whole, both edges landed on 5,500,000: zero width, zero area.
    assert_eq!(widths(&mesh), [0.5; 5]);
    assert!((area(&mesh) - 2.).abs() < 1e-9);
    assert_eq!(mesh.origin, [500_002., 5_500_000., 0.]);
    let first = [mesh.positions[0] as f64 + mesh.origin[0], mesh.positions[1] as f64 + mesh.origin[1]];
    assert_eq!(first, [500_000., 5_500_000.25]);
}

#[test]
fn georeferenced_ribbon_subtracts_the_router_rtc_before_narrowing_a068() {
    let mut decoder = EntityDecoder::new(GEOREFERENCED);
    let entity = decoder.decode_by_id(15).unwrap();
    let rtc = (500_000., 5_500_000., 0.);
    // The owned path used to decline an RTC frame (`None`) altogether.
    let mesh = crate::router::GeometryProcessor::lower_owned(
        &IfcAlignmentProcessor::new(), &entity, &mut decoder, crate::TessellationQuality::Medium, Some(rtc),
    )
    .expect("the alignment lowers in the RTC frame")
    .unwrap()
    .evaluate()
    .unwrap();
    assert!(mesh.rtc_applied);
    assert_eq!(widths(&mesh), [0.5; 5]);
    assert_eq!(mesh.origin, [0.; 3]);
    assert_eq!(&mesh.positions[..3], [0., 0.25, 0.]);
}

#[test]
fn a_ribbon_near_the_origin_meshes_absolute_bit_for_bit_a068() {
    use crate::router::GeometryProcessor;
    let source = "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCCARTESIANPOINT((0.,4.,0.));#3=IFCPOLYLINE((#1,#2));#15=IFCALIGNMENT('id',$,$,$,$,$,#3,$,$);";
    let mut decoder = EntityDecoder::new(source);
    let entity = decoder.decode_by_id(15).unwrap();
    let schema = ifc_lite_core::IfcSchema::new();
    let mesh = IfcAlignmentProcessor::new()
        .process(&entity, &mut decoder, &schema, crate::TessellationQuality::Medium)
        .unwrap();
    assert_eq!(mesh.origin, [0.; 3]);
    assert!(!mesh.rtc_applied);
    assert_eq!(mesh.positions, lower(4.).evaluate().unwrap().positions);
}

#[test]
fn an_alignment_that_evaluates_to_non_finite_points_is_refused_a068() {
    // dz overflows to infinity over a unit run: the gradient is infinite and
    // the height at station 0 is `inf * 0`, NaN.
    let source = "#1=IFCCARTESIANPOINT((0.,0.,-1.7E308));#2=IFCCARTESIANPOINT((0.,1.,1.7E308));#3=IFCPOLYLINE((#1,#2));#15=IFCALIGNMENT('id',$,$,$,$,$,#3,$,$);";
    let mut decoder = EntityDecoder::new(source);
    let entity = decoder.decode_by_id(15).unwrap();
    let error = IfcAlignmentProcessor::new().lower(&entity, &mut decoder).unwrap_err();
    assert!(error.to_string().contains("non-finite"), "{error}");
}

#[test]
fn huge_finite_alignment_uses_a_finite_anchor_14118() {
    use crate::router::GeometryProcessor;
    let source = GEOREFERENCED.replace(",0.));", ",1.E308));");
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(15).unwrap();
    let mesh = IfcAlignmentProcessor::new()
        .process(&entity, &mut decoder, &ifc_lite_core::IfcSchema::new(), crate::TessellationQuality::Medium)
        .unwrap();
    assert_eq!(mesh.origin[2], 1.0e308);
    assert!(mesh.positions.iter().all(|x| x.is_finite()));
    assert_eq!(widths(&mesh), [0.5; 5]);
}

#[test]
fn unrepresentable_alignment_offsets_are_refused_14118() {
    use crate::router::GeometryProcessor;
    let source = GEOREFERENCED.replace(",0.));", ",1.E308));");
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(15).unwrap();
    for z in [0., -1.0e308] {
        // The first residual overflows only on narrowing, the second in f64.
        let result = IfcAlignmentProcessor::new()
            .lower_owned(&entity, &mut decoder, crate::TessellationQuality::Medium, Some((0., 0., z)))
            .unwrap()
            .and_then(|plan| plan.evaluate());
        assert!(result.is_err(), "RTC z = {z}");
    }
}
