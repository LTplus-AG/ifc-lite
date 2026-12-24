// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! How a surface shines, and the picture on it: worked out by hand from the
//! IFC values and looked up product by product.

use crate::compare::{export, labelled, Way};
use crate::models::{box_corners, Drawing, Rgba};
use crate::scene::{read, Scene, Triangle};
use ifc_lite_export::try_export_glb_from_meshes_with_finishes;

const GREY: Rgba = [0.6, 0.6, 0.6, 1.0];

/// The triangles of the product `id`.
fn triangles_of(scene: &Scene, id: u32) -> Vec<Triangle> {
    let own = |part: &&crate::scene::Part| part.label.id == Some(u64::from(id));
    let parts = scene.parts.iter().filter(own);
    parts.flat_map(|part| part.triangles.clone()).collect()
}

/// The last three values of an `IfcSurfaceStyleRendering`, and what they are
/// in glTF: metallic and roughness.
const FINISHES: [(&str, [f64; 2]); 6] = [
    // Nothing is said: no metal, and rough.
    ("$,$,.NOTDEFINED.", [0.0, 1.0]),
    ("$,IFCSPECULARROUGHNESS(0.25),.NOTDEFINED.", [0.0, 0.25]),
    ("$,IFCSPECULARROUGHNESS(0.25),.METAL.", [1.0, 0.25]),
    ("$,IFCSPECULARROUGHNESS(0.),.MIRROR.", [1.0, 0.0]),
    // The more is reflected, the smoother it is.
    (
        "IFCNORMALISEDRATIOMEASURE(0.75),$,.NOTDEFINED.",
        [0.0, 0.25],
    ),
    // sqrt(2 / (6 + 2)), the usual way from an exponent.
    ("$,IFCSPECULAREXPONENT(6.),.PHONG.", [0.0, 0.5]),
];

/// Equal blocks of one color that differ in nothing but their finish, each
/// three times: a writer that shares shapes or materials by color would mix
/// them up.
#[test]
fn equal_blocks_with_different_finishes() {
    let size = [1.0, 0.5, 0.25];
    let mut drawing = Drawing::metres();
    let mut products = Vec::new();
    for i in 0..3 * FINISHES.len() {
        let (shine, finish) = FINISHES[i % FINISHES.len()];
        let body = drawing.block(size);
        drawing.finish_with(body, GREY, shine);
        let shape = drawing.body(&[body]);
        let at = [2.0 * i as f64, 0.0, 0.0];
        let id = drawing.product(shape, at, 12, box_corners(at, size));
        products.push((id, shine, finish));
    }
    let text = drawing.finish().text;
    let mut wrong = Vec::new();
    for way in [Way::InMemory, Way::InTwoPasses] {
        for quantize in [false, true] {
            let options = labelled().with_quantize(quantize);
            let glb = export(way, &text, &options).expect("a GLB");
            let scene = read(&glb).expect("a valid GLB");
            for &(id, shine, [metallic, roughness]) in &products {
                let triangles = triangles_of(&scene, id);
                assert_eq!(triangles.len(), 12, "{way:?}: triangles of #{id}");
                let other = triangles.iter().map(|t| t.material).find(|m| {
                    (m.metallic - metallic).abs() > 1.0e-6
                        || (m.roughness - roughness).abs() > 1.0e-6
                });
                if let Some(other) = other {
                    wrong.push(format!(
                        "{way:?}, quantize {quantize}: #{id} ({shine}) is {other:?}, \
                         not {metallic} and {roughness}"
                    ));
                }
            }
        }
    }
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
}

/// The viewer hands over a pair for each mesh; what is not a number was not
/// said in the file.
#[test]
fn finishes_from_meshes() {
    let not_said = f32::NAN;
    let pairs = [
        ([1.0, 0.25], [1.0, 0.25]),
        ([not_said, not_said], [0.0, 1.0]),
        ([not_said, 0.5], [0.0, 0.5]),
        ([1.0, not_said], [1.0, 1.0]),
    ];
    let count = pairs.len();
    let positions = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0].repeat(count);
    let normals = [0.0, 0.0, 1.0].repeat(3 * count);
    let ids: Vec<u32> = (1..=count as u32).collect();
    let finishes: Vec<f32> = pairs.iter().flat_map(|(given, _)| *given).collect();
    let (glb, _) = try_export_glb_from_meshes_with_finishes(
        &positions,
        &normals,
        &[0, 1, 2].repeat(count),
        &vec![3; count],
        &vec![3; count],
        &[0.5, 0.5, 0.5, 1.0].repeat(count),
        &vec![0.0; 3 * count],
        &ids,
        true,
        true,
        false,
        None,
        Some(&finishes),
    )
    .expect("a GLB");
    let scene = read(&glb).expect("a valid GLB");
    for (id, (given, finish)) in ids.into_iter().zip(pairs) {
        let triangles = triangles_of(&scene, id);
        assert_eq!(triangles.len(), 1, "triangles of {given:?}");
        let material = triangles[0].material;
        let found = [material.metallic, material.roughness];
        assert_eq!(found, finish, "for {given:?}");
    }
}

