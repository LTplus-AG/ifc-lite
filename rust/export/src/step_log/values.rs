// SPDX-License-Identifier: MPL-2.0
//! Attribute-value serializers for authored values (`step-serialization.ts`,
//! `select-qualification.ts`, `attribute-real-slots.ts`,
//! `step-attribute-serializers.ts`): what a positional edit or a created
//! entity's `IfcAttributeValue` is written as.
//!
//! Values arrive as JSON: `IfcAttributeValue` is `string | number | boolean |
//! null | { real } | { typed: { type, value } } | IfcAttributeValue[]`.
//! `importMutations` revives a non-finite marker only where it is a whole
//! `newValue`, so a marker INSIDE a list stays an object; `top` carries that
//! distinction.

use serde_json::Value;

use crate::generated::step_log_tables::{DEFINED_TYPE_BASES, SELECT_LEAVES, SELECT_SLOTS};
use crate::step_text::quoted;

use super::attrs::{is_real_slot, is_step_number};
use super::counts::{integer_digits, whole_slot};
use super::jsval::{integral_token, js_number_to_string, js_to_number, json_number, json_to_js_string, to_step_real};
use super::rounded::{note, Notes};

/// A value no STEP spelling exists for: a non-finite number where `$` is not a
/// legal reading, or an INTEGER of 1e21 or more.
#[derive(Debug)]
pub(crate) struct Unwritable(pub(crate) String);

/// `resolveExpressBase` for a defined type, keyed by the written `IFC…` token:
/// `IFCLENGTHMEASURE`, `LengthMeasure` and `IfcLengthMeasure` all write the
/// same token, so they take the same base. The table is PascalCase-sorted,
/// which is not case-insensitive order (`IfcPHMeasure` < `IfcParameterValue`),
/// hence the scan rather than a binary search.
fn express_base(token: &str) -> Option<&'static str> {
    DEFINED_TYPE_BASES.iter().find(|r| r.0.eq_ignore_ascii_case(token)).map(|r| r.1)
}

/// The base of a typed value's `token` in a file of `schema`: IFC4's, but for a
/// count, which is an INTEGER in IFC4X3 (#14817).
pub(crate) fn typed_base(token: &str, schema: &str) -> Option<&'static str> {
    if token == super::counts::COUNT_MEASURE && super::counts::are_whole(schema) {
        return Some("INTEGER");
    }
    express_base(token)
}

/// `coerceLogical`.
fn coerce_logical(value: &Value) -> Option<bool> {
    if let Some(b) = value.as_bool() {
        return Some(b);
    }
    if let Some(n) = json_number(value) {
        return Some(n != 0.0);
    }
    match json_to_js_string(value).trim().to_uppercase().as_str() {
        "TRUE" | ".T." | "T" | "1" => Some(true),
        "FALSE" | ".F." | "F" | "0" => Some(false),
        _ => None,
    }
}

/// `largeIntegerDigits`: INTEGER digits an `f64` cannot hold, which a copied
/// record or property carries as text and which are written as they stand.
pub(crate) fn large_integer_digits(value: &Value) -> Option<String> {
    let text = value.as_str()?;
    let digits = text.strip_prefix(['+', '-']).unwrap_or(text);
    let integer = !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit());
    // `!Number.isSafeInteger`: 2^53 and up.
    (integer && js_to_number(value).abs() >= 9_007_199_254_740_992.0).then(|| text.to_string())
}

/// `serializeTypedMarker`: `IFC<TYPE>(<inner>)`, the inner value written for
/// the type's EXPRESS base.
pub(crate) fn typed_marker(type_name: &str, value: &Value) -> Result<String, Unwritable> {
    // A property's value: `counts::property_token` names a rounded one.
    typed_marker_in(type_name, value, "IFC4", &mut Notes::new())
}

/// The `IFC…` token a `{ typed }` marker's type is written as.
pub(crate) fn typed_token(type_name: &str) -> String {
    let token = type_name.to_uppercase();
    if token.starts_with("IFC") { token } else { format!("IFC{token}") }
}

