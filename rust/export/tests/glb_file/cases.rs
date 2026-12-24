// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! One model for each thing that can go wrong between the meshes and a file.

use crate::compare::{
    check, differences, drawn, export, labelled, Product, Products, Tolerance, COLOR, WAYS,
};
use crate::models::{box_corners, bumpy_grid, face_set, Drawing, Model, Rgba, X, Z};
use crate::scene::{read, Corner, Label, Triangle};
use crate::surface::NO_MATERIAL;
use ifc_lite_export::{try_export_glb_from_meshes, ExportError, GltfOptions};

#[test]
fn no_product() {
    let model = Drawing::metres().finish();
    for way in WAYS {
        for options in [GltfOptions::default(), labelled()] {
            // An empty list is not allowed in glTF, so there is no such file.
            let result = export(way, &model.text, &options);
            assert!(
                matches!(result, Err(ExportError::NoRenderGeometry)),
                "{way:?}: {:?}",
                result.map(|glb| glb.len())
            );
        }
    }
}

#[test]
fn one_triangle() {
    let mut drawing = Drawing::metres();
    let corners = [[0.0, 0.0, 0.0], [2.0, 0.0, 0.5], [0.0, 1.0, 0.25]];
    face_set(&mut drawing, &corners, &[[1, 2, 3]]);
    let products = check("one triangle", &drawing.finish());
    let triangles: usize = products.values().map(|p| p.triangles.len()).sum();
    assert_eq!(triangles, 1);
}

const RED: Rgba = [0.8, 0.1, 0.05, 1.0];
const GLASS: Rgba = [0.2, 0.6, 0.9, 0.4];

/// Blocks beside each other, one for each entry; `None` has no color.
fn blocks(colors: &[Option<Rgba>]) -> Model {
    let mut drawing = Drawing::metres();
    for (i, color) in colors.iter().enumerate() {
        let body = drawing.block_at([2.0 * i as f64, 0.0, 0.0], [1.0, 0.5, 0.25]);
        if let Some(color) = color {
            drawing.paint(body, *color);
        }
    }
    drawing.finish()
}

/// Opacity of every triangle, from the lowest to the highest.
fn opacities(products: &Products) -> (f64, f64) {
    let all = products.values().flat_map(|p| &p.triangles);
    all.fold((1.0, 0.0), |(low, high), t| {
        (t.material.color[3].min(low), t.material.color[3].max(high))
    })
}

#[test]
fn a_product_without_a_color() {
    check("no color", &blocks(&[None]));
}

#[test]
fn a_product_without_a_color_beside_one_with() {
    check("with and without a color", &blocks(&[Some(RED), None]));
}

#[test]
fn a_transparent_product() {
    let products = check("transparent", &blocks(&[Some(GLASS)]));
    let (low, high) = opacities(&products);
    assert!(
        (low - 0.4).abs() < 0.01 && (high - 0.4).abs() < 0.01,
        "from {low} to {high}"
    );
}

/// The same red twice, once half clear: the two may not share a material.
#[test]
fn a_transparent_product_beside_a_solid_one() {
    let clear = [RED[0], RED[1], RED[2], 0.5];
    let products = check("solid and clear", &blocks(&[Some(RED), Some(clear)]));
    let (low, high) = opacities(&products);
    assert!((low - 0.5).abs() < 0.01 && high == 1.0, "{low} and {high}");
}

/// A frame of red and a pane of glass in one product, and two such products.
#[test]
fn two_colors_in_one_product() {
    let mut drawing = Drawing::metres();
    for x in [0.0, 3.0] {
        let frame = drawing.block([1.0, 0.1, 0.2]);
        let pane = drawing.step.prism(
            ([0.0, 0.0, 0.2], Z, X),
            &[[0.0, 0.0], [1.0, 0.0], [1.0, 0.05], [0.0, 0.05]],
            1.0,
        );
        drawing.paint(frame, RED);
        drawing.paint(pane, GLASS);
        let shape = drawing.body(&[frame, pane]);
        let at = [x, 0.0, 0.0];
        drawing.product(shape, at, 24, box_corners(at, [1.0, 0.1, 1.2]));
    }
    let products = check("two colors", &drawing.finish());
    for (id, product) in &products {
        let solid = product
            .triangles
            .iter()
            .filter(|t| t.material.color[3] == 1.0);
        assert_eq!(solid.count(), 12, "#{id}: triangles of the frame");
        assert_eq!(product.triangles.len(), 24, "#{id}: triangles");
    }
}

