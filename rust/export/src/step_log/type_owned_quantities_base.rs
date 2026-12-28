// SPDX-License-Identifier: MPL-2.0
//! Read source definitions and units for type-owned quantity sets
//! (`type-own-quantity-source.ts`, `projectTypeQuantityEdits`, #15104).

use std::collections::{HashMap, HashSet};

use ifc_lite_core::project_units::symbols::{conversion_unit_symbol, si_unit_symbol_and_scale};
use ifc_lite_core::{slot, IfcType};

use super::base::{quantity_type_of, refs, QSet, Quantity};
use super::extract::{extract_entity, is_unrepresentable_numeric};
use super::jsval::JsVal;
use super::live_members::current_line;
use super::pass::Pass;
use super::type_owned_quantities_units::{expected_unit_type, native_quantity};
use super::type_quantity_projection::type_set_line;
use super::values::Unwritable;

const MAX_TYPE_DEFINITIONS: usize = 256;
pub(super) const MAX_TYPE_QUANTITY_REFS: usize = 4096;
const MAX_TYPE_READS: usize = 8192;
pub(super) const RELATED_REFUSAL: &str = "Relationship-attached Type quantity edits are unsupported";

/// Explicit `Unit` metadata read from a source `IfcPhysicalSimpleQuantity`.
#[derive(Debug, Clone, Default, PartialEq)]
pub(super) struct BaseUnitInfo {
    /// Readable display symbol (e.g. `"mm"`, `"cm²"`), if the unit ref resolved.
    pub(super) symbol: Option<String>,
    /// SI factor of the resolved unit, when computable.
    pub(super) si_scale: Option<f64>,
    /// True when slot 2 is present in the native record but could not be read.
    pub(super) unresolved: bool,
}

pub(super) struct OwnedQSet {
    pub(super) id: u32,
    pub(super) guid: String,
    pub(super) qset: QSet,
    pub(super) base_units: HashMap<String, BaseUnitInfo>,
}

fn measure_value(val: Option<&JsVal>) -> Option<f64> {
    let n = match val? {
        JsVal::Num(n) => *n,
        JsVal::Arr(items) if items.len() == 2 => items[1].as_num()?,
        _ => return None,
    };
    (n.is_finite() && n > 0.0).then_some(n)
}

fn live_unit_si_scale(pass: &Pass<'_, '_>, start: u32) -> Option<f64> {
    const MAX_DEPTH: usize = 16;
    let (mut factor, mut current, mut seen) = (1.0_f64, start, Vec::with_capacity(MAX_DEPTH));
    while seen.len() < MAX_DEPTH {
        if seen.contains(&current) || pass.is_deleted(current) {
            return None;
        }
        seen.push(current);
        let (_, ty, attrs) = extract_entity(&current_line(pass, current).ok()??)?;
        match ty.as_str() {
            "IFCSIUNIT" => {
                let name = attrs.get(slot::IfcSIUnit::NAME.index()).and_then(JsVal::as_str)?;
                let prefix = attrs.get(slot::IfcSIUnit::PREFIX.index()).and_then(JsVal::as_str);
                let scale = factor * si_unit_symbol_and_scale(name, prefix)?.1;
                return (scale.is_finite() && scale > 0.0).then_some(scale);
            }
            "IFCCONVERSIONBASEDUNIT" | "IFCCONVERSIONBASEDUNITWITHOFFSET" => {
                let mwu_id = *refs(attrs.get(slot::IfcConversionBasedUnit::CONVERSION_FACTOR.index())).first()?;
                if pass.is_deleted(mwu_id) {
                    return None;
                }
                let (_, mwu_ty, mwu_attrs) = extract_entity(&current_line(pass, mwu_id).ok()??)?;
                if mwu_ty != "IFCMEASUREWITHUNIT" {
                    return None;
                }
                factor *= measure_value(mwu_attrs.get(slot::IfcMeasureWithUnit::VALUE_COMPONENT.index()))?;
                if !factor.is_finite() || factor <= 0.0 {
                    return None;
                }
                current = *refs(mwu_attrs.get(slot::IfcMeasureWithUnit::UNIT_COMPONENT.index())).first()?;
            }
            _ => return None,
        }
    }
    None
}

