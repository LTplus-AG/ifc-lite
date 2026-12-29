// SPDX-License-Identifier: MPL-2.0
//! Named string edits targeting scalar SELECT slots that admit numeric/measure
//! defined types (`select-qualification.ts`'s `serializeNamedSelectSlot`, #14985).

use ifc_lite_core::step_encoding::step_string_literal_end;
use serde_json::Value;

use crate::generated::step_log_tables::{SELECT_ENTITY_BEARING, SELECT_LEAVES, SELECT_SLOTS};

use super::attrs::is_step_number;
use super::counts::WriteAs;
use super::rounded::Notes;
use super::values::{typed_marker_in, Unwritable};

pub(super) enum NamedSelect {
    NotNumericSelect,
    Written(String),
    Rejected(String),
}

fn needs_member_type(value: &str, select: &str) -> String {
    format!("{} needs a member type for {select}", Value::from(value))
}

pub(super) fn invalid_member(value: &str, select: &str) -> String {
    format!("{} is not a valid member of {select}", Value::from(value))
}

pub(super) fn schema_bit(schema: &str) -> u8 {
    match schema {
        "IFC2X3" => 1,
        "IFC4X3" => 4,
        _ => 2,
    }
}

pub(super) fn has_entity_member(select: &str, bit: u8) -> bool {
    SELECT_ENTITY_BEARING
        .binary_search_by(|r| r.0.cmp(select))
        .ok()
        .is_some_and(|i| (SELECT_ENTITY_BEARING[i].1 & bit) != 0)
}

pub(super) fn normalize_ref(trimmed: &str) -> String {
    let digits = trimmed[1..].trim_start_matches('0');
    if digits.is_empty() {
        "#0".to_string()
    } else {
        format!("#{digits}")
    }
}

fn is_valid_step_string(inner: &str) -> bool {
    let bytes = inner.as_bytes();
    bytes.first() == Some(&b'\'')
        && !bytes.contains(&b'\r')
        && !bytes.contains(&b'\n')
        && step_string_literal_end(bytes, 0) == Some(bytes.len())
}

fn is_valid_step_binary(inner: &str) -> bool {
    let bytes = inner.as_bytes();
    bytes.len() >= 3
        && bytes[0] == b'"'
        && bytes[bytes.len() - 1] == b'"'
        && matches!(bytes[1], b'0'..=b'3')
        && bytes[2..bytes.len() - 1].iter().all(u8::is_ascii_hexdigit)
}

