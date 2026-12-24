// SPDX-License-Identifier: MPL-2.0
//! The properties of a georeferencing property set and what they state (the
//! member readers of `step-georef-property-sets.ts`, #14603).

use ifc_lite_core::slot;

use crate::schema_ifc2x3_records::num;
use crate::schema_structural_axes::list_items;
use crate::schema_structural_links::{slot_ref, slot_unset};
use crate::schema_structural_values::step_string;

use super::lines::read_slots;
use super::live_members::current_line;
use super::pass::Pass;
use super::values::Unwritable;

/// `ty` and `slots` are `None` for a member record that cannot be read.
pub(super) struct Member {
    pub(super) id: u32,
    pub(super) ty: Option<String>,
    pub(super) slots: Option<Vec<String>>,
    /// The Name between its quotes, as written.
    pub(super) name: Option<String>,
}

/// `readMembers`: the properties of a set line, or `None` when its list is no
/// list of references (a `#id` in a comment is none).
pub(super) fn read_members(pass: &Pass<'_, '_>, line: &str) -> Result<Option<Vec<Member>>, Unwritable> {
    let Some((_, slots)) = read_slots(line) else { return Ok(None) };
    let Some(list) = slots.get(slot::IfcPropertySet::HAS_PROPERTIES.index()) else { return Ok(None) };
    let items = if slot_unset(list) { Some(Vec::new()) } else { list_items(list) };
    let Some(items) = items else { return Ok(None) };
    let mut members = Vec::new();
    for item in items {
        let Some(id) = slot_ref(&item) else { return Ok(None) };
        let (ty, slots) = current_line(pass, id)?.and_then(|line| read_slots(&line)).unzip();
        let name = slots.as_ref().and_then(|s| inner_text(s.first()?)).map(str::to_string);
        members.push(Member { id, ty, slots, name });
    }
    Ok(Some(members))
}

/// `stepString`: the text of a STEP string token between its quotes, as written.
pub(super) fn inner_text(token: &str) -> Option<&str> {
    step_string(token)?.strip_prefix('\'')?.strip_suffix('\'')
}

/// What a NominalValue says, without its measure type.
#[derive(PartialEq)]
pub(super) enum Said<'a> {
    Nothing,
    Number(f64),
    Text(&'a str),
    Other(&'a str),
}

pub(super) fn said(token: Option<&String>) -> Said<'_> {
    let Some(token) = token.filter(|t| !slot_unset(t)) else { return Said::Nothing };
    let trimmed = token.trim();
    let inner = trimmed
        .split_once('(')
        .filter(|(ty, _)| {
            let ty = ty.trim();
            !ty.is_empty() && ty.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        })
        .and_then(|(_, rest)| rest.strip_suffix(')'))
        .unwrap_or(token);
    match inner_text(inner) {
        Some("") => Said::Nothing,
        Some(value) => Said::Text(value),
        None => match num(inner).filter(|n| n.is_finite()) {
            Some(n) => Said::Number(n),
            None => Said::Other(inner),
        },
    }
}

pub(super) fn nominal(member: &Member) -> Option<&String> {
    member.slots.as_ref()?.get(slot::IfcPropertySingleValue::NOMINAL_VALUE.index())
}
