// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

#[test]
fn oversized_profile_is_refused_before_decoding_points_12691() {
    let router = GeometryRouter::new();
    for (tail, admitted) in [(1, true), (128, false)] {
        let mut points = vec!["#11", "#12", "#13", "#42"];
        points.extend(std::iter::repeat_n("#11", tail));
        let model = format!("ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCLOCALPLACEMENT($,#2);
#4=IFCDIRECTION((0.,0.,1.));
#5=IFCPOLYLINE(({}));
#6=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#5);
#7=IFCEXTRUDEDAREASOLID(#6,#2,#4,2.);
#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);
#9=IFCSHAPEREPRESENTATION(#8,'Body','SweptSolid',(#7));
#10=IFCPRODUCTDEFINITIONSHAPE($,$,(#9));
#11=IFCCARTESIANPOINT((0.,0.));
#12=IFCCARTESIANPOINT((1.,0.));
#13=IFCCARTESIANPOINT((1.,1.));
#42=IFCCARTESIANPOINT((0.,1.));
#43=IFCWALL('0000000000000000000043',$,$,$,$,#3,#10,$,.PARTITIONING.);
ENDSEC;
END-ISO-10303-21;", points.join(","));
        let mut decoder = EntityDecoder::new(model.as_bytes());
        let wall = decoder.decode_by_id(43).unwrap();
        assert!(decoder.get_cached(42).is_none());
        assert_eq!(router.topology_extrusion_bounds(&wall, &mut decoder).is_some(), admitted);
        assert_eq!(decoder.get_cached(42).is_some(), admitted);
    }
}

#[test]
fn millimetre_object_placement_translation_scales_to_metres_12691() {
    let router = GeometryRouter::with_scale(0.001);
    let model = "ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,500.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCLOCALPLACEMENT($,#2);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCCARTESIANPOINT((0.,0.));
#7=IFCAXIS2PLACEMENT2D(#6,$);
#8=IFCDIRECTION((0.,0.,1.));
#9=IFCRECTANGLEPROFILEDEF(.AREA.,$,#7,1000.,200.);
#10=IFCEXTRUDEDAREASOLID(#9,#5,#8,2000.);
#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);
#12=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#10));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#14=IFCWALL('0000000000000000000014',$,$,$,$,#3,#13,$,.PARTITIONING.);
ENDSEC;
END-ISO-10303-21;";
    let mut decoder = EntityDecoder::new(model.as_bytes());
    let wall = decoder.decode_by_id(14).unwrap();
    let bounds = router.topology_extrusion_bounds(&wall, &mut decoder).unwrap();
    assert!((bounds.min[0] - -0.5).abs() < 1e-3, "min x = {}", bounds.min[0]);
    assert!((bounds.max[0] - 0.5).abs() < 1e-3, "max x = {}", bounds.max[0]);
    assert!((bounds.min[1] - 0.4).abs() < 1e-3, "min y = {}", bounds.min[1]);
    assert!((bounds.max[1] - 0.6).abs() < 1e-3, "max y = {}", bounds.max[1]);
    assert!(bounds.min[2].abs() < 1e-3, "min z = {}", bounds.min[2]);
    assert!((bounds.max[2] - 2.0).abs() < 1e-3, "max z = {}", bounds.max[2]);
}

/// A 1 x 0.2 x 2 m extrusion (#10) as the body of product #14, `product`.
fn extrusion_product(product: &str) -> String {
    format!("ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4X3'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCLOCALPLACEMENT($,#2);
#6=IFCCARTESIANPOINT((0.,0.));
#7=IFCAXIS2PLACEMENT2D(#6,$);
#8=IFCDIRECTION((0.,0.,1.));
#9=IFCRECTANGLEPROFILEDEF(.AREA.,$,#7,1.,0.2);
#10=IFCEXTRUDEDAREASOLID(#9,#2,#8,2.);
#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);
#12=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(#10));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#14={product};
ENDSEC;
END-ISO-10303-21;")
}

const WALL: &str = "IFCWALL('0000000000000000000014',$,$,$,$,#3,#13,$,.PARTITIONING.)";

fn bounds_of(router: &GeometryRouter, product: &str) -> Option<Aabb3> {
    let model = extrusion_product(product);
    let mut decoder = EntityDecoder::new(model.as_bytes());
    let entity = decoder.decode_by_id(14).unwrap();
    router.topology_extrusion_bounds(&entity, &mut decoder)
}

/// #14048 (A089): the probe certified bounds the mesh walk never builds.
/// With the length unit refused the walk meshes nothing (#7678), while the
/// probe read the raw file units as metres.
#[test]
fn issue_14048_refused_length_unit_certifies_no_bounds() {
    assert!(bounds_of(&GeometryRouter::new(), WALL).is_some(), "control: the wall is certified");
    let router = GeometryRouter::with_scale(f64::NAN);
    assert!(router.length_unit_refused());
    assert!(bounds_of(&router, WALL).is_none());
}

/// #14048 (A089): a registered extrusion processor meshes the body, so the
/// built-in plan says nothing about where that mesh lies.
#[test]
fn issue_14048_registered_extrusion_processor_certifies_no_bounds() {
    let mut router = GeometryRouter::new();
    router.register(Box::new(ExtrudedAreaSolidProcessor::new(ifc_lite_core::IfcSchema::new())));
    assert!(bounds_of(&router, WALL).is_none());
}

/// #14048 (A089): an alignment meshes its `Axis` before its body, so its
/// body extrusion does not bound what the mesh walk emits.
#[test]
fn issue_14048_alignment_certifies_no_bounds() {
    let alignment = "IFCALIGNMENT('0000000000000000000014',$,$,$,$,#3,#13,$)";
    assert!(bounds_of(&GeometryRouter::new(), alignment).is_none());
}
