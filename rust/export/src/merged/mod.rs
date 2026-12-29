// SPDX-License-Identifier: MPL-2.0
//! **Merged** multi-model STEP exporter. A native (Rust) port of
//! `packages/export/src/merged-exporter.ts`: combine several IFC files into one
//! by offsetting each later model's express ids and rewriting every
//! `#`-reference, while unifying the shared spatial/infrastructure tree so the
//! result is one coherent model rather than N stacked copies.
//!
//! Feature parity with the JS `MergedExporter` (issue #2951):
//! - **Project / infrastructure unification** — later models' `IfcProject` and
//!   the first `IfcUnitAssignment` / representation contexts are dropped and
//!   their references redirected to the first model's. Only a compatible model's:
//!   one with the first model's length unit, and without values in another plane
//!   angle, area or volume unit ([`units`]).
//! - **Spatial unification** — `IfcSite` / `IfcBuilding` / `IfcBuildingStorey`
//!   are matched onto the first model's by name / elevation ([`spatial`]).
//! - **GlobalId reconciliation** — a rooted entity that duplicates a prior
//!   GlobalId in the same unit space is unified (refs remapped to the first
//!   instance) when it is a container or its content matches (#12648);
//!   otherwise it is re-stamped with a deterministic fresh GlobalId ([`guid`]),
//!   so a federated file never carries duplicate GlobalIds.
//! - **Visibility filtering** — a per-model `included` allowlist is honored via
//!   the forward-reference closure ([`plan::resolve_included`]).
//!
//! Values in any other unit (mass, force, currency, ...) are never converted; a
//! warning names the units that differ.
//!
//! Genuine cross-unit rescaling (`unitReconciliation: 'normalize'`) is deferred:
//! a model whose units are incompatible with the first is **federated**
//! (kept as its own project, never mis-scaled) and [`MergedStats::unit_rescale_required`]
//! is set so the caller can gate that case to the JS path.

mod application;
mod declared_units;
mod empty;
mod entry_points;
mod first_model;
pub use entry_points::{export_merged, export_merged_with_stats, try_export_merged};
mod guid;
mod header;
mod line_edit;
pub(crate) use header::resolve_output_schema;
pub(crate) use line_edit::arg_refs;
mod orphan_shape;
mod output;
mod repairs;
mod plan;
mod run;
mod single_parents;
mod spatial;
mod storey_match;
mod type_sets;
mod unit_values;
mod units;
mod warnings;
pub(crate) use warnings::model_warning_label;

pub use guid::{deterministic_global_id, extract_global_id_fast, leading_rooted_global_id};
pub(crate) use guid::read_leading_guid;
pub use units::UnitReconciliation;

pub use spatial::{ContainerMergeStrategy, StoreyMergeStrategy};

/// A single input model for [`export_merged_models`].
pub struct MergedModel<'a> {
    /// Raw IFC/STEP bytes.
    pub content: &'a [u8],
    /// Stable identifier, used to salt re-stamped GlobalIds so they are
    /// reproducible and do not churn when an unrelated model changes size. When
    /// empty, the model's index is used.
    pub id: String,
    /// Express ids to include (visibility). `None` ⇒ the whole model; when set,
    /// the forward-reference closure is added so every emitted `#ref` resolves.
    pub included: Option<Vec<u32>>,
}

impl<'a> MergedModel<'a> {
    /// A model that exports in full with a default (empty) id.
    pub fn new(content: &'a [u8]) -> Self {
        Self { content, id: String::new(), included: None }
    }
}

/// Options for merged export.
pub struct MergedOptions {
    /// FILE_SCHEMA label to write. `None` ⇒ the first model's schema verbatim;
    /// when `Some`, the label must name a supported target schema family or
    /// standard revision (unsupported explicit targets are refused before any
    /// output is written). Each model whose source schema differs is converted
    /// to it.
    pub schema: Option<String>,
    pub description: String,
    pub application: String,
    /// Cross-unit reconciliation policy (see [`UnitReconciliation`]).
    pub unit_reconciliation: UnitReconciliation,
    /// `IfcSite` matching strategy.
    pub merge_sites: ContainerMergeStrategy,
    /// `IfcBuilding` matching strategy.
    pub merge_buildings: ContainerMergeStrategy,
    /// `IfcBuildingStorey` matching strategy.
    pub merge_storeys: StoreyMergeStrategy,
    /// Drop spatial containers (`IfcSite` / `IfcBuilding` / `IfcBuildingStorey` /
    /// `IfcSpace`) that the merge leaves holding nothing — the "Merge Projects"
    /// recipe step that container matching alone does not cover (#3643).
    /// Emptiness is judged on the MERGED model, after visibility filtering and
    /// spatial unification, and an emptied container is simply never planned, so
    /// nothing is written referencing it. Off by default: output is byte-identical
    /// to a merge that never asked for it.
    pub drop_empty_containers: bool,
}