/// Read `(UnitType, display_symbol, si_scale)` from a live `IfcNamedUnit` record.
pub(super) fn read_unit_record(pass: &Pass<'_, '_>, unit_id: u32) -> Option<(String, String, Option<f64>)> {
    if pass.is_deleted(unit_id) {
        return None;
    }
    let (_, ty, attrs) = extract_entity(&current_line(pass, unit_id).ok()??)?;
    let unit_type = attrs
        .get(slot::IfcNamedUnit::UNIT_TYPE.index())
        .and_then(JsVal::as_str)
        .map(|s| s.trim_matches('.').to_ascii_uppercase())?;
    let (symbol, si_scale) = match ty.as_str() {
        "IFCSIUNIT" => {
            let name = attrs.get(slot::IfcSIUnit::NAME.index()).and_then(JsVal::as_str)?;
            let prefix = attrs.get(slot::IfcSIUnit::PREFIX.index()).and_then(JsVal::as_str);
            let (sym, scale) = si_unit_symbol_and_scale(name, prefix)?;
            (sym, Some(scale))
        }
        "IFCCONVERSIONBASEDUNIT" | "IFCCONVERSIONBASEDUNITWITHOFFSET" => {
            let sym =
                conversion_unit_symbol(attrs.get(slot::IfcConversionBasedUnit::NAME.index()).and_then(JsVal::as_str)?);
            if sym.is_empty() {
                return None;
            }
            (sym, live_unit_si_scale(pass, unit_id))
        }
        _ => return None,
    };
    Some((unit_type, symbol, si_scale))
}

fn base_unit_of(pass: &Pass<'_, '_>, qty_ty: u8, slot_val: Option<&JsVal>) -> BaseUnitInfo {
    match slot_val {
        None | Some(JsVal::Null) => BaseUnitInfo::default(),
        Some(JsVal::Num(n)) if n.is_finite() && n.fract() == 0.0 && (1.0..=u32::MAX as f64).contains(n) => {
            let expected = expected_unit_type(qty_ty);
            match read_unit_record(pass, *n as u32) {
                Some((unit_type, sym, Some(scale)))
                    if scale.is_finite() && scale > 0.0 && expected.is_none_or(|e| unit_type == e) =>
                {
                    BaseUnitInfo { symbol: Some(sym), si_scale: Some(scale), unresolved: false }
                }
                _ => BaseUnitInfo { symbol: None, si_scale: None, unresolved: true },
            }
        }
        Some(_) => BaseUnitInfo { symbol: None, si_scale: None, unresolved: true },
    }
}

fn live_record(pass: &Pass<'_, '_>, id: u32, reads: &mut usize) -> Result<(String, Vec<JsVal>), Unwritable> {
    *reads += 1;
    if *reads > MAX_TYPE_READS {
        return Err(Unwritable("Current type quantity entity reads exceed the limit".into()));
    }
    if pass.is_deleted(id) {
        return Err(Unwritable(format!("Current type quantity dependency #{id} is unavailable")));
    }
    let line = current_line(pass, id)?
        .ok_or_else(|| Unwritable(format!("Current type quantity dependency #{id} is unavailable")))?;
    let (_, ty, attrs) = extract_entity(&line)
        .ok_or_else(|| Unwritable(format!("Current type quantity dependency #{id} is unavailable")))?;
    Ok((ty, attrs))
}

pub(super) fn strict_ref_list(val: Option<&JsVal>, max: usize, error: &str) -> Result<Vec<u32>, Unwritable> {
    let Some(JsVal::Arr(items)) = val else {
        return Err(Unwritable(error.into()));
    };
    if items.is_empty() || items.len() > max {
        return Err(Unwritable(error.into()));
    }
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let Some(n) = item.as_num() else {
            return Err(Unwritable(error.into()));
        };
        if !n.is_finite() || n.fract() != 0.0 || !(1.0..=u32::MAX as f64).contains(&n) {
            return Err(Unwritable(error.into()));
        }
        out.push(n as u32);
    }
    Ok(out)
}

