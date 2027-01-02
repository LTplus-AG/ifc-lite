// SPDX-License-Identifier: MPL-2.0
//! Construction invariants for owned production extrusion plans.

use super::ExtrusionPlan;
use crate::processors::ExtrudedAreaSolidProcessor;
use crate::{GeometryProcessor, Mesh, TessellationQuality};
use ifc_lite_core::{EntityDecoder, IfcSchema};

const HOLED: &str = "\
#1=IFCCARTESIANPOINT((-2.,-2.));\n#2=IFCCARTESIANPOINT((2.,-2.));\n\
#3=IFCCARTESIANPOINT((2.,2.));\n#4=IFCCARTESIANPOINT((-2.,2.));\n\
#5=IFCPOLYLINE((#1,#2,#3,#4,#1));\n\
#6=IFCCARTESIANPOINT((-1.,-1.));\n#7=IFCCARTESIANPOINT((-1.,1.));\n\
#8=IFCCARTESIANPOINT((1.,1.));\n#9=IFCCARTESIANPOINT((1.,-1.));\n\
#10=IFCPOLYLINE((#6,#7,#8,#9,#6));\n\
#11=IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#5,(#10));\n\
#12=IFCDIRECTION((0.,3.,4.));\n#13=IFCCARTESIANPOINT((7.,11.,13.));\n\
#14=IFCAXIS2PLACEMENT3D(#13,$,$);\n#15=IFCEXTRUDEDAREASOLID(#11,#14,#12,5.);";

fn owned_plan(content: &str) -> crate::Result<ExtrusionPlan> {
    let schema = IfcSchema::new();
    let processor = ExtrudedAreaSolidProcessor::new(schema);
    let mut decoder = EntityDecoder::new(content);
    let entity = decoder.decode_by_id(15)?;
    processor.lower(&entity, &mut decoder, TessellationQuality::Medium)
}

fn bounds(mesh: &Mesh) -> ([f32; 3], [f32; 3]) {
    let mut minimum = [f32::INFINITY; 3];
    let mut maximum = [f32::NEG_INFINITY; 3];
    for point in mesh.positions.chunks_exact(3) {
        for axis in 0..3 {
            minimum[axis] = minimum[axis].min(point[axis]);
            maximum[axis] = maximum[axis].max(point[axis]);
        }
    }
    (minimum, maximum)
}

fn signed_volume(mesh: &Mesh) -> f64 {
    mesh.indices
        .chunks_exact(3)
        .map(|triangle| {
            let point = |index: u32| {
                let index = index as usize * 3;
                nalgebra::Vector3::new(
                    mesh.positions[index] as f64,
                    mesh.positions[index + 1] as f64,
                    mesh.positions[index + 2] as f64,
                )
            };
            point(triangle[0]).dot(&point(triangle[1]).cross(&point(triangle[2]))) / 6.0
        })
        .sum()
}

#[test]
fn owned_oblique_holed_plan_replays_without_source_or_decoder() {
    // The owned String, decoder and processor all die before replay.
    let plan = {
        let source = HOLED.to_owned();
        owned_plan(&source).unwrap()
    };
    let ExtrusionPlan::Regions {
        source_id,
        profile_id,
        regions,
        direction,
        depth,
        position,
        ..
    } = &plan
    else {
        panic!("nonempty holed source must have regions")
    };
    assert_eq!((*source_id, *profile_id), (15, 11));
    assert_eq!(regions.len(), 1);
    assert_eq!(
        regions[0].outer.len(),
        5,
        "retain authored closing point through production profile admission"
    );
    assert_eq!(regions[0].holes.len(), 1);
    assert_eq!(*direction, nalgebra::Vector3::new(0., 3., 4.));
    assert_eq!(*depth, 5.);
    assert_eq!(position.unwrap()[(2, 3)], 13.);
    let mesh = plan.evaluate().unwrap();
    // Area 16 - 4, vertical height 5 * (4 / 5); shear shifts top by +3 Y.
    assert_eq!(bounds(&mesh), ([5., 9., 13.], [9., 16., 17.]));
    assert!((signed_volume(&mesh) - 48.).abs() < 1e-9);
    let replay = plan.clone().evaluate().unwrap();
    assert_eq!(mesh.positions, replay.positions);
    assert_eq!(mesh.indices, replay.indices);
    assert_eq!(mesh.normals, replay.normals);
}

