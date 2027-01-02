// SPDX-License-Identifier: MPL-2.0
//! Replay and admission invariants for owned tapered constructions.

use super::TaperedExtrusionPlan;
use crate::{processors::ExtrudedAreaSolidTaperedProcessor, Mesh, TessellationQuality};
use ifc_lite_core::{EntityDecoder, IfcSchema};

const SOURCE: &str = "#1=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,4.);\n\
    #2=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,2.);\n\
    #3=IFCDIRECTION((0.,0.,1.));\n#4=IFCCARTESIANPOINT((7.,11.,13.));\n\
    #5=IFCAXIS2PLACEMENT3D(#4,$,$);\n#6=IFCEXTRUDEDAREASOLIDTAPERED(#1,#5,#3,3.,#2);";

fn lower(source: &str) -> crate::Result<TaperedExtrusionPlan> {
    let processor = ExtrudedAreaSolidTaperedProcessor::new(IfcSchema::new());
    let mut decoder = EntityDecoder::new(source);
    let entity = decoder.decode_by_id(6)?;
    processor.lower(&entity, &mut decoder, TessellationQuality::Medium)
}

fn volume(mesh: &Mesh) -> f64 {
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
            point(triangle[0]).dot(&point(triangle[1]).cross(&point(triangle[2]))) / 6.
        })
        .sum::<f64>()
}

#[test]
fn square_frustum_replays_after_decoder_disposal_with_analytic_volume() {
    let plan = {
        let source = SOURCE.to_owned();
        lower(&source).unwrap()
    };
    let mesh = plan.evaluate().unwrap();
    // Height / 3 * (base area + end area + geometric mean of their areas).
    assert!((volume(&mesh) - 28.).abs() < 1e-9);
    let z: Vec<_> = mesh
        .positions
        .chunks_exact(3)
        .map(|point| point[2])
        .collect();
    assert_eq!(z.iter().copied().fold(f32::INFINITY, f32::min), 13.);
    assert_eq!(z.iter().copied().fold(f32::NEG_INFINITY, f32::max), 16.);
    let replay = plan.clone().evaluate().unwrap();
    assert_eq!(mesh.positions, replay.positions);
    assert_eq!(mesh.indices, replay.indices);
    assert_eq!(mesh.normals, replay.normals);
}

#[test]
fn absent_failed_and_unpaired_end_regions_keep_uniform_extrusion_policy() {
    for source in [
        SOURCE.replace("3.,#2)", "3.,$)"),
        SOURCE.replace(
            "#2=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,2.);",
            "#2=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,$,$);",
        ),
        SOURCE.replace(
            "#2=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,2.);",
            "#2=IFCCOMPOSITEPROFILEDEF(.AREA.,$,(#1,#1),$);",
        ),
    ] {
        let plan = lower(&source).unwrap();
        let TaperedExtrusionPlan::Regions { end_regions, .. } = &plan else {
            panic!("regions")
        };
        assert!(end_regions.is_none());
        assert!((volume(&plan.evaluate().unwrap()) - 48.).abs() < 1e-9);
    }
}

#[test]
fn empty_start_short_circuits_and_invalid_direction_precedes_end_admission() {
    let source = "#1=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#2);\n#2=IFCPOLYLINE(());\n\
        #6=IFCEXTRUDEDAREASOLIDTAPERED(#1,#999,$,$,#999);";
    assert!(lower(source).unwrap().evaluate().unwrap().is_empty());
    let source = SOURCE
        .replace(
            "#3=IFCDIRECTION((0.,0.,1.));",
            "#3=IFCDIRECTION((0.,0.,0.));",
        )
        .replace("3.,#2)", "3.,#999)");
    assert_eq!(
        lower(&source).unwrap_err().to_string(),
        "Geometry processing error: ExtrudedAreaSolidTapered has zero-length ExtrudedDirection"
    );
}

#[test]
fn end_swept_area_slot_is_the_schema_attribute_read_on_main() {
    // Main read `entity.get(4)`; the named slot must keep addressing that attribute.
    assert_eq!(
        ifc_lite_core::slot::IfcExtrudedAreaSolidTapered::END_SWEPT_AREA.index(),
        4
    );
}

/// Half-width in X of the vertices at height `z` about centre `cx`.
fn half_width_at(mesh: &Mesh, z: f32, cx: f32) -> f32 {
    mesh.positions
        .chunks_exact(3)
        .filter(|point| (point[2] - z).abs() < 1e-4)
        .map(|point| (point[0] - cx).abs())
        .fold(0., f32::max)
}

