// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The vertex-list sidecar names the very map the texture index kept, and
//! `ResolvedTextureMap` stays the literal 27.1.0 published: a field on it needs
//! a major of the Rust crates (`scripts/check-rust-semver.mjs`).

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{
    build_texture_index, build_texture_index_with_vertex_lists, ImageTextureRef,
    ResolvedTextureMap, TextureSource, TriangulatedFaceSetProcessor,
};

const MODEL: &str = "ISO-10303-21;\nDATA;\n\
    #1=IFCPIXELTEXTURE(.T.,.T.,'MODULATE',$,$,1,1,3,(\"0FF0000\"));\n\
    #2=IFCTEXTUREVERTEXLIST(((0.,0.),(1.,0.),(0.,1.)));\n\
    #3=IFCTEXTUREVERTEXLIST(((0.5,0.),(1.,0.5),(0.,1.)));\n\
    #4=IFCTEXTUREVERTEXLIST(((0.25,0.),(1.,0.25),(0.,1.)));\n\
    #5=IFCTEXTUREVERTEXLIST(());\n\
    #10=IFCINDEXEDTRIANGLETEXTUREMAP((#1),#20,#5,$);\n\
    #11=IFCINDEXEDTRIANGLETEXTUREMAP((#1),#20,#2,$);\n\
    #12=IFCINDEXEDTRIANGLETEXTUREMAP((#1),#20,#3,$);\n\
    #13=IFCINDEXEDTRIANGLETEXTUREMAP((#1),#21,#4,$);\n\
    ENDSEC;\nEND-ISO-10303-21;\n";

#[test]
fn the_vertex_list_is_the_one_the_kept_map_read() {
    let mut decoder = EntityDecoder::new(MODEL);
    let (index, lists) = build_texture_index_with_vertex_lists(MODEL.as_bytes(), &mut decoder);
    // #10 cannot resolve (an empty list) and #12 loses to the earlier #11.
    assert_eq!(lists.get(&20), Some(&2));
    assert_eq!(index[&20].tex_coords[0], [0., 0.]);
    assert_eq!(lists.get(&21), Some(&4));
    assert_eq!(lists.len(), index.len());

    let mut decoder = EntityDecoder::new(MODEL);
    let plain = build_texture_index(MODEL.as_bytes(), &mut decoder);
    assert_eq!(plain.len(), index.len());
    for (face_set, map) in &plain {
        assert_eq!(map.tex_coords, index[face_set].tex_coords);
        assert_eq!(map.tex_coord_index, index[face_set].tex_coord_index);
        assert_eq!(map.texture_id, index[face_set].texture_id);
    }
}

#[test]
fn a_27_1_0_literal_still_constructs() {
    let map = ResolvedTextureMap {
        texture_id: 1,
        texture: TextureSource::Image(ImageTextureRef {
            url: "a.png".into(),
            repeat_s: true,
            repeat_t: true,
        }),
        tex_coords: vec![[0., 0.]],
        tex_coord_index: None,
    };
    assert_eq!(map.attachment().texture_id, 1);
}

