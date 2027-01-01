// SPDX-License-Identifier: MPL-2.0
//! #8875 / discussion #8586: gross hosts retain authored cuts and filling meshes.
#[path = "common/host_volume.rs"]
mod host_volume;
use host_volume::volume;
use ifc_lite_processing::{process, ProcessingRequest};
use ifc_lite_testkit::mesh::signed_volume;

const IFC: &str = include_str!("fixtures/issue_2019_wall_two_overlapping_openings.ifc");

#[test]
fn issue_8875_gross_hosts_preserve_fillings_and_restore_net() {
    let content = IFC.replace("ENDSEC;\nEND-ISO", "#120=IFCWINDOW('window',$,'Filling',$,$,#49,#48,$,1.2,1.);\n#121=IFCRELFILLSELEMENT('fill',$,$,$,#50,#120);\nENDSEC;\nEND-ISO");
    let run = |skip| process(content.as_bytes(), &ProcessingRequest::full_pass().skip_voids(skip), &mut ());
    let net = run(false);
    let gross = run(true);
    assert!((volume(&gross, 30) - 2.4).abs() < 1e-5, "gross volume: {}, parts: {:?}", volume(&gross, 30), gross.meshes.iter().filter(|m| m.express_id == 30).map(|m| signed_volume(&m.positions, &m.indices)).collect::<Vec<_>>());
    assert!(volume(&net, 30) < 2.2);
    assert_eq!(volume(&net, 120), volume(&gross, 120));
    let again = run(false);
    for (before, after) in net.meshes.iter().zip(&again.meshes) {
        assert_eq!(before.positions, after.positions);
        assert_eq!(before.indices, after.indices);
        assert_eq!(before.color, after.color);
    }
    assert_eq!(net.meshes.len(), again.meshes.len());
}

#[test]
fn issue_8875_gross_keeps_authored_boolean_difference() {
    let content = IFC.replace("'SweptSolid',(#26)", "'CSG',(#130)")
        .replace("ENDSEC;\nEND-ISO", "#130=IFCBOOLEANRESULT(.DIFFERENCE.,#26,#46);\nENDSEC;\nEND-ISO");
    let gross = process(content.as_bytes(), &ProcessingRequest::full_pass().skip_voids(true), &mut ());
    // Authored opening A still removes 1 × 0.2 × 1.2 m³ from the 2.4 m³ wall.
    // The exact kernel snaps to 1/65536 m; bound volume error by exposed area × grid.
    assert!((volume(&gross, 30) - 2.16).abs() < 32.0 / 65536.0, "authored cut volume: {}", volume(&gross, 30));
}

