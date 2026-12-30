// SPDX-License-Identifier: MPL-2.0
//! Values that go where only a whole number can stand (#14817, #14819). IFC4X3
//! declares `IfcCountMeasure` as INTEGER, IFC2X3 and IFC4 as NUMBER, so a count
//! is written `3` there and `3.` in an older file, which also keeps a
//! fraction. A fraction that cannot stay is rounded and named in the warnings.
//! Twin of `packages/export/src/quantity-count-value.ts`, and of the
//! properties of `changed-integer-values.ts`; an edited record is `rounded.rs`.

use serde_json::Value;

use crate::generated::step_log_tables::WHOLE_SLOTS;

use super::base::{pvt, qty, Prop, Quantity};
use super::finished::Changed;
use super::generate::source_global_id;
use super::jsval::{js_number_to_string, js_to_number, json_number, step_integer, to_step_real};
use super::nominal::js_round;
use super::pass::Pass;
use super::rounded::{is_given, message, shown};
use super::values::{large_integer_digits, Unwritable};

pub(crate) const COUNT_MEASURE: &str = "IFCCOUNTMEASURE";

/// Whether a file of `schema` (canonical) holds a count as a whole number only.
pub(crate) fn are_whole(schema: &str) -> bool {
    schema == "IFC4X3"
}

/// How a record is written: `schema` is the source's and gives the attributes
/// and their order. Whether a count is whole is up to the finished file (#15053).
#[derive(Clone, Copy)]
pub(crate) struct WriteAs {
    pub(crate) schema: &'static str,
    pub(crate) whole_counts: bool,
}

impl WriteAs {
    /// As a file of `schema` itself, which is what the session reads.
    pub(crate) fn own(schema: &'static str) -> Self {
        Self { schema, whole_counts: are_whole(schema) }
    }
}

/// The attributes declared as `IfcCountMeasure`. They have the same place in every schema.
pub(crate) const COUNT_SLOTS: [(&str, usize); 2] = [("IFCQUANTITYCOUNT", 3), ("IFCREINFORCEMENTBARPROPERTIES", 5)];

/// Direct edits of a simple quantity's value are checked before rounding (#14820).
pub(crate) fn negative_named_slot(upper: &str, index: usize, value: &str) -> Option<String> {
    negative_slot(upper, index, || js_to_number(&Value::from(value)))
}

pub(crate) fn negative_positional_slot(upper: &str, index: usize, value: &Value) -> Option<String> {
    negative_slot(upper, index, || {
        let raw = value.get("real").or_else(|| value.get("typed")?.get("value")).unwrap_or(value);
        js_to_number(raw)
    })
}

fn negative_slot(upper: &str, index: usize, value: impl FnOnce() -> f64) -> Option<String> {
    if index != 3 || !upper.starts_with("IFCQUANTITY") {
        return None;
    }
    let ty = super::base::quantity_type_of(upper);
    let number = value();
    if super::generate::quantity_entity(ty) != upper || !super::quantity_values::negative_quantity(number, ty) {
        return None;
    }
    let class = ifc_lite_core::IfcType::from_str(upper);
    Some(format!("{} is negative, and {} must be at least 0", js_number_to_string(number), class.name()))
}

/// The INTEGER form of slot `index` of `upper` (`getWholeTypedSlots`).
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Whole {
    Scalar,
    List,
}

pub(crate) fn whole_slot(upper: &str, index: usize, to: WriteAs) -> Option<Whole> {
    if COUNT_SLOTS.contains(&(upper, index)) {
        return to.whole_counts.then_some(Whole::Scalar);
    }
    let column = match to.schema {
        "IFC2X3" => 0,
        "IFC4X3" => 2,
        _ => 1,
    };
    let row = &WHOLE_SLOTS[WHOLE_SLOTS.binary_search_by(|r| r.0.cmp(upper)).ok()?];
    let has = |mask: u16| index < 16 && mask & (1 << index) != 0;
    has(row.1[column]).then(|| if has(row.2) { Whole::List } else { Whole::Scalar })
}

