// SPDX-License-Identifier: MPL-2.0
//! **STEP / IFC** (ISO-10303-21) exporter — re-serialize the parsed model back to a
//! valid `.ifc` text.
//!
//! Phase 2 **P1**: faithful base re-serialization (original entity lines, regenerated
//! header) + subset export via a forward-`#`-reference closure (so a filtered export
//! never dangles a reference). Entity-type **schema conversion** (IFC2X3↔4↔4X3) and
//! **mutation application** (MutablePropertyView edits bridged from TS) are the P2/P3
//! follow-ons; the structure here is the seam they plug into.

mod emit_helpers;

use std::collections::{BTreeMap, HashMap, HashSet};

pub use crate::step_api::{
    AttrMutation, CopyOnWriteMutation, PropMutation, StepOptions, StepStats,
};

use crate::schema_detect::detect_schema;
use crate::step_text::{apply_attr_mutations_counted, merge_edits, renumber};
use emit_helpers::{ConvertCtx, EmissionCounters};

/// Export the parsed model in `content` as a STEP/IFC string.
///
/// Errs with [`std::io::ErrorKind::InvalidInput`] when an explicit `opts.schema`
/// does not name a supported target schema, or with
/// [`std::io::ErrorKind::InvalidData`] when a source entity's (possibly renamed)
/// type has no representation at all in an explicit `opts.schema` target and is
/// not an `IfcRoot` subtype either — see [`crate::schema_unrepresented`] (#5116).
pub fn export_step(content: &[u8], opts: &StepOptions) -> std::io::Result<String> {
    export_step_with_stats(content, opts).map(|(s, _)| s)
}

/// Like [`export_step`] but also returns coverage stats. For named warnings,
/// use [`export_step_with_diagnostics`]; this legacy return type is unchanged.
pub fn export_step_with_stats(content: &[u8], opts: &StepOptions) -> std::io::Result<(String, StepStats)> {
    export_step_with_diagnostics(content, opts).map(|(text, stats, _)| (text, stats))
}

/// Export STEP text, coverage counters and named conversion diagnostics.
/// Unlike the legacy stats-only API, this reports which structural fields
/// cannot survive the target schema without changing `StepStats`'s layout.
pub fn export_step_with_diagnostics(content: &[u8], opts: &StepOptions) -> std::io::Result<(String, StepStats, Vec<String>)> {
    let explicit_schema = crate::file_schema::validate_target_schema(opts.schema.as_deref())?;
    // Presized for a full re-export, where the output is within a small factor
    // of the source. Not for a subset: 200 MB filtered to a few records would
    // reserve 200 MB, and on wasm that linear memory never comes back.
    let mut buf = match opts.included {
        None => Vec::with_capacity(content.len()),
        Some(_) => Vec::new(),
    };
    // `emit`, not `export_step_to_writer`: a `Vec` needs no buffering, and
    // wrapping one memcpys the whole output through a 1 MiB window for nothing.
    // A Vec's `Write` impl cannot fail for I/O reasons, so an `Err` here is
    // always a schema validation or conversion failure (`emit` also propagates
    // those through this same `io::Result`, see
    // `schema_unrepresented::UnrepresentedEntityError`'s `From` impl) —
    // genuinely fallible now, unlike the `.expect` this replaced.
    let (stats, warnings) = emit(content, opts, explicit_schema, &mut buf)?;
    // Source records and generated records are decoded before writing.
    let out = String::from_utf8(buf).expect("the writer emits UTF-8");
    Ok((out, stats, warnings))
}

/// [`export_step_with_stats`], writing as it goes instead of returning the file.
/// The two cannot drift: that one is this one writing into a `Vec`.
///
/// The gigabyte of `String` that doubled its way there is gone. What replaces
/// it is not free: the entity index measures ~84 bytes a record, so 370 MB on
/// 4.4 M records and ~1.1 GB on 16.8 M, before a byte is written. On a very
/// large model it outweighs the output it stopped holding, and it is not
/// removable -- source order and the reference closure both need it.
///
/// `out` is buffered here, so a bare `File` is fine. A record costs two `write`
/// calls, which unbuffered is two syscalls: measured 15.0 s against 4.3 s on
/// 4.4 M records. A caller who already buffers pays one memcpy through 1 MiB.
// The grouped-property-mutation Vec type is explicit by design; aliasing it
// would hide the (entity, pset) -> [(key, value)] grouping structure.
#[allow(clippy::type_complexity)]
pub fn export_step_to_writer<W: std::io::Write>(
    content: &[u8],
    opts: &StepOptions,
    w: &mut W,
) -> std::io::Result<StepStats> {
    export_step_to_writer_with_diagnostics(content, opts, w).map(|(stats, _)| stats)
}

