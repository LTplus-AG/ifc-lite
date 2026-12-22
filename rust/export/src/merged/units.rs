// SPDX-License-Identifier: MPL-2.0
//! Unit reconciliation for merged export. Ports the length-scale resolution and
//! compatibility test of `merged-exporter.ts` (`resolveUnitScale`,
//! `unitsCompatible`).
//!
//! Two models are *compatible* when their length, plane angle, area and volume
//! units have the same SI scale within a relative tolerance
//! ([`differing_units`]); only compatible models are unified into one project /
//! unit space, where a later model's `IfcUnitAssignment` is dropped.
//! Genuine cross-unit rescaling (`unitReconciliation: 'normalize'`) is not done
//! natively in this iteration — the caller gates it to the JS path — so the
//! native merge only ever emits a byte-faithful (unscaled) copy of each model,
//! and an incompatible-unit model is federated (kept as its own project) rather
//! than silently mis-scaled.

use ifc_lite_core::{EntityDecoder, ProjectUnits};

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

/// Relative tolerance for comparing two unit scale factors (JS `1e-6`).
const UNIT_SCALE_TOLERANCE: f64 = 1e-6;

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
    let first = models.first().filter(|_| compare).map(|m| ProjectScales::resolve(m.content, primary_scale));
    models
        .iter()
        .enumerate()
        .map(|(i, model)| {
            let source_scale = resolve_length_scale(model.content);
            let unified = |scale| ModelUnitMode {
                compatible: true, scale, source_scale, federated: false, differing: Vec::new(), rescale_required: false,
            };
            // The first model anchors the merge. AssumeShared unifies regardless
            // of the declared units, so the model's entities join the FIRST
            // model's unit space: report `primary_scale`, not the model's own.
            let Some(first) = first.as_ref().filter(|_| i > 0) else { return unified(primary_scale) };
            let differing = differing_units(&ProjectScales::resolve(model.content, source_scale), first);
            let normalize = reconciliation == UnitReconciliation::Normalize;
            // `normalize` unifies models of one length and plane angle unit
            // without rescaling their areas and volumes (#12720).
            let agree = |unit: &ComparedUnit| normalize && matches!(unit, ComparedUnit::Area | ComparedUnit::Volume);
            if differing.iter().all(agree) {
                return unified(source_scale);
            }
            ModelUnitMode {
                compatible: false,
                scale: source_scale,
                source_scale,
                federated: true,
                differing,
                rescale_required: normalize,
            }
        })
        .collect()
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

/// The SI scales of one model's project units, `None` for an undeclared one. An
/// undeclared plane angle unit is the radian, as the geometry reads it.
struct ProjectScales {
    length: f64,
    plane_angle: f64,
    area: Option<f64>,
    volume: Option<f64>,
}

impl ProjectScales {
    fn resolve(content: &[u8], length: f64) -> Self {
        let units = ProjectUnits::resolve_file(&mut EntityDecoder::new(content));
        Self {
            length,
            plane_angle: declared_scale(&units, "PLANEANGLEUNIT", "IFCPLANEANGLEMEASURE").unwrap_or(1.0),
            area: declared_scale(&units, "AREAUNIT", "IFCAREAMEASURE"),
            volume: declared_scale(&units, "VOLUMEUNIT", "IFCVOLUMEMEASURE"),
        }
    }
}

/// The SI scale of the unit declared for `measure`, `None` when none is
/// declared, or NaN when the declared one cannot be resolved.
pub(in crate::merged) fn declared_scale(units: &ProjectUnits, unit_type: &str, measure: &str) -> Option<f64> {
    if units.unit_for_measure(measure).is_none() {
        return Some(f64::NAN);
    }
    let scale = units.resolved_for_unit_type(unit_type)?.si_scale;
    Some(if scale.is_finite() && scale > 0.0 { scale } else { f64::NAN })
}

/// The units in which `later` differs from `first`. A unit whose scale cannot
/// be resolved agrees with none, and an undeclared area or volume unit with any.
/// Area and volume are compared only between models of one length unit, since a
/// differing length already decides. The TypeScript twin is `differingUnits`; both read
/// `tests/fixtures/merged_unit_verdict_vectors.json`.
fn differing_units(later: &ProjectScales, first: &ProjectScales) -> Vec<ComparedUnit> {
    let same_length = units_compatible(later.length, first.length);
    let differ = |a: Option<f64>, b: Option<f64>| same_length && a.zip(b).is_some_and(|(a, b)| !units_compatible(a, b));
    [
        (ComparedUnit::Length, !same_length),
        (ComparedUnit::PlaneAngle, !units_compatible(later.plane_angle, first.plane_angle)),
        (ComparedUnit::Area, differ(later.area, first.area)),
        (ComparedUnit::Volume, differ(later.volume, first.volume)),
    ].into_iter().filter_map(|(unit, differs)| differs.then_some(unit)).collect()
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

/// True when two unit scales are equal within [`UNIT_SCALE_TOLERANCE`] (JS
/// `unitsCompatible`): identical, both zero, or within a relative epsilon.
pub fn units_compatible(a: f64, b: f64) -> bool {
    if a == b {
        return true;
    }
    let max = a.abs().max(b.abs());
    if max == 0.0 {
        return true;
    }
    (a - b).abs() <= max * UNIT_SCALE_TOLERANCE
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
