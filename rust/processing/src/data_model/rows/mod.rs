// SPDX-License-Identifier: MPL-2.0
//! (Moved from `rust/export/src/model.rs`, C6-8, #7783; `ifc_lite_export::model`
//! re-exports it at the same paths.)
//!
//! Shared **export data model** — one parse pass that yields the entities,
//! property sets and quantity sets the tabular / semantic exporters (CSV, JSON,
//! JSON-LD, Parquet) all consume.
//!
//! Built directly on `ifc_lite_core`'s `EntityDecoder` / `AttributeValue` model
//! (the Rust source of truth), so property + quantity extraction lives in Rust
//! rather than the TS `columnar-parser`. Covers `IfcProduct` occurrences and their
//! directly-attached `IfcRelDefinesByProperties` property/quantity sets.

use std::sync::Arc;

use ifc_lite_core::{
    keyword_eq, slot, AttributeValue, DecodedEntity, EntityDecoder, EntityIndex, EntityScanner, IfcType,
    EXPORTER_STRATUM_ALIASES,
};
use crate::prepass::{resolve_unit_scales, UnitScales};
use crate::project_units::ProjectUnitPlan;
use crate::unit_routers::UnitRouters;
use ifc_lite_geometry::GeometryRouter;
use rustc_hash::FxHashSet;


mod options;
pub use options::{ModelOptions, Placement};

pub use ifc_lite_core::fmt_num::fmt_num;
use super::inherit::{inherit_from_type, TypeSetCache};
use super::render::flat::{
    new_property_decoder, opt_string, render_attributes, resolve_pset_defs_with_kinds,
};
use super::property::{PropertyDecoder, PropertyKind};
use super::refused::RefusedRecords;

mod classified;
mod scan;
pub use classified::{
    stream_export_model_with_inherited, stream_export_model_with_options, stream_export_model_with_property_kinds,
};
mod support;
mod type_rows;
mod types;
use type_rows::TypeRowPass;

/// Property resolution memoizes the shared `IfcPropertySet`/leaf entities for
/// speed. Cap that cache so it can't grow without bound across millions of
/// products; clearing only forces a re-decode of a shared set, never affects
/// correctness.
const PSET_CACHE_CAP: usize = 1 << 18; // 262_144 entries
pub use support::attribute_schema;
pub use types::{EntityRow, ExportModel, Inherited, PropValue, PropertySet, QuantitySet, QuantityValue, ValueKind};

/// Build the export model from raw IFC/STEP bytes.
///
/// Collects every row into an [`ExportModel`]. This is fine for normal models,
/// but for very large ones (tens of millions of entities) the retained
/// `Vec<EntityRow>` is itself multiple GB — prefer [`stream_export_model`], which
/// yields rows one at a time and never holds them all. `build_export_model` is a
/// thin `collect` over `stream_export_model`, so the two share one code path.
pub fn build_export_model(content: &[u8]) -> ExportModel {
    let mut entities = Vec::new();
    let units = stream_export_model(content, |row| entities.push(row));
    ExportModel { entities, units }
}

/// [`build_export_model`] with options. Same memory caveat: this collects.
pub fn build_export_model_with_options(content: &[u8], opts: &ModelOptions) -> ExportModel {
    let entity_index = Arc::new(crate::build_entity_index_parallel(content));
    let mut entities = Vec::new();
    let units =
        stream_export_model_with_options(content, &entity_index, opts, |row, _| entities.push(row));
    ExportModel { entities, units }
}

/// Stream one [`EntityRow`] per `IfcProduct` occurrence, in file order, invoking
/// `f` for each row and then dropping it.
///
/// Unlike [`build_export_model`], this never retains all rows and never caches the
/// non-product entities (cartesian points, directions, index lists, …) that make
/// up the bulk of a STEP file. Peak working set is bounded by the entity index
/// plus the property side-map (both O(products)), so a model with tens of millions
/// of entities extracts in a few GB instead of exhausting memory. Output is the
/// caller's responsibility to stream onwards (e.g. to S3/Parquet) and drop.
pub fn stream_export_model(content: &[u8], f: impl FnMut(EntityRow)) -> UnitScales {
    // Parallel on native (byte-identical to `build_entity_index`), serial on wasm.
    let entity_index = Arc::new(crate::build_entity_index_parallel(content));
    stream_export_model_with_index(content, &entity_index, f)
}