/// #16101: the low level makes a recess of 0.9 litres in a wall whose openings are cut, and
/// leaves it filled in one without openings. If these are switched off (skipped, or filtered
/// with the windows) or are only references, the wall is treated as one without openings.
#[test]
fn issue_16101_only_a_wall_whose_openings_are_cut_keeps_its_recess() {
    use ifc_lite_geometry::TessellationQuality;
    use ifc_lite_processing::OpeningFilterMode;

    let recessed = IFC.replace("'SweptSolid',(#26)", "'CSG',(#135)").replace("ENDSEC;\nEND-ISO", "#130=IFCCARTESIANPOINT((3.,0.155));
#131=IFCAXIS2PLACEMENT2D(#130,#20);
#132=IFCRECTANGLEPROFILEDEF(.AREA.,$,#131,0.1,0.09);
#133=IFCCARTESIANPOINT((0.,0.,1.));
#134=IFCAXIS2PLACEMENT3D(#133,#4,#2);
#136=IFCEXTRUDEDAREASOLID(#132,#134,#4,0.1);
#135=IFCBOOLEANRESULT(.DIFFERENCE.,#26,#136);
#120=IFCWINDOW('window',$,'Filling',$,$,#49,#48,$,1.2,1.);
ENDSEC;
END-ISO");
    let references = [46, 66, 96].iter().fold(recessed.clone(), |file, solid| {
        file.replace(&format!("'Body','SweptSolid',(#{solid})"), &format!("'Reference','SweptSolid',(#{solid})"))
    });
    let without = recessed.lines().filter(|line| !line.contains("= IFCRELVOIDSELEMENT(")).collect::<Vec<_>>().join("\n");
    let all = ProcessingRequest::full_pass;
    for (name, content, request) in [
        ("skipped", &recessed, all().skip_voids(true)),
        ("filtered", &recessed, all().opening_filter(OpeningFilterMode::IgnoreAll)),
        ("references", &references, all()),
        ("no openings", &without, all()),
    ] {
        let exact = volume(&process(content.as_bytes(), &request, &mut ()), 30);
        assert!((exact - 2.3991).abs() < 2e-4, "{name}: {exact}");
        let low = volume(&process(content.as_bytes(), &request.quality(TessellationQuality::Low), &mut ()), 30);
        assert!(((low - exact) * 1000.0 - 0.9).abs() < 0.2, "{name}: {low} instead of {exact}");
    }
    // The same wall with the same openings, but without the recess.
    let whole = recessed.replace("'CSG',(#135)", "'SweptSolid',(#26)");
    for quality in [TessellationQuality::Medium, TessellationQuality::Low] {
        let cut = |content: &str| volume(&process(content.as_bytes(), &all().quality(quality), &mut ()), 30);
        let (whole, recessed) = (cut(&whole), cut(&recessed));
        assert!(whole < 2.2, "{quality:?}: the openings are cut, or this says nothing: {whole}");
        assert!(((whole - recessed) * 1000.0 - 0.9).abs() < 0.2, "{quality:?}: {recessed}, without the recess {whole}");
    }
}

#[test]
fn issue_8875_gross_preserves_material_layer_slicing() {
    let content = IFC.replace("ENDSEC;\nEND-ISO", "#140=IFCMATERIALLAYER($,0.1,$);\n#141=IFCMATERIALLAYER($,0.1,$);\n#142=IFCMATERIALLAYERSET((#140,#141),'layers');\n#143=IFCMATERIALLAYERSETUSAGE(#142,.AXIS2.,.POSITIVE.,0.);\n#144=IFCRELASSOCIATESMATERIAL('mat',$,$,$,(#30),#143);\nENDSEC;\nEND-ISO");
    let gross = process(content.as_bytes(), &ProcessingRequest::full_pass().skip_voids(true).layer_slicing(true), &mut ());
    let hosts: Vec<_> = gross.meshes.iter().filter(|m| m.express_id == 30).collect();
    assert_eq!(hosts.len(), 2, "both authored material layers survive");
    // Layer slices are not guaranteed closed solids: signed-volume integration
    // is not an oracle for them. Require exact parity with the same authored
    // layer buildup without relationship cuts, including each slice's styling.
    let authored_only = content.lines().filter(|line| !line.contains("= IFCRELVOIDSELEMENT("))
        .collect::<Vec<_>>().join("\n");
    let expected = process(authored_only.as_bytes(), &ProcessingRequest::full_pass().layer_slicing(true), &mut ());
    let expected_hosts: Vec<_> = expected.meshes.iter().filter(|m| m.express_id == 30).collect();
    assert_eq!(hosts.len(), expected_hosts.len());
    for (actual, expected) in hosts.iter().zip(expected_hosts) {
        assert_eq!(actual.positions, expected.positions);
        assert_eq!(actual.indices, expected.indices);
        assert_eq!(actual.color, expected.color);
    }
}

#[test]
fn issue_8875_real_archicad_model_has_gross_hosts() {
    let Some(bytes) = ifc_lite_testkit::fixture_bytes("ara3d/AC20-FZK-Haus.ifc") else {
        return;
    };
    let net = process(&bytes, &ProcessingRequest::full_pass(), &mut ());
    let gross = process(&bytes, &ProcessingRequest::full_pass().skip_voids(true), &mut ());
    let changed = gross.meshes.iter().filter(|g| {
        net.meshes.iter().any(|n| n.express_id == g.express_id && n.positions != g.positions)
    }).count();
    assert!(changed > 0, "real authored hosts must recover their opening volumes");
    let net_volume: f64 = net.meshes.iter().map(|m| signed_volume(&m.positions, &m.indices).abs()).sum();
    let gross_volume: f64 = gross.meshes.iter().map(|m| signed_volume(&m.positions, &m.indices).abs()).sum();
    assert!(gross_volume > net_volume + 0.01, "gross model recovers removed volume");
    eprintln!("#8875 Archicad: {changed} changed mesh records; net={net_volume} m³, gross={gross_volume} m³");
}

/// #13915: two occurrences of a common source. Only the first host has
/// IfcRelVoidsElement relationships, only the second has an occurrence style.
fn mapped_walls() -> String {
    IFC.replace("'SweptSolid',(#26)", "'MappedRepresentation',(#134)")
        .replace("ENDSEC;\nEND-ISO", r#"#130=IFCBLOCK(#146,4.,0.2,3.);
#131=IFCSHAPEREPRESENTATION(#7,'Body','CSG',(#130));
#132=IFCREPRESENTATIONMAP(#5,#131);
#133=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);
#134=IFCMAPPEDITEM(#132,#133);
#135=IFCCARTESIANPOINT((10.,0.,0.));
#136=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#135,1.,$);
#137=IFCMAPPEDITEM(#132,#136);
#138=IFCSHAPEREPRESENTATION(#7,'Body','MappedRepresentation',(#137));
#139=IFCPRODUCTDEFINITIONSHAPE($,$,(#138));
#140=IFCWALL('0000000000000000000W2',$,'Uncut',$,$,#29,#139,$);
#141=IFCCOLOURRGB($,0.25,0.5,0.75);
#142=IFCSURFACESTYLESHADING(#141);
#143=IFCSURFACESTYLE('Blue',.BOTH.,(#142));
#144=IFCPRESENTATIONSTYLEASSIGNMENT((#143));
#145=IFCSTYLEDITEM(#137,(#144),$);
#146=IFCAXIS2PLACEMENT3D(#1,#4,#2);
ENDSEC;
END-ISO"#)
}

#[test]
fn issue_13915_mapped_walls_keep_occurrence_cuts_and_colours() {
    use ifc_lite_core::IfcType;
    use ifc_lite_processing::style::default_color_for_type;

    let content = mapped_walls();
    let request = ProcessingRequest::full_pass();
    let net = process(content.as_bytes(), &request, &mut ());
    let gross = process(content.as_bytes(), &request.skip_voids(true), &mut ());
    assert!((volume(&gross, 30) - 2.4).abs() < 1e-5);
    assert!(volume(&net, 30) < 2.2);
    assert!((volume(&net, 140) - 2.4).abs() < 1e-5);
    let wall = default_color_for_type(IfcType::IfcWall).to_array();
    for mesh in &net.meshes {
        match mesh.express_id {
            30 => assert_eq!(mesh.color, wall),
            140 => assert_eq!(mesh.color, [0.25, 0.5, 0.75, 1.]),
            _ => {}
        }
    }
}

/// A fresh decoder for each product lets us observe whether the block's
/// private Position (#146) was needed. A translated site opens a different
/// frame for the cut, which must neither consume nor populate the flat cache.
#[test]
fn issue_13915_mapped_host_shares_only_the_uncut_source_in_the_same_frame() {
    use ifc_lite_core::EntityDecoder;
    use ifc_lite_geometry::GeometryRouter;
    let plain = mapped_walls();
    let moved = plain.replace("#8= IFCLOCALPLACEMENT($,#5);", r#"#8=IFCLOCALPLACEMENT($,#147);
#147=IFCAXIS2PLACEMENT3D(#135,#4,#2);
#148=IFCSITE('site',$,$,$,$,#8,$,$,.ELEMENT.,$,$,$,$,$);"#);
    let voids = [(30, vec![50])].into_iter().collect();
    for (source, separate) in [(&plain, false), (&moved, true)] {
        for order in [[30, 140], [140, 30]] {
            let cache = GeometryRouter::new_dedup_cache();
            for (index, id) in order.into_iter().enumerate() {
                let mut decoder = EntityDecoder::new(source.as_str()).with_strict_reals();
                decoder.seed_unit_scales(1., 1.);
                let product = decoder.decode_by_id(id).unwrap();
                let mut router = GeometryRouter::new();
                router.enable_content_dedup_shared(cache.clone());
                let styled = if id == 30 {
                    router.process_element_with_styled_submeshes_and_voids(&product, &mut decoder, &voids)
                } else {
                    router.process_element_with_styled_submeshes_textured(&product, &mut decoder, &Default::default())
                }.unwrap();
                let [(sub, chain)] = styled.iter().collect::<Vec<_>>()[..] else { panic!("expected one wall #{id}") };
                assert_eq!(chain, &[if id == 30 { 134 } else { 137 }]);
                let volume = signed_volume(&sub.mesh.positions, &sub.mesh.indices).abs();
                let expected = if id == 30 { 2.16 } else { 2.4 };
                assert!((volume - expected).abs() < 1e-3, "wall #{id} volume {volume}");
                assert_eq!(decoder.get_cached(146).is_some(), index == 0 || separate,
                    "block lowered in order {order:?} for #{id}, separate frame {separate}");
            }
        }
    }
}
