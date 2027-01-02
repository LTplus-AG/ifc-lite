// SPDX-License-Identifier: MPL-2.0
use super::*;
use crate::processors::BooleanClippingProcessor;
use crate::{GeometryProcessor, TessellationQuality};
use ifc_lite_core::{EntityDecoder, IfcSchema};

/// Only a boolean item bound for the watertight cleanup is prepared for it. A
/// body about to be cut, or one whose triangle order is kept, stays as it is.
#[test]
fn issue_14444_only_a_boolean_item_for_the_watertight_cleanup_is_folded() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../processing/tests/fixtures/issue_14444_socketed_beam.ifc"
    );
    let content = std::fs::read(path).expect("committed fixture");
    let mut decoder = EntityDecoder::new(&content);
    let boolean = decoder.decode_by_id(38).expect("the second difference");
    let extrusion = decoder.decode_by_id(28).expect("the beam's block");
    let mut mesh = BooleanClippingProcessor::new()
        .process(&boolean, &mut decoder, &IfcSchema::new(), TessellationQuality::default())
        .expect("the boolean meshes");
    crate::router::processing::scale_positions(&mut mesh, 1.0e-3);

    let through = |item: &DecodedEntity, hygiene| {
        source_mesh(item, Ok(mesh.clone()), hygiene).expect("the mesh passes")
    };
    let folded = through(&boolean, SourceHygiene::Watertight);
    assert!(folded.triangle_count() < mesh.triangle_count(), "premise: this mesh folds");
    for (item, hygiene) in [
        (&boolean, SourceHygiene::BooleanOperand),
        (&boolean, SourceHygiene::IndexOnly),
        (&extrusion, SourceHygiene::Watertight),
    ] {
        let kept = through(item, hygiene);
        assert_eq!(kept.indices, mesh.indices);
        assert_eq!(kept.positions, mesh.positions);
    }
}

/// The same through an `IfcMappedItem`, in both walks: only the walk bound for
/// the watertight cleanup folds, so a host about to be cut is meshed as before.
#[test]
fn issue_14833_only_a_mapped_boolean_for_the_watertight_cleanup_is_folded() {
    use crate::program::GeometryProgram;
    let fixture = include_str!("../../../../processing/tests/fixtures/issue_14444_socketed_beam.ifc");
    let shape = "#13=IFCSHAPEREPRESENTATION(#5,'Body','CSG',(#38));";
    assert_eq!(fixture.matches(shape).count(), 1, "the fixture's body line");
    let content = fixture.replace(
        shape,
        "#101=IFCSHAPEREPRESENTATION(#5,'Body','CSG',(#38));\n#102=IFCREPRESENTATIONMAP(#4,#101);\n\
         #103=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);\n#104=IFCMAPPEDITEM(#102,#103);\n\
         #13=IFCSHAPEREPRESENTATION(#5,'Body','MappedRepresentation',(#104));",
    );
    let router = GeometryRouter::with_scale(1.0e-3);
    let mut decoder = EntityDecoder::new(content.as_bytes());
    let beam = decoder.decode_by_id(15).expect("the beam");
    let mut triangles = |styled: bool, hygiene| {
        if styled {
            let program = GeometryProgram::styled_product(&beam, false, None, hygiene, false);
            let parts = program.drain_styled(&router, &mut decoder).expect("the beam meshes");
            parts.sub_meshes.iter().map(|sub| sub.mesh.triangle_count()).sum::<usize>()
        } else {
            let parts = GeometryProgram::product(&beam, hygiene).drain_parts(&router, &mut decoder);
            parts.expect("the beam meshes").iter().map(Mesh::triangle_count).sum()
        }
    };
    // `IndexOnly` drops the thin triangles and nothing else, folded or not.
    for styled in [false, true] {
        let cut = triangles(styled, SourceHygiene::BooleanOperand);
        let kept = triangles(styled, SourceHygiene::IndexOnly);
        let folded = triangles(styled, SourceHygiene::Watertight);
        assert!(folded < kept && folded < cut, "styled {styled}: {folded} against {kept} and {cut}");
    }
}
