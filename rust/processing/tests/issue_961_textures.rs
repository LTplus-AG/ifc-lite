// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #961 — IFC surface textures (IfcBlobTexture PNG / IfcPixelTexture raw)
//! are decoded to RGBA8 in Rust and attached to the mesh with per-vertex UVs,
//! 1:1 with positions. buildingSMART annex-E "tessellated shape with style"
//! fixtures (a textured boiler on an IfcBoilerType, no occurrence).
//!
//! Fixtures are downloaded via `pnpm fixtures`; the test skips when absent so
//! it never fails environmentally (CI provides them).

use ifc_lite_processing::{process_geometry, MeshData};

const BOILER_TYPE_ID: u32 = 43;

/// The fixture text and its rendered boiler type, or `None` (skip) when the
/// fixture is absent.
fn boiler(name: &str) -> Option<(String, MeshData)> {
    let path = format!("buildingsmart/annex_e/tessellated-shape-with-style/{name}");
    let Some(content) = ifc_lite_testkit::fixture_text(&path) else {
        eprintln!("skipping: fixture {path} missing — run `pnpm fixtures`");
        return None;
    };
    let mesh = process_geometry(&content)
        .meshes
        .into_iter()
        .find(|m| m.express_id == BOILER_TYPE_ID)
        .expect("boiler type #43 should render");
    Some((content, mesh))
}

/// The `((u,v),…)` pairs of the file's single IfcTextureVertexList.
fn authored_uvs(content: &str) -> Vec<[f32; 2]> {
    let list = content.split("IFCTEXTUREVERTEXLIST((").nth(1).expect("texture vertex list");
    let list = &list[..list.find("));").expect("end of texture vertex list")];
    list.split("),(")
        .map(|pair| {
            let mut uv = pair.trim_matches(|c| c == '(' || c == ')').split(',').map(|n| n.parse::<f32>().unwrap());
            [uv.next().unwrap(), uv.next().unwrap()]
        })
        .collect()
}

/// UVs are finite, 1:1 with positions, and each one is an authored
/// IfcTextureVertexList pair. Max/min folds would let a NaN through.
fn assert_authored_uvs(content: &str, mesh: &MeshData) {
    let uvs = mesh.uvs.as_ref().expect("textured mesh carries UVs");
    assert_eq!(uvs.len(), (mesh.positions.len() / 3) * 2, "UVs are 2 floats per vertex, 1:1 with positions");
    let authored = authored_uvs(content);
    for uv in uvs.chunks_exact(2) {
        assert!(uv.iter().all(|c| c.is_finite()), "non-finite UV {uv:?}");
        assert!(
            authored.iter().any(|a| (a[0] - uv[0]).abs() < 1e-6 && (a[1] - uv[1]).abs() < 1e-6),
            "UV {uv:?} is not an authored IfcTextureVertexList pair"
        );
    }
}

#[test]
fn blob_texture_decodes_to_rgba_with_uvs() {
    let Some((content, mesh)) = boiler("tessellation-with-blob-texture.ifc") else { return };

    let texture = mesh.texture.as_ref().expect("blob texture should decode");
    assert!(texture.width > 0 && texture.height > 0, "decoded image has size");
    assert!(texture.texture_id > 0, "texture carries its IfcSurfaceTexture id");
    let rgba = texture.rgba.as_ref().expect("blob texture ships decoded pixels");
    assert_eq!(
        rgba.len(),
        (texture.width as usize) * (texture.height as usize) * 4,
        "RGBA8 buffer is width*height*4"
    );

    // The boiler mesh is welded at the source (`build_mesh_data`): coincident
    // vertices sharing position + normal + UV are collapsed, so the vertex count
    // is no longer the raw `triangles * 3` triangle-soup — the UV seam and the
    // per-face normals keep the necessary splits. Triangles stay intact and the
    // UVs remain 1:1 with positions.
    let verts = mesh.positions.len() / 3;
    assert!(verts >= 3, "non-empty welded vertex buffer, got {verts}");
    assert_eq!(mesh.indices.len() % 3, 0, "index buffer is whole triangles");
    // UVs use the authored IfcTextureVertexList coordinates directly (the
    // IfcSurfaceTexture.TextureTransform scale is NOT applied — it over-tiles
    // vs the buildingSMART reference).
    assert_authored_uvs(&content, &mesh);
}

#[test]
fn pixel_texture_decodes_known_pixels() {
    let Some((content, mesh)) = boiler("tessellation-with-pixel-texture.ifc") else { return };

    let texture = mesh.texture.as_ref().expect("pixel texture should decode");
    assert_eq!(texture.width, 256, "pixel texture width");
    assert_eq!(texture.height, 256, "pixel texture height");
    let rgba = texture.rgba.as_ref().expect("pixel texture ships decoded pixels");
    // Every authored pixel: each binary literal is a leading unused-bit digit
    // ("0") and four hex bytes, e.g. "0C0C0C0FF" → C0 C0 C0 FF. The file lists
    // the rows from bottom to top, the texture holds them from top to bottom.
    // The image mixes five colours, so an all-black fallback cannot pass.
    let pixels = content.split("IFCPIXELTEXTURE(").nth(1).expect("pixel texture");
    let pixels = &pixels[..pixels.find(");").expect("end of pixel texture")];
    let authored: Vec<u8> = pixels
        .split('"')
        .skip(1)
        .step_by(2)
        .flat_map(|hex| (1..hex.len()).step_by(2).map(move |i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()))
        .collect();
    assert_eq!(authored.len(), 256 * 256 * 4, "fixture authors 256x256 RGBA pixels");
    let expected: Vec<u8> = authored.chunks_exact(256 * 4).rev().flatten().copied().collect();
    assert!(rgba[..] == expected[..], "decoded RGBA8 differs from the authored pixels");
    assert_authored_uvs(&content, &mesh);
}

/// buildingSMART ships the same picture as a PNG and as pixels. Both must give
/// the same texture, or one of them is drawn upside down.
#[test]
fn pixel_texture_is_the_same_picture_as_the_png() {
    let Some((_, png)) = boiler("tessellation-with-blob-texture.ifc") else { return };
    let Some((_, pixels)) = boiler("tessellation-with-pixel-texture.ifc") else { return };
    let (png, pixels) = (png.texture.expect("PNG texture"), pixels.texture.expect("pixel texture"));
    assert_eq!((pixels.width, pixels.height), (png.width, png.height));
    let (png, pixels) = (png.rgba.expect("PNG pixels"), pixels.rgba.expect("pixels"));
    let same = png.chunks_exact(4).zip(pixels.chunks_exact(4)).filter(|(a, b)| a == b).count();
    assert_eq!(same, 256 * 256, "pixels equal to the PNG's");
}
