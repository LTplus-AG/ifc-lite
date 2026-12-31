// SPDX-License-Identifier: MPL-2.0
//! Unit reconciliation for merged export. Ports the length-scale resolution and
//! compatibility test of `merged-exporter.ts` (`resolveUnitScale`,
//! `unitsCompatible`).
//!
//! Two models are *compatible* when their length, plane angle, area and volume
//! units have the same SI scale within a relative tolerance, or the same name
//! where no scale can be read, or when the later model holds no value in the
//! differing unit ([`differing_units`]); only compatible models are unified into one project /
//! unit space, where a later model's `IfcUnitAssignment` is dropped.
//! Genuine cross-unit rescaling (`unitReconciliation: 'normalize'`) is not done
//! natively in this iteration — the caller gates it to the JS path — so the
//! native merge only ever emits a byte-faithful (unscaled) copy of each model,
//! and an incompatible-unit model is federated (kept as its own project) rather
//! than silently mis-scaled.

use std::collections::{BTreeSet, HashSet};

use ifc_lite_core::EntityDecoder;
use ifc_lite_processing::project_units::ProjectOwners;

use super::declared_units::{DeclaredUnit, DeclaredUnits};
use super::unit_values::holds_value_in;
use super::MergedModel;

/// How to reconcile models whose units differ from the first model's.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum UnitReconciliation {
    /// Federate an incompatible-unit model as its own `IfcProject` (JS default).
    #[default]
    Auto,
    /// Request rescaling into the first model's unit. Not performed natively in
    /// this iteration: an incompatible model is federated and
    /// [`super::MergedStats::unit_rescale_required`] is set for the caller to gate.
    Normalize,
    /// Treat every model as sharing the first model's unit (no compatibility
    /// check) — unify regardless of the declared units.
    AssumeShared,
}

/// Relative tolerance for comparing two length unit scale factors (JS `1e-6`).
const UNIT_SCALE_TOLERANCE: f64 = 1e-6;

/// The same for the other units. Files round a conversion factor: a degree as
/// 1.745E-2, a cubic inch as 1.639E-05. The nearest units, degree and gon, are
/// 10 % apart.
const DECLARED_SCALE_TOLERANCE: f64 = 1e-3;

/// The unit verdict for one input model of a merged export.
pub struct ModelUnitMode {
    /// The model unifies into the first model's project / unit space.
    pub compatible: bool,
    /// The unit scale the model's entities live in once merged.
    pub scale: f64,
    /// The model's own declared length unit scale.
    pub source_scale: f64,
    /// The model is kept as its own `IfcProject` (incompatible units).
    pub federated: bool,
    /// The units that keep a federated model apart.
    pub(super) differing: Vec<ComparedUnit>,
    /// The unit types in which a compatible model differs, whose values are
    /// merged unconverted.
    pub(super) dropped: Vec<String>,
    /// `Normalize` was requested but the model was federated instead.
    pub rescale_required: bool,
}

/// Resolve the unit verdict of every input model in one place, so the emit loop
/// and the empty-container pre-pass (which has to know which models unify before
/// anything is written) cannot disagree about what unifies.
pub fn resolve_model_modes(
    models: &[MergedModel],
    reconciliation: UnitReconciliation,
    primary_scale: f64,
) -> Vec<ModelUnitMode> {
    let compare = reconciliation != UnitReconciliation::AssumeShared && models.len() > 1;
    let first = models.first().filter(|_| compare).map(|m| DeclaredUnits::read(m.content).swap_remove(0));
    models
        .iter()
        .enumerate()
        .map(|(i, model)| {
            let source_scale = resolve_length_scale(model.content);
            let unified = |scale, dropped| ModelUnitMode {
                compatible: true, scale, source_scale, federated: false, differing: Vec::new(), dropped, rescale_required: false,
            };
            // The first model anchors the merge. AssumeShared unifies regardless
            // of the declared units, so the model's entities join the FIRST
            // model's unit space: report `primary_scale`, not the model's own.
            let Some(first) = first.as_ref().filter(|_| i > 0) else { return unified(primary_scale, Vec::new()) };
            // Every project of an already merged model must fit, as they all fold into the first model's.
            // One without units says nothing about its lengths; its other values are read in SI.
            let projects: Vec<_> = DeclaredUnits::read(model.content).into_iter().enumerate()
                .map(|(project, units)| {
                    let own = project == 0 || units.is_empty();
                    let length = if own { source_scale } else { units.get("LENGTHUNIT").map_or(1.0, |unit| unit.scale) };
                    (units, length)
                })
                .collect();
            let differing = differing_units(&projects, first, primary_scale, |unit| holds_value_in(model.content, unit));
            let normalize = reconciliation == UnitReconciliation::Normalize;
            // `normalize` unifies models of one length and plane angle unit
            // without rescaling their areas and volumes (#12720).
            let agree = |unit: &ComparedUnit| normalize && matches!(unit, ComparedUnit::Area | ComparedUnit::Volume);
            if differing.iter().all(agree) {
                let mut dropped: BTreeSet<String> = projects.iter().flat_map(|(units, _)| dropped_units(units, first)).collect();
                dropped.extend(differing.iter().map(|unit| format!("{}UNIT", unit.name().to_uppercase())));
                return unified(source_scale, dropped.into_iter().collect());
            }
            ModelUnitMode {
                compatible: false,
                scale: source_scale,
                source_scale,
                federated: true,
                differing,
                dropped: Vec::new(),
                rescale_required: normalize,
            }
        })
        .collect()
}

