// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use ifc_lite_core::{slot, DecodedEntity, LengthUnit};
use ifc_lite_processing::project_units::ProjectOwners;
use ifc_lite_processing::{SweptDiskDefinitions, SweptDiskDescriptions};

struct RebarScan {
    bars: BTreeMap<u32, DecodedEntity>,
    types: HashMap<u32, DecodedEntity>,
    unreadable_types: HashSet<u32>,
    type_candidates: ifc_lite_processing::data_model::type_assignments::TypeAssignments,
    project_id: Option<u32>,
}

struct AttrContext<'a> {
    bar_type: Option<&'a DecodedEntity>,
    type_id: Option<u32>,
    schema_label: &'a str,
    scale: f64,
    area_scale: Option<f64>,
}

struct SweepContext<'a> {
    descriptions: &'a SweptDiskDescriptions,
    definitions: &'a SweptDiskDefinitions,
    options: &'a SweptDiskCheckOptions,
    limits: Option<&'a RebarPreflightLimits>,
    policy: Option<&'a RebarFabricationPolicy>,
    conflicting_type_assignments: bool,
    nominal_diameter_conflict: bool,
}

/// The length scale from the same `ProjectUnits` as the area scale
/// (EXPORT-DATA-9): one resolution, one scan for the project. A length unit
/// whose declared factor is unusable keeps main's value (data path) but is no
/// longer silent: the bar lengths are then not in metres.
fn length_scale(length: LengthUnit, project: Option<u32>, diagnostics: &mut Vec<String>) -> f64 {
    if let Some(id) = length.unusable_factor.filter(|_| length.unusable_factor == project) {
        diagnostics.push(format!(
            "This file's length unit cannot be read (IfcProject #{id}). Bar lengths are in file units."
        ));
    } else if let Some(factor) = length.unusable_factor {
        diagnostics.push(format!(
            "project length unit unresolved: ConversionFactor #{factor} gives no usable size in metres; bar lengths are not in metres"
        ));
    }
    length.scale
}

/// Length and area scale of a later project (#14634). A unit it leaves out is
/// that of the first project, as the geometry pass reads its elements.
fn later_scales(units: &ProjectUnits, first: &ProjectUnits, diagnostics: &mut Vec<String>) -> (f64, Option<f64>) {
    let length = units.length_unit_or_inherit(first.length_unit());
    let declares = |kind| units.resolved_for_unit_type(kind).is_some();
    let area = if declares("AREAUNIT") || declares("LENGTHUNIT") { units } else { first };
    (length_scale(length, units.project_id(), diagnostics), area_scale(area))
}

fn area_scale(units: &ProjectUnits) -> Option<f64> {
    units.unit_for_measure("IfcAreaMeasure").map(|unit| unit.si_scale)
}

