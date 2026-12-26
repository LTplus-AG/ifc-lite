// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Property set extraction.

use super::property_value::{
    infer_data_type, member_list, number_text, property_reference_label, shared_member_type, resolve_complex_property_value,
    resolve_single_value, spent_listing,
};
use ifc_lite_core::limits::{complex_property_listing_bytes, ComplexPropertyBudget};
use ifc_lite_core::IfcType;
use super::refused::RefusedRecords;
use super::jobs::SplitDecoder;
use super::types::{EntityJob, Property, PropertySet};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder};
use rayon::prelude::*;
use std::collections::HashMap;
use std::sync::Arc;

/// Extract all property sets and their properties.
pub(super) fn extract_properties(
    jobs: &[&EntityJob],
    content: &[u8],
    entity_index: &Arc<ifc_lite_core::EntityIndex>,
    refused: &RefusedRecords,
) -> Vec<PropertySet> {
    // First, collect all PropertySet entities
    // PERF: Use eq_ignore_ascii_case to avoid string allocation per comparison
    // A set id is read once, at its LAST record: the one core's entity index
    // resolves the id to (keep-last, #7682), as the exporter's index and the
    // browser's store pass read it. An earlier record with the id is not a
    // set, so it neither adds a second set nor spends the complex-property
    // budget twice (#7675).
    let pset_jobs: Vec<_> = jobs
        .iter()
        .filter(|job| entity_index.get(&job.id).is_some_and(|&(start, _)| start == job.start))
        .collect();

    tracing::debug!(count = pset_jobs.len(), "Extracting property sets");

    let mut sets: Vec<(PropertySet, Vec<(usize, u32)>)> = pset_jobs
        .par_iter()
        .map_init(
            || SplitDecoder::new(content, entity_index).reporting_to(refused),
            |split, job| {
                let local_decoder = split.next_job(job);
                let entity = local_decoder.decode_at(job.start, job.end).ok()?;

                // IfcPropertySet: [0]=GlobalId, [1]=OwnerHistory, [2]=Name, [3]=Description, [4]=HasProperties
                // `Name` is OPTIONAL per the schema (inherited from `IfcRoot`) —
                // bailing the whole closure with `?` on a null/non-string Name
                // would drop a pset with genuinely resolvable properties before
                // the keep condition below ever runs, breaking the exact parity
                // with the browser/WASM path's `typeof psetAttrs[2] === 'string'
                // ? psetAttrs[2] : ''` (`columnar-parser.ts`), which always
                // normalizes a missing Name to `''` rather than discarding the
                // pset. Mirror that here instead of using `?`.
                let pset_name = entity.get_string(slot::IfcPropertySet::NAME.index()).unwrap_or_default().to_string();
                // `HasProperties` is a mandatory, non-empty SET per the schema, so
                // a `$`/malformed value here means the file itself is invalid —
                // but the browser path still tolerates it (`Array.isArray` check,
                // falling through with an empty `properties`) rather than
                // discarding the pset outright. Match that: treat a missing/
                // malformed list as empty rather than bailing on `?`.
                let has_properties = entity.get_list(slot::IfcPropertySet::HAS_PROPERTIES.index()).unwrap_or(&[]);

                let mut properties = Vec::new();
                let mut complex = Vec::new();

                // Extract properties from HasProperties list
                for prop_ref in has_properties.iter() {
                    if let Some(prop_id) = prop_ref.as_entity_ref() {
                        if let Ok(prop_entity) = local_decoder.decode_by_id(prop_id) {
                            if let Some(prop) = extract_property(&prop_entity, local_decoder) {
                                if prop_entity.ifc_type == IfcType::IfcComplexProperty {
                                    complex.push((properties.len(), prop_id));
                                }
                                properties.push(prop);
                            }
                        }
                    }
                }

                // A PropertySet with a real Name is real evidence the file links
                // this element to it, even when every member failed to resolve
                // (issue #3963): dropping it wholesale is indistinguishable from
                // "this element was never linked to any pset via
                // IfcRelDefinesByProperties" in the first place. Mirrors the
                // browser/WASM path's keep condition (`columnar-parser.ts`:
                // `properties.length > 0 || psetName`) — only an unnamed,
                // fully-unresolved set is dropped.
                if properties.is_empty() && pset_name.is_empty() {
                    return None;
                }

                Some((
                    PropertySet {
                        pset_id: job.id,
                        pset_name,
                        properties,
                    },
                    complex,
                ))
            },
        )
        .flatten()
        .collect();
    resolve_complex_properties(&mut sets, content, entity_index, refused);
    sets.into_iter().map(|(set, _)| set).collect()
}

