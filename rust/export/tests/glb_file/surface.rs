// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What a surface looks like: materials, and the pictures on them.

use crate::data::{ensure, list, needed, numbers, whole};
use serde_json::Value;

/// A material, with the values glTF gives those that are left out.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Material {
    /// Linear light, as in the file.
    pub color: [f64; 4],
    pub metallic: f64,
    pub roughness: f64,
    /// Which of the file's pictures lies on it.
    pub picture: Option<usize>,
}

/// Section 3.7.2.1: a primitive without a material has the default one.
pub const NO_MATERIAL: Material = Material {
    color: [1.0; 4],
    metallic: 1.0,
    roughness: 1.0,
    picture: None,
};

impl Material {
    /// Section 3.9: factors between 0 and 1. Without a picture, blending
    /// exactly where the color is transparent.
    fn read(json: &Value, used: &[Value], pictures: usize) -> Result<Self, String> {
        let pbr = &json["pbrMetallicRoughness"];
        let material = Self {
            color: numbers::<4>(pbr, "baseColorFactor")?.unwrap_or(NO_MATERIAL.color),
            metallic: pbr["metallicFactor"].as_f64().unwrap_or(1.0),
            roughness: pbr["roughnessFactor"].as_f64().unwrap_or(1.0),
            picture: picture_of(&pbr["baseColorTexture"], pictures)?,
        };
        let emissive = numbers::<3>(json, "emissiveFactor")?.unwrap_or([0.0; 3]);
        let finish = [material.metallic, material.roughness];
        let all = material.color.iter().chain(&finish).chain(&emissive);
        ensure!(
            all.into_iter().all(|v| (0.0..=1.0).contains(v)),
            "a factor is not between 0 and 1: {json}"
        );
        let mode = json["alphaMode"].as_str().unwrap_or("OPAQUE");
        let alpha = material.color[3];
        if material.picture.is_some() {
            ensure!(["OPAQUE", "MASK", "BLEND"].contains(&mode), "{mode}");
        } else {
            let expected = if alpha < 1.0 { "BLEND" } else { "OPAQUE" };
            ensure!(mode == expected, "alpha {alpha} is {mode}");
        }
        if let Some(extensions) = json["extensions"].as_object() {
            for name in extensions.keys() {
                ensure!(
                    used.iter().any(|u| u == name),
                    "{name} is not in extensionsUsed"
                );
            }
        }
        Ok(material)
    }
}

fn picture_of(json: &Value, pictures: usize) -> Result<Option<usize>, String> {
    if json.is_null() {
        return Ok(None);
    }
    let index = needed(json, "index")?;
    ensure!(index < pictures, "texture {index} is missing");
    let set = whole(json, "texCoord")?.unwrap_or(0);
    ensure!(set == 0, "TEXCOORD_{set}, not known here");
    Ok(Some(index))
}

pub fn materials(json: &Value, pictures: usize) -> Result<Vec<Material>, String> {
    let used = list(json, "extensionsUsed");
    list(json, "materials")
        .iter()
        .enumerate()
        .map(|(i, m)| Material::read(m, used, pictures).map_err(|e| format!("material {i}: {e}")))
        .collect()
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Pixels {
    /// Row by row from the top, four bytes each.
    Here {
        width: u32,
        height: u32,
        rgba: Vec<u8>,
    },
    /// In a file of its own.
    At(String),
}

/// A texture of the file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Picture {
    pub pixels: Pixels,
    /// Whether it goes on past its edges, sideways and upwards; if not, its
    /// last pixels do.
    pub repeats: [bool; 2],
}

/// What a texture without a sampler has: everything is up to the reader but
/// that it repeats.
static NO_SAMPLER: Value = Value::Null;

/// Section 3.8: every texture with its sampler and its image.
pub fn pictures(json: &Value, bin: &[u8]) -> Result<Vec<Picture>, String> {
    let images = list(json, "images")
        .iter()
        .enumerate()
        .map(|(i, image)| pixels(json, bin, image).map_err(|e| format!("image {i}: {e}")))
        .collect::<Result<Vec<_>, _>>()?;
    let textures = list(json, "textures").iter();
    textures
        .map(|texture| {
            let source = needed(texture, "source")?;
            let pixels = images.get(source).ok_or(format!("image {source}?"))?;
            let sampler = match whole(texture, "sampler")? {
                None => &NO_SAMPLER,
                Some(i) => list(json, "samplers")
                    .get(i)
                    .ok_or(format!("sampler {i} is missing"))?,
            };
            Ok(Picture {
                pixels: pixels.clone(),
                repeats: [repeats(sampler, "wrapS")?, repeats(sampler, "wrapT")?],
            })
        })
        .collect()
}

fn repeats(sampler: &Value, key: &str) -> Result<bool, String> {
    if sampler.is_null() {
        return Ok(true);
    }
    match whole(sampler, key)? {
        None | Some(10497) => Ok(true),
        Some(33071) => Ok(false),
        Some(mode) => Err(format!("{key} {mode}: IFC has no such picture")),
    }
}

/// Section 3.8.3: an image is a file, or a view of the binary data that no
/// vertex uses.
fn pixels(json: &Value, bin: &[u8], image: &Value) -> Result<Pixels, String> {
    if let Some(uri) = image["uri"].as_str() {
        ensure!(image["bufferView"].is_null(), "a uri and a bufferView");
        return Ok(Pixels::At(uri.to_string()));
    }
    let number = needed(image, "bufferView")?;
    let view = list(json, "bufferViews")
        .get(number)
        .ok_or(format!("bufferView {number} is missing"))?;
    ensure!(
        view["target"].is_null() && view["byteStride"].is_null(),
        "a view for vertices"
    );
    ensure!(image["mimeType"] == "image/png", "{}", image["mimeType"]);
    let first = whole(view, "byteOffset")?.unwrap_or(0);
    let bytes = bin.get(first..first + needed(view, "byteLength")?);
    png_pixels(bytes.ok_or("the image ends after the file")?)
}

#[cfg(feature = "gltf-textures")]
fn png_pixels(bytes: &[u8]) -> Result<Pixels, String> {
    let decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    let mut reader = decoder.read_info().map_err(|e| format!("PNG: {e}"))?;
    let size = reader.output_buffer_size().ok_or("PNG: too large")?;
    let mut rgba = vec![0; size];
    let frame = reader
        .next_frame(&mut rgba)
        .map_err(|e| format!("PNG: {e}"))?;
    let kind = (frame.color_type, frame.bit_depth);
    ensure!(
        kind == (png::ColorType::Rgba, png::BitDepth::Eight),
        "PNG of {kind:?}, not known here"
    );
    rgba.truncate(frame.buffer_size());
    Ok(Pixels::Here {
        width: frame.width,
        height: frame.height,
        rgba,
    })
}

#[cfg(not(feature = "gltf-textures"))]
fn png_pixels(_: &[u8]) -> Result<Pixels, String> {
    Err("a picture, but textures are not compiled in".to_string())
}
