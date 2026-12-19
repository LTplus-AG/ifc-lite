// SPDX-License-Identifier: MPL-2.0
//! Writing a resolved plan: one pass over the source in file order, each
//! record written as it is read and validated as it is written. Nothing the
//! size of the output is held, except an IFC2X3 DATA section, which is held
//! to place one product per placement (#9209).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Write;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::StepOptions;

use super::index::FileIndex;
use super::source_text;
use super::resolve::Resolution;
use super::removal::{Removal, RemovalReason};
use super::types::{ExportPlan, PlanError, ValidationFinding, WriteReport};
use super::validate::{duplicate_pset_names, StreamValidator};

pub(crate) fn write_output<W: Write>(
    index: &FileIndex,
    schema: &str,
    plan: &ExportPlan,
    resolution: Resolution,
    out: W,
) -> Result<WriteReport, PlanError> {
    let source = index.content();
    let mut out = std::io::BufWriter::with_capacity(1 << 20, out);
    // The exporting application is the originating system, this crate the
    // toolkit that wrote the exchange structure, and the change time the
    // file's time stamp.
    let mut header_opts = StepOptions {
        author: plan.context.author.clone(),
        organization: plan.context.organization.clone(),
        // Without an application; `stamp_header` replaces it with the
        // application's change time when there is one.
        time_stamp: plan.context.time_stamp.clone(),
        filename: plan.context.file_name.clone(),
        ..Default::default()
    };
    let originating = resolution.identity.as_ref().map(|identity| identity.stamp_header(&mut header_opts));
    let source_header = crate::source_header::parse_source_header(source);
    crate::step_header::write_header_originating(&mut out, &header_opts, source_header.as_ref(), schema, originating.as_deref())?;

    let Resolution { appended, edits_by_id, removed, reasons, refusals, patched, added, patched_objects, dropped_representations, findings, .. } =
        resolution;
    let ifc2x3 = crate::schema_convert::targets_ifc2x3(schema);
    // Records are validated as they are written, except under IFC2X3, whose
    // placement pass rewrites and adds records after this loop: those are
    // validated as the pass writes them (#14048).
    let mut input_check = (!ifc2x3).then(|| (StreamValidator::new(schema), DefinedIds::new(index, &removed, &appended)));
    let mut type_upper = String::new();
    let mut attribute_edits_refused = 0usize;
    let mut unapplied: Vec<ValidationFinding> = Vec::new();
    let mut written = 0usize;
    let mut checked = CheckedOutput { out: &mut out, check: ifc2x3.then(|| (StreamValidator::new(schema), Vec::new())) };
    // IFC2X3 places one product per placement (#9209): its records are held to adapt them.
    let mut body = crate::schema_ifc2x3_placements::Body::new(&mut checked, ifc2x3);

    for (id, type_name, start, end) in index.records() {
        if removed.contains(&id) {
            continue;
        }
        // An untouched record is the source's own bytes; an edited one keeps
        // every byte the edits leave alone (`source_text::apply_edits`).
        let bytes = &source[start..end];
        let edited: Option<Vec<u8>> = edits_by_id.get(&id).map(|edits| {
            let before = attribute_edits_refused;
            let edited = source_text::apply_edits(bytes, edits, &mut attribute_edits_refused);
            if attribute_edits_refused > before {
                unapplied.push(ValidationFinding {
                    express_id: Some(id),
                    message: format!("{} planned attribute edit(s) could not be applied", attribute_edits_refused - before),
                });
            }
            edited
        });
        let written_bytes = edited.as_deref().unwrap_or(bytes);
        body.write_all(written_bytes)?;
        body.write_all(b"\n")?;
        written += 1;
        if let Some((validator, defined)) = input_check.as_mut() {
            type_upper.clear();
            type_upper.push_str(type_name);
            type_upper.make_ascii_uppercase();
            validator.record(id, &type_upper, &String::from_utf8_lossy(written_bytes), |r| defined.contains(r));
        }
    }
    for (id, text) in &appended {
        body.write_all(text.as_bytes())?;
        body.write_all(b"\n")?;
        written += 1;
        if let Some((validator, defined)) = input_check.as_mut() {
            validator.record(*id, &appended_type(text), text, |r| defined.contains(r));
        }
    }
    written = written.saturating_add_signed(body.finish()?);
    let validator = match (checked.finish(), input_check) {
        (Some(validator), _) | (None, Some((validator, _))) => validator,
        (None, None) => StreamValidator::new(schema),
    };
    out.write_all(b"ENDSEC;\nEND-ISO-10303-21;\n")?;
    out.flush()?;

    let mut psets = duplicate_sets_on_patched(index, schema, &appended, &edits_by_id, &removed, &patched_objects);
    psets.extend(unapplied);
    psets.extend(findings);
    let mut duplicates: Vec<u32> = index.duplicates.iter().copied().collect();
    duplicates.sort_unstable();
    psets.extend(duplicates.into_iter().map(|id| ValidationFinding {
        express_id: Some(id),
        message: crate::step_index::RecordIndex::duplicate_warning(id),
    }));

    Ok(WriteReport {
        total: index.len(),
        written,
        deleted: removed.len(),
        removed: removals(&removed, &reasons),
        patched,
        added,
        refusals,
        findings: validator.finish(psets),
        dropped_representations,
    })
}

