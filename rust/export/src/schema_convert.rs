// SPDX-License-Identifier: MPL-2.0
//! IFC schema conversion for STEP export, paired with the TypeScript converter.
//! Chains entity renames between schema families and uses core's EXPRESS
//! registry to trim or pad positional attributes (#7683). Types with no target
//! representation use the schema plan's fallback.

use std::borrow::Cow;

use ifc_lite_core::SchemaFamily;

use crate::schema_ifc2x3_slots::Ifc2x3SlotFill;
use crate::schema_enum::ConversionChecks;
use crate::schema_plan::{plan_for, Adjust, Plan};
use crate::schema_unrepresented::{product_proxy, resolve_unrepresented_entity, UnrepresentedEntityError};
use crate::step_slot::{slot_is, split_top_level_args};

/// Resolve the FILE_SCHEMA family, defaulting to IFC4 for an unrecognized label.
pub(crate) fn canon(s: &str) -> &'static str {
    SchemaFamily::from_label(s).unwrap_or(SchemaFamily::Ifc4).as_str()
}

fn map_2x3_to_4(t: &str) -> Option<&'static str> {
    Some(match t {
        "IFCELECTRICDISTRIBUTIONPOINT" => "IFCELECTRICDISTRIBUTIONBOARD",
        "IFCGASTERMINALTYPE" => "IFCBURNERTYPE",
        "IFCEQUIPMENTELEMENT" => "IFCBUILDINGELEMENTPROXY",
        "IFCRELCONNECTSSTRUCTURALELEMENT" => "IFCRELASSIGNSTOPRODUCT",
        _ => return None,
    })
}

fn map_4_to_2x3(t: &str) -> Option<&'static str> {
    Some(match t {
        "IFCBURNERTYPE" => "IFCGASTERMINALTYPE",
        "IFCCHIMNEY" | "IFCSHADINGDEVICE" | "IFCCIVILELEMENT" | "IFCGEOGRAPHICELEMENT"
        | "IFCBEARING" | "IFCCOURSE" | "IFCKERB" | "IFCBUILTELEMENT" => "IFCBUILDINGELEMENTPROXY",
        "IFCDEEPFOUNDATION" => "IFCFOOTING",
        "IFCPAVEMENT" => "IFCSLAB",
        "IFCFACILITY" | "IFCBRIDGE" | "IFCROAD" | "IFCRAILWAY" | "IFCMARINEFACILITY" => "IFCBUILDING",
        "IFCFACILITYPART" | "IFCFACILITYPARTCOMMON" | "IFCBRIDGEPART" | "IFCROADPART"
        | "IFCRAILWAYPART" | "IFCMARINEPART" => "IFCBUILDINGSTOREY",
        // IFC4 renamed the IFC2X3 door/window type objects. Left unmapped,
        // `should_skip_entity`-adjacent proxy fallback below treated them as
        // having no IFC2X3 representation and replaced every one with an
        // IFCPROXY carrying a freshly minted GlobalId (mirrors TS #3653).
        // `BY_NAME_ATTR_REMAP_TYPES` reconciles their attribute lists by
        // name since IFC4 inserted ElementType/PredefinedType mid-list.
        "IFCDOORTYPE" => "IFCDOORSTYLE",
        "IFCWINDOWTYPE" => "IFCWINDOWSTYLE",
        // #4206, door/window's bug class: unmapped, fell through to a proxy.
        "IFCSTRUCTURALLOADCASE" => "IFCSTRUCTURALLOADGROUP",
        "IFCSTRUCTURALCURVEACTION" => "IFCSTRUCTURALLINEARACTION",
        "IFCSTRUCTURALSURFACEACTION" => "IFCSTRUCTURALPLANARACTION",
        // #10763: IFC4 deleted these subtypes for the now-concrete supertype (`schema_attr_maps`).
        "IFCMATERIALPROPERTIES" => "IFCEXTENDEDMATERIALPROPERTIES",
        "IFCPROFILEPROPERTIES" => "IFCGENERALPROFILEPROPERTIES",
        _ => return None,
    })
}

