// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Compares what a GLB draws with the meshes it was made from, product by
//! product.

use crate::models::Model;
use crate::scene::{read, Corner, Label, Scene, Triangle, P3};
use crate::surface::{Material, NO_MATERIAL};
use ifc_lite_export::{
    try_export_glb, try_export_glb_from_meshes, try_export_glb_streaming_bounded, ExportError,
    GltfOptions,
};
use ifc_lite_processing::{process, ProcessingRequest, ProcessingResult};
use std::collections::BTreeMap;

/// The ways to a GLB: from the file with all meshes in memory, from the file
/// in two passes, and from the meshes the viewer holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Way {
    InMemory,
    InTwoPasses,
    FromMeshes,
}

pub const WAYS: [Way; 3] = [Way::InMemory, Way::InTwoPasses, Way::FromMeshes];

/// The geometry a GLB of `text` is made from. The type library, class 2, shows
/// what its occurrences show already.
pub fn meshes(text: &str) -> ProcessingResult {
    let mut result = process(text.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
    result
        .meshes
        .retain(|m| m.geometry_class != 2 && !m.indices.is_empty());
    result
}

/// IFC has z up, glTF y.
fn upright<T: Copy + std::ops::Neg<Output = T>>([x, y, z]: [T; 3]) -> [T; 3] {
    [x, z, -y]
}

fn from_meshes(text: &str, metadata: bool) -> Result<Vec<u8>, ExportError> {
    let result = meshes(text);
    let (mut positions, mut normals, mut indices) = (Vec::new(), Vec::new(), Vec::new());
    let (mut vertex_counts, mut index_counts) = (Vec::new(), Vec::new());
    let (mut colors, mut origins, mut ids) = (Vec::new(), Vec::new(), Vec::new());
    for mesh in &result.meshes {
        for (from, to) in [
            (&mesh.positions, &mut positions),
            (&mesh.normals, &mut normals),
        ] {
            to.extend(
                from.chunks_exact(3)
                    .flat_map(|v| upright([v[0], v[1], v[2]])),
            );
        }
        indices.extend(&mesh.indices);
        vertex_counts.push((mesh.positions.len() / 3) as u32);
        index_counts.push(mesh.indices.len() as u32);
        colors.extend(mesh.color);
        origins.extend(upright(mesh.origin));
        ids.push(mesh.express_id);
    }
    try_export_glb_from_meshes(
        &positions,
        &normals,
        &indices,
        &vertex_counts,
        &index_counts,
        &colors,
        &origins,
        &ids,
        metadata,
        true,
        false,
        Some(&result.frame.world_matrix()),
    )
    .map(|(glb, _)| glb)
}

pub fn export(way: Way, text: &str, options: &GltfOptions) -> Result<Vec<u8>, ExportError> {
    match way {
        Way::InMemory => try_export_glb(text.as_bytes(), options),
        Way::InTwoPasses => {
            try_export_glb_streaming_bounded(text.as_bytes(), options).map(|(glb, _)| glb)
        }
        Way::FromMeshes => from_meshes(text, options.include_metadata),
    }
}

/// The model id, which any text may be.
pub const MODEL: &str = "Haus \"A\" \\ 'b' {} <&>\n\t\u{1} Стена 壁 🏠";

/// The options that say everything about a product.
pub fn labelled() -> GltfOptions {
    GltfOptions::default()
        .with_include_metadata(true)
        .with_name_by_global_id(true)
        .with_model_id(Some(MODEL.to_string()))
}

#[derive(Debug, Default)]
pub struct Product {
    pub label: Label,
    pub triangles: Vec<Triangle>,
}

pub type Products = BTreeMap<u64, Product>;

/// Section 3.9.2: colors are linear light. IEC 61966-2-1, both directions.
fn linear(srgb: f64) -> f64 {
    if srgb <= 0.04045 {
        srgb / 12.92
    } else {
        ((srgb + 0.055) / 1.055).powf(2.4)
    }
}

fn srgb(linear: f64) -> f64 {
    if linear <= 0.0031308 {
        linear * 12.92
    } else {
        1.055 * linear.powf(1.0 / 2.4) - 0.055
    }
}

/// What the file must draw, from the meshes that go in, and how far a corner
/// may be from its place.
pub fn expected(result: &ProcessingResult) -> (Products, f64) {
    let to_world = result.frame.world_mapper();
    let turned = result.frame.world_matrix();
    let mut products = Products::new();
    let (mut low, mut high, mut stored) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3], 0f64);
    for mesh in &result.meshes {
        let corner = |i: u32| {
            let i = i as usize * 3;
            let (p, n) = (&mesh.positions[i..i + 3], &mesh.normals[i..i + 3]);
            let at = to_world([0, 1, 2].map(|k| mesh.origin[k] + f64::from(p[k])));
            // Column by column.
            let normal = [0, 1, 2].map(|r| {
                (0..3)
                    .map(|c| turned[4 * c + r] * f64::from(n[c]))
                    .sum::<f64>()
            });
            let length = normal.iter().map(|v| v * v).sum::<f64>().sqrt();
            Corner {
                on_picture: None,
                at: upright(at),
                normal: upright(normal.map(|v| v / length)),
            }
        };
        let [r, g, b, a] = mesh.color.map(|v| f64::from(v).clamp(0.0, 1.0));
        // Pictures and finishes are looked at in `surfaces`.
        let material = Material {
            color: [linear(r), linear(g), linear(b), a],
            ..NO_MATERIAL
        };
        let product = products.entry(u64::from(mesh.express_id)).or_default();
        product.label = Label {
            id: Some(u64::from(mesh.express_id)),
            class: Some(mesh.ifc_type.clone()),
            global_id: mesh.global_id.clone(),
            model: Some(MODEL.to_string()),
            name: mesh.global_id.clone(),
        };
        for t in mesh.indices.chunks_exact(3) {
            let corners = [corner(t[0]), corner(t[1]), corner(t[2])];
            for Corner { at, .. } in &corners {
                low = [0, 1, 2].map(|k| low[k].min(at[k]));
                high = [0, 1, 2].map(|k| high[k].max(at[k]));
            }
            product.triangles.push(Triangle { corners, material });
        }
        stored = mesh
            .positions
            .iter()
            .fold(stored, |most, v| most.max(f64::from(v.abs())));
    }
    // A matrix has three products and a sum, all in `f32`, and either mesh was
    // rounded to `f32` before: 8 half steps of the largest number involved.
    // That is 5 um in a model of 10 m.
    let size = (0..3).fold(stored, |most, k| most.max(high[k] - low[k]));
    (products, 8.0 * size / f64::from(1u32 << 24))
}

