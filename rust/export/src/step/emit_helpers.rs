// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Helpers extracted from [`super::emit`] to keep the STEP writer modular.

use std::collections::{HashMap, HashSet};
use std::io::Write;

use crate::step_api::StepOptions;
use crate::step_text::{quoted, refs_in_line_counted};

/// Conversion configuration shared across record emission loops.
pub(super) struct ConvertCtx<'a> {
    pub(super) converting: bool,
    pub(super) source_schema: &'a str,
    pub(super) target_schema: &'a str,
}

/// Source records indexed once before emission, with kept `IfcOwnerHistory` and
/// (when converting to IFC2X3) `IfcRelDefinesByProperties` ids.
pub(super) struct ScannedSource {
    pub(super) index: crate::step_index::RecordIndex,
    pub(super) may_prune_upgrade: bool,
    pub(super) owner_histories: Vec<u32>,
    pub(super) rel_defines: Vec<u32>,
}

/// Index every record in source order in a single scan (#7682, #14665).
pub(super) fn scan_source(
    content: &[u8],
    upgrading: Option<crate::schema_unrooted_upgrade::Upgrade>,
    settle_relations: bool,
) -> ScannedSource {
    let mut may_prune_upgrade = false;
    let mut owner_histories: Vec<(u32, usize)> = Vec::new();
    let mut rel_defines: Vec<(u32, usize)> = Vec::new();
    let index = crate::step_index::RecordIndex::build(content, |id, type_name, start| {
        may_prune_upgrade |=
            !may_prune_upgrade && upgrading.is_some_and(|upgrade| upgrade.omitted_type(type_name));
        if type_name.eq_ignore_ascii_case("IFCOWNERHISTORY") {
            owner_histories.push((id, start));
        } else if settle_relations
            && type_name.eq_ignore_ascii_case(crate::relation_set_split::RELATION)
        {
            rel_defines.push((id, start));
        }
    });
    let kept = |rows: Vec<(u32, usize)>| {
        rows.into_iter()
            .filter(|&(id, start)| index.is_kept(id, start))
            .map(|(id, _)| id)
            .collect()
    };
    ScannedSource {
        owner_histories: kept(owner_histories),
        rel_defines: kept(rel_defines),
        index,
        may_prune_upgrade,
    }
}

/// Write one record this exporter SYNTHESIZES (a property set, its properties,
/// the relationship that attaches it), through the IFC2X3 required-slot fills
/// when the output is IFC2X3.
///
/// These records never reach `convert_step_line` — they are built here, after
/// the emit loop — so before #4714 they went out with `$` in `OwnerHistory`,
/// which IFC2X3 requires, even when the file had an owner history to point
/// them at. Source records are filled inside the converter; these are filled
/// here, through the same object, so both land in the same counters.
fn write_synthesized<W: Write>(
    out: &mut W,
    line: String,
    targets_ifc2x3: bool,
    slot_fill: &mut crate::schema_ifc2x3_slots::Ifc2x3SlotFill,
) -> std::io::Result<()> {
    let line = if targets_ifc2x3 { slot_fill.apply(line) } else { line };
    out.write_all(line.as_bytes())?;
    out.write_all(b"\n")
}

/// Property mutations grouped by (entity, pset) in first-seen order, and how
/// many were refused: only an entity actually present in the export takes
/// one, and only a value that is one STEP value (EXPORT-STEP-26).
#[allow(clippy::type_complexity)]
fn group_property_mutations<'a>(
    mutations: &'a [crate::PropMutation],
    written_ids: &HashSet<u32>,
) -> (Vec<((u32, String), Vec<(&'a str, &'a str)>)>, usize) {
    let mut refused = 0usize;
    let mut groups: Vec<((u32, String), Vec<(&str, &str)>)> = Vec::new();
    let mut index_of: HashMap<(u32, String), usize> = HashMap::new();
    for m in mutations {
        if !written_ids.contains(&m.express_id) || !crate::step_slot::is_step_value(&m.value) {
            refused += 1;
            continue;
        }
        let key = (m.express_id, m.pset_name.clone());
        let idx = *index_of.entry(key.clone()).or_insert_with(|| {
            groups.push((key.clone(), Vec::new()));
            groups.len() - 1
        });
        groups[idx].1.push((m.prop_name.as_str(), m.value.as_str()));
    }
    (groups, refused)
}

/// Resolve the included entity set and its forward `#`-reference closure.
pub(super) fn resolve_included_closure(
    order: &[u32],
    line_of: &HashMap<u32, (usize, usize)>,
    content: &[u8],
    opts: &StepOptions,
) -> (HashSet<u32>, usize) {
    let mut refused_refs = 0usize;
    let included: HashSet<u32> = match &opts.included {
        None => order.iter().copied().collect(),
        Some(roots) => {
            let mut keep: HashSet<u32> = HashSet::new();
            let mut stack: Vec<u32> = roots.clone();
            let mut refs = Vec::new();
            while let Some(id) = stack.pop() {
                if !keep.insert(id) {
                    continue;
                }
                if let Some(&(s, e)) = line_of.get(&id) {
                    refs.clear();
                    refs_in_line_counted(&content[s..e], &mut refs, &mut refused_refs);
                    for &r in &refs {
                        if !keep.contains(&r) {
                            stack.push(r);
                        }
                    }
                }
            }
            keep
        }
    };
    (included, refused_refs)
}

