// SPDX-License-Identifier: MPL-2.0
//! Named attribute edits on a source record: `applyAttributeMutations`
//! (`step-attribute-mutations.ts`) and the serializers it calls
//! (`serializeNamedAttribute`, `serializeAttributeValue`,
//! `serializeEnumToken`, `serializeStringSlot`).
//!
//! Where an edit lands and how it is written are schema facts the TypeScript
//! side reads off its registries; here they come from
//! `generated::step_log_tables`, which those same functions produced.

use serde_json::Value;

use crate::generated::step_log_tables::{SlotRow, NAME_LISTS, NONE, SLOT_ROWS};
use super::lines::split_args;
use crate::step_record_frame::{opens_record, record_frame, RecordFrame};
use crate::step_text::quoted;

use super::counts::{integer_digits, whole_slot, Whole, WriteAs, COUNT_SLOTS};
use super::jsval::{format_step_real, integral_token, step_integer, to_step_real};
use super::rounded::{note, Notes, Rounded};

/// The source schema family (`dataStore.schemaVersion`): `IFC2X3`, `IFC4`,
/// `IFC4X3` or `IFC5`, from the first `FILE_SCHEMA` identifier that names
/// one, else a loose scan of the header, else `IFC4`.
pub(crate) fn schema_family(content: &[u8]) -> &'static str {
    ifc_lite_core::SchemaFamily::detect(content)
        .unwrap_or(ifc_lite_core::SchemaFamily::Ifc4)
        .as_str()
}

fn row(upper: &str) -> Option<&'static SlotRow> {
    SLOT_ROWS.binary_search_by(|r| r.0.cmp(upper)).ok().map(|i| &SLOT_ROWS[i])
}

/// `attrIndex(type, name, stepSourceSchema(schema))`.
pub(crate) fn attr_index(upper: &str, name: &str, schema: &str) -> Option<usize> {
    let row = row(upper)?;
    let column = match schema {
        "IFC2X3" => 0,
        "IFC4" => 1,
        "IFC4X3" => 2,
        _ => 3,
    };
    let list = match row.1[column] {
        NONE => row.1[3],
        i => i,
    };
    if list == NONE {
        return None;
    }
    NAME_LISTS[usize::from(list)].iter().position(|n| *n == name)
}

/// `getAttributeNamesForSchema(type, schema)`: the schema registry's list
/// when it declares the type, else the cross-schema one.
pub(crate) fn schema_names(upper: &str, schema: &str) -> &'static [&'static str] {
    let Some(row) = row(upper) else { return &[] };
    let column = match schema {
        "IFC2X3" => 4,
        "IFC4" => 5,
        "IFC4X3" => 6,
        _ => 3,
    };
    let list = match row.1[column] {
        NONE => row.1[3],
        i => i,
    };
    if list == NONE {
        &[]
    } else {
        NAME_LISTS[usize::from(list)]
    }
}

fn has(mask: u64, index: usize) -> bool {
    index < 64 && mask & (1 << index) != 0
}

/// The column of `schema` in `SlotMasks`; anything but IFC2X3 and IFC4X3 reads
/// the IFC4 one, as `getSlotTypes` and `toDataSchemaVersion` do.
fn mask_column(schema: &str) -> usize {
    match schema {
        "IFC2X3" => 0,
        "IFC4X3" => 2,
        _ => 1,
    }
}

/// `getEnumTypedSlots(type, version).has(index)`.
pub(crate) fn is_enum_slot(upper: &str, index: usize, schema: &str) -> bool {
    row(upper).is_some_and(|r| has(r.2.enums[mask_column(schema)], index))
}

/// `getStringTypedSlots(type, version).has(index)`.
pub(crate) fn is_string_slot(upper: &str, index: usize, schema: &str) -> bool {
    row(upper).is_some_and(|r| has(r.2.strings[mask_column(schema)], index))
}

/// `getRealTypedSlots(type, version).has(index)`.
pub(crate) fn is_real_slot(upper: &str, index: usize, schema: &str) -> bool {
    row(upper).is_some_and(|r| has(r.2.reals[mask_column(schema)], index))
}

