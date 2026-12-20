// SPDX-License-Identifier: MPL-2.0
#![cfg(feature = "retained-runtime")]
use ifc_lite_processing::element::retained_runtime::{ShapePart, PartFaces, FaceKey};
#[path = "../src/element/session_retained/presentation/instancing_key.rs"]
mod key;

fn part() -> ShapePart {
    ShapePart { layer: None, capped_volume_m3: None, positions: vec![0.,0.,0., 1.,0.,0., 1.,1.,0., 0.,1.,0.],
        indices: vec![0,1,2, 0,2,3], world_from_object: [1.,0.,0.,0., 0.,1.,0.,0., 0.,0.,1.,0., 0.,0.,0.,1.],
        curved: false, halfspace_clipped: false, revision_local_faces: vec![0,0], normals: None,
        appearance: None, faces: None, instance_key: None, source_exact: false, surface: None }
}

#[test]
fn issue_7955_m11_i_topology_is_part_of_byte_identity() {
    let a = part();
    let mut b = part();
    // Same vertices and triangle count, different connectivity. Never share.
    b.indices = vec![0,1,3, 1,2,3];
    assert_ne!(key::instance_key(16, &a), key::instance_key(16, &b));
}

#[test]
fn issue_7955_m11_i_key_excludes_placement_but_preserves_every_payload_bit() {
    let a = part();
    let mut b = part();
    b.world_from_object[12] = 2_600_000.;
    assert_eq!(key::instance_key(16, &a), key::instance_key(16, &b));
    assert_ne!(key::instance_key(16, &a), key::instance_key(17, &a));
    b.positions[0] = -0.;
    assert_ne!(key::instance_key(16, &a), key::instance_key(16, &b));
    b.positions[0] = f64::from_bits(1); // Even subnormal differences matter.
    assert_ne!(key::instance_key(16, &a), key::instance_key(16, &b));
}

#[test]
fn issue_7955_m11_i_optional_normals_and_source_faces_partition_groups() {
    let mut a = part();
    let mut b = part();
    b.normals = Some(vec![]);
    assert_ne!(key::instance_key(16, &a), key::instance_key(16, &b));
    a.normals = Some(vec![0.,0.,1.]);
    b.normals = Some(vec![0.,1.,0.]);
    assert_ne!(key::instance_key(16, &a), key::instance_key(16, &b));
    a.normals = None;
    b.normals = None;
    a.faces = Some(PartFaces { table: vec![FaceKey { item: 12, via: 0, role: "cap(end)".into() }], triangles: vec![0,0] });
    assert_ne!(key::instance_key(16, &a), key::instance_key(16, &b));
    b.faces = Some(PartFaces { table: vec![FaceKey { item: 12, via: 129, role: "cap(end)".into() }], triangles: vec![0,0] });
    assert_ne!(key::instance_key(16, &a), key::instance_key(16, &b));
}

#[test]
fn issue_7955_m11_i_controller_rejects_affine_and_derived_mapped_values() {
    use ifc_lite_geometry::{GeometryRouter, program::transactions::Traversal};
    const MAPPED: &str = include_str!("../../geometry/tests/fixtures/mapped_instances_synthetic.ifc");
    let scaled = MAPPED.replace("#17=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,$,$)",
        "#17=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,2.,$)");
    let direct = MAPPED.replace("#25=IFCMAPPEDITEM(#16,#17)", "#25=IFCEXTRUDEDAREASOLID(#8,#11,#9,1.)");
    let boolean = include_str!("../../../tests/fixtures/synthetic-retained/f-e-mapped-booleans.ifc");
    for (text, id, expected) in [(MAPPED, 31, Some(16)), (scaled.as_str(), 31, None),
        (direct.as_str(), 31, None), (boolean, 38, None), (boolean, 133, None), (boolean, 141, None)] {
        let source = ifc_lite_core::SourceBundle::new(text.as_bytes().to_vec());
        let mut decoder = source.decoder();
        let router = GeometryRouter::with_units(text, &mut decoder);
        let entity = decoder.decode_by_id(id).unwrap();
        let textures = Default::default();
        let mut program = Traversal::new(1, 1).product_submeshes(&entity, &textures);
        while let Some(ticket) = program.request().unwrap() {
            let (reply, operations, _storage) = program.admit(ticket, &router, &mut decoder).unwrap();
            for operation in operations { operation.bind_numerical_outcome(false).unwrap(); }
            program.accept(reply, &router).unwrap_or_else(|e| panic!("{:?}", e.error));
        }
        let plan = program.finish().unwrap();
        assert_eq!(plan.values().len(), 1);
        assert_eq!(plan.values().next().unwrap().instance_representation_map(), expected, "product #{id}");
    }
}