/// Renamed types whose source and target attribute lists share names but
/// neither is a positional prefix of the other (IFC4 inserted `ElementType`/
/// `PredefinedType` mid-list on the door/window types; IFC2X3 inserts
/// `CausedBy` where IFC4 appends `PredefinedType` on the structural actions,
/// #4206), so they are reconciled by NAME. The names come from core's
/// registry, like every other list here. Same set as the TypeScript twin's
/// `BY_NAME_ATTR_REMAP_TYPES`.
pub(crate) const BY_NAME_ATTR_REMAP_TYPES: &[&str] =
    &["IFCDOORTYPE", "IFCWINDOWTYPE", "IFCSTRUCTURALCURVEACTION", "IFCSTRUCTURALSURFACEACTION"];

/// Reconcile a renamed entity's attribute list by matching attribute NAMES
/// between the source and target schema tables, rather than by position.
/// A target attribute with no same-named source attribute becomes `$`
/// (unknown); a source attribute with no same-named target slot is dropped.
///
/// The `$` is not the last word on a slot IFC2X3 requires a value in.
/// `IfcDoorStyle`/`IfcWindowStyle` declare `OperationType`,
/// `ConstructionType`, `ParameterTakesPrecedence` and `Sizeable` mandatory,
/// and `IfcDoorType`/`IfcWindowType` have no `ConstructionType` or `Sizeable`
/// at all; [`Ifc2x3SlotFill`] settles all four from the generated
/// required-slot table straight after this runs, because the remap's output
/// carries exactly the target's attribute count. Same policy and same shape as
/// the TypeScript twin's `remapRenamedAttributesByName`, which reaches it
/// through its own fill: `convertStepLine` applies one on every IFC2X3 target,
/// substituting a throwaway when the caller passes none.
///
fn remap_attrs_by_name(values: &[String], src_names: &[&str], tgt_names: &[&str]) -> String {
    let mut by_name: std::collections::HashMap<&str, &str> = std::collections::HashMap::new();
    for (name, value) in src_names.iter().zip(values.iter()) {
        by_name.insert(*name, value.as_str());
    }
    tgt_names
        .iter()
        .map(|name| {
            let given = by_name.get(name).copied().filter(|v| !crate::step_slot::slot_is(v, "$"));
            given.unwrap_or("$")
        })
        .collect::<Vec<_>>()
        .join(",")
}

/// Source values a by-name remap has no same-named target slot for.
fn values_without_a_name(values: &[String], src_names: &[&str], tgt_names: &[&str], cause_carried: bool) -> usize {
    src_names.iter().zip(values).filter(|(name, v)| {
        !tgt_names.contains(name) && holds_value(v) && !(cause_carried && **name == "CausedBy")
    }).count()
}

/// A slot that carries information: not `$`, `*` or empty once comments go (#10779).
/// Twin of the TypeScript `holdsValue` (`step-comment-skip.ts`).
pub(crate) fn holds_value(slot: &str) -> bool {
    let bare = if slot.contains("/*") { Cow::Owned(crate::step_slot::without_comments(slot)) } else { Cow::Borrowed(slot.trim()) };
    !matches!(&*bare, "" | "$" | "*")
}

fn map_4x3_to_4(t: &str) -> Option<&'static str> {
    Some(match t {
        "IFCFACILITY" | "IFCBRIDGE" | "IFCROAD" | "IFCRAILWAY" | "IFCMARINEFACILITY" => "IFCBUILDING",
        "IFCFACILITYPART" | "IFCFACILITYPARTCOMMON" | "IFCBRIDGEPART" | "IFCROADPART"
        | "IFCRAILWAYPART" | "IFCMARINEPART" => "IFCBUILDINGSTOREY",
        "IFCBUILTELEMENT" | "IFCEARTHWORKSCUT" | "IFCEARTHWORKSELEMENT" | "IFCEARTHWORKSFILL"
        | "IFCNAVIGATIONELEMENT" | "IFCMOORINGDEVICE" | "IFCRAIL" | "IFCREINFORCEDSOIL"
        | "IFCSIGN" | "IFCSIGNAL" | "IFCTRACKELEMENT" | "IFCKERB" | "IFCCOURSE" => {
            "IFCBUILDINGELEMENTPROXY"
        }
        "IFCCAISSONFOUNDATION" => "IFCFOOTING",
        "IFCPAVEMENT" => "IFCSLAB",
        "IFCCONVEYORSEGMENT" => "IFCFLOWSEGMENT",
        "IFCLIQUIDTERMINAL" => "IFCFLOWTERMINAL",
        "IFCMOBILETELECOMMUNICATIONSAPPLIANCE" => "IFCCOMMUNICATIONSAPPLIANCE",
        "IFCDISTRIBUTIONBOARD" => "IFCELECTRICDISTRIBUTIONBOARD",
        "IFCELECTRICFLOWTREATMENTDEVICE" => "IFCFLOWTREATMENTDEVICE",
        _ => return None,
    })
}

