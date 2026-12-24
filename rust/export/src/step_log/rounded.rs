// SPDX-License-Identifier: MPL-2.0
//! The whole numbers written for an edited or created record that are not the
//! value given (#14870). The serializers note each one in the slot they write;
//! an edit of the slot replaces its notes. Twin of
//! `packages/export/src/rounded-records.ts`, with the comparison of
//! `changed-integer-values.ts`.

use serde_json::Value;

use super::attrs::schema_names;
use super::finished::Changed;
use super::jsval::{js_number_to_string, json_number};
use super::pass::Pass;
use super::values::Unwritable;

/// The values rounded in one slot: each as given, and the digits written, or
/// `None` for a number that is not finite, which leaves the slot without a value.
pub(crate) type Notes = Vec<(String, Option<String>)>;

/// `noteSlot`'s filter: keeps `value` if `digits` is another number.
pub(crate) fn note(notes: &mut Notes, value: &Value, digits: &str) {
    if !is_given(value, digits) {
        notes.push((shown(value), Some(digits.to_string())));
    }
}

/// A given value as a message shows it.
pub(crate) fn shown(value: &Value) -> String {
    json_number(value).map_or_else(|| value.to_string(), js_number_to_string)
}

/// `decimalKey`: the number decimal text states, spelled one way. Read from
/// the text, as a double cannot tell `1.00000000000000001` from 1.
fn decimal_key(text: &str) -> Option<(bool, String, i64)> {
    let text = text.trim();
    let unsigned = text.strip_prefix(['+', '-']).unwrap_or(text);
    let (mantissa, exponent) = match unsigned.split_once(['e', 'E']) {
        Some((mantissa, exponent)) => {
            let digits = exponent.strip_prefix(['+', '-']).unwrap_or(exponent);
            if !digits.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            (mantissa, exponent.parse::<i64>().ok()?)
        }
        None => (unsigned, 0),
    };
    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    let digits = format!("{whole}{fraction}");
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let digits = digits.trim_start_matches('0');
    if digits.is_empty() {
        return Some((false, String::new(), 0));
    }
    let key = digits.trim_end_matches('0');
    let shift = (digits.len() - key.len()) as i64 - fraction.len() as i64;
    Some((text.starts_with('-'), key.to_string(), exponent.checked_add(shift)?))
}

/// `isGivenValue`: whether the whole number `digits` is the value that was given.
pub(crate) fn is_given(value: &Value, digits: &str) -> bool {
    let Some(text) = value.as_str() else {
        return json_number(value).is_some_and(|given| digits.parse() == Ok(given));
    };
    if let Some(given) = decimal_key(text) {
        return decimal_key(digits) == Some(given);
    }
    // Text such as `0x10` is a number to JavaScript only.
    let text = text.trim().to_ascii_lowercase();
    let radix = [("0x", 16), ("0o", 8), ("0b", 2)].into_iter().find_map(|(prefix, radix)| Some((text.strip_prefix(prefix)?, radix)));
    radix.filter(|(number, _)| !number.starts_with('+'))
        .and_then(|(number, radix)| u128::from_str_radix(number, radix).ok())
        .is_some_and(|given| digits.parse() == Ok(given))
}

/// `changedValueMessage`.
pub(crate) fn message(place: &str, given: &str, digits: Option<&str>, holder: &str) -> String {
    match digits {
        Some(digits) => format!("{place}: {given} was written as {digits}, because this {holder} holds whole numbers only."),
        // Text is shown in quotes, so these are numbers.
        None if matches!(given, "Infinity" | "-Infinity" | "NaN") => format!("{place}: {given} is not a finite number, so the {holder} was written without a value."),
        None => format!("{place}: {given} cannot be written as a whole number, so the {holder} was written without a value."),
    }
}

/// `RoundedSlots`: the rounded values of one record, by the slot they were
/// written to, or why the value set there cannot be written.
#[derive(Debug, Clone, Default)]
pub(crate) struct Rounded(Vec<(usize, Result<Notes, Unwritable>)>);

impl Rounded {
    /// Slot `index` was written with `notes`, which replace what it held before.
    fn set(&mut self, index: usize, notes: Result<Notes, Unwritable>) {
        self.0.retain(|(slot, _)| *slot != index);
        if !matches!(&notes, Ok(notes) if notes.is_empty()) {
            self.0.push((index, notes));
        }
    }

