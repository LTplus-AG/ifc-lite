// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #12879: the bolt holes of a steel plate drew in the viewer as jagged
//! polygons. The fixture is a plate like the reported one: 200 x 80 x 10 mm,
//! turned 45° about Y, with an Ø18 mm and an Ø22 mm hole cut by
//! `IfcOpeningElement`s (millimetres, IFC4).
//!
//! The kernel's holes are round; the defect was the renderer's ~1 mm vertex
//! lattice (see `packages/renderer/src/quantize-holes-12879.test.ts` and
//! `a_plate_with_bolt_holes_stays_on_the_f32_path_12879` in the wasm encoder).
//! This pins the kernel side: no tolerance or merge moves a rim vertex off
//! its circle (#7941 was such a case for rectangular cutters).

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{GeometryRouter, Point3, Vector3};

const FIXTURE: &str = include_str!("fixtures/issue_12879_plate_bolt_holes.ifc");

#[test]
fn both_bolt_holes_stay_round_in_the_kernel_12879() {
    let entity_index = ifc_lite_core::build_entity_index(FIXTURE);
    let mut decoder = EntityDecoder::with_index(FIXTURE, entity_index);
    let router = GeometryRouter::with_units(FIXTURE, &mut decoder);
    let plate = decoder.decode_by_id(56).expect("decode the plate");
    // The two openings void the plate (#70, #90).
    let voids: rustc_hash::FxHashMap<u32, Vec<u32>> = [(56, vec![68, 88])].into_iter().collect();
    let mesh = router
        .process_element_with_voids(&plate, &mut decoder, &voids)
        .expect("mesh the plate");
    assert!(mesh.triangle_count() > 0, "the plate meshed to nothing");
    assert!(
        mesh.positions.iter().all(|v| v.is_finite()),
        "non-finite position"
    );

    // The plate's placement (#40-#43), in metres: local X, Y and Z (the extrusion) in world coordinates.
    let at = Point3::new(1.234, 0.567, 0.890);
    let h = std::f64::consts::FRAC_1_SQRT_2;
    let (x, y, z) = (
        Vector3::new(h, 0.0, -h),
        Vector3::new(0.0, 1.0, 0.0),
        Vector3::new(h, 0.0, h),
    );
    // The holes: centre in the plate's XY, radius (#60-#62, #80-#82).
    let holes = [((-0.050, 0.0), 0.009), ((0.010, 0.015), 0.011)];

    let mut rims = [0usize; 2];
    for v in mesh.positions.chunks_exact(3) {
        let world = Point3::new(
            mesh.origin[0] + v[0] as f64,
            mesh.origin[1] + v[1] as f64,
            mesh.origin[2] + v[2] as f64,
        );
        let d = world - at;
        let (lx, ly, lz) = (d.dot(&x), d.dot(&y), d.dot(&z));
        assert!(
            (-1e-6..=0.010 + 1e-6).contains(&lz),
            "vertex {world:?} off the plate's thickness: {lz}"
        );
        for (k, &((cx, cy), r)) in holes.iter().enumerate() {
            let from_centre = (lx - cx).hypot(ly - cy);
            // Every vertex near a hole lies on its circle (to a micrometre): nothing snapped, merged or buffered it.
            if from_centre < r + 0.001 {
                assert!(
                    (from_centre - r).abs() < 1e-6,
                    "hole {k}: vertex {from_centre} m from its centre, radius {r}"
                );
                rims[k] += 1;
            }
        }
    }
    // Both faces carry each rim, finely enough that a millimetre lattice cannot hold it.
    for (k, n) in rims.into_iter().enumerate() {
        assert!(n >= 2 * 24, "hole {k}: only {n} rim vertices");
    }
}

