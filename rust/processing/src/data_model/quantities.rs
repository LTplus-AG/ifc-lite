// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Quantity set extraction.

use super::refused::RefusedRecords;
use super::jobs::SplitDecoder;
use super::types::{EntityJob, Quantity, QuantitySet};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity};
use rayon::prelude::*;
use std::sync::Arc;

/// Extract all quantity sets (IfcElementQuantity) and their quantities.
pub(super) fn extract_quantities(
    qset_jobs: &[&EntityJob],
    content: &[u8],
    entity_index: &Arc<ifc_lite_core::EntityIndex>,
    refused: &RefusedRecords,
) -> Vec<QuantitySet> {
    // A set id is read once, at its LAST record: the one core's entity index
    // resolves the id to (keep-last, #7682), exactly as `extract_properties`
    // reads property sets. An earlier record with the id is not a set, so it
    // does not add a second row under the same `qset_id`.
    let qset_jobs: Vec<_> = qset_jobs
        .iter()
        .filter(|job| entity_index.get(&job.id).is_some_and(|&(start, _)| start == job.start))
        .collect();
    tracing::debug!(count = qset_jobs.len(), "Extracting quantity sets");

    qset_jobs
        .par_iter()
        .map_init(
            || SplitDecoder::new(content, entity_index).reporting_to(refused),
            |split, job| {
                let local_decoder = split.next_job(job);
                let entity = local_decoder.decode_at(job.start, job.end).ok()?;

                // IfcElementQuantity: [0]=GlobalId, [1]=OwnerHistory, [2]=Name, [3]=Description, [4]=MethodOfMeasurement, [5]=Quantities
                // `Name` is OPTIONAL (inherited from `IfcRoot`): an unnamed set
                // keeps its quantities under `''`, as `quantity.rs` and the
                // browser's `readQuantitySetRecord` do, rather than vanishing.
                let qset_name = entity.get_string(slot::IfcElementQuantity::NAME.index()).unwrap_or_default().to_string();
                let method_of_measurement = entity.get_string(slot::IfcElementQuantity::METHOD_OF_MEASUREMENT.index()).map(|s| s.to_string());
                let has_quantities = entity.get_list(slot::IfcElementQuantity::QUANTITIES.index())?;

                let mut quantities = Vec::new();

                // Extract quantities from Quantities list
                for quant_ref in has_quantities.iter() {
                    if let Some(quant_id) = quant_ref.as_entity_ref() {
                        if let Ok(quant_entity) = local_decoder.decode_by_id(quant_id) {
                            if let Some(quant) = extract_quantity_value(&quant_entity) {
                                quantities.push(quant);
                            }
                        }
                    }
                }

                if quantities.is_empty() {
                    return None;
                }

                Some(QuantitySet {
                    qset_id: job.id,
                    qset_name,
                    method_of_measurement,
                    quantities,
                })
            },
        )
        .flatten()
        .collect()
}

/// Extract a single quantity value from IfcPhysicalQuantity entity.
/// Supports: IfcQuantityLength, IfcQuantityArea, IfcQuantityVolume,
///           IfcQuantityCount, IfcQuantityWeight, IfcQuantityTime,
///           IfcQuantityNumber
fn extract_quantity_value(entity: &DecodedEntity) -> Option<Quantity> {
    // PERF: Use eq_ignore_ascii_case to avoid string allocation per comparison
    let ifc_type = entity.ifc_type.as_str();

    // One vocabulary with the flat exports (EXPORT-DATA-17): all seven kinds.
    let quantity_type =
        super::quantity::QuantityKind::from_keyword(ifc_type)?.lower();

    // All IFC quantity types have:
    // [0]=Name, [1]=Description, [2]=Unit, [3]=*Value, [4]=Formula (optional, IFC4)
    // An unnamed quantity is skipped, as `quantity.rs` and the browser's
    // `if (!qtyName) continue` (`quantity-collect.ts`) skip it.
    let quantity_name = entity
        .get_string(slot::IfcPhysicalQuantity::NAME.index())
        .filter(|name| !name.is_empty())?
        .to_string();

    // Value is at index 3 for all quantity types
    let quantity_value = entity.get_float(super::quantity::QUANTITY_VALUE)?;

    Some(Quantity {
        quantity_name,
        quantity_value,
        quantity_type: quantity_type.to_string(),
        unit_scale: None,
        unit_status: None,
        unit_symbol: None,
        unit_ref: entity.get_ref(slot::IfcPhysicalSimpleQuantity::UNIT.index()),
        invalid_unit_ref: entity
            .get(slot::IfcPhysicalSimpleQuantity::UNIT.index())
            .is_some_and(|unit| !matches!(unit, AttributeValue::Null) && unit.as_entity_ref().is_none()),
    })
}
