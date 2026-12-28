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

use super::attrs::{is_real_slot, is_step_number, reference_token};
use super::counts::{integer_digits, whole_slot, WriteAs, COUNT_SLOTS};
use super::jsval::{integral_token, js_number_to_string, js_to_number, json_number, json_to_js_string, to_step_real};
use super::rounded::{note, Notes};

/// A value no STEP spelling exists for: a non-finite number where `$` is not a
/// legal reading, or an INTEGER of 1e21 or more.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Unwritable(pub(crate) String);

/// `resolveExpressBase` for a defined type, keyed by the written `IFC…` token:
/// `IFCLENGTHMEASURE`, `LengthMeasure` and `IfcLengthMeasure` all write the
/// same token, so they take the same base. The table is PascalCase-sorted,
/// which is not case-insensitive order (`IfcPHMeasure` < `IfcParameterValue`),
/// hence the scan rather than a binary search.
fn express_base(token: &str) -> Option<&'static str> {
    DEFINED_TYPE_BASES.iter().find(|r| r.0.eq_ignore_ascii_case(token)).map(|r| r.1)
}

/// The base of a typed value's `token`: IFC4's, but for a count, which is an
/// INTEGER in an IFC4X3 file (#14817).
fn typed_base(token: &str, whole_counts: bool) -> Option<&'static str> {
    if token == super::counts::COUNT_MEASURE && whole_counts {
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
    typed_marker_in(type_name, value, WriteAs::own("IFC4"), &mut Notes::new())
}

/// The `IFC…` token a `{ typed }` marker's type is written as.
pub(crate) fn typed_token(type_name: &str) -> String {
    let token = type_name.to_uppercase();
    if token.starts_with("IFC") { token } else { format!("IFC{token}") }
}

