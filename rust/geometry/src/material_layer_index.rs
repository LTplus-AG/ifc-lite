// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Material Layer Index
//!
//! Maps building elements to the material buildup that lets us slice their
//! single swept-solid mesh into per-layer sub-meshes (e.g. a wall's core,
//! insulation, and finish showing up as separately coloured slabs).
//!
//! The index scans `IfcRelAssociatesMaterial` once per file and resolves each
//! element to a [`LayerBuildup`] when the associated material is a
//! [`IfcMaterialLayerSetUsage`] pointing at a plain
//! [`IfcMaterialLayerSet`]. Other material representations (single
//! `IfcMaterial`, `IfcMaterialConstituentSet`, `IfcMaterialProfileSet`,
//! legacy `IfcMaterialList`, or layer sets with per-layer offsets used for
//! tapered walls) do not map to a set of planar cutting planes and are
//! recorded as [`LayerBuildup::NotSliceable`] so the caller can fall back
//! to its existing path.

mod buildup;

use buildup::resolve_buildup;
use ifc_lite_core::{slot::IfcRelAssociatesMaterial, EntityDecoder, EntityScanner};
use rustc_hash::FxHashMap;

/// Which local axis the material layers stack along.
///
/// Mirrors `IfcLayerSetDirectionEnum` in the spec:
/// <https://standards.buildingsmart.org/IFC/RELEASE/IFC4_ADD2_TC1/HTML/schema/ifcmaterialresource/lexical/ifclayersetdirectionenum.htm>
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LayerAxis {
    /// Along local +X (rare for walls; used when the wall's "layers" run
    /// along its length, e.g. horizontal segmentation).
    Axis1,
    /// Along local +Y — walls (thickness direction).
    Axis2,
    /// Along local +Z — slabs, roofs, coverings (through-depth).
    Axis3,
}

impl LayerAxis {
    /// Return the unit vector of this axis in the element's local frame.
    pub fn unit_vector(self) -> [f64; 3] {
        match self {
            LayerAxis::Axis1 => [1.0, 0.0, 0.0],
            LayerAxis::Axis2 => [0.0, 1.0, 0.0],
            LayerAxis::Axis3 => [0.0, 0.0, 1.0],
        }
    }
}

/// One layer in a [`LayerBuildup`].
///
/// `material_id` is the express ID of the associated `IfcMaterial`, or `0`
/// when the layer has no material reference (valid per spec — represents an
/// air gap / ventilated cavity).
#[derive(Debug, Clone, PartialEq)]
pub struct LayerInfo {
    /// `IfcMaterial` entity ID for color lookup. Zero means no material.
    pub material_id: u32,
    /// Layer thickness in the project's length unit (same unit as the IFC
    /// file). The caller is responsible for applying the project unit scale
    /// when mapping to world coordinates.
    pub thickness: f64,
}

/// Layer buildup resolved for one element.
///
/// `Sliceable` carries everything needed to produce N-1 cutting planes in
/// the element's local frame and color each slice by its material.
/// `NotSliceable` is emitted when we identified a material association but
/// it doesn't map cleanly to planar slicing (constituents, single material,
/// profile set, tapered with offsets, etc.) — callers should fall back to
/// the existing mesh path and apply a uniform element-level colour.
#[derive(Debug, Clone, PartialEq)]
pub enum LayerBuildup {
    Sliceable {
        /// Layers in the order they appear in `IfcMaterialLayerSet.MaterialLayers`.
        layers: Vec<LayerInfo>,
        /// Which local axis the layers stack along.
        axis: LayerAxis,
        /// `+1.0` for `POSITIVE`, `-1.0` for `NEGATIVE`.
        direction_sense: f64,
        /// Signed distance from the element's reference line to the start
        /// face of the first layer, in the project's length unit.
        offset_from_reference_line: f64,
    },
    NotSliceable,
}

impl LayerBuildup {
    pub fn is_sliceable(&self) -> bool {
        matches!(self, LayerBuildup::Sliceable { .. })
    }
}

/// Map from element entity ID to its resolved [`LayerBuildup`].
#[derive(Debug, Default, Clone, PartialEq)]
pub struct MaterialLayerIndex {
    element_to_buildup: FxHashMap<u32, LayerBuildup>,
}