/// [`typed_marker`] with the type read in `schema`.
fn typed_marker_in(type_name: &str, value: &Value, schema: &str, notes: &mut Notes) -> Result<String, Unwritable> {
    let token = typed_token(type_name);
    // The token is written bare, outside any string quotes: a `(`, `;` or
    // newline in an untrusted `typed.type` would close the attribute list and
    // inject whole records into DATA (the class-name guard of EXPORT-STEP-26).
    if !super::entities::is_entity_name(&token) {
        return Err(Unwritable(format!("Cannot write {type_name:?} as a STEP type name: it is not an IFC identifier")));
    }
    let inner = match typed_base(&token, schema) {
        Some("REAL") => to_step_real(js_to_number(value))?,
        Some("NUMBER") => match large_integer_digits(value) {
            Some(digits) => digits,
            None => to_step_real(js_to_number(value))?,
        },
        Some("INTEGER") => whole_token(value, notes)?,
        Some("BOOLEAN") => if coerce_logical(value) == Some(true) { ".T." } else { ".F." }.to_string(),
        Some("LOGICAL") => match coerce_logical(value) {
            Some(true) => ".T.".to_string(),
            Some(false) => ".F.".to_string(),
            None => ".U.".to_string(),
        },
        Some("STRING") | Some("BINARY") => quoted(&json_to_js_string(value)),
        _ => match value {
            Value::Bool(b) => if *b { ".T." } else { ".F." }.to_string(),
            _ => match json_number(value) {
                Some(n) if n.is_finite() && n.fract() == 0.0 => integral_token(n),
                Some(n) => to_step_real(n)?,
                None => quoted(&json_to_js_string(value)),
            },
        },
    };
    Ok(format!("{token}({inner})"))
}

fn is_marker(value: &Value) -> bool {
    matches!(value, Value::Object(m) if m.contains_key("real") || m.contains_key("typed"))
}

/// A number as `typeof === 'number'` sees it: a JSON number, or (only as a
/// whole value) the non-finite marker.
fn as_number(value: &Value, top: bool) -> Option<f64> {
    match value {
        Value::Number(n) => n.as_f64(),
        Value::Object(_) if top => json_number(value),
        _ => None,
    }
}

/// A value written as a whole number, rounded as the TypeScript writer does (#14819).
fn whole_token(value: &Value, notes: &mut Notes) -> Result<String, Unwritable> {
    let digits = integer_digits(value)?;
    note(notes, value, &digits);
    Ok(digits)
}

/// How a slot writes its numbers (`SlotForm`): as each one is, as REAL
/// literals only, or as whole numbers only.
#[derive(Clone, Copy, PartialEq)]
enum Form {
    AsGiven,
    Real,
    Whole,
}

fn slot_form(real: bool, whole: bool) -> Form {
    if whole { Form::Whole } else if real { Form::Real } else { Form::AsGiven }
}

/// `serializeSlotValue(value, form)`.
fn step_value(value: &Value, form: Form, schema: &str, notes: &mut Notes) -> Result<String, Unwritable> {
    step_value_at(value, form, schema, notes, false, true)
}

fn step_value_at(value: &Value, form: Form, schema: &str, notes: &mut Notes, in_list: bool, top: bool) -> Result<String, Unwritable> {
    if value.is_null() {
        return Ok("$".to_string());
    }
    if let Some(b) = value.as_bool() {
        return Ok(if b { ".T." } else { ".F." }.to_string());
    }
    if let Some(n) = as_number(value, top) {
        if !n.is_finite() {
            if in_list {
                return Err(Unwritable(format!(
                    "Cannot write {} as a STEP list member: '$' omits a whole attribute and is not a legal list element",
                    js_number_to_string(n)
                )));
            }
            notes.push((js_number_to_string(n), None));
            return Ok("$".to_string());
        }
        match form {
            Form::Real => return to_step_real(n),
            Form::Whole => return whole_token(value, notes),
            Form::AsGiven => {}
        }
        return if n.fract() == 0.0 { Ok(integral_token(n)) } else { to_step_real(n) };
    }
    if let Value::Array(items) = value {
        let parts: Result<Vec<String>, Unwritable> =
            items.iter().map(|v| step_value_at(v, form, schema, notes, true, false)).collect();
        return Ok(format!("({})", parts?.join(",")));
    }
    if let Value::Object(m) = value {
        if let Some(real) = m.get("real") {
            return to_step_real(js_to_number(real));
        }
        if let Some(typed) = m.get("typed") {
            let ty = typed.get("type").map(json_to_js_string).unwrap_or_default();
            let inner = typed.get("value").cloned().unwrap_or(Value::Null);
            return typed_marker_in(&ty, &inner, schema, notes);
        }
        return Ok("'[object Object]'".to_string());
    }
    let text = json_to_js_string(value);
    let trimmed = text.trim();
    if form == Form::Whole && is_step_number(trimmed) {
        return whole_token(&Value::from(trimmed), notes);
    }
    if trimmed == "$" || trimmed == "*" {
        return Ok(trimmed.to_string());
    }
    if trimmed.len() >= 2 && trimmed.starts_with('#') && trimmed[1..].bytes().all(|b| b.is_ascii_digit()) {
        return Ok(trimmed.to_string());
    }
    if trimmed.len() >= 3
        && trimmed.starts_with('.')
        && trimmed.ends_with('.')
        && trimmed[1..trimmed.len() - 1].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Ok(trimmed.to_uppercase());
    }
    Ok(quoted(&text))
}

