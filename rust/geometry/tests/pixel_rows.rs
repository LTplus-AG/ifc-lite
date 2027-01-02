// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{build_texture_index, TextureSource};

// #15211 / #15310. Bottom row red green blue, top row cyan magenta yellow.
#[test]
fn rectangular_rgb_rows_are_top_first_and_left_to_right() {
    let model = r#"ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4X3'));
ENDSEC;
DATA;
#1=IFCPIXELTEXTURE(.T.,.T.,'MODULATE',$,$,3,2,3,("0FF0000","000FF00","00000FF","000FFFF","0FF00FF","0FFFF00"));
#2=IFCTEXTUREVERTEXLIST(((0.,0.),(1.,0.),(0.,1.)));
#3=IFCINDEXEDTRIANGLETEXTUREMAP((#1),#20,#2,((1,2,3)));
ENDSEC;
END-ISO-10303-21;"#;
    let mut decoder = EntityDecoder::new(model);
    let maps = build_texture_index(model.as_bytes(), &mut decoder);
    let TextureSource::Decoded(pixel) = &maps[&20].texture else {
        panic!("expected embedded RGB pixels");
    };
    assert_eq!((pixel.width, pixel.height), (3, 2));
    assert_eq!(pixel.rgba.as_slice(), &[
        0,255,255,255, 255,0,255,255, 255,255,0,255,
        255,0,0,255, 0,255,0,255, 0,0,255,255,
    ]);
}