/// The products of a file, the parts of each put together.
pub fn drawn(scene: Scene) -> Result<Products, String> {
    let mut products = Products::new();
    for part in scene.parts {
        let id = part.label.id.ok_or("a mesh without expressId")?;
        let product = products.entry(id).or_default();
        if !product.triangles.is_empty() && product.label != part.label {
            return Err(format!("#{id} is {:?} and {:?}", product.label, part.label));
        }
        product.label = part.label;
        product.triangles.extend(part.triangles);
    }
    Ok(products)
}

#[derive(Clone, Copy)]
pub struct Tolerance {
    pub length: f64,
    /// Per channel, as the file IFC gives it.
    pub color: f64,
}

/// Materials are shared by colors that agree to two decimals.
pub const COLOR: f64 = 0.0101;

fn near(a: P3, b: P3, tolerance: f64) -> bool {
    (0..3).all(|k| (a[k] - b[k]).abs() <= tolerance)
}

/// The same triangle, whichever corner comes first; seen from the other side
/// it is another one.
fn same(a: &Triangle, b: &Triangle, tolerance: Tolerance) -> bool {
    let color = (0..4).all(|k| {
        let [a, b] =
            [a.material.color[k], b.material.color[k]].map(|v| if k < 3 { srgb(v) } else { v });
        (a - b).abs() <= tolerance.color
    });
    color
        && (0..3).any(|first| {
            (0..3).all(|i| {
                let (a, b) = (&a.corners[i], &b.corners[(first + i) % 3]);
                near(a.at, b.at, tolerance.length) && near(a.normal, b.normal, 1.0e-3)
            })
        })
}

/// Where a triangle lies along a direction no edge of a model runs across, so
/// that few triangles have the same number.
fn along(triangle: &Triangle) -> f64 {
    let sum = |k: usize| triangle.corners.iter().map(|c| c.at[k]).sum::<f64>() / 3.0;
    0.613 * sum(0) + 0.377 * sum(1) + 0.694 * sum(2)
}

