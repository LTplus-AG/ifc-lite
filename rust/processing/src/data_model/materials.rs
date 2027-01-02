// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Material definition resolution: one `RelatingMaterial` to its layers.
//! The element-keyed table built from them is `material_rows`.

use super::material_usages::UsageTerminals;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

/// One resolved material layer (intermediate, before element fan-out).
pub(super) struct ResolvedLayer {
    pub(super) kind: &'static str,
    pub(super) profile_position: Option<&'static str>,
    pub(super) profile_id: Option<u32>,
    pub(super) profile_name: Option<String>,
    pub(super) profile_type: Option<String>,
    pub(super) member_count: u32,
    pub(super) set_name: Option<String>,
    pub(super) layer_index: u32,
    pub(super) material_name: String,
    pub(super) material_name_present: bool,
    pub(super) material_id: Option<u32>,
    pub(super) member_name: Option<String>,
    pub(super) material_category: Option<String>,
    pub(super) fraction: Option<f64>,
    pub(super) thickness: Option<f64>,
    pub(super) is_ventilated: Option<bool>,
    pub(super) category: Option<String>,
}

/// Resolve an `IfcMaterialLayer`'s referenced `IfcMaterial` name.
fn material_details_of(decoder: &mut EntityDecoder, material_id: u32) -> Option<(String, Option<String>, bool)> {
    let mat = decoder.decode_by_id(material_id).ok()?;
    if !mat.ifc_type.is_subtype_of(IfcType::IfcMaterial) {
        return None;
    }
    // An unnamed IfcMaterial still proves an association and may have a Category.
    let name = mat.get_string(slot::IfcMaterial::NAME.index());
    Some((
        name.unwrap_or("").to_string(),
        mat.get_string(slot::IfcMaterial::CATEGORY.index()).map(str::to_string),
        name.is_some(),
    ))
}

/// Resolve a `RelatingMaterial` into a flat list of layers. Handles
/// `IfcMaterial`, `IfcMaterialLayerSet`, `IfcMaterialLayerSetUsage` (→ set),
/// `IfcMaterialProfileSet`, `IfcMaterialProfileSetUsage` (→ set),
/// lists, constituent sets, direct members and both taper endpoints. `unit_scale` converts
/// layer thickness to metres. Without a scale the layer survives with no thickness.
///
/// Usages are followed iteratively, never by recursion (SERVER-5, #7673), and
/// memoised across associations in `usages` (see [`UsageTerminals`]). This
/// used to recurse into whatever a usage's attribute 0 named, so a usage
/// naming itself, or two usages naming each other, recursed until the stack
/// overflowed: SIGABRT, which takes every in-flight request on the server
/// down with it. Every acyclic input resolves exactly as it did before, and as
/// the TS twin does (`resolveMaterial` in
/// `packages/parser/src/material-definitions.ts`); a cycle resolves to nothing.
pub(super) fn resolve_material(
    decoder: &mut EntityDecoder,
    usages: &UsageTerminals,
    id: u32,
    unit_scale: Option<f64>,
) -> Vec<ResolvedLayer> {
    let Some(definition_id) = usages.terminal(decoder, id, usage_target) else {
        return Vec::new();
    };
    let Ok(entity) = decoder.decode_by_id(definition_id) else {
        return Vec::new();
    };
    let ty = entity.ifc_type.as_str().to_ascii_uppercase();
    resolve_definition(decoder, &entity, &ty, definition_id, unit_scale)
}

/// `Some(attribute 0)` when `entity` is a material usage, `None` otherwise.
/// One arm per usage type (not an `|` pattern): the server/browser type
/// parity gate reads `"IFC..." =>` arms.
pub(super) fn usage_target(entity: &DecodedEntity) -> Option<Option<u32>> {
    match entity.ifc_type.as_str().to_ascii_uppercase().as_str() {
        // ForLayerSet is attribute 0.
        "IFCMATERIALLAYERSETUSAGE" => Some(entity.get_ref(slot::IfcMaterialLayerSetUsage::FOR_LAYER_SET.index())),
        // ForProfileSet is attribute 0.
        "IFCMATERIALPROFILESETUSAGE" => Some(entity.get_ref(slot::IfcMaterialProfileSetUsage::FOR_PROFILE_SET.index())),
        _ => None,
    }
}

/// Where one kind of material set keeps its members and what it reads off
/// each member (SERVER-39): the four set arms differed only in these indices,
/// so they are rows of one table walked by [`resolve_set`]. Attribute indices
/// are the schema's, as the former arms hard-coded them.
struct SetSpec {
    /// The `kind` the rows carry.
    kind: &'static str,
    /// The set's own Name attribute (`None`: the type has no name).
    name: Option<usize>,
    /// The attribute listing the members.
    members: usize,
    /// How a member is read.
    member: MemberSpec,
}

