// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use ifc_lite_core::{keyword_eq, slot, AttributeValue as A, DecodedEntity, EntityDecoder, EntityScanner, IfcType};
use ifc_lite_geometry::{representation::Select, ResolvedTextureMap};
use rustc_hash::FxHashMap;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

pub(super) const MAX_VALUES: usize = 8_000_000;
pub(super) const OTHER_UNITS: &str =
    "The product belongs to a project with other units than the file's first project; textures are not supported there";
/// A face-masked evaluated Body: only `textured` receives the appearance while
/// `retained` keeps the source style under the same wrapper (#4404).
#[derive(Clone, Copy)]
pub(super) struct SplitBody {
    pub textured: u32,
    pub retained: u32,
}
pub(super) struct Source<'a> {
    /// This session's model lifecycle. Every canonical pass snapshots its maps
    /// under it; injecting authored entities expires the earlier snapshots.
    pub production_model: crate::element::ProductionModel,
    /// The empty maps of a pass without appearance styles, cached like any other.
    pub empty_styles: super::owned_context::Styles,
    pub context: Option<super::context::Context>,
    pub decoder: EntityDecoder<'a>,
    pub types: BTreeMap<u32, IfcType>,
    pub incoming: BTreeMap<u32, BTreeSet<u32>>,
    pub texture_maps: BTreeMap<u32, Vec<u32>>,
    pub styled_items: BTreeMap<u32, Vec<u32>>,
    pub voided: BTreeSet<u32>,
    pub style_assignments: BTreeSet<u32>,
    /// Private normalization state keyed by product; empty outside conversions.
    pub evaluated_splits: BTreeMap<u32, SplitBody>,
    /// The surface-texture index, built once per session (see
    /// [`Self::texture_index`]).
    texture_index: Option<Arc<FxHashMap<u32, ResolvedTextureMap>>>,
}
impl<'a> Source<'a> {
    /// Authored entities change what the decoder resolves, so every snapshot
    /// taken before them is expired before the next canonical product runs.
    pub(super) fn install_authored_entities(
        &mut self,
        entities: &FxHashMap<u32, Arc<DecodedEntity>>,
    ) {
        self.decoder.inject_shared_cache(entities);
        self.production_model.invalidate_source();
    }

    /// The model's surface-texture index, built on first use and shared by
    /// every later caller of this session. Each build decodes every texture
    /// and counts each refused binary, so building it per planning stage
    /// decoded a shared image up to three times and counted one bad texture
    /// as many (F4-1 follow-up, #7776).
    pub fn texture_index(&mut self, bytes: &[u8]) -> Arc<FxHashMap<u32, ResolvedTextureMap>> {
        let decoder = &mut self.decoder;
        Arc::clone(self.texture_index.get_or_insert_with(|| {
            Arc::new(ifc_lite_geometry::build_texture_index(bytes, decoder))
        }))
    }