/// Resolve every `IfcComplexProperty` the parallel pass left empty, in set
/// order, against ONE output budget for the whole model
/// (`complex_property_output_budget`, relative to the input). A per-property
/// budget is not enough, because a set can list the same complex property
/// many times (#7675). The order is file order, the same order the exporter
/// and the browser resolve in, so the property the budget cuts is the same on
/// every run and in every copy. Real models carry few complex properties, so
/// the pass is sequential.
fn resolve_complex_properties(
    sets: &mut [(PropertySet, Vec<(usize, u32)>)],
    content: &[u8],
    entity_index: &Arc<ifc_lite_core::EntityIndex>,
    refused: &RefusedRecords,
) {
    if sets.iter().all(|(_, complex)| complex.is_empty()) {
        return;
    }
    let mut decoder = EntityDecoder::with_arc_index(content, entity_index.clone());
    refused.watch(&mut decoder);
    let mut budget = ComplexPropertyBudget::for_input(content.len());
    // Walked once per complex property id; a repeat listing reuses the value,
    // charged what it keeps (`ComplexPropertyBudget::listing`).
    let mut memo = ComplexMemo::new();
    for (set, complex) in sets.iter_mut() {
        for &(index, prop_id) in complex.iter() {
            resolve_complex_into(&mut set.properties[index], prop_id, &mut decoder, &mut budget, &mut memo);
        }
    }
    refused.collect(&decoder);
    if budget.cuts() > 0 {
        tracing::warn!(
            cuts = budget.cuts(),
            input_bytes = content.len(),
            "IfcComplexProperty values cut by the walk budget (#7675); each cut value ends with its marker"
        );
    }
}

/// A complex property's resolved listing, as the budget memoises it.
pub(super) type ComplexMemo = HashMap<u32, (ComplexListing, usize)>;
type ComplexListing = (String, String, Option<String>, Option<Vec<String>>);

/// Resolve one `IfcComplexProperty` (`prop_id`) into `property` under the
/// model's `budget`. The one step both the server's ordered pass above and
/// `property::PropertyDecoder` take, so a complex value is charged and cut
/// the same way wherever it is read.
pub(super) fn resolve_complex_into(
    property: &mut Property,
    prop_id: u32,
    decoder: &mut EntityDecoder,
    budget: &mut ComplexPropertyBudget,
    memo: &mut ComplexMemo,
) {
    let Ok(entity) = decoder.decode_by_id(prop_id) else { return };
    let (value, kind, data_type, values) = budget.listing(
        memo,
        prop_id,
        |budget| {
            let resolved = resolve_complex_property_value(&entity, decoder, budget);
            let bytes = complex_property_listing_bytes(&resolved.0, resolved.3.as_deref().unwrap_or_default());
            (resolved, bytes)
        },
        spent_listing,
    );
    property.property_value = value;
    property.property_type = kind;
    property.data_type = data_type;
    property.values = values;
}

