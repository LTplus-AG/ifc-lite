// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Line-mutation, emission, and counter helpers for [`super::emit`].

use std::io::{self, Write};

use super::super::ledger::Kind;
use super::super::pass::Pass;
use super::super::refilter::filter_log_line;
use super::super::source::Source;
use super::{invalid, LogExportStats, StepCounters};

/// Schema conversion parameters shared across record-writing passes.
pub(super) struct EmitCtx<'a> {
    pub(super) converting: bool,
    pub(super) from: &'a str,
    pub(super) to: &'a str,
}

/// Mutate edited source lines and nominate changed records before writing the header.
pub(super) fn prepare_edited_lines(pass: &mut Pass<'_, '_>, src: &Source<'_>) -> io::Result<()> {
    let unwritable =
        |e: super::super::values::Unwritable| invalid(format!("export_step_with_log: {}", e.0));
    let mut edited: Vec<u32> = pass.modified_attributes.iter().map(|(id, _)| *id).collect();
    edited.extend(pass.overlay.positional.keys().copied());
    edited.extend(pass.overlay.retype_order.iter().copied());
    // In file order, as the TypeScript walk edits them: their warnings come out in it (#14624).
    edited.sort_unstable_by_key(|&id| src.span(id));
    edited.dedup();
    for id in edited {
        if pass.skip.contains(&id)
            || pass.rewritten.contains(&id)
            || pass.is_deleted(id)
            || pass.is_overlay_created(id)
        {
            continue;
        }
        let Some(line) = src.line(id).map(|l| l.into_owned()) else {
            continue;
        };
        let (text, delivery) = pass.mutate_line(id, &line).map_err(unwritable)?;
        // Copy-on-write narrowing before the omitted-reference filter, as the
        // source pass orders them (#5794). A narrowed-to-nobody line is
        // withheld silently; `settle` rules that out for the effective record.
        let Some(text) = super::super::cow::detach(pass, id, text) else {
            pass.skip.insert(id);
            continue;
        };
        let upper = pass.type_of(id).unwrap_or_default();
        let text = filter_log_line(pass, text, id, &upper);
        if text.is_ok() {
            if delivery.retyped {
                pass.ledger.nominate(id, Kind::Retype);
            }
            if delivery.positional {
                pass.ledger.nominate(id, Kind::Positional);
            }
            pass.nominees
                .nominate_delivered(&mut pass.ledger, id, &delivery);
        }
        pass.mutated_lines.insert(id, (text, delivery));
    }
    Ok(())
}

/// One record out, through the schema converter when the export converts.
fn write_line<W: Write>(
    out: &mut W,
    text: &str,
    id: u32,
    ctx: &EmitCtx<'_>,
    slot_fill: &mut crate::schema_ifc2x3_slots::Ifc2x3SlotFill,
    checks: &mut crate::schema_enum::ConversionChecks,
    flatten: &crate::schema_style_flatten::StyleFlatten,
) -> io::Result<bool> {
    if ctx.converting {
        let Some(flat) = flatten.line(ctx.from, text.to_string()) else {
            return Ok(false);
        };
        let text = flat.as_str();
        checks.forms.durations.note_log_source(text);
        let converted = crate::schema_convert::convert_step_line(
            text,
            ctx.from,
            ctx.to,
            id,
            slot_fill,
            Some(checks),
        )?;
        // A record the conversion does not write (#10763).
        if converted.is_empty() {
            return Ok(false);
        }
        out.write_all(converted.as_bytes())?;
    } else {
        out.write_all(text.as_bytes())?;
    }
    out.write_all(b"\n").map(|()| true)
}

/// Write source records in file order (#14624), then generated and created records.
pub(super) fn write_body_records(
    body: &mut crate::schema_ifc2x3_placements::Body<'_>,
    pass: &mut Pass<'_, '_>,
    src: &Source<'_>,
    ctx: &EmitCtx<'_>,
    slot_fill: &mut crate::schema_ifc2x3_slots::Ifc2x3SlotFill,
    checks: &mut crate::schema_enum::ConversionChecks,
    flatten: &crate::schema_style_flatten::StyleFlatten,
) -> io::Result<usize> {
    let mut written = 0usize;
    for &id in &src.order {
        if !(pass.skip.contains(&id)
            || pass.rewritten.contains(&id)
            || pass.is_deleted(id)
            || flatten.drops(id)
            || checks.drops(id)
            || checks.georef.drops(id))
        {
            let owned;
            let text: Option<&str> = match pass.mutated_lines.get(&id) {
                Some((Ok(text), _)) => Some(text),
                Some((Err(warning), _)) => {
                    body.note_omitted(id);
                    pass.warnings.push(warning.clone());
                    None
                }
                None => match src.line(id).and_then(|raw| super::super::cow::detach(pass, id, raw.into_owned())) {
                    None => None,
                    Some(raw) => {
                        let upper = pass.type_of(id).unwrap_or_default();
                        match filter_log_line(pass, raw, id, &upper) {
                            Ok(text) => {
                                owned = text;
                                Some(&owned)
                            }
                            Err(warning) => {
                                body.note_omitted(id);
                                pass.warnings.push(warning);
                                None
                            }
                        }
                    }
                },
            };
            if let Some(text) = text {
                written += usize::from(write_line(body, text, id, ctx, slot_fill, checks, flatten)?);
            }
        }
        if let Some(indices) = pass.anchored_generated.get(&id).cloned() {
            for idx in indices {
                let (gen_id, line) = &pass.generated[idx];
                if !flatten.drops(*gen_id) {
                    written += usize::from(write_line(body, line, *gen_id, ctx, slot_fill, checks, flatten)?);
                }
            }
        }
    }
    // Convert each appended source-layout record through the same writer, in TypeScript export order (#7682).
    let appended = pass
        .generated
        .iter()
        .enumerate()
        .filter(|(idx, _)| !pass.anchored_generated_set.contains(idx))
        .map(|(_, item)| item)
        .chain(&pass.rewritten_lines)
        .chain(&pass.georef_lines)
        .chain(&pass.created_lines);
    for (id, line) in appended.filter(|(id, _)| !flatten.drops(*id)) {
        written += usize::from(write_line(body, line, *id, ctx, slot_fill, checks, flatten)?);
    }
    Ok(written)
}

/// Collect warnings and conversion/refusal statistics into [`LogExportStats`].
pub(super) fn build_export_stats(
    written: usize,
    src: &Source<'_>,
    new_entities: usize,
    modified_entities: usize,
    mut warnings: Vec<String>,
    slot_fill: &crate::schema_ifc2x3_slots::Ifc2x3SlotFill,
    checks: &crate::schema_enum::ConversionChecks,
) -> LogExportStats {
    warnings.extend(slot_fill.warnings());
    warnings.extend(checks.warnings());
    let refused = warnings
        .iter()
        .filter(|w| w.contains("is not a number and the slot is REAL-typed"))
        .count();
    LogExportStats {
        written,
        total: src.order.len(),
        new_entities,
        modified_entities,
        warnings,
        step: StepCounters {
            attribute_edits_refused: refused,
            owner_history_unfilled: slot_fill.owner_history_unfilled(),
            required_slots_unfilled: slot_fill.required_slots_unfilled(),
            ifc4_required_slots_unfilled: checks.ifc4_slots.required_slots_unfilled(),
            enum_values_lost: checks.enums.lost(),
            enum_values_refused: checks.enums.refused(),
            attribute_values_dropped: checks.attribute_values_dropped,
            duplicate_records_dropped: src.duplicates.len(),
        },
    }
}