#[test]
fn downward_frustum_keeps_swept_area_at_the_profile_plane() {
    // `(0, 0, -1)` used to translate the loft down by Depth, so the 4x4
    // SweptArea sat at the far end (z = 10) and the 2x2 EndSweptArea at the
    // profile plane (z = 13): the frustum upside down. IFC puts SweptArea at
    // the Position plane and EndSweptArea Depth along the direction.
    let source = SOURCE.replace(
        "#3=IFCDIRECTION((0.,0.,1.));",
        "#3=IFCDIRECTION((0.,0.,-1.));",
    );
    let mesh = lower(&source).unwrap().evaluate().unwrap();
    let z: Vec<_> = mesh
        .positions
        .chunks_exact(3)
        .map(|point| point[2])
        .collect();
    assert_eq!(z.iter().copied().fold(f32::INFINITY, f32::min), 10.);
    assert_eq!(z.iter().copied().fold(f32::NEG_INFINITY, f32::max), 13.);
    assert_eq!(
        half_width_at(&mesh, 13., 7.),
        2.,
        "SweptArea (4x4) at the plane"
    );
    assert_eq!(
        half_width_at(&mesh, 10., 7.),
        1.,
        "EndSweptArea (2x2) at the far end"
    );
    let volume = crate::mesh_check::signed_volume(&mesh);
    assert!((volume - 28.).abs() < 1e-9, "outward winding: {volume}");
    assert!((volume - self::volume(&mesh)).abs() < 1e-9);
    assert!(crate::mesh_check::is_watertight(&mesh));
}

#[test]
fn sheared_frustum_is_wound_outward_in_both_senses() {
    // `(0.5, 0, -sqrt(3)/2)`: the plain shear has det < 0, a reflection the
    // loft never undid, so the frustum came out inside out (-24.25). Vertical
    // height 3 * sqrt(3)/2; the far end moves 1.5 along X in both senses.
    let height = 3. * 0.866_025_403_784_438_6;
    let want = height / 3. * (16. + 4. + 8.);
    for (ratios, far_z) in [
        ("(0.5,0.,0.8660254037844386)", 13. + height),
        ("(0.5,0.,-0.8660254037844386)", 13. - height),
    ] {
        let source = SOURCE.replace(
            "#3=IFCDIRECTION((0.,0.,1.));",
            &format!("#3=IFCDIRECTION({ratios});"),
        );
        let mesh = lower(&source).unwrap().evaluate().unwrap();
        let volume = crate::mesh_check::signed_volume(&mesh);
        assert!((volume - want).abs() < 1e-4, "{ratios}: {volume} != {want}");
        assert!(crate::mesh_check::is_watertight(&mesh), "{ratios}");
        assert_eq!(
            half_width_at(&mesh, 13., 7.),
            2.,
            "{ratios}: SweptArea at the plane"
        );
        assert!(
            (half_width_at(&mesh, far_z as f32, 8.5) - 1.).abs() < 1e-4,
            "{ratios}: EndSweptArea at the far end"
        );
    }
}

#[test]
fn upward_frustum_transform_is_unchanged_bit_for_bit() {
    // The tapered plan now shares the uniform extrusion's local transform;
    // for an upward direction that is the same plain shear (or none) it built
    // itself, so the upward mesh does not move.
    for ratios in ["(0.,0.,1.)", "(0.5,0.,0.8660254037844386)", "(0.,-0.3,0.9)"] {
        let source = SOURCE.replace(
            "#3=IFCDIRECTION((0.,0.,1.));",
            &format!("#3=IFCDIRECTION({ratios});"),
        );
        let plan = lower(&source).unwrap();
        let TaperedExtrusionPlan::Regions {
            start_regions,
            end_regions,
            direction,
            depth,
            position,
            ..
        } = &plan
        else {
            panic!("regions")
        };
        let local = direction.normalize();
        let transform = (local.x.abs() >= 0.001 || local.y.abs() >= 0.001).then(|| {
            let mut shear = nalgebra::Matrix4::identity();
            shear[(0, 2)] = local.x;
            shear[(1, 2)] = local.y;
            shear[(2, 2)] = local.z;
            shear
        });
        let mut want = crate::extrusion::extrude_profile_lofted(
            &start_regions[0],
            &end_regions.as_ref().unwrap()[0],
            *depth,
            transform,
        )
        .unwrap();
        crate::extrusion::apply_transform(&mut want, position.as_ref().unwrap());
        let got = plan.evaluate().unwrap();
        assert_eq!(got.positions, want.positions, "{ratios}");
        assert_eq!(got.indices, want.indices, "{ratios}");
        assert_eq!(got.normals, want.normals, "{ratios}");
    }
}

