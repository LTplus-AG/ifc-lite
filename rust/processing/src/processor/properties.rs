// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{normalize_optional_string, EntityJob};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcType};
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::BTreeMap;

#[derive(Debug, Clone)]
pub(super) struct PropertySetDefinition {
    name: Option<String>,
    property_ids: Vec<u32>,
}

#[derive(Debug, Clone)]
pub(super) struct RelDefinesByPropertiesLink {
    property_set_ids: Vec<u32>,
    related_object_ids: Vec<u32>,
}

fn normalize_ifc_property_name(raw: Option<&str>) -> Option<String> {
    normalize_optional_string(raw)
}

fn is_space_or_zone_type(ifc_type: &IfcType) -> bool {
    matches!(
        ifc_type,
        IfcType::IfcSpace
            | IfcType::IfcSpaceType
            | IfcType::IfcZone
            | IfcType::IfcSpatialZone
            | IfcType::IfcSpatialZoneType
    )
}

pub(super) fn collect_property_set_definition(property_set: &DecodedEntity) -> Option<PropertySetDefinition> {
    let property_ids = property_set
        .get_list(slot::IfcPropertySet::HAS_PROPERTIES.index())
        // Positional fallback of undetermined origin (no bundled schema puts a
        // list at IfcPropertySet attr 2); kept as-is, like the rel fallbacks below.
        .or_else(|| property_set.get_list(2))
        .map(|items| {
            items
                .iter()
                .filter_map(AttributeValue::as_entity_ref)
                .collect::<Vec<u32>>()
        })
        .unwrap_or_default();

    if property_ids.is_empty() {
        return None;
    }

    let name = normalize_optional_string(property_set.get_string(slot::IfcPropertySet::NAME.index()))
        .or_else(|| normalize_optional_string(property_set.get_string(slot::IfcPropertySet::GLOBAL_ID.index())));

    Some(PropertySetDefinition { name, property_ids })
}

pub(super) fn collect_rel_defines_by_properties_link(
    rel_defines: &DecodedEntity,
) -> Option<RelDefinesByPropertiesLink> {
    // RelatingPropertyDefinition's IfcPropertySetDefinitionSet alternative is
    // a grouped SET, written inline as `(#20,#22)`; get_ref only recognises a
    // bare ref and silently dropped the whole relationship for that shape.
    // get_refs accepts both, like TS/WASM and #4773's server fix, plus the
    // typed `IFCPROPERTYSETDEFINITIONSET((…))` (#7681). The `get_refs(3)` /
    // `get_list(2)` fallbacks predate this fix; their origin is undetermined
    // (index 3 isn't RelatingPropertyDefinition in any bundled schema, no
    // fixture exercises them) — preserved conservatively on both branches.
    let property_set_ids = rel_defines
        .get_refs(slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index())
        .or_else(|| rel_defines.get_refs(3))?;
    let related_object_ids = rel_defines
        .get_list(slot::IfcRelDefinesByProperties::RELATED_OBJECTS.index())
        .or_else(|| rel_defines.get_list(2))
        .map(|items| {
            items
                .iter()
                .filter_map(AttributeValue::as_entity_ref)
                .collect::<Vec<u32>>()
        })
        .unwrap_or_default();

    if related_object_ids.is_empty() {
        return None;
    }

    Some(RelDefinesByPropertiesLink {
        property_set_ids,
        related_object_ids,
    })
}

fn attribute_list_to_string(values: &[AttributeValue]) -> Option<String> {
    let tokens = values
        .iter()
        .filter_map(attribute_value_to_string)
        .collect::<Vec<String>>();

    if tokens.is_empty() {
        return None;
    }

    Some(tokens.join("; "))
}

fn attribute_value_to_string(value: &AttributeValue) -> Option<String> {
    match value {
        AttributeValue::Null | AttributeValue::Derived => None,
        AttributeValue::String(text) | AttributeValue::Binary(text) => normalize_optional_string(Some(text)),
        AttributeValue::Enum(text) => normalize_optional_string(Some(text.trim_matches('.'))),
        AttributeValue::Integer(number) => Some(number.to_string()),
        AttributeValue::Float(number) => Some(number.to_string()),
        AttributeValue::EntityRef(id) => Some(format!("#{id}")),
        AttributeValue::Typed { value, .. } => attribute_value_to_string(value),
        AttributeValue::List(values) => attribute_list_to_string(values),
    }
}

