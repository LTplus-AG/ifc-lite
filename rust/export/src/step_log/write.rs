// SPDX-License-Identifier: MPL-2.0
//! Plan log edits, count them in the header, and write the source and generated records.
//! A deferred schema conversion can add records, so its header is written after the count is known.
//!
//! Output order is the TypeScript `StepExporter`'s: source records in
//! file order (minus the ones withheld or moved), then the generated
//! property sets, the generated quantity sets, and last the type objects whose
//! `HasPropertySets` was repointed.

mod prepare;

use std::collections::HashSet;
use std::io::{self, Write};

use crate::schema_detect::detect_schema;
use crate::step_api::{StepOptions, StepStats};

use super::attrs::schema_family;
use super::base::BaseSets;
use super::collect::{collect, retain_regenerated_sources, retain_shared_atoms};
use super::finished::{Changed, Finished};
use super::generate::generate;
use super::created::write_created;
use super::replay::replay;
use super::pass::Pass;
use super::source::Source;
use super::wire::MutationLog;
use prepare::EmitCtx;

/// What a mutation-log export reports beyond [`StepStats`].
#[derive(Debug, Clone, Default, PartialEq)]
#[non_exhaustive]
pub struct LogExportStats {
    /// Records written, and the conversion counters, as the plain writer
    /// reports them. `attribute_edits_refused` counts named edits a REAL slot
    /// refused.
    pub written: usize,
    /// Records in the source.
    pub total: usize,
    /// Records added by the log or deferred conversion (`StepExportResult.stats.newEntityCount`).
    pub new_entities: usize,
    /// Source records the log changed, counted per entity
    /// (`modifiedEntityCount`).
    pub modified_entities: usize,
    /// Non-fatal refusals and withheld records, in the TypeScript exporter's
    /// wording where it has one.
    pub warnings: Vec<String>,
    /// The conversion and refusal counters of the plain writer.
    pub step: StepCounters,
}

/// [`StepStats`]' counters, carried over for a caller that reads them.
#[derive(Debug, Clone, Default, PartialEq)]
#[non_exhaustive]
pub struct StepCounters {
    pub attribute_edits_refused: usize,
    pub owner_history_unfilled: usize,
    pub required_slots_unfilled: usize,
    pub ifc4_required_slots_unfilled: usize,
    pub enum_values_lost: usize,
    pub enum_values_refused: usize,
    /// Non-`$` attribute values a conversion had no target slot for (#7683).
    pub attribute_values_dropped: usize,
    /// Source records dropped because a later record has their express id
    /// (#7682); each is also named in the warnings.
    pub duplicate_records_dropped: usize,
}

impl From<&LogExportStats> for StepStats {
    fn from(s: &LogExportStats) -> Self {
        StepStats {
            total: s.total,
            written: s.written,
            copies_refused: 0,
            refused_refs: 0,
            attribute_edits_refused: s.step.attribute_edits_refused,
            owner_history_unfilled: s.step.owner_history_unfilled,
            required_slots_unfilled: s.step.required_slots_unfilled,
            ifc4_required_slots_unfilled: s.step.ifc4_required_slots_unfilled,
            enum_values_lost: s.step.enum_values_lost,
            enum_values_refused: s.step.enum_values_refused,
            attribute_values_dropped: s.step.attribute_values_dropped,
            // The log path takes no `PropMutation`s (they are refused up front).
            property_mutations_refused: 0,
            duplicate_records_dropped: s.step.duplicate_records_dropped,
        }
    }
}

fn invalid(msg: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, msg.into())
}

/// Export `content` with the edits in `log` applied, as a string.
///
/// Byte-identical to the TypeScript `StepExporter` given the same source and
/// the same log (`importMutations` into a view wired like the viewer's),
/// except the GlobalIds of records this export generates. Errs, writing
/// nothing, when the log carries a mutation kind this writer does not apply
/// yet, or when `opts` asks for something the log path does not combine with
/// (`included`, or the per-edit vectors of the plain writer).
pub fn export_step_with_log(
    content: &[u8],
    opts: &StepOptions,
    log: &MutationLog,
) -> io::Result<(String, LogExportStats)> {
    bake(content, opts, log, false, None).map(|(text, stats, _)| (text, stats))
}