/// The GlobalId is free text for a reader, and nothing makes a file keep to
/// 22 plain characters.
#[test]
fn odd_global_ids() {
    // As written in the file, and as meant (ISO 10303-21, 6.4.3).
    let names = [
        ("\"double\" and ''single''", "\"double\" and 'single'"),
        ("back\\\\slash / {[<&>]}", "back\\slash / {[<&>]}"),
        ("\\X\\01tab\\X\\09line\\X\\0A", "\u{1}tab\tline\n"),
        ("\\X2\\042104420435043D0430\\X0\\", "Стена"),
        ("\\X2\\58C1\\X0\\ \\X4\\0001F3E0\\X0\\", "壁 🏠"),
    ];
    let size = [1.0, 0.5, 0.25];
    let mut drawing = Drawing::metres();
    let mut meant = Vec::new();
    for (i, (written, name)) in names.into_iter().enumerate() {
        let body = drawing.block(size);
        let shape = drawing.body(&[body]);
        let at = [2.0 * i as f64, 0.0, 0.0];
        let id = drawing.product_with_guid(written, shape, at, size);
        meant.push((u64::from(id), name));
    }
    let products = check("odd names", &drawing.finish());
    for (id, name) in meant {
        let found = products[&id].label.global_id.as_deref();
        assert_eq!(found, Some(name), "#{id}");
    }
}

/// 260 x 260 squares are 68,121 corners, more than 16 bits can number.
#[test]
fn more_than_65535_vertices() {
    check("a large grid", &bumpy_grid(260));
}

/// A strip of triangles that uses `count` vertices, the last one too. 65,535
/// is not allowed as a 16-bit index, so 65,536 vertices need 32 bits.
#[test]
fn around_65535_vertices() {
    for count in [65_535_usize, 65_536, 65_537] {
        let at = |i: usize| [i as f32 * 0.0625, (i % 2) as f32, 0.0];
        let positions: Vec<f32> = (0..count).flat_map(at).collect();
        let normals: Vec<f32> = (0..count).flat_map(|_| [0.0, 0.0, 1.0]).collect();
        let triangles: Vec<[usize; 3]> = (0..count - 2)
            .map(|i| [i, i + 1 + i % 2, i + 2 - i % 2])
            .collect();
        let indices: Vec<u32> = triangles.iter().flatten().map(|&i| i as u32).collect();
        let (glb, _) = try_export_glb_from_meshes(
            &positions,
            &normals,
            &indices,
            &[count as u32],
            &[indices.len() as u32],
            &[1.0; 4],
            &[0.0; 3],
            &[7],
            true,
            true,
            false,
            None,
        )
        .expect("a GLB");
        let corner = |i: usize| Corner {
            at: at(i).map(f64::from),
            normal: Z,
            on_picture: None,
        };
        let product = Product {
            label: Label::default(),
            triangles: triangles
                .iter()
                .map(|t| Triangle {
                    corners: t.map(corner),
                    material: NO_MATERIAL,
                })
                .collect(),
        };
        let expected = Products::from([(7, product)]);
        let found = read(&glb).and_then(drawn).expect("a valid GLB");
        // All positions are whole sixteenths, so nothing is rounded.
        let exact = Tolerance {
            length: 0.0,
            color: 0.0,
        };
        let wrong = differences(&expected, &found, exact, |_| Label::default());
        assert!(wrong.is_empty(), "{count} vertices: {wrong:?}");
    }
}

/// A Body may be shared without a map as well.
#[test]
fn one_body_used_directly_by_many() {
    let size = [1.0, 0.5, 0.25];
    let mut drawing = Drawing::metres();
    let body = drawing.block(size);
    drawing.paint(body, RED);
    let shape = drawing.body(&[body]);
    for i in 0..6 {
        let at = [2.0 * f64::from(i), 0.0, 0.0];
        drawing.product(shape, at, 12, box_corners(at, size));
    }
    check("one body", &drawing.finish());
}

mod wrong_on_main {
    use super::*;

    /// A color of 8 bits next to the one above it. Materials are shared by two
    /// decimals, 129 / 255 and 130 / 255 are both 0.51.
    #[test]
    fn neighbours_among_8_bit_colors() {
        let grey = |v: u8| Some([f64::from(v) / 255.0, 0.5, 0.5, 1.0]);
        let mut model = blocks(&[grey(129), grey(130)]);
        // A quarter of a step.
        model.color = 0.001;
        assert!(model.color < COLOR);
        check("two greys", &model);
    }
}