pub(super) fn extract_property_name_and_value(
    property_entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<(String, String)> {
    let property_name = normalize_ifc_property_name(property_entity.get_string(slot::IfcProperty::NAME.index()))
        // Positional fallback of undetermined origin: attr 2 is NominalValue,
        // EnumerationValues, UsageName, ... depending on the subtype. Kept as-is.
        .or_else(|| normalize_ifc_property_name(property_entity.get_string(2)))?;
    let property_type = property_entity.ifc_type.name();
    let value = match property_type {
        "IfcPropertySingleValue" => property_entity.get(slot::IfcPropertySingleValue::NOMINAL_VALUE.index()).and_then(attribute_value_to_string),
        "IfcPropertyEnumeratedValue" => property_entity.get(slot::IfcPropertyEnumeratedValue::ENUMERATION_VALUES.index()).and_then(attribute_value_to_string),
        "IfcPropertyListValue" => property_entity.get(slot::IfcPropertyListValue::LIST_VALUES.index()).and_then(attribute_value_to_string),
        // [Name, Description, UpperBoundValue, LowerBoundValue, Unit, SetPointValue (IFC4+)]:
        // lower bound first, the order of the `[lo – hi]` range both twins write.
        "IfcPropertyBoundedValue" => {
            let upper = property_entity.get(slot::IfcPropertyBoundedValue::UPPER_BOUND_VALUE.index()).and_then(attribute_value_to_string);
            let lower = property_entity.get(slot::IfcPropertyBoundedValue::LOWER_BOUND_VALUE.index()).and_then(attribute_value_to_string);
            match (lower, upper) {
                (Some(lo), Some(hi)) => Some(format!("{lo}..{hi}")),
                (lo, hi) => lo.or(hi),
            }
        }
        // [Name, Description, UsageName, PropertyReference]: the referenced
        // object's label (slot 3 in IFC2X3, IFC4 and IFC4X3), as both twins read it.
        "IfcPropertyReferenceValue" => property_entity
            .get(slot::IfcPropertyReferenceValue::PROPERTY_REFERENCE.index())
            .and_then(AttributeValue::as_entity_ref)
            .map(|id| crate::data_model::property_reference_label(decoder, id)),
        _ => None,
    }?;
    let normalized_value = value.trim();
    if normalized_value.is_empty() || normalized_value == "$" {
        return None;
    }
    Some((property_name, normalized_value.to_string()))
}

fn add_space_zone_property(
    attributes: &mut BTreeMap<String, String>,
    property_set_name: Option<&str>,
    property_name: &str,
    property_value: &str,
) {
    if property_name.trim().is_empty() || property_value.trim().is_empty() {
        return;
    }

    attributes
        .entry(property_name.to_string())
        .or_insert_with(|| property_value.to_string());

    if let Some(pset_name) = normalize_optional_string(property_set_name) {
        let scoped_name = format!("{}.{}", pset_name, property_name);
        attributes
            .entry(scoped_name)
            .or_insert_with(|| property_value.to_string());
    }
}

fn build_space_zone_properties_by_entity(
    entity_jobs: &[EntityJob],
    property_values_by_id: &FxHashMap<u32, (String, String)>,
    property_sets_by_id: &FxHashMap<u32, PropertySetDefinition>,
    rel_defines_by_properties: &[RelDefinesByPropertiesLink],
) -> FxHashMap<u32, BTreeMap<String, String>> {
    let mut target_space_zone_ids = FxHashMap::default();
    for job in entity_jobs
        .iter()
        .filter(|job| is_space_or_zone_type(&job.ifc_type))
    {
        target_space_zone_ids.insert(job.id, ());
    }

    if target_space_zone_ids.is_empty() {
        return FxHashMap::default();
    }

    let mut properties_by_entity: FxHashMap<u32, BTreeMap<String, String>> = FxHashMap::default();

    for link in rel_defines_by_properties {
        for property_set_id in &link.property_set_ids {
            let Some(property_set) = property_sets_by_id.get(property_set_id) else {
                continue;
            };

            for related_id in &link.related_object_ids {
                if !target_space_zone_ids.contains_key(related_id) {
                    continue;
                }

                let attributes = properties_by_entity.entry(*related_id).or_default();
                for property_id in &property_set.property_ids {
                    let Some((property_name, property_value)) =
                        property_values_by_id.get(property_id)
                    else {
                        continue;
                    };

                    add_space_zone_property(
                        attributes,
                        property_set.name.as_deref(),
                        property_name,
                        property_value,
                    );
                }
            }
        }
    }

    properties_by_entity
}

pub(super) fn assign_space_zone_properties(
    entity_jobs: &mut [EntityJob],
    property_values_by_id: &FxHashMap<u32, (String, String)>,
    property_sets_by_id: &FxHashMap<u32, PropertySetDefinition>,
    rel_defines_by_properties: &[RelDefinesByPropertiesLink],
) {
    let properties_by_entity = build_space_zone_properties_by_entity(
        entity_jobs,
        property_values_by_id,
        property_sets_by_id,
        rel_defines_by_properties,
    );

    if properties_by_entity.is_empty() {
        return;
    }

    for job in entity_jobs.iter_mut() {
        if let Some(properties) = properties_by_entity.get(&job.id) {
            job.space_zone_properties = Some(properties.clone());
        }
    }
}

/// Demand-driven space/zone property resolution.
///
/// Only IfcSpace/IfcZone/IfcSpatialZone occurrences ever carry
/// `space_zone_properties` (see [`assign_space_zone_properties`]), so rather than
/// eagerly decoding every `IfcPropertySet`, `IfcRelDefinesByProperties` and
/// `IfcProperty*` atom during the single-threaded scan — ~25% of the entities on
/// a property-rich model, and the dominant cold-load cost on parse-bound files —
/// the scan only stashes the `IfcRelDefinesByProperties` spans and defers the
/// rest to here. We then:
///   1. bail entirely when the model has no space/zone job (steel/MEP pays zero);
///   2. decode the rel-defines in scan order, producing the identical link vector
///      the eager path built (target filtering stays inside `assign`);
///   3. decode ONLY the property sets a space/zone actually references — gated to
///      genuine `IfcPropertySet` entities, mirroring the eager scan's exact
///      `keyword_eq(type_name, "IFCPROPERTYSET")` branch so a stray ref to a non-pset entity
///      cannot mint phantom properties — and only the property atoms those sets
///      list, resolving each by id through the completed entity index.
///
/// **Parity — against what.** For STEP-valid input — every entity has a unique
/// express id, which the standard requires — this is byte-identical to this
/// crate's OWN earlier EAGER decode path (the one this function replaced), not
/// to the TypeScript property extractor (`packages/parser/src/columnar-parser.ts`
/// `extractPropertiesOnDemand` + `property-value-parser.ts`) it is a twin of for
/// `IfcSpace`/`IfcZone`. The maps handed to [`assign_space_zone_properties`] are
/// the exact subset the eager path consumed, verified across the full fixture
/// corpus. It is NOT bug-compatible with the eager path on malformed files that
/// reuse an express id: the eager path returned the *first* occurrence (an
/// artifact of the decoder's id-keyed cache short-circuiting the second
/// `decode_at`), whereas `decode_by_id` here resolves through the canonical
/// entity index (last-wins), the same span every other reference in the pipeline
/// — geometry, styles, voids — already resolves to. On a duplicate-id file the
/// old path was internally inconsistent (properties from one span, geometry from
/// another); this makes property resolution consistent with the rest of the
/// pipeline instead.
///
/// **Parity — with the TS extractor.** This module's output
/// (`FxHashMap<u32, BTreeMap<String, String>>`, landing on
/// `MeshData::properties`) is a compact display map, not a typed property
/// store, and covers less ground than the TS extractor: only `IfcSpace` /
/// `IfcSpaceType` / `IfcZone` / `IfcSpatialZone` / `IfcSpatialZoneType`
/// entities, only properties reached through a genuine `IfcPropertySet` (not
/// `IfcElementQuantity` — quantities are a separate extractor), and only
/// `IfcPropertySingleValue` / `IfcPropertyEnumeratedValue` / `IfcPropertyListValue`
/// / `IfcPropertyBoundedValue` / `IfcPropertyReferenceValue` (no
/// `IfcPropertyTableValue`, no `IfcComplexProperty`). `rust/processing/tests/
/// space_zone_property_type_vectors.rs` and `packages/parser/src/
/// space-zone-property.parity.test.ts` now run ONE shared fixture
/// (`rust/processing/tests/fixtures/space_zone_property_type_vectors.json`)
/// through both sides and agree on every value kind they both support. Two
/// differences are pinned there rather than silently possible: every value
/// stringifies here (a boolean/logical loses its declared TYPE, unlike the TS
/// panel's `PropertyValueType`), and a `$`-absent value is a dropped key here
/// vs. a `null`-valued entry on the TS side. As of this writing
/// `MeshData::properties` has no downstream reader — the wasm bridge
/// (`rust/wasm-bindings/src/zero_copy/mesh.rs`) explicitly drops it and tells
/// the viewer to get properties from the TS parser worker instead — so neither
/// difference is currently user-visible; both are worth re-checking before this
/// field grows a real consumer.
pub(super) fn resolve_space_zone_properties_lazy(
    entity_jobs: &mut [EntityJob],
    decoder: &mut EntityDecoder,
    rel_defines_spans: &[(usize, usize)],
) {
    let space_zone_ids: FxHashSet<u32> = entity_jobs
        .iter()
        .filter(|job| is_space_or_zone_type(&job.ifc_type))
        .map(|job| job.id)
        .collect();
    if space_zone_ids.is_empty() {
        return;
    }

    // Decode every IfcRelDefinesByProperties in scan order → identical link
    // vector to the former eager scan (filtering to space/zone targets happens
    // inside `assign_space_zone_properties`).
    let mut rel_defines_by_properties = Vec::with_capacity(rel_defines_spans.len());
    for &(start, end) in rel_defines_spans {
        if let Ok(rel_defines) = decoder.decode_at_uncached(start, end) { // single-pass scan; never looked up by id later
            if let Some(link) = collect_rel_defines_by_properties_link(&rel_defines) {
                rel_defines_by_properties.push(link);
            }
        }
    }

    // Decode only the property sets (and their listed property atoms) that a
    // space/zone references, resolving each by id through the completed index.
    let mut property_sets_by_id: FxHashMap<u32, PropertySetDefinition> = FxHashMap::default();
    let mut property_values_by_id: FxHashMap<u32, (String, String)> = FxHashMap::default();
    for link in &rel_defines_by_properties {
        if !link
            .related_object_ids
            .iter()
            .any(|id| space_zone_ids.contains(id))
        {
            continue;
        }
        for &property_set_id in &link.property_set_ids {
            if property_sets_by_id.contains_key(&property_set_id) {
                continue;
            }
            let Ok(property_set) = decoder.decode_by_id(property_set_id) else {
                continue;
            };
            // Type gate: the eager scan only stashed exact `IFCPROPERTYSET` matches,
            // so a link whose RelatingPropertyDefinition resolves to some other
            // entity (a malformed ref, or an `IfcElementQuantity`) must contribute
            // nothing rather than have `collect_property_set_definition` mine a stray
            // ref-list at attr 4/2 into invented properties.
            if property_set.ifc_type != IfcType::IfcPropertySet {
                continue;
            }
            let Some(definition) = collect_property_set_definition(&property_set) else {
                continue;
            };
            for &property_id in &definition.property_ids {
                if property_values_by_id.contains_key(&property_id) {
                    continue;
                }
                if let Ok(property_entity) = decoder.decode_by_id_lossless(property_id) { // #7678
                    if let Some((name, value)) =
                        extract_property_name_and_value(&property_entity, decoder)
                    {
                        property_values_by_id.insert(property_id, (name, value));
                    }
                }
            }
            property_sets_by_id.insert(property_set_id, definition);
        }
    }

    assign_space_zone_properties(
        entity_jobs,
        &property_values_by_id,
        &property_sets_by_id,
        &rel_defines_by_properties,
    );
}

#[cfg(test)]
#[path = "properties_tests.rs"]
mod tests;
