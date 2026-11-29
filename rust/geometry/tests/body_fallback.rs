// SPDX-License-Identifier: MPL-2.0

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::GeometryRouter;

#[test]
fn body_fallback_handles_unadmitted_empty_and_unsupported_bodies() {
    let src = include_bytes!("fixtures/body_fallback.ifc");
    let mut decoder = EntityDecoder::new(src);
    let router = GeometryRouter::new();
    for (id, triangles) in [(20, 6), (24, 6), (27, 12), (31, 6), (34, 6), (46, 2), (60, 6), (65, 6), (151, 6)] {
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

/// Styled and merged triangle counts of one product.
fn triangles(id: u32, decoder: &mut EntityDecoder, router: &GeometryRouter) -> (usize, usize) {
    let entity = decoder.decode_by_id(id).unwrap();
    let styled = router.process_element_with_submeshes(&entity, decoder).unwrap();
    let plain = router.process_element(&entity, decoder).unwrap();
    (styled.sub_meshes.iter().map(|s| s.mesh.indices.len()).sum::<usize>() / 3, plain.indices.len() / 3)
}

#[test]
fn partial_body_keeps_its_supported_item_and_reports_the_dropped_one() {
    let src = include_bytes!("fixtures/body_fallback.ifc");
    let mut decoder = EntityDecoder::new(src);
    let router = GeometryRouter::new();
    let entity = decoder.decode_by_id(111).unwrap();
    let styled = router.process_element_with_submeshes(&entity, &mut decoder).unwrap();
    let styled_drops = router.take_unsupported_items();
    let plain = router.process_element(&entity, &mut decoder).unwrap();
    let plain_drops = router.take_unsupported_items();
    // The Body's box (12 triangles), never Body-FallBack's pyramid.
    assert_eq!(styled.sub_meshes.iter().map(|s| s.mesh.indices.len()).sum::<usize>() / 3, 12);
    assert_eq!(plain.indices.len() / 3, 12);
    for drops in [styled_drops, plain_drops] {
        assert_eq!(drops.get("IfcCsgSolid"), Some(&1), "{drops:?}");
    }
}

#[test]
fn a_mapped_body_is_tried_before_body_fallback() {
    let src = include_bytes!("fixtures/body_fallback.ifc");
    let mut decoder = EntityDecoder::new(src);
    let router = GeometryRouter::new();
    // Body-FallBack (12, listed first), an empty direct Body, a mapped Body (6).
    assert_eq!(triangles(121, &mut decoder, &router), (6, 6));
    // A Body in a Plan context is not a 3D Body: the mapped Body is preferred.
    assert_eq!(triangles(142, &mut decoder, &router), (6, 6));
}

#[test]
fn a_malformed_solid_falls_back_alike_mapped_or_direct() {
    let src = include_bytes!("fixtures/body_fallback.ifc");
    let mut decoder = EntityDecoder::new(src);
    let router = GeometryRouter::new();
    // Zero-depth extrusion, then an unsupported CSG primitive: each Body,
    // mapped or direct, falls back to the 12-triangle Body-FallBack box.
    for (mapped, direct) in [(127, 129), (134, 136)] {
        assert_eq!(triangles(mapped, &mut decoder, &router), (12, 12), "mapped #{mapped}");
        assert_eq!(triangles(direct, &mut decoder, &router), (12, 12), "direct #{direct}");
    }
}

/// The fixture reduced to `needed` entities, so only those products vote.
fn isolated(needed: &[u32]) -> String {
    include_str!("fixtures/body_fallback.ifc")
        .lines()
        .filter(|line| {
            !line.starts_with('#')
                || line
                    .split_once('=')
                    .and_then(|(id, _)| id.strip_prefix('#'))
                    .and_then(|id| id.parse::<u32>().ok())
                    .is_some_and(|id| needed.contains(&id))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn rtc_votes_for_far_fallback_after_unsupported_direct_body() {
    use ifc_lite_core::RtcVerdict;

    let common = [1, 2, 3, 4, 5, 6, 90, 91, 92];
    // An unreadable CSG Body; then a Body whose only item, a point at the
    // origin, is readable but has no processor, so Body-FallBack is drawn.
    let unreadable = [10, 11, 16, 93, 94, 95, 96, 97, 98, 99, 100];
    let readable = [150, 151, 152, 153, 154, 155, 156];
    for products in [&unreadable[..], &readable[..]] {
        let source = isolated(&[&common[..], products].concat());
        let src = source.as_bytes();
        let mut decoder = EntityDecoder::new(src);
        let router = GeometryRouter::new();
        let verdict = router.detect_rtc_offset_for_file(src, &mut decoder);
        assert!(matches!(verdict, Some(RtcVerdict::Large { .. })), "{products:?}: {verdict:?}");
    }
}

#[test]
fn a_failed_mapped_body_falls_back() {
    // A mapped Body whose mapping fails past admission (a MappingSource that is
    // no IfcRepresentationMap, a dangling or wrong-type MappingTarget, a
    // dangling MappingOrigin), beside the 12-triangle Body-FallBack box. Each
    // failure is a recorded drop, so styled and merged walks both fall back.
    for mapped in ["IFCMAPPEDITEM(#2,#68)", "IFCMAPPEDITEM(#124,#999)", "IFCMAPPEDITEM(#124,#2)", "IFCMAPPEDITEM(#204,#68)"] {
        let model = include_str!("fixtures/body_fallback.ifc").replace(
            "ENDSEC;\nEND-ISO-10303-21;",
            &format!(
                "#200={mapped};\n\
                 #201=IFCSHAPEREPRESENTATION(#6,'Body','MappedRepresentation',(#200));\n\
                 #202=IFCBUILDINGELEMENTPROXY('0000000000000000000202',$,'Failed mapped body',$,$,#3,#203,$,.NOTDEFINED.);\n\
                 #203=IFCPRODUCTDEFINITIONSHAPE($,$,(#201,#120));\n\
                 #204=IFCREPRESENTATIONMAP(#999,#55);\n\
                 ENDSEC;\nEND-ISO-10303-21;"
            ),
        );
        assert!(model.contains("#202="), "fixture footer changed");
        let mut decoder = EntityDecoder::new(model.as_bytes());
        let router = GeometryRouter::new();
        assert_eq!(triangles(202, &mut decoder, &router), (12, 12), "{mapped}");
        assert_eq!(router.take_unsupported_items().get("IfcMappedItem"), Some(&2), "{mapped}: one drop per walk");
    }
}

/// The fixture with product #210 whose representations are `reps`, plus `extra` entities.
fn with_product_210(reps: &str, extra: &str) -> String {
    include_str!("fixtures/body_fallback.ifc").replace(
        "ENDSEC;\nEND-ISO-10303-21;",
        &format!(
            "#210=IFCBUILDINGELEMENTPROXY('0000000000000000000210',$,'Drawing profile',$,$,#3,#211,$,.NOTDEFINED.);\n\
             #211=IFCPRODUCTDEFINITIONSHAPE($,$,({reps}));\n{extra}ENDSEC;\nEND-ISO-10303-21;"
        ),
    )
}

#[test]
fn profiles_never_come_from_body_fallback_when_body_draws() {
    // Body: a one-face Brep, which meshes but has no extrusion profile.
    // Body-FallBack: the 2x2x1 extrusion #15, which the mesh never reaches.
    let model = with_product_210(
        "#212,#120",
        "#212=IFCSHAPEREPRESENTATION(#6,'Body','Brep',(#213));\n\
         #213=IFCFACETEDBREP(#214);\n\
         #214=IFCCLOSEDSHELL((#215));\n\
         #215=IFCFACE((#216));\n\
         #216=IFCFACEOUTERBOUND(#217,.T.);\n\
         #217=IFCPOLYLOOP((#1,#218,#219));\n\
         #218=IFCCARTESIANPOINT((2.,0.,0.));\n\
         #219=IFCCARTESIANPOINT((0.,2.,0.));\n",
    );
    let (profiles, _) = ifc_lite_geometry::extract_profiles_with_diagnostics(&model, 0);
    assert!(!profiles.iter().any(|p| p.express_id == 210), "the drawn Body Brep has no profile");
    let mut decoder = EntityDecoder::new(model.as_bytes());
    assert_eq!(triangles(210, &mut decoder, &GeometryRouter::new()), (1, 1), "the mesh draws the Body Brep");
}

#[test]
fn profiles_come_from_body_fallback_when_body_is_predicted_not_to_draw() {
    // Body: a bare IfcRectangularPyramid, which no processor meshes.
    // Body-FallBack: the 2x2x1 extrusion #15, whose profile the drawing takes.
    let model = with_product_210("#212,#120", "#212=IFCSHAPEREPRESENTATION(#6,'Body','CSG',(#10));\n");
    let (profiles, skipped) = ifc_lite_geometry::extract_profiles_with_diagnostics(&model, 0);
    let ours: Vec<_> = profiles.iter().filter(|p| p.express_id == 210).collect();
    assert_eq!(ours.len(), 1, "one profile from Body-FallBack, got {}", ours.len());
    assert!((ours[0].extrusion_depth - 1.0).abs() < 1e-6, "depth {}", ours[0].extrusion_depth);
    assert!(!skipped.iter().any(|s| s.express_id == 210), "the unused Body reports nothing: {skipped:?}");
    let mut decoder = EntityDecoder::new(model.as_bytes());
    assert_eq!(triangles(210, &mut decoder, &GeometryRouter::new()), (12, 12), "the mesh draws the fallback too");
}