fn scan_rebar_entities(
    content: &[u8],
    ids: Option<&HashSet<u32>>,
    decoder: &mut EntityDecoder,
    diagnostics: &mut Vec<String>,
) -> RebarScan {
    let mut scan = RebarScan {
        bars: BTreeMap::new(),
        types: HashMap::new(),
        unreadable_types: HashSet::new(),
        type_candidates: ifc_lite_processing::data_model::type_assignments::TypeAssignments::new(),
        project_id: None,
    };
    let mut type_ref_budget = MAX_TYPE_RELATION_REFERENCES;
    let mut type_ref_budget_reported = false;
    let mut type_link_diagnostics = 0;
    let mut scanner = EntityScanner::new(content);
    while let Some((id, kind, start, end)) = scanner.next_entity() {
        if keyword_eq(kind, "IFCPROJECT") {
            scan.project_id.get_or_insert(id);
        } else if keyword_eq(kind, "IFCREINFORCINGBAR") {
            if ids.is_none_or(|wanted| wanted.contains(&id)) {
                match decoder.decode_at_with_id(id, start, end) {
                    Ok(entity) => { scan.bars.insert(id, entity); }
                    Err(error) => diagnostics.push(format!("bar #{id}: decode: {error}")),
                }
            }
        } else if keyword_eq(kind, "IFCREINFORCINGBARTYPE") {
            match decoder.decode_at_with_id(id, start, end) {
                Ok(entity) => { scan.types.insert(id, entity); }
                Err(_) => {
                    scan.unreadable_types.insert(id);
                    links::report(diagnostics, &mut type_link_diagnostics, "type", id, "cannot decode");
                }
            }
        } else if keyword_eq(kind, "IFCRELDEFINESBYTYPE") {
            let Ok(rel) = decoder.decode_at_with_id(id, start, end) else {
                links::report(diagnostics, &mut type_link_diagnostics, "type relationship", id, "cannot decode");
                continue;
            };
            let related = rel.attr(slot::IfcRelDefinesByType::RELATED_OBJECTS).and_then(|a| a.as_list());
            let type_id = rel.ref_at(slot::IfcRelDefinesByType::RELATING_TYPE);
            let (Some(related), Some(type_id)) = (related, type_id) else {
                let reason = if related.is_none() { "RelatedObjects is not a reference list" } else { "RelatingType is not a reference" };
                links::report(diagnostics, &mut type_link_diagnostics, "type relationship", id, reason);
                continue;
            };
            if related.is_empty() {
                links::report(diagnostics, &mut type_link_diagnostics, "type relationship", id, "RelatedObjects is empty");
            }
            if related.len() > type_ref_budget {
                if !type_ref_budget_reported {
                    diagnostics.push(format!(
                        "type relationship #{id}: RelatedObjects exceeds work budget; remaining assignments omitted"
                    ));
                    type_ref_budget_reported = true;
                }
            } else if related.iter().any(|item| item.as_entity_ref().is_none()) {
                links::report(diagnostics, &mut type_link_diagnostics, "type relationship", id, "RelatedObjects contains a non-reference");
            } else {
                // A malformed relationship cannot provide provenance for
                // even its otherwise valid members.
                for item in related {
                    let bar_id = item.as_entity_ref().expect("validated RelatedObjects member");
                    scan.type_candidates.record(bar_id, type_id);
                }
            }
            type_ref_budget = type_ref_budget.saturating_sub(related.len());
        }
    }
    scan
}

fn resolve_bar_type(id: u32, scan: &RebarScan) -> (Option<u32>, bool, Vec<String>) {
    let mut type_id = None;
    let mut type_diagnostics = Vec::new();
    let mut conflicting_type_assignments = false;
    for candidate in scan.type_candidates.candidates(id) {
        if scan.unreadable_types.contains(&candidate) {
            type_diagnostics.push(format!("assigned type #{candidate} could not decode"));
        } else if !scan.types.contains_key(&candidate) {
            type_diagnostics.push(format!("assigned type #{candidate} is not IfcReinforcingBarType"));
        } else if let Some(first) = type_id {
            conflicting_type_assignments = true;
            type_diagnostics.push(format!(
                "conflicting type assignments #{first} and #{candidate}; first valid assignment wins"
            ));
        } else {
            type_id = Some(candidate);
        }
    }
    (type_id, conflicting_type_assignments, type_diagnostics)
}

