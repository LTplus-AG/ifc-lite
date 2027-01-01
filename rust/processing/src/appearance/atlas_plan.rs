// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::{page_atlas::{self, AtlasInput}, page_raster::Raster, source::Source, *};
use ifc_lite_core::{slot, SchemaVersion};
use ifc_lite_geometry::TextureSource;
use std::collections::{BTreeMap, BTreeSet};
use crate::fingerprint::sha256_hex;

pub(super) trait AtlasSampler {
    fn raster_guards(&self) -> bool { false }
    fn begin_item(&mut self, source: &mut Source<'_>, product: u32, item: &AppearanceItem, points: &[[f64; 3]], triangles: &[[u32; 3]], mesh: &crate::types::mesh::MeshData) -> Result<(), String>;
    fn end_item(&mut self) -> Result<(), String> { Ok(()) }
    fn reserve_pixels(&mut self, pixels: usize) -> Result<(), String>;
    fn sample(&mut self, item: &AppearanceItem, triangle: usize, weights: [f64; 3], interior: bool, background: [f64; 4]) -> Result<[u8; 4], String>;
}
struct ItemShader<'a, S> { item: &'a AppearanceItem, sampler: &'a mut S }
impl<S: AtlasSampler> page_atlas::Shader for ItemShader<'_, S> {
    fn raster_guards(&self) -> bool { self.sampler.raster_guards() }
    fn reserve_pixels(&mut self, pixels: usize) -> Result<(), String> { self.sampler.reserve_pixels(pixels) }
    fn sample(&mut self, triangle: usize, weights: [f64; 3], interior: bool, background: [f64; 4]) -> Result<[u8; 4], String> {
        self.sampler.sample(self.item, triangle, weights, interior, background)
    }
}
pub(super) fn plan_sampled_appearance(bytes: &[u8], spec: &AppearanceRequest, source_images: &[AppearanceSourceRaster], rgba: &[u8], density: f64, sampler: &mut impl AtlasSampler) -> Result<PageAppearancePlan, String> {
    if !density.is_finite() || density <= 0. || density > 16_384.
        || rgba.len() > 128 * 1024 * 1024 || source_images.len() > 10_000 {
        return Err("Atlas raster input or texel density exceeds its budget".into());
    }
    let mut supplied = BTreeMap::new();
    for image in source_images {
        let pixels = Raster::supplied(&image.raster, rgba)?;
        if image.image_uri.is_empty() || image.image_uri.len() > 4096 || supplied.insert(image.image_uri.as_str(), pixels).is_some() {
            return Err("Source rasters need distinct bounded IFC image URIs".into());
        }
    }
    let mut source = Source::new(bytes)?;
    let normalization=if spec.representation_policy==RepresentationPolicy::EvaluatedOccurrence {
        Some(evaluated::prepare(bytes,spec,&mut source)?)
    } else { None };
    let spec=normalization.as_ref().map_or(spec,|n|n.request());
    // plan_with_source has already passed texture_budget::preflight on this source.
    let mut plan = plan_with_source(bytes,spec,&mut source)?;
    let textures = source.texture_index(bytes);
    let mut styles = page_source::appearance(bytes, &mut source);
    if let Some(normalized)=&normalization { normalized.patch_styles(&mut source,&mut styles)?; }
    let scale = source.decoder.length_unit_scale();
    let extra = plan.items.len().checked_mul(4).ok_or("Page entity capacity overflow")?;
    if u64::from(plan.next_available_express_id) + extra as u64 >= u64::from(u32::MAX) {
        return Err("Page entity capacity exceeded".into());
    }
    let corners: usize = plan.items.iter().map(|item| item.tex_coord_index.len() * 3).sum();
    if corners > 500_000 { return Err("Page atlas exceeds 500000 UV corners; choose fewer objects".into()); }
    let mut remaining = page_atlas::MAX_PIXELS;
    let mut output_bytes = 0;
    let mut assets = Vec::new();
    let mut image_uris = BTreeSet::new();
    let mut item_images = Vec::new();
    let mut start = 0;
    while start < plan.items.len() {
        let product = plan.items[start].product_id;
        let count = plan.items[start..].iter().take_while(|item| item.product_id == product).count();
        let original = canonical::produce(&mut source, product, &textures, Some(&styles))?;
        for item in &mut plan.items[start..start + count] {
            let matching: Vec<_> = original.iter().filter(|mesh| mesh.geometry_item_id == Some(item.geometry_item_id)).collect();
            if matching.len() != 1 { return Err("Page source appearance was split or missing; per-face palettes require a split-aware atlas".into()); }
            let mesh = matching[0];
            if mesh.color.iter().any(|v| !v.is_finite()) { return Err("Source albedo is non-finite".into()); }
            if source.incoming.get(&item.geometry_item_id).is_some_and(|ids| ids.iter().any(|id|
                source.types.get(id) == Some(&IfcType::IfcPresentationLayerWithStyle))) {
                return Err("Page appearance does not yet preserve presentation-layer style overrides".into());
            }
            let entity = source.entity(item.geometry_item_id)?;
            let coordinates = source.entity(entity.get_ref(slot::IfcTriangulatedFaceSet::COORDINATES.index()).ok_or("Missing source coordinates")?)?;
            let points = mapping::rows::<3>(coordinates.get(slot::IfcCartesianPointList3D::COORD_LIST.index()))?;
            let triangles = mapping::triangles(entity.get(slot::IfcTriangulatedFaceSet::COORD_INDEX.index()), points.len())?;
            let old = textures.get(&item.geometry_item_id);
            if old.is_none() && mesh.color[3] > 0. && mesh.color[3] < 1. {
                return Err("Page projection cannot yet preserve a translucent untextured surface".into());
            }
            if old.is_some() != mesh.texture.is_some() { return Err("Source texture could not be attached canonically".into()); }
            let old_indices = old.map(|map| map.tex_coord_index.as_deref().unwrap_or(&triangles));
            if old.is_some_and(|map| map.tex_coords.iter().flatten().any(|v| !v.is_finite())) {
                return Err("Source texture coordinates are non-finite".into());
            }
            let old_raster = match old.map(|map| (map.texture_id, &map.texture)) {
                Some((_, TextureSource::Decoded(image))) => Some((Raster::new(image.width, image.height, &image.rgba)?, [image.repeat_s, image.repeat_t])),
                Some((texture_id, TextureSource::Image(image))) => Some((*supplied.get(image.url.as_str())
                    .ok_or_else(|| format!("Missing pixels for source IFC texture #{texture_id}"))?, [image.repeat_s, image.repeat_t])),
                None => None,
            };
            sampler.begin_item(&mut source, product, item, &points, &triangles, mesh)?;
            let atlas = page_atlas::bake(AtlasInput {
                positions: &points, triangles: &triangles,
                old_uv: old.zip(old_indices).map(|(map, indices)| (map.tex_coords.as_slice(), indices)),
                old_raster, color: mesh.color, metres_per_unit: scale,
                density,
            }, &mut remaining, &mut ItemShader { item, sampler })?;
            sampler.end_item()?;
            let png = encode_png(&atlas, 96 * 1024 * 1024 - output_bytes)?;
            let uri = format!("textures/{}.png", sha256_hex(&png));
            if image_uris.insert(uri.clone()) {
                output_bytes += png.len();
                assets.push(AppearanceGeneratedImage { image_uri: uri.clone(), width: atlas.width, height: atlas.height, png });
            }
            item_images.push(AppearanceItemImage { geometry_item_id: item.geometry_item_id, image_uri: uri });
            item.tex_coords = atlas.uv;
            item.tex_coord_index = (0..triangles.len() as u32).map(|i| [i * 3 + 1, i * 3 + 2, i * 3 + 3]).collect();
        }
        canonical::align_source_corners(&mut source, product, &mut plan.items[start..start + count], &textures, spec)?;
        start += count;
    }
    bind_images(&mut plan, &item_images, &mut source, &styles)?;
    let plan=match normalization {
        Some(n)=> {
            let (plan,ids)=n.compose(plan,&source)?;
            for image in &mut item_images {
                if let Some(&id)=ids.get(&image.geometry_item_id) {image.geometry_item_id=id;}
            }
            plan
        },None=>plan
    };
    Ok(PageAppearancePlan { plan, item_images, assets, texels_per_metre: density })
}
#[cfg(any(not(target_arch = "wasm32"), feature = "appearance-png"))]
pub(super) fn encode_png(atlas: &page_atlas::Atlas, limit: usize) -> Result<Vec<u8>, String> {
    struct Bounded { bytes: Vec<u8>, limit: usize }
    impl std::io::Write for Bounded {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            if bytes.len() > self.limit.saturating_sub(self.bytes.len()) {
                return Err(std::io::Error::other("Page PNG output budget exceeded"));
            }
            self.bytes.extend_from_slice(bytes); Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
    }
    let mut output = Bounded { bytes: Vec::new(), limit };
    let mut encoder = png::Encoder::new(&mut output, atlas.width, atlas.height);
    encoder.set_color(png::ColorType::Rgba); encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
    writer.write_image_data(&atlas.rgba).map_err(|e| e.to_string())?;
    writer.finish().map_err(|e| e.to_string())?;
    Ok(output.bytes)
}