/// [`export_step_with_log`]; `fresh_sets` gives every regenerated set a new
/// GlobalId, as the merge bake needs (`freshEditedSetGlobalIds`, #12616).
/// `merge_target`: the schema of the merge this bake is for. The merge leaves out the
/// `IfcQuantityNumber`s its target lacks (#14882), and that target decides whether a
/// count keeps a fraction (#14817).
/// Third in the result are the changes behind the `warnings` for a value rounded, or left
/// out, where only whole numbers can stand: a merge can still drop such a value (#14870).
pub(crate) fn bake(content: &[u8], opts: &StepOptions, log: &MutationLog, fresh_sets: bool, merge_target: Option<&str>) -> io::Result<(String, LogExportStats, Vec<Changed>)> {
    validate_log_options(opts)?;
    let explicit_schema = crate::file_schema::validate_target_schema(opts.schema.as_deref())?;
    let mut buf = Vec::with_capacity(content.len());
    let (stats, changed) = emit(content, opts, explicit_schema, log, fresh_sets, merge_target, &mut buf)?;
    let out = String::from_utf8(buf).expect("the writer emits UTF-8");
    Ok((out, stats, changed))
}

/// [`export_step_with_log`], writing as it goes. The source is read, never
/// copied. Deletions and conversions that need file-wide reference repair
/// hold DATA until dependencies or placements have been settled.
pub fn export_step_with_log_to_writer<W: Write>(
    content: &[u8],
    opts: &StepOptions,
    log: &MutationLog,
    w: &mut W,
) -> io::Result<LogExportStats> {
    validate_log_options(opts)?;
    let explicit_schema = crate::file_schema::validate_target_schema(opts.schema.as_deref())?;
    let mut buffered = io::BufWriter::with_capacity(1 << 20, w);
    let (stats, _) = emit(content, opts, explicit_schema, log, false, None, &mut buffered)?;
    buffered.flush()?;
    Ok(stats)
}

/// Every entity id the log names, the set the base-set maps are built for.
fn touched(log: &MutationLog) -> HashSet<u32> {
    log.active_mutations().map(|m| m.entity_id).collect()
}

/// The export's conversion checks, with its material records as it writes
/// them (#10763): every edited record (a retype too) and every created one,
/// against what the pass emits.
#[allow(clippy::too_many_arguments)]
fn checks_for(content: &[u8], source_label: &str, target: &str, opts: &StepOptions, log: &MutationLog, src: &Source<'_>, pass: &mut super::pass::Pass<'_, '_>) -> crate::schema_enum::ConversionChecks {
    let unchanged = log.is_empty();
    let mut checks = crate::schema_enum::ConversionChecks::for_source(content, source_label, target, opts, unchanged, &|id, start| src.span(id).is_some_and(|(kept, _)| kept == start), &mut || pass.ids.allocate());
    let written = pass.mutated_lines.iter().filter_map(|(id, (line, _))| Some((*id, line.as_deref().ok()?))).chain(pass.created_lines.iter().map(|(id, l)| (*id, l.as_str())));
    let retained = |id| pass.will_be_emitted(id) && !matches!(pass.mutated_lines.get(&id), Some((Err(_), _)));
    checks.materials.with_effective(crate::schema_convert::canon(source_label), &retained, written);
    checks.boundaries.restrict(&pass.left_out); // #11457: only the boundaries judged up front
    checks
}

/// The header, naming the source's schema token unless this export converts,
/// with how many records the log modified.
fn write_header<W: Write>(out: &mut W, opts: &StepOptions, content: &[u8], converting: bool, target: &str, modifications: usize) -> io::Result<()> {
    let source_header = crate::source_header::parse_source_header(content);
    let header_schema = crate::file_schema::declared_token(source_header.as_ref(), converting, target);
    crate::step_header::write_header_counted(out, opts, source_header.as_ref(), header_schema, modifications)
}