fn populate_authored_attributes(
    id: u32,
    bar: &DecodedEntity,
    ctx: &AttrContext<'_>,
    row: &mut RebarScheduleRow,
) -> bool {
    let mut nominal_diameter_conflict = false;
    for &field in FIELDS {
        let own = attribute(bar, ctx.schema_label, field, ctx.scale, ctx.area_scale);
        // IfcTypeProduct.Tag identifies the type itself; it is not
        // inherited as the occurrence's IfcElement.Tag.
        let inherited = if field == "Tag" { None } else { ctx.bar_type.map(|ty| attribute(ty, ctx.schema_label, field, ctx.scale, ctx.area_scale)) };
        if let Err(reason) = &own { row.diagnostics.push(format!("{field} on occurrence: {reason}")); }
        if let Some(Err(reason)) = &inherited { row.diagnostics.push(format!("{field} on type: {reason}")); }
        let own = own.ok().flatten();
        let inherited = inherited.and_then(Result::ok).flatten();
        if let (Some(left), Some(right)) = (&own, &inherited) {
            if left != right {
                if field == "NominalDiameter" { nominal_diameter_conflict = true; }
                row.diagnostics.push(format!("{field} differs between occurrence #{id} and type #{}; occurrence wins", ctx.type_id.unwrap_or_default()));
            }
        }
        if let Some((source, source_id, value)) = own
            .map(|value| (RebarSource::Occurrence, id, value))
            .or_else(|| inherited.map(|value| (RebarSource::Type, ctx.type_id.unwrap_or_default(), value)))
        {
            if field == "CrossSectionArea"
                && matches!(&value, AuthoredRebarValue::Measure { value_file_units, .. } if *value_file_units == 0.0)
            {
                let origin = match source { RebarSource::Occurrence => "occurrence", RebarSource::Type => "type" };
                row.diagnostics.push(format!(
                    "CrossSectionArea on {origin}: authored zero retained; physical section area is not established"
                ));
            }
            row.authored.insert(field.to_string(), AuthoredRebarAttribute { source, source_id, value });
        }
    }
    nominal_diameter_conflict
}

fn populate_bar_sweeps(
    id: u32,
    ctx: &SweepContext<'_>,
    row: &mut RebarScheduleRow,
) -> Result<(), SweptDiskCheckError> {
    if let Some(disks) = ctx.descriptions.elements.get(&id) {
        for (occurrence_index, disk) in disks.iter().enumerate() {
            let source = ctx.definitions.instances.get(&id).and_then(|instances| {
                let matches = |instance: &SweptDiskInstance| {
                    instance.ordinal == occurrence_index && instance.solid_id == disk.solid_id
                };
                instances.get(occurrence_index).filter(|instance| matches(instance))
                    .or_else(|| instances.iter().find(|instance| matches(instance)))
                    .map(|instance| instance.source.clone())
            });
            if source.is_none() {
                row.diagnostics.push(format!(
                    "sweep {occurrence_index}: reusable source key unavailable; definition output budget may be exhausted"
                ));
            }
            let checks = check_swept_disk(disk, ctx.options)?;
            let directrix_metrics = disk.directrix_metrics();
            let preflight = ctx.limits.map(|limits| assess_sweep(disk, &checks, directrix_metrics.as_ref(), limits));
            let fabrication_precheck = ctx.policy.map(|policy| assess_fabrication(
                id, disk, &checks, directrix_metrics.as_ref(), AuthoredDiameterContext {
                    authored: &row.authored,
                    conflicting_type_assignments: ctx.conflicting_type_assignments,
                    nominal_diameter_conflict: ctx.nominal_diameter_conflict,
                }, policy,
            ));
            row.sweeps.push(RebarSweep {
                occurrence_index,
                source,
                solid_id: disk.solid_id,
                directrix_id: disk.directrix_id,
                mapping_path: disk.mapping_path.clone(),
                source_modified: disk.source_modified,
                status: disk.status.clone(),
                radius_m: disk.radius,
                inner_radius_m: disk.inner_radius,
                directrix_metrics,
                checks,
                preflight,
                fabrication_precheck,
            });
        }
    }
    if row.sweeps.is_empty() {
        row.geometry_unavailable_reason = Some(
            ctx.descriptions.diagnostics.iter()
                .find(|message| message.starts_with(&format!("product #{id}:")) || message.starts_with(&format!("product #{id},")))
                .cloned()
                .unwrap_or_else(|| "no swept-disk source in selected body representation".to_string()),
        );
        if ctx.limits.is_some() { row.preflight_skipped_reason = row.geometry_unavailable_reason.clone(); }
        if ctx.policy.is_some() { row.fabrication_precheck_skipped_reason = row.geometry_unavailable_reason.clone(); }
    }
    Ok(())
}