#[cfg(all(target_arch = "wasm32", not(feature = "appearance-png")))]
pub(super) fn encode_png(_atlas: &page_atlas::Atlas, _limit: usize) -> Result<Vec<u8>, String> {
    Err("PNG encoding requires the appearance-png feature".into())
}
/// `IfcImageTexture.URLReference` in the record the plan authors. Appearance
/// authoring is IFC4/IFC4X3 only (`plan_with_source`), and both put it at 5
/// (it is 4 in IFC2X3, #13804); the build fails if those two ever differ.
const IMAGE_URL_REFERENCE: usize = {
    let url = slot::IfcImageTexture::URL_REFERENCE;
    match (url.at(SchemaVersion::Ifc4), url.at(SchemaVersion::Ifc4x3)) {
        (Some(ifc4), Some(ifc4x3)) if ifc4.index() == ifc4x3.index() => ifc4.index(),
        _ => panic!("IfcImageTexture.URLReference must sit at one position in IFC4 and IFC4X3"),
    }
};
fn bind_images(plan: &mut AppearancePlan, images: &[AppearanceItemImage], source: &mut Source<'_>, styles: &super::owned_context::Styles) -> Result<(), String> {
    if images.is_empty() { return Ok(()); }
    let master_image = plan.created.iter().find(|e| e.r#type == "IfcImageTexture").ok_or("Missing planned image")?.clone();
    let master_textures = plan.created.iter().find(|e| e.r#type == "IfcSurfaceStyleWithTextures").ok_or("Missing planned textures")?.clone();
    let master_style = plan.created.iter().find(|e| e.r#type == "IfcSurfaceStyle").ok_or("Missing planned style")?.clone();
    for (index, image) in images.iter().enumerate() {
        let mut attributes = master_image.attributes.clone(); attributes[IMAGE_URL_REFERENCE] = json!(image.image_uri);
        let (image_id, style_id) = if index == 0 {
            plan.created.iter_mut().find(|e| e.express_id == master_image.express_id).ok_or("Missing planned image")?.attributes = attributes;
            (master_image.express_id, master_style.express_id)
        } else {
            let image_id = add(plan, "IfcImageTexture", attributes);
            let texture_id = add(plan, "IfcSurfaceStyleWithTextures", vec![json!([reference(image_id)])]);
            let mut attributes = master_style.attributes.clone();
            let list = attributes[slot::IfcSurfaceStyle::STYLES.index()].as_array_mut().ok_or("Invalid style wire values")?;
            for value in list { if *value == reference(master_textures.express_id) { *value = reference(texture_id); } }
            (image_id, add(plan, "IfcSurfaceStyle", attributes))
        };
        let product = plan.items.iter().find(|i| i.geometry_item_id == image.geometry_item_id).ok_or("Missing planned item")?.product_id;
        page_material::preserve(plan, source, image.geometry_item_id, style_id, styles.element_to_material.contains_key(&product))?;
        let item = plan.items.iter().find(|i| i.geometry_item_id == image.geometry_item_id).ok_or("Missing planned item")?;
        let map = plan.created.iter_mut().find(|e| e.r#type == "IfcIndexedTriangleTextureMap" && e.attributes[slot::IfcIndexedTriangleTextureMap::MAPPED_TO.index()] == reference(image.geometry_item_id)).ok_or("Missing planned UV map")?;
        map.attributes[slot::IfcIndexedTriangleTextureMap::MAPS.index()] = json!([reference(image_id)]); map.attributes[slot::IfcIndexedTriangleTextureMap::TEX_COORD_INDEX.index()] = json!(item.tex_coord_index);
        let list_ref = map.attributes[slot::IfcIndexedTriangleTextureMap::TEX_COORDS.index()].clone();
        let list = plan.created.iter_mut().find(|e| reference(e.express_id) == list_ref).ok_or("Missing planned UV list")?;
        list.attributes[slot::IfcTextureVertexList::TEX_COORDS_LIST.index()] = json!(item.tex_coords);
        let old_styled = source.styled_items.get(&image.geometry_item_id).and_then(|ids| ids.first());
        for edit in &mut plan.edits {
            if Some(&edit.express_id) == old_styled && edit.index == slot::IfcStyledItem::STYLES.index() {
                replace_style(&mut edit.value, master_style.express_id, style_id)?;
            }
        }
        for entity in &mut plan.created {
            if entity.r#type == "IfcStyledItem" && entity.attributes[slot::IfcStyledItem::ITEM.index()] == reference(image.geometry_item_id) {
                replace_style(&mut entity.attributes[slot::IfcStyledItem::STYLES.index()], master_style.express_id, style_id)?;
            }
        }
    }
    Ok(())
}
fn replace_style(value: &mut Value, old: u32, new: u32) -> Result<(), String> {
    for v in value.as_array_mut().ok_or("Invalid style list")? { if *v == reference(old) { *v = reference(new); } }
    Ok(())
}