/// #12879: two rectangular openings separated by an authored 1 mm pier on a vertical
/// plate rotated 45° in-plane (the report screenshot's orientation). The kernel preserves
/// both inner pier walls at x = -0.5 mm and x = +0.5 mm to within 10 µm.
#[test]
fn one_mm_clearance_between_rectangular_openings_survives_in_the_kernel_12879() {
    let ifc = concat!(
        "ISO-10303-21;\n",
        "HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('gap.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;\n",
        "DATA;\n",
        "#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#20),#7);\n",
        "#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n",
        "#3=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n",
        "#7=IFCUNITASSIGNMENT((#2,#3));\n",
        "#10=IFCCARTESIANPOINT((0.,0.,0.));\n",
        "#11=IFCDIRECTION((0.,0.,1.));\n",
        "#13=IFCAXIS2PLACEMENT3D(#10,$,$);\n",
        "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#13,$);\n",
        "#21=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#20,$,.MODEL_VIEW.,$);\n",
        "#30=IFCSITE('1YvctVUKr0kugbFTf53O9L',$,'S',$,$,#31,$,$,.ELEMENT.,$,$,$,$,$);\n",
        "#31=IFCLOCALPLACEMENT($,#13);\n",
        "#32=IFCRELAGGREGATES('2YvctVUKr0kugbFTf53O9L',$,$,$,#1,(#30));\n",
        "#40=IFCCARTESIANPOINT((1234.,567.,890.));\n",
        "#41=IFCDIRECTION((0.,1.,0.));\n",
        "#42=IFCDIRECTION((0.7071067811865476,0.,0.7071067811865476));\n",
        "#43=IFCAXIS2PLACEMENT3D(#40,#41,#42);\n",
        "#44=IFCLOCALPLACEMENT(#31,#43);\n",
        "#50=IFCRECTANGLEPROFILEDEF(.AREA.,$,#51,400.,200.);\n",
        "#51=IFCAXIS2PLACEMENT2D(#52,$);\n",
        "#52=IFCCARTESIANPOINT((0.,0.));\n",
        "#53=IFCEXTRUDEDAREASOLID(#50,#13,#11,10.);\n",
        "#54=IFCSHAPEREPRESENTATION(#21,'Body','SweptSolid',(#53));\n",
        "#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#54));\n",
        "#56=IFCPLATE('3YvctVUKr0kugbFTf53O9L',$,'Plate',$,$,#44,#55,$,.NOTDEFINED.);\n",
        "#57=IFCRELCONTAINEDINSPATIALSTRUCTURE('4YvctVUKr0kugbFTf53O9L',$,$,$,(#56),#30);\n",
        "#60=IFCRECTANGLEPROFILEDEF(.AREA.,$,#61,60.,60.);\n",
        "#61=IFCAXIS2PLACEMENT2D(#62,$);\n",
        "#62=IFCCARTESIANPOINT((-30.5,0.));\n",
        "#63=IFCEXTRUDEDAREASOLID(#60,#64,#11,20.);\n",
        "#64=IFCAXIS2PLACEMENT3D(#65,$,$);\n",
        "#65=IFCCARTESIANPOINT((0.,0.,-5.));\n",
        "#66=IFCSHAPEREPRESENTATION(#21,'Body','SweptSolid',(#63));\n",
        "#67=IFCPRODUCTDEFINITIONSHAPE($,$,(#66));\n",
        "#68=IFCOPENINGELEMENT('5YvctVUKr0kugbFTf53O9L',$,'O1',$,$,#69,#67,$,.OPENING.);\n",
        "#69=IFCLOCALPLACEMENT(#44,#13);\n",
        "#70=IFCRELVOIDSELEMENT('6YvctVUKr0kugbFTf53O9L',$,$,$,#56,#68);\n",
        "#80=IFCRECTANGLEPROFILEDEF(.AREA.,$,#81,60.,60.);\n",
        "#81=IFCAXIS2PLACEMENT2D(#82,$);\n",
        "#82=IFCCARTESIANPOINT((30.5,0.));\n",
        "#83=IFCEXTRUDEDAREASOLID(#80,#64,#11,20.);\n",
        "#86=IFCSHAPEREPRESENTATION(#21,'Body','SweptSolid',(#83));\n",
        "#87=IFCPRODUCTDEFINITIONSHAPE($,$,(#86));\n",
        "#88=IFCOPENINGELEMENT('7YvctVUKr0kugbFTf53O9L',$,'O2',$,$,#69,#87,$,.OPENING.);\n",
        "#90=IFCRELVOIDSELEMENT('8YvctVUKr0kugbFTf53O9L',$,$,$,#56,#88);\n",
        "ENDSEC;\n",
        "END-ISO-10303-21;\n"
    );
    let mut decoder = EntityDecoder::with_index(ifc, ifc_lite_core::build_entity_index(ifc));
    let router = GeometryRouter::with_units(ifc, &mut decoder);
    let plate = decoder.decode_by_id(56).expect("decode the plate");
    let voids: rustc_hash::FxHashMap<u32, Vec<u32>> = [(56, vec![68, 88])].into_iter().collect();
    let mesh = router
        .process_element_with_voids(&plate, &mut decoder, &voids)
        .expect("mesh the 1 mm clearance plate");
    let at = Point3::new(1.234, 0.567, 0.890);
    let h = std::f64::consts::FRAC_1_SQRT_2;
    let x = Vector3::new(h, 0.0, h);
    let y = Vector3::new(h, 0.0, -h);
    let (mut left_wall, mut right_wall) = (0usize, 0usize);
    for v in mesh.positions.chunks_exact(3) {
        let world = Point3::new(
            mesh.origin[0] + v[0] as f64,
            mesh.origin[1] + v[1] as f64,
            mesh.origin[2] + v[2] as f64,
        );
        let d = world - at;
        let (lx, ly) = (d.dot(&x), d.dot(&y));
        if ly.abs() <= 0.031 {
            if (lx + 0.0005).abs() < 1e-5 {
                left_wall += 1;
            }
            if (lx - 0.0005).abs() < 1e-5 {
                right_wall += 1;
            }
        }
    }
    assert!(left_wall >= 4, "missing left 1 mm pier wall vertices: {left_wall}");
    assert!(right_wall >= 4, "missing right 1 mm pier wall vertices: {right_wall}");
}