/// `stepIntegerDigits`: rounded, halves up. `None` from 1e21 up and for what is
/// not a finite number.
pub(crate) fn whole_digits(value: &Value) -> Option<String> {
    large_integer_digits(value).or_else(|| step_integer(js_round(js_to_number(value))))
}

/// Whether `text` is an INTEGER literal.
fn is_digits(text: &str) -> bool {
    let digits = text.strip_prefix(['+', '-']).unwrap_or(text);
    !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())
}

/// [`whole_digits`], refused where there are none.
pub(crate) fn integer_digits(value: &Value) -> Result<String, Unwritable> {
    whole_digits(value).ok_or_else(|| {
        Unwritable(format!("Cannot write {} as a STEP INTEGER: it is not a finite value below 1e21", js_number_to_string(js_to_number(value))))
    })
}

/// `Quantity 'N' in 'Qto_A' of #10 (<GlobalId>)`.
fn member_of(pass: &Pass<'_, '_>, kind: &str, name: &str, set: &str, host: u32) -> String {
    let guid = source_global_id(pass, host).filter(|g| !g.is_empty()).map_or_else(String::new, |g| format!(" ({g})"));
    format!("{kind} '{name}' in '{set}' of #{host}{guid}")
}

/// The value token of a regenerated quantity in the finished file's schema.
pub(crate) fn quantity_token(pass: &mut Pass<'_, '_>, host: u32, record: u32, set: &str, quantity: &Quantity) -> Result<String, Unwritable> {
    let (name, value) = (&quantity.name, quantity.value);
    // `quantity_entity` writes every type it does not know as a count.
    let count = !matches!(quantity.ty, qty::LENGTH | qty::AREA | qty::VOLUME | qty::WEIGHT | qty::TIME | qty::NUMBER);
    if !count || !pass.whole_counts {
        return to_step_real(value);
    }
    let digits = step_integer(js_round(value)).ok_or_else(|| {
        Unwritable(format!("Cannot write quantity '{name}': IFC4X3 holds a count as a whole number below 1e21, not {}", js_number_to_string(value)))
    })?;
    let value = Value::from(value);
    if !is_given(&value, &digits) {
        let place = member_of(pass, "Quantity", name, set, host);
        let message = message(&place, &shown(&value), Some(&digits), "quantity");
        pass.changed.push(Changed { record, attribute: "CountValue".into(), written: Some(digits.clone()), message });
    }
    Ok(digits)
}

/// `wholeCountMeasure`: a regenerated property's `NominalValue` `token`, with a
/// count as whole digits where the finished file wants them.
fn whole_count(pass: &Pass<'_, '_>, token: String) -> String {
    let count = token.strip_suffix(')').and_then(|t| t.split_once('(')).filter(|(ty, _)| pass.whole_counts && *ty == COUNT_MEASURE);
    match count {
        Some((ty, inner)) => whole_digits(&Value::from(inner)).map_or_else(|| "$".to_string(), |digits| format!("{ty}({digits})")),
        None => token,
    }
}

/// [`whole_count`], naming a value that is written as another whole number or
/// left out for want of one (`changedIntegerProperty`).
pub(crate) fn property_token(pass: &mut Pass<'_, '_>, host: u32, record: u32, set: &str, prop: &Prop, token: String) -> String {
    let token = whole_count(pass, token);
    let digits = token.strip_suffix(')').and_then(|t| t.split_once('(')).map(|(ty, inner)| (ty == COUNT_MEASURE, inner))
        .filter(|(_, inner)| is_digits(inner));
    let changed = match digits {
        Some((count, digits)) => (count || prop.ty == pvt::INTEGER) && !is_given(&prop.value, digits),
        None => token == "$" && (prop.ty == pvt::INTEGER || prop.ty == pvt::REAL && json_number(&prop.value).is_some()),
    };
    if changed && !prop.value.is_null() {
        let written = digits.map(|(_, digits)| digits.to_string());
        let place = member_of(pass, "Property", &prop.name, set, host);
        let message = message(&place, &shown(&prop.value), written.as_deref(), "property");
        pass.changed.push(Changed { record, attribute: "NominalValue".into(), written, message });
    }
    token
}