pub(super) fn read_own_type_qsets(pass: &Pass<'_, '_>, own_ids: &[u32]) -> Result<Vec<OwnedQSet>, Unwritable> {
    if own_ids.len() > MAX_TYPE_DEFINITIONS {
        return Err(Unwritable("Current type quantity references are unreadable or exceed the limit".into()));
    }
    let mut reads = 0usize;
    let mut ref_count = 0usize;
    let mut out = Vec::new();
    for &id in own_ids {
        let (ty, attrs) = live_record(pass, id, &mut reads)?;
        if ty != "IFCELEMENTQUANTITY" {
            if IfcType::from_str(&ty).is_subtype_of(IfcType::IfcPropertySetDefinition) {
                continue;
            }
            return Err(Unwritable("Current type definition is not an IfcPropertySetDefinition".into()));
        }
        let members = strict_ref_list(
            attrs.get(slot::IfcElementQuantity::QUANTITIES.index()),
            MAX_TYPE_QUANTITY_REFS.saturating_sub(ref_count),
            "Current type quantity references are unreadable or exceed the limit",
        )?;
        ref_count += members.len();
        let mut quantities = Vec::new();
        let mut base_units: HashMap<String, BaseUnitInfo> = HashMap::new();
        let mut only_complex = true;
        for mid in members {
            let (mty, mattrs) = live_record(pass, mid, &mut reads)?;
            let ifc_ty = IfcType::from_str(&mty);
            if !ifc_ty.is_subtype_of(IfcType::IfcPhysicalQuantity) {
                return Err(Unwritable("Current type physical quantity is unavailable".into()));
            }
            if mty != "IFCPHYSICALCOMPLEXQUANTITY" {
                only_complex = false;
            }
            if ifc_ty.is_subtype_of(IfcType::IfcPhysicalSimpleQuantity) {
                let Some(val) = mattrs
                    .get(super::base::quantity_value_slot(&mty))
                    .and_then(JsVal::as_num)
                    .filter(|v| v.is_finite())
                else {
                    return Err(Unwritable("Current type quantity measure is unreadable".into()));
                };
                if let Some(qname) = mattrs.first().and_then(JsVal::as_str).filter(|n| !n.is_empty()) {
                    let qty_ty = quantity_type_of(&mty);
                    base_units.entry(qname.to_string()).or_insert_with(|| {
                        base_unit_of(pass, qty_ty, mattrs.get(slot::IfcPhysicalSimpleQuantity::UNIT.index()))
                    });
                    quantities.push(native_quantity(qname, qty_ty, val));
                }
            }
        }
        let guid = attrs.first().and_then(JsVal::as_str).unwrap_or("").to_string();
        let name = attrs.get(slot::IfcElementQuantity::NAME.index()).and_then(JsVal::as_str).unwrap_or("").to_string();
        if !quantities.is_empty() || (only_complex && !name.is_empty()) {
            out.push(OwnedQSet { id, guid, qset: QSet { name, source: Some(id), quantities }, base_units });
        }
    }
    Ok(out)
}

fn is_unit_entity(ty: &str) -> bool {
    let ifc = IfcType::from_str(ty);
    ifc.is_subtype_of(IfcType::IfcNamedUnit)
        || ifc.is_subtype_of(IfcType::IfcDerivedUnit)
        || ifc.is_subtype_of(IfcType::IfcDerivedUnitElement)
        || ifc.is_subtype_of(IfcType::IfcMeasureWithUnit)
        || ifc.is_subtype_of(IfcType::IfcDimensionalExponents)
}

fn has_native_unit_edits(pass: &Pass<'_, '_>) -> bool {
    let ids = pass
        .overlay
        .attributes
        .keys()
        .chain(pass.overlay.positional.keys())
        .chain(pass.overlay.retypes.keys())
        .chain(pass.overlay.tombstones.iter());
    ids.copied().any(|id| {
        pass.type_of(id).as_deref().is_some_and(is_unit_entity)
            || pass.src.type_of(id).as_deref().is_some_and(is_unit_entity)
    })
}

type SourceQSet = (String, String, Vec<Quantity>, HashMap<String, BaseUnitInfo>, bool);

