// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14048 (A089): router entry points that skipped the guards their plain
//! counterparts apply.
//!
//! - The textured face set ran its own built-in processor, so it meshed under
//!   a refused length unit (#7678), ignored a registered face-set processor,
//!   and, in a mapped source, lost the source's own-anchor rebase on native.
//! - A native mapped face set probed its first stored vertex instead of the
//!   referenced centre the local frame probes, so an unreferenced vertex at the
//!   origin cost the source its rebase.
//! - The public scaled mapped-item transform answered under a refused unit.

use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcSchema, IfcType};
use ifc_lite_geometry::{
    build_texture_index, GeometryProcessor, GeometryRouter, Mesh, Result, TessellationQuality,
};

/// The 1 cm right triangle every case meshes, in the source's own frame.
const TRIANGLE: [[f64; 3]; 3] = [[5_000_000.0, 0.0, 0.0], [5_000_000.01, 0.0, 0.0], [5_000_000.0, 0.01, 0.0]];

/// Proxy #1002 whose body is face set #900, directly or through map #1003
/// under `target`. `stray` stores an unreferenced vertex at the origin first.
fn fixture(mapped: bool, target: &str, textured: bool, stray: bool) -> String {
    let point = |p: [f64; 3]| format!("({:.3},{:.3},{:.3})", p[0], p[1], p[2]);
    let mut coords: Vec<String> = TRIANGLE.iter().map(|p| point(*p)).collect();
    let mut first = 1;
    if stray {
        coords.insert(0, "(0.,0.,0.)".into());
        first = 2;
    }
    let mut s = format!(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCLOCALPLACEMENT($,#2);\
         #4=IFCDIRECTION((0.,1.,0.));#5=IFCDIRECTION((-1.,0.,0.));#6=IFCDIRECTION((0.,0.,1.));\
         #700=IFCCARTESIANPOINTLIST3D(({}),$);\
         #900=IFCTRIANGULATEDFACESET(#700,$,.T.,(({},{},{})),$);",
        coords.join(","),
        first,
        first + 1,
        first + 2,
    );
    if textured {
        let uvs = vec!["(0.,0.)"; coords.len()].join(",");
        s += &format!(
            "#950=IFCIMAGETEXTURE(.T.,.T.,$,$,$,'feature.png');#951=IFCTEXTUREVERTEXLIST(({uvs}));\
             #952=IFCINDEXEDTRIANGLETEXTUREMAP((#950),#900,#951,$);"
        );
    }
    let body = if mapped {
        s += &format!(
            "#1000=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#900));#1003=IFCREPRESENTATIONMAP(#2,#1000);\
             #1004={target};#1005=IFCMAPPEDITEM(#1003,#1004);"
        );
        "#1006=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#1005));"
    } else {
        "#1006=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#900));"
    };
    s += body;
    s += "#1001=IFCPRODUCTDEFINITIONSHAPE($,$,(#1006));\
          #1002=IFCBUILDINGELEMENTPROXY('0000000000000000000000',$,'Member',$,$,#3,#1001,$);";
    s
}

const IDENTITY: &str = "IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$)";
/// Turns the source a quarter about Z: its +X runs along world +Y.
const QUARTER_TURN: &str = "IFCCARTESIANTRANSFORMATIONOPERATOR3D(#4,#5,#1,1.,#6)";

/// The f64 extent of the vertices `mesh`'s triangles reference.
fn extent(mesh: &Mesh) -> [f64; 3] {
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for &index in &mesh.indices {
        let base = index as usize * 3;
        for axis in 0..3 {
            let value = mesh.positions[base + axis] as f64 + mesh.origin[axis];
            lo[axis] = lo[axis].min(value);
            hi[axis] = hi[axis].max(value);
        }
    }
    [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]]
}

/// The meshes `element` yields on the sub-mesh walk, textured when asked.
fn sub_meshes(router: &GeometryRouter, source: &str, textured: bool) -> Vec<Mesh> {
    let mut decoder = EntityDecoder::new(source);
    let textures = build_texture_index(source.as_bytes(), &mut decoder);
    assert_eq!(textures.is_empty(), !textured, "fixture texture declaration");
    let element = decoder.decode_by_id(1002).unwrap();
    let subs = if textured {
        router.process_element_with_submeshes_textured(&element, &mut decoder, &textures)
    } else {
        router.process_element_with_submeshes(&element, &mut decoder)
    };
    subs.unwrap().sub_meshes.into_iter().map(|sub| sub.mesh).filter(|mesh| !mesh.is_empty()).collect()
}