/// IFC4X3 alignment and positioning types replaced by [`product_proxy`] in
/// IFC2X3 or IFC4. A bare rename would keep the wrong slot count and put the
/// alignment enum in `ProxyType` (EXPORT-MERGE-8, #7683).
pub(crate) fn should_skip_entity(t: &str, to: &str) -> bool {
    if to == "IFC4X3" || to == "IFC5" {
        return false;
    }
    matches!(
        t,
        "IFCALIGNMENTCANT" | "IFCALIGNMENTHORIZONTAL" | "IFCALIGNMENTVERTICAL" | "IFCALIGNMENTSEGMENT"
            | "IFCALIGNMENT" | "IFCREFERENT" | "IFCLINEARELEMENT" | "IFCPOSITIONINGELEMENT"
            | "IFCLINEARPOSITIONINGELEMENT"
    )
}

/// Positional attribute names `entity_type` declares in the canonical schema
/// `schema`, from core's EXPRESS registry: the one home for them (#7683).
/// `None` for an undeclared type or IFC5, which has no EXPRESS registry.
/// The TypeScript twin also preserves the IFC5 attribute count.
pub(crate) fn schema_attribute_names(schema: &str, entity_type: &str) -> Option<&'static [&'static str]> {
    match schema {
        "IFC2X3" | "IFC4" | "IFC4X3" => ifc_lite_core::attribute_names_for_schema(schema, entity_type),
        _ => None,
    }
}

#[cfg(test)]
pub(crate) use tests::convert_entity_type;

/// The replacement for an uppercase type name when it changes between schemas.
pub(crate) fn rename_type(u: &str, from: &str, to: &str) -> Option<&'static str> {
    if to == "IFC2X3" {
        if let Some(target) = crate::schema_mep::ifc2x3_type(u) {
            return Some(target);
        }
    }
    match (from, to) {
        ("IFC2X3", "IFC4") => crate::schema_ifc4x3_upgrade::style_target(u)
            .or_else(|| map_2x3_to_4(u))
            .or_else(|| crate::schema_attr_maps::upgrade_type(u)),
        ("IFC2X3", "IFC4X3") => crate::schema_ifc4x3_upgrade::rename(u)
            .or_else(|| rename_type(u, "IFC2X3", "IFC4")),
        ("IFC4", "IFC4X3") => crate::schema_ifc4x3_upgrade::rename(u),
        ("IFC2X3", "IFC5") => map_2x3_to_4(u),
        ("IFC4", "IFC2X3") => map_4_to_2x3(u),
        ("IFC4X3", "IFC4") | ("IFC5", "IFC4") => map_4x3_to_4(u),
        ("IFC4X3", "IFC2X3") | ("IFC5", "IFC2X3") => match map_4x3_to_4(u) {
            Some(s1) => Some(map_4_to_2x3(s1).unwrap_or(s1)),
            None => map_4_to_2x3(u),
        },
        _ => None,
    }
}

/// Deterministic 22-char IFC-GUID-shaped placeholder derived from an express id
/// (used for proxy fallbacks + synthesized pset/rel entities; avoids a clock/RNG in wasm).
pub(crate) fn placeholder_guid(id: u32) -> String {
    ifc_lite_core::guid::placeholder(id)
}

