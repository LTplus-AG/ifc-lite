// SPDX-License-Identifier: MPL-2.0
//! `IfcApplication` unification, the port of `merged-application.ts`.
//!
//! `IfcApplication` declares `UR1: ApplicationIdentifier` and
//! `UR2: ApplicationFullName, Version`, so a merged file may not write two
//! applications sharing them. Two files exported by the same tool carry the
//! same one. A later model's application equal in identifier, full name and
//! version (raw attribute bytes) to one already written is remapped onto it
//! and withheld; the first one's developer stands for both, and the repeat's
//! developer organization is still written. Applications sharing only some of
//! the three are left alone, and so is a repeat inside one model.

use std::collections::{HashMap, HashSet};

use super::plan::{ModelIndex, ModelPlan};
use ifc_lite_core::parser::StepRecord;
use ifc_lite_core::slot::IfcApplication;

/// Final ids of the applications written so far, by version + full name + identifier.
pub(super) type WrittenApplications = HashMap<String, u32>;

fn application_key(line: &[u8]) -> Option<String> {
    // An unreadable attribute is no basis for calling two records one application.
    let record = StepRecord::parse(line)?;
    let mut key = String::new();
    for slot in [
        IfcApplication::VERSION,
        IfcApplication::APPLICATION_FULL_NAME,
        IfcApplication::APPLICATION_IDENTIFIER,
    ] {
        // Map each raw byte 1:1 to U+0000..=U+00FF so non-UTF-8 inputs (e.g. Latin-1)
        // stay distinct while reusing `HashMap<String, u32>`; the byte count keeps boundaries.
        let attr = record.attr(slot.index())?;
        key.push_str(&attr.len().to_string());
        key.push(':');
        for &byte in attr {
            key.push(char::from(byte));
        }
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
    // This model's first occurrences join `written` only after it, so a repeat inside it is
    // left alone.
    let mut own: Vec<(String, u32)> = Vec::new();
    for &id in &index.order {
        if index.type_of.get(&id).is_none_or(|t| t != "IFCAPPLICATION")
            || !included.contains(&id)
            || plan.skip.contains(&id)
        {
            continue;
        }
        let Some(key) = index.line_bytes(id).and_then(application_key) else { continue };
        if let Some(&first) = written.get(&key) {
            plan.shared_remap.insert(id, first);
            plan.skip.insert(id);
        } else if !own.iter().any(|(k, _)| *k == key) {
            own.push((key, id.saturating_add(offset)));
        }
    }
    for (key, id) in own {
        written.insert(key, id);
    }
}

#[cfg(test)]
#[path = "application_tests.rs"]
mod application_tests;
