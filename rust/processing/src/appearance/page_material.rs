// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::{add, reference, source::Source, AppearancePlan};
use ifc_lite_core::{slot, AttributeValue as A, IfcType};
use slot::IfcSurfaceStyle as StyleSlot;
use slot::IfcSurfaceStyleRendering as RenderSlot;
use slot::IfcSurfaceStyleShading as ShadingSlot;
use serde_json::{json, Value};

// Rendering SELECT slots are scalar: never recursively materialize a hostile
// nested list. Core's typed measure representation is `AttributeValue::Typed`.
fn scalar(value: &A) -> Result<Value, String> {
    match value {
        A::EntityRef(id) => Ok(reference(*id)),
        A::Null => Ok(Value::Null),
        A::Float(n) if n.is_finite() => Ok(json!(n)),
        A::Integer(n) => Ok(json!(n)),
        A::Enum(name) if name.len() <= 64 => Ok(json!(format!(".{name}."))),
        A::Typed { name, value } => {
            if !matches!(&**name, "IFCNORMALISEDRATIOMEASURE" | "IFCSPECULARROUGHNESS" | "IFCSPECULAREXPONENT") {
                return Err("Unsupported rendering SELECT measure".into());
            }
            let number = match &**value { A::Float(n) if n.is_finite() => *n, A::Integer(n) => *n as f64,
                _ => return Err("Invalid rendering measure value".into()) };
            Ok(json!({"typed": {"type": name, "value": number}}))
        }
        _ => Err("Unsupported rendering attribute; original material cannot be preserved".into()),
    }
}

pub(super) fn preserve(plan: &mut AppearancePlan, source: &mut Source<'_>, item: u32, target: u32, inherited_material: bool) -> Result<(), String> {
    let attached = source.styled_items.get(&item).cloned().unwrap_or_default();
    let mut resolved = None;
    for id in attached {
        let styled = source.entity(id)?;
        if let Some((style_id, _)) = crate::prepass::surface_style_from_styled_item(&styled, &mut source.decoder) {
            resolved = Some(style_id); break;
        }
    }
    let Some(original_id) = resolved else {
        if inherited_material { return Err("Page material metadata inherited through a material association is not yet supported".into()); }
        let mut pending = vec![item];
        let mut visited = std::collections::BTreeSet::new();
        while let Some(id) = pending.pop() {
            if !visited.insert(id) { continue; }
            if visited.len() > 4096 { return Err("Page inherited style validation exceeds its work budget".into()); }
            if id != item && source.styled_items.contains_key(&id) {
                return Err("Page material metadata inherited through a representation is not yet supported".into());
            }
            for parent in source.incoming.get(&id).into_iter().flatten() {
                if matches!(source.types.get(parent), Some(IfcType::IfcShapeRepresentation | IfcType::IfcProductDefinitionShape | IfcType::IfcRepresentationMap | IfcType::IfcMappedItem)) {
                    pending.push(*parent);
                }
            }
        }
        return Ok(());
    };
    let original = source.entity(original_id)?;
    if original.get_string(StyleSlot::NAME.index()).is_some_and(|name| name.len() > 4096) {
        return Err("Source material name exceeds 4096-byte budget".into());
    }
    if let Some(name) = original.get_string(StyleSlot::NAME.index()) {
        super::wire_text::validate(name, "Page material name")?;
    }
    let members = original.get_list(StyleSlot::STYLES.index()).ok_or("Missing source surface style elements")?;
    if members.len() > 5 { return Err("Source surface style exceeds five-element schema limit".into()); }
    let mut extras = Vec::new();
    let mut rendering = None;
    for id in members.iter().filter_map(A::as_entity_ref) {
        let element = source.entity(id)?;
        match element.ifc_type {
            IfcType::IfcSurfaceStyleRendering if rendering.is_none() => rendering = Some(element),
            IfcType::IfcSurfaceStyleShading | IfcType::IfcSurfaceStyleWithTextures => {},
            IfcType::IfcSurfaceStyleLighting | IfcType::IfcSurfaceStyleRefraction | IfcType::IfcExternallyDefinedSurfaceStyle => extras.push(reference(id)),
            _ => return Err("Ambiguous source surface style elements cannot be preserved".into()),
        }
    }
    let Some(rendering) = rendering else {
        let target = plan.created.iter_mut().find(|e| e.express_id == target).ok_or("Missing atlas style")?;
        target.attributes[StyleSlot::NAME.index()] = original.get_string(StyleSlot::NAME.index()).map_or(Value::Null, |name| json!(name));
        target.attributes[StyleSlot::SIDE.index()] = scalar(original.get(StyleSlot::SIDE.index()).ok_or("Missing surface side")?)?;
        target.attributes[StyleSlot::STYLES.index()].as_array_mut().ok_or("Invalid atlas style elements")?.extend(extras);
        return Ok(());
    };
    if rendering.attributes.len() != 9 { return Err("Invalid IfcSurfaceStyleRendering attribute count".into()); }
    let target_index = plan.created.iter().position(|e| e.express_id == target).ok_or("Missing atlas style")?;
    let leaves = plan.created[target_index].attributes[StyleSlot::STYLES.index()].as_array().ok_or("Invalid atlas style elements")?.clone();
    let shading_ref = leaves.iter().find(|r| plan.created.iter().any(|e| reference(e.express_id) == **r && e.r#type == "IfcSurfaceStyleShading")).ok_or("Missing atlas shading")?.clone();
    let white = plan.created.iter().find(|e| reference(e.express_id) == shading_ref).ok_or("Missing atlas shading")?.attributes.get(ShadingSlot::SURFACE_COLOUR.index()).ok_or("Missing atlas shading colour")?.clone();
    let mut attributes: Vec<_> = rendering.attributes.iter().map(scalar).collect::<Result<_, _>>()?;
    // Original apparent albedo/alpha are already baked. Preserve the independent
    // rendering fields, avoiding a second diffuse-factor/transparency multiply.
    attributes[RenderSlot::SURFACE_COLOUR.index()] = white; attributes[RenderSlot::TRANSPARENCY.index()] = json!(0.);
    if rendering.get_ref(RenderSlot::DIFFUSE_COLOUR.index()).is_none() { attributes[RenderSlot::DIFFUSE_COLOUR.index()] = Value::Null; }
    let replacement = reference(add(plan, "IfcSurfaceStyleRendering", attributes));
    let mut elements: Vec<_> = leaves.into_iter().map(|v| if v == shading_ref { replacement.clone() } else { v }).collect();
    elements.extend(extras);
    plan.created[target_index].attributes[StyleSlot::NAME.index()] = original.get_string(StyleSlot::NAME.index()).map_or(Value::Null, |name| json!(name));
    plan.created[target_index].attributes[StyleSlot::SIDE.index()] = scalar(original.get(StyleSlot::SIDE.index()).ok_or("Missing surface side")?)?;
    plan.created[target_index].attributes[StyleSlot::STYLES.index()] = json!(elements);
    Ok(())
}
