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