/// Which entities of the first model belong to a project whose units differ from
/// its first project's (#14634). The twin of `inOtherUnits` in
/// `packages/export/src/merged-first-model-units.ts`.
pub(super) fn in_other_units(content: &[u8], primary_scale: f64, reconciliation: UnitReconciliation) -> impl Fn(u32) -> bool {
    let mut projects = DeclaredUnits::by_project(content);
    let mut other = HashSet::new();
    let mut owners = None;
    if projects.len() > 1 && reconciliation != UnitReconciliation::AssumeShared {
        let (_, first) = projects.remove(0);
        for (id, units) in projects {
            let length = if units.is_empty() { primary_scale } else { units.get("LENGTHUNIT").map_or(1.0, |unit| unit.scale) };
            if !differing_units(&[(units, length)], &first, primary_scale, |unit| holds_value_in(content, unit)).is_empty() {
                other.extend(id);
            }
        }
        if !other.is_empty() {
            owners = Some(ProjectOwners::resolve(content, &mut EntityDecoder::new(content)));
        }
    }
    move |id| owners.as_ref().and_then(|owners| owners.of(id)).is_some_and(|project| other.contains(&project))
}

/// A project unit [`differing_units`] compares, in the order warnings name them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum ComparedUnit {
    Length,
    PlaneAngle,
    Area,
    Volume,
}

impl ComparedUnit {
    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Length => "length",
            Self::PlaneAngle => "plane angle",
            Self::Area => "area",
            Self::Volume => "volume",
        }
    }
}

/// What an undeclared unit is read as: a coherent SI unit (rad, m², m³, kg).
static SI: DeclaredUnit = DeclaredUnit { scale: 1.0, name: String::new() };

/// Whether two units are one. Two without a readable scale are when both records
/// give the same name.
fn agree(a: Option<&DeclaredUnit>, b: Option<&DeclaredUnit>) -> bool {
    let (a, b) = (a.unwrap_or(&SI), b.unwrap_or(&SI));
    if a.scale.is_nan() && b.scale.is_nan() {
        return !a.name.is_empty() && a.name == b.name;
    }
    scales_equal(a.scale, b.scale, DECLARED_SCALE_TOLERANCE)
}

/// What an undeclared area or volume unit follows: the square or cube of a
/// project's declared length unit (#14995); unitless projects and other kinds stay SI.
fn effective_unit(units: &DeclaredUnits, unit_type: &str) -> DeclaredUnit {
    if let Some(declared) = units.get(unit_type) {
        return DeclaredUnit { scale: declared.scale, name: declared.name.clone() };
    }
    if let Some(length) = units.get("LENGTHUNIT") {
        let derived_name = |sup: &str| {
            if length.name.is_empty() { String::new() } else { format!("{}{sup}", length.name) }
        };
        let readable = |scale: f64| if scale.is_finite() && scale > 0.0 { scale } else { f64::NAN };
        match unit_type {
            "AREAUNIT" => return DeclaredUnit { scale: readable(length.scale.powi(2)), name: derived_name("\u{00B2}") },
            "VOLUMEUNIT" => return DeclaredUnit { scale: readable(length.scale.powi(3)), name: derived_name("\u{00B3}") },
            _ => {}
        }
    }
    DeclaredUnit { scale: SI.scale, name: String::new() }
}

/// The compared units in which a project of the `later` model differs from
/// `first`; each comes with its length scale. Area and volume are compared only
/// between models of one length unit, since a differing length already decides.
/// The other units count only if the later model `holds` a value in them: without
/// one nothing can be misread, and the first model's own values keep their unit.
/// The TypeScript twin is `differingUnits`; both are held to
/// `tests/fixtures/merged_unit_verdict_vectors.json`.
fn differing_units(
    later: &[(DeclaredUnits, f64)], first: &DeclaredUnits, first_length: f64, holds: impl Fn(ComparedUnit) -> bool,
) -> Vec<ComparedUnit> {
    let same_length = later.iter().all(|&(_, length)| units_compatible(length, first_length));
    let differ = |unit_type: &str, unit| {
        let first_unit = effective_unit(first, unit_type);
        later.iter().any(|(units, _)| !agree(Some(&effective_unit(units, unit_type)), Some(&first_unit))) && holds(unit)
    };
    [
        (ComparedUnit::Length, !same_length),
        (ComparedUnit::PlaneAngle, differ("PLANEANGLEUNIT", ComparedUnit::PlaneAngle)),
        (ComparedUnit::Area, same_length && differ("AREAUNIT", ComparedUnit::Area)),
        (ComparedUnit::Volume, same_length && differ("VOLUMEUNIT", ComparedUnit::Volume)),
    ].into_iter().filter_map(|(unit, differs)| differs.then_some(unit)).collect()
}