#[test]
fn empty_profile_short_circuits_unreadable_parameters() {
    let source = "#5=IFCPOLYLINE(());\n\
        #11=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#5);\n\
        #15=IFCEXTRUDEDAREASOLID(#11,#999,$,$);";
    let plan = owned_plan(source).unwrap();
    assert!(matches!(
        plan,
        ExtrusionPlan::Empty {
            source_id: 15,
            profile_id: 11
        }
    ));
    assert!(plan.evaluate().unwrap().is_empty());
}

#[test]
fn disjoint_composite_regions_replay_as_separate_areas_with_their_holes() {
    let source = HOLED.replace(
        "#15=IFCEXTRUDEDAREASOLID(#11,#14,#12,5.);",
        "#20=IFCCARTESIANPOINT((20.,0.));\n#21=IFCAXIS2PLACEMENT2D(#20,$);\n\
         #22=IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,2.,2.);\n\
         #23=IFCCOMPOSITEPROFILEDEF(.AREA.,$,(#11,#22),$);\n\
         #15=IFCEXTRUDEDAREASOLID(#23,#14,#12,5.);",
    );
    let plan = owned_plan(&source).unwrap();
    let ExtrusionPlan::Regions {
        profile_id,
        regions,
        ..
    } = &plan
    else {
        panic!("regions")
    };
    assert_eq!(*profile_id, 23);
    assert_eq!(regions.len(), 2);
    assert_eq!(regions[0].holes.len(), 1);
    assert!(regions[1].holes.is_empty());
    let mesh = plan.evaluate().unwrap();
    assert_eq!(bounds(&mesh), ([5., 9., 13.], [28., 16., 17.]));
    assert!((signed_volume(&mesh) - 64.).abs() < 1e-9);
}

#[test]
fn malformed_direction_is_refused_before_missing_depth_and_bad_position() {
    let source = HOLED
        .replace(
            "#12=IFCDIRECTION((0.,3.,4.));",
            "#12=IFCDIRECTION((0.,0.,0.));",
        )
        .replace(
            "#15=IFCEXTRUDEDAREASOLID(#11,#14,#12,5.);",
            "#15=IFCEXTRUDEDAREASOLID(#11,#999,#12,$);",
        );
    let error = owned_plan(&source).unwrap_err();
    assert_eq!(
        error.to_string(),
        "Geometry processing error: ExtrudedAreaSolid has zero-length ExtrudedDirection"
    );
    let source = source.replace(
        "#12=IFCDIRECTION((0.,0.,0.));",
        "#12=IFCCARTESIANPOINT((0.,0.,0.));",
    );
    // #7880: the canonical leaf reader refuses the wrong-kind direction
    // before either the missing Depth or dangling Position is consulted.
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(15).unwrap();
    let error = ExtrudedAreaSolidProcessor::new(IfcSchema::new())
        .lower(&entity, &mut decoder, TessellationQuality::Medium)
        .unwrap_err();
    assert!(matches!(error, crate::Error::CoreError(ifc_lite_core::Error::MalformedRecord(12))));
    assert_eq!(
        error.to_string(),
        "Core parser error: Entity #12 is malformed geometry input; refused"
    );
    assert_eq!(decoder.refused_records(), 1);
}

