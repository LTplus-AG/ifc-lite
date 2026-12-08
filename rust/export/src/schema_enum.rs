// SPDX-License-Identifier: MPL-2.0
//! Enum-member reconciliation on schema conversion (#5365), the Rust twin of
//! `packages/export/src/schema-converter-enums.ts`.
//!
//! `convert_step_line` renamed entities and reconciled attribute counts, but
//! never read an enum VALUE, so a member the target schema does not define
//! (`.TURNSTILE.` into IFC4, `.LOUVRE.` into IFC2X3) rode into a file whose
//! header declares that schema. This reads every enum-typed slot the generated
//! table lists for the target and resolves a missing member by the policy in
//! `schema-enum-policy.ts` (the table carries its decision):
//! `.USERDEFINED.` with the member name in the label slot, else `.NOTDEFINED.`,
//! else `$` for an optional attribute, else refused (kept, reported). It never
//! invents a member, and it counts every outcome that loses information.
//!
//! [`ConversionChecks`] bundles this with the IFC4 required-slot count, so an
//! exporter threads one object through `convert_step_line`.

use crate::generated::enum_reconciliation::{
    EnumEntityRow, EnumOutcome, IFC2X3_ENUM_SLOTS, IFC4X3_ENUM_SLOTS, IFC4_ENUM_SLOTS,
};
pub(crate) use crate::schema_conversion_checks::ConversionChecks;
use crate::schema_userdefined_label::is_unset;
use crate::step_slot::split_top_level_args;
use std::collections::BTreeMap;

/// Outcomes that lose the source's meaning, or keep an invalid value.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Loss {
    LabelOccupied,
    NotDefined,
    Omit,
    Refuse,
}

impl Loss {
    const ALL: [Self; 4] = [Self::LabelOccupied, Self::NotDefined, Self::Omit, Self::Refuse];

    fn text(self) -> &'static str {
        match self {
            Loss::LabelOccupied => "written as .USERDEFINED. but the label slot already held a value, so the member name was not kept",
            Loss::NotDefined => "written as .NOTDEFINED.",
            Loss::Omit => "written as $ (the attribute is optional in the target)",
            Loss::Refuse => "KEPT as written, so the file is not valid against its header; the target schema offers no value for it",
        }
    }
}

/// Enum reconciliation for one export: rewrites, and counts what it lost.
#[derive(Default)]
pub(crate) struct EnumReconciliation {
    losses: [BTreeMap<String, usize>; Loss::ALL.len()],
    /// Records written `.USERDEFINED.` with the label their rule needs unset, per type (#10780).
    unlabelled: BTreeMap<String, usize>,
}

impl EnumReconciliation {
    /// Reconcile `line`, already converted to the canonical schema `to`.
    pub(crate) fn apply(&mut self, line: String, to: &str) -> String {
        self.apply_with_source(line, to, None)
    }

    pub(crate) fn apply_with_source(&mut self, line: String, to: &str, source: Option<(&str, &str)>) -> String {
        let line = self.reconcile(&line, to, source).unwrap_or(line);
        self.check_user_defined(&line, to);
        line
    }

    /// Values that lost information (label occupied, `.NOTDEFINED.`, `$`).
    pub(crate) fn lost(&self) -> usize {
        [Loss::LabelOccupied, Loss::NotDefined, Loss::Omit].iter().map(|l| self.count(*l)).sum()
    }

    /// Values kept as written because the target offers nothing valid,
    /// including a `.USERDEFINED.` with no label (#10780).
    pub(crate) fn refused(&self) -> usize {
        self.count(Loss::Refuse) + self.unlabelled.values().sum::<usize>()
    }

    /// Count `line` when it says `.USERDEFINED.` without the label its type's
    /// rule requires in `to` (#10780). Nothing is written: no label is invented.
    fn check_user_defined(&mut self, line: &str, to: &str) {
        // Only a record that says USERDEFINED can break the rule; the rest stop here.
        if !line.as_bytes().windows(13).any(|w| w.eq_ignore_ascii_case(b".USERDEFINED.")) { return; }
        let Some((ty, args)) = crate::step_log::read_slots(line) else { return };
        if crate::schema_userdefined::rule(to, &ty).is_some_and(|rule| crate::schema_userdefined::breaks(&args, rule)) {
            *self.unlabelled.entry(ty).or_insert(0) += 1;
        }
    }