/// Convert (when converting schemas) and write one source or copy record,
/// applying any planned IFC2X3 relation rewrite and immediately emitting its
/// split relations through the same conversion path (#14665).
pub(super) fn write_settled_record<W: Write>(
    body: &mut W,
    text: String,
    id: u32,
    settled: Option<crate::relation_set_split::SettledLine>,
    ctx: &ConvertCtx<'_>,
    slot_fill: &mut crate::schema_ifc2x3_slots::Ifc2x3SlotFill,
    checks: &mut crate::schema_enum::ConversionChecks,
) -> std::io::Result<usize> {
    let rewritten = settled
        .as_ref()
        .and_then(|s| crate::relation_set_split::apply_settled(&text, s));
    let line = rewritten.unwrap_or(text);
    if !write_step_record(body, &line, id, ctx, slot_fill, checks)? {
        return Ok(0);
    }
    let mut written = 1usize;
    for (part_id, part_line) in settled.into_iter().flat_map(|s| s.added) {
        if write_step_record(body, &part_line, part_id, ctx, slot_fill, checks)? {
            written += 1;
        }
    }
    Ok(written)
}

/// Convert (when converting schemas) and write one source or copy record.
fn write_step_record<W: Write>(
    body: &mut W,
    text: &str,
    id: u32,
    ctx: &ConvertCtx<'_>,
    slot_fill: &mut crate::schema_ifc2x3_slots::Ifc2x3SlotFill,
    checks: &mut crate::schema_enum::ConversionChecks,
) -> std::io::Result<bool> {
    if ctx.converting {
        let converted = crate::schema_convert::convert_step_line(
            text,
            ctx.source_schema,
            ctx.target_schema,
            id,
            slot_fill,
            Some(checks),
        )?;
        // A record the conversion does not write (#10763).
        if converted.is_empty() {
            return Ok(false);
        }
        body.write_all(converted.as_bytes())?;
    } else {
        body.write_all(text.as_bytes())?;
    }
    body.write_all(b"\n")?;
    Ok(true)
}

/// Plan IFC2X3 `IfcRelDefinesByProperties` splits and shared-set settlement
/// before emission (#14665), so split relations are written right after their
/// original and go through `convert_step_line`.
pub(super) fn plan_ifc2x3_relations(
    ctx: &super::StepRecords<'_>,
    ids: &mut crate::step_ids::IdAllocator,
) -> crate::relation_set_split::SettledPlan {
    use crate::relation_set_split::{set_name_from_line, settle, RelationRecord, RELATION};
    use crate::step_text::{apply_attr_mutations_counted, merge_edits, renumber};

    let mut records = Vec::new();
    let mut ignored = 0usize;
    for &id in ctx.rel_defines {
        if !ctx.included.contains(&id)
            || ctx.flatten.drops(id)
            || ctx.checks.drops(id)
            || ctx.checks.georef.drops(id)
        {
            continue;
        }
        let Some(&(s, e)) = ctx.line_of.get(&id) else {
            continue;
        };
        let raw = String::from_utf8_lossy(&ctx.content[s..e]);
        let line = match merge_edits(ctx.muts_by_id.get(&id), ctx.repointed.get(&id)) {
            Some(edits) => apply_attr_mutations_counted(&raw, &edits, &mut ignored),
            None => raw.into_owned(),
        };
        records.push(RelationRecord {
            id,
            line,
            multi_sets: None,
        });
    }
    for (copy_id, source_id, edits) in ctx.copies.iter().filter(|c| !ctx.flatten.drops(c.0)) {
        let Some(&(s0, e0)) = ctx.line_of.get(source_id) else {
            continue;
        };
        let raw = String::from_utf8_lossy(&ctx.content[s0..e0]);
        let is_rel = crate::step_record_frame::record_head(&raw)
            .is_some_and(|head| head.type_name(&raw).eq_ignore_ascii_case(RELATION));
        if !is_rel {
            continue;
        }
        let edited = crate::step_cow::apply_copy_edits(
            &raw,
            ctx.muts_by_id.get(source_id),
            edits,
            &mut ignored,
        );
        records.push(RelationRecord {
            id: *copy_id,
            line: renumber(&edited, *copy_id),
            multi_sets: None,
        });
    }
    if records.is_empty() {
        return Default::default();
    }
    settle(
        &records,
        &HashSet::new(),
        true,
        |set_id| {
            let &(s, e) = ctx.line_of.get(&set_id)?;
            let raw = String::from_utf8_lossy(&ctx.content[s..e]);
            let mut ignored = 0usize;
            let line = match merge_edits(ctx.muts_by_id.get(&set_id), ctx.repointed.get(&set_id)) {
                Some(edits) => apply_attr_mutations_counted(&raw, &edits, &mut ignored),
                None => raw.into_owned(),
            };
            set_name_from_line(&line)
        },
        || {
            let mut used: HashSet<String> = ctx
                .order
                .iter()
                .filter_map(|id| ctx.line_of.get(id))
                .filter_map(|&(s, e)| crate::merged::leading_rooted_global_id(&ctx.content[s..e]))
                .collect();
            let guid_slot = ifc_lite_core::slot::IfcRoot::GLOBAL_ID.index();
            for edits in ctx
                .muts_by_id
                .values()
                .chain(ctx.copies.iter().map(|(_, _, edits)| edits))
            {
                if let Some(raw) = edits.get(&guid_slot) {
                    if let Some(decoded) =
                        ifc_lite_core::step_encoding::decode_step_literal(raw.trim().as_bytes())
                    {
                        used.insert(decoded.into_owned());
                    }
                }
            }
            used
        },
        ids,
    )
}

