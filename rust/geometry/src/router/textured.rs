// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The router's surface-texture channel (#961, #1781): texture-aware
//! representation-map tessellation (orphan type geometry) and the textured
//! occurrence sub-mesh entry point. Split from `processing.rs` so the main
//! element pipeline stays within the module-size house rule; the texture
//! index itself is built in `crate::processors::texture`.

use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};
use nalgebra::Matrix4;

use super::frame_parts::{single_frame_source, SourceParts};
use super::GeometryRouter;
use crate::processors::texture::TextureAttachment;
use crate::program::mapping_budget::{LogicalBudget, SourceResult};
use crate::{Error, Mesh, Result, SubMeshCollection};

/// The accounted header admission for one retained UV-carrying part, out of line.
#[cold]
#[inline(never)]
pub(crate) fn admit_textured_part<T>(textured: &mut Vec<T>) -> Result<()> {
    crate::resource::reserve_headers(textured, 1)?.retain();
    Ok(())
}
/// One textured item of a type's map: its own part, UVs and image (#961).
pub(crate) type TexturedPart = (Mesh, Vec<f32>, TextureAttachment);
/// A type map's render parts: textured ones carry their UVs and image.
pub(crate) type TypeParts = Vec<(Mesh, Vec<f32>, Option<TextureAttachment>)>;

impl GeometryRouter {
    /// Texture-aware [`Self::process_element_with_submeshes`] (#1781): a face
    /// set listed in `texture_index` becomes its own textured sub-mesh carrying
    /// per-vertex UVs + the texture attachment. The void path never passes an
    /// index — a CSG cut rebuilds vertices, which would orphan the UVs, so a
    /// voided textured element renders with its style colour instead.
    pub fn process_element_with_submeshes_textured(
        &self,
        element: &DecodedEntity,
        decoder: &mut EntityDecoder,
        texture_index: &rustc_hash::FxHashMap<u32, crate::processors::texture::ResolvedTextureMap>,
    ) -> Result<SubMeshCollection> {
        self.styled_submeshes_textured(element, decoder, texture_index).map(crate::styled_parts::StyledParts::into_collection)
    }

    /// [`Self::process_element_with_submeshes_textured`] with each sub-mesh's
    /// `IfcMappedItem` occurrence chain ([`crate::StyledSubMeshes`], #10698):
    /// the same sub-meshes in the same order.
    pub fn process_element_with_styled_submeshes_textured(
        &self,
        element: &DecodedEntity,
        decoder: &mut EntityDecoder,
        texture_index: &rustc_hash::FxHashMap<u32, crate::processors::texture::ResolvedTextureMap>,
    ) -> Result<crate::StyledSubMeshes> {
        self.styled_submeshes_textured(element, decoder, texture_index).map(crate::StyledSubMeshes::new)
    }

    /// Draws an element as one without openings: where openings are cut, it takes the void
    /// path. If they are switched off or not known, it comes here too (#16101).
    fn styled_submeshes_textured(
        &self,
        element: &DecodedEntity,
        decoder: &mut EntityDecoder,
        texture_index: &rustc_hash::FxHashMap<u32, crate::processors::texture::ResolvedTextureMap>,
    ) -> Result<crate::styled_parts::StyledParts> {
        let textures = if texture_index.is_empty() { None } else { Some(texture_index) };
        self.process_element_with_submeshes_impl(element, decoder, true, textures, super::processing::SourceHygiene::Watertight, true)
    }

