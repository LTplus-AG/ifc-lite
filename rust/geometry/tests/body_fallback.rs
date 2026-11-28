// SPDX-License-Identifier: MPL-2.0

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::GeometryRouter;

#[test]
fn body_fallback_handles_unadmitted_empty_and_unsupported_bodies() {
    let src = include_bytes!("fixtures/body_fallback.ifc");
    let mut decoder = EntityDecoder::new(src);
    let router = GeometryRouter::new();
    for (id, triangles) in [(20, 6), (24, 6), (27, 12), (31, 6), (34, 6), (46, 2)] {
        let entity = decoder.decode_by_id(id).unwrap();
        let styled = router
            .process_element_with_submeshes(&entity, &mut decoder)
            .unwrap();
        assert_eq!(
            styled
                .sub_meshes
                .iter()
                .map(|s| s.mesh.indices.len())
                .sum::<usize>()
                / 3,
            triangles,
            "styled #{id}"
        );
        let plain = router.process_element(&entity, &mut decoder).unwrap();
        assert_eq!(plain.indices.len() / 3, triangles, "merged #{id}");
    }
}

#[test]
fn body_fallback_preserves_shape_errors_and_resource_stops() {
    use ifc_lite_geometry::resource::{ExecutionAccount, ExecutionPolicy, ResourceLimits};
    use ifc_lite_geometry::Error;

    let model = include_str!("fixtures/body_fallback.ifc");
    let broken = model.replace("'CSG',(#11)", "'CSG',(#999)");
    let mut decoder = EntityDecoder::new(&broken);
    let router = GeometryRouter::new();
    let body = decoder.decode_by_id(20).unwrap();
    assert!(matches!(
        router.process_element_with_submeshes(&body, &mut decoder),
        Err(Error::CoreError(_))
    ));

    let mut decoder = EntityDecoder::new(model);
    let body = decoder.decode_by_id(27).unwrap();
    let limited = ExecutionAccount::new(ExecutionPolicy::Bounded(ResourceLimits {
        live_bytes: Some(0),
        ..Default::default()
    }));
    assert!(matches!(
        limited.scope(|| router.process_element_with_submeshes(&body, &mut decoder)),
        Err(Error::ProgramStopped(_))
    ));
}