/// The FILE_SCHEMA this export declares: the source's token unless it converts. It decides whether
/// IfcMapConversionScaled may be written (TS: `pass.schemaToken`).
fn declared_schema(content: &[u8], converting: bool, target: &str) -> String {
    let source_header = crate::source_header::parse_source_header(content);
    crate::file_schema::declared_token(source_header.as_ref(), converting, target).to_string()
}

fn check_created_ids(src: &Source<'_>, log: &MutationLog) -> io::Result<()> {
    // A created entity never reuses a source id (the mutation layer's
    // watermark allocates past the file's highest one), so a log that creates
    // one under a source id, even one it deletes again, was written against
    // another file. Writing either record would silently drop the other, and
    // a later delete of the created one would tombstone the source record
    // (#7682, EXPORT-STEP-26). The TypeScript writer throws the same text.
    let created = log.new_entities.iter().map(|e| e.express_id).chain(
        log.active_mutations().filter(|m| m.kind == super::wire::MutationKind::CreateEntity).map(|m| m.entity_id),
    );
    if let Some(id) = created.into_iter().find(|&id| src.has(id)) {
        return Err(invalid(format!(
            "export_step_with_log: created entity #{id} reuses source id #{id}: the log was not written against this file"
        )));
    }
    Ok(())
}

fn body_has(pass: &Pass<'_, '_>, content: &[u8], contains: impl Fn(&[u8]) -> bool) -> bool {
    contains(content)
        || pass.created_lines.iter().any(|(_, text)| contains(text.as_bytes()))
        || pass.mutated_lines.values().filter_map(|(text, _)| text.as_deref().ok()).any(|text| contains(text.as_bytes()))
}

fn validate_log_options(opts: &StepOptions) -> io::Result<()> {
    if opts.included.is_some() {
        return Err(invalid("export_step_with_log: `included` is not supported with a mutation log"));
    }
    if !opts.attribute_mutations.is_empty() || !opts.property_mutations.is_empty() || !opts.copy_on_write.is_empty() {
        return Err(invalid(
            "export_step_with_log: pass edits in the log, not in StepOptions' attribute/property/copy-on-write vectors",
        ));
    }
    Ok(())
}

/// The records of the file that this log made an `IfcQuantityNumber`, where `target` lacks it.
fn retyped_numbers(pass: &Pass<'_, '_>, target: &str) -> Vec<u32> {
    pass.mutated_lines.iter().filter(|(id, _)| pass.overlay.retypes.contains_key(id)).filter_map(|(&id, (line, _))| {
        let stood = pass.record_type(id).is_some_and(|ty| crate::schema_quantity_number::omits(&ty, crate::schema_convert::canon(target)));
        crate::schema_quantity_number::omitted_record(line.as_deref().ok()?, target).filter(|_| !stood)
    }).collect()
}

/// Names what was rounded in the edited records of the file, those this export writes (#14870).
fn report_edited(pass: &mut Pass<'_, '_>) {
    let mut rounded: Vec<_> = pass.mutated_lines.iter_mut().filter(|(_, (line, _))| line.is_ok())
        .map(|(&id, (_, delivery))| (id, std::mem::take(&mut delivery.rounded))).collect();
    rounded.sort_unstable_by_key(|(id, _)| *id);
    for (id, rounded) in rounded {
        let upper = pass.type_of(id).unwrap_or_default();
        rounded.report(pass, id, &upper);
    }
}