/// Streaming counterpart of [`export_step_with_diagnostics`].
pub fn export_step_to_writer_with_diagnostics<W: std::io::Write>(content: &[u8], opts: &StepOptions, w: &mut W) -> std::io::Result<(StepStats, Vec<String>)> {
    use std::io::Write as _;
    let explicit_schema = crate::file_schema::validate_target_schema(opts.schema.as_deref())?;
    let mut buffered = std::io::BufWriter::with_capacity(1 << 20, w);
    let stats = emit(content, opts, explicit_schema, &mut buffered)?;
    // Flushed here for the error, not for the bytes: `BufWriter::drop` does
    // flush, it just has nowhere to report a failure and swallows it.
    buffered.flush()?;
    Ok(stats)
}

/// Resolve last-wins attribute edits, excluding anything that is not one STEP value.
#[allow(clippy::type_complexity)]
fn prepared_attribute_edits(opts: &StepOptions) -> (HashMap<u32, BTreeMap<usize, String>>, usize) {
    let mut attribute_edits_refused = 0;
    let mut muts_by_id: HashMap<u32, BTreeMap<usize, String>> = HashMap::new();
    for m in &opts.attribute_mutations {
        if !crate::step_slot::is_step_value(&m.value) {
            attribute_edits_refused += 1;
            continue;
        }
        muts_by_id.entry(m.express_id).or_default().insert(m.index, m.value.clone());
    }

    (muts_by_id, attribute_edits_refused)
}