fn assert_centimetre_triangle(meshes: &[Mesh], axes: [usize; 2], label: &str) {
    assert_eq!(meshes.len(), 1, "{label}: one triangle mesh");
    let extent = extent(&meshes[0]);
    for axis in axes {
        assert!((extent[axis] - 0.01).abs() < 1e-4, "{label}: axis {axis} extent {extent:?}, want 0.01");
    }
}

#[test]
fn issue_14048_refused_length_unit_meshes_no_textured_face_set() {
    let source = fixture(false, IDENTITY, true, false);
    // Control: an admitted unit meshes the textured triangle.
    assert_eq!(sub_meshes(&GeometryRouter::new(), &source, true).len(), 1);
    let router = GeometryRouter::with_scale(f64::NAN);
    assert!(router.length_unit_refused());
    assert!(sub_meshes(&router, &source, true).is_empty(), "the refused unit must mesh nothing");
    assert!(!router.take_unsupported_items().is_empty(), "the refused item is recorded, as untextured");
}

/// Marks its output, so the test sees which processor meshed the item.
struct MarkerFaceSet;

const MARKER: f32 = 42.0;

impl GeometryProcessor for MarkerFaceSet {
    fn process(&self, _: &DecodedEntity, _: &mut EntityDecoder, _: &IfcSchema, _: TessellationQuality) -> Result<Mesh> {
        let mut mesh = Mesh::new();
        mesh.positions = vec![MARKER, 0.0, 0.0, MARKER + 1.0, 0.0, 0.0, MARKER, 1.0, 0.0];
        mesh.normals = vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
        mesh.indices = vec![0, 1, 2];
        Ok(mesh)
    }
    fn supported_types(&self) -> Vec<IfcType> {
        vec![IfcType::IfcTriangulatedFaceSet, IfcType::IfcTriangulatedIrregularNetwork]
    }
}

#[test]
fn issue_14048_registered_face_set_processor_meshes_a_textured_face_set() {
    for textured in [false, true] {
        let source = fixture(false, IDENTITY, textured, false);
        let mut router = GeometryRouter::new();
        router.register(Box::new(MarkerFaceSet));
        let meshes = sub_meshes(&router, &source, textured);
        assert_eq!(meshes.len(), 1);
        assert_eq!(meshes[0].positions[0], MARKER, "textured={textured}: the registered processor must run");
    }
}

/// On native (no per-mesh local frame) a mapped source's raw item rebases by
/// its own anchor (#12201 follow-up): the model RTC is a world offset that a
/// turned MappingTarget leaves 7 000 km from the item's raw coordinates.
#[test]
fn issue_14048_textured_mapped_source_keeps_its_own_anchor_on_native() {
    for textured in [false, true] {
        let source = fixture(true, QUARTER_TURN, textured, false);
        let mut router = GeometryRouter::with_scale_and_local_frame(1.0, false);
        router.set_rtc_offset((0.0, 5_000_000.0, 0.0));
        // The source's X (and Y) extent lands on world Y (and X).
        assert_centimetre_triangle(&sub_meshes(&router, &source, textured), [0, 1], &format!("textured={textured}"));
    }
}

/// A mapped face set whose first stored vertex is unreferenced: native now
/// probes the referenced centre, as the local frame always did.
#[test]
fn issue_14048_mapped_face_set_probes_its_referenced_centre_on_native() {
    let source = fixture(true, IDENTITY, false, true);
    for framed in [true, false] {
        let mut router = GeometryRouter::with_scale_and_local_frame(1.0, framed);
        router.set_rtc_offset((10_000.0, 0.0, 0.0));
        assert_centimetre_triangle(&sub_meshes(&router, &source, false), [0, 1], &format!("framed={framed}"));
    }
}

#[test]
fn issue_14048_refused_length_unit_refuses_the_scaled_mapped_item_transform() {
    let source = fixture(true, IDENTITY, false, false);
    for (router, refused) in [(GeometryRouter::new(), false), (GeometryRouter::with_scale(f64::NAN), true)] {
        let mut decoder = EntityDecoder::new(&source);
        let item = decoder.decode_by_id(1005).unwrap();
        let map = decoder.decode_by_id(1003).unwrap();
        let standard = router.resolve_scaled_mapped_item_transform(&item, &map, &mut decoder);
        let loaded = router.resolve_scaled_mapped_item_transform_with_origin_loader(&item, &mut decoder, |_| Ok(None));
        for result in [standard, loaded] {
            assert_eq!(result.is_err(), refused, "refused={refused}: {result:?}");
        }
    }
}