/// [`typed_marker`] in a record written as `to`.
pub(super) fn typed_marker_in(type_name: &str, value: &Value, to: WriteAs, notes: &mut Notes) -> Result<String, Unwritable> {
    let token = typed_token(type_name);
    // The token is written bare, outside any string quotes: a `(`, `;` or
    // newline in an untrusted `typed.type` would close the attribute list and
    // inject whole records into DATA (the class-name guard of EXPORT-STEP-26).
    if !super::entities::is_entity_name(&token) {
        return Err(Unwritable(format!("Cannot write {type_name:?} as a STEP type name: it is not an IFC identifier")));
    }
    // Indexed polycurve segments are aggregate SELECT members. Match
    // serializeTypedMarker, including Number.isSafeInteger (#15337).
    if let Value::Array(indices) = value {
        let valid_length = match token.as_str() {
            "IFCLINEINDEX" => indices.len() >= 2,
            "IFCARCINDEX" => indices.len() == 3,
            _ => false,
        };
        let invalid = || Unwritable(format!("Cannot write {token}: expected positive integer segment indices"));
        if !valid_length {
            return Err(invalid());
        }
        let mut parts = Vec::with_capacity(indices.len());
        for index in indices {
            let n = index.as_f64().filter(|n| n.fract() == 0.0 && *n > 0.0 && *n <= 9_007_199_254_740_991.0)
                .ok_or_else(invalid)?;
            parts.push(integral_token(n));
        }
        return Ok(format!("{token}(({}))", parts.join(",")));
    }
    let inner = match typed_base(&token, to.whole_counts) {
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

/// The text of a `{ literal }` marker (`stepString`): written quoted even where it reads like `#12`, `$` or `.T.`.
pub(crate) fn literal_text(value: &Value) -> Option<&str> {
    value.as_object()?.get("literal")?.as_str()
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
/// literals only, as whole numbers only, or as count numbers (IFC2X3/IFC4).
#[derive(Clone, Copy, PartialEq)]
enum Form {
    AsGiven,
    Real,
    Whole,
    Number,
}

impl Form {
    fn is_numeric(self) -> bool {
        self != Form::AsGiven
    }
}

fn slot_form(real: bool, whole: bool, number: bool) -> Form {
    if whole { Form::Whole } else if real { Form::Real } else if number { Form::Number } else { Form::AsGiven }
}

/// `serializeSlotValue(value, form)`. `Ok(None)` is a non-number refused by a numeric slot (#15069).
fn step_value(value: &Value, form: Form, to: WriteAs, notes: &mut Notes, rejected: &mut Option<Value>) -> Result<Option<String>, Unwritable> {
    step_value_at(value, form, to, notes, rejected, false, true)
}

fn step_value_at(value: &Value, form: Form, to: WriteAs, notes: &mut Notes, rejected: &mut Option<Value>, in_list: bool, top: bool) -> Result<Option<String>, Unwritable> {
    if value.is_null() {
        if form.is_numeric() && in_list {
            *rejected = Some(Value::Null);
            return Ok(None);
        }
        return Ok(Some("$".to_string()));
    }
    if let Some(b) = value.as_bool() {
        if form.is_numeric() {
            *rejected = Some(value.clone());
            return Ok(None);
        }
        return Ok(Some(if b { ".T." } else { ".F." }.to_string()));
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
            return Ok(Some("$".to_string()));
        }
        match form {
            Form::Real => return to_step_real(n).map(Some),
            Form::Whole => return whole_token(value, notes).map(Some),
            Form::AsGiven | Form::Number => {}
        }
        return if n.fract() == 0.0 { Ok(Some(integral_token(n))) } else { to_step_real(n).map(Some) };
    }
    if let Value::Array(items) = value {
        let mut parts = Vec::with_capacity(items.len());
        for v in items {
            let Some(part) = step_value_at(v, form, to, notes, rejected, true, false)? else {
                return Ok(None);
            };
            parts.push(part);
        }
        return Ok(Some(format!("({})", parts.join(","))));
    }
    if let Value::Object(m) = value {
        if let Some(real) = m.get("real") {
            return to_step_real(js_to_number(real)).map(Some);
        }
        if let Some(typed) = m.get("typed") {
            let ty = typed.get("type").map(json_to_js_string).unwrap_or_default();
            let inner = typed.get("value").cloned().unwrap_or(Value::Null);
            return typed_marker_in(&ty, &inner, to, notes).map(Some);
        }
        if let Some(literal) = m.get("literal") {
            if form.is_numeric() {
                *rejected = Some(literal.clone());
                return Ok(None);
            }
            return Ok(Some(quoted(&json_to_js_string(literal))));
        }
        if form.is_numeric() {
            *rejected = Some(Value::from("[object Object]"));
            return Ok(None);
        }
        return Ok(Some("'[object Object]'".to_string()));
    }
    let text = json_to_js_string(value);
    let trimmed = text.trim();
    if (trimmed == "$" || trimmed == "*") && !(form.is_numeric() && in_list) {
        return Ok(Some(trimmed.to_string()));
    }
    if form.is_numeric() {
        if is_step_number(trimmed) {
            if form == Form::Whole {
                return whole_token(&Value::from(trimmed), notes).map(Some);
            }
            if form == Form::Number {
                if let Some(digits) = large_integer_digits(&Value::from(trimmed)) {
                    return Ok(Some(digits));
                }
            }
            if let Some(n) = ifc_lite_core::parse_step_real(trimmed.as_bytes()) {
                return to_step_real(n).map(Some);
            }
        }
        *rejected = Some(Value::from(text));
        return Ok(None);
    }
    if let Some(reference) = reference_token(trimmed) {
        return Ok(Some(reference));
    }
    if trimmed.len() >= 3
        && trimmed.starts_with('.')
        && trimmed.ends_with('.')
        && trimmed[1..trimmed.len() - 1].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Ok(Some(trimmed.to_uppercase()));
    }
    Ok(Some(quoted(&text)))
}

/// `serializeQualifiedSelectSlot`: a scalar in a SELECT slot written as the
/// one defined-type member of its value's family, when there is exactly one.
fn qualified_select(upper: &str, index: usize, value: &Value, to: WriteAs, notes: &mut Notes) -> Result<Option<String>, Unwritable> {
    let bit: u8 = match to.schema {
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
            let is_enum = t.len() >= 3
                && t.starts_with('.')
                && t.ends_with('.')
                && t[1..t.len() - 1].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
            if t == "$" || t == "*" || reference_token(t).is_some() || is_enum {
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
            [one] => return typed_marker_in(one, value, to, notes).map(Some),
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
/// `Ok(None)` refuses a non-number in a numeric slot and records the bad value in `rejected`.
pub(crate) fn positional_override(upper: &str, index: usize, value: &Value, current: &str, to: WriteAs, notes: &mut Notes, rejected: &mut Option<Value>) -> Result<Option<String>, Unwritable> {
    if is_marker(value) {
        return step_value(value, Form::AsGiven, to, notes, rejected);
    }
    if let Some(q) = qualified_select(upper, index, value, to, notes)? {
        return Ok(Some(q));
    }
    let whole = whole_slot(upper, index, to).is_some();
    let real = !whole && (is_real_slot(upper, index, to.schema) || token_is_real_literal(current));
    let number = !whole && !real && COUNT_SLOTS.contains(&(upper, index));
    step_value(value, slot_form(real, whole, number), to, notes, rejected)
}

/// `serializeAttributeSlot`: one authored attribute of a created entity.
/// `Ok(None)` refuses a non-number in a numeric slot and records the bad value in `rejected`.
pub(crate) fn attribute_slot(upper: &str, index: usize, value: &Value, to: WriteAs, notes: &mut Notes, rejected: &mut Option<Value>) -> Result<Option<String>, Unwritable> {
    if is_marker(value) {
        return step_value(value, Form::AsGiven, to, notes, rejected);
    }
    if let Some(q) = qualified_select(upper, index, value, to, notes)? {
        return Ok(Some(q));
    }
    let whole = whole_slot(upper, index, to).is_some();
    let real = !whole && is_real_slot(upper, index, to.schema);
    let number = !whole && !real && COUNT_SLOTS.contains(&(upper, index));
    step_value(value, slot_form(real, whole, number), to, notes, rejected).map_err(|e| Unwritable(format!("{upper} attribute {index}: {}", e.0)))
}
