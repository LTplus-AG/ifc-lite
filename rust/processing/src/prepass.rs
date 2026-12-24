// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Canonical prepass resolution — the single post-scan step that turns the
//! entity spans a scan collected into the style / material / void context the
//! per-element producer ([`crate::element`]) consumes.
//!
//! Both pipelines run this exact code:
//! - the native orchestrator (`processor/`) span-stashes during its scan and
//!   resolves here before the rayon loop;
//! - the browser prepasses (`buildPrePassOnce` / `buildPrePassStreaming` in
//!   `wasm-bindings`) span-stash during their scans and resolve here before
//!   serialising the flat wire arrays.
//!
//! Native and browser serial/once scans share `discovery::Discovery` and
//! `scan::ScanClass`; streaming class columns retain their accepted adapter.
//! Metadata decoration and incremental emission remain scheduler-owned.
//! Styled-item precedence, indexed colours, material chains, aggregate voids
//! and unit scales resolve here once, avoiding the historic #858/#913 drift.

use crate::scan::ScanClass;
use crate::style::{FullIndexedColourMap, GeometryStyleInfo};
use ifc_lite_core::{slot, EntityDecoder};
use rustc_hash::FxHashMap;

mod style_extract;
mod styles_wire;

pub(crate) use style_extract::{
    collect_geometry_style_info, extract_style_info_from_styled_item,
    surface_style_from_styled_item,
};
pub use styles_wire::{
    finish_from_wire, finish_to_wire, flat_styles_rgba8, flat_styles_with_finishes,
    style_finishes_for_ids,
};

/// One stashed entity span: `(express_id, start, end)`.
pub type Span = (u32, usize, usize);

/// Entity spans a scan collected for post-scan resolution (no mid-scan decode).
#[derive(Debug, Default, Clone)]
pub struct PrepassSpans {
    /// `IFCSTYLEDITEM` — geometry-attached AND orphan (material appearance);
    /// the resolver classifies them (decoding is the cost of telling them apart).
    pub styled_items: Vec<Span>,
    /// `IFCINDEXEDCOLOURMAP` (#663/#858 — CATIA/3DEXPERIENCE per-triangle palettes).
    pub indexed_colour_maps: Vec<Span>,
    /// `IFCMATERIALDEFINITIONREPRESENTATION` (#407 material chain).
    pub material_def_reprs: Vec<Span>,
    /// `IFCRELASSOCIATESMATERIAL` (#407 material chain).
    pub rel_associates_material: Vec<Span>,
    /// `IFCRELVOIDSELEMENT` — host → opening.
    pub void_rels: Vec<Span>,
    /// `IFCRELFILLSELEMENT` — opening → filling (window/door); drives the
    /// native opening filter. Cheap to collect everywhere.
    pub fills_rels: Vec<Span>,
    /// `IFCRELAGGREGATES` — parent → children, for aggregate void
    /// propagation (#845, IfcWallElementedCase etc.).
    pub aggregate_rels: Vec<Span>,
    pub defines_by_type: Vec<Span>, // IFCRELDEFINESBYTYPE, for prepass_type_material.
}

impl PrepassSpans {
    /// Stash `(id, start, end)` under the list `type_name` belongs to, and say
    /// whether it belonged to one at all.
    ///
    /// `type_name` is the raw keyword from `EntityScanner::next_entity`, in
    /// whatever case the file wrote it, so the dispatch goes through
    /// [`ScanClass::classify`]. Every scan loop that only needs the span lists
    /// calls this instead of spelling the same keyword table again; the native
    /// scan classifies once for its other arms too and calls
    /// [`Self::stash_class`].
    pub fn stash(&mut self, type_name: &str, id: u32, start: usize, end: usize) -> bool {
        self.stash_class(ScanClass::classify(type_name), id, start, end)
    }

