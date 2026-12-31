// SPDX-License-Identifier: MPL-2.0
//! The properties of a georeferencing property set and what they state (the
//! member readers of `step-georef-property-sets.ts`, #14603).

use std::borrow::Cow;

use ifc_lite_core::slot;

use crate::schema_ifc2x3_records::num;
use crate::schema_structural_axes::list_items;
use crate::schema_structural_links::{slot_ref, slot_unset};
use crate::schema_structural_values::step_string;

use super::jsval::to_step_real;
use super::lines::read_slots;
use super::live_members::current_line;
use super::pass::Pass;
use super::values::Unwritable;

const CONVERSIONS: [&str; 2] = ["IFCMAPCONVERSION", "IFCMAPCONVERSIONSCALED"];
const OFFSETS: [&str; 3] = ["Eastings", "Northings", "OrthogonalHeight"];
/// The attributes of IfcMapConversion(Scaled) after its three offsets.
const RATIOS: [&str; 6] = ["XAxisAbscissa", "XAxisOrdinate", "Scale", "FactorX", "FactorY", "FactorZ"];

/// Property name -> its NominalValue token, `$` when the record has no value for it.
pub(super) type Wanted = Vec<(&'static str, String)>;

/// `ty` and `slots` are `None` for a member record that cannot be read.
pub(super) struct Member {
    pub(super) id: u32,
    pub(super) ty: Option<String>,
    pub(super) slots: Option<Vec<String>>,
    /// The Name between its quotes, as written.
    pub(super) name: Option<String>,
}

impl Member {
    pub(super) fn has_unit(&self) -> bool {
        self.slots
            .as_ref()
            .and_then(|slots| slots.get(slot::IfcPropertySingleValue::UNIT.index()))
            .is_some_and(|unit| !slot_unset(unit))
    }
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
        if pass.is_deleted(id) {
            continue;
        }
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

/// `finalLine`: record `id` as this export writes it, the georeferencing edits included.
pub(super) fn final_line(pass: &Pass<'_, '_>, id: u32) -> Result<Option<String>, Unwritable> {
    if let Some((_, line)) = pass.georef_lines.iter().find(|(written, _)| *written == id) {
        return Ok(Some(line.clone()));
    }
    if !pass.has(id) {
        return Ok(None);
    }
    let (line, authored) = match pass.overlay.created(id) {
        Some(created) => created.authored_line(pass.write_as()),
        None => match pass.src.line(id) {
            Some(line) => (line.into_owned(), Default::default()),
            None => return Ok(None),
        },
    };
    Ok(Some(pass.mutated_line(id, &line, authored, &mut Vec::new())?.0))
}

/// A string slot as a property value.
pub(super) fn text(token: Option<&String>, name: &str) -> String {
    match token.and_then(|t| inner_text(t)).filter(|value| !value.is_empty()) {
        Some(value) => format!("{}('{value}')", if name == "Description" { "IFCTEXT" } else { "IFCLABEL" }),
        None => "$".to_string(),
    }
}

/// `conversionValues`: `factor` project units to the map unit (1 keeps every token as it is).
pub(super) fn conversion_values(slots: &[String], factor: f64) -> Result<Wanted, Unwritable> {
    let value = |measure: &str, at: usize, by: f64| -> Result<Option<String>, Unwritable> {
        let Some((token, number)) = slots.get(at).and_then(|s| Some((s, num(s)?))).filter(|(_, n)| n.is_finite()) else {
            return Ok(None);
        };
        let number = if by == 1.0 { token.trim().to_string() } else { to_step_real(number * by)? };
        Ok(Some(format!("{measure}({number})")))
    };
    let unset = || "$".to_string();
    let mut out = Wanted::new();
    for (i, name) in OFFSETS.iter().enumerate() {
        out.push((*name, value("IFCLENGTHMEASURE", 2 + i, factor)?.unwrap_or_else(unset)));
    }
    for (i, name) in RATIOS.iter().enumerate() {
        let by = if *name == "Scale" { factor } else { 1.0 };
        let token = match value("IFCREAL", 5 + i, by)? {
            Some(token) => token,
            // An absent Scale is 1, which a change of unit makes a number of its own.
            None if by != 1.0 => format!("IFCREAL({})", to_step_real(by)?),
            None => unset(),
        };
        out.push((*name, token));
    }
    Ok(out)
}

/// `finalConversion`: the slots of the map conversion this export writes, the new one, else the edited source one.
pub(super) fn final_conversion(pass: &Pass<'_, '_>) -> Result<Option<Vec<String>>, Unwritable> {
    for (_, line) in &pass.georef_lines {
        if let Some((ty, slots)) = read_slots(line) {
            if CONVERSIONS.contains(&ty.as_str()) {
                return Ok(Some(slots));
            }
        }
    }
    let Some(id) = CONVERSIONS.iter().flat_map(|ty| pass.of_type(ty)).next() else { return Ok(None) };
    Ok(final_line(pass, id)?.and_then(|line| read_slots(&line)).map(|(_, slots)| slots))
}

/// The pre-edit `IfcProjectedCRS.Name` as a property value, `None` when the CRS was created by this export.
pub(super) fn source_crs_name(pass: &Pass<'_, '_>, crs_id: u32) -> Option<String> {
    if pass.georef_lines.iter().any(|(id, _)| *id == crs_id) {
        return None;
    }
    let line = match pass.overlay.created(crs_id) {
        Some(created) => Some(Cow::Owned(created.authored_line(pass.write_as()).0)),
        None => pass.src.line(crs_id),
    }?;
    let (_, slots) = read_slots(&line)?;
    Some(text(slots.first(), "Name"))
}
