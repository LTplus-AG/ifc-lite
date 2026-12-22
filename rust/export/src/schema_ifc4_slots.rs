// SPDX-License-Identifier: MPL-2.0
//! Counts the slots IFC4 requires a value in that a downgrade from IFC4X3 or
//! IFC5 leaves `$` (#5307, the Rust twin of #5202).
//!
//! IFC4X3 (and IFC5) made attributes optional that IFC4 declares mandatory,
//! e.g. `IfcProjectedCRS.Name`, so a valid IFC4X3/IFC5 record legitimately
//! carries `$` where the IFC4 target requires a value.
//!
//! Unlike [`crate::schema_ifc2x3_slots`] this never writes a value. None of
//! these slots has an honest default: the only candidates were BOOLEANs, and
//! every BOOLEAN slot IFC4 requires is required in IFC4X3 as well (`SameSense`,
//! `Orientation`, …), where `.F.` would flip geometry rather than claim
//! nothing. Enums stay unfilled because enum reconciliation is its own problem
//! (#5365). The count surfaces in `StepStats::ifc4_required_slots_unfilled`
//! and the merged exporter's warnings, so the caller learns the file is not
//! valid IFC4 instead of receiving an invented value.
//!
//! Twin of `packages/export/src/schema-converter-ifc4-slots.ts`
//! (`Ifc4SlotCheck`); both read one generated table.

use crate::generated::ifc4_required_slots::{Ifc4RequiredSlot, Ifc4RequiredSlotRow, IFC4_NOTDEFINED_SLOTS, IFC4_REQUIRED_SLOTS, IFC4X3_NOTDEFINED_SLOTS, IFC4X3_REQUIRED_SLOTS};
use crate::step_slot::split_top_level_args;

/// A target whose required slots are counted.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum SlotTarget {
    Ifc4,
    Ifc4x3,
}

impl SlotTarget {
    /// The target for a canonical schema name, if its slots are counted.
    pub(crate) fn of(schema: &str) -> Option<Self> {
        match schema { "IFC4" => Some(Self::Ifc4), "IFC4X3" => Some(Self::Ifc4x3), _ => None }
    }

    fn table(self) -> &'static [Ifc4RequiredSlotRow] {
        match self { Self::Ifc4 => IFC4_REQUIRED_SLOTS, Self::Ifc4x3 => IFC4X3_REQUIRED_SLOTS }
    }

    fn not_defined(self) -> &'static [u16] {
        match self { Self::Ifc4 => IFC4_NOTDEFINED_SLOTS, Self::Ifc4x3 => IFC4X3_NOTDEFINED_SLOTS }
    }
}

/// The `,`-joined values a pad appends to a record of `entity_type` going from
/// `from` to `to` attributes in `target`: `$` for each slot, except a slot the
/// target requires whose enum has NOTDEFINED, which takes `.NOTDEFINED.`. The
/// source schema did not declare an appended slot, so no value is lost and none
/// is invented: NOTDEFINED claims nothing, as for [`crate::schema_ifc2x3_slots`].
/// Twin of `paddedSlots` in `schema-converter-padded-enums.ts`; both read one
/// generated table.
pub(crate) fn padded_slots(target: &str, entity_type: &str, from: usize, to: usize) -> String {
    let table = SlotTarget::of(target);
    let row = table.and_then(|t| t.table().binary_search_by(|row| row.0.cmp(entity_type)).ok());
    let is_not_defined = |slot: usize| match (table, row) {
        (Some(t), Some(r)) => u16::try_from(slot).ok().filter(|&s| s < 32).is_some_and(|s| t.not_defined().binary_search(&(((r as u16) << 5) | s)).is_ok()),
        _ => false,
    };
    (from..to).map(|i| if is_not_defined(i) { ",.NOTDEFINED." } else { ",$" }).collect()
}

/// How many required slots one export left `$`, per target. An IFC2X3 ->
/// IFC4X3 upgrade counts its structural and mapped records, and those the
/// typed-property pass wrote, against IFC4X3's own required slots (#11135), so
/// a slot IFC4X3 made optional is not counted.
#[derive(Default)]
pub(crate) struct Ifc4SlotCheck {
    /// Indexed by `SlotTarget as usize`.
    required_unfilled: [usize; 2],
}

