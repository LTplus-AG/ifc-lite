// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{normalize_optional_string, EntityJob};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcType};
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::BTreeMap;

mod links;

#[derive(Debug, Clone)]
struct PropertySetDefinition {
    name: Option<String>,
    property_ids: Vec<u32>,
}

#[derive(Debug, Clone)]
struct RelDefinesByPropertiesLink {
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

fn collect_property_set_definition(property_set: &DecodedEntity) -> Option<PropertySetDefinition> {
    let property_ids = property_set
        .get_list(slot::IfcPropertySet::HAS_PROPERTIES.index())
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

fn collect_rel_defines_by_properties_link(
    rel_defines: &DecodedEntity,
) -> Option<RelDefinesByPropertiesLink> {
    // RelatingPropertyDefinition's IfcPropertySetDefinitionSet alternative is
    // a grouped SET, written inline as `(#20,#22)`; get_ref only recognises a
    // bare ref and silently dropped the whole relationship for that shape.
    // get_refs accepts both, like TS/WASM and #4773's server fix, plus the
    // typed `IFCPROPERTYSETDEFINITIONSET((…))` (#7681).
    let property_set_ids = rel_defines
        .get_refs(slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index())?;
    let related_object_ids = rel_defines
        .get_list(slot::IfcRelDefinesByProperties::RELATED_OBJECTS.index())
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

fn extract_property_name_and_value(
    property_entity: &DecodedEntity,
    decoder: &EntityDecoder,
) -> Option<(String, String)> {
    let property_name = normalize_ifc_property_name(property_entity.get_string(slot::IfcProperty::NAME.index()))?;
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
            .map(|id| crate::data_model::reference_label(id, decoder.decode_by_id_transient(id, false).ok())),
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
    target_space_zone_ids: &FxHashSet<u32>,
    property_values_by_id: &FxHashMap<u32, (String, String)>,
    property_sets_by_id: &FxHashMap<u32, PropertySetDefinition>,
    rel_defines_by_properties: &[RelDefinesByPropertiesLink],
) -> FxHashMap<u32, BTreeMap<String, String>> {
    let mut properties_by_entity: FxHashMap<u32, BTreeMap<String, String>> = FxHashMap::default();

    for link in rel_defines_by_properties {
        for property_set_id in &link.property_set_ids {
            let Some(property_set) = property_sets_by_id.get(property_set_id) else {
                continue;
            };

            for related_id in &link.related_object_ids {
                if !target_space_zone_ids.contains(related_id) {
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

/// `read` once per distinct id, in parallel when there are many.
fn resolve_each<'i, T: Send>(
    ids: impl Iterator<Item = &'i u32>,
    read: impl Fn(u32) -> Option<T> + Sync,
) -> FxHashMap<u32, T> {
    let ids: FxHashSet<u32> = ids.copied().collect();
    let pair = |id: u32| read(id).map(|value| (id, value));
    #[cfg(not(target_arch = "wasm32"))]
    if ids.len() >= 512 && rayon::current_num_threads() > 1 {
        use rayon::prelude::*;
        let mut ids: Vec<u32> = ids.into_iter().collect();
        ids.sort_unstable(); // neighbours in the file: cheaper reads
        return ids.into_par_iter().with_min_len(128).filter_map(pair).collect::<Vec<_>>().into_iter().collect();
    }
    ids.into_iter().filter_map(pair).collect()
}

/// `space_zone_ids` holds the ids of the space/zone jobs in `entity_jobs`.
fn assign_space_zone_properties(
    entity_jobs: &mut [EntityJob],
    space_zone_ids: &FxHashSet<u32>,
    property_values_by_id: &FxHashMap<u32, (String, String)>,
    property_sets_by_id: &FxHashMap<u32, PropertySetDefinition>,
    rel_defines_by_properties: &[RelDefinesByPropertiesLink],
) {
    let mut properties_by_entity = build_space_zone_properties_by_entity(
        space_zone_ids,
        property_values_by_id,
        property_sets_by_id,
        rel_defines_by_properties,
    );

    if properties_by_entity.is_empty() {
        return;
    }

    // One job per id, the rule in a valid file: hand its map over uncopied.
    let one_job_each = entity_jobs.iter().filter(|job| is_space_or_zone_type(&job.ifc_type)).count()
        == space_zone_ids.len();
    // The type check matters on a malformed file that reuses a space's
    // express id for another product: the scan schedules a job per
    // occurrence, and only the space/zone one may carry the map (#14048).
    for job in entity_jobs
        .iter_mut()
        .filter(|job| is_space_or_zone_type(&job.ifc_type))
    {
        let properties = if one_job_each {
            properties_by_entity.remove(&job.id)
        } else {
            properties_by_entity.get(&job.id).cloned()
        };
        if properties.is_some() {
            job.space_zone_properties = properties;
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
///   2. decode, in scan order, the rel-defines whose bytes name a space/zone
///      ([`links::links_to`]) and keep the links that relate one (dropping the
///      rest changes no output);
///   3. decode ONLY the property sets a space/zone actually references — gated to
///      genuine `IfcPropertySet` entities, mirroring the eager scan's exact
///      `keyword_eq(type_name, "IFCPROPERTYSET")` branch so a stray ref to a non-pset entity
///      cannot mint phantom properties — and only the property atoms those sets
///      list, resolving each by id through the completed entity index.
///
/// Every record is read once and kept nowhere: the decoder lives to the end of
/// the pass, and its cache used to hold every set and atom read here. The reads
/// go wide on a large model; each result lands under its own id, or in span
/// order, so the thread count changes nothing.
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
    content: &[u8],
    decoder: &EntityDecoder,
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

    // Span order is preserved, so first-wins keys resolve exactly as they did
    // over the full link vector.
    let rel_defines_by_properties = links::links_to(&space_zone_ids, content, decoder, rel_defines_spans);

    // Decode only the property sets (and their listed property atoms) that a
    // space/zone references, resolving each by id through the completed index.
    let property_sets_by_id = resolve_each(
        rel_defines_by_properties.iter().flat_map(|link| &link.property_set_ids),
        |id| {
            let property_set = decoder.decode_by_id_transient(id, decoder.strict_reals()).ok()?;
            // Type gate: the eager scan only stashed exact `IFCPROPERTYSET` matches,
            // so a link whose RelatingPropertyDefinition resolves to some other
            // entity (a malformed ref, or an `IfcElementQuantity`) must contribute
            // nothing rather than have `collect_property_set_definition` mine a stray
            // list in the HasProperties slot into invented properties.
            (property_set.ifc_type == IfcType::IfcPropertySet)
                .then(|| collect_property_set_definition(&property_set))
                .flatten()
        },
    );
    let property_values_by_id = resolve_each(
        property_sets_by_id.values().flat_map(|definition| &definition.property_ids),
        |id| {
            let property_entity = decoder.decode_by_id_transient(id, false).ok()?; // #7678
            extract_property_name_and_value(&property_entity, decoder)
        },
    );

    assign_space_zone_properties(
        entity_jobs,
        &space_zone_ids,
        &property_values_by_id,
        &property_sets_by_id,
        &rel_defines_by_properties,
    );
}

#[cfg(test)]
#[path = "properties_tests.rs"]
mod tests;
