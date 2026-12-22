// SPDX-License-Identifier: MPL-2.0
//! Opt-in coordinate compatibility export: move a uniform map similarity into
//! logical product placements and mapped body geometry, preserving map points.

use std::collections::{BTreeMap, HashMap};
use ifc_lite_core::{slot, EntityDecoder, EntityScanner, GeoRefExtractor, IfcType};
use ifc_lite_geometry::GeometryRouter;
use nalgebra::Matrix4;
use serde::Serialize;

#[path = "step_map_transform_preflight.rs"]
pub(crate) mod preflight;
#[path = "step_map_transform_writer.rs"]
mod writer;
#[path = "step_map_rigid.rs"]
mod rigid;
#[path = "step_map_rigid_ownership.rs"]
mod rigid_ownership;
#[path = "step_map_rigid_contexts.rs"]
mod rigid_contexts;
#[path = "step_map_context_metadata.rs"]
mod context_metadata;

/// A complete replacement or newly allocated STEP entity. IDs let the host
/// exporter settle its existing modification ledger without counting edits twice.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapConversionEntityPatch {
    pub express_id: u32,
    pub line: String,
}

/// Atomic plan applied to the already mutation-resolved export pass. Warnings
/// mean no geometry/context patches were produced; upload must refuse them.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapConversionNormalizationPlan {
    pub replacements: Vec<MapConversionEntityPatch>,
    pub new_entities: Vec<MapConversionEntityPatch>,
    pub warnings: Vec<String>,
}

pub(super) struct Record<'a> { pub id: u32, pub kind: IfcType, pub line: &'a str }