fn emit<W: std::io::Write>(
    content: &[u8],
    opts: &StepOptions,
    explicit_schema: Option<String>,
    out: &mut W,
) -> std::io::Result<(StepStats, Vec<String>)> {
    // 1. Index every entity line (preserve source order). A repeated id keeps
    // its last record, as core does, and the rest are counted (#7682,
    // EXPORT-STEP-11).
    let source_schema = detect_schema(content);
    let converting = explicit_schema.as_deref()
        .is_some_and(|target| crate::schema_convert::needs_conversion(&source_schema, target));
    let schema = explicit_schema.unwrap_or_else(|| source_schema.clone());
    let upgrading = crate::schema_unrooted_upgrade::Upgrade::between(&source_schema, &schema);
    let settle_relations = converting && crate::schema_convert::targets_ifc2x3(&schema);
    let emit_helpers::ScannedSource {
        index,
        may_prune_upgrade,
        owner_histories,
        rel_defines,
    } = emit_helpers::scan_source(content, upgrading, settle_relations);
    let (order, line_of, max_id) = (&index.order, &index.spans, index.max_id);

    // 2. Resolve the included set + forward reference closure.
    let (included, refused_refs) =
        emit_helpers::resolve_included_closure(order, line_of, content, opts);

    // Read the source HEADER once, here, so the writer can carry its
    // provenance forward instead of blanking it (see `step_header`).
    let source_header = crate::source_header::parse_source_header(content);
    let mut flatten = crate::schema_style_flatten::StyleFlatten::for_export(content, &source_schema, &schema); // D57
    // The slots IFC2X3 requires a value in: `OwnerHistory` from the first owner
    // history this export writes (#4686), the rest from the generated
    // required-slot table (#4714).
    let mut slot_fill = crate::schema_ifc2x3_slots::Ifc2x3SlotFill::new(
        owner_histories.into_iter().find(|id| included.contains(id)),
    );
    let (muts_by_id, mut attribute_edits_refused) = prepared_attribute_edits(opts);
    let mut boundaries_left_out = if converting { crate::schema_space_boundary::plain_left_out(opts, content, &index, &included, &muts_by_id, &source_schema, &schema) } else { HashSet::new() };
    // IFC4-required `$` slots (#5307) and enum members the target lacks (#5365).
    let mut ids = crate::step_ids::IdAllocator::after(max_id);
    let mut checks = crate::schema_enum::ConversionChecks::for_source(content, &source_schema, &schema, opts, true, &|id, start| index.is_kept(id, start), &mut || ids.allocate());
    checks.typed_properties.enabled = crate::schema_typed_properties::applies_to_source(content, &source_schema, &schema);
    // The synthesized property sets below are filled whenever the OUTPUT is
    // IFC2X3, not only when a conversion runs: an IFC2X3 source needs no
    // conversion, and the records this exporter writes for it still have to be
    // valid IFC2X3.
    let targets_ifc2x3 = crate::schema_convert::targets_ifc2x3(&schema);

    let mut withheld_warnings: Vec<String> = Vec::new();

    // Emit copies and repointed referrers together. Share the allocator with property sets (#7682).
    let resolved = crate::step_cow::resolve(&opts.copy_on_write, content, line_of, &included, &muts_by_id, &mut ids);
    let copies_refused = resolved.refused;
    let copies = resolved.copies; flatten.note_edits(content, &copies, &muts_by_id); flatten.retain_grids(|id| included.contains(&id));
    boundaries_left_out.extend(crate::schema_space_boundary::copied_left_out(&copies, content, &index, &muts_by_id, &source_schema, &schema));
    checks.boundaries.restrict(&boundaries_left_out);
    let repointed = resolved.repointed;
    // #10763: the material records as this export writes them.
    checks.materials.note_step(crate::schema_convert::canon(&source_schema), content, line_of, &included, &muts_by_id, &repointed, &copies);

    // 3. Emit header + filtered entities (source order) + footer.
    // The FILE_SCHEMA token, by the TypeScript twin's rule: keep the source's
    // exact identifier unless this export converts, else declare the target
    // family's file identifier (IFC4X3 is written as IFC4X3_ADD2, #5351).
    let header_schema = crate::file_schema::declared_token(source_header.as_ref(), converting, &schema);
    crate::step_header::write_header(out, opts, source_header.as_ref(), header_schema)?;
    // IFC2X3 places one product per placement (#9209): its records are held to adapt them.
    let temporal_buffer = crate::schema_value_forms::ValueForms::buffers_temporal_values(content, &source_schema, &schema);
    let mut body = crate::schema_ifc2x3_placements::Body::for_conversion(&mut *out, targets_ifc2x3, temporal_buffer || checks.structural.buffers_varying(content) || checks.typed_properties.enabled, upgrading.filter(|_| may_prune_upgrade || !boundaries_left_out.is_empty()));
    for &id in &boundaries_left_out { body.note_omitted(id); }
    if targets_ifc2x3 || temporal_buffer { checks.forms.defer_temporal_values(); }

    let records = StepRecords {
        content,
        order,
        line_of,
        rel_defines: &rel_defines,
        included: &included,
        muts_by_id: &muts_by_id,
        repointed: &repointed,
        copies: &copies,
        flatten: &flatten,
        checks: &mut checks,
        boundaries_left_out: &boundaries_left_out,
        attribute_edits_refused: &mut attribute_edits_refused,
        withheld_warnings: &mut withheld_warnings,
    };
    let convert_ctx = ConvertCtx {
        converting,
        source_schema: &source_schema,
        target_schema: &schema,
    };
    let (mut written, written_ids) = records.write(
        &mut body,
        &convert_ctx,
        &mut slot_fill,
        &mut ids,
        !opts.property_mutations.is_empty(),
    )?;

    // 4. Synthesize new property sets from property mutations (fresh ids past
    // max_id). Every mutation that does not reach the file is counted
    // (#7682, EXPORT-STEP-10).
    let (synthesized_written, property_mutations_refused) = emit_helpers::emit_synthesized_property_sets(
        &mut body, &opts.property_mutations, &written_ids, targets_ifc2x3, &mut ids, &mut slot_fill,
    )?;
    written += synthesized_written;

    checks.forms.durations.finish_model(|| crate::schema_project_time_unit::effective_source_scale(content, &index, &muts_by_id, &repointed, &copies));
    written = written.checked_add_signed(checks.finish(body, targets_ifc2x3.then_some(&mut slot_fill), ids)?).unwrap_or(written);
    out.write_all(b"ENDSEC;\nEND-ISO-10303-21;\n")?;

    Ok(emit_helpers::finish_stats(
        EmissionCounters {
            total: order.len(),
            written,
            copies_refused,
            refused_refs,
            attribute_edits_refused,
            property_mutations_refused,
            duplicate_records_dropped: index.duplicates.len(),
        },
        &slot_fill,
        &checks,
        withheld_warnings,
    ))
}