/// `serializeStringSlot`: `$` clears the slot. `*` is text, since no IFC
/// schema derives a text attribute (#14669).
pub(crate) fn string_slot(value: &str) -> String {
    if value == "$" {
        value.to_string()
    } else {
        quoted(value)
    }
}

/// `serializeEnumToken`. A value that is not an enumeration symbol is written
/// as a quoted string, as the TypeScript side does (it also warns on the
/// console, which has no counterpart in a file).
pub(crate) fn enum_token(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed == "*" {
        return "*".to_string();
    }
    let symbol = trimmed.strip_prefix('.').unwrap_or(trimmed);
    let symbol = symbol.strip_suffix('.').unwrap_or(symbol).trim().to_uppercase();
    if symbol.is_empty() || symbol == "$" {
        return "$".to_string();
    }
    let valid = symbol.chars().next().is_some_and(|c| c.is_ascii_uppercase())
        && symbol.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_');
    if !valid {
        return string_slot(trimmed);
    }
    format!(".{symbol}.")
}

fn is_enum_like(s: &str) -> bool {
    s.len() >= 3
        && s.starts_with('.')
        && s.ends_with('.')
        && s[1..s.len() - 1].chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// `s` as a reference is written, if it is one: `#0028` is record 28 (#14996).
pub(crate) fn reference_token(s: &str) -> Option<String> {
    let digits = s.strip_prefix('#')?;
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let id = digits.trim_start_matches('0');
    Some(format!("#{}", if id.is_empty() { "0" } else { id }))
}

/// `isCompleteStepNumericLiteral`: the whole of `s` is one STEP `REAL` or
/// `INTEGER` literal, by core's one numeric grammar. This was a port of the
/// regex `/^-?\d+(?:\.\d+)?(?:E[+-]?\d+)?$/i`, which refused `.5`, `+1`,
/// `1.E5`, `+1.` and `-0.`, so a slot already written that way was rewritten
/// quoted (F4 M-export-a, CORE-6).
pub(crate) fn is_step_number(s: &str) -> bool {
    ifc_lite_core::parser::step_numeric_literal_len(s.as_bytes()) == Some(s.len())
}

/// `serializeAttributeValue`: infer the token from the one it replaces.
fn attribute_value(value: &str, current_token: &str, notes: &mut Notes) -> String {
    let trimmed = value.trim();
    let current = current_token.trim();
    if current.len() >= 2 && current.starts_with('\'') && current.ends_with('\'') {
        return if value.is_empty() { "$".to_string() } else { quoted(value) };
    }
    if value.is_empty() {
        return "$".to_string();
    }
    if trimmed == "$" || trimmed == "*" {
        return trimmed.to_string();
    }
    if let Some(reference) = reference_token(trimmed) {
        return reference;
    }
    if is_enum_like(current) || is_enum_like(trimmed) {
        let inner = trimmed.strip_prefix('.').unwrap_or(trimmed);
        let inner = inner.strip_suffix('.').unwrap_or(inner);
        return format!(".{}.", inner.to_uppercase());
    }
    if matches!(current.to_ascii_uppercase().as_str(), ".T." | ".F." | ".U.") {
        return match trimmed.to_lowercase().as_str() {
            "true" | ".t." => ".T.".to_string(),
            "false" | ".f." => ".F.".to_string(),
            _ => ".U.".to_string(),
        };
    }
    if is_step_number(trimmed) && is_step_number(current) {
        // A literal `f64` cannot hold (`1.E400`) is no value: `$`.
        let Some(n) = ifc_lite_core::parse_step_real(trimmed.as_bytes()) else { return "$".to_string() };
        let real_slot = current.contains('.') || current.contains(['e', 'E']);
        if real_slot || n.fract() != 0.0 {
            return format_step_real(n);
        }
        let token = integral_token(n);
        // A long whole number loses digits a double cannot hold.
        if step_integer(n).is_some() {
            note(notes, &Value::from(value), &token);
        }
        return token;
    }
    quoted(value)
}

/// `serializeNamedAttribute`. `None` is a refusal (with the reason recorded in
/// `reason` when supplied): a REAL/whole slot handed text that is not a number,
/// or a SELECT of measures handed an ambiguous or invalid value (#14985).
/// An error is a number no whole one can be written for. `name` is the
/// attribute that was set: `index` can be the place of another one in its
/// schema, and that one is not rounded.
#[allow(clippy::too_many_arguments)]
pub(crate) fn named_attribute(
    upper: &str,
    name: &str,
    index: usize,
    value: &str,
    current: &str,
    to: WriteAs,
    notes: &mut Notes,
    reason: &mut Option<String>,
) -> Result<Option<String>, super::values::Unwritable> {
    // Aggregate shape takes precedence over scalar and SELECT formatting (#15337).
    let column = mask_column(to.schema);
    if let Some((_, _, masks)) = row(upper).filter(|r| has(r.2.aggregates[column], index)) {
        let points = upper == "IFCOFFSETCURVEBYDISTANCES" && index == 1;
        if !points && has(masks.ref_lists[column], index) {
            let written = super::ref_lists::ref_list_slot(value);
            if written.is_none() { *reason = Some(super::ref_lists::invalid_ref_list(value)); }
            return Ok(written);
        }
        *reason = Some(if (points || has(masks.reals[column], index)) && !super::jsval::js_to_number(&Value::from(value.trim())).is_finite() {
            not_a_number(value, true)
        } else {
            format!("{} is not a STEP list; use a positional array", Value::from(value))
        });
        return Ok(None);
    }
    if is_enum_slot(upper, index, to.schema) {
        return Ok(Some(enum_token(value)));
    }
    if is_string_slot(upper, index, to.schema) {
        return Ok(Some(string_slot(value)));
    }
    match super::select_named::named_select(upper, index, value, to, notes)? {
        super::select_named::NamedSelect::Written(tok) => return Ok(Some(tok)),
        super::select_named::NamedSelect::Rejected(msg) => {
            *reason = Some(msg);
            return Ok(None);
        }
        super::select_named::NamedSelect::NotNumericSelect => {}
    }
    if is_real_slot(upper, index, to.schema) {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            return Ok(Some("$".to_string()));
        }
        let n = super::jsval::js_to_number(&Value::String(trimmed.to_string()));
        let written = to_step_real(n).ok();
        if written.is_none() {
            *reason = Some(not_a_number(value, true));
        }
        return Ok(written);
    }
    let whole = whole_slot(upper, index, to) == Some(Whole::Scalar);
    // Before IFC4X3 a count may have a fraction, but it is a number there too.
    if (whole || COUNT_SLOTS.contains(&(upper, index))) && attr_index(upper, name, to.schema) == Some(index) {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            return Ok(Some("$".to_string()));
        }
        if trimmed == "$" || trimmed == "*" {
            return Ok(Some(trimmed.to_string()));
        }
        // Text is refused as in a REAL slot, and the slot stays as it was (#15053).
        if !is_step_number(trimmed) {
            *reason = Some(not_a_number(value, false));
            return Ok(None);
        }
        if !whole {
            // No double holds `1e400`: refused, as in a REAL slot.
            if ifc_lite_core::parse_step_real(trimmed.as_bytes()).is_none() {
                *reason = Some(not_a_number(value, false));
                return Ok(None);
            }
            // Only a number tells how to write another one: `$` would have it quoted.
            return Ok(Some(attribute_value(value, if is_step_number(current.trim()) { current } else { "0." }, notes)));
        }
        let digits = integer_digits(&Value::from(trimmed))?;
        note(notes, &Value::from(value), &digits);
        return Ok(Some(digits));
    }
    Ok(Some(attribute_value(value, current, notes)))
}