/// Like [`stream_export_model`] but reuses a pre-built entity index. A caller also
/// running the geometry pass ([`crate::try_export_glb_with_stats_with_index`]) over the
/// same bytes builds the index once with [`build_entity_index`] and shares it across
/// both, skipping the duplicate scan. `entity_index` MUST be built from the same
/// `content`; output is identical to `stream_export_model`.
/// Returns the model's [`UnitScales`], so a caller consuming attribute values can
/// interpret them without a second pass over the file: the scales are resolved
/// from the decoder this function already builds.
pub fn stream_export_model_with_index(
    content: &[u8],
    entity_index: &Arc<EntityIndex>,
    mut f: impl FnMut(EntityRow),
) -> UnitScales {
    stream_export_model_with_options(content, entity_index, &ModelOptions::default(), |row, _| {
        f(row)
    })
}

fn stream_rows(
    content: &[u8],
    entity_index: &Arc<EntityIndex>,
    opts: &ModelOptions,
    capture_kinds: bool,
    mut f: impl FnMut(EntityRow, Inherited, Option<&DecodedEntity>, &[Vec<PropertyKind>]),
) -> UnitScales {
    // Attribute positions are schema-specific. Unlike STEP re-export, where
    // IFC4 is an established fallback for a missing declaration, attribute
    // export must fail closed rather than assign IFC4 names to unknown slots.
    let source_schema = attribute_schema(content);
    let mut decoder = EntityDecoder::with_arc_index(content, entity_index.clone());
    let refusals = RefusedRecords::default();
    refusals.watch(&mut decoder);
    let mut props = new_property_decoder(content.len());
    let facts = scan::ScanFacts::collect(content, &mut decoder, opts);
    // Type id → its resolved sets, so one IfcWallType typing 5000 walls is
    // decoded once. Bounded by the file's distinct types, which is orders of
    // magnitude below its occurrences.
    let mut type_pset_cache = TypeSetCache::new();

    // Units, resolved from the `IFCPROJECT` `ScanFacts::collect` just walked past. The
    // resolver falls back to a SIMD substring search for that entity when it is
    // not told which one it is; handing it the id makes this an O(1) decode
    // against the index this function already holds, and pass 1 visits every
    // entity anyway, so recording it costs nothing.
    //
    // Resolved here rather than left to the caller because a consumer of the
    // rows needs it to interpret them — attribute values are in the file's own
    // units, unlike the geometry exporters' output — and returning it means
    // they cannot forget to ask.
    let units = resolve_unit_scales(content, facts.project_id, &mut decoder);

    // Not drained: meshes nothing. Pinned by rust/geometry/tests/issue_3821_auxiliary_routers_mesh_nothing.rs.
    // Built with the file's scale, NOT `GeometryRouter::new()`: `new` defaults
    // `unit_scale` to 1.0 and `scale_transform` only scales when it was given
    // the real one, so the difference is silently-millimetre translations.
    // Constructed only when asked — it registers its processor table.
    // Each project's products are placed in its own units (#14634).
    let placing = opts.placements.then(|| {
        let mut first = GeometryRouter::with_scale(units.length_unit_scale);
        if units.unreadable_length_project().is_some() {
            first.refuse_length_unit();
        }
        (ProjectUnitPlan::from_decoder(content, &units, &mut decoder), first)
    });
    let routers = placing.as_ref().map(|(plan, first)| UnitRouters::new(plan, first));

    // Pass 2 — emit a row per IfcProduct occurrence, resolving its property/quantity sets.
    let mut scanner = EntityScanner::new(content);
    while let Some((id, type_name, start, end)) = scanner.next_entity() {
        // Filter on the STEP keyword before decoding, skipping non-product geometry primitives. The three exporter-only stratum
        // spellings are explicit product compatibility aliases: they keep their
        // owned exact keyword rather than being relabelled as a nearby EXPRESS
        // entity, while still receiving the row their geometry needs.
        let ty = ifc_lite_core::ifc_type_from_keyword(type_name);
        if !ty.is_subtype_of(IfcType::IfcProduct)
            && !EXPORTER_STRATUM_ALIASES
                .iter()
                .any(|alias| keyword_eq(type_name, alias))
        {
            continue;
        }
        let entity = match decoder.decode_at_uncached(start, end) {
            Ok(e) => e,
            Err(_) => continue,
        };
        // PascalCase canonical name (IfcWall), not the STEP keyword (IFCWALL).
        // An owned unknown compatibility alias intentionally retains its exact
        // upper-case STEP spelling, matching the geometry label.
        let ifc_type = ty.name().to_string();
        let global_id = opt_string(entity.attr(slot::IfcProduct::GLOBAL_ID));
        let name = opt_string(entity.attr(slot::IfcProduct::NAME));
        let description = opt_string(entity.attr(slot::IfcProduct::DESCRIPTION));
        let object_type = opt_string(entity.attr(slot::IfcProduct::OBJECT_TYPE));
        let has_geometry = entity.attr(slot::IfcProduct::REPRESENTATION).is_some_and(|a| !a.is_null());

        // `None` is decided from attribute 5, not from the resolver's `Result`:
        // the resolver answers `Ok(identity)` for an absent placement as well as
        // for a broken one, so asking it would report every unplaced product as
        // sitting at the origin.
        let placement = routers.as_ref().and_then(|routers| {
            entity.attr(slot::IfcProduct::OBJECT_PLACEMENT).filter(|a| !matches!(a, AttributeValue::Null | AttributeValue::Derived))?;
            let router = routers.of(id, &mut decoder)?;
            router.resolve_scaled_placement(&entity, &mut decoder)
                .ok()
                .map(|matrix| Placement { matrix })
        });

        let (property_sets, quantity_sets, inherited, kinds) = resolve_sets(
            &mut props,
            &mut decoder,
            &mut type_pset_cache,
            &facts,
            id,
            opts,
            capture_kinds,
        );

        f(
            EntityRow {
                express_id: id,
                ifc_type,
                global_id,
                name,
                description,
                object_type,
                has_geometry,
                placement,
                property_sets,
                quantity_sets,
                attributes: if opts.attributes {
                    render_attributes(&entity, type_name, source_schema.as_deref())
                } else {
                    Vec::new()
                },
            },
            inherited, Some(&entity), &kinds,
        );

        // Bound decoded-entity retention without invalidating placement memoization.
        if decoder.cache_size() > PSET_CACHE_CAP {
            decoder.clear_entity_cache();
        }
    }

    // Pass 3: the IfcTypeProducts whose orphan RepresentationMaps get meshed.
    TypeRowPass {
        candidates: &facts.type_product_candidates,
        referenced_maps: &facts.referenced_representation_maps,
        instantiated_types: &facts.instantiated_type_ids,
        opts,
        capture_kinds,
        source_schema: source_schema.as_deref(),
    }
    .emit(&mut decoder, &mut props, &mut f);
    refusals.collect(&decoder);
    refusals.warn(content);

    units
}