    /// [`Self::stash`] for a scan that has already classified the keyword.
    pub fn stash_class(&mut self, class: ScanClass, id: u32, start: usize, end: usize) -> bool {
        let list = match class {
            ScanClass::StyledItem => &mut self.styled_items,
            ScanClass::IndexedColourMap => &mut self.indexed_colour_maps,
            ScanClass::MaterialDefinitionRepresentation => &mut self.material_def_reprs,
            ScanClass::RelAssociatesMaterial => &mut self.rel_associates_material,
            ScanClass::RelVoidsElement => &mut self.void_rels,
            ScanClass::RelFillsElement => &mut self.fills_rels,
            ScanClass::RelAggregates => &mut self.aggregate_rels,
            ScanClass::RelDefinesByType => &mut self.defines_by_type,
            _ => return false,
        };
        list.push((id, start, end));
        true
    }

    /// Records over all lists.
    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn records(&self) -> usize {
        [
            &self.styled_items, &self.indexed_colour_maps, &self.material_def_reprs, &self.rel_associates_material,
            &self.void_rels, &self.fills_rels, &self.aggregate_rels, &self.defines_by_type,
        ]
        .iter()
        .map(|list| list.len())
        .sum()
    }
}

/// Resolution switches (both pipelines share the resolver).
#[derive(Debug, Clone, Copy)]
pub struct ResolveOptions {
    /// Collect the FULL per-triangle palette maps (#858). The native pipeline
    /// consumes them in-process; the browser prepass leaves this off (each
    /// process worker rebuilds its own copy — shipping full palettes over the
    /// JS boundary would dwarf the styles arrays).
    pub collect_indexed_colour_full: bool,
    /// Defer geometry-attached styled items: classify and resolve ORPHAN
    /// styled items now (#913 §2c — the material chain needs them up front),
    /// but return attached spans unresolved on
    /// [`ResolvedPrepass::deferred_attached_styled_spans`] for a later
    /// [`resolve_styled_item_spans`] replay. Native `fast_first_batch` mode.
    pub defer_attached_styles: bool,
}

impl Default for ResolveOptions {
    fn default() -> Self {
        Self {
            collect_indexed_colour_full: true,
            defer_attached_styles: false,
        }
    }
}

/// Everything the post-scan resolution produces.
#[derive(Debug, Default)]
pub struct ResolvedPrepass {
    /// Geometry item id → resolved style (styled items first in file order,
    /// then IfcIndexedColourMap dominant colours fill the gaps — styled items
    /// win, #913 precedence).
    pub geometry_style_index: FxHashMap<u32, GeometryStyleInfo>,
    /// Geometry item id → dominant palette colour (#858).
    pub indexed_colour_index: FxHashMap<u32, [f32; 4]>,
    /// Geometry item id → full per-triangle palette (#858); empty unless
    /// [`ResolveOptions::collect_indexed_colour_full`].
    pub indexed_colour_full: FxHashMap<u32, FullIndexedColourMap>,
    /// Orphan `IfcStyledItem` colours (material appearances, #407).
    pub orphan_styled_items: FxHashMap<u32, [f32; 4]>,
    /// Material id → styled representation ids (#407).
    pub material_def_reprs: FxHashMap<u32, Vec<u32>>,
    /// Element id → material(-select) id (#407).
    pub element_to_material: FxHashMap<u32, u32>,
    /// Element id → material colour list (#407/#913 §2.3 transparent/opaque
    /// alternation for window/door parts). The canonical join.
    pub element_material_colors: FxHashMap<u32, Vec<[f32; 4]>>,
    /// Host element id → opening ids, AFTER aggregate propagation (#845).
    pub void_index: FxHashMap<u32, Vec<u32>>,
    /// Opening id → filling element id (native opening filter input).
    pub filling_by_opening: FxHashMap<u32, u32>,
    /// Geometry-attached styled spans left unresolved under
    /// [`ResolveOptions::defer_attached_styles`]; replay via [`resolve_styled_item_spans`].
    pub deferred_attached_styled_spans: Vec<(usize, usize)>,
}

pub use crate::prepass_styled::{
    resolve_geometry_finishes, resolve_geometry_optics, resolve_styled_items_into, StyleSeeds,
};