pub(super) fn build_rebar_schedule_impl(
    content: &[u8],
    ids: Option<&HashSet<u32>>,
    options: &SweptDiskCheckOptions,
    limits: Option<&RebarPreflightLimits>,
    policy: Option<&RebarFabricationPolicy>,
) -> Result<RebarSchedule, SweptDiskCheckError> {
    options.validate()?;
    // Fail closed like the attribute export: no IFC4 layout for an
    // undeclared or unrecognised schema (#7681).
    let schema = attribute_schema(content);
    let mut decoder = EntityDecoder::new(content);
    let mut diagnostics = Vec::new();
    let scan = scan_rebar_entities(content, ids, &mut decoder, &mut diagnostics);
    // IFC assigns area units independently of length units. In particular,
    // a millimetre model may declare square metres for IfcAreaMeasure.
    let project_units = scan.project_id.map(|id| ProjectUnits::resolve(&mut decoder, id)).unwrap_or_default();
    let scale = length_scale(project_units.length_unit(), project_units.project_id(), &mut diagnostics); // EXPORT-DATA-9
    // The bars of a later project are in its own units (#14634).
    let owners = ProjectOwners::resolve(content, &mut decoder);
    let mut project_scales = HashMap::from([(scan.project_id, (scale, area_scale(&project_units)))]);
    let (descriptions, definitions) = extract_swept_disk_views(content, Some(&scan.bars.keys().copied().collect::<HashSet<_>>()));
    diagnostics.extend(descriptions.diagnostics.iter().cloned());
    let known_diagnostics: HashSet<&str> = descriptions.diagnostics.iter().map(String::as_str).collect();
    diagnostics.extend(definitions.diagnostics.iter().filter(|message| !known_diagnostics.contains(message.as_str())).cloned());
    if schema.is_none() {
        let declared = crate::source_header::declared_schemas(content).join(", ");
        diagnostics.push(format!("unsupported FILE_SCHEMA ({declared}); authored attributes omitted"));
    }
    let mut rows = BTreeMap::new();
    let mut sweep_count = 0;
    for (id, bar) in &scan.bars {
        let (type_id, conflicting_type_assignments, type_diagnostics) = resolve_bar_type(*id, &scan);
        let bar_type = type_id.and_then(|tid| scan.types.get(&tid));
        let mut row = RebarScheduleRow {
            GlobalId: bar.string_at(slot::IfcRoot::GLOBAL_ID).map(str::to_owned),
            Name: bar.string_at(slot::IfcRoot::NAME).map(str::to_owned),
            type_id,
            authored: BTreeMap::new(),
            sweeps: Vec::new(),
            geometry_unavailable_reason: None,
            preflight_skipped_reason: None,
            fabrication_precheck_skipped_reason: None,
            diagnostics: type_diagnostics,
        };
        let owner = owners.of(*id);
        let (scale, area_scale) = *project_scales.entry(owner).or_insert_with(|| {
            let units = owner.map(|id| ProjectUnits::resolve(&mut decoder, id)).unwrap_or_default();
            later_scales(&units, &project_units, &mut diagnostics)
        });
        let nominal_diameter_conflict = match &schema {
            Some(schema_label) => populate_authored_attributes(
                *id,
                bar,
                &AttrContext { bar_type, type_id, schema_label, scale, area_scale },
                &mut row,
            ),
            None => false,
        };
        populate_bar_sweeps(
            *id,
            &SweepContext {
                descriptions: &descriptions,
                definitions: &definitions,
                options,
                limits,
                policy,
                conflicting_type_assignments,
                nominal_diameter_conflict,
            },
            &mut row,
        )?;
        sweep_count += row.sweeps.len();
        rows.insert(*id, row);
    }
    Ok(RebarSchedule {
        units: "m",
        coordinate_space: "absolute_ifc_world",
        length_unit_scale: scale,
        bar_entity_count: rows.len(),
        represented_sweep_count: sweep_count,
        rows,
        diagnostics,
    })
}