/// The duplicate-set check over the objects the plan patched, reading each
/// relationship and set as it was written.
fn duplicate_sets_on_patched(
    index: &FileIndex,
    schema: &str,
    appended: &[(u32, String)],
    edits_by_id: &HashMap<u32, BTreeMap<usize, String>>,
    removed: &HashSet<u32>,
    patched_objects: &[u32],
) -> Vec<ValidationFinding> {
    let appended_by_id: FxHashMap<u32, &str> = appended.iter().map(|(id, text)| (*id, text.as_str())).collect();
    let final_record = |id: u32| -> Option<(String, String)> {
        if let Some(text) = appended_by_id.get(&id) {
            return Some((appended_type(text), (*text).to_string()));
        }
        if removed.contains(&id) {
            return None;
        }
        // The record as written: the source bytes with the plan's edits.
        let bytes = index.record_bytes(id)?;
        let text = match edits_by_id.get(&id) {
            Some(edits) => String::from_utf8_lossy(&source_text::apply_edits(bytes, edits, &mut 0)).into_owned(),
            None => String::from_utf8_lossy(bytes).into_owned(),
        };
        Some((index.type_of(id)?, text))
    };
    let scope: FxHashSet<u32> = patched_objects.iter().copied().collect();
    let mut rel_ids: Vec<u32> = patched_objects
        .iter()
        .flat_map(|&object| index.referrers(object).iter().map(|&(rel, _)| rel))
        .filter(|rel| !removed.contains(rel) && index.type_of(*rel).as_deref() == Some("IFCRELDEFINESBYPROPERTIES"))
        .chain(appended.iter().filter(|(_, text)| appended_type(text) == "IFCRELDEFINESBYPROPERTIES").map(|(id, _)| *id))
        .collect();
    rel_ids.sort_unstable();
    rel_ids.dedup();
    let rels: Vec<(u32, String)> = rel_ids.into_iter().filter_map(|rel| Some((rel, final_record(rel)?.1))).collect();
    duplicate_pset_names(schema, rels, final_record, |object| scope.contains(&object))
}