/// Flat, wire-friendly encoding of a [`MaterialLayerIndex`], produced by
/// [`MaterialLayerIndex::to_flat`] and reconstructed by
/// [`MaterialLayerIndex::from_flat`].
///
/// The streaming pre-pass builds the index ONCE (from the `IfcRelAssociatesMaterial`
/// spans it already collected) and ships this encoding to every geometry worker,
/// so each worker's first `processGeometryBatch` skips the per-worker
/// [`MaterialLayerIndex::from_content`] full-file decode scan. All fields are
/// SoA parallel arrays so they cross the wasm/JS boundary as plain typed arrays:
///
/// * `element_ids[i]` — the element express id of record `i`.
/// * `axis[i]` — `0` = `NotSliceable`; `1`/`2`/`3` = sliceable along `Axis1`/`Axis2`/`Axis3`.
/// * `layer_counts[i]` — number of layers of record `i` (`0` for `NotSliceable`).
/// * `direction_sense[i]`, `offset[i]` — the sliceable scalars (`0.0` for `NotSliceable`).
/// * `layer_material_ids` / `layer_thicknesses` — per-layer values, concatenated in
///   record order; record `i` consumes `layer_counts[i]` entries starting after the
///   layers of every earlier record.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct MaterialLayerFlat {
    pub element_ids: Vec<u32>,
    pub axis: Vec<u32>,
    pub layer_counts: Vec<u32>,
    pub direction_sense: Vec<f64>,
    pub offset: Vec<f64>,
    pub layer_material_ids: Vec<u32>,
    pub layer_thicknesses: Vec<f64>,
}

impl MaterialLayerIndex {
    pub fn new() -> Self {
        Self::default()
    }

    /// Scan `content` for `IfcRelAssociatesMaterial` and build the index.
    ///
    /// One pass over the file: for each association we resolve the
    /// `RelatingMaterial` once and insert the result under every related
    /// object ID. Elements that associate with a non-sliceable material are
    /// still inserted (as `NotSliceable`) so callers can distinguish
    /// "has a material, can't slice" from "no material association at all".
    pub fn from_content<T>(content: &T, decoder: &mut EntityDecoder) -> Self
    where
        T: AsRef<[u8]> + ?Sized,
    {
        let content = content.as_ref();
        let mut index = Self::new();
        let mut scanner = EntityScanner::new(content);

        while let Some((id, type_name, start, end)) = scanner.next_entity() {
            if !ifc_lite_core::keyword_eq(type_name, "IFCRELASSOCIATESMATERIAL") {
                continue;
            }
            index.insert_association(id, start, end, decoder);
        }

        index
    }

    /// Build the index from PRE-COLLECTED `IfcRelAssociatesMaterial` spans
    /// instead of re-walking the file. The streaming pre-pass already stashes
    /// every association span during its single scan, so it builds the index
    /// once here and ships it to the workers (each of which would otherwise
    /// re-run [`Self::from_content`]'s full-file scan on its first batch).
    ///
    /// Byte-identical to [`Self::from_content`] on the same file: both feed the
    /// exact same spans, in the exact same file order, through the shared
    /// [`Self::insert_association`] step (whose only order-sensitivity — "prefer
    /// Sliceable, never overwrite it with NotSliceable" — is preserved because
    /// the pre-pass collects spans in scan order). `spans` are `(id, start, end)`.
    pub fn from_spans(spans: &[(u32, usize, usize)], decoder: &mut EntityDecoder) -> Self {
        let mut index = Self::new();
        for &(id, start, end) in spans {
            index.insert_association(id, start, end, decoder);
        }
        index
    }

    /// Resolve one `IfcRelAssociatesMaterial` span and fold it into the index.
    /// Shared by [`Self::from_content`] (scanner-driven) and [`Self::from_spans`]
    /// (span-driven) so the two paths cannot drift.
    fn insert_association(
        &mut self,
        id: u32,
        start: usize,
        end: usize,
        decoder: &mut EntityDecoder,
    ) {
        let entity = match decoder.decode_at_with_id(id, start, end) {
            Ok(e) => e,
            Err(_) => return,
        };

        // from_spans accepts caller-supplied offsets. A span may name a
        // different record, so keep these reads independent of its type.
        let Some(relating_id) = entity.ref_at(IfcRelAssociatesMaterial::RELATING_MATERIAL.index()) else {
            return;
        };
        // ref_list_at also accepts bare references. RelatedObjects must
        // be an aggregate, even when it contains only one object.
        let Some(related_attr) = entity.attr(IfcRelAssociatesMaterial::RELATED_OBJECTS.index()) else {
            return;
        };
        let related_ids: Vec<u32> = match related_attr.as_list() {
            Some(list) => list.iter().filter_map(|v| v.as_entity_ref()).collect(),
            None => return,
        };
        if related_ids.is_empty() {
            return;
        }

        let buildup = resolve_buildup(relating_id, decoder);
        for obj_id in related_ids {
            // The same element may be associated twice (once via element,
            // once via its type). Prefer the Sliceable entry if we see
            // one; never overwrite Sliceable with NotSliceable.
            match self.element_to_buildup.get(&obj_id) {
                Some(LayerBuildup::Sliceable { .. }) => continue,
                _ => {
                    self.element_to_buildup.insert(obj_id, buildup.clone());
                }
            }
        }
    }