/// The argument list of a record, split for by-index writes, with the frame
/// that bounds it.
pub(crate) fn split_record(text: &str) -> Option<(RecordFrame, Vec<String>)> {
    let frame = record_frame(text)?;
    let args = split_args(frame.args(text))?;
    Some((frame, args))
}

/// `argumentListScans`: a line that declares no entity instance is not
/// "unreadable"; one that does (`#N=`) and is not a whole record the frame
/// reads (a complex instance, a non-ASCII byte in its head, no `;`), or whose
/// list does not split, is (#7682).
pub(crate) fn argument_list_scans(text: &str) -> bool {
    match record_frame(text) {
        Some(frame) => split_args(frame.args(text)).is_some(),
        None => !opens_record(text),
    }
}

/// `notANumber`: why [`named_attribute`] or a numeric positional/creation slot refuses a value.
pub(crate) fn not_a_number(value: &str, real: bool) -> String {
    not_a_number_value(&Value::from(value), real)
}

pub(crate) fn not_a_number_value(value: &Value, real: bool) -> String {
    format!("{value} is not a number and the slot {}", if real { "is REAL-typed" } else { "holds numbers only" })
}

/// `noSuchAttribute`: why a name `upper` does not have in `schema` is not written.
pub(crate) fn no_such_attribute(value: &str, upper: &str, schema: &str) -> String {
    let class = ifc_lite_core::IfcType::from_str(upper);
    format!("{} has no place, because {} has no such attribute in {schema}", Value::from(value), class.name())
}