    /// One warning per loss kind, naming what it happened to. Same text as
    /// the TypeScript twin's.
    pub(crate) fn warnings(&self) -> Vec<String> {
        let unlabelled = (!self.unlabelled.is_empty()).then(|| {
            let total: usize = self.unlabelled.values().sum();
            let names: Vec<&str> = self.unlabelled.keys().map(String::as_str).collect();
            format!(
                "{total} record(s) say .USERDEFINED. without the label their rule needs; none is invented: {} (#10780).",
                names.join(", ")
            )
        });
        Loss::ALL.into_iter().zip(&self.losses)
            .filter(|(_, sites)| !sites.is_empty())
            .map(|(loss, where_)| {
                // Every site is named: distinct sites are bounded by the ledger.
                let total: usize = where_.values().sum();
                let names: Vec<&str> = where_.keys().map(String::as_str).collect();
                format!(
                    "{total} enum value(s) the target schema does not define were {}: {} (#5365).",
                    loss.text(),
                    names.join(", ")
                )
            })
            .chain(unlabelled)
            .collect()
    }

    fn count(&self, loss: Loss) -> usize {
        self.losses[loss as usize].values().sum()
    }

    fn record(&mut self, loss: Loss, where_: String) {
        *self.losses[loss as usize].entry(where_).or_default() += 1;
    }

    /// `None` when the line is left exactly as it is.
    fn reconcile(&mut self, line: &str, to: &str, source: Option<(&str, &str)>) -> Option<String> {
        let table: &[EnumEntityRow] = match to {
            "IFC2X3" => IFC2X3_ENUM_SLOTS,
            "IFC4" => IFC4_ENUM_SLOTS,
            "IFC4X3" => IFC4X3_ENUM_SLOTS,
            _ => return None,
        };
        let open = line.find('(')?;
        let close = line.rfind(')').filter(|&c| c > open)?;
        let eq = line.find('=').filter(|&e| e < open)?;
        let entity_type = line[eq + 1..open].trim().to_ascii_uppercase();
        let row = table.binary_search_by(|row| row.0.cmp(entity_type.as_str())).ok()?;
        let (_, arity, slots) = table[row];
        let mut values = split_top_level_args(&line[open + 1..close])?;
        if values.len() != usize::from(arity) {
            return None;
        }
        let mut changed = false;
        for &(index, attribute, members, outcome) in slots {
            let index = usize::from(index);
            let proxy_composition = to == "IFC2X3" && entity_type == "IFCBUILDINGELEMENTPROXY" && index == 8;
            let token = &values[index];
            let member = if proxy_composition && token.contains("/*") {
                enum_member(&crate::step_slot::without_comments(token))
            } else {
                enum_member(token)
            };
            let Some(member) = member else { continue };
            if members.iter().any(|m| m.eq_ignore_ascii_case(&member)) {
                continue;
            }
            let mut where_ = format!("{entity_type}.{attribute} .{member}.");
            if proxy_composition {
                if let Some(original) = proxy_classification_source(source) {
                    where_.push_str(&format!(" (source {original}.PredefinedType)"));
                }
            }
            match outcome {
                EnumOutcome::UserDefined(label) => {
                    values[index] = ".USERDEFINED.".to_string();
                    let label = &mut values[usize::from(label)];
                    if is_unset(label) {
                        *label = crate::step_text::quoted(&member);
                    } else {
                        self.record(Loss::LabelOccupied, where_);
                    }
                    changed = true;
                }
                EnumOutcome::NotDefined => {
                    values[index] = ".NOTDEFINED.".to_string();
                    self.record(Loss::NotDefined, where_);
                    changed = true;
                }
                EnumOutcome::Omit => {
                    values[index] = "$".to_string();
                    self.record(Loss::Omit, where_);
                    changed = true;
                }
                EnumOutcome::Refuse => self.record(Loss::Refuse, where_),
            }
        }
        changed.then(|| format!("{}{}{}", &line[..=open], values.join(","), &line[close..]))
    }
}

fn proxy_classification_source(source: Option<(&str, &str)>) -> Option<String> {
    let (line, from) = source?;
    let original = crate::step_record_frame::record_head(line)?.type_name(line).to_ascii_uppercase();
    if original == "IFCBUILDINGELEMENTPROXY" { return None; }
    let attrs = crate::schema_convert::schema_attribute_names(from, &original)?;
    (attrs.len() == 9 && attrs[8] == "PredefinedType").then_some(original)
}

/// The member of an enum token `.X.`, uppercased; `None` for anything else.
fn enum_member(slot: &str) -> Option<String> {
    let inner = slot.trim().strip_prefix('.')?.strip_suffix('.')?;
    (!inner.is_empty() && inner.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
        .then(|| inner.to_ascii_uppercase())
}

#[cfg(test)]
#[path = "schema_enum_tests.rs"]
mod tests;
