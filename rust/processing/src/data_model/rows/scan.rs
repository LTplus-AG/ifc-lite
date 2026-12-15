// SPDX-License-Identifier: MPL-2.0
//! Pass 1 of [`super::stream_rows`]: one uncached scan that collects what the
//! row pass needs before it emits anything. Moved out of `stream_rows`
//! verbatim; every entity is still visited once, in file order.

use std::collections::HashMap;

use ifc_lite_core::{keyword_eq, slot, EntityDecoder, EntityScanner};
use rustc_hash::FxHashSet;

use super::super::render::flat::{opt_string, ref_list};
use super::super::type_assignments::TypeAssignments;
use super::support::TypeProductCandidate;
use super::ModelOptions;

/// Pass 1 — one scan that collects, uncached (each entity visited once here):
///   • object → attached property/quantity definitions (IfcRelDefinesByProperties),
///   • the #957/#1518 type-product orphan-geometry bookkeeping, mirroring the
///     geometry pass exactly so both agree on which IfcTypeProducts are meshed.
/// IfcRelDefinesByProperties: [GlobalId, OwnerHistory, Name, Description,
///                             RelatedObjects(4, list), RelatingPropertyDefinition(5, ref or set)]
pub(super) struct ScanFacts {
    pub(super) defs_by_object: HashMap<u32, Vec<u32>>,
    /// The file's single IFCPROJECT, for the unit resolution in `stream_rows`.
    /// First wins: the schema allows exactly one, and a malformed file with two
    /// would otherwise make which units apply depend on scan order.
    pub(super) project_id: Option<u32>,
    /// #957 "Route B": an IfcTypeProduct that carries its own RepresentationMaps
    /// renders directly under the type's expressId when NO occurrence draws it. The
    /// geometry pass (processor::process_geometry) decides this with three sets —
    /// reproduce them here so a type-product row is emitted for exactly the meshed
    /// set (#1518), reusing the CANONICAL `plan_type_geometry` gate for the decision.
    pub(super) referenced_representation_maps: FxHashSet<u32>,
    pub(super) instantiated_type_ids: FxHashSet<u32>,
    pub(super) type_product_candidates: Vec<TypeProductCandidate>,
    /// Occurrence → its `IfcTypeObject`, from `IfcRelDefinesByType.RelatedObjects`.
    /// Populated only when `opts.inherit_type_properties` asks for it.
    pub(super) type_by_object: TypeAssignments,
}