    /// Serialize the index into a flat [`MaterialLayerFlat`] for the wire.
    /// Round-trips exactly through [`Self::from_flat`] (proven in this module's
    /// tests): `from_flat(idx.to_flat()) == idx` for every index.
    pub fn to_flat(&self) -> MaterialLayerFlat {
        let mut flat = MaterialLayerFlat::default();
        for (&element_id, buildup) in &self.element_to_buildup {
            flat.element_ids.push(element_id);
            match buildup {
                LayerBuildup::NotSliceable => {
                    flat.axis.push(0);
                    flat.layer_counts.push(0);
                    flat.direction_sense.push(0.0);
                    flat.offset.push(0.0);
                }
                LayerBuildup::Sliceable {
                    layers,
                    axis,
                    direction_sense,
                    offset_from_reference_line,
                } => {
                    flat.axis.push(match axis {
                        LayerAxis::Axis1 => 1,
                        LayerAxis::Axis2 => 2,
                        LayerAxis::Axis3 => 3,
                    });
                    flat.layer_counts.push(layers.len() as u32);
                    flat.direction_sense.push(*direction_sense);
                    flat.offset.push(*offset_from_reference_line);
                    for layer in layers {
                        flat.layer_material_ids.push(layer.material_id);
                        flat.layer_thicknesses.push(layer.thickness);
                    }
                }
            }
        }
        flat
    }

    /// Reconstruct an index from the flat SoA arrays produced by
    /// [`Self::to_flat`], its exact inverse on well-formed input. `None` for a
    /// malformed buffer (short per-record arrays, a layer count on a
    /// `NotSliceable` record, or counts past the layer arrays), so the caller
    /// builds its own index instead of installing a partial one (#7675,
    /// PROC-AL-25: the cursor was unchecked, so on wasm32 it could wrap).
    #[allow(clippy::too_many_arguments)]
    pub fn from_flat(
        element_ids: &[u32],
        axis: &[u32],
        layer_counts: &[u32],
        direction_sense: &[f64],
        offset: &[f64],
        layer_material_ids: &[u32],
        layer_thicknesses: &[f64],
    ) -> Option<Self> {
        let mut index = Self::new();
        let n = element_ids.len();
        let layers_len = layer_material_ids.len().min(layer_thicknesses.len());
        if axis.len() < n || layer_counts.len() < n || direction_sense.len() < n || offset.len() < n {
            return None;
        }
        let mut cursor = 0usize;
        for i in 0..n {
            let count = layer_counts[i] as usize;
            let end = cursor.checked_add(count).filter(|&end| end <= layers_len)?;
            let buildup = if axis[i] == 0 {
                if count != 0 {
                    return None;
                }
                LayerBuildup::NotSliceable
            } else {
                let layers = (cursor..end)
                    .map(|k| LayerInfo { material_id: layer_material_ids[k], thickness: layer_thicknesses[k] })
                    .collect();
                LayerBuildup::Sliceable {
                    layers,
                    axis: match axis[i] {
                        1 => LayerAxis::Axis1,
                        3 => LayerAxis::Axis3,
                        // 2 (and any stray value) map to Axis2, the wall default.
                        _ => LayerAxis::Axis2,
                    },
                    direction_sense: direction_sense[i],
                    offset_from_reference_line: offset[i],
                }
            };
            cursor = end;
            index.element_to_buildup.insert(element_ids[i], buildup);
        }
        Some(index)
    }

    /// Get the resolved buildup for an element, or `None` if the element
    /// has no material association at all.
    pub fn get(&self, element_id: u32) -> Option<&LayerBuildup> {
        self.element_to_buildup.get(&element_id)
    }

    /// Returns `true` when the element has a recorded buildup that is
    /// `LayerBuildup::Sliceable` — i.e. its single swept solid can be cut
    /// into per-layer slabs.
    ///
    /// Used by the wasm-bindings layer to decide whether an aggregated
    /// `IfcWall` parent already produces per-layer sub-meshes (so its
    /// `IfcBuildingElementPart` children can be skipped when the
    /// merge-layers toggle is on — see issue #540).
    pub fn is_sliceable(&self, element_id: u32) -> bool {
        matches!(
            self.element_to_buildup.get(&element_id),
            Some(LayerBuildup::Sliceable { .. })
        )
    }

    /// Number of elements with a recorded buildup (sliceable or not).
    pub fn len(&self) -> usize {
        self.element_to_buildup.len()
    }

    pub fn is_empty(&self) -> bool {
        self.element_to_buildup.is_empty()
    }

    /// Count how many of the recorded buildups are actually sliceable.
    /// Useful for logging / statistics — not on the hot path.
    pub fn sliceable_count(&self) -> usize {
        self.element_to_buildup
            .values()
            .filter(|b| b.is_sliceable())
            .count()
    }
}

// #7955: retain exact's private helper; expose reuse only in retained builds.
#[cfg(feature = "retained-runtime")]
pub(crate) fn resolve_retained_buildup(id: u32, decoder: &mut EntityDecoder) -> LayerBuildup {
    resolve_buildup(id, decoder)
}

#[cfg(test)]
#[path = "material_layer_index_tests.rs"]
mod flat_roundtrip_tests;