/// Extract a single property from IfcProperty entity.
///
/// Mirrors the WASM path's `parsePropertyValue`
/// (`packages/parser/src/on-demand-extractors.ts`) so server-parsed properties
/// carry the SAME resolved value + kind + measure tag as the in-browser parse.
/// STEP wraps values as typed tokens (`IFCLABEL('X')`, `IFCBOOLEAN(.T.)`), which
/// the decoder stores as `AttributeValue::Typed { name, value }`; the old
/// code only matched bare `String`/`Float` and emitted `format!("{:?}")` Debug
/// garbage for every text/boolean value — this resolves them properly.
pub(super) fn extract_property(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<Property> {
    // All IfcProperty subtypes carry Name at attribute 0.
    let property_name = entity.get_string(slot::IfcProperty::NAME.index())?.to_string();
    read_property(entity, decoder, property_name)
}

/// The display value of a non-complex member of an `IfcComplexProperty`,
/// read whether or not it has a `Name` (empty when it has no value): the
/// browser's walk and the exporter's read an unnamed member's value and
/// charge it, so this one does too (#7675). It shows as a bare part.
pub(super) fn member_display(entity: &DecodedEntity, decoder: &mut EntityDecoder) -> String {
    read_property(entity, decoder, String::new()).map(|p| p.property_value).unwrap_or_default()
}

fn read_property(entity: &DecodedEntity, decoder: &mut EntityDecoder, property_name: String) -> Option<Property> {
    let ty = entity.ifc_type.as_str().to_uppercase();

    // `values` mirrors the WASM `parsePropertyValue().values` candidate array
    // (issue #1766): IDS facet checks pass when ANY candidate matches. Emitted
    // only when non-empty — the client treats an empty array as absent.
    let mut data_type_mixed = false;
    let (property_value, property_type, data_type, values) = match ty.as_str() {
        // [Name, Description, NominalValue, Unit]
        "IFCPROPERTYSINGLEVALUE" => {
            let (v, k, d) = resolve_single_value(entity.get(slot::IfcPropertySingleValue::NOMINAL_VALUE.index())?);
            (v, k, d, None)
        }

        // [Name, Description, EnumerationValues (list), EnumerationReference]
        // Carries the one type its members share (#5224).
        "IFCPROPERTYENUMERATEDVALUE" => {
            let vals = entity.get(slot::IfcPropertyEnumeratedValue::ENUMERATION_VALUES.index());
            members_value(vals)
        }

        // [Name, Description, ListValues (list), Unit]
        "IFCPROPERTYLISTVALUE" => {
            let vals = entity.get(slot::IfcPropertyListValue::LIST_VALUES.index());
            members_value(vals)
        }

        // [Name, Description, UpperBoundValue, LowerBoundValue, Unit, SetPointValue]
        "IFCPROPERTYBOUNDEDVALUE" => {
            let upper_attr = entity.get(slot::IfcPropertyBoundedValue::UPPER_BOUND_VALUE.index());
            let lower_attr = entity.get(slot::IfcPropertyBoundedValue::LOWER_BOUND_VALUE.index());
            let set_point_attr = entity.get(slot::IfcPropertyBoundedValue::SET_POINT_VALUE.index());
            let upper = upper_attr.and_then(number_text);
            let lower = lower_attr.and_then(number_text);
            let set_point = set_point_attr.and_then(number_text);
            let display_value = set_point.as_ref().or(upper.as_ref()).or(lower.as_ref());
            match display_value {
                None => (String::new(), "null".into(), None, None),
                Some(shown) => {
                    let mut display = shown.clone();
                    if let (Some(lo), Some(hi)) = (&lower, &upper) {
                        // en-dash to match the WASM display exactly.
                        display.push_str(&format!(" [{lo} \u{2013} {hi}]"));
                    }
                    let data_type = infer_data_type(set_point_attr)
                        .or_else(|| infer_data_type(upper_attr))
                        .or_else(|| infer_data_type(lower_attr));
                    // Every defined bound is a candidate, each once, in the
                    // WASM side's order: lower, upper, set point.
                    let mut candidates: Vec<String> = Vec::new();
                    for text in [lower, upper, set_point].into_iter().flatten() {
                        if !candidates.contains(&text) {
                            candidates.push(text);
                        }
                    }
                    let values = if candidates.is_empty() { None } else { Some(candidates) };
                    // The value is a display STRING ("5 [2 – 8]"), so keep kind
                    // `string` — a `real` kind would make the client `Number()`
                    // it to NaN. The Lists cell derives from the value, and the
                    // measure tag still rides on `data_type`.
                    (display, "string".into(), data_type, values)
                }
            }
        }

        // [Name, Description, DefiningValues (list), DefinedValues (list), ...]
        "IFCPROPERTYTABLEVALUE" => {
            // Mirror the WASM gate exactly: BOTH DefiningValues and DefinedValues
            // must be lists (else the whole property resolves to null) — a
            // malformed table with `$` DefinedValues must not fabricate a
            // display/candidates that only the server would match.
            let defining = entity.get(slot::IfcPropertyTableValue::DEFINING_VALUES.index());
            let defined = entity.get(slot::IfcPropertyTableValue::DEFINED_VALUES.index());
            let rows = match defining {
                Some(AttributeValue::List(items)) => items.len(),
                _ => 0,
            };
            let defined_is_list = matches!(defined, Some(AttributeValue::List(_)));
            if rows > 0 && defined_is_list {
                // Candidates are defining THEN defined values, both filtered —
                // matching the WASM table branch's ordering.
                let mut members = member_list(defining).unwrap_or_default();
                members.extend(member_list(defined).unwrap_or_default());
                let values = if members.is_empty() { None } else { Some(members) };
                data_type_mixed = true;
                (format!("Table ({} rows)", rows), "string".into(), None, values)
            } else {
                (String::new(), "null".into(), None, None)
            }
        }

        // [Name, Description, UsageName, PropertyReference]: the reference is
        // slot 3 in IFC2X3, IFC4 and IFC4X3 alike (#5475).
        "IFCPROPERTYREFERENCEVALUE" => match entity.get(slot::IfcPropertyReferenceValue::PROPERTY_REFERENCE.index()).and_then(|v| v.as_entity_ref()) {
            Some(id) => (property_reference_label(decoder, id), "string".into(), None, None),
            None => (String::new(), "null".into(), None, None),
        },

        // [Name, Description, UsageName, HasProperties] — issue #3963. Mirrors
        // `resolveComplexPropertyValue` in
        // packages/parser/src/property-complex-value.ts, which IS the spec:
        // flatten each resolvable nested property into a "Name: value" part,
        // join with ", ", and fall back to the bare UsageName (or nothing)
        // when no nested member resolves. Recurses into further nested
        // IFCCOMPLEXPROPERTY members up to the same depth cap as the TS side.
        //
        // Resolved by `resolve_complex_properties` after the parallel pass, in
        // set order, so the shared output budget cuts the same property on
        // every run (#7675). Until then the value is empty.
        "IFCCOMPLEXPROPERTY" => (String::new(), "null".into(), None, None),

        _ => return None,
    };

    let (unit_ref, invalid_unit_ref) = property_unit_reference(entity, decoder, &ty);

    Some(Property {
        property_name,
        property_value,
        property_type,
        data_type,
        data_type_mixed,
        values,
        unit_scale: None,
        unit_status: None,
        unit_symbol: None,
        unit_ref,
        invalid_unit_ref,
    })
}

fn property_unit_reference(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
    property_type: &str,
) -> (Option<u32>, bool) {
    let value = match property_type {
        "IFCPROPERTYSINGLEVALUE" => entity.attr(slot::IfcPropertySingleValue::UNIT),
        "IFCPROPERTYLISTVALUE" => entity.attr(slot::IfcPropertyListValue::UNIT),
        "IFCPROPERTYBOUNDEDVALUE" => entity.attr(slot::IfcPropertyBoundedValue::UNIT),
        "IFCPROPERTYENUMERATEDVALUE" => {
            let Some(reference) = entity.attr(slot::IfcPropertyEnumeratedValue::ENUMERATION_REFERENCE) else {
                return (None, true);
            };
            if matches!(reference, AttributeValue::Null) {
                return (None, false);
            }
            let Some(enumeration) = reference.as_entity_ref().and_then(|id| decoder.decode_by_id(id).ok())
                .filter(|entity| entity.ifc_type == IfcType::IfcPropertyEnumeration)
            else {
                return (None, true);
            };
            return read_unit_reference(enumeration.attr(slot::IfcPropertyEnumeration::UNIT));
        }
        _ => return (None, false),
    };
    read_unit_reference(value)
}

fn read_unit_reference(value: Option<&AttributeValue>) -> (Option<u32>, bool) {
    match value {
        Some(AttributeValue::Null) => (None, false),
        Some(value) => {
            let reference = value.as_entity_ref();
            (reference, reference.is_none())
        }
        None => (None, true),
    }
}

/// An enumerated / list value: the members joined, or the `null` kind when
/// the join is empty (the slot is absent, empty, holds only nulls, or only
/// empty strings) -- the WASM `values.join(', ') || null`
/// (`property-value-parser.ts`), which keeps its candidates either way. A
/// `string` kind with an empty value would read as a present empty-string
/// property.
fn members_value(vals: Option<&ifc_lite_core::AttributeValue>) -> (String, String, Option<String>, Option<Vec<String>>) {
    let members = member_list(vals);
    let joined = members.as_ref().map(|m| m.join(", ")).unwrap_or_default();
    let kind = if joined.is_empty() { "null" } else { "string" };
    (joined, kind.into(), shared_member_type(vals), members)
}
