// SPDX-License-Identifier: MPL-2.0
//! Appearance passes share one owned snapshot through actual canonical geometry.
use super::*;
use crate::appearance::{page_source, source::Source, tests::CONTROLLED_IFC};

#[test]
fn appearance_passes_share_owned_maps_but_replacement_textures_have_a_new_revision() {
    let bytes = CONTROLLED_IFC.as_bytes();
    let mut source = Source::new(bytes).unwrap();
    let styles = page_source::appearance(bytes, &mut source);
    let textures = source.texture_index(bytes);
    let original = styles.context(&source.production_model, &textures);
    let before = produce(&mut source, 10, &textures, Some(&styles)).unwrap();
    let other = produce(&mut source, 30, &textures, Some(&styles)).unwrap();
    let same = styles.context(&source.production_model, &textures);
    assert_eq!(
        original.id(),
        same.id(),
        "every pass of the session reuses one snapshot"
    );
    assert!(Arc::ptr_eq(&original, &same));
    assert_eq!((before.len(), other.len()), (1, 1));
    assert_eq!((before[0].indices.len(), other[0].indices.len()), (12, 3));
    for mesh in before.iter().chain(&other) {
        assert_eq!(
            mesh.uvs.as_ref().unwrap().len(),
            mesh.positions.len() / 3 * 2
        );
        assert!(mesh.texture.is_some());
    }
    let mut replacement = textures[&14].clone();
    replacement.texture = TextureSource::Image(ImageTextureRef {
        url: "appearance/replacement.png".into(),
        repeat_s: false,
        repeat_t: true,
    });
    for uv in &mut replacement.tex_coords {
        uv[0] += 2.;
        uv[1] *= 3.;
    }
    let replacement = Arc::new(FxHashMap::from_iter([(14, replacement)]));
    let target = styles.snapshot(&source.production_model, &replacement);
    assert_ne!(original.id(), target.id());
    assert!(
        original.validate_source().is_ok(),
        "a new revision does not expire the old one"
    );
    let (a, b) = (original.borrowed(), target.borrowed());
    assert!(
        std::ptr::eq(a.geometry_style_index, b.geometry_style_index),
        "no map clone"
    );
    assert!(std::ptr::eq(a.void_index, b.void_index));
    assert!(!std::ptr::eq(a.texture_index, b.texture_index));
    let after = produce_with_context(&mut source, 10, &target, true, false).unwrap();
    assert_eq!(before[0].indices.len(), after[0].indices.len());
    for (&old, &new) in before[0].indices.iter().zip(&after[0].indices) {
        assert_eq!(
            corner_position(&before[0].positions, old).unwrap(),
            corner_position(&after[0].positions, new).unwrap()
        );
    }
    assert_eq!(before[0].color, after[0].color);
    assert_ne!(before[0].uvs, after[0].uvs);
    assert_ne!(
        before[0].texture.as_ref().unwrap().url,
        after[0].texture.as_ref().unwrap().url
    );
    // The one-off target snapshot never displaces the session's cached one.
    let again = produce(&mut source, 10, &textures, Some(&styles)).unwrap();
    assert!(Arc::ptr_eq(
        &original,
        &styles.context(&source.production_model, &textures)
    ));
    assert_eq!(before[0].uvs, again[0].uvs);
    assert_eq!(
        before[0].texture.as_ref().unwrap().url,
        again[0].texture.as_ref().unwrap().url
    );
}

#[test]
fn appearance_style_edits_rebuild_the_snapshot_after_completed_geometry_without_map_copy() {
    let bytes = CONTROLLED_IFC.as_bytes();
    let mut source = Source::new(bytes).unwrap();
    let mut styles = page_source::appearance(bytes, &mut source);
    let textures = source.texture_index(bytes);
    let before = produce(&mut source, 10, &textures, Some(&styles)).unwrap();
    let old = styles.context(&source.production_model, &textures).id();
    let map = Arc::as_ptr(&styles.geometry_style_index);
    styles.insert_style(
        14,
        crate::style::GeometryStyleInfo::from_color([0., 0., 1., 1.]),
    );
    assert_eq!(
        map,
        Arc::as_ptr(&styles.geometry_style_index),
        "edited in place, not cloned"
    );
    let after = produce(&mut source, 10, &textures, Some(&styles)).unwrap();
    let new = styles.context(&source.production_model, &textures).id();
    assert_ne!(old, new);
    assert_eq!(after[0].color, [0., 0., 1., 1.]);
    assert_ne!(before[0].color, after[0].color);
    assert_eq!(before[0].positions, after[0].positions);
    assert_eq!(before[0].indices, after[0].indices);
    assert_eq!(before[0].uvs, after[0].uvs);
}

