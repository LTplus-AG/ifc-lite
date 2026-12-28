// SPDX-License-Identifier: MPL-2.0
//! Unit selection and warning helpers for type-owned
//! quantity copies (`editedQuantityUnit`, `resolveRecordedQuantityUnit`,
//! `quantity-unit-size.ts`, `step-unit-reference.ts`, #15104).

use ifc_lite_core::IfcType;

use super::extract::extract_entity;
use super::jsval::JsVal;
use super::live_members::current_line;
use super::pass::Pass;
use super::type_owned_quantities_base::read_unit_record;
use super::type_owned_quantities_units::{same_unit_size, TypeQuantityEdit};
use super::units::find_value_unit_reference;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum UnitDecision<'a> {
    Kept,
    Removed,
    Dropped,
    Named(&'a str),
}

enum UnitResolution {
    Record(u32),
    ProjectDefault,
    Unwritable,
}

/// `editedQuantityUnit` (`unit-choice.ts`): keep the source unit when the edit
/// repeats its symbol or inherits it on the same kind; clear on `unitRemoved`;
/// drop with a warning on kind change (including `unitFromFile: "unused"`).
pub(super) fn edited_quantity_unit<'a>(
    edit: Option<&'a TypeQuantityEdit>,
    same_kind: bool,
    symbol: Option<&str>,
) -> UnitDecision<'a> {
    if edit.is_some_and(|e| e.unit_removed) {
        return UnitDecision::Removed;
    }
    if edit.is_some_and(|e| e.unit_from_file_unused) {
        return if same_kind { UnitDecision::Removed } else { UnitDecision::Dropped };
    }
    if let Some(named) = edit.and_then(|e| e.unit.as_deref()) {
        if !(same_kind && symbol == Some(named)) {
            return UnitDecision::Named(named);
        }
    }
    if same_kind {
        UnitDecision::Kept
    } else {
        UnitDecision::Dropped
    }
}

fn needed_unit_type(target_type: &str) -> Option<&'static str> {
    match target_type {
        "IFCQUANTITYLENGTH" => Some("LENGTHUNIT"),
        "IFCQUANTITYAREA" => Some("AREAUNIT"),
        "IFCQUANTITYVOLUME" => Some("VOLUMEUNIT"),
        "IFCQUANTITYWEIGHT" => Some("MASSUNIT"),
        "IFCQUANTITYTIME" => Some("TIMEUNIT"),
        _ => None,
    }
}

fn resolve_named_unit(pass: &Pass<'_, '_>, target_type: &str, named: &str, si_scale: Option<f64>) -> UnitResolution {
    if target_type == "IFCQUANTITYCOUNT" {
        return UnitResolution::ProjectDefault;
    }
    let trimmed = named.trim();
    if trimmed.is_empty() {
        return UnitResolution::ProjectDefault;
    }
    let Some(needed) = needed_unit_type(target_type) else {
        return UnitResolution::Unwritable;
    };
    let scale_ok = |uid: u32| -> bool {
        si_scale.is_none_or(|rs| {
            read_unit_record(pass, uid).and_then(|(_, _, s)| s).is_some_and(|actual| same_unit_size(actual, rs))
        })
    };
    if target_type == "IFCQUANTITYLENGTH" {
        if let Some(uid) = find_value_unit_reference(trimmed, pass)
            .filter(|id| pass.will_be_emitted(*id) && !pass.skip.contains(id) && scale_ok(*id))
        {
            return UnitResolution::Record(uid);
        }
    }
    let sym_key = trimmed.replace('\u{03BC}', "\u{00B5}");
    let mut matches = Vec::new();
    for kind in ["IFCSIUNIT", "IFCCONVERSIONBASEDUNIT", "IFCCONVERSIONBASEDUNITWITHOFFSET"] {
        for uid in pass.of_type(kind) {
            if !pass.will_be_emitted(uid) || pass.skip.contains(&uid) || matches.contains(&uid) {
                continue;
            }
            if let Some((unit_type, sym, rec_scale)) = read_unit_record(pass, uid) {
                let fits_scale = si_scale.is_none_or(|rs| rec_scale.is_some_and(|actual| same_unit_size(actual, rs)));
                if unit_type == needed && sym == sym_key && fits_scale {
                    matches.push(uid);
                }
            }
        }
    }
    if matches.len() == 1 {
        UnitResolution::Record(matches[0])
    } else {
        UnitResolution::Unwritable
    }
}

fn describe_owner(pass: &Pass<'_, '_>, host: u32) -> String {
    let ty = pass.type_of(host).map(|t| IfcType::from_str(&t).name().to_string()).unwrap_or_default();
    let name =
        current_line(pass, host).ok().flatten().and_then(|line| extract_entity(&line)).and_then(|(_, _, attrs)| {
            attrs
                .get(ifc_lite_core::slot::IfcRoot::NAME.index())
                .and_then(JsVal::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });
    match (ty.is_empty(), name) {
        (false, Some(n)) => {
            format!("{ty} {} (#{host})", serde_json::to_string(&n).unwrap_or_else(|_| format!("\"{n}\"")))
        }
        (false, None) => format!("{ty} (#{host})"),
        (true, Some(n)) => format!("{} (#{host})", serde_json::to_string(&n).unwrap_or_else(|_| format!("\"{n}\""))),
        (true, None) => format!("(#{host})"),
    }
}

pub(super) fn warn_lost_unit(
    pass: &mut Pass<'_, '_>,
    host: u32,
    set_name: &str,
    qty_name: &str,
    unit_label: Option<&str>,
) {
    let who = describe_owner(pass, host);
    let lead = match unit_label.map(str::trim).filter(|s| !s.is_empty()) {
        Some(label) => {
            let quoted = serde_json::to_string(label).unwrap_or_else(|_| format!("\"{label}\""));
            format!("The unit {quoted} could not be written")
        }
        None => "A unit without a readable name could not be written".to_string(),
    };
    pass.warnings.push(format!(
        "{lead} for {set_name}.{qty_name} of {who}. The value was saved without a unit and will be read in the project's unit."
    ));
}

pub(super) fn warn_dropped_native_unit(
    pass: &mut Pass<'_, '_>,
    host: u32,
    set_name: &str,
    qty_name: &str,
    target_type: &str,
    native_unit: Option<&JsVal>,
) {
    if target_type == "IFCQUANTITYCOUNT" {
        return;
    }
    let label = native_unit
        .and_then(JsVal::as_num)
        .and_then(|n| (n.is_finite() && n.fract() == 0.0 && (1.0..=u32::MAX as f64).contains(&n)).then_some(n as u32))
        .and_then(|uid| read_unit_record(pass, uid).map(|(_, symbol, _)| symbol));
    warn_lost_unit(pass, host, set_name, qty_name, label.as_deref());
}

pub(super) fn unit_token_for(
    pass: &mut Pass<'_, '_>,
    host: u32,
    (set_name, qty_name): (&str, &str),
    target_type: &str,
    named: &str,
    si_scale: Option<f64>,
) -> String {
    match resolve_named_unit(pass, target_type, named, si_scale) {
        UnitResolution::Record(uid) => format!("#{uid}"),
        UnitResolution::ProjectDefault => "$".to_string(),
        UnitResolution::Unwritable => {
            warn_lost_unit(pass, host, set_name, qty_name, Some(named));
            "$".to_string()
        }
    }
}
