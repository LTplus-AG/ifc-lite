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
            member: None,
            folding: Folding::Off,
        }
    }

    /// Mesh for `element`: a structural member's items take its rule.
    pub(in crate::program) fn for_element(mut self, element: &'a DecodedEntity) -> Self {
        self.member = element.ifc_type.is_subtype_of(ifc_lite_core::IfcType::IfcStructuralMember).then_some(element);
        self
    }

    /// Fold mapped booleans, for a product bound for the watertight cleanup.
    pub(in crate::program) fn folding(mut self, on: bool) -> Self {
        self.folding = if on { Folding::Items } else { Folding::Off };
        self
    }

    /// Whether the walk's source meshes are the map's alone, so it may read
    /// and publish the map-keyed source cache and instance. A member's walk
    /// may not: its meshes depend on the member. Deliberately coarse: it also
    /// covers maps holding no edge or face, as structural members are few.
    pub(super) fn shares_sources(&self) -> bool {
        self.member.is_none()
    }

    /// The member rule (`GeometryRouter::structural_member_item`) for a plain
    /// item of the walk's member, carried into the innermost source's frame.
    pub(super) fn member_item(&self, item: &ifc_lite_core::DecodedEntity, router: &GeometryRouter)
        -> Option<crate::processors::StructuralMemberItem> {
        let member = router.structural_member_item(item, self.member?)?;
        // Outermost level first: the composed mapping is their product in order.
        let linear = self.levels.iter().filter_map(|level| level.transform.as_ref())
            .fold(nalgebra::Matrix3::identity(), |linear, transform| linear * transform.fixed_view::<3, 3>(0, 0));
        member.through_mapping(&linear)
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

    /// The type product whose map this walk draws, when the caller named it.
    pub(in crate::program) fn type_product(&self) -> Option<&'a DecodedEntity> {
        self.rep_map.as_ref().and_then(TypeMapRoot::product)
    }
}