fn read_source_qset(pass: &Pass<'_, '_>, id: u32) -> Option<SourceQSet> {
    let (ty, attrs) = pass.src.entity(id)?;
    if ty != "IFCELEMENTQUANTITY" {
        return None;
    }
    let guid = attrs.first().and_then(JsVal::as_str).unwrap_or("").to_string();
    let name = attrs.get(slot::IfcElementQuantity::NAME.index()).and_then(JsVal::as_str).unwrap_or("").to_string();
    let items = attrs.get(slot::IfcElementQuantity::QUANTITIES.index())?.as_arr()?;
    let mut quantities = Vec::new();
    let mut base_units: HashMap<String, BaseUnitInfo> = HashMap::new();
    let mut has_unit = false;
    for item in items {
        let Some(mid) = item.as_num().map(|n| n as u32) else { continue };
        let Some((mty, mattrs)) = pass.src.entity(mid) else { continue };
        if mty == "IFCPHYSICALCOMPLEXQUANTITY" {
            continue;
        }
        let Some(qname) = mattrs.first().and_then(JsVal::as_str).filter(|n| !n.is_empty()) else { continue };
        let raw = mattrs.get(super::base::quantity_value_slot(&mty));
        if raw.is_some_and(is_unrepresentable_numeric) {
            continue;
        }
        let val = raw.and_then(JsVal::as_num).unwrap_or(0.0);
        if mattrs.get(slot::IfcPhysicalSimpleQuantity::UNIT.index()).and_then(JsVal::as_num).is_some() {
            has_unit = true;
        }
        let qty_ty = quantity_type_of(&mty);
        base_units
            .entry(qname.to_string())
            .or_insert_with(|| base_unit_of(pass, qty_ty, mattrs.get(slot::IfcPhysicalSimpleQuantity::UNIT.index())));
        quantities.push(native_quantity(qname, qty_ty, val));
    }
    (!quantities.is_empty()).then_some((guid, name, quantities, base_units, has_unit))
}

pub(super) fn related_type_qsets(
    pass: &mut Pass<'_, '_>,
    entity: u32,
    qset_names: &HashSet<&str>,
    own_ids: &[u32],
    own_base: &[OwnedQSet],
    rels: &[(u32, u32)],
) -> Result<Vec<OwnedQSet>, Unwritable> {
    let mut related = Vec::new();
    for &(rel_id, set_id) in rels {
        if own_ids.contains(&set_id) {
            continue;
        }
        let current_qset = pass.type_of(set_id).as_deref() == Some("IFCELEMENTQUANTITY");
        if !current_qset && pass.src.type_of(set_id).as_deref() != Some("IFCELEMENTQUANTITY") {
            continue;
        }
        let line = type_set_line(pass, set_id)?;
        let (_, _, attrs) = extract_entity(&line)
            .ok_or_else(|| Unwritable(format!("Type quantity source #{set_id} cannot be decoded")))?;
        let Some(name) = attrs.get(slot::IfcElementQuantity::NAME.index()).and_then(JsVal::as_str) else { continue };
        if !qset_names.contains(name) {
            continue;
        }
        let active_edit = pass.overlay.deleted_qsets.contains(&(entity, name.to_string()))
            || pass.overlay.quants.keys().any(|(e, s, _)| *e == entity && s == name);
        if !active_edit {
            continue;
        }
        let Some((src_guid, src_name, src_quants, src_units, has_unit)) = read_source_qset(pass, set_id) else {
            return Err(Unwritable(RELATED_REFUSAL.into()));
        };
        let members = attrs.get(slot::IfcElementQuantity::QUANTITIES.index()).and_then(JsVal::as_arr);
        let invalid_members = members.is_none_or(|items| {
            items.iter().any(|item| {
                let Some(n) = item.as_num() else { return true };
                if n.fract() != 0.0 || !(1.0..=u32::MAX as f64).contains(&n) {
                    return true;
                }
                let mid = n as u32;
                pass.is_deleted(mid) || pass.overlay.has_record_edits(mid)
            })
        });
        if !current_qset
            || src_guid.is_empty()
            || src_name != name
            || own_base.iter().any(|s| s.guid == src_guid)
            || related.iter().any(|s: &OwnedQSet| s.id != set_id && s.guid == src_guid)
            || pass.overlay.has_record_edits(rel_id)
            || pass.is_deleted(rel_id)
            || pass.overlay.has_record_edits(set_id)
            || invalid_members
            || (has_unit && has_native_unit_edits(pass))
        {
            return Err(Unwritable(RELATED_REFUSAL.into()));
        }
        // Another relation attaches the same set: one set, checked for each relation.
        if related.iter().any(|s| s.id == set_id) {
            continue;
        }
        related.push(OwnedQSet {
            id: set_id,
            guid: src_guid,
            qset: QSet { name: src_name, source: Some(set_id), quantities: src_quants },
            base_units: src_units,
        });
    }
    Ok(related)
}