#[test]
fn explicit_vertical_direction_and_missing_position_remain_admitted() {
    // #7880: missing Position stays identity with an explicit valid +Z direction.
    let source = HOLED
        .replace(
            "#12=IFCDIRECTION((0.,3.,4.));",
            "#12=IFCDIRECTION((0.,0.,1.));",
        )
        .replace(
            "#15=IFCEXTRUDEDAREASOLID(#11,#14,#12,5.);",
            "#15=IFCEXTRUDEDAREASOLID(#11,$,#12,5.);",
        );
    let plan = owned_plan(&source).unwrap();
    let ExtrusionPlan::Regions {
        direction,
        position,
        ..
    } = &plan
    else {
        panic!("regions")
    };
    assert_eq!(*direction, nalgebra::Vector3::new(0., 0., 1.));
    assert!(position.is_none());
    let mesh = plan.evaluate().unwrap();
    assert_eq!(bounds(&mesh), ([-2., -2., 0.], [2., 2., 5.]));
    assert!((signed_volume(&mesh) - 60.).abs() < 1e-9);
}

#[test]
fn two_ratio_zero_direction_is_refused_without_inventing_z_7880() {
    // #7880: promotion to Z=0 preserves the authored zero vector; it must
    // refuse instead of inventing a vertical extrusion of the holed profile.
    let source = HOLED.replace(
        "#12=IFCDIRECTION((0.,3.,4.));",
        "#12=IFCDIRECTION((0.,0.));",
    );
    let error = owned_plan(&source).unwrap_err();
    assert!(matches!(error, crate::Error::GeometryError(_)));
    assert_eq!(
        error.to_string(),
        "Geometry processing error: ExtrudedAreaSolid has zero-length ExtrudedDirection"
    );
}

#[test]
fn production_processor_uses_owned_construction_for_holed_solid() {
    let schema = IfcSchema::new();
    let processor = ExtrudedAreaSolidProcessor::new(schema.clone());
    let mut decoder = EntityDecoder::new(HOLED);
    let entity = decoder.decode_by_id(15).unwrap();
    let mesh = processor
        .process(&entity, &mut decoder, &schema, TessellationQuality::Medium)
        .unwrap();
    assert_eq!(bounds(&mesh), ([5., 9., 13.], [9., 16., 17.]));
    assert!((signed_volume(&mesh) - 48.).abs() < 1e-9);
}

/// The downward twin of the oblique holed solid must be its mirror in Z,
/// wound outward. The plain shear has `det = dz < 0` there, a reflection,
/// and the mesher never flips winding, so every triangle faced inward:
/// `signed_volume == -48`, closed but inside out, which any exact-kernel
/// boolean (an opening or clipping) then reads as the complement.
#[test]
fn oblique_downward_holed_plan_is_wound_outward() {
    let source = HOLED.replace(
        "#12=IFCDIRECTION((0.,3.,4.));",
        "#12=IFCDIRECTION((0.,3.,-4.));",
    );
    let plan = owned_plan(&source).unwrap();
    let mesh = plan.evaluate().unwrap();
    // Vertical height 5 * (4 / 5) downward from z = 13; the far cap is
    // shifted by +3 Y, exactly as for the upward twin.
    assert_eq!(bounds(&mesh), ([5., 9., 9.], [9., 16., 13.]));
    let volume = crate::mesh_check::signed_volume(&mesh);
    assert!((volume - 48.).abs() < 1e-9, "outward winding: {volume}");
    assert!((signed_volume(&mesh) - 48.).abs() < 1e-9);
    assert!(crate::mesh_check::is_watertight(&mesh));
    assert!(crate::mesh_check::directed_closed(&mesh));
    // The profile plane (z = 13) still carries the authored profile: its
    // outer ring spans Y 9..13 there, unshifted.
    let at_plane: Vec<_> = mesh
        .positions
        .chunks_exact(3)
        .filter(|point| point[2] == 13.)
        .map(|point| point[1])
        .collect();
    assert!(!at_plane.is_empty());
    assert_eq!(at_plane.iter().copied().fold(f32::INFINITY, f32::min), 9.);
    assert_eq!(
        at_plane.iter().copied().fold(f32::NEG_INFINITY, f32::max),
        13.
    );
}