#[cfg(feature = "gltf-textures")]
mod on_pictures {
    use super::*;
    use crate::models::PLAIN;
    use crate::scene::P3;
    use crate::surface::{Picture, Pixels};
    use ifc_lite_export::GltfOptions;
    use ifc_lite_processing::geometry_pool_builder;

    /// 2 m wide, 1 m high, facing the viewer of the front elevation.
    const SHEET: [P3; 4] = [
        [0.0, 0.0, 0.0],
        [2.0, 0.0, 0.0],
        [2.0, 0.0, 1.0],
        [0.0, 0.0, 1.0],
    ];
    /// The picture twice from left to right and once and a half upwards, from
    /// its lower left corner, where IFC begins.
    const ON_PICTURE: [[f64; 2]; 4] = [[0.0, 0.0], [2.0, 0.0], [2.0, 1.5], [0.0, 1.5]];

    /// Two pixels beside each other. The order of rows is left open here: the
    /// standard does not say which one comes first.
    const RED_AND_BLUE: &str =
        "IFCPIXELTEXTURE(.T.,.F.,'MODULATE',$,$,2,1,3,(\"0FF0000\",\"00000FF\"))";
    const GREEN: &str = "IFCPIXELTEXTURE(.F.,.T.,'MODULATE',$,$,1,1,3,(\"000FF00\"))";
    const IN_A_FILE: &str = "IFCIMAGETEXTURE(.T.,.T.,'MODULATE',$,$,'pics/brick wall.png')";

    fn red_and_blue() -> Picture {
        Picture {
            pixels: Pixels::Here {
                width: 2,
                height: 1,
                rgba: vec![255, 0, 0, 255, 0, 0, 255, 255],
            },
            repeats: [true, false],
        }
    }

    fn green() -> Picture {
        Picture {
            pixels: Pixels::Here {
                width: 1,
                height: 1,
                rgba: vec![0, 255, 0, 255],
            },
            repeats: [false, true],
        }
    }

    fn in_a_file() -> Picture {
        Picture {
            // A space is not allowed in a URI.
            pixels: Pixels::At("pics/brick%20wall.png".to_string()),
            repeats: [true; 2],
        }
    }

    /// The sheet with the texture `picture` on it, as an item.
    fn sheet(drawing: &mut Drawing, picture: u32) -> u32 {
        let step = &mut drawing.step;
        let points =
            step.add("IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(2.,0.,0.),(2.,0.,1.),(0.,0.,1.)))");
        let item = step.add(&format!(
            "IFCTRIANGULATEDFACESET(#{points},$,.F.,((1,2,3),(1,3,4)),$)"
        ));
        let places = step.add("IFCTEXTUREVERTEXLIST(((0.,0.),(2.,0.),(2.,1.5),(0.,1.5)))");
        step.add(&format!(
            "IFCINDEXEDTRIANGLETEXTUREMAP((#{picture}),#{item},#{places},((1,2,3),(1,3,4)))"
        ));
        let textures = step.add(&format!("IFCSURFACESTYLEWITHTEXTURES((#{picture}))"));
        let color = step.add("IFCCOLOURRGB($,1.,1.,1.)");
        let shading = step.add(&format!("IFCSURFACESTYLESHADING(#{color},0.)"));
        let style = step.add(&format!(
            "IFCSURFACESTYLE($,.BOTH.,(#{shading},#{textures}))"
        ));
        step.add(&format!("IFCSTYLEDITEM(#{item},(#{style}),$)"));
        item
    }

    fn sheet_at(drawing: &mut Drawing, picture: u32, at: P3) -> u32 {
        let item = sheet(drawing, picture);
        let shape = drawing.step.shape("Tessellation", item);
        drawing.product(shape, at, 2, box_corners(at, [2.0, 0.0, 1.0]))
    }

    fn with_pictures() -> GltfOptions {
        labelled().with_textures(true)
    }

    fn scene_of(text: &str) -> Scene {
        let glb = export(Way::InMemory, text, &with_pictures()).expect("a GLB");
        read(&glb).expect("a valid GLB")
    }