#[test]
fn end_swept_area_budget_refusal_refuses_the_solid() {
    // A composite EndSweptArea fanning out to 9^4 = 6561 areas exceeds the
    // solid's 4096-area budget. The refusal used to be caught like an
    // unreadable profile and replaced by a uniform extrusion of SweptArea,
    // building a solid the budget had refused. It refuses the solid now.
    let fan = |id: u32, child: u32| {
        let children = vec![format!("#{child}"); 9].join(",");
        format!("#{id}=IFCCOMPOSITEPROFILEDEF(.AREA.,$,({children}),$);\n")
    };
    let source = SOURCE.replace("3.,#2)", "3.,#13)")
        + "\n"
        + &fan(10, 2)
        + &fan(11, 10)
        + &fan(12, 11)
        + &fan(13, 12);
    let error = lower(&source).unwrap_err();
    assert!(
        error
            .to_string()
            .contains("Composite profile exceeds 4096 regions"),
        "{error}"
    );
    // The same composite one level shallower (729 areas) is within budget:
    // it does not pair with the single start area, so it still falls back.
    let source =
        SOURCE.replace("3.,#2)", "3.,#12)") + "\n" + &fan(10, 2) + &fan(11, 10) + &fan(12, 11);
    let plan = lower(&source).unwrap();
    let TaperedExtrusionPlan::Regions { end_regions, .. } = &plan else {
        panic!("regions")
    };
    assert!(end_regions.is_none());
    assert!((volume(&plan.evaluate().unwrap()) - 48.).abs() < 1e-9);
}

/// Both ends draw on one 4096-area budget, so two composites of 2100 areas
/// each, either of which fits alone, refuse the solid together.
#[test]
fn both_ends_share_one_composite_budget() {
    let areas = |id: u32, child: u32, count: usize| {
        let children = vec![format!("#{child}"); count].join(",");
        format!("#{id}=IFCCOMPOSITEPROFILEDEF(.AREA.,$,({children}),$);\n")
    };
    let source = |count: usize| {
        SOURCE.replace("(#1,#5,#3,3.,#2)", "(#20,#5,#3,3.,#21)")
            + "\n"
            + &areas(20, 1, count)
            + &areas(21, 2, count)
    };
    let error = lower(&source(2100)).unwrap_err();
    assert!(
        error
            .to_string()
            .contains("Composite profile exceeds 4096 regions"),
        "{error}"
    );
    let TaperedExtrusionPlan::Regions {
        start_regions,
        end_regions,
        ..
    } = lower(&source(2000)).unwrap()
    else {
        panic!("regions")
    };
    assert_eq!(
        (start_regions.len(), end_regions.map(|end| end.len())),
        (2000, Some(2000))
    );
}

/// #15208: the start and end of a taper share one shift. A distant start may
/// not round a thin end near the origin so coarsely that it loses its width.
#[test]
fn a_distant_start_does_not_erase_a_thin_near_end_15208() {
    let source = "#1=IFCRECTANGLEPROFILEDEF(.AREA.,$,#11,1.,1.);
#2=IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,0.00002,1.);
#3=IFCDIRECTION((0.,0.,1.));
#4=IFCCARTESIANPOINT((-1.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCEXTRUDEDAREASOLIDTAPERED(#1,#5,#3,1.,#2);
#10=IFCCARTESIANPOINT((1023.50001,0.));
#11=IFCAXIS2PLACEMENT2D(#10,$);
#20=IFCCARTESIANPOINT((1.,0.));
#21=IFCAXIS2PLACEMENT2D(#20,$);";
    let mesh = lower(source).unwrap().evaluate().unwrap();
    let top = || mesh.positions.chunks_exact(3).filter(|p| p[2] == 1.).map(|p| p[0]);
    let (low, high) = (top().fold(f32::MAX, f32::min), top().fold(f32::MIN, f32::max));
    let width = f64::from(high) - f64::from(low);
    assert!((width - 0.00002).abs() <= f64::from(1_f32.next_up() - 1.), "{low}..{high}");
}

/// #15208: a recentered oblique taper must not suffer intermediate f32 shear
/// rounding before Position is applied.
#[test]
fn a_sheared_returned_taper_keeps_distinct_far_cap_edges_15208() {
    let source = "#1=IFCRECTANGLEPROFILEDEF(.AREA.,$,#11,0.00048828125,1.);
#2=IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,0.00048828125,2.);
#3=IFCDIRECTION((-3.,0.,4.));
#4=IFCCARTESIANPOINT((-4998.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCEXTRUDEDAREASOLIDTAPERED(#1,#5,#3,13655.,#2);
#10=IFCCARTESIANPOINT((5000.000244140625,0.5));
#11=IFCAXIS2PLACEMENT2D(#10,$);
#20=IFCCARTESIANPOINT((5000.000244140625,1.));
#21=IFCAXIS2PLACEMENT2D(#20,$);";
    let mesh = lower(source).unwrap().evaluate().unwrap();
    let far_x = || {
        mesh.positions
            .chunks_exact(3)
            .filter(|p| p[2] > 10_000.)
            .map(|p| p[0])
    };
    let low = far_x().fold(f32::INFINITY, f32::min);
    let high = far_x().fold(f32::NEG_INFINITY, f32::max);
    assert!(low < high, "far cap collapsed to {low}");
    assert_eq!(low.to_bits(), (-8191.0_f32).to_bits());
    assert_eq!(high.to_bits(), (-8191.0_f32).next_up().to_bits());
}
