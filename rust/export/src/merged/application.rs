// SPDX-License-Identifier: MPL-2.0
//! `IfcApplication` unification, the port of `merged-application.ts`.
//!
//! `IfcApplication` declares `UR1: ApplicationIdentifier` and
//! `UR2: ApplicationFullName, Version`, so a merged file may not write two
//! applications sharing them. Two files exported by the same tool carry the
//! same one. A later model's application equal in identifier, full name and
//! version (raw attribute text) to one already written is remapped onto it and
//! withheld; the first one's developer stands for both, and the repeat's
//! developer organization is still written. Applications sharing only some of
//! the three are left alone, and so is a repeat inside one model.

use std::collections::{HashMap, HashSet};

use super::plan::{ModelIndex, ModelPlan};
use ifc_lite_core::parser::StepRecord;
use ifc_lite_core::slot::IfcApplication;

/// Final ids of the applications written so far, by version + full name + identifier.
pub(super) type WrittenApplications = HashMap<Vec<u8>, u32>;

fn application_key(line: &[u8]) -> Option<Vec<u8>> {
    // An unreadable attribute is no basis for calling two records one application.
    let record = StepRecord::parse(line)?;
    let attributes = [
        record.attr(IfcApplication::VERSION.index())?,
        record.attr(IfcApplication::APPLICATION_FULL_NAME.index())?,
        record.attr(IfcApplication::APPLICATION_IDENTIFIER.index())?,
    ];
    let capacity = attributes.iter().map(|attr| attr.len()).sum::<usize>()
        + 3 * std::mem::size_of::<usize>();
    let mut key = Vec::with_capacity(capacity);
    for attr in attributes {
        // Preserve raw text and attribute boundaries, including non-UTF-8 bytes.
        key.extend_from_slice(&attr.len().to_le_bytes());
        key.extend_from_slice(attr);
    }
    Some(key)
}

/// Plan one model's applications against the ones earlier models wrote. Runs
/// after [`super::plan::build_plan`], so a record it already withheld is no
/// first occurrence, and only a written (`included`) record is a precedent.
pub(super) fn unify_applications(
    index: &ModelIndex,
    included: &HashSet<u32>,
    offset: u32,
    plan: &mut ModelPlan,
    written: &mut WrittenApplications,
) {
    let mut own = WrittenApplications::new();
    for &id in &index.order {
        if index.type_of.get(&id).is_none_or(|t| t != "IFCAPPLICATION")
            || !included.contains(&id)
            || plan.skip.contains(&id)
        {
            continue;
        }
        let Some(key) = index.line_bytes(id).and_then(application_key) else { continue };
        match written.get(&key) {
            Some(&first) => {
                plan.shared_remap.insert(id, first);
                plan.skip.insert(id);
            }
            None => {
                own.entry(key).or_insert(id.saturating_add(offset));
            }
        }
    }
    written.extend(own);
}

#[cfg(test)]
#[path = "application_tests.rs"]
mod application_tests;