enum MemberSpec {
    /// The member is the `IfcMaterial` itself (`IfcMaterialList`).
    Material,
    /// The member is an entity of `ty` that references its material.
    Entity {
        ty: IfcType,
        material: usize,
        name: usize,
        category: usize,
        /// `IfcMaterialConstituent.Fraction`.
        fraction: Option<usize>,
        /// `IfcMaterialLayer.LayerThickness` (scaled) and `.IsVentilated`.
        layer: Option<(usize, usize)>,
    },
}

/// `IfcMaterialLayerSet`: MaterialLayers(0), LayerSetName(1). `IfcMaterialLayer`:
/// Material(0), LayerThickness(1), IsVentilated(2), Name(3), Description(4),
/// Category(5).
const LAYER_SET: SetSpec = SetSpec {
    kind: "IfcMaterialLayerSet",
    name: Some(1),
    members: 0,
    member: MemberSpec::Entity {
        ty: IfcType::IfcMaterialLayer,
        material: 0,
        name: 3,
        category: 5,
        fraction: None,
        layer: Some((1, 2)),
    },
};
/// `IfcMaterialList`: Materials(0).
const MATERIAL_LIST: SetSpec = SetSpec {
    kind: "IfcMaterialList",
    name: None,
    members: 0,
    member: MemberSpec::Material,
};
/// `IfcMaterialConstituentSet`: Name(0), Description(1), MaterialConstituents(2).
/// `IfcMaterialConstituent`: Name(0), Description(1), Material(2), Fraction(3),
/// Category(4).
const CONSTITUENT_SET: SetSpec = SetSpec {
    kind: "IfcMaterialConstituentSet",
    name: Some(0),
    members: 2,
    member: MemberSpec::Entity {
        ty: IfcType::IfcMaterialConstituent,
        material: 2,
        name: 0,
        category: 4,
        fraction: Some(3),
        layer: None,
    },
};
/// `IfcMaterialProfileSet`: Name(0), Description(1), MaterialProfiles(2).
/// `IfcMaterialProfile`: Name(0), Description(1), Material(2), Profile(3),
/// Priority(4), Category(5).
const PROFILE_SET: SetSpec = SetSpec {
    kind: "IfcMaterialProfileSet",
    name: Some(0),
    members: 2,
    member: MemberSpec::Entity {
        ty: IfcType::IfcMaterialProfile,
        material: 2,
        name: 0,
        category: 5,
        fraction: None,
        layer: None,
    },
};

/// Resolve the members of one material set, per its [`SetSpec`]. A member that
/// is not of the expected type, or whose material does not resolve, is skipped
/// (its index still counts).
fn resolve_set(
    decoder: &mut EntityDecoder,
    set: &DecodedEntity,
    spec: &SetSpec,
    unit_scale: Option<f64>,
) -> Vec<ResolvedLayer> {
    let set_name = spec.name.and_then(|i| set.get_string(i)).map(str::to_string);
    let Some(slots) = set.get_list(spec.members) else { return Vec::new() };
    resolve_members(decoder, spec, unit_scale, set_name, slots.len() as u32,
        slots.iter().map(|v| v.as_entity_ref()))
}

fn resolve_members(
    decoder: &mut EntityDecoder,
    spec: &SetSpec,
    unit_scale: Option<f64>,
    set_name: Option<String>,
    member_count: u32,
    ids: impl Iterator<Item = Option<u32>>,
) -> Vec<ResolvedLayer> {
    ids.enumerate()
        .filter_map(|(i, slot)| {
            let member_id = slot?;
            let layer_index = i as u32;
            match &spec.member {
                MemberSpec::Material => {
                    let (material_name, material_category, material_name_present) =
                        material_details_of(decoder, member_id)?;
                    Some(ResolvedLayer {
                        kind: spec.kind,
                        member_count,
                        set_name: set_name.clone(),
                        layer_index,
                        material_name,
                        material_name_present,
                        profile_position: None,
                        profile_id: None,
                        profile_name: None,
                        profile_type: None,
                        material_id: Some(member_id),
                        member_name: None,
                        material_category,
                        fraction: None,
                        thickness: None,
                        is_ventilated: None,
                        category: None,
                    })
                }
                MemberSpec::Entity { ty, material, name, category, fraction, layer } => {
                    let member = decoder.decode_by_id(member_id).ok()?;
                    if !member.ifc_type.is_subtype_of(ty.clone()) {
                        return None;
                    }
                    let (material_name, material_category, material_name_present) =
                        match member.get_ref(*material) {
                            Some(mid) => material_details_of(decoder, mid)?,
                            None => (String::new(), None, false),
                        };
                    let profile = if *ty == IfcType::IfcMaterialProfile {
                        member.ref_at(slot::IfcMaterialProfile::PROFILE).and_then(|id| {
                            let shape = decoder.decode_by_id(id).ok()?;
                            shape.ifc_type.is_subtype_of(IfcType::IfcProfileDef).then_some((id, shape))
                        })
                    } else { None };
                    Some(ResolvedLayer {
                        kind: spec.kind,
                        member_count,
                        set_name: set_name.clone(),
                        layer_index,
                        material_name,
                        material_name_present,
                        profile_position: None,
                        profile_id: profile.as_ref().map(|(id, _)| *id),
                        profile_name: profile.as_ref().and_then(|(_, shape)| shape.string_at(slot::IfcProfileDef::PROFILE_NAME)).map(str::to_string),
                        profile_type: profile.as_ref().map(|(_, shape)| shape.ifc_type.name().to_owned()),
                        material_id: member.get_ref(*material),
                        member_name: member.get_string(*name).map(str::to_string),
                        material_category,
                        fraction: (*fraction).and_then(|f| member.get_float(f)).filter(|v| (0.0..=1.0).contains(v)),
                        thickness: (*layer)
                            .and_then(|(t, _)| member.get_float(t))
                            .zip(unit_scale).map(|(t, scale)| t * scale),
                        is_ventilated: (*layer).and_then(|(_, v)| member.get_bool(v)),
                        category: member.get_string(*category).map(str::to_string),
                    })
                }
            }
        })
        .collect()
}