    pub fn new(bytes: &'a [u8]) -> Result<Self, String> {
        if bytes.len() > 128 * 1024 * 1024 {
            return Err("Appearance source exceeds 128 MiB budget".into());
        }
        let mut source = Self {
            production_model: crate::element::ProductionModel::new(),
            empty_styles: super::owned_context::Styles::default(),
            context: None,
            decoder: EntityDecoder::new(bytes),
            types: BTreeMap::new(),
            incoming: BTreeMap::new(),
            texture_maps: BTreeMap::new(),
            styled_items: BTreeMap::new(),
            voided: BTreeSet::new(),
            style_assignments: BTreeSet::new(),
            evaluated_splits: BTreeMap::new(),
            texture_index: None,
        };
        let mut scanner = EntityScanner::new(bytes);
        let mut work = 0;
        while let Some((id, name, start, end)) = scanner.next_entity() {
            if source.types.len() >= 200_000 {
                return Err("Appearance entity budget exceeded".into());
            }
            if source.types.contains_key(&id) {
                return Err("Duplicate source express id".into());
            }
            let entity = source
                .decoder
                .decode_at_with_id(id, start, end)
                .map_err(|e| e.to_string())?;
            source.types.insert(id, entity.ifc_type.clone());
            let mut stack: Vec<&A> = entity.attributes.iter().collect();
            while let Some(value) = stack.pop() {
                work += 1;
                if work > MAX_VALUES {
                    return Err("Appearance reference work budget exceeded".into());
                }
                match value {
                    A::EntityRef(target) => {
                        source.incoming.entry(*target).or_default().insert(id);
                    }
                    A::List(values) => stack.extend(values.iter()),
                    A::Typed { value, .. } => stack.push(value),
                    _ => {}
                }
            }
            if keyword_eq(name, "IFCPRESENTATIONSTYLEASSIGNMENT") { source.style_assignments.insert(id); }
            match entity.ifc_type {
                IfcType::IfcIndexedTriangleTextureMap => {
                    if let Some(item) = entity.get_ref(slot::IfcIndexedTriangleTextureMap::MAPPED_TO.index()) {
                        source.texture_maps.entry(item).or_default().push(id);
                    }
                }
                IfcType::IfcStyledItem => {
                    if let Some(item) = entity.get_ref(slot::IfcStyledItem::ITEM.index()) {
                        source.styled_items.entry(item).or_default().push(id);
                    }
                }
                IfcType::IfcRelVoidsElement => {
                    if let Some(product) = entity.get_ref(slot::IfcRelVoidsElement::RELATING_BUILDING_ELEMENT.index()) {
                        source.voided.insert(product);
                    }
                }
                _ => {}
            }
        }
        source.context = Some(super::context::Context::new(bytes, &mut source.decoder));
        Ok(source)
    }
    pub fn entity(&mut self, id: u32) -> Result<DecodedEntity, String> {
        self.decoder.decode_by_id(id).map_err(|e| e.to_string())
    }
    /// Check completeness before using the canonical resolver: the shared
    /// chain walk (visited set, no depth cap) under appearance authoring's
    /// policy, local links only, a 2D `RelativePlacement` accepted.
    pub fn validate_world_placement(&mut self, product: &DecodedEntity) -> Result<(), String> {
        const POLICY: ifc_lite_geometry::placement::ChainPolicy = ifc_lite_geometry::placement::ChainPolicy {
            grid: false,
            linear: false,
            planar_relative: true,
            strict_spatial: false,
        };
        let id = match product.get(slot::IfcProduct::OBJECT_PLACEMENT.index()) {
            None | Some(A::Null) => return Ok(()),
            value => value.and_then(A::as_entity_ref).ok_or("Invalid ObjectPlacement")?,
        };
        let placement = self.entity(id)?;
        ifc_lite_geometry::placement::validate_chain(&placement, &mut self.decoder, &POLICY)
            .map_err(|error| error.to_string())
    }
    pub fn single_parent(&self, id: u32, parent: u32) -> bool {
        self.incoming
            .get(&id)
            .is_some_and(|parents| parents.len() == 1 && parents.contains(&parent))
    }
    fn is_layer(&self, id: &u32) -> bool {
        self.types
            .get(id)
            .is_some_and(|t| t.is_subtype_of(IfcType::IfcPresentationLayerAssignment))
    }
    fn single_geometry_owner(&self, id: u32, parent: u32) -> bool {
        self.incoming.get(&id).is_some_and(|parents| {
            parents.contains(&parent) && parents.iter().all(|id| *id == parent || self.is_layer(id))
        })
    }
    /// Every length here is read in the first project's units, so a product of a
    /// project in other units would get a texture of the wrong size (#14634).
    pub fn check_units(&self, product: u32) -> Result<(), String> {
        match self.context.as_ref().and_then(|context| context.units.as_ref()) {
            Some(units) if units.scales_for(product).is_some() => Err(OTHER_UNITS.into()),
            _ => Ok(()),
        }
    }
    /// Fixed-depth direct product -> PDS -> Body representation -> face set.
    /// Shared/mapped graphs are refused, rather than accidentally editing another owner.
    pub fn product_items(&mut self, product: u32) -> Result<Vec<u32>, String> {
        self.check_units(product)?;
        if self.voided.contains(&product) && !super::evaluated_openings::reference_only(self, product)? {
            return Err("CSG/opening-cut geometry is unsupported".into());
        }
        let entity = self.entity(product)?;
        if !entity.ifc_type.is_subtype_of(IfcType::IfcProduct) {
            return Err("Target is not an IfcProduct".into());
        }
        let pds_id = entity
            .get_ref(slot::IfcProduct::REPRESENTATION.index())
            .ok_or("Product has no direct representation")?;
        let pds = self.entity(pds_id)?;
        if pds.ifc_type != IfcType::IfcProductDefinitionShape
            || !self.single_parent(pds_id, product)
        {
            return Err("Shared or unsupported product representation".into());
        }
        // Colour the body the viewer draws: Body, or Body-FallBack when the
        // mesh path is predicted to use it (`Select::Meshed`).
        let drawn: BTreeSet<u32> = ifc_lite_geometry::representation::product_shape(&entity, &mut self.decoder)
            .ok()
            .flatten()
            .map(|shape| shape.select(&entity, Select::Meshed).map(|rep| rep.id).collect())
            .unwrap_or_default();
        let mut items = BTreeSet::new();
        for rep_id in refs(pds.get(slot::IfcProductDefinitionShape::REPRESENTATIONS.index()))? {
            let rep = self.entity(rep_id)?;
            if rep.ifc_type != IfcType::IfcShapeRepresentation {
                return Err("Unsupported representation".into());
            }
            let identifier = rep.get(slot::IfcShapeRepresentation::REPRESENTATION_IDENTIFIER.index()).and_then(A::as_string).unwrap_or("").trim();
            let body = identifier.eq_ignore_ascii_case("Body") || identifier.eq_ignore_ascii_case("Body-FallBack");
            if !body || !drawn.contains(&rep_id) {
                continue;
            }
            if !self.single_geometry_owner(rep_id, pds_id) {
                return Err("Shared/mapped representation is unsupported".into());
            }
            for item in refs(rep.get(slot::IfcShapeRepresentation::ITEMS.index()))? {
                // IfcTriangulatedIrregularNetwork (a terrain TIN, #5942) is a
                // subtype that only APPENDS `Flags`: Coordinates, Normals,
                // Closed, CoordIndex and PnIndex keep positions 0-4, the only
                // ones mapping and canonical meshing read.
                if !matches!(
                    self.types.get(&item),
                    Some(IfcType::IfcTriangulatedFaceSet | IfcType::IfcTriangulatedIrregularNetwork)
                ) {
                    return Err("Only direct IfcTriangulatedFaceSet bodies are supported".into());
                }
                if let Some(parents) = self.incoming.get(&item) {
                    if parents.iter().any(|p| {
                        *p != rep_id
                            && !self.is_layer(p)
                            && !self
                                .texture_maps
                                .get(&item)
                                .is_some_and(|ids| ids.contains(p))
                            && !self
                                .styled_items
                                .get(&item)
                                .is_some_and(|ids| ids.contains(p))
                    }) {
                        return Err("Face set is shared with another representation".into());
                    }
                }
                if self
                    .styled_items
                    .get(&item)
                    .is_some_and(|ids| ids.len() > 1)
                {
                    return Err("Multiple IfcStyledItem records on one item".into());
                }
                for dependency in self
                    .styled_items
                    .get(&item)
                    .into_iter()
                    .flatten()
                    .chain(self.texture_maps.get(&item).into_iter().flatten())
                {
                    if self
                        .incoming
                        .get(dependency)
                        .is_some_and(|ids| !ids.is_empty())
                    {
                        return Err("Appearance association is referenced by another entity".into());
                    }
                }
                items.insert(item);
            }
        }
        if items.is_empty() {
            return Err("No direct tessellated Body representation".into());
        }
        // A masked conversion textures only its selected face set; the retained
        // face set is a sibling item the appearance pass must leave untouched.
        if let Some(split) = self.evaluated_splits.get(&product) {
            if !items.contains(&split.textured) || !items.contains(&split.retained) {
                return Err("Masked evaluated Body lost one of its face sets".into());
            }
            return Ok(vec![split.textured]);
        }
        Ok(items.into_iter().collect())
    }
}
pub(super) fn refs(value: Option<&A>) -> Result<Vec<u32>, String> {
    value
        .and_then(A::as_list)
        .ok_or("Expected reference list")?
        .iter()
        .map(|v| {
            v.as_entity_ref()
                .ok_or_else(|| "Invalid reference list".into())
        })
        .collect()
}
pub(super) fn numbers<const N: usize>(value: &A) -> Result<[f64; N], String> {
    let list = value.as_list().ok_or("Expected numeric tuple")?;
    if list.len() != N {
        return Err("Invalid tuple length".into());
    }
    let mut out = [0.; N];
    for (target, v) in out.iter_mut().zip(list) {
        *target = v
            .as_float()
            .filter(|n| n.is_finite())
            .ok_or("Non-finite coordinate")?;
    }
    Ok(out)
}

#[cfg(test)]
mod texture_index_tests {
    use super::Source;
    use std::sync::Arc;

    /// A textured model with one bad (not byte-aligned) pixel binary.
    const MODEL: &str = "ISO-10303-21;\nDATA;\n\
        #1=IFCPIXELTEXTURE(.T.,.T.,'MODULATE',$,$,1,1,3,(\"1FF0000\"));\n\
        #2=IFCTEXTUREVERTEXLIST(((0.,0.),(1.,0.),(0.,1.)));\n\
        #5=IFCINDEXEDTRIANGLETEXTUREMAP((#1),#4,#2,((1,2,3)));\n\
        ENDSEC;\nEND-ISO-10303-21;\n";

    /// F4-1 follow-up (#7776): one session builds the texture index once, so a
    /// shared image is decoded once and a bad texture is counted once.
    #[test]
    fn a_session_builds_the_texture_index_once_7776() {
        let mut source = Source::new(MODEL.as_bytes()).unwrap();
        let first = source.texture_index(MODEL.as_bytes());
        let second = source.texture_index(MODEL.as_bytes());
        assert!(Arc::ptr_eq(&first, &second));
    }
}

#[cfg(test)]
#[path = "source_tests.rs"]
mod tests;