/// `serializeQualifiedSelectSlot`: a scalar in a SELECT slot written as the
/// one defined-type member of its value's family, when there is exactly one.
fn qualified_select(upper: &str, index: usize, value: &Value, schema: &str, notes: &mut Notes) -> Result<Option<String>, Unwritable> {
    let bit: u8 = match schema {
        "IFC2X3" => 1,
        "IFC4X3" => 4,
        _ => 2,
    };
    let Some(select) = SELECT_SLOTS
        .iter()
        .find(|r| r.0 == upper && usize::from(r.1) == index && (r.3 & bit) != 0)
        .map(|r| r.2)
    else {
        return Ok(None);
    };
    let families: &[&str] = match value {
        Value::Bool(_) => &["BOOLEAN", "LOGICAL"],
        Value::Number(n) if n.as_f64().is_some_and(f64::is_finite) => &["REAL", "NUMBER", "INTEGER"],
        Value::String(s) => {
            let t = s.trim();
            let is_ref = t.len() >= 2 && t.starts_with('#') && t[1..].bytes().all(|b| b.is_ascii_digit());
            let is_enum = t.len() >= 3
                && t.starts_with('.')
                && t.ends_with('.')
                && t[1..t.len() - 1].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
            if t == "$" || t == "*" || is_ref || is_enum {
                return Ok(None);
            }
            &["STRING", "BINARY"]
        }
        _ => return Ok(None),
    };
    let leaves: Vec<(&str, &str)> = SELECT_LEAVES
        .iter()
        .filter(|r| r.0 == select && (r.3 & bit) != 0)
        .map(|r| (r.1, r.2))
        .collect();
    for family in families {
        let matches: Vec<&str> = leaves.iter().filter(|(_, b)| b == family).map(|(m, _)| *m).collect();
        match matches.as_slice() {
            [one] => return typed_marker_in(one, value, schema, notes).map(Some),
            [] => continue,
            _ => return Ok(None),
        }
    }
    Ok(None)
}

/// `tokenIsRealLiteral`.
fn token_is_real_literal(token: &str) -> bool {
    let t = token.trim();
    let digits = t.strip_prefix(['+', '-']).unwrap_or(t);
    let (mantissa, exp) = match digits.find(['e', 'E']) {
        Some(i) => (&digits[..i], Some(&digits[i + 1..])),
        None => (digits, None),
    };
    let (int, frac) = match mantissa.split_once('.') {
        Some((a, b)) => (a, Some(b)),
        None => (mantissa, None),
    };
    let ok_int = !int.is_empty() && int.bytes().all(|b| b.is_ascii_digit());
    let ok_frac = frac.is_none_or(|f| f.bytes().all(|b| b.is_ascii_digit()));
    let ok_exp = exp.is_none_or(|e| {
        let e = e.strip_prefix(['+', '-']).unwrap_or(e);
        !e.is_empty() && e.bytes().all(|b| b.is_ascii_digit())
    });
    ok_int && ok_frac && ok_exp && (frac.is_some() || exp.is_some())
}

/// `serializePositionalOverride`. A number written as another, whole one is in `notes`.
pub(crate) fn positional_override(upper: &str, index: usize, value: &Value, current: &str, schema: &str, notes: &mut Notes) -> Result<String, Unwritable> {
    if is_marker(value) {
        return step_value(value, Form::AsGiven, schema, notes);
    }
    if let Some(q) = qualified_select(upper, index, value, schema, notes)? {
        return Ok(q);
    }
    let real = is_real_slot(upper, index, schema) || token_is_real_literal(current);
    step_value(value, slot_form(real, whole_slot(upper, index, schema).is_some()), schema, notes)
}

/// `serializeAttributeSlot`: one authored attribute of a created entity.
pub(crate) fn attribute_slot(upper: &str, index: usize, value: &Value, schema: &str, notes: &mut Notes) -> Result<String, Unwritable> {
    if is_marker(value) {
        return step_value(value, Form::AsGiven, schema, notes);
    }
    if let Some(q) = qualified_select(upper, index, value, schema, notes)? {
        return Ok(q);
    }
    let form = slot_form(is_real_slot(upper, index, schema), whole_slot(upper, index, schema).is_some());
    step_value(value, form, schema, notes).map_err(|e| Unwritable(format!("{upper} attribute {index}: {}", e.0)))
}