#[test]
fn invalid_uv_indices_cannot_alias_authored_corners() {
    // #7955: oversized values used to wrap via `as u32` into valid 1-based UV
    // indices. `#4` has UVs [(0.25, 0.), (1., 0.25), (0., 1.)]; after the V
    // flip `(u, 1. - v)` none equals the fabricated fallback `(0., 1.)`.
    const UV1: [f32; 2] = [0.25, 1.0];
    const UV2: [f32; 2] = [1.0, 0.75];
    const UV3: [f32; 2] = [0.0, 0.0];
    const FALLBACK: [f32; 2] = [0.0, 1.0];
    let processor = TriangulatedFaceSetProcessor::new();

    for (row, expected_index, expected_fabricated, tri0_uvs) in [
        ("1,2,3", [1, 2, 3], 0, [UV1, UV2, UV3]),
        ("0,2,3", [0, 2, 3], 1, [FALLBACK, UV2, UV3]),
        ("1,-1,3", [1, 0, 3], 1, [UV1, FALLBACK, UV3]),
        ("4294967297,2,3", [0, 2, 3], 1, [FALLBACK, UV2, UV3]),
        ("1,-4294967294,3", [1, 0, 3], 1, [UV1, FALLBACK, UV3]),
        ("1,2,4294967299", [1, 2, 0], 1, [UV1, UV2, FALLBACK]),
        ("1,2,4294967295", [1, 2, u32::MAX], 1, [UV1, UV2, FALLBACK]),
    ] {
        // Include a later valid duplicate `#14` for `#21`: an earlier map with
        // malformed INTEGER corners still resolves (preserving sentinel `0`
        // alignment for per-corner fallback and provenance/retained refusal)
        // and keeps `or_insert` precedence over `#14`.
        let records = format!(
            "#13=IFCINDEXEDTRIANGLETEXTUREMAP((#1),#21,#4,(({row}),(1,3,2)));\n\
             #14=IFCINDEXEDTRIANGLETEXTUREMAP((#1),#21,#3,((1,2,3),(1,3,2)));\n\
             #21=IFCTRIANGULATEDFACESET(#22,$,.F.,((1,2,3),(1,3,2)),$);\n\
             #22=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));"
        );
        let content = MODEL.replace("#13=IFCINDEXEDTRIANGLETEXTUREMAP((#1),#21,#4,$);", &records);
        let mut decoder = EntityDecoder::new(&content);
        let (index, lists) = build_texture_index_with_vertex_lists(content.as_bytes(), &mut decoder);
        assert_eq!(lists.get(&21), Some(&4), "{row}");
        let expected_rows = Some(vec![expected_index, [1, 3, 2]]);
        assert_eq!(index[&21].tex_coord_index, expected_rows, "{row}");

        let mut plain_decoder = EntityDecoder::new(&content);
        let plain = build_texture_index(content.as_bytes(), &mut plain_decoder);
        assert_eq!(plain[&21].tex_coord_index, expected_rows, "{row}");

        let face = decoder.decode_by_id(21).unwrap();
        let count = TriangulatedFaceSetProcessor::fabricated_uv_corners(
            &face, &mut decoder, &index[&21],
        );
        assert_eq!(count, Some(expected_fabricated), "{row}");

        let (mesh, uvs) = processor
            .process_with_texture(&face, &mut decoder, &index[&21])
            .unwrap();
        assert_eq!(mesh.indices.len(), 6, "{row}");
        let got_uvs: Vec<[f32; 2]> = uvs.chunks_exact(2).map(|c| [c[0], c[1]]).collect();
        assert_eq!(
            got_uvs,
            vec![tri0_uvs[0], tri0_uvs[1], tri0_uvs[2], UV1, UV3, UV2],
            "{row}"
        );
    }
}