impl ScanFacts {
    pub(super) fn collect(
        content: &[u8],
        decoder: &mut EntityDecoder,
        opts: &ModelOptions,
    ) -> Self {
        let mut defs_by_object: HashMap<u32, Vec<u32>> = HashMap::new();
        let mut project_id: Option<u32> = None;
        let mut referenced_representation_maps: FxHashSet<u32> = FxHashSet::default();
        let mut instantiated_type_ids: FxHashSet<u32> = FxHashSet::default();
        let mut type_product_candidates: Vec<TypeProductCandidate> = Vec::new();
        let mut type_by_object = TypeAssignments::new();
        let mut scanner = EntityScanner::new(content);
        while let Some((id, type_name, start, end)) = scanner.next_entity() {
            if keyword_eq(type_name, "IFCRELDEFINESBYPROPERTIES") {
                let rel = match decoder.decode_at_uncached(start, end) {
                    Ok(e) => e,
                    Err(_) => continue,
                };
                // A single definition or an IfcPropertySetDefinitionSet, bare
                // or typed (#7681): `get_refs` reads every spelling.
                let Some(def_ids) =
                    rel.ref_list_at(slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION)
                else {
                    continue;
                };
                if let Some(objs) = rel
                    .attr(slot::IfcRelDefinesByProperties::RELATED_OBJECTS)
                    .and_then(|a| a.as_list())
                {
                    for o in objs {
                        if let Some(oid) = o.as_entity_ref() {
                            defs_by_object
                                .entry(oid)
                                .or_default()
                                .extend_from_slice(&def_ids);
                        }
                    }
                }
            } else if keyword_eq(type_name, "IFCMAPPEDITEM") {
                // IfcMappedItem.MappingSource (attr 0) → the RepresentationMap an
                // occurrence instances; such maps draw through the occurrence, so
                // they are NOT orphan type geometry.
                if let Ok(mi) = decoder.decode_at_uncached(start, end) {
                    if let Some(src) = mi.ref_at(slot::IfcMappedItem::MAPPING_SOURCE) {
                        referenced_representation_maps.insert(src);
                    }
                }
            } else if keyword_eq(type_name, "IFCRELDEFINESBYTYPE") {
                // IfcRelDefinesByType.RelatingType (attr 5) → a type WITH occurrences;
                // its geometry is drawn by those occurrences, never as orphan type
                // geometry (the AC20/ArchiCAD duplicate-boxes guard).
                //
                // RelatedObjects (attr 4) is read only when property inheritance
                // is on: it is the occurrence → type edge that makes a type's
                // HasPropertySets reachable from the occurrence, and building the
                // map costs an allocation per typed occurrence that the geometry
                // bookkeeping above has no use for.
                if let Ok(rel) = decoder.decode_at_uncached(start, end) {
                    if let Some(tid) = rel.ref_at(slot::IfcRelDefinesByType::RELATING_TYPE) {
                        instantiated_type_ids.insert(tid);
                        if opts.inherit_type_properties {
                            if let Some(objs) = rel
                                .attr(slot::IfcRelDefinesByType::RELATED_OBJECTS)
                                .and_then(|a| a.as_list())
                            {
                                for o in objs {
                                    if let Some(oid) = o.as_entity_ref() {
                                        // FIRST relationship wins, conflicts recorded (D42).
                                        type_by_object.record(oid, tid);
                                    }
                                }
                            }
                        }
                    }
                }
            } else if keyword_eq(type_name, "IFCPROJECT") {
                project_id = project_id.or(Some(id));
            } else {
                // An IfcTypeProduct subtype carrying RepresentationMaps (attr 6).
                // `type_product_ifc_type` keeps its own cheap suffix pre-filter, so
                // the non-type majority still pays only that.
                //
                // Asked once, in the branch body rather than in its condition: a
                // condition cannot bind, so testing `.is_some()` there forced a
                // second identical call to get the value. Shares `type_product_ifc_type` with the
                // processor's type-geometry gate, so this pass cannot admit a
                // different set than the one that gets meshed (#1518, #3187).
                let Some(type_ty) = ifc_lite_core::type_product_ifc_type(type_name) else {
                    continue;
                };
                let t = match decoder.decode_at_uncached(start, end) {
                    Ok(e) => e,
                    Err(_) => continue,
                };
                let rep_map_ids = crate::discovery::record_refs_at(
                    &content[start..end],
                    slot::IfcTypeProduct::REPRESENTATION_MAPS.index(),
                );
                if rep_map_ids.is_empty() {
                    continue;
                }
                type_product_candidates.push(TypeProductCandidate {
                    express_id: id,
                    ifc_type: type_ty,
                    type_name: type_name.to_string(),
                    global_id: opt_string(t.attr(slot::IfcTypeProduct::GLOBAL_ID)),
                    name: opt_string(t.attr(slot::IfcTypeProduct::NAME)),
                    description: opt_string(t.attr(slot::IfcTypeProduct::DESCRIPTION)),
                    rep_map_ids,
                    pset_def_ids: ref_list(t.attr(slot::IfcTypeProduct::HAS_PROPERTY_SETS)),
                });
            }
        }
        Self {
            defs_by_object,
            project_id,
            referenced_representation_maps,
            instantiated_type_ids,
            type_product_candidates,
            type_by_object,
        }
    }
}
