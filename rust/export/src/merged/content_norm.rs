// SPDX-License-Identifier: MPL-2.0
//! Cross-schema and cross-unit record normalisation for merged content keys
//! (#12720, Rust twin of `packages/export/src/merged-content-normalize.ts`).
//!
//! When two merged models differ in source schema or declared length unit,
//! [`normalize_record`] brings each record (and any property-set / type-set
//! member it expands) into the merge's primary unit and target schema before
//! [`super::content_key::content_key_normalized`] hashes it. Models already sharing the
//! target schema and primary units take a zero-allocation fast path.

use std::borrow::Cow;

use ifc_lite_core::parser::StepRecord;
use ifc_lite_core::{measure_unit, slot, EntityDecoder, MeasureUnit, ProjectUnits};

use super::super::units::{units_compatible, ModelUnitMode};
use super::super::MergedModel;
use crate::generated::value_forms::{ValueFormSlot, VALUE_FORM_SLOTS};
use crate::schema_convert::{convert_step_line, holds_value, schema_attribute_names};
use crate::schema_enum::ConversionChecks;
use crate::schema_ifc2x3_slots::Ifc2x3SlotFill;
use crate::schema_material_referent::MaterialReferents;
use crate::schema_value_forms::{duration_key_from_seconds, key_duration};
use crate::step_record_frame::record_frame;
use crate::step_slot::{split_top_level_args, without_comments};
use scale::rescale_for_content_key;

/// Project-unit scales in SI, or their source-to-primary ratios for keying.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct UnitFactors {
    pub(super) length: f64,
    pub(super) area: f64,
    pub(super) volume: f64,
    pub(super) mass_per_length: f64,
    pub(super) moment_of_inertia: f64,
    pub(super) section_modulus: f64,
    pub(super) warping_constant: f64,
}

impl UnitFactors {
    pub(super) const IDENTITY: Self = Self {
        length: 1.0,
        area: 1.0,
        volume: 1.0,
        mass_per_length: 1.0,
        moment_of_inertia: 1.0,
        section_modulus: 1.0,
        warping_constant: 1.0,
    };

    pub(super) fn is_identity(self) -> bool {
        self == Self::IDENTITY
    }

    fn between(self, primary: Self) -> Self {
        // A declared dimensional unit that cannot be resolved stays NaN, so only
        // records with a value that inherits it fail to scale.
        Self {
            length: self.length / primary.length,
            area: self.area / primary.area,
            volume: self.volume / primary.volume,
            mass_per_length: self.mass_per_length / primary.mass_per_length,
            moment_of_inertia: self.moment_of_inertia / primary.moment_of_inertia,
            section_modulus: self.section_modulus / primary.section_modulus,
            warping_constant: self.warping_constant / primary.warping_constant,
        }
    }
}

/// Resolve declared project units, with the same implicit profile units as the
/// TypeScript `profileMeasureFactors` and area/volume defaults as `contentUnitFactors`.
fn model_unit_scales(content: &[u8], length: f64) -> UnitFactors {
    let mut decoder = EntityDecoder::new(content);
    let units = ProjectUnits::resolve_file(&mut decoder);
    let declared_scale = |kind: &str| units.resolved_for_unit_type(kind).map(|u| u.si_scale);
    let positive = |scale: &f64| scale.is_finite() && *scale > 0.0;
    let derived = |kind, measure, power| {
        if units.unit_for_measure(measure).is_none() {
            return f64::NAN;
        }
        declared_scale(kind).map_or_else(|| length.powi(power), |scale| {
            if positive(&scale) { scale } else { f64::NAN }
        })
    };
    let profile = |measure, implicit: &dyn Fn() -> f64| {
        let Some(MeasureUnit::Typed { unit_type, .. }) = measure_unit(measure) else {
            return f64::NAN;
        };
        if units.unit_for_measure(measure).is_none() {
            return f64::NAN;
        }
        declared_scale(unit_type).map_or_else(implicit, |scale| {
            if positive(&scale) { scale } else { f64::NAN }
        })
    };
    UnitFactors {
        length,
        area: derived("AREAUNIT", "IFCAREAMEASURE", 2),
        volume: derived("VOLUMEUNIT", "IFCVOLUMEMEASURE", 3),
        mass_per_length: profile("IFCMASSPERLENGTHMEASURE", &|| {
            units.unit_for_measure("IFCMASSMEASURE").map_or(f64::NAN, |u| u.si_scale) * length.recip()
        }),
        moment_of_inertia: profile("IFCMOMENTOFINERTIAMEASURE", &|| length.powi(4)),
        section_modulus: profile("IFCSECTIONMODULUSMEASURE", &|| length.powi(3)),
        warping_constant: profile("IFCWARPINGCONSTANTMEASURE", &|| length.powi(6)),
    }
}

