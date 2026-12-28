// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression tests for #15567: a whole `IfcEllipse` used as a directrix is
//! sampled on its own 3D placement and closed. It went through the 2D profile
//! sampler, which put it at z = 0 and left out the last interval.

use ifc_lite_core::{EntityDecoder, IfcSchema};
use ifc_lite_geometry::{GeometryRouter, ProfileProcessor, TessellationQuality};
use ifc_lite_testkit::{mesh::bbox, step::step_file};

/// #50 is the ellipse (4 cos u, 0, 7 + 2 sin u); #52 a composite curve of it.
fn model(solid: &str) -> String {
    step_file(
        "IFC4",
        &[
            "#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
            "#2=IFCUNITASSIGNMENT((#1));",
            "#10=IFCCARTESIANPOINT((0.,0.,0.));",
            "#11=IFCAXIS2PLACEMENT3D(#10,$,$);",
            "#12=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);",
            "#13=IFCPROJECT('0Test00000000000015567',$,'Test',$,$,$,$,(#12),#2);",
            "#14=IFCLOCALPLACEMENT($,#11);",
            "#15=IFCCARTESIANPOINT((0.,0.,7.));",
            "#16=IFCDIRECTION((0.,-1.,0.));",
            "#17=IFCDIRECTION((1.,0.,0.));",
            "#18=IFCAXIS2PLACEMENT3D(#15,#16,#17);",
            "#19=IFCDIRECTION((0.,1.,0.));",
            "#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.2,0.2);",
            "#50=IFCELLIPSE(#18,4.,2.);",
            "#51=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#50);",
            "#52=IFCCOMPOSITECURVE((#51),.F.);",
            solid,
            "#22=IFCSHAPEREPRESENTATION(#12,'Body','AdvancedSweptSolid',(#21));",
            "#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));",
            "#24=IFCBUILDINGELEMENTPROXY('0Test0000000000000Sweep',$,'Sweep',$,$,#14,#23,$,$);",
        ],
    )
}

#[test]
fn an_untrimmed_ellipse_directrix_keeps_its_placement_and_closes() {
    let content = model("#21=IFCSWEPTDISKSOLID(#50,0.1,$,$,$);");
    for (id, quality) in [
        (50, TessellationQuality::Medium),
        (50, TessellationQuality::Lowest),
        (52, TessellationQuality::Medium),
    ] {
        let mut decoder = EntityDecoder::new(&content);
        let curve = decoder.decode_by_id(id).unwrap();
        let points = ProfileProcessor::new(IfcSchema::new())
            .get_directrix_points(&curve, &mut decoder, None, None, quality)
            .unwrap();
        for p in &points {
            let on_ellipse = (p.x / 4.0).powi(2) + ((p.z - 7.0) / 2.0).powi(2);
            assert!(p.y.abs() < 1e-9 && (on_ellipse - 1.0).abs() < 1e-9, "#{id}: {p:?} is off the ellipse");
        }
        let (first, last) = (points[0], points[points.len() - 1]);
        assert!((first - last).norm() < 1e-9, "#{id}: open between {last:?} and {first:?}");
        // First quarter upwards: the placement's y axis is +Z.
        assert!((first.x - 4.0).abs() < 1e-9 && points[1].z > 7.0, "#{id}: {first:?} -> {:?}", points[1]);
    }
}

#[test]
fn sweeps_along_an_untrimmed_ellipse_reach_its_full_height() {
    for solid in [
        "#21=IFCSWEPTDISKSOLID(#50,0.1,$,$,$);",
        "#21=IFCSWEPTDISKSOLID(#52,0.1,$,$,$);",
        "#21=IFCFIXEDREFERENCESWEPTAREASOLID(#20,$,#50,$,$,#19);",
    ] {
        let content = model(solid);
        let entity_index = ifc_lite_core::build_entity_index(&content);
        let mut decoder = EntityDecoder::with_index(&content, entity_index);
        let router = GeometryRouter::with_units(&content, &mut decoder);
        let element = decoder.decode_by_id(24).unwrap();
        let mesh = router.process_element(&element, &mut decoder).unwrap();
        let (min, max) = bbox(&mesh.positions);
        // The disk's rings are polygons: their corners may stop short of 0.1 m.
        for (axis, want_min, want_max) in [(0, -4.1, 4.1), (1, -0.1, 0.1), (2, 4.9, 9.1)] {
            assert!(
                (min[axis] - want_min).abs() < 0.02 && (max[axis] - want_max).abs() < 0.02,
                "{solid} axis {axis}: got {:.3}..{:.3}, want {want_min}..{want_max} (#15567)",
                min[axis],
                max[axis],
            );
        }
    }
}