/// Decided by [`differing_units`], or no one unit.
const NOT_DROPPED: [&str; 5] = ["LENGTHUNIT", "PLANEANGLEUNIT", "AREAUNIT", "VOLUMEUNIT", "USERDEFINED"];

/// The other unit types in which a merged `later` differs from `first`. No value
/// in them is converted, so the merge only warns. Twin of `droppedUnits`.
fn dropped_units(later: &DeclaredUnits, first: &DeclaredUnits) -> Vec<String> {
    let unit_types: BTreeSet<&str> = later.unit_types().chain(first.unit_types()).collect();
    let differs = |unit_type: &str| {
        let (a, b) = (later.get(unit_type), first.get(unit_type));
        // A currency or a named unit has no SI unit that a silent model could mean.
        let silent = a.is_none() && b.is_some_and(|b| b.scale.is_nan());
        !NOT_DROPPED.contains(&unit_type) && !silent && !agree(a, b)
    };
    unit_types.into_iter().filter(|unit_type| differs(unit_type)).map(str::to_string).collect()
}

/// What the later models' units come to: the ones kept apart, and the ones
/// merged without their other units. Twin of `UnitWarnings`.
#[derive(Default)]
pub(super) struct UnitNotes {
    pub(super) federated: BTreeSet<ComparedUnit>,
    pub(super) dropped: BTreeSet<String>,
    pub(super) dropped_count: usize,
}

impl UnitNotes {
    pub(super) fn note(&mut self, mode: &ModelUnitMode) {
        self.federated.extend(&mode.differing);
        self.dropped.extend(mode.dropped.iter().cloned());
        self.dropped_count += usize::from(!mode.dropped.is_empty());
    }
}

/// Resolve a model's length unit SI scale (metres per length unit, e.g. `0.001`
/// for a millimetre file). Falls back to `1.0` when no length unit is declared.
pub fn resolve_length_scale(content: &[u8]) -> f64 {
    let mut decoder = EntityDecoder::new(content);
    let scale = decoder.length_unit_scale();
    if scale > 0.0 && scale.is_finite() {
        scale
    } else {
        1.0
    }
}

/// The unit every compatible model merges into: the first model's. One home for
/// the emit loop and the drop plan.
pub(super) fn primary_scale(models: &[super::MergedModel]) -> f64 {
    models.first().map_or(1.0, |m| resolve_length_scale(m.content))
}

/// True when two length unit scales are equal within [`UNIT_SCALE_TOLERANCE`]
/// (JS `unitScalesEqual`): identical, both zero, or within a relative epsilon.
pub fn units_compatible(a: f64, b: f64) -> bool {
    scales_equal(a, b, UNIT_SCALE_TOLERANCE)
}

fn scales_equal(a: f64, b: f64, tolerance: f64) -> bool {
    if a == b {
        return true;
    }
    let max = a.abs().max(b.abs());
    if max == 0.0 {
        return true;
    }
    (a - b).abs() <= max * tolerance
}

#[cfg(test)]
mod units_tests {
    use super::*;

    const MM_FILE: &str = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('g',$,$,$,$,$,$,$,#2);\n#2=IFCUNITASSIGNMENT((#3));\n#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\nENDSEC;\nEND-ISO-10303-21;\n";
    const M_FILE: &str = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('g',$,$,$,$,$,$,$,#2);\n#2=IFCUNITASSIGNMENT((#3));\n#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\nENDSEC;\nEND-ISO-10303-21;\n";

    #[test]
    fn resolves_millimetre_length_scale() {
        assert!((resolve_length_scale(MM_FILE.as_bytes()) - 0.001).abs() < 1e-12);
    }

    #[test]
    fn resolves_metre_length_scale() {
        assert!((resolve_length_scale(M_FILE.as_bytes()) - 1.0).abs() < 1e-12);
    }

    #[test]
    fn compatibility_within_tolerance() {
        assert!(units_compatible(0.001, 0.001));
        assert!(units_compatible(1.0, 1.0 + 1e-9));
        assert!(!units_compatible(0.001, 1.0));
        assert!(units_compatible(1.0, 1.0));
    }
}