/// Each endpoint is a set, never another usage. Keep its own indices and name.
/// A missing endpoint still consumes a slot so the surviving end is incomplete.
fn resolve_taper(decoder: &mut EntityDecoder, usage: &DecodedEntity, scale: Option<f64>) -> Vec<ResolvedLayer> {
    let mut rows = Vec::new();
    let mut count = 0u32;
    for (slot, position) in [(0, "Start"), (3, "End")] {
        let set = usage.get_ref(slot).and_then(|id| decoder.decode_by_id(id).ok())
            .filter(|s| s.ifc_type == IfcType::IfcMaterialProfileSet);
        let mut end = set.map(|s| resolve_set(decoder, &s, &PROFILE_SET, scale)).unwrap_or_default();
        count = count.saturating_add(end.first().map_or(1, |row| row.member_count));
        for row in &mut end {
            row.profile_position = Some(position);
        }
        rows.extend(end);
    }
    for row in &mut rows {
        row.member_count = count;
    }
    rows
}

/// Resolve one material definition that is not a usage. `ty` is `entity`'s
/// upper-cased type name and `id` its express id. Never follows a usage, so it
/// cannot recurse.
fn resolve_definition(
    decoder: &mut EntityDecoder,
    entity: &DecodedEntity,
    ty: &str,
    id: u32,
    unit_scale: Option<f64>,
) -> Vec<ResolvedLayer> {
    let direct = |decoder: &mut EntityDecoder, spec: &SetSpec| {
        resolve_members(decoder, spec, unit_scale, None, 1, std::iter::once(Some(id)))
    };
    match ty {
        "IFCMATERIALLAYER" => direct(decoder, &LAYER_SET),
        "IFCMATERIALLAYERWITHOFFSETS" => direct(decoder, &LAYER_SET),
        "IFCMATERIALPROFILE" => direct(decoder, &PROFILE_SET),
        "IFCMATERIALPROFILEWITHOFFSETS" => direct(decoder, &PROFILE_SET),
        "IFCMATERIALCONSTITUENT" => direct(decoder, &CONSTITUENT_SET),
        "IFCMATERIALPROFILESETUSAGETAPERING" => resolve_taper(decoder, entity, unit_scale),
        "IFCMATERIAL" => {
            vec![ResolvedLayer {
                kind: "IfcMaterial",
                member_count: 1,
                set_name: None,
                layer_index: 0,
                material_name: entity.get_string(slot::IfcMaterial::NAME.index()).unwrap_or("").to_string(),
                material_name_present: entity.get_string(slot::IfcMaterial::NAME.index()).is_some(),
                profile_position: None,
                profile_id: None,
                profile_name: None,
                profile_type: None,
                material_id: Some(id),
                member_name: None,
                material_category: entity.get_string(slot::IfcMaterial::CATEGORY.index()).map(str::to_string),
                fraction: None,
                thickness: None,
                is_ventilated: None,
                category: entity.get_string(slot::IfcMaterial::CATEGORY.index()).map(str::to_string),
            }]
        },
        "IFCMATERIALLAYERSET" => {
            resolve_set(decoder, entity, &LAYER_SET, unit_scale)
        }
        "IFCMATERIALLIST" => {
            resolve_set(decoder, entity, &MATERIAL_LIST, unit_scale)
        }
        "IFCMATERIALCONSTITUENTSET" => {
            resolve_set(decoder, entity, &CONSTITUENT_SET, unit_scale)
        }
        // Profiles carry no layer thickness, so thickness stays `None`.
        "IFCMATERIALPROFILESET" => {
            resolve_set(decoder, entity, &PROFILE_SET, unit_scale)
        }
        _ => Vec::new(),
    }
}