fn is_ident(s: &str) -> bool {
    let mut chars = s.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn parse_explicit(
    select: &str,
    value: &str,
    trimmed: &str,
    leaves: &[(&str, &str)],
    to: WriteAs,
    notes: &mut Notes,
) -> Result<Option<NamedSelect>, Unwritable> {
    let Some((raw_type, rest)) = trimmed.split_once('(') else {
        return Ok(None);
    };
    let Some(raw_inner) = rest.strip_suffix(')') else {
        return Ok(None);
    };
    let raw_type = raw_type.trim_end();
    if !is_ident(raw_type) {
        return Ok(None);
    }
    let upper_type = raw_type.to_ascii_uppercase();
    let matched = leaves.iter().find(|(m, _)| m.eq_ignore_ascii_case(&upper_type)).copied();
    let Some((member, base)) = matched else {
        let looks_ifc = upper_type.starts_with("IFC")
            && upper_type.len() > 3
            && upper_type[3..].bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_');
        return Ok(looks_ifc.then(|| NamedSelect::Rejected(invalid_member(value, select))));
    };
    let inner = raw_inner.trim();
    match base {
        "REAL" | "NUMBER" | "INTEGER" => {
            if !is_step_number(inner) {
                return Ok(Some(NamedSelect::Rejected(invalid_member(value, select))));
            }
            let Some(n) = ifc_lite_core::parse_step_real(inner.as_bytes()) else {
                return Ok(Some(NamedSelect::Rejected(invalid_member(value, select))));
            };
            let arg = if base == "REAL" { Value::from(n) } else { Value::from(inner) };
            Ok(Some(NamedSelect::Written(typed_marker_in(member, &arg, to, notes)?)))
        }
        "BOOLEAN" | "LOGICAL" => match inner.to_ascii_uppercase().as_str() {
            ".T." | "TRUE" => Ok(Some(NamedSelect::Written(format!("{upper_type}(.T.)")))),
            ".F." | "FALSE" => Ok(Some(NamedSelect::Written(format!("{upper_type}(.F.)")))),
            ".U." | "UNKNOWN" if base == "LOGICAL" => {
                Ok(Some(NamedSelect::Written(format!("{upper_type}(.U.)"))))
            }
            _ => Ok(Some(NamedSelect::Rejected(invalid_member(value, select)))),
        },
        "STRING" => {
            if is_valid_step_string(inner) {
                Ok(Some(NamedSelect::Written(format!("{upper_type}({inner})"))))
            } else {
                Ok(Some(NamedSelect::Rejected(invalid_member(value, select))))
            }
        }
        "BINARY" => {
            if is_valid_step_binary(inner) {
                Ok(Some(NamedSelect::Written(format!("{upper_type}({})", inner.to_ascii_uppercase()))))
            } else {
                Ok(Some(NamedSelect::Rejected(invalid_member(value, select))))
            }
        }
        _ => Ok(Some(NamedSelect::Rejected(invalid_member(value, select)))),
    }
}

pub(super) fn qualifying_member<'a>(leaves: &[(&'a str, &str)], families: &[&str]) -> Option<&'a str> {
    for family in families {
        let mut found = None;
        let mut count = 0usize;
        for (member, base) in leaves {
            if base == family {
                found = Some(*member);
                count += 1;
            }
        }
        if count == 1 {
            return found;
        }
        if count > 1 {
            return None;
        }
    }
    None
}

pub(super) fn is_ref(trimmed: &str) -> bool {
    trimmed.len() >= 2 && trimmed.starts_with('#') && trimmed[1..].bytes().all(|b| b.is_ascii_digit())
}

pub(super) fn is_enum_token(trimmed: &str) -> bool {
    trimmed.len() >= 3
        && trimmed.starts_with('.')
        && trimmed.ends_with('.')
        && trimmed[1..trimmed.len() - 1]
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

pub(super) fn select_name(upper: &str, index: usize, bit: u8) -> Option<&'static str> {
    SELECT_SLOTS
        .iter()
        .find(|r| r.0 == upper && usize::from(r.1) == index && (r.3 & bit) != 0)
        .map(|r| r.2)
}

pub(super) fn select_leaves(select: &str, bit: u8) -> Vec<(&'static str, &'static str)> {
    SELECT_LEAVES
        .iter()
        .filter(|r| r.0 == select && (r.3 & bit) != 0)
        .map(|r| (r.1, r.2))
        .collect()
}

pub(super) fn is_qualifiable_string(s: &str) -> bool {
    let t = s.trim();
    t != "$" && t != "*" && !is_ref(t) && !is_enum_token(t)
}

/// Whether slot `index` of class `upper` holds a SELECT in `schema`.
pub(super) fn is_select_slot(upper: &str, index: usize, schema: &str) -> bool {
    select_name(upper, index, schema_bit(schema)).is_some()
}

pub(super) fn is_numeric_base(base: &str) -> bool {
    matches!(base, "REAL" | "NUMBER" | "INTEGER")
}

/// The attributes no schema declares OPTIONAL whose SELECT holds measures and no text: `(class, slot, schemas)`,
/// with the schema bits of `SELECT_SLOTS`. These have no unset form (`isOptionalSlot`), so blank text is refused.
/// It clears any other measure.
const REQUIRED_MEASURES: &[(&str, usize, u8)] = &[
    ("IFCCURVESEGMENT", 2, 4),
    ("IFCCURVESEGMENT", 3, 4),
    ("IFCFILLAREASTYLEHATCHING", 1, 7),
    ("IFCPOINTBYDISTANCEEXPRESSION", 0, 4),
];