/// Per-model unit factors into the primary model's units. Non-identity factors
/// are computed only when `rescale_units` (`UnitReconciliation::Normalize`) is
/// active AND the model's length scale differs from the primary model's,
/// matching the equal-length fast path in emission (`resolve_model_modes` /
/// `MergedExporter.resolveModelMode`).
pub(super) fn factors_for_models(models: &[MergedModel<'_>], modes: &[ModelUnitMode], rescale_units: bool) -> Vec<UnitFactors> {
    if !rescale_units || !modes.iter().any(|m| m.rescale_required) {
        return vec![UnitFactors::IDENTITY; models.len().min(modes.len())];
    }
    let primary = models.first().zip(modes.first())
        .map_or(UnitFactors::IDENTITY, |(m, mode)| model_unit_scales(m.content, mode.source_scale));
    models.iter().zip(modes).enumerate().map(|(i, (model, mode))| {
        if i == 0 || !mode.rescale_required || units_compatible(mode.source_scale, primary.length) {
            UnitFactors::IDENTITY
        } else {
            model_unit_scales(model.content, mode.source_scale).between(primary)
        }
    }).collect()
}

/// One model's records, as a content key reads them (#12720).
pub(super) struct KeySource<'a, 'f> {
    pub(super) schema: &'static str,
    pub(super) target_schema: &'static str,
    pub(super) factors: UnitFactors,
    /// Another record of the same model, by id.
    pub(super) record: &'f dyn Fn(u32) -> Option<&'a [u8]>,
    /// The model's project time unit in seconds (#11192).
    pub(super) time_scale: &'f dyn Fn() -> Option<f64>,
}

/// Whether `line` is an enumerated value whose enumeration declares its own
/// unit: emission leaves such a selection unscaled (TS `selectionHasExplicitUnit`).
fn selection_has_explicit_unit(line: &str, src: &KeySource<'_, '_>) -> bool {
    StepRecord::parse(line.as_bytes())
        .filter(|selection| selection.keyword_is(b"IFCPROPERTYENUMERATEDVALUE"))
        .and_then(|selection| (src.record)(selection.ref_at(slot::IfcPropertyEnumeratedValue::ENUMERATION_REFERENCE.index())?))
        .and_then(StepRecord::parse)
        .is_some_and(|domain| domain.keyword_is(b"IFCPROPERTYENUMERATION") && domain.is_present(slot::IfcPropertyEnumeration::UNIT.index()))
}

/// Normalise one source record into the merge's primary unit and target schema
/// for content-keying. Returns `None` when the record cannot be verified.
pub(super) fn normalize_record<'a>(bytes: &'a [u8], src: &KeySource<'a, '_>) -> Option<Cow<'a, [u8]>> {
    let (source_schema, target_schema, factors) = (src.schema, src.target_schema, src.factors);
    let record = StepRecord::parse(bytes);
    let modern_work_control = matches!(target_schema, "IFC4" | "IFC4X3")
        && record.as_ref().is_some_and(|r| r.keyword_is(b"IFCWORKPLAN") || r.keyword_is(b"IFCWORKSCHEDULE"));
    let legacy_rules = if target_schema == "IFC2X3" {
        record.as_ref().and_then(StepRecord::keyword).map(|ty| temporal_rules("IFC4", &ty.to_ascii_uppercase()))
            .filter(|rules| rules.iter().any(|rule| rule.5.iter().any(|op| op.starts_with("S>C-:") || *op == "S>D-")))
    } else {
        None
    };
    if source_schema == target_schema && factors.is_identity() && legacy_rules.is_none() && !modern_work_control {
        return Some(Cow::Borrowed(bytes));
    }
    let mut text = if crate::schema_typed_properties::applies_to_source(bytes, source_schema, target_schema) {
        crate::schema_typed_properties::source_text(bytes, true).into_owned()
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    };
    if !factors.is_identity() && !selection_has_explicit_unit(&text, src) {
        text = rescale_for_content_key(&text, source_schema, factors)?;
    }
    if source_schema != target_schema {
        if target_schema == "IFC2X3" && matches!(source_schema, "IFC4" | "IFC4X3")
            && record.as_ref().is_some_and(|r| r.keyword_is(b"IFCWORKPLAN") || r.keyword_is(b"IFCWORKSCHEDULE"))
        {
            // A populated duration the converter would omit cannot verify a match.
            text = canonical_durations(text, source_schema, true)?;
        }
        if source_schema == "IFC2X3" && modern_work_control {
            let frame = record_frame(&text)?;
            let args = split_top_level_args(frame.args(&text))?;
            let ty = frame.head.type_name(&text).to_ascii_uppercase();
            for &(slot, _, _, _, _, rules) in temporal_rules(target_schema, &ty) {
                if rules.contains(&"S>D-") {
                    let token = args.get(usize::from(slot))?;
                    if holds_value(token) {
                        duration_key_from_seconds(&without_comments(token), (src.time_scale)().unwrap_or(1.0))?;
                    }
                }
            }
        }
        let local_id = StepRecord::parse(text.as_bytes()).and_then(|r| r.id()).unwrap_or(0);
        let mut slots = Ifc2x3SlotFill::new(None);
        let mut checks = ConversionChecks::new(MaterialReferents::for_target(target_schema));
        checks.structural.defer_varying = target_schema == "IFC4";
        checks.merged = true;
        checks.forms.defer_temporal_values();
        checks.typed_properties.enabled = true;
        let definition_key = if target_schema == "IFC2X3"
            && record.as_ref().is_some_and(|record| record.keyword_is(b"IFCRELDEFINESBYPROPERTIES"))
        {
            crate::schema_relation_sets::definition_for_key(&text)
        } else {
            None
        };
        match convert_step_line(&text, source_schema, target_schema, local_id, &mut slots, Some(&mut checks)) {
            Ok(converted) if !converted.is_empty() => text = converted,
            Ok(_) => return None,
            Err(e) if e.reason.is_none() => {}
            Err(_) => return None,
        }
        if let Some(key) = definition_key {
            let slot = slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index();
            text = crate::step_log::replace_argument(&text, slot, &key)?;
        }
        // Downgraded dates stay strings, and downgraded durations are already in seconds.
        if source_schema == "IFC2X3" && checks.forms.defers_temporal_values() {
            text = finish_temporal_values(text, local_id, &mut checks, src, false)?;
        }
    }
    if let Some(rules) = legacy_rules {
        text = legacy_temporal_values(text, rules, src, source_schema != "IFC2X3")?;
    } else if modern_work_control {
        text = canonical_durations(text, target_schema, false)?;
    }
    Some(Cow::Owned(text.into_bytes()))
}