/// Every non-degenerate sense of the axis gives a positive, closed solid of
/// the same volume: upward and downward, Z-aligned and oblique, on each of
/// X and Y. The upward oblique and both Z-aligned rows passed before; each
/// downward oblique row came out with the volume negated.
#[test]
fn every_extrusion_sense_is_closed_and_wound_outward() {
    for (ratios, height) in [
        ("(0.,0.,1.)", 5.),
        ("(0.,0.,-1.)", 5.),
        ("(0.,3.,4.)", 4.),
        ("(0.,3.,-4.)", 4.),
        ("(3.,0.,-4.)", 4.),
        ("(-3.,0.,-4.)", 4.),
        ("(1.,1.,-1.)", 5. / 3f64.sqrt()),
    ] {
        let source = HOLED.replace(
            "#12=IFCDIRECTION((0.,3.,4.));",
            &format!("#12=IFCDIRECTION({ratios});"),
        );
        let mesh = owned_plan(&source).unwrap().evaluate().unwrap();
        let volume = crate::mesh_check::signed_volume(&mesh);
        let want = 12. * height;
        assert!((volume - want).abs() < 1e-4, "{ratios}: {volume} != {want}");
        assert!(crate::mesh_check::is_watertight(&mesh), "{ratios}");
    }
}

/// The upward local transform is the plain shear, bit for bit: the fix for
/// the downward sense must not move one upward vertex.
#[test]
fn upward_local_transform_is_still_the_plain_shear() {
    use super::super::extrusion_local_transform;
    let direction = nalgebra::Vector3::new(0., 3., 4.);
    let m = extrusion_local_transform(&direction, 5.).unwrap();
    let mut want = nalgebra::Matrix4::<f64>::identity();
    want[(1, 2)] = 0.6;
    want[(2, 2)] = 0.8;
    for i in 0..4 {
        for j in 0..4 {
            assert_eq!(m[(i, j)].to_bits(), want[(i, j)].to_bits(), "m[{i}][{j}]");
        }
    }
    assert!(extrusion_local_transform(&nalgebra::Vector3::new(0., 0., 1.), 5.).is_none());
    // Downward: positive determinant, the same solid swept back.
    let m = extrusion_local_transform(&nalgebra::Vector3::new(0., 3., -4.), 5.).unwrap();
    assert!(m.determinant() > 0.);
    let p0 = m.transform_point(&nalgebra::Point3::new(1., 2., 0.));
    let p1 = m.transform_point(&nalgebra::Point3::new(1., 2., 5.));
    assert!(
        (p0 - nalgebra::Point3::new(1., 5., -4.)).norm() < 1e-12,
        "{p0}"
    );
    assert!(
        (p1 - nalgebra::Point3::new(1., 2., 0.)).norm() < 1e-12,
        "{p1}"
    );
}

/// #15208. A quarter turn maps the profile's (x, y) offset to (-y, x).
/// The shear then shifts the top by -3 in placed X. The eccentric second
/// region and the hollow circle must keep their relative positions.
fn returned_profile(offset: f64, placement: f64) -> String {
    format!(
        "#1=IFCCARTESIANPOINT(({offset:?},{y:?}));
#2=IFCAXIS2PLACEMENT2D(#1,$);
#3=IFCCIRCLEHOLLOWPROFILEDEF(.AREA.,$,#2,1.,0.2);
#4=IFCCARTESIANPOINT(({side:?},{y:?}));
#5=IFCAXIS2PLACEMENT2D(#4,$);
#6=IFCRECTANGLEPROFILEDEF(.AREA.,$,#5,1.,0.2);
#11=IFCCOMPOSITEPROFILEDEF(.AREA.,$,(#3,#6),$);
#12=IFCDIRECTION((0.,3.,4.));
#13=IFCCARTESIANPOINT(({tx:?},{ty:?},2.));
#14=IFCAXIS2PLACEMENT3D(#13,$,#16);
#15=IFCEXTRUDEDAREASOLID(#11,#14,#12,5.);
#16=IFCDIRECTION((0.,1.,0.));",
        y = -offset / 2.,
        side = offset + 3.,
        tx = 1.25 - placement / 2.,
        ty = -0.5 - placement,
    )
}