/// Synthesize new property sets from property mutations (fresh ids past
/// max_id). Every mutation that does not reach the file is counted
/// (#7682, EXPORT-STEP-10). Returns `(written_delta, property_mutations_refused)`.
pub(super) fn emit_synthesized_property_sets<W: Write>(
    body: &mut W,
    mutations: &[crate::PropMutation],
    written_ids: &HashSet<u32>,
    targets_ifc2x3: bool,
    ids: &mut crate::step_ids::IdAllocator,
    slot_fill: &mut crate::schema_ifc2x3_slots::Ifc2x3SlotFill,
) -> std::io::Result<(usize, usize)> {
    let (groups, mut property_mutations_refused) =
        group_property_mutations(mutations, written_ids);
    let mut written = 0usize;
    for ((express_id, pset_name), props) in &groups {
        // One property set costs one id per property plus one for the set
        // and one for the relationship, reserved together: a group that does
        // not fit in the id space left is refused whole, so nothing
        // half-written reaches the file and no id is handed out twice.
        let needed = u32::try_from(props.len()).ok().and_then(|n| n.checked_add(2));
        let Some(mut next) = needed.and_then(|n| ids.reserve(n)) else {
            property_mutations_refused += props.len();
            continue;
        };
        let mut prop_refs: Vec<u32> = Vec::with_capacity(props.len());
        for (pname, value) in props {
            let line = format!(
                "#{next}=IFCPROPERTYSINGLEVALUE({},$,{},$);",
                quoted(pname),
                value
            );
            write_synthesized(body, line, targets_ifc2x3, slot_fill)?;
            prop_refs.push(next);
            next += 1;
            written += 1;
        }
        let (psid, rid) = (next, next + 1);
        let refs_str = prop_refs
            .iter()
            .map(|r| format!("#{r}"))
            .collect::<Vec<_>>()
            .join(",");
        let line = format!(
            "#{psid}=IFCPROPERTYSET('{}',$,{},$,({}));",
            crate::schema_convert::placeholder_guid(psid),
            quoted(pset_name),
            refs_str
        );
        write_synthesized(body, line, targets_ifc2x3, slot_fill)?;
        let line = format!(
            "#{rid}=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#{express_id}),#{psid});",
            crate::schema_convert::placeholder_guid(rid),
        );
        write_synthesized(body, line, targets_ifc2x3, slot_fill)?;
        written += 2;
    }
    Ok((written, property_mutations_refused))
}

/// Counts gathered while emitting a STEP export.
pub(super) struct EmissionCounters {
    pub(super) total: usize,
    pub(super) written: usize,
    pub(super) copies_refused: usize,
    pub(super) refused_refs: usize,
    pub(super) attribute_edits_refused: usize,
    pub(super) property_mutations_refused: usize,
    pub(super) duplicate_records_dropped: usize,
}

/// Build the final [`StepStats`] and combined warning list for [`super::emit`].
pub(super) fn finish_stats(
    c: EmissionCounters,
    slot_fill: &crate::schema_ifc2x3_slots::Ifc2x3SlotFill,
    checks: &crate::schema_enum::ConversionChecks,
    withheld_warnings: Vec<String>,
) -> (crate::StepStats, Vec<String>) {
    let mut warnings = checks.warnings();
    warnings.extend(withheld_warnings);
    let stats = crate::StepStats {
        total: c.total,
        written: c.written,
        copies_refused: c.copies_refused,
        refused_refs: c.refused_refs,
        attribute_edits_refused: c.attribute_edits_refused,
        owner_history_unfilled: slot_fill.owner_history_unfilled(),
        required_slots_unfilled: slot_fill.required_slots_unfilled(),
        ifc4_required_slots_unfilled: checks.ifc4_slots.required_slots_unfilled(),
        enum_values_lost: checks.enums.lost(),
        enum_values_refused: checks.enums.refused(),
        attribute_values_dropped: checks.attribute_values_dropped,
        property_mutations_refused: c.property_mutations_refused,
        duplicate_records_dropped: c.duplicate_records_dropped,
    };
    (stats, warnings)
}