#[test]
fn issue_7955_m11_i_world_normals_hash_in_object_axes_after_m11_n() {
    let mut a = part();
    a.normals = Some(vec![1., 0., 0., 0., 1., 0., 0., 0., 1.]);
    for (cos, sin) in [(0., 1.), (0.8, 0.6)] {
        let mut b = part();
        b.world_from_object = [cos, sin, 0., 0., -sin, cos, 0., 0.,
            0., 0., 1., 0., 2_600_000., 1_200_000., 10., 1.];
        b.normals = Some(vec![cos, sin, 0., -sin, cos, 0., 0., 0., 1.]);
        assert_eq!(key::instance_key(16, &a), key::instance_key(16, &b),
            "proper rigid occurrence normals must not partition identical local payloads");
        b.normals.as_mut().unwrap()[2] = f64::from_bits(1);
        assert_ne!(key::instance_key(16, &a), key::instance_key(16, &b),
            "no tolerance may hide a changed normal payload");
    }
}

// #7955 M4 integration: band identity and pre-cap volume are part of payload identity.
#[test]
fn issue_7955_m4_band_and_cap_data_partition_instance_keys() {
    use ifc_lite_geometry::program::transactions::ShapeLayer;
    let a = part();
    let mut b = part();
    b.layer = Some(ShapeLayer { index: 0, material_id: 80 });
    let band = key::instance_key(16, &b);
    assert_ne!(key::instance_key(16, &a), band);
    b.layer.as_mut().unwrap().index = 1;
    assert_ne!(key::instance_key(16, &b), band);
    b.layer.as_mut().unwrap().index = 0;
    b.layer.as_mut().unwrap().material_id = 81;
    assert_ne!(key::instance_key(16, &b), band);
    b = part();
    b.capped_volume_m3 = Some(1.);
    assert_ne!(key::instance_key(16, &a), key::instance_key(16, &b));
    let capped = key::instance_key(16, &b);
    b.capped_volume_m3 = Some(2.);
    assert_ne!(key::instance_key(16, &b), capped);
}

// #14170: preserve the v1 bytes of an ordinary mapped product. The reference
// is the original layout for map 16 and part(), with no normals or face table.
#[test]
fn ordinary_instance_key_stays_compatible_14170() {
    assert_eq!(key::instance_key(16, &part()), [
        0xa9, 0x40, 0xfe, 0x2e, 0xd1, 0xa2, 0xa1, 0x9b, 0x71, 0xa5, 0x78, 0x8a, 0x2e, 0x20, 0xb2, 0x26,
        0xa0, 0x50, 0xb3, 0xa9, 0x13, 0x17, 0xef, 0xee, 0x57, 0x31, 0x25, 0x59, 0x49, 0x69, 0x77, 0xdc,
    ]);
}

#[test]
fn layer_and_cap_both_contribute_when_present_14170() {
    use ifc_lite_geometry::program::transactions::ShapeLayer;
    let mut a = part();
    a.layer = Some(ShapeLayer { index: 0, material_id: 80 });
    let layer = key::instance_key(16, &a);
    a.capped_volume_m3 = Some(0.);
    let both = key::instance_key(16, &a);
    assert_ne!(both, layer);
    a.capped_volume_m3 = Some(1.);
    assert_ne!(key::instance_key(16, &a), both);
    a.capped_volume_m3 = Some(0.);
    a.layer = None;
    assert_ne!(key::instance_key(16, &a), both);
}

// #14170: the old encoder omitted absent fields and used the same tag for
// both present fields. The synthetic lists below absorbed the two-byte
// length difference. Production currently excludes layered parts from sharing.
#[test]
fn issue_7955_m4_band_and_cap_arms_are_framed_apart() {
    use ifc_lite_geometry::program::transactions::ShapeLayer;
    let empty = || ShapePart { positions: vec![], indices: vec![], revision_local_faces: vec![], ..part() };
    let mut banded = empty();
    banded.layer = Some(ShapeLayer { index: 0, material_id: 80 });
    banded.positions = vec![f64::from_bits(10 << 16)];
    banded.faces = Some(PartFaces { table: vec![FaceKey { item: 12, via: 0, role: "ab".into() }], triangles: vec![] });
    let mut capped = empty();
    capped.capped_volume_m3 = Some(f64::from_le_bytes([0, 0, 80, 0, 0, 0, 1, 0]));
    capped.indices = vec![0, 1 << 24, 1, 0, 12, 0, 2, 0, u32::from_le_bytes(*b"ab\0\0"), 0];
    assert_ne!(key::instance_key(16, &banded), key::instance_key(16, &capped));
}