impl Ifc4SlotCheck {
    /// IFC4-required slots left `$` (`StepStats::ifc4_required_slots_unfilled`).
    /// Counted per SLOT: one record can leave several. IFC4X3 counts reach the
    /// warnings only, as in the TypeScript twin.
    pub(crate) fn required_slots_unfilled(&self) -> usize {
        self.required_unfilled[SlotTarget::Ifc4 as usize]
    }

    /// One warning per target with a non-zero count. Same text as the
    /// TypeScript twin's, so both exporters report the same thing.
    pub(crate) fn warnings(&self) -> Vec<String> {
        [("IFC4", self.required_unfilled[SlotTarget::Ifc4 as usize], "#5202"), ("IFC4X3", self.required_unfilled[SlotTarget::Ifc4x3 as usize], "#11135")]
            .into_iter()
            .filter(|&(_, count, _)| count > 0)
            .map(|(target, count, issue)| format!(
                "{count} slot(s) keep $ where {target} requires a value and the source offers none \
                 (the converter does not invent measures, labels, identifiers, references, flags \
                 or enums); the file is not valid {target} ({issue})."
            ))
            .collect()
    }

    /// Count every required slot of an already-converted `target` line that
    /// holds `$`. The line itself is never changed, so this takes it by reference.
    ///
    /// A line that does not parse, whose type `target` gives no required slot,
    /// or whose ARITY is not `target`'s is not counted: its position `i` need not
    /// be attribute `i` (the same guard `Ifc2x3SlotFill::fill_required` uses).
    pub(crate) fn count(&mut self, line: &str, target: SlotTarget) {
        // A comment before the `=` may hold a `(` or `=` (#14048).
        let Some(frame) = crate::step_record_frame::record_frame(line) else { return };
        let entity_type = frame.head.type_name(line).to_ascii_uppercase();
        let Some((arity, slots)) = required_slots(target.table(), &entity_type) else { return };
        let Some(values) = split_top_level_args(frame.args(line)) else { return };
        if values.len() != usize::from(arity) {
            return;
        }
        self.required_unfilled[target as usize] += slots.iter().filter(|&&(index, _)| is_null_token(&values[usize::from(index)])).count();
    }
}

/// `$`, possibly wrapped in STEP whitespace and `/* … */` comments, read by
/// the shared trivia reader as the TypeScript twin reads it (#14048).
fn is_null_token(slot: &str) -> bool {
    crate::schema_structural_links::slot_unset(slot)
}

/// `(total attribute count, required slots)` for an UPPERCASE entity type in
/// `table`, or `None` when the schema declares no mandatory slot for it (or
/// does not know the type).
fn required_slots(table: &[Ifc4RequiredSlotRow], entity_type: &str) -> Option<(u8, &'static [Ifc4RequiredSlot])> {
    let index = table.binary_search_by(|row| row.0.cmp(entity_type)).ok()?;
    let (_, arity, slots) = table[index];
    Some((arity, slots))
}

#[cfg(test)]
mod tests {
    use super::{is_null_token, padded_slots};
    use crate::generated::ifc4_required_slots::{IFC4X3_NOTDEFINED_SLOTS, IFC4X3_REQUIRED_SLOTS, IFC4_NOTDEFINED_SLOTS, IFC4_REQUIRED_SLOTS};

    fn decoded(codes: &[u16], required: &'static [crate::generated::ifc4_required_slots::Ifc4RequiredSlotRow]) -> Vec<(&'static str, u16)> {
        assert!(codes.windows(2).all(|w| w[0] < w[1]), "codes sorted and unique");
        codes.iter().map(|&c| {
            let (name, _, slots) = required[usize::from(c >> 5)];
            let slot = c & 31;
            assert!(slots.iter().any(|&(i, _)| u16::from(i) == slot), "{name} slot {slot} is not a required slot");
            (name, slot)
        }).collect()
    }

    #[test]
    fn every_encoded_notdefined_slot_decodes_to_a_required_slot_of_that_entity() {
        assert!(!decoded(IFC4_NOTDEFINED_SLOTS, IFC4_REQUIRED_SLOTS).is_empty());
        assert!(!decoded(IFC4X3_NOTDEFINED_SLOTS, IFC4X3_REQUIRED_SLOTS).is_empty());
        let ifc4 = decoded(IFC4_NOTDEFINED_SLOTS, IFC4_REQUIRED_SLOTS);
        assert!(ifc4.contains(&("IFCDOORTYPE", 9)) && ifc4.contains(&("IFCDOORTYPE", 10)));
        assert!(ifc4.contains(&("IFCDOORPANELPROPERTIES", 5)) && ifc4.contains(&("IFCDOORPANELPROPERTIES", 7)));
        assert!(!ifc4.contains(&("IFCDOORPANELPROPERTIES", 6)));
    }