    /// Tessellate an `IfcRepresentationMap`'s `MappedRepresentation` and bake
    /// its `MappingOrigin` placement (issue #957).
    ///
    /// Used to render geometry that hangs off an `IfcTypeProduct` (e.g.
    /// `IfcBoilerType`) through its `RepresentationMaps` when no occurrence
    /// instantiates it — the buildingSMART annex-E "tessellated shape with
    /// style" samples ship exactly this shape (geometry on the type, declared
    /// via `IfcRelDeclares`, with no product instance).
    ///
    /// Unlike [`Self::process_mapped_item_cached`], this applies `MappingOrigin`
    /// (`IfcRepresentationMap` attr 0) rather than a `MappingTarget`: there is
    /// no occurrence placement and no `IfcMappedItem` to carry one, so the
    /// MappingOrigin axis placement is the only transform. It is the caller's
    /// responsibility to only invoke this for orphan representation maps so
    /// normally-instanced typed products aren't double-rendered.
    ///
    /// Errors when the map's items cannot share one f64 frame (#6446); use
    /// [`Self::process_representation_map_with_texture`] to keep such a map
    /// at full precision.
    pub fn process_representation_map(
        &self,
        rep_map: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Mesh> {
        let empty = rustc_hash::FxHashMap::default();
        let parts = self.process_representation_map_with_texture(rep_map, decoder, &empty)?;
        let mut mesh = SourceParts::default();
        for (part, _uvs, _texture) in parts {
            mesh.merge(&part);
        }
        single_frame_source("IfcRepresentationMap", rep_map.id, mesh.into_parts()?)
    }

    /// Texture-aware variant of [`Self::process_representation_map`] (issue
    /// #961). Returns one render part per output mesh: each textured
    /// `IfcTriangulatedFaceSet` item becomes its OWN part carrying its UVs +
    /// decoded image (so a representation with several differently-textured
    /// items renders each with the correct image), and all untextured items are
    /// merged into a single part with empty UVs / no texture, except that
    /// untextured items in frames at least 1 km apart stay separate untextured
    /// parts (#6446). The MappingOrigin placement is baked into every part.
    pub fn process_representation_map_with_texture(
        &self,
        rep_map: &DecodedEntity,
        decoder: &mut EntityDecoder,
        texture_index: &rustc_hash::FxHashMap<u32, crate::processors::texture::ResolvedTextureMap>,
    ) -> Result<Vec<(Mesh, Vec<f32>, Option<TextureAttachment>)>> {
        crate::program::GeometryProgram::type_map(rep_map, texture_index).drain_type_parts(self, decoder)
    }

    /// Process a type map with its owning IfcTypeProduct for refusal attribution.
    pub fn process_representation_map_for_product(
        &self, rep_map: &DecodedEntity, product: &DecodedEntity,
        decoder: &mut EntityDecoder,
        texture_index: &rustc_hash::FxHashMap<u32, crate::ResolvedTextureMap>,
    ) -> Result<Vec<(Mesh, Vec<f32>, Option<TextureAttachment>)>> {
        crate::program::GeometryProgram::type_map_for_product(rep_map, texture_index, product)
            .drain_type_parts(self, decoder)
    }

    /// Admit a type's representation map for the type-map walk: its
    /// `MappedRepresentation` and that representation's whole Items list.
    pub(crate) fn admit_type_map(
        &self,
        rep_map: &DecodedEntity,
        decoder: &mut EntityDecoder,
        budget: &mut LogicalBudget,
    ) -> SourceResult<(DecodedEntity, Vec<DecodedEntity>)> {
        let mapped_rep_attr = rep_map
            .get(slot::IfcRepresentationMap::MAPPED_REPRESENTATION.index())
            .ok_or_else(|| {
                Error::geometry("RepresentationMap missing MappedRepresentation".to_string())
            })?;
        let mapped_rep = decoder
            .resolve_ref(mapped_rep_attr)?
            .ok_or_else(|| Error::geometry("Failed to resolve MappedRepresentation".to_string()))?;
        let items_attr = mapped_rep
            .get(slot::IfcRepresentation::ITEMS.index())
            .ok_or_else(|| Error::geometry("Representation missing Items".to_string()))?;
        budget.materialize_items(mapped_rep.id, items_attr.as_list().unwrap_or(&[]))?;
        let items = decoder.resolve_ref_list(items_attr)?;
        Ok((mapped_rep, items))
    }

    /// The map's `MappingOrigin` (IfcAxis2Placement), scaled: the only
    /// placement transform of type geometry. Read after the last item.
    pub(crate) fn type_map_origin(&self, rep_map: &DecodedEntity, decoder: &mut EntityDecoder)
        -> Result<Option<Matrix4<f64>>> {
        Ok(self.mapping_origin_frame(rep_map, decoder)?.map(|mut transform| {
            self.scale_transform(&mut transform);
            transform
        }))
    }

    /// Bake the MappingOrigin into every part of a walked map: textured parts
    /// first, each with its own image, then the untextured frame parts. UVs are
    /// 2D and unaffected. Same sliver hygiene as the other mesh-output
    /// chokepoints; `clean_degenerate` edits only indices, so a part's
    /// parallel per-vertex UV array stays in sync.
    pub(crate) fn finish_type_map(&self, untextured: SourceParts, textured: Vec<TexturedPart>,
        origin: Option<&Matrix4<f64>>) -> Result<TypeParts> {
        let untextured = untextured.into_parts()?;
        let mut out: TypeParts = Vec::new();
        // Retained output: admit its headers before the pushes, as every
        // other accumulator under an account does.
        if crate::resource::is_active() {
            let plain = untextured.iter().filter(|mesh| !mesh.is_empty()).count();
            let parts = textured.len().saturating_add(plain);
            crate::resource::reserve_headers(&mut out, parts)?.retain();
        }
        for (mut mesh, uvs, texture) in textured {
            if let Some(origin) = origin {
                self.transform_mesh_local(&mut mesh, origin);
            }
            mesh.clean_degenerate();
            out.push((mesh, uvs, Some(texture)));
        }
        for mut mesh in untextured.into_iter().filter(|mesh| !mesh.is_empty()) {
            if let Some(origin) = origin {
                self.transform_mesh_local(&mut mesh, origin);
            }
            mesh.clean_degenerate();
            out.push((mesh, Vec::new(), None));
        }
        Ok(out)
    }
}

#[cfg(feature = "retained-runtime")]
impl GeometryRouter {
    /// Whether an orphan map has an item the exact type-map walk can mesh.
    /// This only applies exact's dispatch selection; it never executes geometry.
    /// Invalid or budget-limited sources return `None` and remain candidates so
    /// the retained walk reports their fault: a cycle, nesting past
    /// [`ifc_lite_core::MAX_MAPPED_ITEM_DEPTH`], an unreadable `MappingOrigin`
    /// or `MappingTarget`, and an exhausted mapped-attempt or Items budget,
    /// each of which the exact walk refuses.
    #[doc(hidden)]
    pub fn type_map_has_exact_mesh_items(&self, map_id: u32, decoder: &mut EntityDecoder)
        -> Option<bool> {
        self.map_has_exact_mesh_items(map_id, &mut Vec::new(), &mut LogicalBudget::default(), decoder)
    }