fn emit<W: Write>(
    content: &[u8],
    opts: &StepOptions,
    explicit_schema: Option<String>,
    log: &MutationLog,
    fresh_sets: bool,
    merge_target: Option<&str>,
    out: &mut W,
) -> io::Result<(LogExportStats, Vec<Changed>)> {
    let mut src = Source::index(content);
    check_created_ids(&src, log)?;
    let family = schema_family(content);
    let source_label = detect_schema(content);
    let converting = explicit_schema.as_deref()
        .is_some_and(|target| crate::schema_convert::needs_conversion(&source_label, target));
    let target = explicit_schema.unwrap_or_else(|| source_label.clone());

    src.preserve_latin1 = crate::schema_typed_properties::applies_to_source(content, &source_label, &target);
    let target_is_ifc2x3 = crate::schema_convert::targets_ifc2x3(&target);
    if target_is_ifc2x3 && log.georef_mutations.as_ref().is_some_and(super::georef::requests_anything) {
        return Err(invalid(format!("export_step_with_log: {}", super::georef::IFC2X3_REFUSAL)));
    }
    let wanted = touched(log);
    let mut base = BaseSets::new(&src, family, &wanted);
    let overlay = replay(log, &mut base)
        .map_err(|e| invalid(format!("export_step_with_log: {}", e.0)))?;
    let mut pass = Pass::new(&src, family, overlay);
    pass.fresh_set_global_ids = fresh_sets;
    (pass.converting, pass.target_ifc2x3) = (converting, target_is_ifc2x3);
    pass.count_schema = crate::schema_convert::canon(merge_target.unwrap_or(&target));
    pass.whole_counts = super::counts::are_whole(pass.count_schema);
    // Of a deleted id no record is written, not even the last.
    let repeats: Vec<String> = src.duplicates.iter().filter(|&&id| !pass.is_deleted(id))
        .map(|&id| crate::step_index::RecordIndex::duplicate_warning(id)).collect();
    pass.warnings.extend(repeats);
    pass.warnings.append(&mut pass.overlay.rename_warnings);
    let unwritable = |e: super::values::Unwritable| invalid(format!("export_step_with_log: {}", e.0));
    let collected = collect(&mut pass, &mut base).map_err(unwritable)?;
    let regenerated: Vec<(u32, &str)> = collected.new_psets.iter().flat_map(|(host, sets, ..)| sets.iter().map(|set| (*host, set.name.as_str()))).collect();
    if let Some(georef) = &log.georef_mutations {
        super::georef::apply(&mut pass, georef, &regenerated, &declared_schema(content, converting, &target)).map_err(unwritable)?;
        super::georef_sets::update(&mut pass, georef, regenerated.iter().map(|(_, name)| *name)).map_err(unwritable)?;
    }
    super::deleted_project::warn(&mut pass, &regenerated);
    retain_regenerated_sources(&mut pass, &collected);
    retain_shared_atoms(&mut pass);
    if converting { pass.left_out = super::boundaries_left_out(&pass, &src, &collected, &source_label, &target); }

    // Count rewritten source lines before the header, using the stream’s filter so withheld lines nominate nothing.
    prepare::prepare_edited_lines(&mut pass, &src)?;
    report_edited(&mut pass);
    prepare::prepare_split_relations(&mut pass, &src)?;
    generate(&mut pass, collected).map_err(unwritable)?;
    write_created(&mut pass).map_err(unwritable)?;

    let typed_properties = src.preserve_latin1 || (crate::schema_typed_properties::applies(&source_label, &target)
        && (!pass.overlay.retype_order.is_empty() || !pass.created_lines.is_empty()));
    let mut slot_fill = crate::schema_ifc2x3_slots::Ifc2x3SlotFill::new(pass.fallback_owner_history());
    let mut checks = checks_for(content, &source_label, &target, opts, log, &src, &mut pass); // #10763: its material records too
    checks.typed_properties.enabled = typed_properties;
    let defer_varying = body_has(&pass, content, |bytes| checks.structural.buffers_varying(bytes));
    let temporal_buffer = body_has(&pass, content, |bytes| {
        crate::schema_value_forms::ValueForms::buffers_temporal_values(bytes, &source_label, &target)
    });
    checks.forms.durations.log_unit_graph = temporal_buffer.then(String::new);
    if target_is_ifc2x3 || temporal_buffer { checks.forms.defer_temporal_values(); }
    let may_prune_upgrade = crate::schema_unrooted_upgrade::Upgrade::between(&source_label, &target).filter(|upgrade|
        !pass.overlay.retype_order.is_empty() || !pass.created_lines.is_empty()
            || !pass.left_out.is_empty() || pass.generated.iter().any(|(_, line)| crate::schema_quantity_number::omitted_record(line, &target).is_some())
            || upgrade.seeds(content).next().is_some());
    // Without a conversion only what this log wrote is left out: a record already in the file stays (#14882).
    if !converting && merge_target.is_none() {
        let numbers: Vec<u32> = pass.generated.iter().chain(&pass.created_lines)
            .filter_map(|(_, line)| crate::schema_quantity_number::omitted_record(line, &target))
            .chain(retyped_numbers(&pass, &target)).collect();
        pass.omitted_type_assignments.extend(numbers);
    }
    let omits_quantities = !converting && !pass.omitted_type_assignments.is_empty();
    let mut new_entities = pass.new_entity_count;
    let may_drop_assignment = omits_quantities || !pass.overlay.retypes.is_empty()
        && (!src.of_type("IFCRELDEFINESBYTYPE").is_empty() || !pass.omitted_type_assignments.is_empty()
            || pass.overlay.retypes.values().any(|(ty, _)| ty.eq_ignore_ascii_case("IFCRELDEFINESBYTYPE")));
    // A source record can be withheld after an earlier user has been written.
    // Keep that decision out of the streaming filter so order cannot affect it.
    let may_withhold = !pass.overlay.tombstones.is_empty() || !pass.withheld_created.is_empty()
        || pass.mutated_lines.values().any(|(line, _)| line.is_err());
    let delay_header = defer_varying || may_prune_upgrade.is_some() || may_drop_assignment || may_withhold;
    let rounded = std::mem::take(&mut pass.rounded);
    let check_values = converting || may_withhold || may_drop_assignment;
    let wanted = if check_values { rounded.iter().map(|c| c.record).collect() } else { HashSet::new() };
    let mut out = Finished::new(out, wanted);
    let mut modified_count = pass.ledger.modified_count(&HashSet::new());
    let header = |mut out: &mut dyn Write, edits| write_header(&mut out, opts, content, converting, &target, edits);
    if !delay_header { header(&mut out, modified_count + new_entities)?; }
    let mut body = crate::schema_ifc2x3_placements::Body::for_conversion(
        &mut out, target_is_ifc2x3, delay_header || temporal_buffer || typed_properties, may_prune_upgrade,
    );
    for &id in pass.left_out.iter().chain(&pass.withheld_created) { body.note_omitted(id); }
    let mut flatten = crate::schema_style_flatten::StyleFlatten::for_export(content, &source_label, &target); flatten.note_all(content, pass.mutated_lines.iter().filter_map(|(id, (t, _))| Some((*id, t.as_deref().ok()?)))
        .chain(pass.generated.iter().chain(&pass.rewritten_lines).chain(&pass.georef_lines).chain(&pass.created_lines).map(|(id, l)| (*id, l.as_str()))));
    flatten.retain_grids(|id| !pass.skip.contains(&id) && !pass.is_deleted(id));
    let emit_ctx = EmitCtx {
        converting,
        from: &source_label,
        to: &target,
    };
    let mut written = prepare::write_body_records(
        &mut body,
        &mut pass,
        &src,
        &emit_ctx,
        &mut slot_fill,
        &mut checks,
        &flatten,
    )?;
    body.prune_type_assignments(&target, pass.omitted_type_assignments);
    let (delta, deferred_entities) = checks.finish_with_header(body, target_is_ifc2x3.then_some(&mut slot_fill), pass.ids, &mut |out, varying, omitted| {
        if !delay_header { return Ok(()); }
        new_entities -= pass.generated.iter().chain(&pass.georef_lines).chain(&pass.created_lines).chain(pass.split_lines.values().flatten())
            .filter(|(id, _)| omitted.contains(id)).count();
        if !omitted.is_empty() {
            modified_count = pass.ledger.modified_count(omitted);
            pass.changed.retain(|change| !omitted.contains(&change.record));
        }
        header(out, modified_count + new_entities + varying)
    })?;
    written = written.checked_add_signed(delta).unwrap_or(written);
    out.write_all(b"ENDSEC;\nEND-ISO-10303-21;\n")?;

    let mut changed = std::mem::take(&mut pass.changed);
    changed.extend(if check_values { out.keep(rounded, &target) } else { rounded });
    pass.warnings.extend(changed.iter().map(|c| c.message.clone()));
    let stats = prepare::build_export_stats(
        written,
        &src,
        new_entities + deferred_entities,
        modified_count,
        std::mem::take(&mut pass.warnings),
        &slot_fill,
        &checks,
    );
    Ok((stats, changed))
}
