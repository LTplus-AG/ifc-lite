// SPDX-License-Identifier: MPL-2.0
//! Values that go where only a whole number can stand (#14817, #14819). IFC4X3
//! declares `IfcCountMeasure` as INTEGER, IFC2X3 and IFC4 as NUMBER, so a count
//! is written `3` there and `3.` in an older file, which also keeps a
//! fraction. A fraction that cannot stay is rounded and named in the warnings.
//! Twin of `packages/export/src/quantity-count-value.ts`, with the wording of
//! `changed-integer-values.ts` and `rounded-records.ts`.

use std::borrow::Cow;

use serde_json::Value;

use super::attrs::{attr_names, is_step_number};
use super::base::{pvt, qty, Prop};
use super::generate::source_global_id;
use super::jsval::{js_number_to_string, js_to_number, json_number, step_integer, to_step_real};
use super::nominal::js_round;
use super::pass::Pass;
use super::values::{large_integer_digits, typed_base, typed_token, Unwritable};

pub(crate) const COUNT_MEASURE: &str = "IFCCOUNTMEASURE";
/// The end of every message about a rounded value.
const WHOLE_ONLY: &str = "holds whole numbers only.";
const NO_WHOLE: &str = "cannot be written as a whole number, so the property was written without a value.";

/// Whether a file of `schema` (canonical) holds a count as a whole number only.
pub(crate) fn are_whole(schema: &str) -> bool {
    schema == "IFC4X3"
}

/// Whether slot `index` of `upper` is the count of an `IfcQuantityCount` that
/// `schema` declares as a whole number.
pub(crate) fn is_whole_slot(upper: &str, index: usize, schema: &str) -> bool {
    are_whole(schema) && upper == "IFCQUANTITYCOUNT" && index == ifc_lite_core::slot::IfcQuantityCount::COUNT_VALUE.index()
}

/// `stepIntegerDigits`: rounded, halves up. `None` from 1e21 up and for what is
/// not a finite number.
pub(crate) fn whole_digits(value: &Value) -> Option<String> {
    large_integer_digits(value).or_else(|| step_integer(js_round(js_to_number(value))))
}

/// [`whole_digits`], refused where there are none.
pub(crate) fn integer_digits(value: &Value) -> Result<String, Unwritable> {
    whole_digits(value).ok_or_else(|| {
        Unwritable(format!("Cannot write {} as a STEP INTEGER: it is not a finite value below 1e21", js_number_to_string(js_to_number(value))))
    })
}

/// The number `value` gives a whole-number slot: a number, or text that is a
/// STEP number. The writer and [`note_records`] both read it here.
fn slot_number(value: &Value) -> Option<Cow<'_, Value>> {
    match value {
        Value::Number(_) => Some(Cow::Borrowed(value)),
        Value::String(text) => is_step_number(text.trim()).then(|| Cow::Owned(Value::from(text.trim()))),
        _ => None,
    }
}

/// The digits written for a value set in slot `index` of `upper`, if that is a
/// whole count and the value a number. Refused from 1e21 on.
pub(crate) fn slot_digits(upper: &str, index: usize, value: &Value, schema: &str) -> Result<Option<String>, Unwritable> {
    if !is_whole_slot(upper, index, schema) {
        return Ok(None);
    }
    slot_number(value).map(|number| integer_digits(&number)).transpose()
}

/// `isGivenValue`: whether `digits` is the value that was given.
fn is_given(value: &Value, digits: &str) -> bool {
    large_integer_digits(value).is_some_and(|given| given == digits) || digits.parse() == Ok(js_to_number(value))
}

fn shown(value: &Value) -> String {
    json_number(value).map_or_else(|| value.to_string(), js_number_to_string)
}

/// `changedValueMessage`.
fn message(place: &str, value: &Value, digits: &str, holder: &str) -> String {
    let given = shown(value);
    format!("{place}: {given} was written as {digits}, because this {holder} {WHOLE_ONLY}")
}

/// Whether `warning` names a value written as another whole number, or left out for want of one.
pub(crate) fn is_rounding(warning: &str) -> bool {
    warning.ends_with(WHOLE_ONLY) || warning.ends_with(NO_WHOLE)
}

/// `Quantity 'N' in 'Qto_A' of #10 (<GlobalId>)`.
fn member_of(pass: &Pass<'_, '_>, kind: &str, name: &str, set: &str, host: u32) -> String {
    let guid = source_global_id(pass, host).filter(|g| !g.is_empty()).map_or_else(String::new, |g| format!(" ({g})"));
    format!("{kind} '{name}' in '{set}' of #{host}{guid}")
}

