// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Pass 3 of the row stream: rows for type products with orphan geometry.

use ifc_lite_core::{DecodedEntity, EntityDecoder};
use rustc_hash::FxHashSet;

use super::super::property::{PropertyDecoder, PropertyKind};
use super::super::render::flat::{render_attributes, resolve_pset_defs_with_kinds};
use super::support::TypeProductCandidate;
use super::{EntityRow, Inherited, ModelOptions, PSET_CACHE_CAP};
use crate::element::{plan_type_geometry, TypeGeometryMode};

/// Pass 3 — emit a row for each IfcTypeProduct whose ORPHAN RepresentationMaps
/// the geometry pass meshes (#957 class 1) under the type's own expressId. Ties
/// the exact same canonical gate (`plan_type_geometry`, SuppressInstanced — the
/// export/native profile) the processor uses, so the geometry and attribute
/// passes agree on the meshed set: no more type-product GLB nodes without an
/// EntityRow (#1518). Emitted after all product rows, matching the geometry
/// pass appending its type-geometry jobs after the product jobs. On a normal
/// model (no orphan type geometry) `candidates` is empty, so this
/// is a no-op and output is byte-identical to before.
pub(super) struct TypeRowPass<'a> {
    pub(super) candidates: &'a [TypeProductCandidate],
    pub(super) referenced_maps: &'a FxHashSet<u32>,
    pub(super) instantiated_types: &'a FxHashSet<u32>,
    pub(super) opts: &'a ModelOptions,
    pub(super) capture_kinds: bool,
    pub(super) source_schema: Option<&'a str>,
}

impl TypeRowPass<'_> {
    /// Emit the rows into `f`, decoding with the stream's shared `decoder`
    /// and `props` after every product row.
    pub(super) fn emit(
        &self,
        decoder: &mut EntityDecoder,
        props: &mut PropertyDecoder,
        f: &mut impl FnMut(EntityRow, Inherited, Option<&DecodedEntity>, &[Vec<PropertyKind>]),
    ) {
        for cand in self.candidates {
            let mut maps = plan_type_geometry(
                &cand.rep_map_ids,
                self.referenced_maps,
                self.instantiated_types.contains(&cand.express_id),
                TypeGeometryMode::SuppressInstanced,
            );
            ifc_lite_geometry::representation::retain_body_type_maps(
                &cand.rep_map_ids, &mut maps, decoder,
            );
            if maps.is_empty() {
                continue;
            }

            // The type's own HasPropertySets. Sets attached to it by
            // IfcRelDefinesByProperties are read only for inheritance.
            let mut kinds = Vec::new();
            let (property_sets, quantity_sets) = resolve_pset_defs_with_kinds(
                props, decoder, &cand.pset_def_ids, self.capture_kinds.then_some(&mut kinds),
            );

            f(
                EntityRow {
                    express_id: cand.express_id,
                    // PascalCase canonical name (IfcBoilerType) — equals the node's
                    // `ifcType` extra the geometry pass emits.
                    ifc_type: cand.ifc_type.name().to_string(),
                    global_id: cand.global_id.clone(),
                    name: cand.name.clone(),
                    description: cand.description.clone(),
                    // IfcTypeObject attr 4 is ApplicableOccurrence, not ObjectType.
                    object_type: None,
                    has_geometry: true,
                    placement: None,
                    property_sets,
                    quantity_sets,
                    // Pass 3 has no type handle, so honouring the attributes option
                    // costs one decode per rare orphan-geometry type.
                    attributes: if self.opts.attributes {
                        decoder
                            .decode_by_id(cand.express_id)
                            .ok()
                            .map(|t| render_attributes(&t, &cand.type_name, self.source_schema))
                            .unwrap_or_default()
                    } else {
                        Vec::new()
                    },
                },
                Inherited::default(), None, &kinds,
            );
            if decoder.cache_size() > PSET_CACHE_CAP {
                decoder.clear_entity_cache();
            }
        }
    }
}
