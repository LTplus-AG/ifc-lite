// SPDX-License-Identifier: MPL-2.0
//! A STEP record's content as a key, so the merge can tell whether a later
//! record that repeats an earlier model's GlobalId is the same record (#12648).
//! The twin of `packages/export/src/merged-content-key.ts`; both normalise the
//! same way:
//!
//! - outside string literals, comments and whitespace are dropped and ASCII
//!   letters upper-cased (the type name, enumerations, typed-value names);
//! - string literals are compared by their decoded text (core's
//!   [`decode_step_literal`]), so `\X2\00FC\X0\`, `\X\FC` and a raw `ü`
//!   match; the text itself is kept exactly, case included;
//! - every reference `#n` and every unset `$` become one placeholder, so
//!   references count as positions only. A `$` against a `#n` placement or
//!   representation still matches, which the TypeScript shape adoption of
//!   #12265 depends on;
//! - numbers are read by core's one STEP literal reader ([`read_step_number`])
//!   and compared by value, so `1.`, `1.0` and `1.E0` match, as do `.5` and
//!   `0.5`;
//! - one exception to positions only: in a property set definition
//!   ([`has_keyed_members`]), a reference inside a list (`HasProperties`,
//!   `Quantities`) is replaced by its member's own key, one level deep, in
//!   list order. A set's own record does not change when a property value is
//!   edited; its members do. The member keys of each list are sorted, as
//!   `HasProperties` and `Quantities` are SETs; a property set definition's
//!   rare LIST attribute is therefore compared as a set too.
//!
//! Known limitation: beyond that one level, references are positions only, so
//! an edit inside any other referenced record (a placement's point, a
//! representation's items) does not change the referencing record's key.
//!
//! The key is read from SOURCE bytes on both sides. The earlier record's
//! written text has been remapped, rescaled or converted, so it is never
//! compared.

use std::fmt::Write as _;

use ifc_lite_core::parser::{read_step_number, skip_step_trivia, StepNumber, StepRecord};
use ifc_lite_core::step_encoding::{decode_step_literal, step_string_literal_end};
use ifc_lite_core::IfcType;

/// What a reference and an unset value both become.
const PLACEHOLDER: &str = "#";
/// What a member reference with no record becomes.
const MISSING_MEMBER: &str = "#?";

/// Resolves a local id to its record's source bytes, in the same model.
pub(super) type Members<'m> = &'m dyn Fn(u32) -> Option<&'m [u8]>;

/// Property set definitions (IfcPropertySet, IfcElementQuantity, ...): their
/// list members are keyed by content. TypeScript: `hasKeyedMembers`. Not
/// cached, unlike the twin: `IfcType::from_str` is a perfect-hash lookup and
/// `is_subtype_of` an allocation-free walk of the enum's parents.
fn has_keyed_members(keyword: &str) -> bool {
    IfcType::from_str(keyword).is_subtype_of(IfcType::IfcPropertySetDefinition)
}

/// The content key of one STEP record (`#n=TYPE(...);`), normalised as the
/// module doc says. `members` resolves the list members of a property set
/// definition.
pub(super) fn content_key(record: &[u8], members: Members<'_>) -> String {
    let keyed = StepRecord::parse(record).and_then(|r| r.keyword()).is_some_and(has_keyed_members);
    normalise(record, keyed.then_some(members))
}

fn is_word(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn normalise(record: &[u8], members: Option<Members<'_>>) -> String {
    // Lossy, as the TypeScript twin decodes the source as UTF-8.
    let text = String::from_utf8_lossy(record);
    let bytes = text.as_bytes();
    let (mut out, mut depth, mut i) = (String::with_capacity(bytes.len()), 0i32, 0usize);
    // A property set definition's member list, sorted when it closes.
    let (mut set, mut set_start): (Option<Vec<String>>, usize) = (None, 0);
    while i < bytes.len() {
        let byte = bytes[i];
        let past = skip_step_trivia(bytes, i).unwrap_or(bytes.len()); // an unclosed comment runs to the end
        if past != i {
            i = past;
        } else if byte == b'\'' {
            let stop = step_string_literal_end(bytes, i).unwrap_or(bytes.len());
            match decode_step_literal(&bytes[i..stop]) {
                Some(decoded) => {
                    let _ = write!(out, "'{}'", decoded.replace('\'', "''"));
                }
                None => out.push_str(&text[i..stop]), // unclosed: runs to the end
            }
            i = stop;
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
        } else if let Some((number, len)) = (i == 0 || !is_word(bytes[i - 1])).then(|| read_step_number(&bytes[i..])).flatten() {
            let value = match number {
                StepNumber::Integer(n) => n as f64,
                StepNumber::Real(r) => r,
                // `1.E400`: overflows as the TypeScript twin's `Number` does.
                StepNumber::Unrepresentable(raw) => text[i..i + raw.len()].parse().unwrap_or(f64::NAN),
            };
            let value = if value == 0.0 { 0.0 } else { value }; // `-0.` is `0.`
            let _ = write!(out, "{value}");
            i += len;
        } else if let Some(items) = set.as_mut().filter(|_| depth == 2 && matches!(byte, b',' | b')')) {
            // A SET member ends.
            items.push(out.split_off(set_start));
            if byte == b')' {
                items.sort_unstable();
                out.push_str(&items.join(","));
                out.push(')');
                set = None;
                depth -= 1;
            }
            i += 1;
        } else {
            match byte {
                b'(' => {
                    depth += 1;
                    if depth == 2 && members.is_some() {
                        set = Some(Vec::new());
                        set_start = out.len() + 1;
                    }
                }
                b')' => depth -= 1,
                _ => {}
            }
            let ch = text[i..].chars().next().unwrap_or('\u{fffd}');
            out.push(ch.to_ascii_uppercase());
            i += ch.len_utf8();
        }
    }
    out
}

#[cfg(test)]
#[path = "content_key_tests.rs"]
mod content_key_tests;