    /// `noteSlot`: writes slot `index` with `serialize`. `None` is a refused
    /// edit, which leaves the slot as it is. A value that cannot be written is
    /// kept as its error, as a later edit may replace it (#15053):
    /// [`Self::refuse_unwritable`] has the last word.
    pub(crate) fn slot(&mut self, index: usize, serialize: impl FnOnce(&mut Notes) -> Result<Option<String>, Unwritable>) -> Option<String> {
        let mut notes = Notes::new();
        match serialize(&mut notes) {
            Ok(token) => {
                if token.is_some() {
                    self.set(index, Ok(notes));
                }
                token
            }
            Err(error) => {
                self.set(index, Err(error));
                // Never in a file: the record is refused unless the slot is written again.
                Some("*".to_string())
            }
        }
    }

    /// `refuseUnwritable`: refuses a record that still holds a value that
    /// cannot be written once all its edits are applied.
    pub(crate) fn refuse_unwritable(&self) -> Result<(), Unwritable> {
        self.0.iter().find_map(|(_, notes)| notes.as_ref().err()).map_or(Ok(()), |error| Err(error.clone()))
    }

    /// `retypeRoundedSlots`: in the slots a retype moves the attributes to; one
    /// the new class lacks is dropped.
    pub(crate) fn retyped(self, from: &str, to: &str, schema: &str) -> Self {
        // As in `retype_tokens`: without both layouts every argument stays in its slot.
        let (Some(before), Some(after)) = (super::retype::layout(schema, from), super::retype::layout(schema, to)) else { return self };
        Self(self.0.into_iter().filter_map(|(slot, notes)| {
            let name = before.get(slot)?;
            Some((after.iter().position(|other| other == name)?, notes))
        }).collect())
    }

    /// `noteRoundedRecord`: names the values in record `id`, which this export
    /// writes as class `upper`. [`Self::refuse_unwritable`] has passed.
    pub(crate) fn report(self, pass: &mut Pass<'_, '_>, id: u32, upper: &str) {
        let names = schema_names(upper, pass.schema);
        for (slot, notes) in self.0 {
            let attribute = names.get(slot).map_or_else(|| slot.to_string(), |name| (*name).to_string());
            let class = ifc_lite_core::IfcType::from_str(upper);
            let place = format!("Attribute {attribute} of #{id} ({})", class.name());
            pass.rounded.extend(notes.into_iter().flatten().map(|(given, digits)| Changed {
                record: id,
                attribute: attribute.clone(),
                message: message(&place, &given, digits.as_deref(), "attribute"),
                written: digits,
            }));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_given_value_is_compared_exactly_14870() {
        for (value, digits) in [
            (json!(3), "3"), (json!(3.0), "3"), (json!(-0.0), "0"), (json!("3"), "3"), (json!(" +3.0 "), "3"), (json!("30e-1"), "3"),
            (json!("0.3E1"), "3"), (json!("-0"), "0"), (json!("0x10"), "16"), (json!("0B11"), "3"), (json!("0o17"), "15"),
            (json!("9007199254740993"), "9007199254740993"), (json!("+9007199254740993"), "9007199254740993"), (json!("1200"), "1200"),
        ] {
            assert!(is_given(&value, digits), "{value} is {digits}");
        }
        for (value, digits) in [
            (json!(2.5), "3"), (json!("2.5"), "3"), (json!("1.00000000000000001"), "1"), (json!(""), "0"), (json!("  "), "0"),
            (json!(true), "1"), (json!(false), "0"), (json!("0x"), "0"), (json!("0x+3"), "3"), (json!("0x20000000000001"), "9007199254740992"),
            (json!("9007199254740993"), "9007199254740992"), (json!("-3"), "3"), (json!("1e99999999999999999999"), "1"), (json!("e1"), "0"),
        ] {
            assert!(!is_given(&value, digits), "{value} is not {digits}");
        }
    }

    #[test]
    fn an_edit_of_a_slot_replaces_its_notes_14870() {
        let mut rounded = Rounded::default();
        rounded.set(8, Ok(vec![("2.5".into(), Some("3".into()))]));
        rounded.set(9, Ok(vec![("1.5".into(), Some("2".into()))]));
        rounded.set(8, Ok(Notes::new()));
        assert_eq!(rounded.0, [(9, Ok(vec![("1.5".to_string(), Some("2".to_string()))]))]);
    }

    #[test]
    fn a_retype_moves_the_notes_with_the_attribute_14870() {
        let mut rounded = Rounded::default();
        rounded.set(8, Ok(vec![("2.5".into(), Some("3".into()))]));
        assert!(rounded.clone().retyped("IFCSTAIRFLIGHT", "IFCWALL", "IFC4").0.is_empty());
        assert_eq!(rounded.retyped("IFCSTAIRFLIGHT", "IFCSTAIRFLIGHT", "IFC4").0.len(), 1);
    }
}