/// Convert one STEP entity line `#id=TYPE(attrs);` from `from` to `to`.
/// Returns the line unchanged when it isn't a parseable entity line.
///
/// On a downgrade to IFC2X3, `slots` settles the slots IFC2X3 requires a value
/// in that the converted record still holds `$` in: `OwnerHistory` by reuse
/// (#4686) and the rest from the generated required-slot table (#4714); see
/// [`crate::schema_ifc2x3_slots`]. Required rather than defaulted, so an
/// exporter cannot convert without having decided which owner history it
/// writes, and cannot lose the count of what stayed `$`.
///
/// `checks`: enum members the target lacks (#5365); IFC4-required `$` slots, counted (#5307).
///
/// Errs for a type with no representation in `to` at all (#5116, [`crate::schema_unrepresented`]).
pub fn convert_step_line(
    line: &str,
    from: &str,
    to: &str,
    express_id: u32,
    slots: &mut Ifc2x3SlotFill,
    mut checks: Option<&mut ConversionChecks>,
) -> Result<String, UnrepresentedEntityError> {
    let (cfrom, cto) = (canon(from), canon(to));
    if cfrom == cto {
        return Ok(line.to_string());
    }
    let tessellated = checks.as_deref().and_then(|c| c.tessellation.apply(express_id, line)); // #12565: a face set, a resource it consumed, or the representation naming it
    let line = match &tessellated {
        Some(crate::schema_tessellation::Applied::Done(done)) => return Ok(done.clone()),
        Some(crate::schema_tessellation::Applied::Retyped(text)) => text.as_str(),
        Some(crate::schema_tessellation::Applied::Refused) => {
            return Err(UnrepresentedEntityError {
                express_id,
                entity_type: "IfcShapeRepresentation".into(),
                to_schema: to.to_string(),
                reason: Some("no IFC2X3 representation type accepts all converted items"),
            });
        }
        None => line,
    };
    if !(match checks.as_deref_mut() { Some(c) => c.boundaries.apply(express_id, line, cfrom, cto, &mut c.attribute_values_dropped), None => crate::schema_space_boundary::SpaceBoundaryElements::default().apply(express_id, line, cfrom, cto, &mut 0) }) { return Ok(String::new()); }
    // #12611: an indexed poly curve written as a polyline, or its point list omitted.
    match checks.as_deref().and_then(|c| c.indexed_curves.apply(express_id)) {
        Some(crate::schema_indexed_curves::Applied::Done(done)) => return Ok(done),
        Some(crate::schema_indexed_curves::Applied::Refused(curve)) => {
            return Err(UnrepresentedEntityError { express_id: curve, entity_type: "IfcIndexedPolyCurve".into(), to_schema: to.to_string(), reason: Some(crate::schema_indexed_curves::ARC_REASON) });
        }
        None => {}
    }
    let Some(line) = (match checks.as_deref_mut() { Some(c) => c.materials.apply(express_id, line, cfrom, &mut c.attribute_values_dropped), None => crate::schema_material_referent::MaterialReferents::for_target(cto).apply(express_id, line, cfrom, &mut 0) }) else { return Ok(String::new()) };
    let mut converted = convert_record(&line, cfrom, cto, express_id, checks.as_deref_mut())?;
    if converted.is_empty() { return Ok(converted); }
    converted = crate::schema_retyped::apply(converted, cfrom, cto, checks.as_deref_mut().map(|c| &mut c.attribute_values_dropped)); // #10778
    converted = crate::schema_userdefined_label::carry(&line, converted, cfrom, cto, checks.as_deref_mut().map(|c| &mut c.attribute_values_dropped)); // #10824
    if let Some(checks) = checks {
        if let Some(repointed) = checks.structural.values.placement(express_id).and_then(|p| crate::step_log::replace_argument(&converted, 5, &format!("#{p}"))) {
            converted = repointed;
        }
        let formed = checks.forms.apply(converted, cfrom, cto, express_id, &mut checks.attribute_values_dropped)?;
        converted = if cto == "IFC2X3" { checks.enums.apply_with_source(formed, cto, Some((&line, cfrom))) }
            else { checks.enums.apply(formed, cto) };
        converted = checks.documents.apply(express_id, converted, &mut checks.attribute_values_dropped);
        if cto == "IFC2X3" { converted = checks.structural.after(express_id, converted); }
        let deferred = checks.typed_properties.capture(line.as_ref(), cfrom, cto, express_id);
        // Every record to IFC4; an IFC2X3 upgrade's mapped records to IFC4 or IFC4X3, each against its own target (#11135).
        if let Some(target) = crate::schema_ifc4_slots::SlotTarget::of(cto).filter(|_| !deferred) {
            let counts = if cfrom == "IFC2X3" { crate::schema_attr_maps::upgrade_counts_slots(&converted, target) } else { target == crate::schema_ifc4_slots::SlotTarget::Ifc4 };
            if counts { checks.ifc4_slots.count(&converted, target); }
        }
    }
    Ok(if cto == "IFC2X3" { slots.apply(converted) } else { converted })
}