/// The same source records, edits and copies drive relation planning and emission.
struct StepRecords<'a> {
    content: &'a [u8],
    order: &'a [u32],
    line_of: &'a HashMap<u32, (usize, usize)>,
    rel_defines: &'a [u32],
    included: &'a HashSet<u32>,
    muts_by_id: &'a HashMap<u32, BTreeMap<usize, String>>,
    repointed: &'a HashMap<u32, BTreeMap<usize, String>>,
    copies: &'a [crate::step_cow::Copy],
    flatten: &'a crate::schema_style_flatten::StyleFlatten,
    checks: &'a mut crate::schema_enum::ConversionChecks,
    boundaries_left_out: &'a HashSet<u32>,
    attribute_edits_refused: &'a mut usize,
    withheld_warnings: &'a mut Vec<String>,
}

impl StepRecords<'_> {
    /// Settle before writing so copies and originals share one set of owners and ids.
    fn write(
        self,
        body: &mut crate::schema_ifc2x3_placements::Body<'_>,
        convert_ctx: &ConvertCtx<'_>,
        slot_fill: &mut crate::schema_ifc2x3_slots::Ifc2x3SlotFill,
        ids: &mut crate::step_ids::IdAllocator,
        track_written: bool,
    ) -> std::io::Result<(usize, HashSet<u32>)> {
        let mut relation_plan = if convert_ctx.converting
            && crate::schema_convert::targets_ifc2x3(convert_ctx.target_schema)
        {
            emit_helpers::plan_ifc2x3_relations(&self, ids)
        } else {
            Default::default()
        };
        self.withheld_warnings.append(&mut relation_plan.warnings);
        let source_schema = convert_ctx.source_schema;
        let mut written = 0usize;
        let mut written_ids = HashSet::new();
        for id in self.order {
            if !self.included.contains(id)
                || self.flatten.drops(*id)
                || self.checks.drops(*id)
                || self.checks.georef.drops(*id)
                || relation_plan.drop.contains(id)
            {
                continue;
            }
            if let Some(&(s, e)) = self.line_of.get(id) {
                let raw = crate::schema_typed_properties::source_text(
                    &self.content[s..e],
                    self.checks.typed_properties.enabled,
                );
                // Apply root-attribute edits first (original-schema positions), then convert.
                let edited = match merge_edits(self.muts_by_id.get(id), self.repointed.get(id)) {
                    Some(edits) => {
                        apply_attr_mutations_counted(&raw, &edits, self.attribute_edits_refused)
                    }
                    None => raw.into_owned(),
                };
                let Some(edited) = self.flatten.line(source_schema, edited) else {
                    continue;
                };
                let Some(edited) = crate::step_log::scrub_boundaries(
                    edited,
                    *id,
                    source_schema,
                    self.boundaries_left_out,
                    self.withheld_warnings,
                ) else {
                    body.note_omitted(*id);
                    continue;
                };
                let delta = emit_helpers::write_settled_record(
                    body,
                    edited,
                    *id,
                    relation_plan.keep.remove(id),
                    convert_ctx,
                    slot_fill,
                    self.checks,
                )?;
                written += delta;
                if track_written && delta > 0 {
                    written_ids.insert(*id);
                }
            }
        }

        // The copies, emitted rather than appended: counted in `written` and put
        // through `convert_step_line` like every other record.
        for (copy_id, source_id, edits) in self
            .copies
            .iter()
            .filter(|c| !self.flatten.drops(c.0) && !relation_plan.drop.contains(&c.0))
        {
            if let Some(&(s0, e0)) = self.line_of.get(source_id) {
                let raw = crate::schema_typed_properties::source_text(
                    &self.content[s0..e0],
                    self.checks.typed_properties.enabled,
                );
                let edited = crate::step_cow::apply_copy_edits(
                    &raw,
                    self.muts_by_id.get(source_id),
                    edits,
                    self.attribute_edits_refused,
                );
                let Some(renumbered) = self
                    .flatten
                    .line(source_schema, renumber(&edited, *copy_id))
                else {
                    continue;
                };
                let Some(renumbered) = crate::step_log::scrub_boundaries(
                    renumbered,
                    *copy_id,
                    source_schema,
                    self.boundaries_left_out,
                    self.withheld_warnings,
                ) else {
                    body.note_omitted(*copy_id);
                    continue;
                };
                let delta = emit_helpers::write_settled_record(
                    body,
                    renumbered,
                    *copy_id,
                    relation_plan.keep.remove(copy_id),
                    convert_ctx,
                    slot_fill,
                    self.checks,
                )?;
                written += delta;
                if track_written && delta > 0 {
                    written_ids.insert(*copy_id);
                }
            }
        }

        Ok((written, written_ids))
    }
}

#[cfg(test)]
#[path = "step_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "step_roundtrip_tests.rs"]
mod roundtrip_tests;