/// `applyAttributeMutations`: the text, and each attribute it refused with the reason.
pub(crate) fn apply_named(
    text: &str,
    upper: &str,
    edits: &[(String, String)],
    to: WriteAs,
    is_text: &dyn Fn(&str) -> bool,
    rounded: &mut Rounded,
) -> (String, Vec<(String, String)>) {
    let Some((frame, mut args)) = split_record(text) else { return (text.to_string(), Vec::new()) };
    let lookup_schema = match to.schema {
        "IFC2X3" | "IFC4" | "IFC4X3" => to.schema,
        _ => "",
    };
    let mut changed = false;
    let mut rejected = Vec::new();
    for (name, value) in edits {
        let Some(index) = attr_index(upper, name, lookup_schema) else {
            rejected.push((name.clone(), no_such_attribute(value, upper, to.schema)));
            continue;
        };
        if index >= args.len() {
            continue;
        }
        // An edit the georeferencing writer marked as text is written as a quoted string, whatever the text looks like.
        let mut reason = None;
        match rounded.slot(index, |notes| if is_text(name) { Ok(Some(quoted(value))) } else { named_attribute(upper, name, index, value, &args[index], to, notes, &mut reason) }) {
            Some(serialized) => {
                args[index] = serialized;
                changed = true;
            }
            None => rejected.push((name.clone(), reason.unwrap_or_else(|| not_a_number(value, is_real_slot(upper, index, to.schema))))),
        }
    }
    if !changed { return (text.to_string(), rejected); }
    (frame.with_args(text, &args.join(",")), rejected)
}

/// `applyPositionalMutations`: every in-range slot is rewritten, in the order
/// the edits were queued. Returns the text and any numeric-slot refusals.
pub(crate) fn apply_positional(
    text: &str, upper: &str, positionals: &[(usize, Value)], to: WriteAs, rounded: &mut Rounded,
) -> (String, Vec<(String, String)>) {
    let Some((frame, mut args)) = split_record(text) else { return (text.to_string(), Vec::new()) };
    let names = schema_names(upper, to.schema);
    let mut changed = false;
    let mut rejected = Vec::new();
    for (index, value) in positionals {
        if *index >= args.len() { continue; }
        let mut bad = None;
        match rounded.slot(*index, |notes| super::values::positional_override(upper, *index, value, &args[*index], to, notes, &mut bad)) {
            Some(token) => { args[*index] = token; changed = true; }
            None => if let Some(val) = bad {
                let name = names.get(*index).map_or_else(|| index.to_string(), |n| (*n).to_string());
                rejected.push((name, not_a_number_value(&val, is_real_slot(upper, *index, to.schema))));
            },
        }
    }
    if !changed { return (text.to_string(), rejected); }
    (frame.with_args(text, &args.join(",")), rejected)
}

#[cfg(test)]
#[path = "attrs_tests.rs"]
mod tests;