fn temporal_rules(from: &str, ty: &str) -> &'static [ValueFormSlot] {
    VALUE_FORM_SLOTS
        .binary_search_by_key(&(from, "IFC2X3", ty), |&(from, to, ty, _)| (from, to, ty))
        .map_or(&[], |i| VALUE_FORM_SLOTS[i].3)
}

/// Legacy dates compare by value, and legacy work-control durations compare in seconds.
fn legacy_temporal_values(line: String, rules: &[ValueFormSlot], src: &KeySource<'_, '_>, converted: bool) -> Option<String> {
    let frame = record_frame(&line)?;
    let ty = frame.head.type_name(&line).to_ascii_uppercase();
    let mut args = split_top_level_args(frame.args(&line))?;
    if schema_attribute_names("IFC2X3", &ty)?.len() != args.len() {
        return None;
    }
    let id = StepRecord::parse(line.as_bytes())?.id()?;
    let mut checks = ConversionChecks::new(MaterialReferents::for_target("IFC4"));
    checks.forms.defer_temporal_values();
    for &(slot, _, _, _, _, rules) in rules {
        let value = args.get_mut(usize::from(slot))?;
        if !holds_value(value) {
            continue;
        }
        if let Some(kind) = rules.iter().find_map(|rule| rule.strip_prefix("S>C-:")) {
            if !converted {
                checks.forms.defer_key_date(id, slot, kind);
            }
        } else if rules.contains(&"S>D-") {
            let scale = if converted { 1.0 } else { (src.time_scale)().unwrap_or(1.0) };
            // Preserve exact decimal distinctions through STEP number keying.
            *value = duration_key_from_seconds(&without_comments(value), scale)?;
        }
    }
    let text = frame.with_args(&line, &args.join(","));
    if checks.forms.defers_temporal_values() {
        finish_temporal_values(text, id, &mut checks, src, true)
    } else {
        Some(text)
    }
}

