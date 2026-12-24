// SPDX-License-Identifier: MPL-2.0
//! The short way to a small record.
//!
//! Most records a product owns (its placement, axis, shape, representation and
//! mapped item) hold a few references, numbers, names and one flat list. The
//! general reader builds a tree of tokens for such a record and then a second
//! tree of values from it. [`read`] builds the values at once, with the byte
//! rules the tokenizer uses: trivia, express ids, string ends, enumerations
//! and numbers. It only ever says "this record, these values". Anything else
//! (typed values, nested lists, binaries, a REAL `f64` cannot hold, any fault)
//! is `None`, and the general reader decides, reports and counts it.

use crate::express_id::parse_express_id_prefix;
use crate::parser::{read_step_number, skip_step_trivia, StepNumber};
use crate::schema_gen::{AttributeValue, DecodedEntity};
use crate::step_encoding::{decode_step_literal_inner, step_string_literal_end};
use crate::IfcType;

/// Attributes and list members a plain record may have. Far below the
/// tokenizer's own limits, so none of them can be passed here.
const MAX_ATTRIBUTES: usize = 16;
const MAX_MEMBERS: usize = 1024;

/// The record in `content[start..end]`, exactly as the general reader gives it,
/// or `None` when that reader has to look. The caller compares the id.
#[inline(never)]
pub(super) fn read(content: &[u8], start: usize, end: usize) -> Option<DecodedEntity> {
    let bytes = content.get(start..end)?;
    let (id, i) = reference(bytes, 0)?;
    let i = after(bytes, skip_step_trivia(bytes, i)?, b'=')?;
    let name = skip_step_trivia(bytes, i)?;
    let name_end = name + word(&bytes[name..]);
    let ifc_type = std::str::from_utf8(&bytes[name..name_end]).ok().filter(|name| !name.is_empty())?;
    let mut i = after(bytes, skip_step_trivia(bytes, name_end)?, b'(')?;
    let mut attributes = [const { AttributeValue::Null }; MAX_ATTRIBUTES];
    let mut count = 0;
    loop {
        let (value, next) = match bytes.get(i)? {
            b'(' => list(bytes, i + 1)?,
            _ => scalar(bytes, i)?,
        };
        *attributes.get_mut(count)? = value;
        count += 1;
        i = skip_step_trivia(bytes, next)?;
        match bytes.get(i)? {
            b',' => i = skip_step_trivia(bytes, i + 1)?,
            b')' => break,
            _ => return None,
        }
    }
    after(bytes, skip_step_trivia(bytes, i + 1)?, b';')?;
    let attributes = attributes.into_iter().take(count).collect();
    Some(DecodedEntity::new(id, IfcType::from_str(ifc_type), attributes))
}

/// One past the byte `wanted` at `i`, trivia after it skipped.
fn after(bytes: &[u8], i: usize, wanted: u8) -> Option<usize> {
    (*bytes.get(i)? == wanted).then(|| skip_step_trivia(bytes, i + 1))?
}

/// Length of the keyword or enumeration name at the start of `bytes`.
fn word(bytes: &[u8]) -> usize {
    bytes.iter().take_while(|b| b.is_ascii_alphanumeric() || **b == b'_').count()
}

/// `#123` at `i` and the position after it.
fn reference(bytes: &[u8], i: usize) -> Option<(u32, usize)> {
    let digits = bytes.get(i..)?.strip_prefix(b"#")?;
    let (len, id) = parse_express_id_prefix(digits);
    Some((id?, i + 1 + len))
}

/// A value that holds no other, and the position after it.
fn scalar(bytes: &[u8], i: usize) -> Option<(AttributeValue, usize)> {
    let rest = bytes.get(i..)?;
    let (value, len) = match rest.first()? {
        b'$' => (AttributeValue::Null, 1),
        b'*' => (AttributeValue::Derived, 1),
        b'#' => {
            let (id, end) = reference(bytes, i)?;
            return Some((AttributeValue::EntityRef(id), end));
        }
        b'\'' => {
            let end = step_string_literal_end(rest, 0)?;
            (AttributeValue::String(decode_step_literal_inner(&rest[1..end - 1]).into_owned()), end)
        }
        // `.5` is a number, `.T.` a name.
        b'.' if rest.get(1 + word(&rest[1..])) == Some(&b'.') && rest[1] != b'.' => {
            let name = &rest[1..1 + word(&rest[1..])];
            (AttributeValue::Enum(std::str::from_utf8(name).ok()?.to_owned()), name.len() + 2)
        }
        _ => match read_step_number(rest)? {
            (StepNumber::Integer(value), len) => (AttributeValue::Integer(value), len),
            (StepNumber::Real(value), len) => (AttributeValue::Float(value), len),
            (StepNumber::Unrepresentable(_), _) => return None,
        },
    };
    Some((value, i + len))
}

/// The flat list whose members start at `i`, and the position after its `)`.
fn list(bytes: &[u8], i: usize) -> Option<(AttributeValue, usize)> {
    let mut i = skip_step_trivia(bytes, i)?;
    let close = memchr::memchr(b')', bytes.get(i..)?)?;
    // Exact unless a member is a string with a comma or a parenthesis.
    let expected = 1 + memchr::memchr_iter(b',', &bytes[i..i + close]).count();
    if expected > MAX_MEMBERS {
        return None;
    }
    let mut members = Vec::with_capacity(expected);
    loop {
        let (value, next) = scalar(bytes, i)?;
        if members.len() == MAX_MEMBERS {
            return None;
        }
        members.push(value);
        i = skip_step_trivia(bytes, next)?;
        match bytes.get(i)? {
            b',' => i = skip_step_trivia(bytes, i + 1)?,
            b')' => return Some((AttributeValue::List(members), i + 1)),
            _ => return None,
        }
    }
}

#[cfg(test)]
#[path = "plain_record_tests.rs"]
mod tests;