impl Default for MergedOptions {
    fn default() -> Self {
        Self {
            schema: None,
            description: "ViewDefinition [CoordinationView]".to_string(),
            application: "ifc-lite".to_string(),
            unit_reconciliation: UnitReconciliation::default(),
            merge_sites: ContainerMergeStrategy::default(),
            merge_buildings: ContainerMergeStrategy::default(),
            merge_storeys: StoreyMergeStrategy::default(),
            drop_empty_containers: false,
        }
    }
}

/// Coverage stats for a merged export.
pub struct MergedStats {
    /// Number of input models.
    pub models: usize,
    /// Entity lines written.
    pub written: usize,
    /// Models federated as their own `IfcProject` (incompatible units under
    /// `Auto` / `Normalize`).
    pub federated_model_count: usize,
    /// Models left unmerged because placing them would overflow the u32 EXPRESS-id
    /// space. Non-zero means the merge stopped early to avoid wrapping ids; the
    /// caller should route the whole set to a wider-id path if this is hit.
    pub unmerged_model_count: usize,
    /// True when a `Normalize` export encountered an incompatible-unit model
    /// that was federated rather than rescaled — the caller should route that
    /// case to the JS path if true single-project normalization is required.
    pub unit_rescale_required: bool,
    /// Spatial containers dropped for holding nothing, counted in the merged
    /// model (a container unified across three inputs counts once). Always 0
    /// unless [`MergedOptions::drop_empty_containers`] is set.
    pub dropped_container_count: usize,
    /// Human-readable notes (e.g. federation relaxing `IfcSingleProjectInstance`).
    pub warnings: Vec<String>,
}

/// Merge several parsed models into one STEP/IFC string, honoring per-model
/// visibility, spatial-merge strategies, and unit reconciliation.
/// An unsupported explicit target schema or an unrepresentable bounded property
/// (#11117) yields empty output and a diagnostic in `stats.warnings`.
pub fn export_merged_models(models: &[MergedModel], opts: &MergedOptions) -> (String, MergedStats) {
    let (text, stats, _) = merge_with_offsets(models, opts);
    (text, stats)
}

/// [`export_merged_models`], and what was added to the record ids of each model
/// written, in their order.
pub(crate) fn merge_with_offsets(models: &[MergedModel], opts: &MergedOptions) -> (String, MergedStats, Vec<u32>) {
    emit_text(models, opts).unwrap_or_else(|error| {
        let (text, stats) = MergedStats::new(models.len()).refused(error);
        (text, stats, Vec::new())
    })
}

pub(super) fn emit_text(models: &[MergedModel<'_>], opts: &MergedOptions) -> std::io::Result<(String, MergedStats, Vec<u32>)> {
    let schema = header::resolve_output_schema(models, opts)?;
    let (mut text, mut offsets) = (String::new(), Vec::new());
    let stats = emit(models, opts, schema, output::Destination::Text(&mut text), &mut offsets)?;
    Ok((text, stats, offsets))
}

/// Merge into a buffered destination and flush it. Inspect `unmerged_model_count`
/// and `unit_rescale_required` before publishing a file. Use a temporary file
/// because an I/O error can leave a prefix in the destination.
///
/// Replays source records and retains only the working sets of deferred schema
/// repairs. Unsupported explicit target schemas return `InvalidInput` and
/// conversion refusals return `InvalidData`, both before writing any bytes.
pub fn export_merged_models_to_writer<W: std::io::Write>(
    models: &[MergedModel<'_>],
    opts: &MergedOptions,
    writer: &mut W,
) -> std::io::Result<MergedStats> {
    use std::io::Write;
    let schema = header::resolve_output_schema(models, opts)?;
    let mut out = std::io::BufWriter::with_capacity(1 << 20, writer);
    let stats = emit(models, opts, schema, output::Destination::Writer(&mut out), &mut Vec::new())?;
    out.flush()?;
    Ok(stats)
}

fn emit(models: &[MergedModel<'_>], opts: &MergedOptions, schema: String, out: output::Destination<'_>, offsets: &mut Vec<u32>) -> std::io::Result<MergedStats> {
    let header = header::merged_header(opts, &schema);
    let mut stats = MergedStats::new(models.len());
    if models.is_empty() {
        out.publish(header, &output::Body::default())?;
        return Ok(stats);
    }

    let setup = run::MergeSetup::new(models, opts, &schema);
    stats.dropped_container_count = setup.drop_plan.as_ref().map_or(0, |p| p.count);
    let mut merge = run::MergeRun::new(&schema);
    let mut body = output::Body::default();
    for i in 0..models.len() {
        if !merge.merge_model(&setup, i, &mut body, &mut stats)? {
            break;
        }
    }
    *offsets = std::mem::take(&mut merge.offsets);
    merge.finish(&schema, header, stats, body, out)
}

#[cfg(test)]
mod tests;
