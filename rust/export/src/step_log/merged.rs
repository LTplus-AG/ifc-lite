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

use std::io;

use crate::merged::{export_merged_models, resolve_output_schema, MergedModel, MergedOptions, MergedStats};
use crate::step_api::StepOptions;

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
    let mut rounded = Vec::new();
    // `hasGeorefEdits`: an empty `georefMutations: {}` requests nothing, so nothing is dropped.
    let requests_georef = |l: &MutationLog| l.georef_mutations.as_ref().is_some_and(super::georef::requests_anything);
    for (i, model) in models.iter().enumerate() {
        let log = logs.get(i).copied().flatten();
        let Some(log) = log.filter(|l| !l.mutations.is_empty() || !l.new_entities.is_empty()) else {
            georef_dropped += usize::from(log.is_some_and(requests_georef));
            baked.push(None);
            continue;
        };
        georef_dropped += usize::from(requests_georef(log));
        let mut edits = log.clone();
        edits.georef_mutations = None;
        // A kept set GlobalId would unify onto another model's set (#12616, #12648).
        let (text, bake_stats) = bake(model.content, &StepOptions::default(), &edits, models.len() > 1, Some(&target))
            .map_err(|e| io::Error::new(e.kind(), format!("model {i}: {e}")))?;
        // A value the bake wrote rounded is gone from the merge's source, so the merge names it (#14817).
        rounded.extend(bake_stats.warnings.into_iter().filter(|w| super::counts::is_rounding(w)).map(|w| format!("Model \"{}\": {w}", model.id)));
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
    let (out, mut stats) = export_merged_models(&inputs, opts);
    if out.is_empty() {
        return Err(io::Error::new(io::ErrorKind::InvalidData, stats.warnings.join("\n")));
    }
    stats.warnings.append(&mut rounded);
    if georef_dropped > 0 {
        stats.warnings.push(format!(
            "{georef_dropped} model log(s) carried georeferencing edits, which a native merged export does not apply yet; export the model on its own to write them."
        ));
    }
    Ok((out, stats))
}