/// THE canonical post-scan resolution (file-order, first-wins precedence).
pub fn resolve_prepass(
    spans: &PrepassSpans,
    decoder: &mut EntityDecoder,
    opts: ResolveOptions,
) -> ResolvedPrepass {
    resolve_prepass_with_style_seeds(spans, decoder, opts, None)
}

/// [`resolve_prepass`] with PRE-RESOLVED styled maps (sharded pre-pass). Seeds
/// MUST install before the material/void loops: the material chain consults
/// `orphan_styled_items` — injecting after loses material-dependent styles.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub fn resolve_prepass_with_style_seeds(
    spans: &PrepassSpans,
    decoder: &mut EntityDecoder,
    opts: ResolveOptions,
    style_seeds: Option<StyleSeeds>,
) -> ResolvedPrepass {
    let mut out = ResolvedPrepass::default();

    if let Some((orphan, geom)) = style_seeds {
        out.orphan_styled_items = orphan;
        out.geometry_style_index = geom;
    }
    // ── Styled items: orphan (material appearance) vs geometry-attached ──
    resolve_styled_items_into(
        &spans.styled_items,
        decoder,
        opts.defer_attached_styles,
        &mut out.orphan_styled_items,
        &mut out.geometry_style_index,
        &mut out.deferred_attached_styled_spans,
    );

    read_indexed_colour_maps(spans, decoder, opts, &mut out);
    read_materials(spans, decoder, &mut out);
    read_openings(spans, decoder, &mut out);
    join_materials(&mut out, decoder);
    out
}

// The span lists below do not read each other's results, so the native prepass
// runs the three `read_*` steps side by side (`resolve_prepass_native`). Each
// fills only its own fields of `out`.

/// `IfcIndexedColourMap` (#663/#858): the two `indexed_colour_*` maps.
pub(crate) fn read_indexed_colour_maps(
    spans: &PrepassSpans,
    decoder: &mut EntityDecoder,
    opts: ResolveOptions,
    out: &mut ResolvedPrepass,
) {
    for &(id, start, end) in &spans.indexed_colour_maps {
        let Ok(icm) = decoder.decode_at_with_id(id, start, end) else {
            continue;
        };
        let Some(full) = crate::style::resolve_indexed_colour_map_full(&icm, decoder) else {
            continue;
        };
        let geometry_id = full.geometry_id;
        out.indexed_colour_index
            .entry(geometry_id)
            .or_insert(full.dominant().to_array());
        if opts.collect_indexed_colour_full {
            out.indexed_colour_full.entry(geometry_id).or_insert(full);
        }
    }
}

/// The material chain's inputs (#407): `material_def_reprs` and
/// `element_to_material`, type materials included.
pub(crate) fn read_materials(spans: &PrepassSpans, decoder: &mut EntityDecoder, out: &mut ResolvedPrepass) {
    for &(id, start, end) in &spans.material_def_reprs {
        if let Ok(entity) = decoder.decode_at_with_id(id, start, end) {
            if let Some(material_id) = entity.get_ref(
                slot::IfcMaterialDefinitionRepresentation::REPRESENTED_MATERIAL.index(),
            ) {
                if let Some(reprs) =
                    entity.get_refs(slot::IfcMaterialDefinitionRepresentation::REPRESENTATIONS.index())
                {
                    out.material_def_reprs
                        .entry(material_id)
                        .or_default()
                        .extend(reprs);
                }
            }
        }
    }
    for &(id, start, end) in &spans.rel_associates_material {
        if let Ok(entity) = decoder.decode_at_with_id(id, start, end) {
            if let Some(material_select_id) =
                entity.get_ref(slot::IfcRelAssociatesMaterial::RELATING_MATERIAL.index())
            {
                if let Some(related) =
                    entity.get_refs(slot::IfcRelAssociatesMaterial::RELATED_OBJECTS.index())
                {
                    for element_id in related {
                        out.element_to_material.insert(element_id, material_select_id);
                    }
                }
            }
        }
    }

    crate::prepass_type_material::propagate_type_material(&spans.defines_by_type, decoder, &mut out.element_to_material);
}