/// The property and quantity sets row `id` exports: its own definitions, once
/// each, then (when asked) the ones it inherits from its type.
fn resolve_sets(
    props: &mut PropertyDecoder,
    decoder: &mut EntityDecoder,
    type_pset_cache: &mut TypeSetCache,
    facts: &scan::ScanFacts,
    id: u32,
    opts: &ModelOptions,
    capture_kinds: bool,
) -> (
    Vec<PropertySet>,
    Vec<QuantitySet>,
    Inherited,
    Vec<Vec<PropertyKind>>,
) {
    let (defs_by_object, type_by_object) = (&facts.defs_by_object, &facts.type_by_object);
    // One pass over the object's definitions: `(#20,#20)`, or two
    // relationships naming one set, must not export that set twice.
    let mut def_ids = defs_by_object.get(&id).cloned().unwrap_or_default();
    if def_ids.len() > 1 {
        let mut seen = FxHashSet::default();
        def_ids.retain(|d| seen.insert(*d));
    }
    let mut kinds = Vec::new();
    let (mut property_sets, mut quantity_sets) = resolve_pset_defs_with_kinds(
        props,
        decoder,
        &def_ids,
        capture_kinds.then_some(&mut kinds),
    );

    let mut inherited = Inherited::default();
    if opts.inherit_type_properties {
        if let Some(type_id) = type_by_object.type_of(id) {
            (property_sets, quantity_sets, inherited) = inherit_from_type(
                type_pset_cache,
                type_id,
                props,
                decoder,
                defs_by_object,
                property_sets,
                quantity_sets,
            );
        }
    }
    (property_sets, quantity_sets, inherited, kinds)
}