/// [`convert_step_line`] before the IFC2X3 required-slot fills, between two
/// different canonical schemas. With `checks`, the per-type decision comes
/// from its [`crate::schema_plan::PlanCache`] and the values the conversion
/// had no target slot for are counted into it.
fn convert_record(
    line: &str,
    cfrom: &'static str,
    cto: &'static str,
    express_id: u32,
    mut checks: Option<&mut ConversionChecks>,
) -> Result<String, UnrepresentedEntityError> {
    // Comments can contain delimiters. Use the same frame as the source
    // prepasses for commented records and keep the simple path for plain lines.
    let (prefix, raw_type, attrs) = if let Some(frame) = line.contains("/*").then(|| crate::step_record_frame::record_frame(line)).flatten() {
        (&line[..=frame.head.eq], frame.head.type_name(line), frame.args(line))
    } else {
        let trimmed = line.trim_end();
        let body = trimmed.strip_suffix(';').unwrap_or(trimmed);
        let Some(eq) = body.find('=') else { return Ok(line.to_string()) };
        let after = &body[eq + 1..];
        let Some(open) = after.find('(') else { return Ok(line.to_string()) };
        let Some(close) = after.rfind(')').filter(|&close| close > open) else { return Ok(line.to_string()) };
        (&body[..=eq], after[..open].trim(), &after[open + 1..close])
    };
    // Writers emit uppercase type names; only allocate for one that is not.
    let entity_type: Cow<'_, str> = if raw_type.bytes().any(|b| b.is_ascii_lowercase() || !b.is_ascii()) {
        Cow::Owned(raw_type.to_uppercase())
    } else {
        Cow::Borrowed(raw_type)
    };

    // Validate before choosing any conversion branch. Otherwise a malformed
    // slot list can still receive a type rename, proxy replacement, trim, or
    // padding and become a partially converted record (#4200). The one split
    // is then reused by every branch below.
    let Some(mut args) = split_top_level_args(attrs) else {
        return Ok(line.to_string());
    };

    if let Some(c) = checks.as_deref_mut() {
        c.structural.varying.require_constant_load(express_id, &entity_type, &args)?;
        if let Some((body, dropped)) = c.structural.rewrite(express_id, &entity_type, &args) {
            c.attribute_values_dropped += dropped;
            return Ok(if body.is_empty() { body } else { format!("{prefix}{body};") });
        }
    }
    let cause_carried = checks.as_ref().is_some_and(|c| c.structural.cause(express_id, &entity_type).is_some());
    let axis = checks.as_ref().filter(|_| cfrom == "IFC2X3" && cto == "IFC4").and_then(|c| c.structural.axes.axis(express_id, &entity_type, &args));
    if let Some(c) = checks.as_deref_mut() { c.structural.inspect(express_id, &entity_type, &args, cfrom, cto, axis.is_some()); }
    if let Some(axis) = axis { return Ok(format!("{prefix}{entity_type}({},{});", args.join(","), axis)); }
    if let Some(attrs) = crate::schema_structural::attributes(&entity_type, &args, cfrom, cto) {
        if crate::schema_structural::constant_action(&entity_type) {
            if let (Some(c), Some(src), Some(tgt)) = (checks, schema_attribute_names(cfrom, &entity_type), schema_attribute_names(cto, &entity_type)) {
                c.attribute_values_dropped += values_without_a_name(&args, src, tgt, cause_carried);
            }
        }
        return Ok(format!("{prefix}{}({attrs});", rename_type(&entity_type, cfrom, cto).unwrap_or(&entity_type)));
    }
    let merged = checks.as_ref().is_some_and(|c| c.merged);
    let plan = match checks.as_deref_mut() {
        Some(c) if c.structural.ports.proxies(&entity_type, &args) => Plan::Unrepresented,
        Some(c) => c.plans.get(&entity_type, cfrom, cto),
        None => plan_for(&entity_type, cfrom, cto),
    };
    let mut lost = 0usize;
    let out = match plan {
        Plan::ProductProxy => {
            // Alignment proxies need a fresh ID. Merged export uses the same
            // remapped-record seed in both writers. Single-model Rust exports
            // retain their existing express-ID-based placeholder.
            lost = args.get(7..).unwrap_or_default().iter().filter(|v| holds_value(v)).count();
            let guid = if merged {
                ifc_lite_core::guid::deterministic(&format!("ifcproxy:#{express_id}={entity_type}({attrs})"))
            } else { placeholder_guid(express_id) };
            product_proxy(prefix, &guid, &entity_type, &args)
        }
        Plan::Unrepresented => {
            let proxy = resolve_unrepresented_entity(prefix, &entity_type, &args, cto, express_id)?;
            lost = crate::schema_unrepresented::proxy_values_dropped(&args);
            proxy
        }
        // The attribute list against the target schema (#7683): see
        // `schema_plan::plan_for` for which way it moves and why.
        Plan::Write { renamed, adjust, replaced } => {
            let new_type = renamed.unwrap_or(&entity_type);
            // #10758: a slot a schema replaced in place keeps no value across.
            let rebuilt;
            let attrs = match replaced.filter(|&i| args.get(i).is_some_and(|v| !slot_is(v, "$"))) {
                Some(i) => {
                    if holds_value(&args[i]) {
                        lost += 1;
                    }
                    args[i] = "$".to_owned();
                    rebuilt = args.join(",");
                    rebuilt.as_str()
                }
                None => attrs,
            };
            let final_attrs: Cow<'_, str> = match adjust {
                Adjust::Trim(n) if !args.is_empty() => {
                    let keep = n.min(args.len());
                    let carried_slot = cause_carried.then_some(crate::schema_structural_carriers::CAUSED_BY);
                    lost += args.iter().enumerate().skip(keep).filter(|(i, v)| Some(*i) != carried_slot && holds_value(v)).count();
                    Cow::Owned(args[..keep].join(","))
                }
                Adjust::Pad(n) if !args.is_empty() && n > args.len() => {
                    Cow::Owned(format!("{attrs}{}", crate::schema_ifc4_slots::padded_slots(cto, new_type, args.len(), n)))
                }
                // `GridFrames` already wrote this one in the target's layout.
                Adjust::ByName(_, tgt) if &*entity_type == crate::schema_grid_frames::GRID_PLACEMENT && args.len() == tgt.len() => Cow::Borrowed(attrs),
                Adjust::ByName(src, tgt) => {
                    if new_type == "IFCBUILDINGSTOREY" {
                        if let Some(c) = checks.as_deref_mut() { c.forms.omit_storey_attributes(&entity_type, &args, src, tgt); }
                    }
                    lost += values_without_a_name(&args, src, tgt, cause_carried);
                    Cow::Owned(remap_attrs_by_name(&args, src, tgt))
                }
                Adjust::UpgradeSlots(src, tgt) => Cow::Owned(crate::schema_ifc4x3_upgrade::remap(&entity_type, src, tgt, &args, &mut lost)),
                Adjust::Mapped(map, up, src, tgt) if !args.is_empty() => Cow::Owned(crate::schema_attr_maps::remap(map, up, &args, src, tgt, &mut lost)),
                Adjust::Trim(_) | Adjust::Pad(_) | Adjust::Mapped(..) | Adjust::Keep => Cow::Borrowed(attrs),
            };
            format!("{prefix}{new_type}({final_attrs});")
        }
    };
    if let Some(c) = checks {
        c.attribute_values_dropped += lost;
    }
    Ok(out)
}

/// True when `to` names IFC2X3, the one target whose `OwnerHistory` is mandatory.
pub(crate) fn targets_ifc2x3(to: &str) -> bool {
    SchemaFamily::from_label(to) == Some(SchemaFamily::Ifc2x3)
}

pub fn needs_conversion(from: &str, to: &str) -> bool {
    canon(from) != canon(to)
}

#[cfg(test)]
#[path = "schema_convert_tests.rs"]
mod tests;
#[cfg(test)]
#[path = "schema_registry_tests.rs"]
mod registry_tests;