#[test]
fn authored_entities_expire_the_cached_snapshot_before_the_next_product() {
    let bytes = CONTROLLED_IFC.as_bytes();
    let mut source = Source::new(bytes).unwrap();
    let styles = page_source::appearance(bytes, &mut source);
    let textures = source.texture_index(bytes);
    let before = produce(&mut source, 10, &textures, Some(&styles)).unwrap();
    let stale = styles.context(&source.production_model, &textures);
    source.install_authored_entities(&FxHashMap::default());
    assert_eq!(
        stale.validate_source(),
        Err(crate::element::ProductionContextError::StaleSource)
    );
    let job = |entity| ElementMeshJob {
        id: 10,
        ifc_type: ifc_lite_core::IfcType::IfcBuildingElementProxy,
        entity,
        kind: ElementJobKind::Product,
        element_color: None,
        metadata: None,
    };
    let entity = source.entity(10).unwrap();
    let router = source.context.as_ref().unwrap().router();
    let refused = produce_element_meshes_owned(
        &job(&entity),
        &stale,
        &MeshProductionOptions::default(),
        &mut source.decoder,
        &router,
    );
    assert_eq!(
        refused.err(),
        Some(crate::element::ProductionContextError::StaleSource)
    );
    let fresh = styles.context(&source.production_model, &textures);
    assert_ne!(
        stale.id(),
        fresh.id(),
        "the cache rebuilt after the explicit expiry"
    );
    assert!(fresh.validate_source().is_ok());
    let after = produce(&mut source, 10, &textures, Some(&styles)).unwrap();
    assert_eq!(before[0].positions, after[0].positions);
    assert_eq!(before[0].uvs, after[0].uvs);
    assert_eq!(before[0].color, after[0].color);
}

/// #14048: a single-colour IfcIndexedColourMap never splits a body, so its RGB
/// and Opacity reach a mesh only through the merged style index. Appearance
/// passes must see the colour the load pipeline renders, not the default.
#[test]
fn issue_14048_single_colour_indexed_map_reaches_the_canonical_appearance_mesh() {
    let fixture = CONTROLLED_IFC.replace("ENDSEC;\nEND-ISO-10303-21;", "#40=IFCBUILDINGELEMENTPROXY('1ProxyIndexedColour01',$,'Indexed',$,$,#41,#42,$,$);\n\
        #41=IFCLOCALPLACEMENT($,#5);\n#42=IFCPRODUCTDEFINITIONSHAPE($,$,(#43));\n\
        #43=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#44));\n\
        #44=IFCTRIANGULATEDFACESET(#45,$,.T.,((1,2,3),(1,2,4),(1,4,3),(2,3,4)),$);\n\
        #45=IFCCARTESIANPOINTLIST3D(((0.,0.,9.),(1.,0.,9.),(0.,1.,9.),(0.,0.,10.)));\n\
        #46=IFCCOLOURRGBLIST(((0.9,0.1,0.2)));\n#47=IFCINDEXEDCOLOURMAP(#44,0.75,#46,(1,1,1,1));\n\
        ENDSEC;\nEND-ISO-10303-21;");
    let bytes = fixture.as_bytes();
    let loaded = crate::process_geometry(bytes);
    let native = loaded.meshes.iter().find(|m| m.express_id == 40).unwrap().color;
    assert!((native[0] - 0.9).abs() < 1e-6 && (native[1] - 0.1).abs() < 1e-6, "premise: load applies the map, {native:?}");
    let mut source = Source::new(bytes).unwrap();
    let styles = page_source::appearance(bytes, &mut source);
    let textures = source.texture_index(bytes);
    let meshes = produce(&mut source, 40, &textures, Some(&styles)).unwrap();
    assert_eq!(meshes.len(), 1);
    assert_eq!(meshes[0].color, native);
    // A styled item still wins over the indexed colour (#913).
    let styled = fixture.replace("#46=IFCCOLOURRGBLIST", "#48=IFCSTYLEDITEM(#44,(#24),$);\n#46=IFCCOLOURRGBLIST");
    let mut source = Source::new(styled.as_bytes()).unwrap();
    let styles = page_source::appearance(styled.as_bytes(), &mut source);
    let textures = source.texture_index(styled.as_bytes());
    let meshes = produce(&mut source, 40, &textures, Some(&styles)).unwrap();
    let native = crate::process_geometry(styled.as_bytes()).meshes.into_iter().find(|m| m.express_id == 40).unwrap().color;
    assert_eq!(meshes[0].color, native);
    assert!((native[0] - 0.5).abs() < 1e-6, "styled colour, {native:?}");
}