/// The writer under the IFC2X3 [`Body`](crate::schema_ifc2x3_placements::Body):
/// validates each record the placement pass writes, in output order, so a
/// rewritten `ObjectPlacement` or an added placement is checked as written.
/// Every other schema streams through unchecked here.
struct CheckedOutput<'o, 's> {
    out: &'o mut dyn Write,
    /// The validator and the bytes after the last record it has read.
    check: Option<(StreamValidator<'s>, Vec<u8>)>,
}

impl<'s> CheckedOutput<'_, 's> {
    /// Read the records in `bytes`, all of them when `last`, otherwise only up
    /// to the first record the scanner could not read whole (as the body cuts
    /// its chunks): how many bytes were read. One cut off by the end of a write
    /// is read with the next.
    fn read(validator: &mut StreamValidator<'s>, bytes: &[u8], last: bool) -> usize {
        let mut scanner = crate::step_text::data_scanner(bytes);
        let mut read = 0;
        let mut type_upper = String::new();
        while let Some((id, type_name, start, end)) = scanner.next_entity() {
            if !last && scanner.malformed_record_starts().first().is_some_and(|&bad| end > bad) {
                break;
            }
            type_upper.clear();
            type_upper.push_str(type_name);
            type_upper.make_ascii_uppercase();
            validator.record_in_order(id, &type_upper, &String::from_utf8_lossy(&bytes[start..end]));
            read = end;
        }
        if last { bytes.len() } else { read }
    }

    fn finish(self) -> Option<StreamValidator<'s>> {
        let (mut validator, tail) = self.check?;
        Self::read(&mut validator, &tail, true);
        Some(validator)
    }
}

impl Write for CheckedOutput<'_, '_> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.out.write_all(buf)?;
        if let Some((validator, tail)) = self.check.as_mut() {
            // A body chunk ends after a whole record, so it is read where it
            // is; only a record a write cuts off is copied, to be read with
            // the next write.
            if tail.is_empty() {
                let read = Self::read(validator, buf, false);
                tail.extend_from_slice(&buf[read..]);
            } else {
                tail.extend_from_slice(buf);
                let read = Self::read(validator, tail, false);
                tail.drain(..read);
            }
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.out.flush()
    }
}

/// UPPERCASE type of a record this executor synthesized.
fn appended_type(text: &str) -> String {
    ifc_lite_core::parser::StepRecord::parse(text.as_bytes())
        .and_then(|record| record.keyword())
        .map(str::to_ascii_uppercase)
        .unwrap_or_default()
}

/// Every id declared in the output: the source's, less what was removed,
/// plus what was appended. A bitset over the id range when ids are dense
/// enough for that to be small; otherwise the source index answers directly.
struct DefinedIds<'i, 'a> {
    bits: Option<Vec<u64>>,
    index: &'i FileIndex<'a>,
    removed: &'i HashSet<u32>,
    appended: FxHashSet<u32>,
}

impl<'i, 'a> DefinedIds<'i, 'a> {
    fn new(index: &'i FileIndex<'a>, removed: &'i HashSet<u32>, appended: &[(u32, String)]) -> Self {
        let top = appended.iter().map(|&(id, _)| id).fold(index.max_id, u32::max) as u64;
        let dense = top <= 64 * index.len() as u64 + (1 << 20);
        let bits = dense.then(|| {
            let mut bits = vec![0u64; (top / 64 + 1) as usize];
            index.for_each_id(|id| bits[id as usize / 64] |= 1 << (id % 64));
            for &id in removed {
                if let Some(word) = bits.get_mut(id as usize / 64) {
                    *word &= !(1 << (id % 64));
                }
            }
            for &(id, _) in appended {
                bits[id as usize / 64] |= 1 << (id % 64);
            }
            bits
        });
        let appended = if bits.is_some() { FxHashSet::default() } else { appended.iter().map(|&(id, _)| id).collect() };
        Self { bits, index, removed, appended }
    }

    fn contains(&self, id: u32) -> bool {
        match &self.bits {
            Some(bits) => bits.get(id as usize / 64).is_some_and(|w| w & (1 << (id % 64)) != 0),
            None => (self.index.contains(id) && !self.removed.contains(&id)) || self.appended.contains(&id),
        }
    }
}

/// Every removed record and why, by id: the reason the resolution recorded,
/// or replaced for what a patch removed itself (an old placement chain or
/// body).
fn removals(removed: &HashSet<u32>, reasons: &HashMap<u32, RemovalReason>) -> Vec<Removal> {
    let mut out: Vec<Removal> =
        removed.iter().map(|&id| Removal::new(id, reasons.get(&id).copied().unwrap_or(RemovalReason::Replaced))).collect();
    out.sort_unstable_by_key(|r| r.express_id);
    out
}
