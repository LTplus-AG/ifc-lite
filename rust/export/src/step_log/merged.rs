// SPDX-License-Identifier: MPL-2.0
//! Merged export with per-model mutation logs (`MergedExporter.exportAsync`'s
//! `bakeMutatedModels`): each model with pending edits is first written
//! through the mutation-log writer in its own source schema, and the merge
//! then treats the result as that model's source. Unit-aware federation,
//! GlobalId reconciliation and id offsetting are therefore unchanged.
//!
//! The TypeScript bake (`merged-bake.ts`) now also writes a model's
//! georeferencing edits; this writer does not yet, so a log's
//! `georefMutations` are left out of a merged export and the merge says so in
//! its warnings instead of dropping them silently.

use std::collections::HashSet;
use std::io::{self, Write};

use crate::merged::{merge_with_offsets, resolve_output_schema, MergedModel, MergedOptions, MergedStats};
use crate::step_api::StepOptions;

use super::finished::Finished;
use super::wire::MutationLog;
use super::write::bake;

/// [`export_merged_models`] with a mutation log per model (`logs[i]` for
/// `models[i]`; `None`, a missing entry or an empty log leaves the model as it
/// is). Errs, writing nothing, when a model's log cannot be applied (see
/// [`super::export_step_with_log`]).
///
/// A baked model is held in memory for the merge, as the merge itself holds its
/// output; the models without edits are merged from their bytes directly.
pub fn export_merged_models_with_logs(
    models: &[MergedModel],
    logs: &[Option<&MutationLog>],
    opts: &MergedOptions,
) -> io::Result<(String, MergedStats)> {
    let target = resolve_output_schema(models, opts)?;
    let mut baked: Vec<Option<Vec<u8>>> = Vec::with_capacity(models.len());
    let mut georef_dropped = 0usize;
    let (mut baked_warnings, mut changed) = (Vec::new(), Vec::new());
    // `hasGeorefEdits`: an empty `georefMutations: {}` requests nothing, so nothing is dropped.
    let requests_georef = |l: &MutationLog| l.georef_mutations.as_ref().is_some_and(super::georef::requests_anything);
    for (i, model) in models.iter().enumerate() {
        let log = logs.get(i).copied().flatten();
        let Some(log) = log.filter(|l| l.active_mutations().next().is_some() || !l.new_entities.is_empty()) else {
            georef_dropped += usize::from(log.is_some_and(requests_georef));
            baked.push(None);
            continue;
        };
        georef_dropped += usize::from(requests_georef(log));
        let mut edits = log.clone();
        edits.georef_mutations = None;
        // A kept set GlobalId would unify onto another model's set (#12616, #12648).
        let (text, bake_stats, bake_changed) = bake(model.content, &StepOptions::default(), &edits, models.len() > 1, Some(&target))
            .map_err(|e| io::Error::new(e.kind(), format!("model {i}: {e}")))?;
        // The merge reads the baked text, so only the bake can name an edit that is missing from it, or that took
        // other records with it, and a value it changed (#14817, #14870).
        let name = if model.id.is_empty() { i.to_string() } else { format!("\"{}\"", model.id) };
        let label = |message: &str| format!("Model {name}: {message}");
        baked_warnings.extend(bake_stats.warnings.iter().filter(|w| !bake_changed.iter().any(|c| c.message == **w)).map(|w| label(w)));
        changed.extend(bake_changed.into_iter().map(|mut c| { c.message = label(&c.message); (i, c) }));
        baked.push(Some(text.into_bytes()));
    }
    let inputs: Vec<MergedModel> = models
        .iter()
        .zip(&baked)
        .map(|(model, bytes)| MergedModel {
            content: bytes.as_deref().unwrap_or(model.content),
            id: model.id.clone(),
            included: model.included.clone(),
        })
        .collect();
    let (out, mut stats, offsets) = merge_with_offsets(&inputs, opts);
    if out.is_empty() {
        return Err(io::Error::new(io::ErrorKind::InvalidData, stats.warnings.join("\n")));
    }
    // The merge can still drop a record, or in a conversion an attribute: only what its file holds is named.
    let changed: Vec<_> = changed.into_iter().filter_map(|(i, mut c)| { c.record = c.record.checked_add(*offsets.get(i)?)?; Some(c) }).collect();
    let mut sink = io::sink();
    let mut finished = Finished::new(&mut sink, changed.iter().map(|c| c.record).collect());
    finished.write_all(out.as_bytes())?;
    // Once each, but one line per changed value: two equal ones are two values. As the TypeScript merge does.
    let mut listed = HashSet::new();
    baked_warnings.retain(|warning| listed.insert(warning.clone()));
    baked_warnings.extend(finished.keep(changed, &target).into_iter().map(|c| c.message));
    stats.warnings.append(&mut baked_warnings);
    if georef_dropped > 0 {
        stats.warnings.push(format!(
            "{georef_dropped} model log(s) carried georeferencing edits, which a native merged export does not apply yet; export the model on its own to write them."
        ));
    }
    Ok((out, stats))
}