/// Plan a standards-valid, uniform 3D `IfcMapConversion` compatibility export.
/// Default STEP export never calls this. For project unit u metres, physical
/// similarity s = MapScale/u, and native map affine A = [R*s,T/u], emit
/// P_new = A*P*S^-1 and representation scale S=s. Therefore P_new*S=A*P,
/// while logical placement origins also represent the same physical map point.
/// The neutral remaining conversion is offsets 0, axes identity, Scale=u.
pub fn plan_map_conversion_normalization(content: &[u8]) -> Result<MapConversionNormalizationPlan, String> {
    let text = std::str::from_utf8(content).map_err(|_| "map normalization requires UTF-8 STEP".to_string())?;
    let mut scanner = EntityScanner::new(content);
    let mut records = Vec::new();
    let mut ids = HashMap::new();
    while let Some((id, name, start, end)) = scanner.next_entity() {
        if ids.insert(id, records.len()).is_some() {
            return Err(format!("map normalization refuses duplicate entity #{id}"));
        }
        let line = text.get(start..end).ok_or("invalid STEP record boundary")?;
        records.push(Record { id, kind: IfcType::from_str(name), line });
    }
    let maps: Vec<_> = records.iter().filter(|record| matches!(record.kind,
        IfcType::IfcMapConversion | IfcType::IfcMapConversionScaled)).collect();
    if maps.is_empty() { return Ok(MapConversionNormalizationPlan::default()); }
    let attempt = || -> Result<MapConversionNormalizationPlan, String> {
        let schema = crate::source_header::declared_schema(content)
            .ok_or("map normalization requires a declared source schema")?.to_ascii_uppercase();
        if !matches!(ifc_lite_core::SchemaVersion::from_file_schema(&schema),
            Some(ifc_lite_core::SchemaVersion::Ifc4 | ifc_lite_core::SchemaVersion::Ifc4x3)) {
            return Err(format!("source schema {schema} is not supported by map normalization"));
        }
        if maps.len() != 1 { return Err("multiple map conversions are not supported atomically".into()); }
        let map = maps[0];
        let mut decoder = EntityDecoder::new(&content);
        let operation = decoder.decode_by_id(map.id).map_err(|error| error.to_string())?;
        preflight::operation(&operation)?;
        let target_id = operation.ref_at(slot::IfcMapConversion::TARGET_CRS).ok_or("map TargetCRS is missing")?;
        let target = decoder.decode_by_id(target_id).map_err(|error| error.to_string())?;
        if target.ifc_type != IfcType::IfcProjectedCRS { return Err("map TargetCRS is not an IfcProjectedCRS".into()); }
        // Select the operation's actual target, not the first unrelated CRS in
        // file order, while reusing the canonical transform/unit extraction.
        let types = [(map.id, map.kind.clone()), (target_id, IfcType::IfcProjectedCRS)];
        let projects: Vec<_> = records.iter().filter(|record| record.kind == IfcType::IfcProject).collect();
        if projects.len() != 1 { return Err("exactly one IfcProject is required".into()); }
        preflight::project_units(projects[0].id, &mut decoder)?;
        let unit = ifc_lite_core::try_extract_length_unit_scale(&mut decoder, projects[0].id)
            .ok_or("project length unit cannot be resolved")?;
        if !unit.is_finite() || unit <= 0.0 { return Err("project length unit is not positive and finite".into()); }
        // The renderer's canonical extractor is intentionally tolerant of
        // bad unit metadata. A writer must not interpret that fallback as a
        // permission to bake coordinates: validate the authored target first.
        preflight::map_unit(&target, unit, &mut decoder)?;
        let geo = GeoRefExtractor::extract(&mut decoder, &types)
            .map_err(|error| error.to_string())?.filter(|geo| geo.has_map_conversion)
            .ok_or_else(|| format!("map conversion #{} cannot be resolved exactly", map.id))?;
        if geo.factor_x != 1.0 || geo.factor_y != 1.0 || geo.factor_z != 1.0 {
            return Err("per-axis map factors are not supported by uniform mapped normalization".into());
        }
        let scale = geo.scale / unit;
        let mut affine = Matrix4::from_column_slice(&geo.to_matrix());
        for row in 0..3 { for col in 0..4 { affine[(row, col)] /= unit; } }
        if !scale.is_finite() || scale <= 0.0 || !affine.iter().all(|value| value.is_finite()) {
            return Err("map similarity is not positive and finite".into());
        }
        // Zero-angle exporters can retain a sine roundoff (for example cos(PI/2)).
        // Recognize only machine-precision direction noise; physical scale and
        // cosine stay exact. Preserve the authored operation, including the tiny
        // ordinate and offsets: this returns no patches, not a snapped transform.
        if scale == 1.0 && geo.x_axis_abscissa == 1.0 && geo.x_axis_ordinate.abs() <= f64::EPSILON {
            return Ok(MapConversionNormalizationPlan::default());
        }
        let context = operation.ref_at(slot::IfcMapConversion::SOURCE_CRS).ok_or("map SourceCRS is missing")?;
        if scale == 1.0 {
            return rigid::plan(&records, &ids, map, context, unit, &affine, &mut decoder);
        }
        let type_maps = preflight::model(&records, context, &mut decoder)?;
        preflight::project_contexts(projects[0].id, context, &mut decoder)?;
        let router = GeometryRouter::with_scale(unit);
        let mut plan = MapConversionNormalizationPlan::default();
        let mut output = writer::Writer::new(&records)?;
        let inverse_scale = Matrix4::new_nonuniform_scaling(&nalgebra::Vector3::repeat(1.0 / scale));
        let mut shapes = BTreeMap::new();
        let mut validator = ifc_lite_geometry::placement::ChainValidator::new(&mut decoder, preflight::CHAIN_POLICY);
        for record in records.iter().filter(|record| record.kind.is_subtype_of(IfcType::IfcProduct)) {
            let product = validator.decoder().decode_by_id(record.id).map_err(|error| error.to_string())?;
            if !placed(&product)? { continue; }
            preflight::placement(&product, &router, &mut validator)?;
            let matrix = router.resolve_scaled_placement_strict(&product, validator.decoder())
                .map_err(|error| error.to_string())?;
            let mut placement = Matrix4::from_column_slice(&matrix);
            for row in 0..3 { placement[(row, 3)] /= unit; }
            let normalized = affine * placement * inverse_scale;
            preflight::rigid_frame(&normalized, record.id)?;
            let new_placement = output.placement(&normalized)?;
            plan.replacements.push(writer::replace(record, &[(5, format!("#{new_placement}"))])?);
            if let Some(shape) = product.ref_at(slot::IfcProduct::REPRESENTATION) { shapes.insert(shape, ()); }
        }
        drop(validator);
        if plan.replacements.is_empty() && type_maps.is_empty() { return Err("no product placements or type geometry to normalize".into()); }
        for shape_id in shapes.keys() {
            let shape = decoder.decode_by_id(*shape_id).map_err(|error| error.to_string())?;
            let reps = shape.ref_list_at(slot::IfcProductRepresentation::REPRESENTATIONS).ok_or("ProductDefinitionShape has no Representations")?;
            let mut mapped = Vec::new();
            for rep_id in reps {
                let record = &records[*ids.get(&rep_id).ok_or("representation record is absent")?];
                mapped.push(output.mapped_representation(record, context, scale)?);
            }
            let record = &records[*ids.get(shape_id).ok_or("ProductDefinitionShape record is absent")?];
            plan.replacements.push(writer::replace(record, &[(2, writer::refs(&mapped))])?);
        }
        // Type geometry no product instantiates gets the same similarity at
        // type level: the map keeps its ID and owner, its authored origin and
        // representation move into a scaled inner map, so an instantiation
        // T yields T*S*O*g, the logical frame's view of the authored T*O*g.
        for map_id in type_maps {
            let record = &records[*ids.get(&map_id).ok_or("type map record is absent")?];
            let origin = crate::step_text::attribute_of(record.line, 0).ok_or("type map MappingOrigin is invalid")?.trim().to_string();
            let rep_id = decoder.decode_by_id(map_id).map_err(|error| error.to_string())?.ref_at(slot::IfcRepresentationMap::MAPPED_REPRESENTATION).ok_or("type map has no MappedRepresentation")?;
            let rep = &records[*ids.get(&rep_id).ok_or("type map representation record is absent")?];
            let wrapped = output.scaled_wrapper(rep, &origin, scale)?;
            let identity = output.identity_frame()?;
            plan.replacements.push(writer::replace(record, &[(0, format!("#{identity}")), (1, format!("#{wrapped}"))])?);
        }
        let mut edits = vec![(2, "0.".into()), (3, "0.".into()), (4, "0.".into()),
            (5, "1.".into()), (6, "0.".into()), (7, writer::real(unit)?)];
        if map.kind == IfcType::IfcMapConversionScaled {
            edits.extend([(8, "1.".into()), (9, "1.".into()), (10, "1.".into())]);
        }
        plan.replacements.push(writer::replace(map, &edits)?);
        context_metadata::transform_north(&records, &ids, &std::collections::HashSet::from([context]), &affine, &mut decoder, &mut output, &mut plan)?;
        plan.new_entities = output.finish();
        Ok(plan)
    };
    Ok(attempt().unwrap_or_else(|error| MapConversionNormalizationPlan {
        warnings: vec![format!("Map geometry normalization refused: {error}. No context geometry was changed.")],
        ..Default::default()
    }))
}

/// Whether `product` has a placement for either path to normalize. An unplaced
/// product keeps its absence; a represented one violates the IfcProduct rule
/// PlacementForShapeRepresentation (IFC2X3 WR1).
fn placed(product: &ifc_lite_core::DecodedEntity) -> Result<bool, String> {
    let present = |at| product.attr(at).is_some_and(|attr| !attr.is_null());
    if present(slot::IfcProduct::OBJECT_PLACEMENT) { return Ok(true); }
    if present(slot::IfcProduct::REPRESENTATION) {
        return Err(format!("represented product #{} has no ObjectPlacement", product.id));
    }
    Ok(false)
}

#[cfg(test)]
#[path = "step_map_transform_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "step_map_rigid_tests.rs"]
mod rigid_tests;

#[cfg(test)]
#[path = "step_map_rigid_fixture_tests.rs"]
mod rigid_fixture_tests;