#[test]
fn a_returned_oblique_composite_keeps_its_curve_and_void_15208() {
    let mesh = |d| {
        owned_plan(&returned_profile(d, d))
            .unwrap()
            .evaluate()
            .unwrap()
    };
    let local = mesh(0.);
    let far = mesh(5000.);
    assert!(crate::mesh_check::is_watertight(&far));
    assert_eq!(bounds(&far), bounds(&local));
    assert!((signed_volume(&far) - signed_volume(&local)).abs() < 1e-5);
    // The tessellated annulus is a little smaller than the exact one.
    let expected = 4. * (std::f64::consts::PI * (1. - 0.8_f64.powi(2)) + 0.2);
    assert!((signed_volume(&far) - expected).abs() < 0.1);
}

/// Compare the unchanged cases against the original mesh operation order,
/// including its two f32 roundings. Check actual bits, including signed zero.
#[test]
fn nearby_and_uncancelled_profiles_keep_their_mesh_bits_15208() {
    use crate::{
        extrusion::{apply_transform, extrude_regions},
        ProfileProcessor,
    };
    for (offset, placement) in [(0., 0.), (2., 2.), (2., -50000.), (5000., 0.)] {
        let data = returned_profile(offset, placement);
        let mut decoder = EntityDecoder::new(&data);
        let profile = decoder.decode_by_id(11).unwrap();
        let regions = ProfileProcessor::new(IfcSchema::new())
            .process_regions(&profile, &mut decoder, TessellationQuality::Medium)
            .unwrap();
        let shear =
            super::super::extrusion_local_transform(&nalgebra::Vector3::new(0., 3., 4.), 5.);
        let mut expected = extrude_regions(&regions, 5., shear).unwrap();
        let item = decoder.decode_by_id(15).unwrap();
        let params = crate::processors::extrusion_params::ExtrusionParams::decode(
            &item,
            &mut decoder,
            "ExtrudedAreaSolid",
        )
        .unwrap();
        apply_transform(&mut expected, &params.position.unwrap());
        let actual = owned_plan(&data).unwrap().evaluate().unwrap();
        assert_eq!(actual.indices, expected.indices);
        for (a, b) in [
            (&actual.positions, &expected.positions),
            (&actual.normals, &expected.normals),
        ] {
            assert!(
                a.iter()
                    .map(|v| v.to_bits())
                    .eq(b.iter().map(|v| v.to_bits())),
                "{offset}/{placement}"
            );
        }
    }
}

/// #15208: one shift serves all regions of a composite. It must not round a
/// thin region near the origin more coarsely than where it was drawn, nor put
/// two neighbouring f32 corners on a rounding tie. Either erases the region.
#[test]
fn a_distant_region_does_not_erase_a_thin_near_one_15208() {
    let tie = 2_f64.powi(-15);
    // Near side, its width, far side and the translation along X.
    for (near, width, far, back) in [
        (0.99999, 0.00002, 1024.00001, -1.),
        (256., tie, 1056. + tie, -256.),
    ] {
        let data = format!(
            "#1=IFCCARTESIANPOINT(({:?},0.));
#2=IFCAXIS2PLACEMENT2D(#1,$);
#3=IFCRECTANGLEPROFILEDEF(.AREA.,$,#2,{width:?},1.);
#4=IFCCARTESIANPOINT(({:?},0.));
#5=IFCAXIS2PLACEMENT2D(#4,$);
#6=IFCRECTANGLEPROFILEDEF(.AREA.,$,#5,1.,1.);
#11=IFCCOMPOSITEPROFILEDEF(.AREA.,$,(#3,#6),$);
#12=IFCDIRECTION((0.,0.,1.));
#13=IFCCARTESIANPOINT(({back:?},0.,0.));
#14=IFCAXIS2PLACEMENT3D(#13,$,$);
#15=IFCEXTRUDEDAREASOLID(#11,#14,#12,1.);",
            near + width / 2.,
            far - 0.5,
        );
        let mesh = owned_plan(&data).unwrap().evaluate().unwrap();
        let side = |pick: fn(f64, f64) -> f64, start| {
            let xs = mesh.positions.chunks_exact(3).map(|p| f64::from(p[0]));
            xs.filter(|&x| x < 1.).fold(start, pick)
        };
        let (low, high) = (side(f64::min, f64::MAX), side(f64::max, f64::MIN));
        let step = f64::from((near as f32).next_up() - near as f32);
        assert!(low < high, "the region at {near} lost its width");
        assert!((high - low - width).abs() <= step, "{low}..{high}, drawn {width} wide");
    }
}