fn canonical_durations(line: String, schema: &str, require_fixed: bool) -> Option<String> {
    let frame = record_frame(&line)?;
    let ty = frame.head.type_name(&line).to_ascii_uppercase();
    let mut args = split_top_level_args(frame.args(&line))?;
    if schema_attribute_names(schema, &ty)?.len() != args.len() {
        return None;
    }
    for &(slot, _, _, _, _, rules) in temporal_rules(schema, &ty) {
        if rules.contains(&"S>D-") {
            let value = args.get_mut(usize::from(slot))?;
            let token = without_comments(value);
            if let Some(fixed) = key_duration(&token) {
                *value = fixed;
            } else if require_fixed && !matches!(token.as_str(), "$" | "*") {
                return None;
            }
        }
    }
    Some(frame.with_args(&line, &args.join(",")))
}

/// Finish the deferred work-control durations and IFC2X3 calendar dates of
/// `text` as emission does after the merge (`finish_merged_model`,
/// `finish_temporal_values`): durations in the model's project time unit, and
/// dates read from the date records the model holds, so equal values key alike.
fn finish_temporal_values(text: String, id: u32, checks: &mut ConversionChecks, src: &KeySource<'_, '_>, reject_loss: bool) -> Option<String> {
    checks.forms.durations.finish_model(src.time_scale);
    let len = text.len();
    let mut section = text + "\n";
    let mut queue = Vec::new();
    crate::step_text::refs_in_line(section.as_bytes(), &mut queue);
    let mut seen = std::collections::HashSet::new();
    while let Some(child) = queue.pop() {
        let Some(line) = (src.record)(child).filter(|_| seen.insert(child)) else { continue };
        let line = String::from_utf8_lossy(line);
        if record_frame(&line).is_some_and(|f| crate::schema_value_forms::date_carrier(f.head.type_name(&line))) {
            crate::step_text::refs_in_line(line.as_bytes(), &mut queue);
            section.push_str(&line);
            section.push('\n');
        }
    }
    let mut dropped = 0;
    let Some((finished, _)) = checks.forms.finish_temporal_values(&section, 0, &mut dropped, &mut |_| {}) else {
        section.truncate(len);
        return Some(section);
    };
    if reject_loss && dropped != 0 {
        return None;
    }
    let mut scanner = crate::step_text::data_scanner(&finished);
    std::iter::from_fn(|| scanner.next_entity()).find(|e| e.0 == id).map(|(_, _, start, end)| finished[start..end].to_owned())
}

/// Normalise `line` and any resolved members of its model, then key.
pub(super) fn keyed_record<'a>(line: &'a [u8], src: &KeySource<'a, '_>) -> Option<String> {
    use super::content_key::{content_key_normalized, MemberLookup};
    let norm = normalize_record(line, src)?;
    content_key_normalized(&norm, &|id| match (src.record)(id) {
        None => MemberLookup::Missing,
        Some(bytes) => match normalize_record(bytes, src) {
            Some(m) => MemberLookup::Found(m),
            None => MemberLookup::Unverified,
        },
    })
}

#[path = "content_scale.rs"]
pub(in crate::merged) mod scale;

#[cfg(test)]
#[path = "content_norm_tests.rs"]
mod tests;