/// How many of `wanted` have no partner of their own in `found`; no more than
/// ten are counted.
fn missing(wanted: &[Triangle], found: &[Triangle], tolerance: Tolerance) -> usize {
    let mut sorted: Vec<(f64, usize)> = found.iter().map(along).zip(0..).collect();
    sorted.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut taken = vec![false; found.len()];
    let reach = 2.0 * tolerance.length + 1.0e-9;
    let mut missing = 0;
    for triangle in wanted {
        let at = along(triangle);
        let first = sorted.partition_point(|(other, _)| *other < at - reach);
        let partner = sorted[first..]
            .iter()
            .take_while(|(other, _)| *other <= at + reach)
            .find(|&&(_, i)| !taken[i] && same(triangle, &found[i], tolerance));
        match partner {
            Some(&(_, i)) => taken[i] = true,
            None => missing += 1,
        }
        if missing == 10 {
            break;
        }
    }
    missing
}

/// What differs, one line for each product, the first ten.
pub fn differences(
    expected: &Products,
    found: &Products,
    tolerance: Tolerance,
    labels: impl Fn(&Label) -> Label,
) -> Vec<String> {
    let mut wrong = Vec::new();
    for id in found.keys().filter(|id| !expected.contains_key(id)) {
        wrong.push(format!("#{id} should not be there"));
    }
    for (id, product) in expected {
        let Some(other) = found.get(id) else {
            wrong.push(format!("#{id} is missing"));
            continue;
        };
        let (a, b) = (labels(&product.label), labels(&other.label));
        if a != b {
            wrong.push(format!("#{id} is {b:?}, not {a:?}"));
        }
        let (a, b) = (&product.triangles, &other.triangles);
        if a.len() != b.len() {
            wrong.push(format!("#{id} has {} triangles, not {}", b.len(), a.len()));
            continue;
        }
        let missing = missing(a, b, tolerance);
        if missing > 0 {
            wrong.push(format!(
                "#{id}: {missing} (10: or more) of {} triangles are not within {:.1e} m, \
                 1e-3 of the normal and {} of the color; the first is {:?}, in the file {:?}",
                a.len(),
                tolerance.length,
                tolerance.color,
                a[0],
                b[0]
            ));
        }
        if wrong.len() >= 10 {
            break;
        }
    }
    wrong
}

/// Exports `model` in every way and compares each file with the meshes, and
/// the meshes with what was drawn. Returns them for more checks.
pub fn check(name: &str, model: &Model) -> Products {
    let text = &model.text;
    let (expected, length) = expected(&meshes(text));
    model.compare(name, &expected);
    let all: usize = expected.values().map(|p| p.triangles.len()).sum();
    let mut wrong = Vec::new();
    for way in WAYS {
        for quantize in [false, true] {
            if quantize && way == Way::FromMeshes {
                continue;
            }
            // 16 bits for the size of a shape, which is less than the model's.
            let more = if quantize {
                longest_side(&expected) / 32767.0
            } else {
                0.0
            };
            let tolerance = Tolerance {
                length: length + more,
                color: model.color,
            };
            // The viewer hands over nothing but the id.
            let known = |label: &Label| match way {
                Way::FromMeshes => Label {
                    id: label.id,
                    ..Label::default()
                },
                _ => label.clone(),
            };
            let found = export(way, text, &labelled().with_quantize(quantize))
                .map_err(|e| e.to_string())
                .and_then(|glb| drawn(read(&glb)?));
            let differences = match found {
                Ok(found) => differences(&expected, &found, tolerance, known),
                Err(e) => vec![e],
            };
            let run = format!("{name}, {way:?}, quantize {quantize}");
            wrong.extend(differences.iter().map(|d| format!("{run}: {d}")));
        }
        // Without labels: still valid, and just as many triangles.
        let found = export(way, text, &GltfOptions::default())
            .map_err(|e| e.to_string())
            .and_then(|glb| read(&glb))
            .map(|scene| scene.parts.iter().map(|p| p.triangles.len()).sum::<usize>());
        if found != Ok(all) {
            wrong.push(format!(
                "{name}, {way:?}, no labels: {found:?} triangles, not {all}"
            ));
        }
    }
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
    expected
}

/// The longest side of the largest product.
fn longest_side(products: &Products) -> f64 {
    products.values().fold(0.0, |most: f64, product| {
        let corners = || product.triangles.iter().flat_map(|t| &t.corners);
        (0..3).fold(most, |most, k| {
            let low = corners().fold(f64::INFINITY, |low, c| low.min(c.at[k]));
            let high = corners().fold(f64::NEG_INFINITY, |high, c| high.max(c.at[k]));
            most.max(high - low)
        })
    })
}