    /// One map of [`Self::type_map_has_exact_mesh_items`], entered below the
    /// maps on `path`. A map shared by two paths is walked on each, as the
    /// exact walk does and pays for; only a map repeated on one path cycles.
    fn map_has_exact_mesh_items(&self, map_id: u32, path: &mut Vec<u32>, budget: &mut LogicalBudget,
        decoder: &mut EntityDecoder) -> Option<bool> {
        if path.contains(&map_id) || path.len() > ifc_lite_core::MAX_MAPPED_ITEM_DEPTH as usize {
            return None;
        }
        budget.commit();
        let map = decoder.decode_by_id(map_id).ok()?;
        self.mapping_origin_frame(&map, decoder).ok()?;
        let (_, items) = self.admit_type_map(&map, decoder, budget).ok()?;
        path.push(map_id);
        for item in items {
            if item.ifc_type == ifc_lite_core::IfcType::IfcMappedItem {
                budget.mapped_attempt().ok()?;
                crate::representation::mapped_transform::mapping_target(&item, decoder).ok()?;
                let source = item.ref_at(slot::IfcMappedItem::MAPPING_SOURCE)?;
                if self.map_has_exact_mesh_items(source, path, budget, decoder)? {
                    return Some(true);
                }
            } else if self.processor_for(&item.ifc_type).is_some() {
                return Some(true);
            }
        }
        path.pop();
        Some(false)
    }
}