/// Fills, and voids with aggregate propagation (#845): `filling_by_opening`
/// and `void_index`.
pub(crate) fn read_openings(spans: &PrepassSpans, decoder: &mut EntityDecoder, out: &mut ResolvedPrepass) {
    for &(id, start, end) in &spans.fills_rels {
        if let Ok(entity) = decoder.decode_at_with_id(id, start, end) {
            if let (Some(opening_id), Some(filling_id)) = (
                entity.get_ref(slot::IfcRelFillsElement::RELATING_OPENING_ELEMENT.index()),
                entity.get_ref(slot::IfcRelFillsElement::RELATED_BUILDING_ELEMENT.index()),
            ) {
                out.filling_by_opening.insert(opening_id, filling_id);
            }
        }
    }
    // Shared geometry kernel: void fold, bare-tolerant aggregate fold and
    // canonical opening order (#2019) live in one place.
    out.void_index =
        ifc_lite_geometry::resolve_void_index(&spans.void_rels, &spans.aggregate_rels, decoder);
}

/// The material chain's join (#407): element id → colour list. Reads the
/// orphan styled items and [`read_materials`]' maps, so it comes last.
pub(crate) fn join_materials(out: &mut ResolvedPrepass, decoder: &mut EntityDecoder) {
    out.element_material_colors = crate::style::build_element_material_colors(
        &out.material_def_reprs,
        &out.orphan_styled_items,
        &out.element_to_material,
        decoder,
    );
}

/// Resolve geometry-attached styled-item spans into a style index — the
/// defer-mode replay (`fast_first_batch`), and the building block
/// [`resolve_prepass`] uses internally.
pub fn resolve_styled_item_spans(
    spans: &[(usize, usize)],
    decoder: &mut EntityDecoder,
) -> FxHashMap<u32, GeometryStyleInfo> {
    let mut styles: FxHashMap<u32, GeometryStyleInfo> = FxHashMap::default();
    for &(start, end) in spans {
        if let Ok(styled_item) = decoder.decode_at(start, end) {
            if styled_item.get_ref(slot::IfcStyledItem::ITEM.index()).is_some() {
                collect_geometry_style_info(&mut styles, &styled_item, decoder);
            }
        }
    }
    styles
}

/// Fold `IfcIndexedColourMap` dominant colours into the style index, keyed by
/// target geometry id. `or_insert` preserves IFCSTYLEDITEM precedence: a
/// geometry that already has a direct style keeps it; the indexed colour only
/// fills the gaps (#913).
pub fn merge_indexed_colours(
    geometry_styles: &mut FxHashMap<u32, GeometryStyleInfo>,
    indexed_colours: &FxHashMap<u32, [f32; 4]>,
) {
    for (&geometry_id, &color) in indexed_colours {
        geometry_styles
            .entry(geometry_id)
            .or_insert_with(|| GeometryStyleInfo::from_color(color));
    }
}

/// The file's unit scales, resolved exactly once per parse. The type and its
/// resolution ladder live in `ifc-lite-core` ([`ifc_lite_core::UnitScales`],
/// F3a #7775); this is its historic path.
pub use ifc_lite_core::UnitScales;

/// Resolve BOTH unit scales once against the decoder's (possibly partial)
/// entity index; see [`UnitScales::resolve`] for the fallback ladder. Kept as
/// the processing-side entry point every pipeline calls.
pub fn resolve_unit_scales(
    content: &[u8],
    project_id_hint: Option<u32>,
    decoder: &mut EntityDecoder,
) -> UnitScales {
    UnitScales::resolve(content, project_id_hint, decoder)
}

/// The model's `IFCPROJECT` express id (the first in file order), found by
/// SIMD substring search with no entity scan. The one locator lives in
/// `ifc-lite-core` ([`ifc_lite_core::find_project_id`]); this is its historic
/// path.
pub use ifc_lite_core::find_project_id as find_ifcproject_id;

pub use crate::prepass_wire::{
    flat_material_colors, flat_voids, material_colors_from_flat, style_colors_from_flat,
    voids_from_flat,
};

#[cfg(test)]
use crate::style::SpecularMaterial;

#[cfg(test)]
#[path = "prepass_tests.rs"]
mod tests;