    const THREE: [&str; 3] = ["IFCDISCRETEACCESSORYTYPE", "IFCFASTENERTYPE", "IFCMECHANICALFASTENERTYPE"];

    #[test]
    fn a_padded_required_enum_with_notdefined_is_written_notdefined() {
        assert_eq!(padded_slots("IFC4", "IFCFASTENERTYPE", 9, 10), ",.NOTDEFINED.");
        assert_eq!(padded_slots("IFC4X3", "IFCMECHANICALFASTENERTYPE", 9, 12), ",.NOTDEFINED.,$,$");
        // PredefinedType is optional on IfcBeam, and IFC2X3 has no table.
        assert_eq!(padded_slots("IFC4", "IFCBEAM", 8, 9), ",$");
        assert_eq!(padded_slots("IFC2X3", "IFCFASTENERTYPE", 9, 10), ",$");
    }

    #[test]
    fn exactly_the_three_types_gain_notdefined_from_a_pad() {
        let mut changed = std::collections::BTreeSet::new();
        for (from, to) in [("IFC2X3", "IFC4"), ("IFC2X3", "IFC4X3"), ("IFC4", "IFC4X3")] {
            for ty in ifc_lite_core::IFC_TYPES.iter() {
                let name = ty.name().to_ascii_uppercase();
                let Some(src) = crate::schema_convert::schema_attribute_names(from, &name) else { continue };
                let line = format!("#7={name}({});", vec!["$"; src.len()].join(","));
                let mut fill = crate::schema_ifc2x3_slots::Ifc2x3SlotFill::new(None);
                let Ok(out) = crate::schema_convert::convert_step_line(&line, from, to, 7, &mut fill, None) else { continue };
                // Appended slots of a record that kept its type; a renamed or proxied record is another pass's.
                let slots: Vec<&str> = out.split_once('(').map_or(vec![], |(_, a)| a.trim_end_matches(");").split(',').collect());
                if out.starts_with(&format!("#7={name}(")) && slots.iter().skip(src.len()).any(|s| *s == ".NOTDEFINED.") {
                    changed.insert(format!("{from}->{to} {name}"));
                }
            }
        }
        let want: std::collections::BTreeSet<String> = ["IFC2X3->IFC4", "IFC2X3->IFC4X3"].iter().flat_map(|p| THREE.iter().map(move |t| format!("{p} {t}"))).collect();
        assert_eq!(changed, want);
    }

    /// #14048: a comment before the `=` holding a `(` or `=` used to hide the
    /// record's type, so a required `$` went uncounted.
    #[test]
    fn a_comment_in_the_head_does_not_hide_a_required_slot_14048() {
        let mut check = super::Ifc4SlotCheck::default();
        check.count("#12/* ( = */=IFCPROJECTEDCRS($,$,$,$,$,$,$);", super::SlotTarget::Ifc4);
        check.count("#13 /* = */ = IFCPROJECTEDCRS(/* n */ $ ,$,$,$,$,$,$) /* ) */;", super::SlotTarget::Ifc4);
        assert_eq!(check.required_slots_unfilled(), 2);
    }

    /// #14048: a literal between comments is a value, and many adjacent
    /// comments read in one pass, as the TypeScript twin now reads them.
    #[test]
    fn a_literal_between_comments_is_a_value_14048() {
        let mut check = super::Ifc4SlotCheck::default();
        check.count("#12/* ( = */=IFCPROJECTEDCRS(/**/'*/$/*'/**/,$,$,$,$,$,$);", super::SlotTarget::Ifc4);
        assert_eq!(check.required_slots_unfilled(), 0);
        let comments = "/**/".repeat(400);
        check.count(&format!("#13=IFCPROJECTEDCRS({comments}$,$,$,$,$,$,$);"), super::SlotTarget::Ifc4);
        assert_eq!(check.required_slots_unfilled(), 1);
        assert!(!is_null_token("/**/'*/$/*'/**/"));
    }

    #[test]
    fn null_token_tolerates_whitespace_and_comments_only() {
        assert!(is_null_token("$"));
        assert!(is_null_token(" /* no name */ $ "));
        assert!(!is_null_token("'EPSG:27700'"));
        assert!(!is_null_token("$ $"));
        assert!(!is_null_token("/* unterminated $"));
    }
}
