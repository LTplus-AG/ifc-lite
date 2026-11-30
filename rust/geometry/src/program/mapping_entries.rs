// SPDX-License-Identifier: MPL-2.0
//! Constructors for the common mapping control.
use super::*;
impl<'a> MappingControl<'a> {
    #[cfg(test)]
    pub(in crate::program) fn set_logical_limit(&mut self, limit: u32) {
        self.budget = super::super::mapping_budget::LogicalBudget::with_limit(limit);
    }

    /// Test seam: treat representation `rep`'s Items as already read by this
    /// walk, so its next read pays (#9102).
    #[cfg(test)]
    pub(in crate::program) fn mark_seen(&mut self, rep: u32) {
        self.budget.mark_seen(rep);
    }

    pub(super) fn new(walk: Walk, action: Action<'a>) -> Self {
        Self {
            retained: None,
            walk,
            textures: None,
            rep_map: None,
            allow_instancing: false,
            meshes: StyledParts::new(),
            textured: Vec::new(),
            levels: Vec::new(),
            action,
            budget: super::super::mapping_budget::LogicalBudget::default(),
            logical_stopped: false,
            probe: false,
        }
    }

    pub(in crate::program) fn occurrence(item: Reached<'a>) -> Self {
        Self::new(Walk::Occurrence, Action::Enter(item))
    }

    #[cfg(test)]
    pub(in crate::program) fn shared_source(representation: &'a DecodedEntity, source_id: u32) -> Self {
        Self::new(Walk::Shared, Action::SharedItems(Reached::Root(representation), source_id, None))
    }

    /// One styled representation item, appending to `meshes`. A plain item
    /// is meshed under its own id; a mapped item walks its source.
    pub(in crate::program) fn styled(root: Reached<'a>, meshes: StyledParts, allow_instancing: bool,
        textures: Textures<'a>, offset: (f64, f64, f64)) -> Self {
        let item = root.item();
        let action = if item.ifc_type == ifc_lite_core::IfcType::IfcMappedItem {
            Action::EnterStyled(root)
        } else if textures.is_some_and(|index| index.contains_key(&item.id)) {
            Action::Texture(root)
        } else {
            Action::Child(root, ChildControl::Cache(CacheControl::new(offset)))
        };
        Self { textures, allow_instancing, meshes, ..Self::new(Walk::Styled, action) }
    }

    pub(in crate::program) fn type_map(rep_map: &'a DecodedEntity, textures: &'a FxHashMap<u32, ResolvedTextureMap>) -> Self {
        Self { textures: Some(textures), rep_map: Some(TypeMapRoot::Borrowed(rep_map)), ..Self::new(Walk::TypeMap, Action::EnterTypeMap) }
    }

}

impl<'a> MappingControl<'a> {
    pub(in crate::program) fn type_map_probe(rep_map: &'a DecodedEntity) -> Self {
        Self { probe: true, rep_map: Some(TypeMapRoot::Borrowed(rep_map)),
            ..Self::new(Walk::TypeMap, Action::EnterTypeMap) }
    }

    pub(in crate::program) fn type_map_for_product(rep_map: &'a DecodedEntity,
        textures: &'a FxHashMap<u32, ResolvedTextureMap>, product: &'a DecodedEntity) -> Self {
        Self { rep_map: Some(TypeMapRoot::Product { map: rep_map, product }),
            ..Self::type_map(rep_map, textures) }
    }
}