/// The value token of a regenerated quantity in the finished file's schema.
pub(crate) fn quantity_token(pass: &mut Pass<'_, '_>, host: u32, set: &str, name: &str, ty: u8, value: f64) -> Result<String, Unwritable> {
    // `quantity_entity` writes every type it does not know as a count.
    let count = !matches!(ty, qty::LENGTH | qty::AREA | qty::VOLUME | qty::WEIGHT | qty::TIME | qty::NUMBER);
    if !count || !pass.whole_counts {
        return to_step_real(value);
    }
    let digits = step_integer(js_round(value)).ok_or_else(|| {
        Unwritable(format!("Cannot write quantity '{name}': IFC4X3 holds a count as a whole number below 1e21, not {}", js_number_to_string(value)))
    })?;
    if digits.parse() != Ok(value) {
        let place = member_of(pass, "Quantity", name, set, host);
        pass.warnings.push(message(&place, &Value::from(value), &digits, "quantity"));
    }
    Ok(digits)
}

/// A regenerated property's `NominalValue` `token`, with a count as whole
/// digits where the finished file wants them; a rounded value is named.
pub(crate) fn property_token(pass: &mut Pass<'_, '_>, host: u32, set: &str, prop: &Prop, token: String) -> String {
    let Some((ty, inner)) = token.strip_suffix(')').and_then(|t| t.split_once('(')) else { return token };
    let count = pass.whole_counts && ty == COUNT_MEASURE;
    if !count && (ty != "IFCINTEGER" || prop.ty != pvt::INTEGER) {
        return token;
    }
    let Some(digits) = whole_digits(&Value::from(inner)) else {
        let place = member_of(pass, "Property", &prop.name, set, host);
        pass.warnings.push(format!("{place}: {} {NO_WHOLE}", shown(&prop.value)));
        return "$".to_string();
    };
    if !is_given(&prop.value, &digits) {
        let place = member_of(pass, "Property", &prop.name, set, host);
        pass.warnings.push(message(&place, &prop.value, &digits, "property"));
    }
    format!("{ty}({digits})")
}

/// Each number in `value` that is written as another, whole one.
fn rounded<'v>(value: &'v Value, whole_slot: bool, schema: &str, found: &mut Vec<(Cow<'v, Value>, String)>) {
    let whole = match value {
        Value::Array(items) => return items.iter().for_each(|item| rounded(item, false, schema, found)),
        Value::Object(marker) => marker.get("typed").and_then(|typed| {
            let token = typed_token(typed.get("type")?.as_str()?);
            (typed_base(&token, schema) == Some("INTEGER")).then(|| typed.get("value"))?.map(Cow::Borrowed)
        }),
        _ if whole_slot => slot_number(value),
        _ => None,
    };
    if let Some(whole) = whole {
        found.extend(whole_digits(&whole).filter(|digits| !is_given(&whole, digits)).map(|digits| (whole, digits)));
    }
}

/// Names the values rounded in the records the session created or edited by
/// slot (`noteRoundedRecord`), for those this export writes.
pub(crate) fn note_records(pass: &mut Pass<'_, '_>) {
    let mut messages = Vec::new();
    let created = pass.overlay.new_entities.iter().map(|e| (e.express_id, Some(e)));
    let by_name = pass.modified_attributes.iter().map(|(id, _)| *id).filter(|id| !pass.overlay.positional.contains_key(id));
    let mut edited: Vec<u32> = pass.overlay.positional.keys().copied().chain(by_name).filter(|&id| !pass.is_overlay_created(id)).collect();
    edited.sort_unstable();
    for (id, entity) in edited.into_iter().map(|id| (id, None)).chain(created) {
        if pass.skip.contains(&id) || !pass.will_be_emitted(id) {
            continue;
        }
        let Some(written_as) = pass.type_of(id).map(|ty| ty.to_uppercase()) else { continue };
        let authored_as = entity.map_or_else(|| written_as.clone(), |e| e.entity_type.to_uppercase());
        let names = attr_names(&written_as, pass.schema);
        let edits = pass.overlay.positionals(id);
        let kept = entity.iter().flat_map(|e| e.attributes.iter().enumerate()).filter_map(|(index, value)| {
            // A retype moves an attribute to the slot of its name.
            let index = if authored_as == written_as { index } else {
                let name = attr_names(&authored_as, pass.schema).get(index)?;
                names.iter().position(|n| n == name)?
            };
            (!edits.iter().any(|(slot, _)| *slot == index)).then_some((index, value))
        });
        let named: Vec<(usize, Value)> = pass.attribute_edits(id).unwrap_or(&[]).iter()
            .filter_map(|(name, value)| Some((names.iter().position(|n| n == name)?, Value::from(value.trim()))))
            .filter(|(index, _)| !edits.iter().any(|(slot, _)| slot == index)).collect();
        let kept = kept.filter(|(index, _)| !named.iter().any(|(slot, _)| slot == index));
        for (index, value) in kept.chain(named.iter().chain(edits).map(|(slot, value)| (*slot, value))) {
            let mut found = Vec::new();
            rounded(value, is_whole_slot(&written_as, index, pass.schema), pass.schema, &mut found);
            for (given, digits) in found {
                let attribute = names.get(index).map_or_else(|| index.to_string(), |name| (*name).to_string());
                let class = ifc_lite_core::IfcType::from_str(&written_as);
                messages.push(message(&format!("Attribute {attribute} of #{id} ({})", class.name()), &given, &digits, "attribute"));
            }
        }
    }
    pass.warnings.append(&mut messages);
}