/// `serializeNamedSelectSlot`.
pub(super) fn named_select(
    upper: &str,
    index: usize,
    value: &str,
    to: WriteAs,
    notes: &mut Notes,
) -> Result<NamedSelect, Unwritable> {
    let bit = schema_bit(to.schema);
    let Some(select) = select_name(upper, index, bit) else {
        return Ok(NamedSelect::NotNumericSelect);
    };
    let leaves = select_leaves(select, bit);
    let has_numeric = leaves.iter().any(|(_, b)| is_numeric_base(b));
    if !has_numeric {
        return Ok(NamedSelect::NotNumericSelect);
    }

    let trimmed = value.trim();
    if trimmed.is_empty() && REQUIRED_MEASURES.iter().any(|r| r.0 == upper && r.1 == index && (r.2 & bit) != 0) {
        return Ok(NamedSelect::Rejected(invalid_member(value, select)));
    }
    if trimmed.is_empty() || trimmed == "$" {
        return Ok(NamedSelect::Written("$".to_string()));
    }
    if trimmed == "*" {
        return Ok(NamedSelect::Written("*".to_string()));
    }
    if is_ref(trimmed) {
        return if has_entity_member(select, bit) {
            Ok(NamedSelect::Written(normalize_ref(trimmed)))
        } else {
            Ok(NamedSelect::Rejected(invalid_member(value, select)))
        };
    }
    if let Some(explicit) = parse_explicit(select, value, trimmed, &leaves, to, notes)? {
        return Ok(explicit);
    }
    if is_step_number(trimmed) {
        let Some(n) = ifc_lite_core::parse_step_real(trimmed.as_bytes()) else {
            return Ok(NamedSelect::Rejected(invalid_member(value, select)));
        };
        let Some(member) = qualifying_member(&leaves, &["REAL", "NUMBER", "INTEGER"]) else {
            return Ok(NamedSelect::Rejected(needs_member_type(value, select)));
        };
        return Ok(NamedSelect::Written(typed_marker_in(member, &Value::from(n), to, notes)?));
    }

    let upper_val = trimmed.to_ascii_uppercase();
    let has_bool_or_logical = leaves.iter().any(|(_, b)| matches!(*b, "BOOLEAN" | "LOGICAL"));
    if has_bool_or_logical || matches!(upper_val.as_str(), ".T." | ".F." | ".U.") {
        match upper_val.as_str() {
            ".T." | "TRUE" | ".F." | "FALSE" => {
                let bool_val = matches!(upper_val.as_str(), ".T." | "TRUE");
                return match qualifying_member(&leaves, &["BOOLEAN", "LOGICAL"]) {
                    Some(member) => Ok(NamedSelect::Written(typed_marker_in(
                        member,
                        &Value::Bool(bool_val),
                        to,
                        notes,
                    )?)),
                    None => Ok(NamedSelect::Rejected(invalid_member(value, select))),
                };
            }
            ".U." | "UNKNOWN" => {
                let logicals: Vec<&str> =
                    leaves.iter().filter(|(_, b)| *b == "LOGICAL").map(|(m, _)| *m).collect();
                return match logicals.as_slice() {
                    [one] => Ok(NamedSelect::Written(format!("{}(.U.)", one.to_ascii_uppercase()))),
                    _ => Ok(NamedSelect::Rejected(invalid_member(value, select))),
                };
            }
            _ => {}
        }
    }

    if !is_enum_token(trimmed) {
        if let Some(member) = qualifying_member(&leaves, &["STRING", "BINARY"]) {
            return Ok(NamedSelect::Written(typed_marker_in(
                member,
                &Value::from(value),
                to,
                notes,
            )?));
        }
    }
    Ok(NamedSelect::Rejected(invalid_member(value, select)))
}