#[test]
fn texture_rows_require_three_integer_indices() {
    // #7689: integral REALs, typed wrappers, nulls, and non-3-arity rows are
    // not IFC triangle index triples and must reject the map.
    for row in ["1.,2,3", "1.5,2,3", "IFCINTEGER(1),2,3", "$,2,3", "1,2", "1,2,3,99"] {
        let content = MODEL.replace("#21,#4,$", &format!("#21,#4,(({row}))"));
        let mut decoder = EntityDecoder::new(&content);
        let (maps, lists) = build_texture_index_with_vertex_lists(content.as_bytes(), &mut decoder);
        assert!(!maps.contains_key(&21), "{row}");
        assert!(!lists.contains_key(&21), "{row}");

        let mut plain_decoder = EntityDecoder::new(&content);
        let plain = build_texture_index(content.as_bytes(), &mut plain_decoder);
        assert!(!plain.contains_key(&21), "{row}");

        // A rejected non-integer or wrong-arity map yields duplicate-map
        // selection to a later valid map for the same face set.
        let with_fallback = MODEL.replace(
            "#13=IFCINDEXEDTRIANGLETEXTUREMAP((#1),#21,#4,$);",
            &format!(
                "#13=IFCINDEXEDTRIANGLETEXTUREMAP((#1),#21,#4,(({row})));\n\
                 #14=IFCINDEXEDTRIANGLETEXTUREMAP((#1),#21,#3,((1,2,3)));"
            ),
        );
        let mut fb_decoder = EntityDecoder::new(&with_fallback);
        let (fb_maps, fb_lists) =
            build_texture_index_with_vertex_lists(with_fallback.as_bytes(), &mut fb_decoder);
        assert_eq!(fb_lists.get(&21), Some(&3), "{row}");
        assert_eq!(fb_maps[&21].tex_coords[0], [0.5, 0.], "{row}");
        assert_eq!(fb_maps[&21].tex_coord_index, Some(vec![[1, 2, 3]]), "{row}");

        let mut fb_plain_decoder = EntityDecoder::new(&with_fallback);
        let fb_plain = build_texture_index(with_fallback.as_bytes(), &mut fb_plain_decoder);
        assert_eq!(fb_plain[&21].tex_coords[0], [0.5, 0.], "{row}");
        assert_eq!(fb_plain[&21].tex_coord_index, Some(vec![[1, 2, 3]]), "{row}");
    }
}

/// #13373. A two-pixel luminance/alpha image distinguishes the width, height,
/// component and repeat fields. An incomplete second triangle must invalidate
/// its whole map without affecting the other face sets sharing the texture.
#[test]
fn indexed_textures_preserve_pixel_order_and_wrap_in_ifc4x1_and_ifc4x3_13373() {
    for schema in ["IFC4X1", "IFC4X3"] {
        let model = format!(
            r#"ISO-10303-21;
HEADER;
FILE_SCHEMA(('{schema}'));
ENDSEC;
DATA;
#1=IFCPIXELTEXTURE(.F.,.T.,'MODULATE',$,('x'),2,1,2,("012AB","034CD"));
#2=IFCTEXTUREVERTEXLIST(((0.,0.),(1.,0.),(0.,1.)));
#3=IFCIMAGETEXTURE(.T.,.F.,$,$,('x'),' tile.png ');
#4=IFCINDEXEDTRIANGLETEXTUREMAP((#1),#20,#2,((2,1,3)));
#5=IFCINDEXEDTRIANGLETEXTUREMAP((#1),#21,#2,((1,2,3),(1,2)));
#6=IFCINDEXEDTRIANGLETEXTUREMAP((#3),#22,#2,$);
ENDSEC;
END-ISO-10303-21;"#
        );
        let mut decoder = EntityDecoder::new(&model);
        let maps = build_texture_index(model.as_bytes(), &mut decoder);
        assert!(!maps.contains_key(&21));
        let pixel_map = &maps[&20];
        assert_eq!(pixel_map.tex_coords, [[0., 0.], [1., 0.], [0., 1.]]);
        assert_eq!(
            pixel_map.tex_coord_index.as_deref(),
            Some([[2, 1, 3]].as_slice())
        );
        let TextureSource::Decoded(pixel) = &pixel_map.texture else {
            panic!("expected embedded pixels in {schema}");
        };
        assert_eq!((pixel.width, pixel.height), (2, 1));
        assert_eq!(pixel.rgba.as_slice(), &[18, 18, 18, 171, 52, 52, 52, 205]);
        assert!(!pixel.repeat_s && pixel.repeat_t);
        let TextureSource::Image(image) = &maps[&22].texture else {
            panic!("expected an external image in {schema}");
        };
        assert_eq!(image.url, "tile.png");
        assert!(image.repeat_s && !image.repeat_t);
        assert!(maps[&22].tex_coord_index.is_none());
    }
}