    /// Fails unless the product `id`, a sheet at `at`, has `picture` on it,
    /// every corner where it belongs.
    fn check_sheet(scene: &Scene, id: u32, at: P3, picture: &Picture) {
        let triangles = triangles_of(scene, id);
        assert_eq!(triangles.len(), 2, "triangles of #{id}");
        for triangle in &triangles {
            let found = triangle.material.picture.map(|i| &scene.pictures[i]);
            assert_eq!(found, Some(picture), "the picture of #{id}");
            for corner in &triangle.corners {
                // Back from y up to z up, and to the sheet.
                let own = [
                    corner.at[0] - at[0],
                    -corner.at[2] - at[1],
                    corner.at[1] - at[2],
                ];
                let near = |p: &P3| (0..3).all(|k| (p[k] - own[k]).abs() < 1.0e-4);
                let i = SHEET.iter().position(near).expect("a corner of the sheet");
                // glTF begins at the upper left corner.
                let [s, t] = ON_PICTURE[i];
                assert_eq!(
                    corner.on_picture,
                    Some([s, 1.0 - t]),
                    "corner {i} of #{id} on its picture"
                );
            }
        }
    }

    #[test]
    fn a_picture_on_one_product() {
        for (texture, picture) in [
            (RED_AND_BLUE, red_and_blue()),
            (GREEN, green()),
            (IN_A_FILE, in_a_file()),
        ] {
            let mut drawing = Drawing::metres();
            let texture = drawing.step.add(texture);
            let id = sheet_at(&mut drawing, texture, [0.0; 3]);
            check_sheet(&scene_of(&drawing.finish().text), id, [0.0; 3], &picture);
        }
    }

    /// Equal sheets with two pictures in turn, and a plain block after each. A
    /// picture is in the file only once.
    #[test]
    fn two_pictures_on_many_products() {
        let mut drawing = Drawing::metres();
        let textures = [RED_AND_BLUE, GREEN].map(|texture| drawing.step.add(texture));
        let pictures = [red_and_blue(), green()];
        let (mut sheets, mut blocks) = (Vec::new(), Vec::new());
        for i in 0..8 {
            let at = [3.0 * i as f64, 0.0, 0.0];
            sheets.push((sheet_at(&mut drawing, textures[i % 2], at), at, i % 2));

            let (at, size) = ([at[0], 5.0, 0.0], [1.0, 0.5, 0.25]);
            let body = drawing.block(size);
            let shape = drawing.body(&[body]);
            blocks.push(drawing.product(shape, at, 12, box_corners(at, size)));
        }
        let scene = scene_of(&drawing.finish().text);
        for (id, at, picture) in sheets {
            check_sheet(&scene, id, at, &pictures[picture]);
        }
        for id in blocks {
            let triangles = triangles_of(&scene, id);
            assert_eq!(triangles.len(), 12, "triangles of #{id}");
            assert!(
                triangles.iter().all(|t| t.material.picture.is_none()),
                "#{id} has a picture"
            );
        }
        assert_eq!(scene.pictures.len(), 2, "pictures in the file");
    }

    /// One sheet, drawn by several products through a map.
    #[test]
    fn a_picture_on_a_shared_shape() {
        let mut drawing = Drawing::metres();
        let texture = drawing.step.add(RED_AND_BLUE);
        let item = sheet(&mut drawing, texture);
        let shape = drawing.step.shape("Tessellation", item);
        let map = drawing.step.map(shape);
        let mut sheets = Vec::new();
        for i in 0..4 {
            let at = [3.0 * f64::from(i), 0.0, 0.0];
            let operator = PLAIN.write(&mut drawing.step);
            let shape = drawing.step.mapped(map, operator);
            let corners = box_corners(at, [2.0, 0.0, 1.0]);
            sheets.push((drawing.product(shape, at, 2, corners), at));
        }
        let scene = scene_of(&drawing.finish().text);
        for (id, at) in sheets {
            check_sheet(&scene, id, at, &red_and_blue());
        }
    }

    #[test]
    fn same_bytes_with_pictures() {
        let mut drawing = Drawing::metres();
        let textures = [RED_AND_BLUE, GREEN].map(|texture| drawing.step.add(texture));
        for i in 0..60 {
            sheet_at(&mut drawing, textures[i % 2], [3.0 * i as f64, 0.0, 0.0]);
        }
        let text = drawing.finish().text;
        let files = [1, 1, 4, 4, 6, 6].map(|threads| {
            let pool = geometry_pool_builder().num_threads(threads).build();
            let options = with_pictures();
            pool.expect("a thread pool")
                .install(|| export(Way::InMemory, &text, &options))
                .expect("a GLB")
        });
        assert!(files.iter().all(|file| *file == files[0]), "files differ");
    }
}
