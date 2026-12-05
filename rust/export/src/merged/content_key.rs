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
//!   ([`keyed_kind`]), a reference inside a list (`HasProperties`,
//!   `Quantities`) is replaced by its member's own key, one level deep, in
//!   list order. A set's own record does not change when a property value is
//!   edited; its members do. The member keys of each list are sorted, as
//!   `HasProperties` and `Quantities` are SETs; a property set definition's
//!   rare LIST attribute is therefore compared as a set too;
//! - a type object's own property sets (`HasPropertySets`) are part of its
//!   content: each is replaced by the set's key, members included, and sorted.
//!   An edited type property set so keeps its type apart too, and the
//!   re-stamped type points at it rather than leaving it orphaned. The set's
//!   own GlobalId is left out, as some exporters mint a new one on every
//!   export; anything in that list but a property set definition is a
//!   position, so a type naming itself there cannot recurse.
//!
//! Known limitation: beyond those levels, references are positions only, so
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

/// Which references a record keys by content: none, every list member of a
/// property set definition, or a type object's `HasPropertySets`.
#[derive(Clone, Copy, PartialEq)]
enum Keyed {
    None,
    Members,
    TypeSets,
}

/// `HasPropertySets`, IfcTypeObject's sixth attribute in every schema.
pub(in crate::merged) const HAS_PROPERTY_SETS: usize = 5;

/// TypeScript: `keyedKind`. Not cached, unlike the twin: `IfcType::from_str`
/// is a perfect-hash lookup and `is_subtype_of` an allocation-free walk of
/// the enum's parents.
fn keyed_kind(keyword: &str) -> Keyed {
    let ty = IfcType::from_str(keyword);
    if ty.is_subtype_of(IfcType::IfcPropertySetDefinition) {
        Keyed::Members
    } else if ty.is_subtype_of(IfcType::IfcTypeObject) {
        Keyed::TypeSets
    } else {
        Keyed::None
    }
}

/// Whether a reference at `depth` in attribute `attribute` is keyed by content.
fn keys(keyed: Keyed, depth: i32, attribute: usize) -> bool {
    depth >= 2 && (keyed == Keyed::Members || (keyed == Keyed::TypeSets && attribute == HAS_PROPERTY_SETS))
}

/// The content key of one STEP record (`#n=TYPE(...);`), normalised as the
/// module doc says. `members` resolves the members a property set definition
/// or a type keys, in the same model.
pub(super) fn content_key(record: &[u8], members: Members<'_>) -> String {
    let keyed = StepRecord::parse(record).and_then(|r| r.keyword()).map_or(Keyed::None, keyed_kind);
    normalise(record, members, keyed)
}

/// A type's property set as its key, GlobalId left out, members included;
/// `None` for anything else.
fn type_set_key(record: &[u8], members: Members<'_>) -> Option<String> {
    let keyed = StepRecord::parse(record).and_then(|r| r.keyword()).map_or(Keyed::None, keyed_kind);
    (keyed == Keyed::Members).then(|| normalise_with(record, members, Keyed::Members, true))
}

fn is_word(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn normalise(record: &[u8], members: Members<'_>, keyed: Keyed) -> String {
    normalise_with(record, members, keyed, false)
}

fn normalise_with(record: &[u8], members: Members<'_>, keyed: Keyed, without_global_id: bool) -> String {
    // Lossy, as the TypeScript twin decodes the source as UTF-8.
    let text = String::from_utf8_lossy(record);
    let bytes = text.as_bytes();
    let (mut out, mut depth, mut i) = (String::with_capacity(bytes.len()), 0i32, 0usize);
    // A keyed member list, sorted when it closes.
    let (mut set, mut set_start, mut attribute): (Option<Vec<String>>, usize, usize) = (None, 0, 0);
    while i < bytes.len() {
        let byte = bytes[i];
        let past = skip_step_trivia(bytes, i).unwrap_or(bytes.len()); // an unclosed comment runs to the end
        if past != i {
            i = past;
        } else if byte == b'\'' {
            let stop = step_string_literal_end(bytes, i).unwrap_or(bytes.len());
            match decode_step_literal(&bytes[i..stop]) {
                _ if without_global_id && depth == 1 && attribute == 0 => out.push_str(PLACEHOLDER),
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
            if !keys(keyed, depth, attribute) {
                out.push_str(PLACEHOLDER);
            } else if let Some(member) = text[start..i].parse::<u32>().ok().and_then(members) {
                // A set's member is keyed positions only; a type's set with its members, anything else a type names there a position.
                let key = if keyed == Keyed::Members { Some(normalise(member, members, Keyed::None)) } else { type_set_key(member, members) };
                match key {
                    Some(key) => {
                        let _ = write!(out, "#{{{key}}}");
                    }
                    None => out.push_str(PLACEHOLDER),
                }
            } else {
                out.push_str(MISSING_MEMBER);
            }
        } else if let Some((number, len)) = (i == 0 || !is_word(bytes[i - 1])).then(|| read_step_number(&bytes[i..])).flatten() {
            match number {
                StepNumber::Integer(n) => { let _ = write!(out, "{n}"); }
                StepNumber::Real(0.0) => out.push('0'),
                // A shortest float spelling can differ from the exact integer it represents.
                StepNumber::Real(r) if r.abs() >= (1_u64 << 53) as f64 => { let _ = write!(out, "{r:.0}"); }
                StepNumber::Real(r) => { let _ = write!(out, "{r}"); }
                StepNumber::Unrepresentable(raw) => {
                    let r = text[i..i + raw.len()].parse::<f64>().unwrap_or(f64::NAN);
                    let _ = write!(out, "{r}");
                }
            }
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
                    if depth == 2 && keys(keyed, depth, attribute) {
                        set = Some(Vec::new());
                        set_start = out.len() + 1;
                    }
                }
                b')' => depth -= 1,
                b',' if depth == 1 => attribute += 1,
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