/// #15208: a recentered oblique extrusion must not suffer intermediate f32
/// shear rounding before Position is applied; the far cap at
/// [-8191, -8190.99951171875] must keep its two distinct edges.
#[test]
fn a_sheared_returned_profile_keeps_distinct_far_cap_edges_15208() {
    for direction in ["(-3.,0.,4.)", "(-3.,0.,-4.)"] {
        let source = format!(
            "#1=IFCCARTESIANPOINT((5000.000244140625,0.5));
#2=IFCAXIS2PLACEMENT2D(#1,$);
#11=IFCRECTANGLEPROFILEDEF(.AREA.,$,#2,0.00048828125,1.);
#12=IFCDIRECTION({direction});
#13=IFCCARTESIANPOINT((-4998.,0.,0.));
#14=IFCAXIS2PLACEMENT3D(#13,$,$);
#15=IFCEXTRUDEDAREASOLID(#11,#14,#12,13655.);"
        );
        let mesh = owned_plan(&source).unwrap().evaluate().unwrap();
        let far_x = || {
            mesh.positions
                .chunks_exact(3)
                .filter(|p| p[2].abs() > 10_000.)
                .map(|p| p[0])
        };
        let low = far_x().fold(f32::INFINITY, f32::min);
        let high = far_x().fold(f32::NEG_INFINITY, f32::max);
        assert!(low < high, "{direction}: far cap collapsed to {low}");
        assert_eq!(low.to_bits(), (-8191.0_f32).to_bits(), "{direction}: low");
        assert_eq!(
            high.to_bits(),
            (-8191.0_f32).next_up().to_bits(),
            "{direction}: high"
        );
    }
}

/// #15208: a long orthogonal span must not suppress precision recovery on a
/// narrow axis whose offset Position cancels.
#[test]
fn a_narrow_cancelled_axis_recovers_precision_beside_a_long_orthogonal_span_15208() {
    let source = "#1=IFCCARTESIANPOINT((5000.,0.));
#2=IFCAXIS2PLACEMENT2D(#1,$);
#11=IFCRECTANGLEPROFILEDEF(.AREA.,$,#2,0.0002,5000.);
#12=IFCDIRECTION((0.,0.,1.));
#13=IFCCARTESIANPOINT((-5000.,0.,0.));
#14=IFCAXIS2PLACEMENT3D(#13,$,$);
#15=IFCEXTRUDEDAREASOLID(#11,#14,#12,1.);";
    let mesh = owned_plan(source).unwrap().evaluate().unwrap();
    let (min, max) = bounds(&mesh);
    assert!(min[0] < max[0], "narrow cancelled X axis collapsed to {}", min[0]);
    assert!((f64::from(min[0]) + 0.0001).abs() < 1e-6, "min_x={}", min[0]);
    assert!((f64::from(max[0]) - 0.0001).abs() < 1e-6, "max_x={}", max[0]);
    assert!((signed_volume(&mesh) - 1.0).abs() < 1e-4, "vol={}", signed_volume(&mesh));
}
