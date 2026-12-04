// SPDX-License-Identifier: MPL-2.0
//! A STEP record's content as a key, so the merge can tell whether a later
//! record that repeats an earlier model's GlobalId is the same record (#12648).
//! The twin of `packages/export/src/merged-content-key.ts`; both normalise the
//! same way:
//!
//! - outside string literals, comments and whitespace are dropped and ASCII
//!   letters upper-cased (the type name, enumerations, typed-value names);
//! - string literals are kept exactly;
//! - every reference `#n` and every unset `$` become one placeholder, so
//!   references count as positions only. A `$` against a `#n` placement or
//!   representation still matches, which the TypeScript shape adoption of
//!   #12265 depends on;
//! - numbers are compared by value, so `1.`, `1.0` and `1.E0` match;
//! - one exception to positions only: in a property set definition
//!   ([`has_keyed_members`]), a reference inside a list (`HasProperties`,
//!   `Quantities`) is replaced by its member's own key, one level deep, in
//!   list order. A set's own record does not change when a property value is
//!   edited; its members do.
//!
//! Known limitation: beyond that one level, references are positions only, so
//! an edit inside any other referenced record (a placement's point, a
//! representation's items) does not change the referencing record's key.
//!
//! The key is read from SOURCE bytes on both sides. The earlier record's
//! written text has been remapped, rescaled or converted, so it is never
//! compared.

use std::cell::RefCell;
use std::fmt::Write as _;

use ifc_lite_core::step_encoding::step_string_literal_end;
use ifc_lite_core::IfcType;

/// What a reference and an unset value both become.
const PLACEHOLDER: &str = "#";
/// What a member reference with no record becomes.
const MISSING_MEMBER: &str = "#?";

/// Resolves a local id to its record's source bytes, in the same model.
pub(super) type Members<'m> = &'m dyn Fn(u32) -> Option<&'m [u8]>;

/// Property set definitions (IfcPropertySet, IfcElementQuantity, ...): their
/// list members are keyed by content. TypeScript: `hasKeyedMembers`.
pub(super) fn has_keyed_members(type_upper: &str) -> bool {
    IfcType::from_str(type_upper).is_subtype_of(IfcType::IfcPropertySetDefinition)
}

/// The content key of one STEP record (`#n=TYPE(...);`) of type `type_upper`,
/// normalised as the module doc says. `members` resolves the list members of
/// a property set definition.
pub(super) fn content_key(type_upper: &str, record: &[u8], members: Members<'_>) -> String {
    normalise(record, has_keyed_members(type_upper).then_some(members))
}

/// The ids a property set definition's lists name: what [`content_key`] will
/// ask `members` for. Empty for any other type.
pub(super) fn member_ids(type_upper: &str, record: &[u8]) -> Vec<u32> {
    if !has_keyed_members(type_upper) {
        return Vec::new();
    }
    let ids = RefCell::new(Vec::new());
    normalise(record, Some(&|id| {
        ids.borrow_mut().push(id);
        None
    }));
    ids.into_inner()
}

fn is_word(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

/// The length of the number at the start of `bytes`
/// (`[+-]?\d+(\.\d*)?([eE][+-]?\d+)?`), or 0.
fn number_len(bytes: &[u8]) -> usize {
    let digits = |from: usize| bytes[from..].iter().take_while(|b| b.is_ascii_digit()).count();
    let sign = usize::from(matches!(bytes.first(), Some(b'+' | b'-')));
    let whole = digits(sign);
    if whole == 0 {
        return 0;
    }
    let mut end = sign + whole;
    if bytes.get(end) == Some(&b'.') {
        end += 1 + digits(end + 1);
    }
    if matches!(bytes.get(end), Some(b'e' | b'E')) {
        let exp_sign = usize::from(matches!(bytes.get(end + 1), Some(b'+' | b'-')));
        let exp = digits(end + 1 + exp_sign);
        if exp > 0 {
            end += 1 + exp_sign + exp;
        }
    }
    end
}

fn normalise(record: &[u8], members: Option<Members<'_>>) -> String {
    // Lossy, as the TypeScript twin decodes the source as UTF-8.
    let text = String::from_utf8_lossy(record);
    let bytes = text.as_bytes();
    let (mut out, mut depth, mut i) = (String::with_capacity(bytes.len()), 0i32, 0usize);
    while i < bytes.len() {
        let byte = bytes[i];
        if byte == b'\'' {
            let stop = step_string_literal_end(bytes, i).unwrap_or(bytes.len());
            out.push_str(&text[i..stop]);
            i = stop;
        } else if byte == b'/' && bytes.get(i + 1) == Some(&b'*') {
            i = text[i + 2..].find("*/").map_or(bytes.len(), |close| i + 2 + close + 2);
        } else if matches!(byte, b' ' | b'\t'..=b'\r') {
            i += 1;
        } else if byte == b'$' {
            out.push_str(PLACEHOLDER);
            i += 1;
        } else if byte == b'#' && bytes.get(i + 1).is_some_and(u8::is_ascii_digit) {
            let start = i + 1;
            i = start + bytes[start..].iter().take_while(|b| b.is_ascii_digit()).count();
            match members.filter(|_| depth >= 2) {
                None => out.push_str(PLACEHOLDER),
                Some(members) => match text[start..i].parse::<u32>().ok().and_then(members) {
                    Some(member) => {
                        let _ = write!(out, "#{{{}}}", normalise(member, None));
                    }
                    None => out.push_str(MISSING_MEMBER),
                },
            }
        } else {
            let len = if i > 0 && is_word(bytes[i - 1]) { 0 } else { number_len(&bytes[i..]) };
            if let Some(value) = (len > 0).then(|| text[i..i + len].parse::<f64>().ok()).flatten() {
                let value = if value == 0.0 { 0.0 } else { value }; // `-0.` is `0.`
                let _ = write!(out, "{value}");
                i += len;
            } else {
                match byte {
                    b'(' => depth += 1,
                    b')' => depth -= 1,
                    _ => {}
                }
                let ch = text[i..].chars().next().unwrap_or('\u{fffd}');
                out.push(ch.to_ascii_uppercase());
                i += ch.len_utf8();
            }
        }
    }
    out
}

#[cfg(test)]
#[path = "content_key_tests.rs"]
mod content_key_tests;
